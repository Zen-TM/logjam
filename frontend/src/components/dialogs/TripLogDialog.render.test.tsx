import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setDisplayUnits,
  SYSTEM_PLACE_TYPE_IDS,
  TRIP_FORM,
} from "@logjam/shared";

import TripLogDialog, { type TripLogPrefill } from "./TripLogDialog";
import { ToastProvider } from "../feedback/ToastProvider";
import { createTripLog, deleteMedia } from "../../placeUtils";
import { ApiError } from "../../errors/ApiError";
import type { TPlace, TTripLog } from "../../placeUtils";

vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  getTripLog: vi.fn(async () => ({ media: [] })),
  deleteMedia: vi.fn(async () => {}),
  createTripLog: vi.fn(async () => ({ id: "t-new" })),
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

afterEach(() => {
  cleanup();
  setDisplayUnits("metric");
});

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

const prefill: TripLogPrefill = {
  date: "2026-11-07",
  notes: "",
  displayName: "Wollangambe trip",
  types: [],
  placeIds: ["copy-a", "copy-b"],
  placeTypeIds: [SYSTEM_PLACE_TYPE_IDS.canyon],
};

function dialog(places: TPlace[]) {
  return (
    <ToastProvider>
      <TripLogDialog
        open
        onClose={() => {}}
        onSaved={() => {}}
        places={places}
        prefill={prefill}
        customFieldDefs={[]}
        onCustomFieldDefsChange={() => {}}
        existingTripTypes={[]}
      />
    </ToastProvider>
  );
}

describe("a trip log started from a plan", () => {
  // Mutation: drop the `prefill ? prefill.placeIds :` branch, and the form
  // opens with none of the plan's places linked.
  it("opens with the plan's places linked", () => {
    render(dialog([place("copy-a", "Wollangambe"), place("copy-b", "Bowens")]));
    expect(screen.getByText(/Wollangambe and Bowens/)).toBeTruthy();
  });

  // Mutation: drop the `prefill ? prefill.placeTypeIds :` branch, and a
  // canyon copied a moment ago, not yet in the place list, tags nothing.
  it("tags a canyon before the place list has it", () => {
    render(dialog([]));
    expect(
      screen.getByRole("button", { name: /canyoning/i, pressed: true }),
    ).toBeTruthy();
  });
});

