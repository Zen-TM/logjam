// GET /ropewiki/canyons: open to a guest with no account (api/AGENTS.md), so it
// stays a read of the public list, behind its own limiter.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  importContents,
  NSW_REGION,
  parseVectorImport,
  planImport,
  ropeWikiIdOf,
  SOURCES_FIELD_KEY,
} from "@logjam/shared";

const getCanyons = vi.hoisted(() => vi.fn());

vi.mock("../lib/env", () => ({ getEnv: () => process.env }));
// No method: a query for any user's row throws.
vi.mock("../services/prisma", () => ({ default: {} }));
vi.mock("../services/ropeWikiCache", () => ({
  getRopeWikiCanyons: getCanyons,
}));

import { errorHandler } from "../middleware/errorHandler";
import { parseRopeWikiCsv } from "../services/ropewiki";
import router from "./ropewiki";

const app = express();
// Each test asks from its own address, so none spends another's limit.
app.set("trust proxy", true);
app.use("/ropewiki", router);
app.use(errorHandler);

const ask = (from: string, query = "") =>
  request(app).get(`/ropewiki/canyons${query}`).set("X-Forwarded-For", from);

const csv = readFileSync(
  join(__dirname, "../services/__fixtures__/ropewiki-nsw-sample.csv"),
  "utf8",
);

beforeEach(() => {
  getCanyons.mockReset().mockResolvedValue(parseRopeWikiCsv(csv, "french"));
});

describe("GET /ropewiki/canyons", () => {
  // Mutation: write `sources` or `fields` under another name, or swap the
  // coordinates, and the phone's parser loses them.
  it("answers with no token, in a form the phone's importer reads whole", async () => {
    const res = await ask("192.0.2.1", "?region=nsw");
    expect(res.status).toBe(200);
    const { places } = planImport(
      importContents(parseVectorImport("list.geojson", res.text)),
      { ways: "none", waypoints: "places" },
      "",
    );
    expect(places).toHaveLength(3);
    const claustral = places.find((p) => p.name === "Claustral Canyon")!;
    expect(claustral.latitude).toBeCloseTo(-33.5592, 4);
    expect(claustral.longitude).toBeCloseTo(150.4033, 4);
    expect(claustral.fields).toHaveProperty("v_grade");
    expect(claustral.sources?.[0][0]).toBe("RopeWiki");
  });

  // Mutation: change the link `parseRopeWikiCsv` writes, and "From RopeWiki"
  // loses every canyon a guest imported.
  it("links each canyon to the page its id is read back from", () => {
    const { places } = parseRopeWikiCsv(csv, "french");
    expect(places).toHaveLength(3);
    for (const { ropeWikiId, attributes } of places)
      expect(
        ropeWikiIdOf({
          fieldValues: { [SOURCES_FIELD_KEY]: attributes.sources },
        }),
      ).toBe(ropeWikiId);
  });

  // Mutation: pass `req.query.fresh` on, and a stranger makes us fetch.
  it("never fetches from RopeWiki, whatever is asked", async () => {
    await ask("192.0.2.2", "?region=nsw&fresh=true");
    expect(getCanyons.mock.calls).toEqual([[NSW_REGION.canyons, "french"]]);
  });

  // Mutation: drop ropeWikiHeavyLimiter from the route.
  it("is limited per address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask("192.0.2.3")).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
