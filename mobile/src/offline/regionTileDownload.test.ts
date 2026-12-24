// A provider tile request is a plain HTTP client: it carries no header of ours.
import { describe, expect, it, vi } from "vitest";
import { DEM_SOURCE_ID } from "@logjam/shared";

const tileFetch = vi.hoisted(() => vi.fn());
const batches = vi.hoisted(() => vi.fn());
vi.mock("expo/fetch", () => ({ fetch: tileFetch }));
vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async () => ({ exists: false }),
}));
vi.mock("react-native", () => ({ AppState: { currentState: "active" } }));
vi.mock("@react-native-community/netinfo", () => ({
  default: { refresh: async () => ({ isConnected: true }) },
}));
vi.mock("./networkPolicy", () => ({ connectionAllowsMetered: () => true }));
vi.mock("./registryDb", () => ({
  insertArtifact: vi.fn(),
  setArtifactSize: vi.fn(),
}));
vi.mock("./regionMbtiles", () => ({
  openRegionMbtiles: async () => ({ db: {}, uri: "" }),
  initRegionMbtiles: vi.fn(),
  readRegionBuildState: async () => null,
  listRegionTileKeys: async () => new Set(),
  writeRegionBatch: batches,
  closeRegionMbtiles: vi.fn(),
  deleteRegionFile: vi.fn(),
  countRegionTiles: async () =>
    batches.mock.calls.reduce((n, [, tiles]) => n + tiles.length, 0),
  finalizeRegionMbtiles: vi.fn(),
  sampleRegionTilesLookRight: async () => true,
}));

const { runRegionDownload } = await import("./regionTileDownload");

describe("runRegionDownload", () => {
  // Mutation: ask for all four z16 children, or count an empty tile as missing.
  it("asks once for four empty z16 tiles, and stores each as empty", async () => {
    batches.mockClear();
    tileFetch.mockReset();
    tileFetch.mockImplementation(async () => ({
      status: 204,
      headers: new Headers(),
    }));
    // The four z16 children of one z15 tile.
    const west = (30140 / 32768) * 360 - 180;
    const span = 360 / 32768;
    const lat = (y: number) =>
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 32768))) * 180) / Math.PI;
    const outcome = await runRegionDownload(
      {
        id: "r2",
        basemapId: "nsw-base",
        label: "Region",
        groupId: "g1",
        groupLabel: "Area",
        bbox: {
          west: west + span * 0.1,
          east: west + span * 0.9,
          north: lat(19670 + 0.1),
          south: lat(19670 + 0.9),
        },
        zMin: 16,
        zMax: 16,
        allowCellular: false,
      },
      () => {},
      { stop: null },
    );
    expect(tileFetch).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ status: "ready", gaps: 0, failed: 0 });
    const stored = batches.mock.calls.flatMap(([, tiles]) => tiles);
    expect(stored).toHaveLength(4);
    expect(stored.every((t) => t.bytes.length === 0)).toBe(true);
  });

  // Mutation: pass any `headers` to the provider fetch (an auth token, an
  // `x-logjam-client`).
  it("asks the provider for a tile with no headers of its own", async () => {
    const token: { stop: null | "pause" | "cancel" } = { stop: null };
    tileFetch.mockImplementation(async () => {
      token.stop = "cancel";
      return { status: 404, headers: new Headers() };
    });

    const outcome = await runRegionDownload(
      {
        id: "r1",
        basemapId: DEM_SOURCE_ID,
        label: "Region",
        groupId: "g1",
        groupLabel: "Area",
        bbox: { west: 150.3, south: -33.71, east: 150.31, north: -33.7 },
        zMin: 12,
        zMax: 12,
        allowCellular: false,
      },
      () => {},
      token,
    );

    expect(outcome.status).toBe("cancelled");
    expect(tileFetch).toHaveBeenCalled();
    for (const [, init] of tileFetch.mock.calls) {
      expect(Object.keys(init)).toEqual(["signal"]);
    }
  });
});
