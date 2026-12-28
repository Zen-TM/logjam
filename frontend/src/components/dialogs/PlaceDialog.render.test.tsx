import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADD_WAY,
  PLACE_FORM,
  parseCoordinates,
  PLACE_PAGE,
  SOURCES_FIELD_KEY,
  SYSTEM_PLACE_TYPE_IDS,
} from "@logjam/shared";

import PlaceDialog, {
  type RouteSlot,
  type RouteSlotContext,
} from "./PlaceDialog";
import { ToastProvider } from "../feedback/ToastProvider";
import {
  createPlace,
  deleteMedia,
  createRoute,
  deletePlace,
  deleteRoute,
  updatePlace,
  updateRoute,
} from "../../placeUtils";
import { ApiError } from "../../errors/ApiError";
import type { TPlace, TPlaceType, TRoute } from "../../placeUtils";

vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  getPlaceDetail: vi.fn(async () => ({ media: [] })),
  deleteMedia: vi.fn(async () => {}),
  createPlace: vi.fn(async () => ({ id: "new" })),
  updatePlace: vi.fn(async () => ({})),
  deletePlace: vi.fn(async () => {}),
  updateRoute: vi.fn(async () => ({})),
  createRoute: vi.fn(async () => ({ id: "made" })),
  deleteRoute: vi.fn(async () => {}),
  useStandaloneFiles: () => ({ files: [], loaded: true, error: null }),
}));
// The real one needs a file chooser: this one "uploads" (m1, m2, ...) on a
// press, and reports a slow one on another.
const upload = vi.hoisted(() => ({ n: 0 }));
vi.mock("../media/MediaUpload", () => ({
  default: ({
    onUploaded,
    onBusyChange,
  }: {
    onUploaded: (item: unknown) => void;
    onBusyChange: (busy: boolean) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() =>
          onUploaded({ id: `m${++upload.n}`, mediaType: "image/jpeg" })
        }
      >
        Fake upload
      </button>
      <button type="button" onClick={() => onBusyChange(true)}>
        Start slow upload
      </button>
      <button type="button" onClick={() => onBusyChange(false)}>
        Finish slow upload
      </button>
    </>
  ),
}));

// jsdom has no matchMedia, ResizeObserver, scrollIntoView or modal <dialog>.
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

afterEach(cleanup);

const CANYON = {
  id: SYSTEM_PLACE_TYPE_IDS.canyon,
  name: "Canyon",
  iconKey: "mountain",
  color: "#336699",
} as TPlaceType;

// Synthetic, like the e2e fixtures.
function place(id: string, name: string): TPlace {
  return {
    id,
    name,
    altNames: [],
    latitude: -33.74,
    longitude: 150.31,
    placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
    fieldValues: {},
  } as unknown as TPlace;
}

const WAYS = {
  routes: [
    {
      id: "r1",
      name: "Synthetic approach",
      ownerId: "me",
      placeId: null,
      points: [],
    } as unknown as TRoute,
  ],
  currentUserId: "me",
  onRoutesChanged: vi.fn(),
  onQuotaChanged: vi.fn(),
};

const OVER_SYDNEY = { west: 151, south: -34, east: 151.4, north: -33.6 };

function dialog(
  p: TPlace | null,
  mapView: typeof OVER_SYDNEY | null = null,
  open = true,
) {
  return (
    <ToastProvider>
      <PlaceDialog
        place={p}
        open={open}
        onClose={() => {}}
        onSaved={() => {}}
        onPickCoords={() => {}}
        onCancelPickCoords={() => {}}
        customFieldDefs={[]}
        onCustomFieldDefsChange={() => {}}
        placeTypes={[CANYON]}
        mapView={mapView}
        newPlaceWays={WAYS}
      />
    </ToastProvider>
  );
}

const nameBox = () =>
  screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;

