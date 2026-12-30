import { describe, expect, it, vi } from "vitest";

import type { MapArtifact } from "../map/sourceResolver";

vi.mock("../config", () => ({
  config: { topoCdnBaseUrl: "https://cdn.test" },
}));
const lidar = vi.hoisted(() => ({
  state: "ready",
  blocks: [] as object[],
}));
vi.mock("../map/lidarFeed", () => ({
  heldLidarBlocks: () => lidar.blocks,
  lidarIndexState: () => lidar.state,
  refreshLidarBlocks: async () => [],
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@react-native-community/netinfo", () => ({
  default: { fetch: vi.fn() },
}));
vi.mock("./regionDownloadQueue", () => ({ enqueueRegionDownloads: vi.fn() }));
vi.mock("./askMobileData", () => ({ askAllowCellular: vi.fn() }));
vi.mock("./freeSpace", () => ({
  assertSpaceFor: vi.fn(),
  NotEnoughSpaceError: class extends Error {},
}));

const { canUpdateRegion, regionUpdateSpecs, startRegionUpdate } = await import(
  "./regionUpdate"
);
const NetInfo = (await import("@react-native-community/netinfo")).default;
const { askAllowCellular } = await import("./askMobileData");
const { enqueueRegionDownloads } = await import("./regionDownloadQueue");
const { assertSpaceFor } = await import("./freeSpace");

const BOX: [number, number, number, number] = [150.2, -33.7, 150.3, -33.6];
const member = (extra: Partial<MapArtifact> & { id: string }): MapArtifact => ({
  kind: "basemap-region",
  logicalKey: "six-topo",
  format: "mbtiles",
  sourceType: "raster",
  path: "/x",
  bbox: BOX,
  minzoom: 4,
  maxzoom: 15,
  sizeBytes: 1,
  downloadedAt: "2026-10-03T00:00:00.000Z",
  label: "Topo region",
  groupId: "run-1",
  groupLabel: "Claustral",
  ...extra,
});

const BLOCK = {
  id: "b-3758-2455-0a0a0a0a",
  zmax: 17 as const,
  tiles15: [30064, 19640, 30071, 19647] as const,
  coverage: BOX,
  contours: false,
  credit: "Made-up credit",
  createdAt: "2026-10-01T00:00:00Z",
  captured: null,
  tier: 1 as const,
  surveysPath: "v1/surveys-0a.pmtiles",
  paths: { heights: "h", slope: "s", contours: null },
};

/** A card whose box the block's z15 tiles (Katoomba) reach. */
const IN_BLOCK: [number, number, number, number] = [
  150.3, -33.71, 150.31, -33.7,
];

// Mutation: leave the blocks out of an update, or add them to a card with
// nothing of its own to update.
it("cuts the LiDAR blocks over an updated area", () => {
  // The z15 tiles are Katoomba's; so is this card's box.
  const here = member({
    id: "a",
    bbox: IN_BLOCK,
  });
  const specs = regionUpdateSpecs(
    [here],
    "Claustral",
    false,
    () => "id",
    false,
    [BLOCK],
  );
  expect(specs!.map((s) => s.basemapId)).toEqual([
    "six-topo",
    `lidar-${BLOCK.id}`,
    `lidar-${BLOCK.id}`,
    BLOCK.surveysPath,
  ]);
  expect(specs!.every((s) => "update" in s && s.update)).toBe(true);
  // Nothing of its own to cut again: no blocks, unless the base map is added.
  const stale = member({
    id: "v",
    logicalKey: "protomaps",
    format: "pmtiles",
    bbox: IN_BLOCK,
  });
  const update = (addBaseMap: boolean) =>
    regionUpdateSpecs([stale], "A", false, () => "id", addBaseMap, [BLOCK]);
  expect(update(false)).toBeNull();
  expect(update(true)!.map((s) => s.basemapId)).toEqual([
    "nsw-base",
    `lidar-${BLOCK.id}`,
    `lidar-${BLOCK.id}`,
    BLOCK.surveysPath,
  ]);
});

