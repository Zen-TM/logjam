import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADD_WAY,
  GAUGE_PREFIX,
  gaugeLatestPath,
  routeTripFile,
} from "@logjam/shared";
import { getTripLog, type TTripLog } from "../../../placeUtils";
import TripDetailPanel from "./TripDetailPanel";
import { uploadTripTrack } from "../../dialogs/tripWayModel";

vi.mock("../../feedback/ToastProvider", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  getTripLog: vi.fn(async () => ({ media: [] })),
  useRoutes: () => ({
    routes: [
      { id: "r1", name: "Synthetic approach", ownerId: null, points: [] },
    ],
  }),
  useStandaloneFiles: () => ({ files: [], loaded: true, error: null }),
}));
vi.mock("../../dialogs/TripLogDialog", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>Close the form</button>
  ),
}));
vi.mock("../../dialogs/tripWayModel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../dialogs/tripWayModel")>()),
  uploadTripTrack: vi.fn(async () => ({
    id: "m1",
    mediaType: "application/gpx+xml",
    filename: "Synthetic approach.gpx",
    fileSizeBytes: routeTripFile({ name: "Synthetic approach", points: [] })
      .sizeBytes,
    displayUrl: "https://files.test/copy.gpx",
  })),
}));

// jsdom has no matchMedia, ResizeObserver, scrollIntoView, popover or modal
// <dialog>.
beforeEach(() => {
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
  Element.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const trip = {
  id: "t1",
  date: "2026-03-01T00:00:00.000Z",
  notes: "**a**",
  places: [],
  types: [],
  fieldValues: {},
  media: [],
} as unknown as TTripLog;

describe("the trip panel's notes", () => {
  // Mutation: draw `trip.notes` as a raw paragraph again, and Markdown in a
  // trip's notes shows as typed.
  it("draw as Markdown through NoteBody", () => {
    const noop = vi.fn();
    const { container } = render(
      <TripDetailPanel
        tripLog={trip}
        places={[]}
        customFieldDefs={[]}
        onCustomFieldDefsChange={noop}
        existingTripTypes={[]}
        onBack={noop}
        onOpenPlace={noop}
        onRefetchTripLogs={noop}
        onRefetchPlaces={noop}
        onQuotaChanged={noop}
        onPickCoords={noop}
        pickingCoords={false}
        onAfterDelete={noop}
      />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("a");
  });
});

describe("the trip panel's river gauge", () => {
  const inNsw = {
    id: "p1",
    latitude: -33.7,
    longitude: 150.3,
    gaugeId: "900001",
  };
  const outside = {
    id: "p2",
    latitude: -45.1,
    longitude: 169.2,
    gaugeId: "900002",
  };
  const panel = (places: object[]) => {
    const noop = vi.fn();
    render(
      <TripDetailPanel
        tripLog={{
          ...trip,
          places: (places as { id: string }[]).map(({ id }) => ({
            id,
            name: id,
          })),
        }}
        places={places as never}
        customFieldDefs={[]}
        onCustomFieldDefsChange={noop}
        existingTripTypes={[]}
        onBack={noop}
        onOpenPlace={noop}
        onRefetchTripLogs={noop}
        onRefetchPlaces={noop}
        onQuotaChanged={noop}
        onPickCoords={noop}
        pickingCoords={false}
        onAfterDelete={noop}
      />,
    );
  };

  // Mutation: read `GAUGE_PREFIX` for every gauge (not the feed of its place's
  // region), and a trip's gauge outside every feed asks the NSW file for it.
  it("reads the feed of each gauge's place, and asks for none of a place outside every region", () => {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    panel([outside]);
    expect(fetch).not.toHaveBeenCalled();
    panel([outside, inNsw]);
    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      `/${gaugeLatestPath(GAUGE_PREFIX)}`,
      `/${GAUGE_PREFIX}history/900001.json`,
    ]);
  });
});

// The page adds what the place page adds. Mutation: drop the Add a way button,
// or `onRefetchTripLogs` from `handleMediaAdded`; drop the `canManageMedia`
// guard and a page that may not edit offers it.
describe("the trip panel's Add a way", () => {
  function panel(canManageMedia: boolean, refetch = vi.fn(), shown = trip) {
    const noop = vi.fn();
    return (
      <TripDetailPanel
        tripLog={shown}
        places={[]}
        customFieldDefs={[]}
        onCustomFieldDefsChange={noop}
        existingTripTypes={[]}
        onBack={noop}
        onOpenPlace={noop}
        onRefetchTripLogs={refetch}
        onRefetchPlaces={noop}
        onQuotaChanged={noop}
        onPickCoords={noop}
        pickingCoords={false}
        onAfterDelete={noop}
        canManageMedia={canManageMedia}
      />
    );
  }
  const button = () =>
    screen.queryByRole("button", { name: ADD_WAY.copy.title });

  it("is not offered on a trip that can't be edited", () => {
    render(panel(false));
    expect(button()).toBeNull();
  });

  it("copies a route onto the trip and refreshes the lists", async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const copy = routeTripFile({ name: "Synthetic approach", points: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(copy.text)),
    );
    const refetch = vi.fn();
    render(panel(true, refetch));
    // Nothing is pickable until the trip's files have loaded.
    await act(async () => {});
    fireEvent.click(button()!);
    fireEvent.click(
      screen.getByRole("button", { name: ADD_WAY.copy.routeTitle }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Synthetic approach" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(uploadTripTrack).toHaveBeenCalledWith(
      "t1",
      expect.any(File),
      undefined,
    );
    // Mutation: stop passing the page's media to the picker.
    fireEvent.click(button()!);
    fireEvent.click(
      screen.getByRole("button", { name: ADD_WAY.copy.routeTitle }),
    );
    expect(screen.getByText(ADD_WAY.copy.alreadyOnTrip)).toBeTruthy();
  });

  // Mutation: drop `mediaLoading` from the picker's `busy`, or let the last
  // trip's answer end this one's loading.
  it("offers no way until this trip's own files have loaded", async () => {
    type Full = Awaited<ReturnType<typeof getTripLog>>;
    const answers: ((full: Full) => void)[] = [];
    const pending = () => new Promise<Full>((resolve) => answers.push(resolve));
    vi.mocked(getTripLog)
      .mockImplementationOnce(pending)
      .mockImplementationOnce(pending);
    const { rerender } = render(panel(true));
    rerender(panel(true, vi.fn(), { ...trip, id: "t2" }));
    fireEvent.click(button()!);
    const source = () =>
      screen.getByRole<HTMLButtonElement>("button", {
        name: ADD_WAY.copy.routeTitle,
      });
    expect(source().disabled).toBe(true);
    await act(async () => answers[0]({ ...trip, media: [] } as Full));
    expect(source().disabled).toBe(true);
    await act(async () => answers[1]({ ...trip, media: [] } as Full));
    expect(source().disabled).toBe(false);
  });

  // The form adds and removes files at once, whether or not it is saved.
  // Mutation: only close the form in onClose, and a way added there is still
  // offered here.
  it("reads the trip's files again when the edit form closes unsaved", async () => {
    render(panel(true));
    await act(async () => {});
    const reads = vi.mocked(getTripLog).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^Actions/ }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: /Edit/, hidden: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close the form" }));
    // Mutation: drop `setMediaLoading(true)` there, and a way just added can be
    // picked again until the answer comes.
    screen.getByText("Loading files…");
    await act(async () => {});
    expect(screen.queryByText("Loading files…")).toBeNull();
    expect(vi.mocked(getTripLog).mock.calls.length).toBe(reads + 1);
  });

  // Mutation: close the dialog from a source's list, or leave the title alone.
  it("backs out of a source's list to the sources, naming the step", async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    render(panel(true));
    await act(async () => {});
    fireEvent.click(button()!);
    fireEvent.click(
      screen.getByRole("button", { name: ADD_WAY.copy.routeTitle }),
    );
    const dialog = screen.getByRole("dialog", {
      name: ADD_WAY.copy.routeTitle,
    });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(dialog.getAttribute("open")).not.toBeNull();
    screen.getByRole("dialog", { name: ADD_WAY.copy.title });
  });
});
