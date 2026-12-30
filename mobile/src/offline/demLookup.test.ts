// Half of the DEM parity pair; the other half is the "parity" case in
// api/src/services/elevation.unit.test.ts. Both readers are handed the same
// real tile and must give the heights and source ids in
// shared/src/__fixtures__/dem-parity.json, which were worked out by a third,
// independent decoder (Python PIL, blended by hand).
//
// Mutation: sample in this reader instead of through `sampleDem` (say, read
// the nearest pixel) and the heights drift from the API's by metres.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearOfflineDemCache,
  finestFirst,
  heightDetailAt,
  sampleElevations,
  slopeAt,
} from "./demLookup";
import { clearDemTileCache } from "./demTileCache";

const FIXTURES = join(__dirname, "../../../shared/src/__fixtures__");
const parity = JSON.parse(
  readFileSync(join(FIXTURES, "dem-parity.json"), "utf8"),
) as {
  positions: { lon: number; lat: number; distanceM: number }[];
  heights: number[];
  sourceIds: string[];
};
const tile_data = new Uint8Array(
  readFileSync(join(FIXTURES, "terrarium-z13-7516-4911.png")),
);

/** Saved clips of archive sources; empty unless a test fills it. */
const savedClips = vi.hoisted(() => [] as object[]);
const savedAreas = vi.hoisted(() => [] as object[]);
/** The zoom of every archive read, by source id; the real read still runs. */
const archiveReads = vi.hoisted(() => [] as [string, number][]);
vi.mock("@logjam/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@logjam/shared")>();
  return {
    ...actual,
    readDemArchive: (...args: Parameters<typeof actual.readDemArchive>) => {
      archiveReads.push([args[1].id, args[1].sampleZoom]);
      return actual.readDemArchive(...args);
    },
  };
});
const net = vi.hoisted(() => ({ online: true }));
vi.mock("@react-native-community/netinfo", () => ({
  default: {
    fetch: async () => ({
      isConnected: net.online,
      isInternetReachable: net.online,
    }),
  },
}));
vi.mock("./sharpenedAreaStore", () => ({
  savedSharpenedAreas: async () => savedAreas,
}));

vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    execAsync: async () => {},
    getFirstAsync: async () => ({ tile_data }),
    closeAsync: async () => {},
  }),
}));
vi.mock("../config", () => ({
  config: { topoCdnBaseUrl: "https://cdn.test" },
}));
// A saved clip is read by byte range through expo-file-system; here the
// ranges come off the fixture archive on disk, so the phone's own file source
// (map/snapLines.ts) is the code under test.
vi.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  readAsStringAsync: async (
    uri: string,
    { position, length }: { position: number; length: number },
  ) =>
    readFileSync(uri.replace("file://", ""))
      .subarray(position, position + length)
      .toString("base64"),
}));
vi.mock("./localStores", () => ({ REGION_DIR: "file:///regions/" }));
vi.mock("./regionMbtiles", () => ({ regionFileName: (id: string) => id }));
vi.mock("./registryDb", () => ({
  listArtifacts: async () => [
    ...savedClips,
    { id: "saved", kind: "dem-region", logicalKey: "terrarium" },
    // Another source's file must not answer for this one.
    { id: "other", kind: "dem-region", logicalKey: "not-a-source" },
  ],
}));

describe("sampleElevations (saved tiles)", () => {
  it("reads the heights and source ids the API reads from the same tile", async () => {
    const dem = await sampleElevations(parity.positions);
    expect(dem.sourceIds).toEqual(parity.sourceIds);
    dem.heights.forEach((height, i) =>
      expect(height).toBeCloseTo(parity.heights[i]!, 2),
    );
  });

  // The archive half of the pair: shared/src/__fixtures__/dem-parity-nsw.json,
  // also read by the API's "falls through where it ends" case. The line starts
  // inside a saved clip of the NSW archive and leaves it, so the last two
  // heights come from the saved worldwide tile and the join is a seam.
  //
  // Mutation: look a saved clip up by anything but its source id, or read it
  // as MBTiles, and every height here comes from the worldwide tile.
  it("reads a saved clip of an archive source, and the seam where it ends", async () => {
    const nsw = JSON.parse(
      readFileSync(join(FIXTURES, "dem-parity-nsw.json"), "utf8"),
    ) as typeof parity & { levelled: number[] };
    savedClips.push({
      id: "clip",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      format: "pmtiles",
      path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
    });
    clearDemTileCache();

    const dem = await sampleElevations(nsw.positions);
    expect(dem.sourceIds).toEqual(nsw.sourceIds);
    dem.heights.forEach((height, i) =>
      expect(height).toBeCloseTo(nsw.heights[i]!, 1),
    );
    dem.levelled.forEach((height, i) =>
      expect(height).toBeCloseTo(nsw.levelled[i]!, 1),
    );
  });
});

