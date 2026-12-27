// A provider tile request is a plain HTTP client: it carries no header of ours.
import { describe, expect, it, vi } from "vitest";
import { DEM_SOURCE_ID, planRegionTiles } from "@logjam/shared";

const tileFetch = vi.hoisted(() => vi.fn());
const batches = vi.hoisted(() => vi.fn());
/** The tiles already in the file, "z/x/y" to its bytes. */
const inFile = vi.hoisted(() => new Map<string, Uint8Array>());
const steps = vi.hoisted((): string[] => []);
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
  insertArtifact: vi.fn(
    async (_: unknown, options?: { announce?: boolean }) => {
      steps.push(options?.announce === false ? "insert" : "insert+announce");
    },
  ),
  setArtifactSize: vi.fn(),
  notifyRegistryChanged: () => steps.push("announce"),
}));
vi.mock("./regionMbtiles", () => ({
  openRegionMbtiles: async () => ({ db: {}, uri: "" }),
  initRegionMbtiles: vi.fn(),
  readRegionBuildState: async () => null,
  listRegionTileKeys: async () => new Set(inFile.keys()),
  readRegionTile: async (_: unknown, z: number, x: number, y: number) =>
    inFile.get(`${z}/${x}/${y}`),
  writeRegionBatch: batches,
  closeRegionMbtiles: async () => {
    steps.push("close");
  },
  deleteRegionFile: vi.fn(),
  countRegionTiles: async () =>
    batches.mock.calls.reduce((n, [, tiles]) => n + tiles.length, inFile.size),
  finalizeRegionMbtiles: async () => {
    steps.push("finalize");
  },
  sampleRegionTilesLookRight: async () => true,
}));

const { runRegionDownload } = await import("./regionTileDownload");

/** The four z16 children of one z15 tile. */
function fourChildren() {
  const west = (30140 / 32768) * 360 - 180;
  const span = 360 / 32768;
  const lat = (y: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 32768))) * 180) / Math.PI;
  return {
    id: "r2",
    basemapId: "nsw-base" as const,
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
  };
}

/** One polygon over a whole tile: something a child can be cut from. */
const PARENT_TILE = Uint8Array.from(
  [
    "1a1c 7802 0a0161 1212 1803 220e",
    "090000 1a 8040 00 00 8040 ff3f 00 0f",
    "28 8020",
  ]
    .join("")
    .replaceAll(" ", "")
    .match(/../g)!
    .map((byte) => parseInt(byte, 16)),
);

/** Far western NSW, where the service stops well short of z15. */
const WESTERN = {
  ...fourChildren(),
  bbox: { west: 143, south: -32.33, east: 143.03, north: -32.3 },
  zMin: 8,
};

/** A `tilemap` answer holding everything over `WESTERN` to `depth`, no deeper. */
function tileIndex(depth: number, box = WESTERN.bbox) {
  const plan = planRegionTiles(box, depth, depth).perZoom[0]!;
  const node = (z: number, x: number, y: number): unknown => {
    const by = 2 ** (depth - z);
    const touches =
      (x + 1) * by > plan.x0 &&
      x * by <= plan.x1 &&
      (y + 1) * by > plan.y0 &&
      y * by <= plan.y1;
    if (z === depth || !touches) return 1;
    return [0, 1, 2, 3].map((i) =>
      node(z + 1, x * 2 + (i % 2), y * 2 + (i >> 1)),
    );
  };
  return { index: node(0, 0, 0) };
}

const tileOf = (url: string) => {
  const [z, y, x] = url
    .match(/tile\/(\d+)\/(\d+)\/(\d+)/)!
    .slice(1)
    .map(Number);
  return { z: z!, x: x!, y: y! };
};

const answer = (status: number, body = new Uint8Array()) => ({
  status,
  headers: new Headers({ "content-type": "application/x-protobuf" }),
  bytes: async () => body,
});

/** The NSW service: its index, a tile where that has one, and 500 elsewhere. */
function serve(index: unknown, depth: number, indexStatus = 200) {
  batches.mockClear();
  inFile.clear();
  tileFetch.mockReset();
  tileFetch.mockImplementation(async (url: string) => {
    if (url.includes("tilemap"))
      return { status: indexStatus, json: async () => index };
    return tileOf(url).z <= depth ? answer(200, PARENT_TILE) : answer(500);
  });
}

