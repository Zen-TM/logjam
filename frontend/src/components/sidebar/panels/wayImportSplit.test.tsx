import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IMPORT_PREVIEW,
  MAX_PLACE_POINTS,
  parseVectorImport,
  SYSTEM_PLACE_TYPE_IDS,
  WAY_IMPORT,
  type PlannedPlace,
} from "@logjam/shared";
import type { TPlace, TPlaceType } from "../../../placeUtils";
import { useWayImport } from "./useWayImport";

const api = vi.hoisted(() => ({
  uploadMedia: vi.fn(async (upload: { displayName?: string }) => ({
    id: `id-${upload.displayName}`,
  })),
  getPlaceDetail: vi.fn(),
  updatePlace:
    vi.fn<(id: string, data: { points?: unknown }) => Promise<unknown>>(),
}));
const plans = vi.hoisted(() => ({ uploadPlanFile: vi.fn(async () => ({})) }));
vi.mock("../../../plansApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../plansApi")>()),
  ...plans,
}));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  ...api,
}));
const toast = vi.hoisted(() => ({
  done: vi.fn(),
  error: vi.fn(),
  stopBusy: vi.fn(),
  busy: vi.fn(),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => toast }));

HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
}));

beforeEach(() => {
  toast.busy.mockImplementation(() => toast.stopBusy);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const MARKER = SYSTEM_PLACE_TYPE_IDS.marker;
const TYPES = [{ id: MARKER, name: "Marker" }] as TPlaceType[];

// Made-up coordinates and names.
const track = (name: string, lat: number) =>
  `<trk><name>${name}</name><trkseg><trkpt lat="${lat}" lon="150.1"/>` +
  `<trkpt lat="${lat - 0.01}" lon="150.2"/></trkseg></trk>`;
const wpt = (name: string, lat: number) =>
  `<wpt lat="${lat}" lon="150.15"><name>${name}</name></wpt>`;
const gpx = (...parts: string[]) => `<gpx>${parts.join("")}</gpx>`;
const file = (text: string, name = "ridges.gpx") => new File([text], name);

const TWO_TRACKS_AND_CAMPS = gpx(
  wpt("Camp", -33.3),
  wpt("Camp", -33.4),
  track("Ridge A", -33.1),
  track("Ridge B", -33.5),
);

function Harness({
  planId,
  onImported = () => {},
  onWaypoints = () => {},
}: {
  planId?: string;
  onImported?: () => void;
  onWaypoints?: (places: PlannedPlace[], typeId: string) => void;
}) {
  const { input } = useWayImport(onImported, planId, {
    placeTypes: TYPES,
    onPlaceTypesChange: () => {},
    placeDefs: [],
    onPlaceDefsChange: () => {},
    uiPreferences: null,
    places: [],
    onPointsChanged: () => {},
    onWaypoints,
  });
  return input;
}
const pick = (f: File) =>
  fireEvent.change(screen.getByTestId("way-import-input"), {
    target: { files: [f] },
  });
const openPreview = async (text: string, props = {}) => {
  render(<Harness {...props} />);
  pick(file(text));
  await screen.findByRole("heading", { name: "Import this file" });
};
const radio = (name: string) => screen.getByRole("radio", { name });

// A file given to Places' "Import a file". Mutation: drop `pointsAsPlaces`, or
// say `WAY_IMPORT.saved` for a file of lines only.
describe("an import from Places", () => {
  const onNothingSaved = vi.fn();
  let taken: boolean[] = [];
  beforeEach(() => {
    taken = [];
  });
  function FromPlaces({ picked }: { picked: File }) {
    const { input, importFromPlaces } = useWayImport(() => {}, undefined, {
      placeTypes: TYPES,
      onPlaceTypesChange: () => {},
      placeDefs: [],
      onPlaceDefsChange: () => {},
      uiPreferences: null,
      places: [],
      onPointsChanged: () => {},
      onWaypoints: () => {},
    });
    return (
      <>
        {input}
        <button
          onClick={() => taken.push(importFromPlaces(picked, onNothingSaved))}
        >
          give
        </button>
      </>
    );
  }
  const give = (picked: File) => {
    render(<FromPlaces picked={picked} />);
    fireEvent.click(screen.getByRole("button", { name: "give" }));
  };

  it("starts the points on Places", async () => {
    give(file(TWO_TRACKS_AND_CAMPS));
    await screen.findByRole("heading", { name: "Import this file" });
    expect(radio("As separate Places").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  // Mutation: drop either `nothingSaved.current?.()`, or call it on success.
  it("tells the caller when the file cannot be read", async () => {
    give(file("not a map", "ridges.gpx"));
    await waitFor(() => expect(onNothingSaved).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalled();
  });

  it("tells the caller when the preview is cancelled", async () => {
    give(file(TWO_TRACKS_AND_CAMPS));
    await screen.findByRole("heading", { name: "Import this file" });
    expect(onNothingSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onNothingSaved).toHaveBeenCalledTimes(1);
  });

  it("keeps quiet when points go on to Places", async () => {
    give(file(gpx(wpt("Camp", -33.3))));
    await screen.findByRole("heading", { name: "Import this file" });
    fireEvent.click(screen.getByRole("button", { name: "Import 1 Place" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Import this file" }),
      ).toBeNull(),
    );
    expect(onNothingSaved).not.toHaveBeenCalled();
  });

  // Mutation: return nothing from `start`, or true while one is running.
  it("says a second file was not taken", async () => {
    give(file(TWO_TRACKS_AND_CAMPS));
    fireEvent.click(screen.getByRole("button", { name: "give" }));
    expect(taken).toEqual([true, false]);
    await screen.findByRole("heading", { name: "Import this file" });
  });

  it("says a file of lines only went to Ways", async () => {
    give(file(gpx(track("Ridge A", -33.1))));
    await waitFor(() =>
      expect(toast.done).toHaveBeenCalledWith(
        WAY_IMPORT.savedInWays("Ridge A"),
      ),
    );
  });
});

describe("the import preview", () => {
  // Mutation: skip `needsImportChoice` and always open the preview, or never.
  it("is not shown for one track and no waypoints", async () => {
    render(<Harness />);
    pick(file(gpx(track("Ridge A", -33.1))));
    await waitFor(() =>
      expect(toast.done).toHaveBeenCalledWith(WAY_IMPORT.saved("Ridge A")),
    );
    expect(
      screen.queryByRole("heading", { name: "Import this file" }),
    ).toBeNull();
  });

  it("says what the file holds and opens with what it always did: one Way, waypoints on it", async () => {
    await openPreview(TWO_TRACKS_AND_CAMPS);
    expect(
      screen.getByText("This file holds 2 tracks · 2 points."),
    ).toBeTruthy();
    expect(toast.stopBusy).toHaveBeenCalledTimes(1);
    expect(api.uploadMedia).not.toHaveBeenCalled();
    expect(radio("As one Way").getAttribute("aria-checked")).toBe("true");
    expect(radio("On the Way").getAttribute("aria-checked")).toBe("true");
  });

  // Mutation: send `features: null` for a Way that leaves waypoints out.
  it("keeps the picked file when one Way holds all of it", async () => {
    const onWaypoints = vi.fn();
    await openPreview(TWO_TRACKS_AND_CAMPS, { onWaypoints });
    const button = screen.getByRole("button", { name: "Import 1 Way" });
    fireEvent.click(button);
    await waitFor(() => expect(api.uploadMedia).toHaveBeenCalledTimes(1));
    const [call] = api.uploadMedia.mock.calls[0] as unknown as [
      { file: File; displayName: string },
    ];
    expect(call.file.name).toBe("ridges.gpx");
    expect(onWaypoints).not.toHaveBeenCalled();
  });

  // Mutation: let "On the Way" stay chosen when the Ways stop being one.
  it("moves waypoints to Places when the Ways are split, and says why On the Way is off", async () => {
    await openPreview(TWO_TRACKS_AND_CAMPS);
    fireEvent.click(radio("One Way per track"));
    expect(radio("As separate Places").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(radio("On the Way").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("“On the Way” needs “As one Way”.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Import 2 Ways and 2 Places" }),
    ).toBeTruthy();
  });

  // Mutation: write every Way from the picked file's text, or in another format.
  it("saves each track as its own file in the picked format and hands the waypoints to Places", async () => {
    const onWaypoints = vi.fn();
    const onImported = vi.fn();
    await openPreview(TWO_TRACKS_AND_CAMPS, { onWaypoints, onImported });
    fireEvent.click(radio("One Way per track"));
    fireEvent.click(
      screen.getByRole("button", { name: "Import 2 Ways and 2 Places" }),
    );
    await waitFor(() => expect(onWaypoints).toHaveBeenCalledTimes(1));
    const calls = api.uploadMedia.mock.calls as unknown as [
      { file: File; displayName: string; mediaType: string; metadata: object },
    ][];
    expect(
      calls.map(([c]) => [c.displayName, c.file.name, c.mediaType]),
    ).toEqual([
      ["Ridge A", "Ridge A.gpx", "application/gpx+xml"],
      ["Ridge B", "Ridge B.gpx", "application/gpx+xml"],
    ]);
    const written = parseVectorImport(
      calls[1][0].file.name,
      await calls[1][0].file.text(),
    );
    expect(written.features).toHaveLength(1);
    expect(written.features[0].properties.name).toBe("Ridge B");
    expect(calls[1][0].metadata).toMatchObject({
      featureCount: 1,
      positionCount: 2,
    });
    expect(onWaypoints).toHaveBeenCalledWith(
      [
        { name: "Camp", latitude: -33.3, longitude: 150.15 },
        { name: "Camp", latitude: -33.4, longitude: 150.15 },
      ],
      MARKER,
      ["id-Ridge A", "id-Ridge B"],
    );
    expect(onImported).toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "Import this file" }),
    ).toBeNull();
  });

  // Mutation: test `onWay` before `choice.ways === "none"` in waypointsHint, or
  // drop the `options.ways.length` guard.
  it("says why the points stay only when the Ways were left out", async () => {
    await openPreview(TWO_TRACKS_AND_CAMPS);
    fireEvent.click(radio("As separate Places"));
    expect(screen.queryByText(IMPORT_PREVIEW.pointsKept)).toBeNull();
    fireEvent.click(screen.getAllByRole("radio", { name: "Don't import" })[0]);
    expect(screen.getByText(IMPORT_PREVIEW.pointsKept)).toBeTruthy();
    cleanup();
    await openPreview(gpx(wpt("Camp", -33.3)));
    expect(screen.queryByText(IMPORT_PREVIEW.pointsKept)).toBeNull();
    expect(screen.queryByText(IMPORT_PREVIEW.onWayNeedsOne)).toBeNull();
  });

  // Mutation: guard waysHint on `options.ways.length` rather than on the Ways
  // having a "Don't import" chip; a lines-only file then says points are left out.
  it("says why the Ways stay only when the file has points to leave out", async () => {
    await openPreview(gpx(track("Ridge A", -33.1), track("Ridge B", -33.5)));
    expect(screen.queryByText(IMPORT_PREVIEW.waysKept)).toBeNull();
    cleanup();
    await openPreview(TWO_TRACKS_AND_CAMPS);
    expect(screen.queryByText(IMPORT_PREVIEW.waysKept)).toBeNull();
    fireEvent.click(radio("As separate Places"));
    fireEvent.click(screen.getAllByRole("radio", { name: "Don't import" })[1]);
    expect(screen.getByText(IMPORT_PREVIEW.waysKept)).toBeTruthy();
  });

  // Mutation: leave `open` true on the preview while the new-type flow is up.
  it("steps aside for the new Place type dialogs", async () => {
    await openPreview(gpx(wpt("Camp", -33.3)));
    fireEvent.change(screen.getByRole("combobox", { name: "Place type" }), {
      target: { value: "new" },
    });
    expect(
      screen.queryByRole("heading", { name: IMPORT_PREVIEW.title }),
    ).toBeNull();
  });

  // Mutation: name the file `${way.name}.${format}` again, and a track called
  // "../a:b" is a path.
  it("names a split file safely whatever the track is called", async () => {
    const onWaypoints = vi.fn();
    await openPreview(
      gpx(track("../a:b", -33.1), track("Ridge B", -33.5), wpt("Camp", -33.3)),
      { onWaypoints },
    );
    fireEvent.click(radio("One Way per track"));
    fireEvent.click(
      screen.getByRole("button", { name: "Import 2 Ways and 1 Place" }),
    );
    await waitFor(() => expect(onWaypoints).toHaveBeenCalled());
    const [[first]] = api.uploadMedia.mock.calls as unknown as [
      [{ file: File; displayName: string }],
    ];
    expect(first.displayName).toBe("../a:b");
    expect(first.file.name).toBe("a b.gpx");
  });

  // Mutation: let "Don't import" for the Ways still save one.
  it("saves no Way when the Ways are dropped", async () => {
    const onWaypoints = vi.fn();
    await openPreview(TWO_TRACKS_AND_CAMPS, { onWaypoints });
    fireEvent.click(radio("As separate Places"));
    fireEvent.click(screen.getAllByRole("radio", { name: "Don't import" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Import 2 Places" }));
    await waitFor(() => expect(onWaypoints).toHaveBeenCalled());
    expect(api.uploadMedia).not.toHaveBeenCalled();
  });

  // Mutation: show the Points chips when "As separate Places" is the only one.
  it("asks only the Place type for a file of points", async () => {
    const onWaypoints = vi.fn();
    await openPreview(gpx(wpt("Camp", -33.3), wpt("Spring", -33.4)), {
      onWaypoints,
    });
    expect(
      screen.queryByRole("radiogroup", { name: "What the tracks become" }),
    ).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByRole("combobox", { name: "Place type" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import 2 Places" }));
    await waitFor(() => expect(onWaypoints).toHaveBeenCalledTimes(1));
    expect(api.uploadMedia).not.toHaveBeenCalled();
  });

  // Mutation: keep the dialog open after a partial save, and a retry saves the
  // first Ways twice.
  it("says how many Ways were saved when one fails, and stops", async () => {
    api.uploadMedia
      .mockResolvedValueOnce({ id: "way-x" })
      .mockRejectedValueOnce(new Error("Network Error"));
    const onImported = vi.fn();
    await openPreview(TWO_TRACKS_AND_CAMPS, { onImported });
    fireEvent.click(radio("One Way per track"));
    fireEvent.click(
      screen.getByRole("button", { name: "Import 2 Ways and 2 Places" }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0][0]).toMatch(/^Saved 1 of 2 Ways\. /);
    expect(onImported).toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "Import this file" }),
    ).toBeNull();
  });

  // Mutation: open the preview for an import into a plan.
  it("is skipped for an import into a plan, which stays one Way", async () => {
    render(<Harness planId="p1" />);
    pick(file(TWO_TRACKS_AND_CAMPS));
    await waitFor(() => expect(plans.uploadPlanFile).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByRole("heading", { name: "Import this file" }),
    ).toBeNull();
    expect(api.uploadMedia).not.toHaveBeenCalled();
  });
});

// A file's points onto a place (ADR 0059). Mutation: save the file's points
// alone, check the cap after the Ways are saved, or have Undo empty the list.
describe("an import's points on a place", () => {
  const had = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Exit",
    latitude: -33,
    longitude: 150,
  };
  const target = {
    id: "p1",
    name: "Made-up Gully",
    altNames: [],
  } as unknown as TPlace;

  async function importOnto(points: (typeof had)[]) {
    let stored = points;
    api.getPlaceDetail.mockImplementation(async () => ({ points: stored }));
    api.updatePlace.mockImplementation(async (_id, data) => {
      stored = data.points as typeof points;
      return { points: stored };
    });
    function OntoPlace() {
      const { input } = useWayImport(() => {}, undefined, {
        placeTypes: TYPES,
        onPlaceTypesChange: () => {},
        placeDefs: [],
        onPlaceDefsChange: () => {},
        uiPreferences: null,
        places: [target],
        onPointsChanged: () => {},
        onWaypoints: () => {},
      });
      return input;
    }
    render(<OntoPlace />);
    pick(file(gpx(track("Ridge A", -33.1), wpt("Abseil 1", -33.3))));
    await screen.findByRole("heading", { name: "Import this file" });
    fireEvent.click(radio("As points on a place"));
    fireEvent.click(
      screen.getByRole("button", { name: "Import 1 Way and 1 point" }),
    );
    // Pressed with no place picked: it says so and saves nothing.
    screen.getByText("Choose a place for the points.");
    fireEvent.focus(screen.getByRole("combobox"));
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "gully" },
    });
    fireEvent.pointerDown(screen.getByRole("option"));
    fireEvent.click(
      screen.getByRole("button", { name: "Import 1 Way and 1 point" }),
    );
    return () => stored;
  }

  it("saves them after the place's own, and Undo takes back only them", async () => {
    const stored = await importOnto([had]);
    await waitFor(() => expect(api.updatePlace).toHaveBeenCalled());
    expect(stored().map((p) => p.name)).toEqual(["Exit", "Abseil 1"]);
    await waitFor(() =>
      expect(toast.done).toHaveBeenCalledWith(
        "1 point added to Made-up Gully.",
        expect.anything(),
      ),
    );
    const undo = toast.done.mock.calls.find(([, action]) => action)?.[1];
    undo.onPress();
    await waitFor(() => expect(stored()).toEqual([had]));
  });

  it("refuses more than the cap before saving anything", async () => {
    await importOnto(
      Array.from({ length: MAX_PLACE_POINTS }, (_, i) => ({
        ...had,
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      })),
    );
    await screen.findByText("A place can have up to 50 points.");
    expect(api.uploadMedia).not.toHaveBeenCalled();
    expect(api.updatePlace).not.toHaveBeenCalled();
  });
});
