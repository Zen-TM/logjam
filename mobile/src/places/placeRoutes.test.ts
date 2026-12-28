import { describe, expect, it, vi } from "vitest";
import { addRoutesToPlace, storedRoutes } from "./placeRoutes";

const listMirrorRoutes = vi.hoisted(() => vi.fn());
const createRouteLocal = vi.hoisted(() => vi.fn(async () => "new"));
vi.mock("../sync/mirrorStore", () => ({
  listMirrorRoutes,
  getMediaById: vi.fn(),
}));
vi.mock("../sync/outbox", () => ({
  createRouteLocal,
  deleteRouteLocal: vi.fn(),
}));
vi.mock("../sync/mediaCache", () => ({
  ensureDisplayCached: vi.fn(async () => null),
}));
vi.mock("../tracks/tracksDb", () => ({ listTrackPoints: vi.fn() }));
vi.mock("expo-file-system/legacy", () => ({ readAsStringAsync: vi.fn() }));

const draft = {
  name: "In",
  points: [
    [150, -33],
    [150.1, -33.1],
  ] as [number, number][],
};

describe("adding routes to a place", () => {
  // Mutation: count no routes, or every place's, as already held.
  it("counts that place's routes and writes all the drafts or none", async () => {
    listMirrorRoutes.mockResolvedValue([
      ...Array.from({ length: 19 }, () => ({ placeId: "p" })),
      { placeId: "q" },
    ]);
    await expect(addRoutesToPlace("p", [draft, draft])).rejects.toThrow(
      "room for 1",
    );
    expect(createRouteLocal).not.toHaveBeenCalled();
    expect(await addRoutesToPlace("p", [draft])).toBe(1);
    expect(createRouteLocal).toHaveBeenCalledExactlyOnceWith({
      ...draft,
      placeId: "p",
    });
  });

  // Mutation: read a null path, and offline the user gets a parse error.
  it("says a file not on this phone needs a connection", async () => {
    await expect(storedRoutes("m1", "Creek", null)).rejects.toThrow(
      "Needs a connection",
    );
  });
});
