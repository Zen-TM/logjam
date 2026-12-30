// The elevation routes over public LiDAR blocks: the real sampler and index
// reader, with the CDN behind a faked `fetch` and made-up one-tile archives.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIDAR_INDEX_PATH,
  lidarBlockAreas,
  NSW_REGION,
  parseLidarIndex,
} from "@logjam/shared";

import { flatPng, singleTilePmtiles, tileAt } from "../../prisma/seedArchives";

const s3Send = vi.hoisted(() => vi.fn());
vi.mock("../services/awsClients", () => ({ s3: { send: s3Send } }));
vi.mock("../lib/env", () => ({
  getEnv: () => ({
    ...process.env,
    TOPO_CDN_BASE_URL: "https://cdn.test/",
  }),
}));
const warn = vi.hoisted(() => vi.fn());
vi.mock("../lib/logger", () => ({ logger: { warn, error: warn, info: warn } }));
vi.mock("../lib/resolveUser", () => ({
  resolveUser: async () => ({ id: "user-1" }),
}));
const visible = vi.hoisted(() => vi.fn());
vi.mock("../services/sharpenedAreas", () => ({
  visibleSharpenedAreas: visible,
}));

import { errorHandler } from "../middleware/errorHandler";
import { clearDemTileCache } from "../services/elevation";
import elevationRouter from "./elevation";

const app = express();
app.use(express.json());
app.use("/elevation", elevationRouter);
app.use(errorHandler);

const FIXTURES = join(__dirname, "../../../shared/src/__fixtures__");
const fixture = (name: string) => readFileSync(join(FIXTURES, name));
const index = JSON.parse(fixture("lidar-index.json").toString()) as {
  credit: string;
};
/** The index's first block: z17, captured 2018-04. */
const block = lidarBlockAreas(parseLidarIndex(index)!)[0]!;
/** Inside that block and the NSW 5 m fixture archive. */
const POINT: [number, number] = [150.3105, -33.7005];
/** Terrarium: a flat grey g is g*256 + g + g/256 - 32768 metres. */
const archive = (zoom: number, grey: number) =>
  singleTilePmtiles({
    ...tileAt(zoom, ...POINT),
    tile: flatPng(grey),
    type: "png",
  });
const BLOCK_HEIGHT = archive(17, 130);
const AREA_HEIGHT = archive(17, 128);

const range = (bytes: Buffer, header: string) => {
  const [from, to] = header.replace("bytes=", "").split("-").map(Number);
  return new Uint8Array(bytes.subarray(from, to! + 1));
};

/** How the CDN answers for the index; each test may replace it. */
let serveIndex: (signal?: AbortSignal | null) => Promise<Response>;
let blockMissing = false;
let blockHeights = BLOCK_HEIGHT;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === `https://cdn.test/${LIDAR_INDEX_PATH}`)
    return serveIndex(init?.signal);
  const bytes =
    url === `https://cdn.test/${block.paths.heights}` && !blockMissing
      ? blockHeights
      : url === `https://cdn.test/${NSW_REGION.terrain.heights.archivePath}`
        ? fixture("nsw-5m-z15-katoomba.pmtiles")
        : null;
  if (!bytes) return new Response("", { status: 404 });
  return new Response(range(bytes, new Headers(init?.headers).get("range")!), {
    status: 206,
  });
});
const indexReads = () =>
  fetchMock.mock.calls.filter(([url]) => url.endsWith("index.json")).length;

const area = (captured?: string) => ({
  id: "job-1",
  zmax: 17,
  tiles15: (() => {
    const { x, y } = tileAt(15, ...POINT);
    return [x & ~1, y & ~1, x | 1, y | 1];
  })(),
  coverage: [150.3, -33.71, 150.32, -33.69],
  contours: false,
  credit: "Elevation: a survey.",
  createdAt: "2026-10-24T00:00:00.000Z",
  captured,
  keys: { heights: "h", slope: "s", contours: null },
});

const height = async () => {
  const res = await request(app)
    .post("/elevation/point")
    .send({ point: POINT });
  expect(res.status).toBe(200);
  return res.body as {
    elevationM: number;
    demSourceIds: string[];
    attribution: string;
  };
};
const BLOCK_ID = `lidar-${block.id}`;

