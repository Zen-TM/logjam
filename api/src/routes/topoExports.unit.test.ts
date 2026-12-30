import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  lat2tileY,
  lidarBlockAreas,
  lon2tileX,
  type SharpenedArea,
} from "@logjam/shared";

vi.mock("../lib/env", () => ({ getEnv: () => process.env }));
vi.mock("../lib/resolveUser", () => ({
  resolveUser: async () => ({
    id: "user-1",
    uiPreferences: null,
    monthlyComputeCredits: 100,
  }),
}));
const launch = vi.hoisted(() => vi.fn());
vi.mock("../lib/topoExportLauncher", () => ({
  createAndLaunchTopoExport: launch,
}));
const visible = vi.hoisted(() => vi.fn());
vi.mock("../services/sharpenedAreas", () => ({
  visibleSharpenedAreas: visible,
}));

const blocks = vi.hoisted(() => vi.fn());
vi.mock("../services/elevation", () => ({ lidarBlocks: blocks }));

import { errorHandler } from "../middleware/errorHandler";
import topoExportsRouter from "./topoExports";

const app = express();
app.use(express.json());
app.use("/topo-exports", topoExportsRouter);
app.use(errorHandler);

// A box near Katoomba, and areas whose z15 range holds it or lies far off.
const BOX = { west: 150.3, south: -33.71, east: 150.31, north: -33.7 };
const x = lon2tileX(BOX.west, 15);
const y = lat2tileY(BOX.north, 15);
const area = (id: string, over: Partial<SharpenedArea> = {}) => ({
  id,
  zmax: 16,
  tiles15: [x - 1, y - 1, x + 2, y + 2],
  coverage: [150.29, -33.72, 150.32, -33.69],
  contours: true,
  credit: "Elevation: derived from a LiDAR survey.",
  createdAt: "2026-10-20T00:00:00.000Z",
  keys: { heights: "h", slope: "s", contours: "c" },
  ...over,
});

const ORIGINAL_AUTH_MODE = process.env.AUTH_MODE;
beforeEach(() => {
  process.env.AUTH_MODE = "fake";
  launch.mockResolvedValue("export-1");
  blocks.mockResolvedValue([]);
});
afterEach(() => {
  process.env.AUTH_MODE = ORIGINAL_AUTH_MODE;
  launch.mockReset();
  visible.mockReset();
  blocks.mockReset();
});

describe("POST /topo-exports and sharpened areas", () => {
  // The worker reads only the areas named here, so this is the boundary:
  // only those the caller may read (visibleSharpenedAreas, whose owner,
  // sharee, stranger and revoked cases are api/src/__tests__/
  // sharpenedAreas.test.ts), only those in the box, in the router's order.
  // Mutations: name every completed area (or none), drop the box filter, or
  // drop the order.
  it("names the caller's readable areas in the box, finest first", async () => {
    visible.mockResolvedValue([
      area("coarse"),
      area("far", { tiles15: [x + 50, y + 50, x + 51, y + 51] }),
      area("fine", { zmax: 17 }),
    ]);
    const res = await request(app)
      .post("/topo-exports")
      .send({ bbox: BOX, layers: ["heights"], format: "geotiff" });
    expect(res.status).toBe(201);
    expect(visible).toHaveBeenCalledWith("user-1");
    expect(launch.mock.calls[0]![0].sourceJobIds).toEqual(["fine", "coarse"]);
  });
});

describe("POST /topo-exports and public LiDAR blocks", () => {
  // The worker reads the blocks itself and puts them where this list marks
  // them, so the marker's place is the clients' rule (withLidarBlocks). A
  // block's id names a tile, so none is stored. Mutations: leave the blocks
  // out of the ranking, or store their ids.
  it("marks where the blocks rank among the areas", async () => {
    visible.mockResolvedValue([
      area("older", { zmax: 17, captured: "201501" }),
      area("newer", { captured: "202501" }),
    ]);
    const entry = { rev: "0a1b2c3d", zmax: 16, contours: false };
    blocks.mockResolvedValue(
      lidarBlockAreas({
        v: 1,
        built: "2026-12-30T04:00:00Z",
        credit: "Elevation: made up.",
        surveysPath: "master/lidar/v1/surveys-1a2b.pmtiles",
        blocks: [0, 1].map((i) => ({
          ...entry,
          zmax: 16 as const,
          x: (x >> 3) + i,
          y: y >> 3,
          captured: "202001",
        })),
      }),
    );
    const res = await request(app)
      .post("/topo-exports")
      .send({
        bbox: { ...BOX, east: BOX.west + 0.1 },
        layers: ["heights"],
        format: "geotiff",
      });
    expect(res.status).toBe(201);
    expect(launch.mock.calls[0]![0].sourceJobIds).toEqual([
      "newer",
      "lidar",
      "older",
    ]);
  });
});

describe("POST /topo-exports and the worker's grid", () => {
  // The worker warps to the EPSG stored beside the box (the grid of the
  // ground there: areaExport.test.ts, `areaExportEpsg`), so the row must carry
  // it. Mutation: queue the box alone, and the worker falls back to its own
  // zone rule.
  it("queues the box with the EPSG of its grid", async () => {
    visible.mockResolvedValue([]);
    const res = await request(app)
      .post("/topo-exports")
      .send({ bbox: BOX, layers: ["heights"], format: "geotiff" });
    expect(res.status).toBe(201);
    expect(launch.mock.calls[0]![0].bbox).toEqual({ ...BOX, epsg: 7856 });
  });
});
