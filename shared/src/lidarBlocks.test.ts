import { describe, expect, it } from "vitest";

import fixture from "./__fixtures__/lidar-index.json" with { type: "json" };
import { demCredits, DEM_SOURCES } from "./demSources.js";
import {
  LIDAR_INDEX_PATH,
  lidarBlockAreas,
  parseLidarIndex,
  withLidarBlocks,
} from "./lidarBlocks.js";
import { NSW_REGION } from "./regions.js";
import {
  areasInBox,
  compareSharpenedAreas,
  demSourcesFor,
  terrainTileArchive,
  type SharpenedArea,
} from "./sharpen.js";

const index = parseLidarIndex(fixture)!;
const blocks = lidarBlockAreas(index);
const [fine, coarse, filled] = blocks;

/** A user's area over the ground of the fixture's first block. */
const mine = (over: Partial<SharpenedArea> = {}): SharpenedArea => ({
  id: "job-1",
  zmax: 17,
  tiles15: [30064, 19644, 30067, 19647],
  coverage: [150.31, -33.72, 150.32, -33.71],
  contours: true,
  credit: "Elevation: a survey.",
  createdAt: "2026-10-24T00:00:00.000Z",
  ...over,
});

describe("parseLidarIndex", () => {
  it("reads the example the build script writes", () => {
    expect(LIDAR_INDEX_PATH).toBe("master/lidar/v1/index.json");
    expect(index.surveysPath).toBe("master/lidar/v1/surveys-1a2b3c4d.pmtiles");
    expect(index.blocks).toHaveLength(3);
    expect(parseLidarIndex({ ...fixture, later: 1 })).not.toBeNull();
  });

  // Mutation: skip a bad entry instead of rejecting the file, or take a path
  // as written.
  it("rejects the whole file for one bad field", () => {
    const [first, ...rest] = fixture.blocks;
    const withBlock = (over: object) => ({
      ...fixture,
      blocks: [{ ...first, ...over }, ...rest],
    });
    for (const bad of [
      null,
      "junk",
      { ...fixture, v: 2 },
      { ...fixture, built: "soon" },
      { ...fixture, credit: "" },
      { ...fixture, surveys: "../../dem/nsw-5m.pmtiles" },
      { ...fixture, blocks: {} },
      { ...fixture, blocks: [...fixture.blocks, first] },
      withBlock({ x: 4096 }),
      withBlock({ y: 1.5 }),
      withBlock({ rev: "../../.." }),
      withBlock({ zmax: 15 }),
      withBlock({ captured: "2018" }),
      withBlock({ captured: undefined }),
      withBlock({ contours: "yes" }),
    ])
      expect(parseLidarIndex(bad)).toBeNull();
  });
});

describe("lidarBlockAreas", () => {
  it("is one z12 tile's z15 range, box and files", () => {
    expect(fine).toMatchObject({
      id: "b-3758-2455-9f8e7d6c",
      tiles15: [30064, 19640, 30071, 19647],
      paths: {
        heights: "master/lidar/v1/3758-2455-9f8e7d6c/heights.pmtiles",
        slope: "master/lidar/v1/3758-2455-9f8e7d6c/slope.pmtiles",
        contours: "master/lidar/v1/3758-2455-9f8e7d6c/contours.pmtiles",
      },
    });
    const [west, south, east, north] = fine!.coverage;
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);
    expect(east).toBeCloseTo(coarse!.coverage[0], 10);
    expect(filled!.paths.contours).toBeNull();
  });

  // Mutation: give a block an `areaId`, and each runtime looks for it among
  // the caller's private areas.
  it("is a public archive source", () => {
    const source = demSourcesFor([fine!])[0]!;
    expect(source).toMatchObject({
      id: "lidar-b-3758-2455-9f8e7d6c",
      sampleZoom: 17,
      archivePath: fine!.paths.heights,
      licence: "cc-by-4",
    });
    expect(source.areaId).toBeUndefined();
  });

  // Mutation: widen the region's line to `areaId` sources only, and the 5 m
  // fill a block holds goes uncredited.
  it("credits the index and the region that fills it", () => {
    const sources = demSourcesFor(blocks);
    expect(demCredits([sources[0]!.id], sources)).toEqual([
      index.credit,
      NSW_REGION.terrain.heights.credit,
    ]);
    expect(sources.length).toBe(blocks.length + DEM_SOURCES.length);
  });

  it("is routed over the statewide archive inside its tile only", () => {
    const [x0, y0] = fine!.tiles15;
    const at = (x: number) =>
      terrainTileArchive([fine!], "heights", 15, x, y0, 15);
    expect(at(x0)).toBe(fine);
    expect(at(x0 - 1)).toBe("statewide");
    const [west, south, east, north] = fine!.coverage;
    const box = { west: west + 0.01, south: south + 0.01, east: west + 0.02 };
    expect(areasInBox(blocks, { ...box, north: south + 0.02 })).toEqual([fine]);
    expect(east - west).toBeGreaterThan(0.08);
    expect(north - south).toBeGreaterThan(0.06);
  });
});

describe("withLidarBlocks", () => {
  const first = (areas: readonly SharpenedArea[]) =>
    areasInBox(areas, {
      west: 150.31,
      south: -33.72,
      east: 150.311,
      north: -33.719,
    })[0]!.id;
  const ranked = (area: SharpenedArea, over = blocks) =>
    first(withLidarBlocks([area], over));

  // Mutation: treat an unknown month as old, or compare with `>=`.
  it("keeps a user's area on top unless the blocks are known to be newer", () => {
    expect(ranked(mine())).toBe("job-1");
    expect(ranked(mine({ captured: "201804" }))).toBe("job-1");
    expect(ranked(mine({ captured: "202001" }))).toBe("job-1");
    expect(ranked(mine({ captured: "201706" }))).toBe(fine!.id);
    // Under a newer block even where the area is finer than it.
    expect(ranked(mine({ captured: "201706" }), [{ ...fine!, zmax: 16 }])).toBe(
      fine!.id,
    );
  });

  // Mutation: ask whether ANY block the area meets is newer.
  it("needs every block the area meets to be newer", () => {
    // Meets the 2018 block and the 2021 one.
    const wide = (captured: string) =>
      mine({ captured, tiles15: [30064, 19644, 30073, 19647] });
    expect(ranked(wide("201706"))).toBe(fine!.id);
    expect(ranked(wide("201901"))).toBe("job-1");
    const down = mine({
      captured: "201706",
      tiles15: [30064, 19646, 30067, 19649],
    });
    // Its southern block holds fill, so has no month.
    expect(withLidarBlocks([down], blocks)[0]!.tier).toBeUndefined();
  });

  it("leaves an area that meets no block as it was", () => {
    const far = mine({ captured: "201001", tiles15: [0, 0, 1, 1] });
    expect(withLidarBlocks([far], blocks)[0]).toBe(far);
  });

  // Mutation: compare captures pairwise inside the comparator, and these three
  // order in a circle: area 2015 1 m > area 2020 2 m > block 2018 > the first.
  it("orders an old fine area, a new coarse one and a block without a circle", () => {
    const old = mine({ id: "old", captured: "201501" });
    const recent = mine({ id: "recent", captured: "202001", zmax: 16 });
    const all = withLidarBlocks([old, recent], [fine!]);
    expect([...all].sort(compareSharpenedAreas).map((a) => a.id)).toEqual([
      "recent",
      fine!.id,
      "old",
    ]);
  });
});