// A made-up area holding one flat z16 terrarium tile (RGB 128,128,128 decodes
// to 128.5 m) at the first point of dem-parity-nsw.json, where the statewide
// fixture reads ~980 m. The archive is written as api/prisma/seedArchives.ts
// `singleTilePmtiles` writes one, with an RGB tile in place of `flatPng`'s
// grey (Logjam GPS decodes RGB, as every sharpened archive is).
// Mutation: sample with DEM_SOURCES alone (not `demSourcesFor` the kept
// areas), and the point reads the statewide clip.
it("reads a saved clip of a sharpened area before the statewide one", async () => {
  savedAreas.push({
    id: "made-up",
    zmax: 16,
    tiles15: [30064, 19644, 30065, 19645],
    coverage: [150.29, -33.71, 150.33, -33.69],
    contours: false,
    credit: "Elevation: a made-up survey.",
    createdAt: "2026-10-01T00:00:00Z",
  });
  savedClips.push(
    {
      id: "area-clip",
      kind: "dem-region",
      logicalKey: "lidar-made-up",
      format: "pmtiles",
      path: join(FIXTURES, "sharpened-z16-flat.pmtiles"),
    },
    {
      id: "nsw-clip",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      format: "pmtiles",
      path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
    },
  );
  clearDemTileCache();
  const dem = await sampleElevations([
    { lon: 150.3105, lat: -33.7005, distanceM: 0 },
  ]);
  expect(dem.sourceIds).toEqual(["lidar-made-up"]);
  expect(dem.heights[0]).toBeCloseTo(128.5, 1);
  savedAreas.length = 0;
});

// Mutation: add the blocks whatever `allowNetwork` says, or never.
it("asks for the public blocks only when the network is allowed", async () => {
  const { resetLidarFeed } = await import("../map/lidarFeed");
  resetLidarFeed();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return new Response(
      readFileSync(join(FIXTURES, "lidar-index.json"), "utf8"),
    );
  });
  clearDemTileCache();
  const point = [{ lon: 150.3105, lat: -33.7005, distanceM: 0 }];
  await sampleElevations(point);
  expect(asked).toEqual([]);
  // No block archive answers here, so the height falls through.
  const dem = await sampleElevations(point, { allowNetwork: true });
  expect(asked[0]).toBe("https://cdn.test/master/lidar/v1/index.json");
  expect(dem.sourceIds).toEqual(["nsw-5m"]);
  vi.unstubAllGlobals();
});

/** The made-up index's blocks held, and every other request given `answer`. */
async function withBlocks(answer: () => Promise<Response>) {
  const { refreshLidarBlocks, resetLidarFeed } = await import(
    "../map/lidarFeed"
  );
  resetLidarFeed();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("index.json"))
      return new Response(
        readFileSync(join(FIXTURES, "lidar-index.json"), "utf8"),
      );
    asked.push(url);
    return answer();
  });
  await refreshLidarBlocks();
  clearOfflineDemCache();
  archiveReads.length = 0;
  return asked;
}
const HERE = { lon: 150.3105, lat: -33.7005, distanceM: 0 };
const NSW_CLIP = {
  id: "nsw-clip",
  kind: "dem-region",
  logicalKey: "nsw-5m",
  format: "pmtiles",
  path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
};
const notThere = async () => new Response("", { status: 404 });

