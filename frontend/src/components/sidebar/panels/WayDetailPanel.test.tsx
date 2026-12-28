import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TRoute } from "../../../placeUtils";
import { ToastProvider } from "../../feedback/ToastProvider";
import { createRouteHoverChannel } from "../../map/routeHover";
import WayDetailPanel from "./WayDetailPanel";
import type { WayItem } from "./waysModel";

const api = vi.hoisted(() => ({
  copyRoute: vi.fn(),
  deleteRoute: vi.fn(),
  deleteMedia: vi.fn(),
  updateRoute: vi.fn(),
  unshareEntityWith: vi.fn(),
  getEntityShares: vi.fn(async () => []),
  getMediaDownloadUrls: vi.fn(async (ids: string[]) => ({
    items: ids.map((id) => ({ id, displayUrl: `https://example.com/${id}` })),
  })),
}));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  ...api,
  useElevationProfile: () => ({ profile: null, loading: false, error: null }),
}));

const triggerDownload = vi.hoisted(() => vi.fn());
vi.mock("../../../download", () => ({ triggerDownload }));

// The charts fetch the file; no case here is about them.
vi.mock("./TrackProfiles", () => ({ default: () => null }));

// jsdom has no modal <dialog>; the kit's Dialog calls both.
HTMLDialogElement.prototype.showModal = function showModal() {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function close() {
  this.removeAttribute("open");
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const route: TRoute = {
  id: "r1",
  ownerId: "bob",
  placeId: null,
  name: "Ridge line",
  color: "#e6194b",
  points: [
    [150.3, -33.7],
    [150.31, -33.71],
  ],
  anchors: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const way: WayItem = {
  key: "route:r1",
  kind: "route",
  id: "r1",
  title: "Ridge line",
  distanceM: 1400,
  color: route.color,
  shared: true,
  viaPlace: false,
  hasOrigin: true,
  placeId: null,
  createdAt: route.createdAt,
  bounds: [150.3, -33.71, 150.31, -33.7],
  hasTrip: false,
};

function mount(
  initialVerb: string,
  over: Partial<WayItem> = {},
  props: Partial<ComponentProps<typeof WayDetailPanel>> = {},
) {
  render(
    <ToastProvider>
      <WayDetailPanel
        way={{ ...way, ...over }}
        route={route}
        file={null}
        placeTrack={null}
        initialVerb={initialVerb as never}
        onVerbConsumed={() => {}}
        onRenaming={() => {}}
        friends={[]}
        ownedPlaces={[]}
        allRoutes={[]}
        sharedPlaces={[]}
        onBack={() => {}}
        onEdit={() => {}}
        onCopied={() => {}}
        onChanged={() => {}}
        onOpenPlace={() => {}}
        onLogTrip={() => {}}
        routeHover={createRouteHoverChannel()}
        {...props}
      />
    </ToastProvider>,
  );
}

function saveAndRemove() {
  mount("copyAndRemove");
  fireEvent.click(screen.getByRole("button", { name: "Save and remove" }));
}

describe("WayDetailPanel: save a shared route and remove the share", () => {
  // Mutation: unshare before (or alongside) the copy.
  it("never removes the share when the copy fails", async () => {
    api.copyRoute.mockRejectedValueOnce(new Error("offline"));
    saveAndRemove();
    await waitFor(() => expect(api.copyRoute).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    expect(api.unshareEntityWith).not.toHaveBeenCalled();
  });

  it("removes the share once the copy has landed", async () => {
    api.copyRoute.mockResolvedValueOnce({ ...route, id: "r2", ownerId: "me" });
    api.unshareEntityWith.mockResolvedValueOnce(undefined);
    saveAndRemove();
    await waitFor(() =>
      expect(api.unshareEntityWith).toHaveBeenCalledWith("route", "r1", "me"),
    );
    expect(api.copyRoute.mock.invocationCallOrder[0]).toBeLessThan(
      api.unshareEntityWith.mock.invocationCallOrder[0],
    );
  });
});

describe("WayDetailPanel: rename a route", () => {
  // Mutation: withhold "rename" from a route in `wayVerbs`, or send the
  // name through `renameMedia` instead of `updateRoute`.
  it("renames an owned route in one step", async () => {
    api.updateRoute.mockResolvedValueOnce({ ...route, name: "Spur" });
    mount("rename", { shared: false });
    fireEvent.change(screen.getByLabelText("Route name"), {
      target: { value: "Spur" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateRoute).toHaveBeenCalledWith("r1", { name: "Spur" }),
    );
  });
});

describe("WayDetailPanel: a rename that fails", () => {
  // Mutation: leave the undo to `onChanged`, whose refetch fails offline too.
  it("puts the old name back itself", async () => {
    api.updateRoute.mockRejectedValueOnce(new Error("offline"));
    const onRenaming = vi.fn();
    mount("rename", { shared: false }, { onRenaming });
    fireEvent.change(screen.getByLabelText("Route name"), {
      target: { value: "Spur" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(onRenaming.mock.calls).toEqual([["Spur"], ["Ridge line"]]),
    );
  });
});

describe("WayDetailPanel: a recording's date", () => {
  // Mutation: drop the line, or show it for an import too.
  it("says when a recording started, and nothing for an import", () => {
    const at = new Date(2026, 2, 15, 9, 5).toISOString();
    const file = (origin: "track" | "import") => ({
      id: "f1",
      mediaType: "application/gpx+xml",
      filename: "walk.gpx",
      displayName: "Morning walk",
      fileSizeBytes: 10,
      color: null,
      origin,
      metadata: { startedAt: at },
      linkedPlaceId: null,
      hasTrip: false,
      createdAt: at,
      updatedAt: at,
    });
    for (const [origin, lines] of [
      ["track", 1],
      ["import", 0],
    ] as const) {
      mount(
        "open",
        { key: "file-f1", id: "f1", kind: origin, shared: false },
        { route: null, file: file(origin) },
      );
      expect(screen.queryAllByText(/^Recorded 15 Mar 2026/)).toHaveLength(
        lines,
      );
      cleanup();
    }
  });
});

describe("WayDetailPanel: delete a route the list hasn't loaded yet", () => {
  // Mutation: choose the endpoint by `route` instead of the way's kind.
  it("deletes the route, not a file of that id", async () => {
    mount("delete", { shared: false }, { route: null });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(api.deleteRoute).toHaveBeenCalledExactlyOnceWith("r1"),
    );
    expect(api.deleteMedia).not.toHaveBeenCalled();
  });
});

describe("WayDetailPanel: delete a place's route", () => {
  const places = [{ id: "p1", name: "Ranon" }] as ComponentProps<
    typeof WayDetailPanel
  >["ownedPlaces"];
  const body = () => screen.getByRole("alertdialog").textContent;

  // Mutation: drop `withRouteLost` from the delete confirm.
  it("says the place will lose this route", () => {
    mount(
      "delete",
      { shared: false },
      { route: { ...route, placeId: "p1" }, ownedPlaces: places },
    );
    expect(body()).toContain("Ranon will lose this route.");
  });

  // Mutation: name the place from `route` alone.
  it("says so for a linked file too", () => {
    mount(
      "delete",
      { key: "file-f1", id: "f1", kind: "track", shared: false },
      {
        route: null,
        file: {
          id: "f1",
          mediaType: "application/gpx+xml",
          filename: "walk.gpx",
          displayName: "Morning walk",
          fileSizeBytes: 10,
          color: null,
          origin: "track",
          metadata: {},
          linkedPlaceId: "p1",
          hasTrip: false,
          createdAt: "2026-03-15T00:00:00.000Z",
          updatedAt: "2026-03-15T00:00:00.000Z",
        },
        ownedPlaces: places,
      },
    );
    expect(body()).toContain("Ranon will lose this route.");
  });

  // Mutation: name the place from `way.placeId`, which outlives an unlink.
  it("says nothing once the route has been unlinked", () => {
    mount("delete", { shared: false, placeId: "p1" }, { ownedPlaces: places });
    expect(body()).not.toContain("will lose this route");
  });
});

// The page has only the map's row of such a file (`placeTrack`), never `file`.
describe("WayDetailPanel: a file uploaded in a place's form", () => {
  const onPlace = (verb: string, props = {}) =>
    mount(
      verb,
      {
        key: "place-track-t1",
        id: "t1",
        kind: "import",
        shared: false,
        hasOrigin: false,
        placeId: "p1",
      },
      {
        route: null,
        placeTrack: {
          placeId: "p1",
          mediaId: "t1",
          color: null,
          displayUrl: "https://example.com/t1",
          filename: "old.gpx",
          displayName: null,
          origin: null,
          fileSizeBytes: 10,
          metadata: {},
        },
        ownedPlaces: [{ id: "p1", name: "Ranon" }] as ComponentProps<
          typeof WayDetailPanel
        >["ownedPlaces"],
        ...props,
      },
    );
  const confirmDelete = () =>
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

  // Mutation: delete by `file.id`, or drop `placeTrack` from the confirm's place.
  it("deletes it, says the place loses its route, and leaves the page", async () => {
    api.deleteMedia.mockResolvedValueOnce(undefined);
    const onBack = vi.fn();
    const onChanged = vi.fn();
    onPlace("delete", { onBack, onChanged });
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "Ranon will lose this route.",
    );
    confirmDelete();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.deleteMedia).toHaveBeenCalledExactlyOnceWith("t1");
    expect(onBack).toHaveBeenCalledOnce();
  });

  // Mutation: go back whether or not the delete worked.
  it("stays on the page when the delete fails", async () => {
    api.deleteMedia.mockRejectedValueOnce(new Error("offline"));
    const onBack = vi.fn();
    onPlace("delete", { onBack });
    confirmDelete();
    expect(await screen.findByText("Couldn't delete that file.")).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
  });

  // Mutation: return early from `handleDownload` when `file` is null.
  it("downloads it", async () => {
    onPlace("download");
    await waitFor(() =>
      expect(triggerDownload).toHaveBeenCalledExactlyOnceWith(
        "https://example.com/t1",
        "old.gpx",
      ),
    );
  });
});
