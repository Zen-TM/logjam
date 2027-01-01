import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADD_WAY,
  addWayFileRow,
  MAX_ROUTES_PER_PLACE,
  IMPORT_SENTENCES,
  MAP_POINT,
  NSW_REGION,
  PLACE_PAGE,
  SIM_NZ,
  sharpenOffer,
} from "@logjam/shared";
import type { TPlace, TRoute } from "../../../placeUtils";
import PlaceDetailPanel from "./PlaceDetailPanel";

const toast = vi.hoisted(() => ({
  done: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("../../gauges/useGauges", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../gauges/useGauges")>()),
  useGauges: () => ({ file: null, failed: false, now: Date.now() }),
}));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => toast }));
const api = vi.hoisted(() => ({
  getPlaceDetail: vi.fn(),
  getPlaceShares: vi.fn(async () => []),
  updateRoute: vi.fn(async () => ({})),
  createRoute: vi.fn(async () => ({ id: "made" })),
  deleteRoute: vi.fn(async () => {}),
  deleteMedia: vi.fn(async () => {}),
  blockUser: vi.fn(async () => ({})),
  reportUser: vi.fn(async () => {}),
  files: [] as unknown[],
  useStandaloneFiles: () => ({ files: api.files, loaded: true, error: null }),
}));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  ...api,
}));

// jsdom has no matchMedia, ResizeObserver, scrollIntoView or modal <dialog>.
beforeEach(() => {
  api.getPlaceDetail.mockResolvedValue({ tripLogs: [], media: [] });
  api.files = [];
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
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const place = {
  id: "p1",
  ownerId: "alice",
  name: "Claustral",
  altNames: [],
  latitude: -33.71234,
  longitude: 150.31188,
  elevation: null,
  placeTypeId: "b0000000-0000-4000-8000-000000000001",
  notes: null,
  fieldValues: {},
  media: [],
  sharedWith: [],
} as unknown as TPlace;

const noop = vi.fn();

const panelProps: ComponentProps<typeof PlaceDetailPanel> = {
  place: place,
  places: [place],
  isOwnedPlace: true,
  friends: [],
  onRefetch: noop,
  onRefetchShared: noop,
  onRefetchFriends: noop,
  onRefetchNotifications: noop,
  setSelectedPlaceID: noop,
  onPickCoords: noop,
  pickingCoords: false,
  onCancelPickCoords: noop,
  onBack: noop,
  onOpenTrip: noop,
  onMakeMap: noop,
  sharpenFor: () => sharpenOffer(NSW_REGION),
  onExportPlace: noop,
  onWaysChanged: noop,
  verbRequest: null,
  onVerbRequestConsumed: noop,
  customFieldDefs: [],
  placeTypes: [],
  onCustomFieldDefsChange: noop,
  placeCustomFieldDefs: [],
  onPlaceCustomFieldDefsChange: noop,
  onQuotaChanged: noop,
  onRefetchTripLogs: noop,
  onAfterDelete: noop,
  routes: [],
  currentUserId: "alice",
  onFocusBounds: noop,
  onOpenRoute: noop,
  onRoutesChanged: noop,
  onDrawRoute: noop,
  onFocusPoint: vi.fn(),
  pointFocus: null,
  onPointFocused: vi.fn(),
};

function renderPanel(
  props: Partial<ComponentProps<typeof PlaceDetailPanel>> = {},
) {
  return render(<PlaceDetailPanel {...panelProps} {...props} />);
}

describe("the place panel's coordinates", () => {
  // Mutation: drop `onCopy` from the Coordinates stat (or bring back a separate
  // copy button), and pressing the coordinates writes nothing.
  it("copy where they are pressed, with the place page's sentence", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: /^Coordinates: .*\. Copy$/ }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("-33.71234, 150.31188"),
    );
    expect(toast.done).toHaveBeenCalledWith(MAP_POINT.copy.coordinatesCopied);
  });

  // Mutation: show `[coordinates]` in place of positionFacts under Position,
  // and the place page loses the grid reference "What is here?" gives.
  it("have the grid reference under them, copied the same way", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Grid reference: MGA 56 250888 6266493. Copy",
      }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("MGA 56 250888 6266493"),
    );
    expect(toast.done).toHaveBeenCalledWith(MAP_POINT.copy.gridReferenceCopied);
  });
});