const asked = () =>
  tileFetch.mock.calls
    .map(([url]) => url as string)
    .filter((url) => !url.includes("tilemap"));
const stored = (): { z: number; bytes: Uint8Array }[] =>
  batches.mock.calls.flatMap(([, tiles]) => tiles);

/** A run with the token bucket's waits skipped. */
async function run(
  spec: Parameters<typeof runRegionDownload>[0],
  onProgress: Parameters<typeof runRegionDownload>[1] = () => {},
) {
  vi.useFakeTimers();
  const outcome = runRegionDownload(spec, onProgress, { stop: null });
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  return outcome;
}

describe("runRegionDownload", () => {
  // Mutation: let each worker write its own batch: two exclusive transactions
  // at once end the save in "database is locked".
  it("writes one batch at a time", async () => {
    serve(tileIndex(10), 10);
    let writing = 0;
    let most = 0;
    batches.mockImplementation(async () => {
      most = Math.max(most, ++writing);
      await new Promise((resolve) => setTimeout(resolve, 50));
      writing -= 1;
    });
    await run(WESTERN);
    batches.mockReset();
    expect(most).toBe(1);
  });

  // Mutation: fetch a tile whatever the index says, or cut at z16 too.
  it("asks only for the tiles the index has, and cuts the rest from them", async () => {
    serve(tileIndex(10), 10);
    const total = planRegionTiles(WESTERN.bbox, 8, 16).totalTiles;
    let done = 0;
    const outcome = await run(WESTERN, (p) => (done = p.tilesDone));
    expect(outcome).toMatchObject({ status: "ready", gaps: 0, failed: 0 });
    expect(asked().length).toBe(
      planRegionTiles(WESTERN.bbox, 8, 10).totalTiles,
    );
    expect(stored()).toHaveLength(total);
    expect(done).toBe(total);
    for (const tile of stored()) {
      if (tile.z === 16) expect(tile.bytes).toHaveLength(0);
      else expect(tile.bytes[0]).toBe(0x1a);
      if (tile.z > 10 && tile.z < 16)
        expect(tile.bytes).not.toEqual(PARENT_TILE);
    }
    for (const [, init] of tileFetch.mock.calls)
      expect(Object.keys(init)).toEqual(["signal"]);
  });

  // Mutation: take an ancestor from the network even when the file holds it.
  it("cuts from the file's own tiles on a resume", async () => {
    serve(tileIndex(10), 10);
    for (const level of planRegionTiles(WESTERN.bbox, 8, 10).perZoom)
      for (let x = level.x0; x <= level.x1; x++)
        for (let y = level.y0; y <= level.y1; y++)
          inFile.set(`${level.z}/${x}/${y}`, PARENT_TILE);
    const outcome = await run(WESTERN);
    expect(outcome).toMatchObject({ status: "ready", failed: 0 });
    expect(asked()).toEqual([]);
  });

  // Mutation: ask for tiles without the index: one the service lacks can
  // answer 204, which is kept as an empty tile for good. Or retry a refusal.
  it.each([
    [503, 5, { status: "failed", code: "provider-errors" }],
    [429, 1, { status: "paused", reason: "provider-backoff" }],
    [403, 1, { status: "paused", reason: "provider-backoff" }],
  ])(
    "asks for no tile when the index answers %i",
    async (status, tries, end) => {
      serve(null, 16, status);
      expect(await run(fourChildren())).toEqual(end);
      expect(asked()).toEqual([]);
      expect(tileFetch).toHaveBeenCalledTimes(tries);
    },
  );

  // Mutation: store an empty tile where the service fails on a tile it has.
  it("counts an error on a tile the index has as a failure", async () => {
    serve(tileIndex(16, fourChildren().bbox), 10);
    expect(await run(fourChildren())).toMatchObject({ failed: 4 });
    expect(stored()).toHaveLength(0);
  });

  // Mutation: announce the save from `insertArtifact`: the NSW merge attaches
  // a file still open in WAL, and the download's journal flip fails.
  it("announces a save only once its file is closed", async () => {
    steps.length = 0;
    serve(tileIndex(16, fourChildren().bbox), 16);
    await runRegionDownload(fourChildren(), () => {}, { stop: null });
    expect(steps).toEqual(["insert", "finalize", "close", "announce"]);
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