// The form fills from the place when the dialog opens or is handed a DIFFERENT
// place. A refetch hands over a new object for the same place, which must not
// replace what the user has typed. Mutation: compare `place` instead of
// `place?.id` in the populate step of PlaceDialog.
describe("PlaceDialog, while open", () => {
  it("keeps unsaved edits when the same place arrives as a new object", () => {
    const { rerender } = render(dialog(place("p1", "Alpha Gorge")));
    fireEvent.change(nameBox(), { target: { value: "My edit" } });

    rerender(dialog(place("p1", "Alpha Gorge")));

    expect(nameBox().value).toBe("My edit");
  });

  it("starts over when a different place is opened", () => {
    const { rerender } = render(dialog(place("p1", "Alpha Gorge")));
    fireEvent.change(nameBox(), { target: { value: "My edit" } });

    rerender(dialog(place("p2", "Bravo Chasm")));

    expect(nameBox().value).toBe("Bravo Chasm");
  });
});

const box = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

// Mutation: give the Position field NumberField back (a decimal `inputMode`
// and `sanitizeDecimalInput`), and "GR 441 103" loses its letters.
describe("PlaceDialog, the Position field", () => {
  it("is one field with the full keyboard, and shows its example", () => {
    render(dialog(null));
    expect(box(/^Position/).getAttribute("inputmode")).toBeNull();
    expect(screen.queryByLabelText(/^Latitude/)).toBeNull();
    expect(screen.getByText(PLACE_FORM.copy.positionHint)).toBeTruthy();
  });

  // Mutation: show the read-back for every text, and a plain pair gets a line
  // that repeats it; or never, and a grid reference's zone is not shown.
  it("says how a grid reference reads, and not for a plain pair", () => {
    render(dialog(null, OVER_SYDNEY));
    fireEvent.change(box(/^Position/), { target: { value: "GR 441 103" } });
    expect(screen.getByText(/^Reads as MGA 56/)).toBeTruthy();
    expect(screen.queryByText(PLACE_FORM.copy.positionHint)).toBeNull();
    fireEvent.change(box(/^Position/), {
      target: { value: "-33.6290, 150.3156" },
    });
    expect(screen.queryByText(/^Reads as/)).toBeNull();
    expect(screen.getByText(PLACE_FORM.copy.positionHint)).toBeTruthy();
  });

  // Mutation: show the empty error on blur, and tapping "Select on map" with
  // the field focused flashes it; drop `showError`, and Save lights nothing.
  it("faults text it cannot read on leaving, and an empty field only on Save", () => {
    const { unmount } = render(dialog(null));
    fireEvent.blur(box(/^Position/));
    expect(screen.queryByText(PLACE_FORM.copy.positionMissing)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: PLACE_FORM.copy.addSubmit }),
    );
    expect(screen.getByText(PLACE_FORM.copy.positionMissing)).toBeTruthy();
    unmount();
    render(dialog(null));
    fireEvent.change(box(/^Position/), { target: { value: "-33,6290 150" } });
    expect(screen.queryByText(PLACE_FORM.copy.positionUnreadable)).toBeNull();
    fireEvent.blur(box(/^Position/));
    expect(screen.getByText(PLACE_FORM.copy.positionUnreadable)).toBeTruthy();
    fireEvent.change(box(/^Position/), { target: { value: "-33.6" } });
    expect(screen.getByText(PLACE_FORM.copy.positionLonely)).toBeTruthy();
  });

  // Mutation: read the text only on blur (a click on Save does not blur), and
  // the payload holds nothing.
  it("saves a grid reference typed and never left", async () => {
    vi.mocked(createPlace).mockClear();
    render(dialog(null, OVER_SYDNEY));
    fireEvent.change(nameBox(), { target: { value: "Water drop" } });
    fireEvent.change(box(/^Position/), { target: { value: "GR 441 103" } });
    fireEvent.click(
      screen.getByRole("button", { name: PLACE_FORM.copy.addSubmit }),
    );
    await waitFor(() => expect(createPlace).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(createPlace).mock.calls[0][0];
    const want = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    expect(sent.latitude).toBeCloseTo(want.lat, 6);
    expect(sent.longitude).toBeCloseTo(want.lon, 6);
  });

  // Mutation: seed the text from `String(place.latitude)` pieces, or leave it
  // out, and an existing place opens with a field that is empty or not a pair.
  it("opens an existing place as its decimal pair", () => {
    render(dialog(place("p1", "Alpha Gorge")));
    expect(box(/^Position/).value).toBe("-33.74, 150.31");
  });
});