// jsdom has no Popover API, which the actions menu opens with.
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});

describe("the place page's Sharpen an area here", () => {
  const verb = () =>
    fireEvent.click(
      screen.getByRole("button", { name: `Actions for ${place.name}` }),
    );

  // Mutation: leave the unavailable argument out of `placeVerbEntries` in
  // PlaceDetailPanel.tsx, and the verb runs over ground with no sharpening.
  it("says Not available here where the place's region cannot sharpen", () => {
    const onMakeMap = vi.fn();
    renderPanel({ sharpenFor: () => sharpenOffer(SIM_NZ), onMakeMap });
    verb();
    const item = screen.getByRole("menuitem", {
      name: /^Sharpen an area here, Not available here\. /,
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Not available here");
    fireEvent.click(item);
    expect(onMakeMap).not.toHaveBeenCalled();
  });

  // Mutation: mark the verb unavailable whatever the offer says, and New
  // South Wales, the only region in prod, loses it.
  it("is the verb it was where the region can", () => {
    const onMakeMap = vi.fn();
    renderPanel({ sharpenFor: () => sharpenOffer(NSW_REGION), onMakeMap });
    verb();
    const item = screen.getByRole("menuitem", { name: "Sharpen an area here" });
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    expect(onMakeMap).toHaveBeenCalledWith(place, "topo");
  });
});

describe("the place panel's river gauge", () => {
  // Mutation: draw the gauge section whatever `gaugeFeedAt` says, and a place
  // in no region with a gauge feed offers gauges from another region's.
  it("is offered to the owner where the place's region has a feed, and nowhere else", () => {
    const { unmount } = renderPanel();
    expect(screen.queryByText(PLACE_PAGE.copy.chooseGauge)).not.toBeNull();
    unmount();
    const elsewhere = { ...place, latitude: -45.1, longitude: 169.2 };
    renderPanel({ place: elsewhere, places: [elsewhere] });
    expect(screen.queryByText(PLACE_PAGE.copy.chooseGauge)).toBeNull();
  });
});

const route = (over: Partial<TRoute>): TRoute => ({
  id: "r1",
  ownerId: "alice",
  placeId: null,
  name: "Claustral line",
  color: "#fff",
  points: [
    [-33.7, 150.3],
    [-33.71, 150.31],
  ],
  anchors: null,
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("adding a route from the place page", () => {
  // Mutation: render the button without `isOwnedPlace &&`, or drop the
  // `AddWayDialog` from the Route section, and this goes red.
  it("offers the five sources an owner has, with Logjam GPS's words", async () => {
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: ADD_WAY.copy.title }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: ADD_WAY.copy.title,
    });
    for (const title of [
      ADD_WAY.copy.routeTitle,
      ADD_WAY.copy.drawTitle,
      ADD_WAY.copy.trackTitle,
      ADD_WAY.copy.importTitle,
      "Choose a file",
    ])
      expect(
        within(dialog).getByRole("button", { name: new RegExp(title) }),
      ).toBeTruthy();
  });

  // Mutation: drop `onDrawRoute(current.id)` from the dialog's draw row, or
  // pass another id: the pen would arm for no place, or the wrong one.
  it("hands the map's pen this place when asked to draw", async () => {
    const onDrawRoute = vi.fn();
    renderPanel({ onDrawRoute });
    fireEvent.click(
      await screen.findByRole("button", { name: ADD_WAY.copy.title }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: ADD_WAY.copy.title,
    });
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: new RegExp(ADD_WAY.copy.drawTitle),
      }),
    );
    expect(onDrawRoute).toHaveBeenCalledWith("p1");
  });

  // Mutation: drop the `isOwnedPlace` guard, and a sharee is offered a write
  // the API refuses.
  it("gives a sharee no button", async () => {
    renderPanel({ isOwnedPlace: false });
    await screen.findByText(PLACE_PAGE.copy.routeEmpty);
    expect(
      screen.queryByRole("button", { name: ADD_WAY.copy.title }),
    ).toBeNull();
  });

  // Mutation: point the write at the wrong id, or skip `updateRoute`.
  it("links a drawn route of the user's own, and not someone else's", async () => {
    const onRoutesChanged = vi.fn();
    renderPanel({
      routes: [
        route({ id: "mine", name: "Mine" }),
        route({ id: "theirs", name: "Theirs", ownerId: "bob" }),
      ],
      onRoutesChanged,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: ADD_WAY.copy.title }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: new RegExp(ADD_WAY.copy.routeTitle),
      }),
    );
    expect(screen.queryByRole("button", { name: /Theirs/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Mine/ }));
    await waitFor(() =>
      expect(api.updateRoute).toHaveBeenCalledWith("mine", { placeId: "p1" }),
    );
    expect(toast.done).toHaveBeenCalledWith(ADD_WAY.copy.routeDone);
    expect(onRoutesChanged).toHaveBeenCalled();
  });

  // Mutation: list only the first route, or have the dialog treat a drawn
  // route as an incumbent again.
  it("lists every route and adds another without replacing one", async () => {
    renderPanel({
      routes: [
        route({ id: "in", name: "Walk in", placeId: "p1" }),
        route({ id: "out", name: "Long exit", placeId: "p1" }),
        route({ id: "new", name: "New line" }),
      ],
    });
    expect(await screen.findByText("Walk in")).toBeTruthy();
    expect(screen.getByText("Long exit")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ADD_WAY.copy.title }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: new RegExp(ADD_WAY.copy.routeTitle),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /New line/ }));
    await waitFor(() =>
      expect(api.updateRoute.mock.calls).toEqual([["new", { placeId: "p1" }]]),
    );
    expect(screen.queryByRole("button", { name: "Replace" })).toBeNull();
  });

  // Mutation: drop `routesFull` from any of the dialog's five source rows.
  it("disables every source row on a full place", async () => {
    renderPanel({
      routes: Array.from({ length: MAX_ROUTES_PER_PLACE }, (_, i) =>
        route({ id: `r${i}`, name: `Line ${i}`, placeId: "p1" }),
      ),
    });
    fireEvent.click(
      await screen.findByRole("button", { name: ADD_WAY.copy.title }),
    );
    for (const title of [
      ADD_WAY.copy.routeTitle,
      ADD_WAY.copy.drawTitle,
      ADD_WAY.copy.trackTitle,
      ADD_WAY.copy.importTitle,
      addWayFileRow("web").title,
    ]) {
      const row = await screen.findByRole("button", {
        name: new RegExp(title),
      });
      expect(
        row.hasAttribute("disabled") ||
          row.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    }
  });

  /** A made-up line, padded to `size` bytes. */
  const gpxFile = (name = "line.gpx", size = 0) => {
    const xml =
      '<gpx><trk><trkseg><trkpt lat="-33.6" lon="150.3"/>' +
      '<trkpt lat="-33.61" lon="150.31"/></trkseg></trk></gpx>';
    return new File([xml.padEnd(size)], name);
  };

  const pick = async (file: File) => {
    fireEvent.click(
      await screen.findByRole("button", { name: ADD_WAY.copy.title }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: ADD_WAY.copy.title,
    });
    fireEvent.change(dialog.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    return dialog;
  };

  // Mutation: upload the picked file onto the place again, or skip the
  // extension check.
  it("makes a route from a picked GPX, and refuses anything else", async () => {
    renderPanel();
    const dialog = await pick(
      new File(["x"], "pic.png", { type: "image/png" }),
    );
    expect(
      await within(dialog).findByText(IMPORT_SENTENCES.unsupportedExtension),
    ).toBeTruthy();
    expect(api.createRoute).not.toHaveBeenCalled();

    fireEvent.change(dialog.querySelector('input[type="file"]')!, {
      target: { files: [gpxFile()] },
    });
    await waitFor(() => expect(api.createRoute).toHaveBeenCalledTimes(1));
    expect(api.createRoute).toHaveBeenCalledWith(
      expect.objectContaining({ name: "line", placeId: "p1" }),
    );
  });

  // Mutation: move the size check after the read.
  it("refuses an oversize file", async () => {
    renderPanel();
    const big = gpxFile("big.gpx");
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    const dialog = await pick(big);
    expect(
      await within(dialog).findByText(IMPORT_SENTENCES.tooLarge),
    ).toBeTruthy();
    expect(api.createRoute).not.toHaveBeenCalled();
  });

  // Mutation: drop `onFilled()` from the catch, and routes written before the
  // failure are not on the page.
  it("keeps the dialog open with the banner, and refreshes, when the write fails", async () => {
    api.createRoute.mockRejectedValueOnce(new Error("boom"));
    const onRoutesChanged = vi.fn();
    renderPanel({ onRoutesChanged });
    const dialog = await pick(gpxFile());
    expect(await within(dialog).findByText(ADD_WAY.copy.failed)).toBeTruthy();
    expect(onRoutesChanged).toHaveBeenCalled();
    expect(toast.done).not.toHaveBeenCalled();
  });
});