// Uploads land on the server the moment they finish, so Discard has to take
// them back out. Mutations: drop `uploadedIds` from `isDirty`; move
// `onGone` out of `discardUploads`'s loop (a retry then deletes the first file
// twice); treat a 404 as a failure; drop `uploading` from the Cancel button.
describe("a trip log being edited, after an upload", () => {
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
        <TripLogDialog
          open
          tripLog={
            {
              id: "t1",
              date: "2026-11-07",
              notes: null,
              places: [],
              displayName: "Wollangambe trip",
              types: [],
              customFields: {},
            } as unknown as TTripLog
          }
          onClose={onClose}
          onSaved={() => {}}
          places={[]}
          customFieldDefs={[]}
          onCustomFieldDefsChange={() => {}}
          existingTripTypes={[]}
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

// A change of units re-seeds the form's fields and nothing else: the files shown,
// the uploads made and the draft trip stay as the session has them.
describe("a trip log being edited, when the units change under it", () => {
  const onClose = vi.fn();
  const tripLog = {
    id: "t1",
    date: "2026-11-07",
    notes: null,
    places: [],
    displayName: "Wollangambe trip",
    types: [],
    customFields: {},
  } as unknown as TTripLog;
  const edit = () => (
    <ToastProvider>
      <TripLogDialog
        open
        tripLog={tripLog}
        onClose={onClose}
        onSaved={() => {}}
        places={[]}
        customFieldDefs={[]}
        onCustomFieldDefsChange={() => {}}
        existingTripTypes={[]}
      />
    </ToastProvider>
  );
  beforeEach(() => {
    upload.n = 0;
    onClose.mockClear();
    vi.mocked(deleteMedia).mockReset();
    vi.mocked(deleteMedia).mockResolvedValue(undefined);
  });

  // Mutation: add `setMediaLoading(!!tripLog);` to the `else if (open &&
  // seededUnits !== displayUnits())` arm: the media effect does not re-run, so
  // "Loading files…" stays.
  it("does not leave the files loading", async () => {
    const { rerender } = render(edit());
    await waitFor(() =>
      expect(screen.queryByText("Loading files…")).toBeNull(),
    );
    setDisplayUnits("imperial");
    rerender(edit());
    expect(screen.queryByText("Loading files…")).toBeNull();
  });

  // Mutation: call `populateForm();` without `unitsOnly` in that arm, and
  // `uploadedIds` empties: Cancel closes without asking and `deleteMedia` is
  // never called.
  it("still takes this session's uploads back on Discard", async () => {
    const { rerender } = render(edit());
    fireEvent.click(screen.getAllByText("Fake upload")[0]);
    setDisplayUnits("imperial");
    rerender(edit());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(deleteMedia).toHaveBeenCalledWith("m1");
  });
});

describe("a trip log that creates its place inline", () => {
  // Mutation: drop `positionInvalid` from `handleSave`, and a new place with no
  // Position goes on to `resolvePlaceIds`, whose message `saveFailed` swallows:
  // the field never lights and "Fix the highlighted fields." never shows.
  it("lights the Position and says to fix it when Save finds none", async () => {
    render(dialog([]));
    fireEvent.click(
      screen.getByRole("button", { description: /Press to choose/ }),
    );
    fireEvent.change(screen.getByLabelText("Search your places"), {
      target: { value: "Made-up Gully" },
    });
    fireEvent.keyDown(screen.getByLabelText("Search your places"), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_FORM.copy.addSubmit }),
    );
    expect(await screen.findByText("Fix the highlighted fields.")).toBeTruthy();
    expect(
      screen.getByLabelText(/^Position/).getAttribute("aria-invalid"),
    ).toBe("true");
  });
});

describe("a new trip's date", () => {
  const copy = TRIP_FORM.copy;
  const open = (loggedAction?: () => undefined) =>
    render(
      <ToastProvider>
        <TripLogDialog
          open
          onClose={() => {}}
          onSaved={() => {}}
          places={[]}
          loggedAction={loggedAction}
          customFieldDefs={[]}
          onCustomFieldDefsChange={() => {}}
          existingTripTypes={[]}
        />
      </ToastProvider>,
    );

  // Mutation: open a new form with `showEnd` true, or drop the help line; this
  // goes red.
  it("is one day, with the help line, until an end date is asked for", () => {
    open();
    expect(screen.getByText(copy.outingHint)).toBeTruthy();
    expect(screen.queryByRole("group", { name: copy.dates })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: copy.addEndDate }));
    expect(screen.getByRole("group", { name: copy.dates })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: copy.removeEndDate }));
    expect(screen.queryByRole("group", { name: copy.dates })).toBeNull();
    expect(screen.getByLabelText(new RegExp(copy.date))).toBeTruthy();
  });

  // Mutation: drop `endDate` from the createTripLog call, or from the
  // loggedAction argument; this goes red.
  it("saves the day picked as the end, and tells what follows", async () => {
    const loggedAction = vi.fn(() => undefined);
    open(loggedAction);
    fireEvent.change(screen.getByLabelText(new RegExp(copy.date)), {
      target: { value: "2026-03-14" },
    });
    fireEvent.click(screen.getByRole("button", { name: copy.addEndDate }));
    fireEvent.click(screen.getByRole("button", { name: /15 March 2026/ }));
    fireEvent.click(screen.getByRole("button", { name: copy.addSubmit }));
    await waitFor(() => expect(createTripLog).toHaveBeenCalled());
    expect(vi.mocked(createTripLog).mock.calls[0][0]).toMatchObject({
      date: "2026-03-14",
      endDate: "2026-03-15",
    });
    expect(loggedAction).toHaveBeenCalledWith(
      expect.objectContaining({ endDate: "2026-03-15" }),
    );
  });
});