beforeEach(() => {
  visible.mockResolvedValue([]);
  serveIndex = async () =>
    new Response(new Uint8Array(fixture("lidar-index.json")));
  blockMissing = false;
  blockHeights = BLOCK_HEIGHT;
  s3Send.mockImplementation(
    async (command: { input: Record<string, string> }) => {
      const bytes = range(AREA_HEIGHT, command.input.Range!);
      return {
        Body: { transformToByteArray: async () => bytes },
        ETag: '"e"',
      };
    },
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  clearDemTileCache();
  fetchMock.mockClear();
  warn.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("heights with public LiDAR blocks", () => {
  // Mutations: sample without the blocks, or credit without them.
  it("answers from the block, over the 5 m archive", async () => {
    const body = await height();
    expect(body.demSourceIds).toEqual([BLOCK_ID]);
    expect(body.elevationM).toBeCloseTo(642.5, 1);
    expect(body.attribution).toBe(
      `${index.credit} ${NSW_REGION.terrain.heights.credit}`,
    );
  });

  it("answers a profile from the block, and past it from what is there", async () => {
    const res = await request(app)
      .post("/elevation/profile")
      .send({ points: [POINT, [150.3187, -33.7052]] });
    expect(res.status).toBe(200);
    expect(res.body.demSourceIds).toEqual(
      expect.arrayContaining([BLOCK_ID, NSW_REGION.terrain.heights.id]),
    );
  });

  // Mutation: read the blocks at their deepest zoom however long the line.
  it("reads a long line from the block's z15 level", async () => {
    blockHeights = archive(15, 130);
    const res = await request(app)
      .post("/elevation/profile")
      .send({ points: [POINT, [151.3, -33.7]] });
    expect(res.status).toBe(200);
    expect(res.body.demSourceIds).toContain(BLOCK_ID);
  });

  // Mutation: rank the blocks over every area, or never over one.
  it("keeps the caller's area on top unless the block is newer", async () => {
    for (const captured of [undefined, "201804", "202107"]) {
      visible.mockResolvedValue([area(captured)]);
      clearDemTileCache();
      expect((await height()).demSourceIds).toEqual(["lidar-job-1"]);
    }
    visible.mockResolvedValue([area("201108")]);
    clearDemTileCache();
    expect((await height()).demSourceIds).toEqual([BLOCK_ID]);
  });

  // Mutation: let a bad index throw, or remember it as blocks.
  it.each([
    ["is missing", async () => new Response("", { status: 404 })],
    ["is not JSON", async () => new Response("<html>")],
    ["is another version", async () => new Response('{"v":2,"blocks":[]}')],
    [
      "stalls",
      (signal?: AbortSignal | null) =>
        signal?.aborted
          ? Promise.reject(new Error("aborted"))
          : new Promise<Response>(() => {}),
    ],
  ])("answers 5 m when the index %s", async (name, serve) => {
    serveIndex = serve;
    if (name === "stalls") {
      const real = AbortSignal.timeout.bind(AbortSignal);
      let first = true;
      // The index is the first read; only its timeout has already expired.
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const signal = first ? AbortSignal.abort() : real(ms);
        first = false;
        return signal;
      });
    }
    expect((await height()).demSourceIds).toEqual([
      NSW_REGION.terrain.heights.id,
    ]);
  });

  // Mutations: read the index on every request, drop the last good one when a
  // read fails, or hold a request until the fresh one arrives.
  it("reads the index once in five minutes and keeps the last good one", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await height();
    await height();
    expect(indexReads()).toBe(1);
    expect(fetchMock.mock.calls[0]![1]).toEqual({
      signal: expect.any(AbortSignal),
    });

    now.mockReturnValue(1_000_000 + 5 * 60_000);
    serveIndex = () => new Promise<Response>(() => {});
    expect((await height()).demSourceIds).toEqual([BLOCK_ID]);
    expect(indexReads()).toBe(2);
  });

  it("keeps the blocks after a failed re-read", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await height();
    now.mockReturnValue(1_000_000 + 5 * 60_000);
    serveIndex = async () => new Response("", { status: 500 });
    await height();
    now.mockReturnValue(1_000_000 + 5 * 60_000 + 1);
    expect((await height()).demSourceIds).toEqual([BLOCK_ID]);
    expect(indexReads()).toBe(2);
  });

  // Mutation: log the source id of an archive that will not open, which for a
  // block is its tile.
  it("logs no coordinate and no block when a block's file is missing", async () => {
    blockMissing = true;
    expect((await height()).demSourceIds).toEqual([
      NSW_REGION.terrain.heights.id,
    ]);
    expect(warn).toHaveBeenCalled();
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of ["3758", "2455", "9f8e7d6c", "150.31", "33.70"])
      expect(logged).not.toContain(secret);
  });
});