// The edit dialog's Route section is the place page's own, so the same
// "Add a way" dialog opens from it.
describe("adding a route from the edit dialog", () => {
  const editDialog = () => screen.findByRole("dialog", { name: "Edit place" });

  // Mutation: give PlaceDialog back its own route uploader, or drop the
  // `routeSlot` prop from the panel's PlaceDialog, and the dialog has no "Add a
  // way" button; keep the form open (`open={open && !addingWay}`), and it
  // stands under the dialog.
  it("opens the place page's Add a way dialog, and links a drawn route", async () => {
    const onRoutesChanged = vi.fn();
    renderPanel({
      verbRequest: { id: "edit" },
      routes: [route({ id: "mine", name: "Mine" })],
      onRoutesChanged,
    });
    const dialog = await editDialog();
    fireEvent.click(
      await within(dialog).findByRole("button", { name: ADD_WAY.copy.title }),
    );
    const addWay = await screen.findByRole("dialog", {
      name: ADD_WAY.copy.title,
    });
    // One modal at a time: the form steps aside, and is back after.
    expect(screen.queryByRole("dialog", { name: "Edit place" })).toBeNull();
    fireEvent.click(
      within(addWay).getByRole("button", {
        name: new RegExp(ADD_WAY.copy.routeTitle),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Mine/ }));
    await waitFor(() =>
      expect(api.updateRoute).toHaveBeenCalledWith("mine", { placeId: "p1" }),
    );
    expect(onRoutesChanged).toHaveBeenCalled();
  });

  // Mutation: hand the pen over without `setShowEdit(false)`.
  it("closes the dialog to hand the map's pen this place", async () => {
    const onDrawRoute = vi.fn();
    renderPanel({ verbRequest: { id: "edit" }, onDrawRoute });
    const dialog = await editDialog();
    fireEvent.click(
      await within(dialog).findByRole("button", { name: ADD_WAY.copy.title }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: new RegExp(ADD_WAY.copy.drawTitle),
      }),
    );
    expect(onDrawRoute).toHaveBeenCalledWith("p1");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit place" })).toBeNull(),
    );
  });

  // Mutation: drop `drawBlockedReason` for a dirty form (the row is then
  // pressable and closes the dialog on unsaved edits), or drop the row there
  // (DESIGN.md §5: disabled with a reason, not absent).
  it("keeps the pen's row, disabled with a reason, once the form holds edits", async () => {
    const onDrawRoute = vi.fn();
    renderPanel({ verbRequest: { id: "edit" }, onDrawRoute });
    const dialog = await editDialog();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /^Name/ }), {
      target: { value: "Claustral Canyon" },
    });
    fireEvent.click(
      await within(dialog).findByRole("button", { name: ADD_WAY.copy.title }),
    );
    const addWay = await screen.findByRole("dialog", {
      name: ADD_WAY.copy.title,
    });
    const draw = within(addWay).getByRole("button", {
      name: new RegExp(ADD_WAY.copy.drawTitle),
    });
    expect(draw.getAttribute("aria-disabled")).toBe("true");
    // jsdom has no Popover API: the tooltip needs these to open.
    HTMLElement.prototype.showPopover = () => {};
    HTMLElement.prototype.hidePopover = () => {};
    fireEvent.focus(draw);
    expect(await screen.findByText("Save your changes first.")).toBeTruthy();
    fireEvent.click(draw);
    expect(onDrawRoute).not.toHaveBeenCalled();
    fireEvent.click(within(addWay).getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("dialog", { name: "Edit place" }),
    ).toBeTruthy();
    expect(
      within(addWay).getByRole("button", {
        name: new RegExp(ADD_WAY.copy.routeTitle),
      }),
    ).toBeTruthy();
  });
});