describe("regionUpdateSpecs", () => {
  let n = 0;
  const newId = () => `job-${++n}`;
  const members = [
    member({ id: "a" }),
    member({
      id: "b",
      kind: "basemap-region",
      logicalKey: "protomaps",
      format: "pmtiles",
      sourceType: "vector",
      archivePath: "master/basemap/protomaps-nsw.pmtiles",
      minzoom: 0,
      maxzoom: 15,
    }),
    member({
      id: "c",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      format: "pmtiles",
    }),
    member({
      id: "d",
      kind: "contours-region",
      logicalKey: "nsw-contours",
      format: "pmtiles",
    }),
    member({
      id: "f",
      kind: "fire-region",
      logicalKey: "nsw-fire",
      format: "pmtiles",
      sourceType: "vector",
    }),
    member({
      id: "g",
      kind: "coverage-region",
      logicalKey: "nsw-coverage",
      format: "pmtiles",
      sourceType: "vector",
    }),
    // A sharpened area's clip: its bbox is tile-snapped and its link needs the
    // account, so it is neither read nor re-cut.
    member({
      id: "e",
      kind: "dem-region",
      logicalKey: "lidar-abc",
      format: "pmtiles",
      bbox: [150, -34, 151, -33],
    }),
  ];

  // Mutation: build the spec from the group's union bbox, or from the
  // sharpened clip's snapped one, and the update downloads a different area.
  it("asks for the same area, detail, maps and name", () => {
    const specs = regionUpdateSpecs(members, "Claustral", false, newId);
    expect(specs).toHaveLength(6);
    for (const spec of specs ?? []) {
      expect(spec.bbox).toEqual({
        west: 150.2,
        south: -33.7,
        east: 150.3,
        north: -33.6,
      });
      expect(spec.groupId).toBe("run-1");
      expect(spec.groupLabel).toBe("Claustral");
    }
    expect(specs?.[0]).toMatchObject({
      taskKind: "tile-pyramid",
      basemapId: "six-topo",
      zMin: 4,
      zMax: 15,
    });
    expect(specs?.[1]).toMatchObject({
      taskKind: "clip",
      basemapId: "protomaps",
    });
    // Cut again from the archive it was saved from.
    expect(specs?.[1]).toMatchObject({
      vectorPath: "master/basemap/protomaps-nsw.pmtiles",
    });
    expect(specs?.[1]).not.toHaveProperty("archiveId");
    expect(specs?.[2]).toMatchObject({ archiveId: "nsw-5m" });
    expect(specs?.[3]).toMatchObject({ archiveId: "nsw-contours" });
    expect(specs?.[4]).toMatchObject({ archiveId: "nsw-fire" });
    expect(specs?.[5]).toMatchObject({ archiveId: "nsw-coverage" });
  });

  // Mutation: build a vector spec for a clip whatever its archive, and a clip
  // saved before clips kept theirs is cut from nothing (it fails every update),
  // and a clip of an archive no region declares now is cut from a path no one
  // serves.
  it("leaves a vector clip with no declared archive as it was saved", () => {
    const vector = (id: string, archivePath: string | null) =>
      member({
        id,
        logicalKey: "protomaps",
        format: "pmtiles",
        sourceType: "vector",
        archivePath,
      });
    for (const archivePath of [null, "master/basemap/protomaps-gone.pmtiles"]) {
      const old = [member({ id: "a" }), vector("v", archivePath)];
      const specs = regionUpdateSpecs(old, "Claustral", false, newId);
      expect(specs).toHaveLength(1);
      expect(specs?.[0]).toMatchObject({ taskKind: "tile-pyramid" });
      expect(
        regionUpdateSpecs(
          [vector("v", archivePath)],
          "Claustral",
          false,
          newId,
        ),
      ).toBeNull();
    }
  });

  // Mutation: build a spec for every file that is not a tile pyramid, and a
  // clip of an archive no region declares now is cut as the vector map and
  // filed under its key, beside the one it was saved with.
  it("leaves a clip of an archive no region declares as it was saved", () => {
    const gone = member({
      id: "s",
      kind: "contours-region",
      logicalKey: "simnz-contours",
      format: "pmtiles",
    });
    const specs = regionUpdateSpecs(
      [...members, gone],
      "Claustral",
      false,
      newId,
    );
    expect(specs).toHaveLength(6);
    expect(
      specs?.map((s) => (s as { basemapId: string }).basemapId),
    ).not.toContain("simnz-contours");
    expect(regionUpdateSpecs([gone], "Claustral", false, newId)).toBeNull();
  });

  it("has nothing to update when no file knows its area", () => {
    expect(
      regionUpdateSpecs([member({ id: "x", bbox: null })], "A", false, newId),
    ).toBeNull();
  });

  it("gives each job its own id", () => {
    const ids = regionUpdateSpecs(members, "A", false, newId)?.map((s) => s.id);
    expect(new Set(ids).size).toBe(6);
  });
});