// The form names its route section with the words the place page uses.
// Mutation: write it back as a literal ("Track", "No track yet.").
describe("PlaceDialog, route section", () => {
  it("says routes where the place page does", async () => {
    render(dialog(null));
    expect(
      (await screen.findByRole("heading", { name: PLACE_FORM.copy.route }))
        .textContent,
    ).toBe("Routes");
    expect(await screen.findByText(PLACE_PAGE.copy.routeEmpty)).toBeTruthy();
  });

  // The slot the page would hand over, reduced to what the form tells it.
  const slot = (ctx: RouteSlotContext): RouteSlot => ({
    section: (
      <>
        <p>{ctx.leaveBlockedReason ?? "nothing blocks a leave"}</p>
        <button type="button" onClick={() => ctx.setAddingWay(true)}>
          Add a way here
        </button>
      </>
    ),
    dialog: ctx.addingWay ? (
      <button type="button" onClick={() => ctx.setAddingWay(false)}>
        Close the way dialog
      </button>
    ) : null,
  });
  const renderEdit = () =>
    render(
      <ToastProvider>
        <PlaceDialog
          place={place("p1", "Claustral")}
          open
          onClose={() => {}}
          onSaved={() => {}}
          onPickCoords={() => {}}
          onCancelPickCoords={() => {}}
          customFieldDefs={[]}
          onCustomFieldDefsChange={() => {}}
          placeTypes={[CANYON]}
          routeSlot={slot}
        />
      </ToastProvider>,
    );

  // Mutation: render the upload for an existing place too, or ignore
  // `routeSlot`, and the place page's section is not what shows.
  it("shows the section it is handed for an existing place, saying why a leave waits once edited", async () => {
    renderEdit();
    expect(await screen.findByText("nothing blocks a leave")).toBeTruthy();
    fireEvent.change(box(/^Name/), { target: { value: "Claustral Canyon" } });
    expect(await screen.findByText("Save your changes first.")).toBeTruthy();
    expect(screen.queryByText(PLACE_PAGE.copy.routeEmpty)).toBeNull();
  });

  // Mutation: drop the `uploading > 0` arm of the reason, and a leave mid-
  // upload is offered with no word about why it should wait.
  it("says an upload is landing while one is, not that there are edits", async () => {
    renderEdit();
    await screen.findByText("nothing blocks a leave");
    fireEvent.click(screen.getAllByText("Start slow upload")[0]);
    // The Cancel button says it too: the section is the one beside the Add a way button.
    expect(
      (await screen.findByText("Add a way here")).previousElementSibling
        ?.textContent,
    ).toBe("Uploading…");
    fireEvent.click(screen.getAllByText("Finish slow upload")[0]);
    expect(await screen.findByText("nothing blocks a leave")).toBeTruthy();
  });

  // Mutation: leave `open` as the prop alone, and the form stays over the Add a
  // way dialog; or reset the form when it returns, and the typed name is lost.
  it("steps aside while the way dialog is open, and is as it was after", async () => {
    renderEdit();
    fireEvent.change(box(/^Name/), { target: { value: "Claustral Canyon" } });
    fireEvent.click(await screen.findByText("Add a way here"));
    await screen.findByText("Close the way dialog");
    expect(screen.queryByRole("dialog", { name: "Edit place" })).toBeNull();
    fireEvent.click(screen.getByText("Close the way dialog"));
    expect(
      await screen.findByRole("dialog", { name: "Edit place" }),
    ).toBeTruthy();
    expect(box(/^Name/).value).toBe("Claustral Canyon");
  });
});