// "Open way" leaves the place page, and the edit dialog goes with it.
describe("the edit dialog's Open way", () => {
  const editDialog = () => screen.findByRole("dialog", { name: "Edit place" });
  const withRoute = {
    routes: [route({ id: "r1", name: "Claustral line", placeId: "p1" })],
  };
  const openWay = (dialog: HTMLElement) =>
    within(dialog).findByRole("button", { name: "Open way" });

  // Mutation: drop `leaveBlockedReason` from the Open way button, and a press
  // with edits typed unmounts the dialog and loses them unasked.
  it("waits while the form holds edits, and the dialog stays", async () => {
    const onOpenRoute = vi.fn();
    renderPanel({ verbRequest: { id: "edit" }, onOpenRoute, ...withRoute });
    const dialog = await editDialog();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /^Name/ }), {
      target: { value: "Claustral Canyon" },
    });
    const button = await openWay(dialog);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(onOpenRoute).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit place" })).toBeTruthy();
  });

  it("opens the way while the form is clean", async () => {
    const onOpenRoute = vi.fn();
    renderPanel({ verbRequest: { id: "edit" }, onOpenRoute, ...withRoute });
    fireEvent.click(await openWay(await editDialog()));
    expect(onOpenRoute).toHaveBeenCalledWith(
      expect.objectContaining({ id: "r1" }),
    );
  });
});

