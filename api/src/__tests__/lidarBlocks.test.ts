// Public LiDAR blocks beside users' sharpened areas (ADR 0040): a block
// answers everyone, and another user's area still never answers.
//
// The router runs in this process, on the real database and MiniStack, with a
// throwaway server for the CDN: the running API holds its block index for five
// minutes, and a block in the shared bucket would change other files' heights.
//
// Mutation that turns it red: `routedAreas` given every user's areas, or
// visibleSharpenedAreas without the owner/share filter.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  LIDAR_INDEX_PATH,
  lidarBlockAreas,
  parseLidarIndex,
} from "@logjam/shared";

import {
  flatPng,
  singleTilePmtiles,
  tileAt,
  tileBounds,
} from "../../prisma/seedArchives";
import { errorHandler } from "../middleware/errorHandler";
import router from "../routes/elevation";
import prisma from "../services/prisma";
import { s3 } from "../services/awsClients";
import { ALICE_ID, ALICE_SUB, BOB_SUB, CAROL_SUB, as } from "./_actors";

const index = readFileSync(
  join(__dirname, "../../../shared/src/__fixtures__/lidar-index.json"),
);
const block = lidarBlockAreas(parseLidarIndex(JSON.parse(`${index}`))!)[0]!;
/** In the index's first block, away from other files' areas. */
const POINT: [number, number] = [150.355, -33.68];
const archive = (zoom: number, grey: number) =>
  singleTilePmtiles({
    ...tileAt(zoom, ...POINT),
    tile: flatPng(grey),
    type: "png",
  });
const BLOCK_HEIGHT = archive(17, 130);

const id = randomUUID();
const heightsKey = `outputs/${id}/heights.pmtiles`;
let cdn: Server;
const app = express();
// The environment is read when the first module loads it, so the CDN is
// swapped here, not in `process.env`.
const override = vi.hoisted(() => ({}) as { TOPO_CDN_BASE_URL?: string });
vi.mock("../lib/env", async (original) => {
  const real = await original<typeof import("../lib/env")>();
  return { ...real, getEnv: () => ({ ...real.getEnv(), ...override }) };
});

beforeAll(async () => {
  cdn = createServer((req, res) => {
    if (req.url === `/${LIDAR_INDEX_PATH}`) return void res.end(index);
    if (req.url !== `/${block.paths.heights}`)
      return void res.writeHead(404).end();
    const [from, to] = req.headers
      .range!.replace("bytes=", "")
      .split("-")
      .map(Number);
    res.writeHead(206).end(BLOCK_HEIGHT.subarray(from, to! + 1));
  });
  await new Promise<void>((done) => cdn.listen(0, "127.0.0.1", done));
  override.TOPO_CDN_BASE_URL = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`;
  app.use(express.json());
  app.use("/elevation", router);
  app.use(errorHandler);

  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.S3_BUCKET_TOPO,
      Key: heightsKey,
      Body: archive(16, 128),
    }),
  );
  const tile = tileAt(16, ...POINT);
  const z15 = { x: tile.x >> 1, y: tile.y >> 1 };
  await prisma.topoJob.create({
    data: {
      id,
      userId: ALICE_ID,
      status: "complete",
      name: "lidar block test",
      sharpen: {
        v: 1,
        zmax: 16,
        tiles15: [z15.x & ~1, z15.y & ~1, z15.x | 1, z15.y | 1],
        coverage: [...tileBounds(16, tile.x, tile.y)],
        ground: "class-2",
        extracted: null,
        captured: null,
        credit: "Elevation: derived from a made-up survey. CC BY 3.0 AU.",
        keys: { heights: heightsKey, slope: `outputs/${id}/slope.pmtiles` },
        vegetation: false,
      },
    },
  });
});

afterAll(async () => {
  cdn.close();
  await prisma.topoJob.deleteMany({ where: { id } });
  await s3.send(
    new DeleteObjectCommand({
      Bucket: process.env.S3_BUCKET_TOPO,
      Key: heightsKey,
    }),
  );
});

const sourcesFor = async (sub: string) => {
  const res = await request(app)
    .post("/elevation/point")
    .set(as(sub))
    .send({ point: POINT });
  expect(res.status).toBe(200);
  return res.body.demSourceIds[0] as string;
};

describe("a public LiDAR block beside a sharpened area", () => {
  it("answers everyone but the area's owner", async () => {
    expect(await sourcesFor(ALICE_SUB)).toBe(`lidar-${id}`);
    expect(await sourcesFor(BOB_SUB)).toBe(`lidar-${block.id}`);
    expect(await sourcesFor(CAROL_SUB)).toBe(`lidar-${block.id}`);
  });
});
