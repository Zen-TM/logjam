import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ADD_WAY, routeTripFile } from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IMPORT_SENTENCES } from "@logjam/shared";
import TripLogDialog from "./TripLogDialog";
import { ToastProvider } from "../feedback/ToastProvider";
import { CurrentUserIdContext } from "../../CurrentUserIdContext";
import {
  createTripLog,
  getTripLog,
  uploadMedia,
  type TTripLog,
} from "../../placeUtils";

const creekLine = routeTripFile({
  name: "Creek line",
  points: [
    [150.1, -33.1],
    [150.2, -33.2],
  ],
});

const recording = {
  id: "rec-1",
  mediaType: "application/gpx+xml",
  filename: "descent.gpx",
  displayName: null,
  fileSizeBytes: 10,
  color: null,
  origin: "track",
  metadata: {},
  linkedPlaceId: null,
  hasTrip: false,
  createdAt: "",
  updatedAt: "",
};

vi.mock("../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../placeUtils")>()),
  getMediaDownloadUrls: vi.fn(async () => ({
    items: [{ id: "rec-1", displayUrl: "https://files.test/rec.gpx" }],
  })),
  useRoutes: () => ({
    routes: [
      {
        id: "r1",
        ownerId: "alice",
        placeId: "p-1",
        name: "Creek line",
        points: [
          [150.1, -33.1],
          [150.2, -33.2],
        ],
      },
      { id: "r2", ownerId: "bob", placeId: null, name: "Not mine", points: [] },
      // The first route's name and point count, so its GPX is the same size.
      {
        id: "r3",
        ownerId: "alice",
        placeId: null,
        name: "Creek line",
        points: [
          [150.1, -33.1],
          [150.3, -33.3],
        ],
      },
    ],
    error: null,
    loaded: true,
    refetch: () => {},
  }),
  useStandaloneFiles: () => ({
    files: [recording],
    error: null,
    loaded: true,
    refetch: () => {},
  }),
  getTripLog: vi.fn(),
  createTripLog: vi.fn(async () => ({ id: "trip-1" })),
  uploadMedia: vi.fn(
    async (params: { file: File; sourceMediaId?: string }) => ({
      id: "copy-1",
      mediaType: "application/gpx+xml",
      filename: params.file.name,
      fileSizeBytes: params.file.size,
      sourceMediaId: params.sourceMediaId ?? null,
      displayName: null,
      metadata: {},
      color: null,
      displayUrl: "https://files.test/copy.gpx",
    }),
  ),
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
vi.stubGlobal(
  "fetch",
  vi.fn(
    async (url: string) =>
      new Response(url.endsWith("copy.gpx") ? creekLine.text : "<gpx/>"),
  ),
);