describe("a place someone shared with you", () => {
  const shared = { ...place, ownerId: "bob" } as TPlace;
  const bob = { id: "bob", username: "bob", friendshipId: "f1" } as never;
  // An earlier test swaps in a stub that leaves the menu closed.
  beforeEach(() => {
    HTMLElement.prototype.showPopover = function (this: HTMLElement) {
      this.removeAttribute("popover");
    };
  });
  const open = (props: Parameters<typeof renderPanel>[0] = {}) => {
    renderPanel({
      place: shared,
      places: [shared],
      isOwnedPlace: false,
      friends: [bob],
      ...props,
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Actions for ${place.name}` }),
    );
  };

  // Mutation: call `blockUser` before the confirm, send another id than the
  // owner's, skip a refetch, or leave the panel open.
  it("blocks the owner after asking, refetches and closes the panel", async () => {
    const onRefetchShared = vi.fn();
    const onRefetchFriends = vi.fn();
    const onRefetchNotifications = vi.fn();
    const setSelectedPlaceID = vi.fn();
    const onAfterDelete = vi.fn();
    open({
      onRefetchShared,
      onRefetchFriends,
      onRefetchNotifications,
      setSelectedPlaceID,
      onAfterDelete,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Block the owner" }));
    expect(api.blockUser).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Block" }));

    await waitFor(() => expect(api.blockUser).toHaveBeenCalledWith("bob"));
    await waitFor(() => expect(onAfterDelete).toHaveBeenCalled());
    expect(onRefetchShared).toHaveBeenCalled();
    expect(onRefetchFriends).toHaveBeenCalled();
    expect(onRefetchNotifications).toHaveBeenCalled();
    expect(setSelectedPlaceID).toHaveBeenCalledWith(null);
  });

  // Mutation: drop `item` from the target in the `report` runner, and the
  // report names the person alone.
  it("reports the place, naming it", async () => {
    open();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Report this place" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Send report" }));

    await waitFor(() =>
      expect(api.reportUser).toHaveBeenCalledWith({
        userId: "bob",
        item: { type: "place", id: "p1" },
      }),
    );
  });
});

describe("the place panel's notes", () => {
  // Mutation: draw `current.notes` as a raw paragraph again, and Markdown in a
  // note (shared with a sharee too) shows as typed.
  it("draw as Markdown through NoteBody", async () => {
    const { container } = renderPanel({
      place: { ...place, notes: "**a**" } as TPlace,
    });
    await waitFor(() =>
      expect(container.querySelector("strong")?.textContent).toBe("a"),
    );
  });
});