// Uploads land on the server the moment they finish, so Discard has to take
// them back out. Mutations: drop `uploadedIds` from `isDirty`; move
// `onGone` out of `discardUploads`'s loop (a retry then deletes the first file
// twice); treat a 404 as a failure; drop `uploading` from the Cancel button.
describe("PlaceDialog, editing, after an upload", () => {
  const onClose = vi.fn();
  beforeEach(() => {
    upload.n = 0;
    onClose.mockClear();
    vi.mocked(deleteMedia).mockReset();
    vi.mocked(deleteMedia).mockResolvedValue(undefined);
  });

  const open = () => {
    render(
      <ToastProvider>
        <PlaceDialog
          place={place("p1", "Alpha Gorge")}
          open
          onClose={onClose}
          onSaved={() => {}}
          onPickCoords={() => {}}
          onCancelPickCoords={() => {}}
          customFieldDefs={[]}
          onCustomFieldDefsChange={() => {}}
          placeTypes={[CANYON]}
        />
      </ToastProvider>,
    );
  };
  const upload1 = () => fireEvent.click(screen.getAllByText("Fake upload")[0]);
  const cancel = () =>
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const discard = () =>
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

  it("asks before closing, and deletes the upload on Discard", async () => {
    open();
    upload1();
    cancel();
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteMedia).not.toHaveBeenCalled();

    discard();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(deleteMedia).toHaveBeenCalledWith("m1");
  });

  it("stays open when a delete fails, and a retry deletes only what is left", async () => {
    open();
    upload1();
    upload1();
    vi.mocked(deleteMedia)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("offline"));
    cancel();
    discard();
    await screen.findByText(/Couldn't discard uploaded files/);
    expect(onClose).not.toHaveBeenCalled();
    expect(vi.mocked(deleteMedia).mock.calls).toEqual([["m1"], ["m2"]]);

    cancel();
    discard();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(vi.mocked(deleteMedia).mock.calls).toEqual([["m1"], ["m2"], ["m2"]]);
  });

  it("counts a file the server no longer has as deleted", async () => {
    open();
    upload1();
    vi.mocked(deleteMedia).mockRejectedValueOnce(
      new ApiError(404, "/media/m1", "DELETE"),
    );
    cancel();
    discard();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("holds Cancel while a file is still uploading", () => {
    open();
    fireEvent.click(screen.getAllByText("Start slow upload")[0]);
    expect(
      screen
        .getByRole("button", { name: "Cancel" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getAllByText("Finish slow upload")[0]);
    expect(
      screen
        .getByRole("button", { name: "Cancel" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });
});

const save = () =>
  fireEvent.click(
    screen.getByRole("button", { name: PLACE_FORM.copy.saveSubmit }),
  );

// A refetch can land while the dialog is open. A save sends what the user
// changed, never the text the dialog opened with.
describe("PlaceDialog, saving an edit", () => {
  beforeEach(() => vi.mocked(updatePlace).mockClear());

  const stored = (notes: string, link: string, latitude = -33.74): TPlace =>
    ({
      ...place("p1", "Alpha Gorge"),
      latitude,
      notes,
      fieldValues: { [SOURCES_FIELD_KEY]: [["Guide", link]] },
    }) as unknown as TPlace;

  // Mutation: build the save from every form field again, or compare the
  // sources with the place as it is by then, and the notes and the source list
  // the refetch brought in are overwritten by the ones the dialog opened with.
  it("leaves a field alone that a refetch changed while it was open", async () => {
    const { rerender } = render(
      dialog(stored("Old note", "https://old.example")),
    );
    fireEvent.change(nameBox(), { target: { value: "Alpha Gorge 2" } });

    rerender(dialog(stored("Newer note", "https://new.example", -33.8)));
    save();

    await waitFor(() => expect(updatePlace).toHaveBeenCalledTimes(1));
    expect(updatePlace).toHaveBeenCalledWith("p1", { name: "Alpha Gorge 2" });
  });

  // Mutation: leave the coordinates out of `placeEditChanges`'s result, or
  // compare the typed text with the place as it is by then, and a typed
  // position is never sent.
  it("sends a position the user typed, over the one a pull brought in", async () => {
    const { rerender } = render(
      dialog(stored("Old note", "https://old.example")),
    );
    fireEvent.change(box(/^Position/), { target: { value: "-33.9, 150.31" } });

    rerender(dialog(stored("Old note", "https://old.example", -33.8)));
    save();

    await waitFor(() => expect(updatePlace).toHaveBeenCalledTimes(1));
    expect(updatePlace).toHaveBeenCalledWith("p1", { latitude: -33.9 });
  });

  // Mutation: send every field once any one changed, and the name, position
  // and sources travel with the notes.
  it("builds a changed notes field and nothing else over the place as it is", async () => {
    const { rerender } = render(
      dialog(stored("Old note", "https://old.example")),
    );
    fireEvent.change(screen.getByLabelText(/^Notes/), {
      target: { value: "Mine" },
    });

    rerender(dialog(stored("Newer note", "https://new.example")));
    save();

    await waitFor(() => expect(updatePlace).toHaveBeenCalledTimes(1));
    expect(updatePlace).toHaveBeenCalledWith("p1", { notes: "Mine" });
  });

  // Mutation: run the sources check after the early return for the other
  // checks again, and the link's error shows only on the second press.
  it("shows a bad link's error on the first press, with the other errors", async () => {
    render(dialog(place("p1", "Alpha Gorge")));
    fireEvent.change(nameBox(), { target: { value: "" } });
    fireEvent.click(
      screen.getByRole("button", { name: PLACE_FORM.copy.addSource }),
    );
    fireEvent.change(screen.getByLabelText(PLACE_FORM.copy.sourceLabel), {
      target: { value: "Guide" },
    });
    fireEvent.change(screen.getByLabelText(PLACE_FORM.copy.sourceLink), {
      target: { value: "javascript:alert(1)" },
    });
    save();

    expect(
      await screen.findByText(PLACE_FORM.copy.sourceLinkInvalid),
    ).toBeTruthy();
    expect(screen.getByText(PLACE_FORM.copy.nameMissing)).toBeTruthy();
    expect(updatePlace).not.toHaveBeenCalled();
  });
});

// A place not yet saved takes a way from the same panel as a saved one, on a
// draft made only when a way is chosen. Mutation: hand AddWayDialog no
// `resolvePlaceId`, and the route is linked to no place; make the draft when
// the panel opens, and opening it creates a place.
describe("PlaceDialog, adding a way to a new place", () => {
  const addWay = () => screen.getByRole("button", { name: ADD_WAY.copy.title });

  it("waits for a name and a position", () => {
    render(dialog(null));
    expect(addWay().getAttribute("aria-disabled")).toBe("true");
  });

  it("makes the draft at the pick, links the route to it, and Discard takes only the draft", async () => {
    vi.mocked(createPlace).mockClear();
    render(dialog(null));
    fireEvent.change(nameBox(), { target: { value: "Delta Slot" } });
    fireEvent.change(box(/^Position/), {
      target: { value: "-33.6290, 150.3156" },
    });
    fireEvent.click(addWay());
    expect(createPlace).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: ADD_WAY.copy.routeTitle }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Synthetic approach" }));
    await waitFor(() =>
      expect(updateRoute).toHaveBeenCalledWith("r1", { placeId: "new" }),
    );
    await waitFor(() => expect(WAYS.onRoutesChanged).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
    await waitFor(() => expect(deletePlace).toHaveBeenCalledWith("new"));
  });

  // Mutation: drop the deletes from `handleRequestClose`.
  it("takes back the routes a file made for a discarded draft", async () => {
    render(dialog(null));
    fireEvent.change(nameBox(), { target: { value: "Delta Slot" } });
    fireEvent.change(box(/^Position/), {
      target: { value: "-33.6290, 150.3156" },
    });
    fireEvent.click(addWay());
    const file = new File(
      [
        '<gpx version="1.1" creator="t"><trk><trkseg><trkpt lat="-33" lon="150"/><trkpt lat="-33.1" lon="150.1"/></trkseg></trk></gpx>',
      ],
      "in.gpx",
    );
    fireEvent.change(
      document.querySelector('input[type="file"][accept*="gpx"]')!,
      { target: { files: [file] } },
    );
    await waitFor(() => expect(createRoute).toHaveBeenCalled());
    await waitFor(() => expect(WAYS.onRoutesChanged).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
    await waitFor(() => expect(deleteRoute).toHaveBeenCalledWith("made"));
  });

  // Mutation: keep `madeRouteIds` across opens.
  it("leaves a saved place's routes alone when a later draft is discarded", async () => {
    vi.mocked(deleteRoute).mockClear();
    vi.mocked(createRoute).mockClear();
    const view = render(dialog(null));
    const pick = async () => {
      fireEvent.change(nameBox(), { target: { value: "Delta Slot" } });
      fireEvent.change(box(/^Position/), {
        target: { value: "-33.6290, 150.3156" },
      });
      fireEvent.click(addWay());
      const gpx =
        '<gpx version="1.1" creator="t"><trk><trkseg><trkpt lat="-33" lon="150"/><trkpt lat="-33.1" lon="150.1"/></trkseg></trk></gpx>';
      fireEvent.change(
        document.querySelector('input[type="file"][accept*="gpx"]')!,
        { target: { files: [new File([gpx], "in.gpx")] } },
      );
      await waitFor(() => expect(createRoute).toHaveBeenCalled());
    };
    await pick();
    vi.mocked(updatePlace).mockClear();
    fireEvent.click(
      await screen.findByRole("button", { name: PLACE_FORM.copy.addSubmit }),
    );
    await waitFor(() => expect(updatePlace).toHaveBeenCalled());

    view.rerender(dialog(null, null, false));
    view.rerender(dialog(null));
    fireEvent.change(nameBox(), { target: { value: "Echo Slot" } });
    fireEvent.change(box(/^Position/), {
      target: { value: "-33.6290, 150.3156" },
    });
    fireEvent.click(addWay());
    fireEvent.click(
      screen.getByRole("button", { name: ADD_WAY.copy.routeTitle }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Synthetic approach" }));
    await waitFor(() => expect(updateRoute).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
    await waitFor(() => expect(deletePlace).toHaveBeenCalled());
    expect(deleteRoute).not.toHaveBeenCalled();
  });

  // Mutation: delete every route the dialog made, unlinked or not.
  it("keeps a file's route that was unlinked before Discard", async () => {
    vi.mocked(deleteRoute).mockClear();
    vi.mocked(createRoute).mockClear();
    vi.mocked(deletePlace).mockClear();
    render(dialog(null));
    fireEvent.change(nameBox(), { target: { value: "Delta Slot" } });
    fireEvent.change(box(/^Position/), {
      target: { value: "-33.6290, 150.3156" },
    });
    fireEvent.click(addWay());
    const gpx =
      '<gpx version="1.1" creator="t"><trk><trkseg><trkpt lat="-33" lon="150"/><trkpt lat="-33.1" lon="150.1"/></trkseg></trk></gpx>';
    // As the list reads after Unlink.
    WAYS.routes.push({ ...WAYS.routes[0], id: "made", placeId: null });
    try {
      fireEvent.change(
        document.querySelector('input[type="file"][accept*="gpx"]')!,
        { target: { files: [new File([gpx], "in.gpx")] } },
      );
      await waitFor(() => expect(createRoute).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
      await waitFor(() => expect(deletePlace).toHaveBeenCalled());
      expect(deleteRoute).not.toHaveBeenCalled();
    } finally {
      WAYS.routes.pop();
    }
  });
});