function open(tripLog?: TTripLog) {
  render(
    <ToastProvider>
      <CurrentUserIdContext.Provider value="alice">
        <TripLogDialog
          open
          tripLog={tripLog}
          onClose={vi.fn()}
          onSaved={vi.fn()}
          places={[]}
          customFieldDefs={[]}
          onCustomFieldDefsChange={vi.fn()}
          existingTripTypes={[]}
        />
      </CurrentUserIdContext.Provider>
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add a way" }));
}

beforeEach(() => {
  vi.mocked(uploadMedia).mockClear();
  vi.mocked(createTripLog).mockClear();
});
afterEach(cleanup);

describe("Add a way on the trip form", () => {
  it("offers the sources of a place's slot, without the pen", () => {
    open();
    for (const name of [
      "Choose a route you drew",
      "Use a recorded track",
      "Use an imported file",
      "Upload a file",
    ])
      expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByText("Draw a route on the map")).toBeNull();
  });

  // Mutation: filter through attachableRoutes (place-slot rules) and the route
  // sitting on a place disappears from a trip's list.
  it("copies a drawn route of the user's, even one on a place, as a GPX", async () => {
    open();
    fireEvent.click(screen.getByText("Choose a route you drew"));
    expect(screen.queryByText("Not mine")).toBeNull();
    fireEvent.click(screen.getAllByText("Creek line")[0]);
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    const call = vi.mocked(uploadMedia).mock.calls[0][0];
    expect(call).toMatchObject({ linkedType: "tripLog", linkedId: "trip-1" });
    expect(call.file.name).toBe("Creek line.gpx");
    expect(call.sourceMediaId).toBeUndefined();
  });

  // Mutation: drop `sourceMediaId` for a recording and it keeps offering
  // "Log a trip" after one was logged from it.
  it("copies a recorded track naming the recording", async () => {
    open();
    fireEvent.click(screen.getByText("Use a recorded track"));
    fireEvent.click(await screen.findByText("descent.gpx"));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    expect(vi.mocked(uploadMedia).mock.calls[0][0]).toMatchObject({
      linkedId: "trip-1",
      sourceMediaId: "rec-1",
    });
  });

  const pickUpload = (file: File) => {
    open();
    fireEvent.change(document.querySelector('input[accept*=".geojson"]')!, {
      target: { files: [file] },
    });
  };
  const collection = (geometry: unknown) =>
    JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry }],
    });

  // Mutation: hand the picked file to `onPick` without `readRouteUpload`, and a
  // file of points is put on the trip, a `.json` under a name the API refuses.
  it("refuses a file with no line, and uploads nothing", async () => {
    const points = collection({ type: "Point", coordinates: [150.1, -33.1] });
    pickUpload(new File([points], "points.geojson"));
    expect(await screen.findByText(IMPORT_SENTENCES.noLine)).toBeTruthy();
    expect(uploadMedia).not.toHaveBeenCalled();
    expect(createTripLog).not.toHaveBeenCalled();
  });

  // Mutation: the same as above.
  it("uploads a .json line as .geojson", async () => {
    const line = collection({
      type: "LineString",
      coordinates: [
        [150.1, -33.1],
        [150.2, -33.2],
      ],
    });
    pickUpload(new File([line], "creek.json"));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    expect(vi.mocked(uploadMedia).mock.calls[0][0].file.name).toBe(
      "creek.geojson",
    );
  });

  // Mutation: drop `!wayBusy` from the dialog's `dismissible` and the X, Escape
  // and the backdrop leave the way mode mid-upload, where Cancel then closes
  // over a draft trip that is still being made.
  it("cannot be closed while a way is uploading", async () => {
    let finish: (value: { id: string }) => void = () => {};
    vi.mocked(uploadMedia).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)) as never,
    );
    open();
    fireEvent.click(screen.getByText("Use a recorded track"));
    fireEvent.click(await screen.findByText("descent.gpx"));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));

    const close = screen.getByRole("button", { name: "Close" });
    expect(
      (close as HTMLButtonElement).disabled ||
        close.getAttribute("aria-disabled") === "true",
    ).toBe(true);

    finish({ id: "copy-1" });
    await waitFor(() =>
      expect(screen.queryByText("Use a recorded track")).toBeNull(),
    );
  });

  // Mutations: stop passing the trip's media to the picker and a way can go on
  // twice; drop the content fetch and the second "Creek line" is refused too.
  it("offers a drawn route once, and its namesake still", async () => {
    open();
    fireEvent.click(screen.getByText("Choose a route you drew"));
    fireEvent.click(screen.getAllByText("Creek line")[0]);
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Add a way" }));
    fireEvent.click(screen.getByText("Choose a route you drew"));
    await waitFor(() =>
      expect(screen.getAllByText(ADD_WAY.copy.alreadyOnTrip)).toHaveLength(1),
    );
    expect(screen.getAllByRole("button", { name: /Creek line/ })).toHaveLength(
      1,
    );
  });

  it("does not offer a recording already on the trip", async () => {
    open();
    fireEvent.click(screen.getByText("Use a recorded track"));
    fireEvent.click(await screen.findByText("descent.gpx"));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Add a way" }));
    fireEvent.click(screen.getByText("Use a recorded track"));
    expect(screen.getByText(ADD_WAY.copy.alreadyOnTrip)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /descent\.gpx/ })).toBeNull();
  });

  // Mutation: drop `mediaLoading` from the way picker's `busy`.
  it("offers no way until the edited trip's files have loaded", async () => {
    type Full = Awaited<ReturnType<typeof getTripLog>>;
    let answer!: (full: Full) => void;
    vi.mocked(getTripLog).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const trip = {
      id: "t1",
      date: "2026-11-07",
      places: [],
      types: [],
      customFields: {},
    };
    open(trip as unknown as TTripLog);
    const source = () =>
      screen.getByRole<HTMLButtonElement>("button", {
        name: ADD_WAY.copy.routeTitle,
      });
    expect(source().disabled).toBe(true);
    await act(async () => answer({ media: [] } as unknown as Full));
    expect(source().disabled).toBe(false);
  });

  // Mutation: compare the picked name, not the one `readRouteUpload` gives, and
  // the same `.json` goes on the trip twice.
  it("refuses the same file uploaded twice, a .json by its uploaded name", async () => {
    const line = collection({
      type: "LineString",
      coordinates: [
        [150.1, -33.1],
        [150.2, -33.2],
      ],
    });
    const upload = () =>
      fireEvent.change(document.querySelector('input[accept*=".geojson"]')!, {
        target: { files: [new File([line], "walk.json")] },
      });
    open();
    upload();
    await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Add a way" }));
    upload();
    expect(await screen.findByText(ADD_WAY.copy.alreadyOnTrip)).toBeTruthy();
    expect(uploadMedia).toHaveBeenCalledTimes(1);
  });
});
