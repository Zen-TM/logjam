import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { getMediaById } from "../sync/mirrorStore";
import { ensureDisplayCached } from "../sync/mediaCache";
import { readAsStringAsync } from "expo-file-system/legacy";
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

  // Mutation: take the format from the local file's path, and an import from
  // another device cannot be read.
  it("reads a fetched copy by the account's filename", async () => {
    vi.mocked(ensureDisplayCached).mockResolvedValueOnce(
      "file:///c/m1.display",
    );
    vi.mocked(getMediaById).mockResolvedValueOnce({
      filename: "a.gpx",
    } as never);
    vi.mocked(readAsStringAsync).mockResolvedValueOnce(
      '<gpx version="1.1" creator="t"><trk><trkseg><trkpt lat="-33" lon="150"/><trkpt lat="-33.1" lon="150.1"/></trkseg></trk></gpx>',
    );
    await expect(storedRoutes("m1", "Creek")).resolves.toHaveLength(1);
  });

  // Mutation: read a null uri, and offline the user gets a parse error.
  it("says a file not on this phone needs a connection", async () => {
    await expect(storedRoutes("m1", "Creek")).rejects.toThrow(
      "Needs a connection",
    );
  });
});

// Logjam Web's twin is `fileRoutesParity.test.ts` (ADR 0020). Mutation: build
// the routes or count the cap here instead of in shared.
it("makes routes and counts the cap through the shared functions", () => {
  const source = readFileSync("src/places/placeRoutes.ts", "utf8");
  expect(source).toMatch(/\bfileRoutes\(/);
  expect(source).toMatch(/\baddPlaceRoutes\(/);
});
