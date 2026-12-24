import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  SYSTEM_PLACE_TYPE_IDS,
  type PlannedPlace,
  type TPlace,
} from "@logjam/shared";

import UnifiedImportDialog from "./UnifiedImportDialog";
import { ToastProvider } from "../feedback/ToastProvider";
import type {
  BulkPlaceRequest,
  BulkPlaceResult,
  TPlaceType,
} from "../../placeUtils";

const api = vi.hoisted(() => ({
  apiFetch: vi.fn(async (path: string) => path),
  deleteMedia: vi.fn(async (id: string) => void id),
  undoImport: vi.fn(async (batchId: string) => ({ batchId })),
  bulkPlaceImport: vi.fn<(body: BulkPlaceRequest) => Promise<BulkPlaceResult>>(
    async () => ({
      batchId: "b",
      created: 3,
      merged: 0,
      merges: [],
      skipped: 0,
      errors: [],
      warnings: [],
    }),
  ),
}));
vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  ...api,
}));

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
}));
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const MARKER = SYSTEM_PLACE_TYPE_IDS.marker;
const CANYON = SYSTEM_PLACE_TYPE_IDS.canyon;
const TYPES = [
  { id: CANYON, name: "Canyon" },
  { id: MARKER, name: "Marker" },
] as TPlaceType[];

// Made-up spots. The user has an "Anchor" of their own, so a waypoint of that
// name is asked about, and each one on its own.
const placeOf = (placeTypeId: string): TPlace =>
  ({
    id: `anchor-${placeTypeId}`,
    name: "Anchor",
    altNames: [],
    latitude: -33.1,
    longitude: 150.1,
    placeTypeId,
    fieldValues: {},
  }) as unknown as TPlace;

const WAYPOINTS: PlannedPlace[] = [
  { name: "Anchor", latitude: -33.5, longitude: 150.5 },
  { name: "Anchor", latitude: -33.127, longitude: 150.1 },
  { name: "Anchor", latitude: -33.9, longitude: 150.9 },
];

function dialog(
  places: TPlace[],
  waypoints: PlannedPlace[] | null,
  wayIds: string[] = [],
  { open = true, onRefetchPlaces = () => {} } = {},
) {
  return (
    <ToastProvider>
      <UnifiedImportDialog
        onWayFile={() => true}
        open={open}
        onClose={() => {}}
        places={places}
        customFieldDefs={[]}
        onCustomFieldDefsChange={() => {}}
        placeCustomFieldDefs={[]}
        placeTypes={TYPES}
        currentUser={null}
        onRefetchPlaces={onRefetchPlaces}
        onRefetchTripLogs={() => {}}
        onPickCoords={() => {}}
        waypoints={
          waypoints && { places: waypoints, placeTypeId: MARKER, wayIds }
        }
      />
    </ToastProvider>
  );
}

describe("UnifiedImportDialog, waypoints sent to Places", () => {
  // Mutation: build the candidates from every place, not those of the type.
  it("matches only the places of the chosen type, so a Canyon of that name is not asked about", async () => {
    render(dialog([placeOf(CANYON)], WAYPOINTS));
    await screen.findByText("Import complete");
    expect(screen.queryByText(/Review matches/)).toBeNull();
    const body = api.bulkPlaceImport.mock.calls[0][0];
    expect(body.placeTypeId).toBe(MARKER);
    expect(body.rows.map((row) => row.resolution)).toEqual([
      { kind: "create" },
      { kind: "create" },
      { kind: "create" },
    ]);
    expect(new Set(body.rows.map((row) => row.data.latitude)).size).toBe(3);
  });

  // Mutation: key the review decisions by the lowercased name again, and the
  // merge chosen for the second "Anchor" folds the other two into it.
  it("asks about each Anchor and merges only the one linked", async () => {
    render(dialog([placeOf(MARKER)], WAYPOINTS));
    await screen.findByRole("heading", { name: /Review matches/ });
    const groups = screen.getAllByRole("radiogroup");
    expect(groups).toHaveLength(3);
    fireEvent.click(within(groups[1]).getByLabelText(/Link to Anchor/));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
    await waitFor(() => expect(api.bulkPlaceImport).toHaveBeenCalled());
    const rows = api.bulkPlaceImport.mock.calls[0][0].rows;
    expect(rows.map((row) => row.resolution.kind)).toEqual([
      "create",
      "merge",
      "create",
    ]);
  });
});

describe("UnifiedImportDialog, Undo after waypoints", () => {
  // Mutation: drop the deleteMedia loop in handleUndo, and Undo leaves the
  // Ways the same import saved.
  it("deletes the places and the Ways that import saved, and only those", async () => {
    render(dialog([], WAYPOINTS, ["way-a", "way-b"]));
    await screen.findByText("Import complete");
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    const confirm = await screen.findAllByRole("button", {
      name: "Undo this import",
    });
    fireEvent.click(confirm[confirm.length - 1]);
    await waitFor(() => expect(api.deleteMedia).toHaveBeenCalledTimes(2));
    expect(api.undoImport).toHaveBeenCalledWith(
      api.bulkPlaceImport.mock.calls[0][0].importBatchId,
    );
    expect(api.deleteMedia.mock.calls.map(([id]) => id)).toEqual([
      "way-a",
      "way-b",
    ]);
  });
});