describe("a card that cannot be updated", () => {
  const legacy = member({ id: "x", bbox: null });
  const sharpenedOnly = member({
    id: "y",
    kind: "dem-region",
    logicalKey: "lidar-abc",
    format: "pmtiles",
  });

  // Mutation: offer Update on every card and a card with no area answers the
  // data prompt and then does nothing.
  it("is not offered Update, and asks nothing if asked anyway", async () => {
    expect(canUpdateRegion([legacy])).toBe(false);
    expect(canUpdateRegion([sharpenedOnly])).toBe(false);
    expect(canUpdateRegion([member({ id: "z" })])).toBe(true);
    await startRegionUpdate([legacy], "A");
    expect(NetInfo.fetch).not.toHaveBeenCalled();
    expect(askAllowCellular).not.toHaveBeenCalled();
  });

  // Mutation: update without the finer heights where the index was not read.
  it("says so where the LiDAR index could not be read", async () => {
    lidar.state = "failed";
    vi.mocked(NetInfo.fetch).mockResolvedValueOnce({
      isConnected: true,
    } as never);
    expect(await startRegionUpdate([member({ id: "z" })], "A")).toMatch(
      /more detailed heights/,
    );
    lidar.state = "ready";
    expect(askAllowCellular).not.toHaveBeenCalled();
  });

  // Mutation: leave the blocks out of the space an update asks for.
  it("counts the blocks in the space it asks for", async () => {
    vi.mocked(NetInfo.fetch).mockResolvedValueOnce({
      isConnected: true,
    } as never);
    vi.mocked(askAllowCellular).mockResolvedValueOnce(false);
    lidar.blocks = [BLOCK];
    await startRegionUpdate([member({ id: "z", bbox: IN_BLOCK })], "A");
    lidar.blocks = [];
    expect(vi.mocked(assertSpaceFor).mock.lastCall![0]).toBeGreaterThan(
      100_000,
    );
  });

  // Mutation: queue the update without the connection check and an offline tap
  // enqueues jobs that cannot run.
  it("says so offline and asks nothing", async () => {
    vi.mocked(NetInfo.fetch).mockResolvedValueOnce({
      isConnected: false,
    } as never);
    expect(await startRegionUpdate([member({ id: "z" })], "A")).toMatch(
      /needs a connection/,
    );
    expect(askAllowCellular).not.toHaveBeenCalled();
  });
});

describe("an area that lost its base map", () => {
  const newId = () => "job";

  // Mutation: leave the base map out of the specs, and the card that says to
  // update for it still says so after the update.
  it("adds NSW Base Map for an area that lost its base map", () => {
    const clip = member({
      id: "c",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      format: "pmtiles",
    });
    const added = regionUpdateSpecs([clip], "Claustral", false, newId, true);
    expect(added).toHaveLength(2);
    expect(added?.[1]).toMatchObject({
      taskKind: "tile-pyramid",
      basemapId: "nsw-base",
      groupId: "run-1",
      zMax: 16,
      bbox: { west: 150.2, south: -33.7, east: 150.3, north: -33.6 },
    });
    expect(regionUpdateSpecs([clip], "Claustral", false, newId)).toHaveLength(
      1,
    );
  });

  // Mutation: leave the base map out of the space check, and an update starts
  // that the phone has no room to finish.
  it("counts the added base map in the space it asks for", async () => {
    vi.mocked(NetInfo.fetch).mockResolvedValue({ isConnected: true } as never);
    vi.mocked(askAllowCellular).mockResolvedValue(false);
    await startRegionUpdate([member({ id: "z" })], "A");
    await startRegionUpdate([member({ id: "z" })], "A", true);
    const [[own], [withBaseMap]] = vi.mocked(assertSpaceFor).mock.calls;
    expect(own).toBe(1);
    expect(withBaseMap).toBeGreaterThan(1_000_000);
  });

  // Mutation: skip the cap, and Update starts a download the Save screen would
  // refuse.
  it("updates the rest and says why when the area is over the save limit", async () => {
    vi.mocked(NetInfo.fetch).mockResolvedValue({ isConnected: true } as never);
    vi.mocked(askAllowCellular).mockResolvedValue(false);
    vi.mocked(enqueueRegionDownloads).mockClear();
    const big = member({ id: "z", bbox: [150.2, -33.9, 150.6, -33.6] });
    expect(await startRegionUpdate([big], "A", true)).toMatch(/too big/);
    const [[queued]] = vi.mocked(enqueueRegionDownloads).mock.calls;
    expect(queued.map((s) => s.basemapId)).toEqual(["six-topo"]);
  });
});