describe("with the public blocks held", () => {
  afterEach(() => {
    savedClips.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // A block saved with a map, made up: one flat z16 tile (128.5 m) at HERE.
  const SAVED_BLOCK = {
    id: "b-3758-2455-0000aaaa",
    zmax: 16,
    tiles15: [30064, 19640, 30071, 19647],
    coverage: [150.29, -33.71, 150.38, -33.68],
    contours: false,
    credit: "Elevation: a made-up survey.",
    createdAt: "2026-10-01T00:00:00Z",
    captured: "201804",
    tier: 1,
    surveysPath: "master/lidar/v1/surveys-0000.pmtiles",
    paths: {
      heights: "master/lidar/v1/x/heights.pmtiles",
      slope: "master/lidar/v1/x/slope.pmtiles",
      contours: null,
    },
  };
  const BLOCK_CLIP = {
    id: "block-clip",
    kind: "dem-region",
    logicalKey: `lidar-${SAVED_BLOCK.id}`,
    format: "pmtiles",
    path: join(FIXTURES, "sharpened-z16-flat.pmtiles"),
    bbox: SAVED_BLOCK.coverage,
    block: SAVED_BLOCK,
  };

  // Mutation: leave `savedBlocks` out of `sourcesFor`, or count only areas as
  // saved in `finerOnline`, and the block on the phone is asked for again.
  it("answers from a saved block with no request, Detail included", async () => {
    savedClips.push(NSW_CLIP, BLOCK_CLIP, {
      id: "outlines",
      kind: "surveys-region",
      logicalKey: SAVED_BLOCK.surveysPath,
      path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
      bbox: SAVED_BLOCK.coverage,
    });
    const asked = await withBlocks(notThere);
    const dem = await sampleElevations([HERE], { allowNetwork: true });
    expect(dem.sourceIds).toEqual([`lidar-${SAVED_BLOCK.id}`]);
    expect(dem.heights[0]).toBeCloseTo(128.5, 1);
    // The saved outlines are read (they hold no survey here: the block's fill).
    expect(
      await heightDetailAt(`lidar-${SAVED_BLOCK.id}`, HERE.lon, HERE.lat),
    ).toBe("5 m NSW elevation model");
    expect(asked).toEqual([]);
  });

  // Mutation: let the saved 5 m answer before an unsaved block, or wait for
  // the block as long as for a tile with nothing behind it.
  it("asks for an unsaved block, and after a short wait answers from the saved 5 m", async () => {
    savedClips.push(NSW_CLIP);
    const asked = await withBlocks(() => new Promise<Response>(() => {}));
    // Read the saved clip first: unpacking it is not on the faked clock.
    await sampleElevations([HERE]);
    vi.useFakeTimers();
    let done: Awaited<ReturnType<typeof sampleElevations>> | undefined;
    void sampleElevations([HERE], { allowNetwork: true }).then(
      (dem) => (done = dem),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked[0]).toContain("/heights.pmtiles");
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done?.sourceIds).toEqual(["nsw-5m"]);
  });

  // Mutation: leave `isReachableNow` out of `finestFirst`.
  it("asks for nothing and waits for nothing offline", async () => {
    savedClips.push(NSW_CLIP);
    const asked = await withBlocks(notThere);
    net.online = false;
    const dem = await sampleElevations([HERE], { allowNetwork: true });
    expect(dem.sourceIds).toEqual(["nsw-5m"]);
    expect(
      await slopeAt(HERE.lon, HERE.lat, { allowNetwork: true }),
    ).not.toBeNull();
    expect(asked).toEqual([]);
    net.online = true;
  });

  // Mutation: check the connection only in `finerOnline`, and a phone holding
  // the worldwide tiles alone asks, and waits, offline.
  it("asks for nothing offline where only the worldwide tiles are saved", async () => {
    const network = vi.fn(async () => "network");
    const local = { value: "saved", sourceIds: ["terrarium"] };
    net.online = false;
    expect(await finestFirst([HERE], local, network)).toBe("saved");
    net.online = true;
    expect(network).not.toHaveBeenCalled();
  });

  // Mutation: ask the network for anything the worldwide tiles answered.
  it("keeps the saved worldwide height where nothing finer covers the point", async () => {
    await withBlocks(notThere);
    const network = vi.fn(async () => "network");
    const local = { value: "saved", sourceIds: ["terrarium"] };
    const abroad = [{ lon: 10, lat: 45, distanceM: 0 }];
    expect(await finestFirst(abroad, local, network)).toBe("saved");
    expect(await finestFirst([HERE], local, network)).toBe("network");
  });

  // Mutation: let `sourcesFor` call `lidarBlocks` whatever the connection.
  it("reads no index offline, with nothing saved", async () => {
    const { resetLidarFeed } = await import("../map/lidarFeed");
    resetLidarFeed();
    clearOfflineDemCache();
    const fetch = vi.fn(notThere);
    vi.stubGlobal("fetch", fetch);
    net.online = false;
    await sampleElevations([HERE], { allowNetwork: true });
    // No saved slope answers, so this one gets as far as `sourcesFor`.
    await slopeAt(HERE.lon, HERE.lat, { allowNetwork: true });
    await heightDetailAt("lidar-b-3758-2455-9f8e7d6c", HERE.lon, HERE.lat, {
      allowNetwork: true,
    });
    net.online = true;
    expect(fetch.mock.calls.map(String).join()).not.toContain("index.json");
  });

  // Mutation: count every area the account holds as saved on this phone.
  it("asks for a block inside an area that is not downloaded", async () => {
    savedClips.push(NSW_CLIP);
    savedAreas.push({
      id: "job",
      zmax: 16,
      tiles15: SAVED_BLOCK.tiles15,
      coverage: SAVED_BLOCK.coverage,
      contours: false,
      credit: "Elevation: a made-up survey.",
      createdAt: "2027-01-01T00:00:00Z",
    });
    const asked = await withBlocks(notThere);
    await sampleElevations([HERE], { allowNetwork: true });
    savedAreas.length = 0;
    expect(asked.join()).toContain("/lidar/");
  });

  // Mutation: give the map sheet's two-point stub a line's wait.
  it("waits for a point's time on a stub a metre long", async () => {
    savedClips.push(NSW_CLIP);
    await withBlocks(() => new Promise<Response>(() => {}));
    const stub = [HERE, { ...HERE, lon: HERE.lon + 0.00001, distanceM: 1 }];
    await sampleElevations(stub);
    vi.useFakeTimers();
    let done = false;
    void sampleElevations(stub, { allowNetwork: true }).then(
      () => (done = true),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toBe(true);
  });

  // Mutation: match the saved outlines by the save box, not the z12 tiles its
  // archive holds.
  it("reads saved outlines just past the save box", async () => {
    const box = [150.29, -33.71, 150.305, -33.68];
    savedClips.push(
      { ...BLOCK_CLIP, bbox: box },
      {
        id: "outlines",
        kind: "surveys-region",
        logicalKey: SAVED_BLOCK.surveysPath,
        path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
        bbox: box,
      },
    );
    await withBlocks(notThere);
    expect(
      await heightDetailAt(`lidar-${SAVED_BLOCK.id}`, HERE.lon, HERE.lat),
    ).toBe("5 m NSW elevation model");
  });

  // Mutation: fall back to any saved outlines while online.
  it("asks the CDN for outlines a saved map does not hold", async () => {
    savedClips.push({
      id: "outlines",
      kind: "surveys-region",
      logicalKey: "master/lidar/v1/surveys-old.pmtiles",
      path: join(FIXTURES, "nsw-5m-z15-katoomba.pmtiles"),
      bbox: SAVED_BLOCK.coverage,
    });
    const asked = await withBlocks(notThere);
    await heightDetailAt("lidar-b-3758-2455-9f8e7d6c", HERE.lon, HERE.lat, {
      allowNetwork: true,
    });
    expect(asked.join()).toContain("surveys-1a2b3c4d.pmtiles");
  });

  // Mutation: read an archive over the network with no timeout.
  it("gives up on a stalled block and reads the next source", async () => {
    const asked = await withBlocks(() => new Promise<Response>(() => {}));
    vi.useFakeTimers();
    let done: Awaited<ReturnType<typeof sampleElevations>> | undefined;
    void sampleElevations([HERE], { allowNetwork: true }).then(
      (dem) => (done = dem),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked[0]).toContain("/heights.pmtiles");
    // Both archives stall; the fixture's saved worldwide tile is left.
    expect(done?.sourceIds).toEqual(["terrarium"]);
  });

  // Mutation: give up on every read after `TILE_FETCH_TIMEOUT_MS`, and a long
  // line on a slow signal falls to a coarser source.
  it("waits longer for a long line than for a point", async () => {
    const askedAfter = async (positions: number) => {
      const asked = await withBlocks(() => new Promise<Response>(() => {}));
      vi.useFakeTimers();
      void sampleElevations(
        Array.from({ length: positions }, (_, i) => ({
          lon: 150.295 + i * 0.0008, // all in one block
          lat: HERE.lat,
          distanceM: i * 65,
        })),
        { allowNetwork: true },
      );
      await vi.advanceTimersByTimeAsync(15_000);
      vi.useRealTimers();
      return new Set(asked).size;
    };
    expect(await askedAfter(1)).toBe(2); // the block, then the 5 m archive
    expect(await askedAfter(100)).toBe(1);
  });

  // Mutation: have `lidarBlocks` wait for the first read of the index.
  it("does not hold a lookup for an index that has not answered", async () => {
    const { resetLidarFeed } = await import("../map/lidarFeed");
    resetLidarFeed();
    clearOfflineDemCache();
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("index.json") ? new Promise<Response>(() => {}) : notThere(),
    );
    const dem = await sampleElevations([HERE], { allowNetwork: true });
    expect(dem.sourceIds).toEqual(["terrarium"]);
  });

  // Mutation: leave `blocksAtLineDetail` out of `sourcesFor`, and a long line
  // reads the block at its z17, a tile per sample.
  it("reads the blocks at z15 along a long line, and at full depth at a point", async () => {
    await withBlocks(notThere);
    const zooms = () => [
      ...new Set(
        archiveReads
          .filter(([id]) => id.startsWith("lidar-b-3758-2455"))
          .map(([, zoom]) => zoom),
      ),
    ];
    await sampleElevations([HERE], { allowNetwork: true });
    expect(zooms()).toEqual([17]);
    archiveReads.length = 0;
    await sampleElevations(
      Array.from({ length: 80 }, (_, i) => ({
        lon: 150.29 + i * 0.0015,
        lat: -33.7005,
        distanceM: i * 90,
      })),
      { allowNetwork: true },
    );
    expect(zooms()).toEqual([15]);
  });

  // Mutation: look the outlines' block up whatever `allowNetwork` says, or
  // leave the blocks or the saved areas out of the list `heightDetail` is given.
  it("says the detail of what it can read", async () => {
    const asked = await withBlocks(notThere);
    const detail = (id: string, allowNetwork = false) =>
      heightDetailAt(id, HERE.lon, HERE.lat, { allowNetwork });
    savedAreas.push({ id: "job", zmax: 17, captured: "201903" });
    expect(await detail("lidar-job")).toBe("1 m LiDAR, surveyed 2019");
    savedAreas.length = 0;
    expect(await detail("nsw-5m")).toBe("5 m NSW elevation model");
    expect(await detail("lidar-b-3758-2455-9f8e7d6c")).toBeNull();
    expect(asked).toEqual([]);
    // Its outlines are looked up, and are not there.
    expect(await detail("lidar-b-3758-2455-9f8e7d6c", true)).toBeNull();
    expect(asked.join()).toContain("surveys-1a2b3c4d.pmtiles");
  });
});

// Mutation: clear only the tile cache on sign-out, and an archive opened on a
// saved clip outlives the user, with the saved area's bounds in its header.
it("drops every open archive when the offline cache is cleared", async () => {
  const { demArchive } = await import("@logjam/shared");
  const opened = demArchive("https://cdn.test/held.pmtiles");
  expect(demArchive("https://cdn.test/held.pmtiles")).toBe(opened);
  clearOfflineDemCache();
  expect(demArchive("https://cdn.test/held.pmtiles")).not.toBe(opened);
});