describe("UnifiedImportDialog, an import a later request failed", () => {
  // Mutation: drop the `unsent` line from importPlaces, or throw instead.
  it("says what wasn't imported and offers Undo for what was", async () => {
    api.bulkPlaceImport.mockResolvedValueOnce({
      batchId: "b",
      created: 2,
      merged: 0,
      merges: [],
      skipped: 0,
      errors: [],
      warnings: [],
      unsent: { count: 1, error: new TypeError("Failed to fetch") },
    });
    const onRefetchPlaces = vi.fn();
    render(dialog([], WAYPOINTS, [], { onRefetchPlaces }));
    await screen.findByText("Import complete");
    expect(screen.getByText(/^1 row wasn't imported: /)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
    expect(onRefetchPlaces).toHaveBeenCalled();
  });
});

describe("UnifiedImportDialog, Undo that part-fails", () => {
  const undo = async () => {
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    const confirm = await screen.findAllByRole("button", {
      name: "Undo this import",
    });
    fireEvent.click(confirm[confirm.length - 1]);
  };

  // Mutation: delete the Ways in one Promise.all, or undoImport again on a
  // retry, and a failed Way hides its error or 404s the next press.
  it("says so, refetches what did go, and a retry deletes only what is left", async () => {
    api.deleteMedia
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("offline"));
    const onRefetchPlaces = vi.fn();
    render(
      dialog([], WAYPOINTS, ["way-a", "way-b", "way-c"], { onRefetchPlaces }),
    );
    await screen.findByText("Import complete");
    onRefetchPlaces.mockClear();
    await undo();
    await screen.findByText("Couldn't undo this import. Try again.");
    expect(onRefetchPlaces).toHaveBeenCalledTimes(1);
    api.deleteMedia.mockClear();
    api.deleteMedia.mockRejectedValueOnce(
      new ApiError(404, "/media/way-b", "DELETE", "Not found"),
    );
    await undo();
    await waitFor(() => expect(api.deleteMedia).toHaveBeenCalledTimes(2));
    expect(api.deleteMedia.mock.calls.map(([id]) => id)).toEqual([
      "way-b",
      "way-c",
    ]);
    expect(api.undoImport).toHaveBeenCalledTimes(1);
  });

  // Mutation: leave `remainingWayIds` out of hasUndoableChange, and an import
  // that only merged has no Undo for the Ways it saved.
  it("is offered when the points all merged and only the Ways are new", async () => {
    api.bulkPlaceImport.mockResolvedValueOnce({
      batchId: "b",
      created: 0,
      merged: 0,
      merges: [],
      skipped: 0,
      errors: [],
      warnings: [],
    });
    render(dialog([], WAYPOINTS, ["way-a"]));
    await screen.findByText("Import complete");
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
  });
});

describe("UnifiedImportDialog, a CSV import and then waypoints", () => {
  const load = async (files: File[]) => {
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      fireEvent.change(input, { target: { files } });
    });
  };

  // Mutation: read `tripFile` and the skipped rows from state in startWaypoints,
  // and a waypoint import chains into the earlier CSV's trip stage.
  it("carries nothing over from a CSV left half done", async () => {
    const { rerender } = render(dialog([], null));
    await load([
      new File(
        [
          "name,latitude,longitude\nAnchor,-33.1,150.1\nBad,not-a-number,150.1\n",
        ],
        "places.csv",
      ),
      new File(["Place,Date\nAnchor,01/02/2020\n"], "trips.csv"),
    ]);
    await screen.findByRole("heading", { name: /^Trip columns/ });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/ready to import/);
    expect(document.querySelector("dialog")!.textContent).toContain("row 3");
    rerender(dialog([], null, [], { open: false }));
    rerender(dialog([], WAYPOINTS));
    await screen.findByText("Import complete");
    expect(api.apiFetch).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")!.textContent).not.toMatch(/row 3/i);
    expect(screen.queryByText(/trips/i)).toBeNull();
  });
});

describe("UnifiedImportDialog, a CSV of places", () => {
  const csv =
    "name,latitude,longitude,placeType\nAnchor,-33.127,150.1,Marker\n";
  const load = async (content: string) => {
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    const file = new File([content], "places.csv", { type: "text/csv" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    await screen.findByRole("heading", { name: /^Place columns/ });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
  };

  // Mutation: build the CSV's candidates from every place, not those of the type.
  it("is matched against the places of its own type only", async () => {
    render(dialog([placeOf(CANYON)], null));
    await load(csv);
    await screen.findByText(/ready to import/);
    expect(
      screen.queryByRole("heading", { name: /Review matches/ }),
    ).toBeNull();
  });

  it("still asks when the type has a place of that name", async () => {
    render(dialog([placeOf(MARKER)], null));
    await load(csv);
    await screen.findByRole("heading", { name: /Review matches/ });
  });
});
