import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  blocksAtLineDetail,
  CLIMB_SOURCES,
  climbRank,
  DEM_SOURCES,
  GPS_CLIMB_SOURCE,
  SHARPENED_CLIMB_SOURCE,
  clearDemArchives,
  demArchive,
  readDemArchive,
  TERRARIUM,
  demCredits,
  demSourceCovers,
  demTileUrl,
  isFinerClimbSource,
  sampleDem,
  worldwideSource,
  type DemSource,
  type DemTileReader,
} from "./demSources.js";
import { demSlopeAt, demSlopeReading } from "./demSlope.js";
import { DEM_TILE_SIZE } from "./demTiles.js";
import { buildElevationProfile, densifyLineSegments } from "./elevation.js";
import { RECORDED_CLIMB_METHOD } from "./recordedClimb.js";
import { sharpenedDemSource } from "./sharpen.js";
import { layerIn, NSW_REGION, regionHolds, WORLD } from "./regions.js";
import { SIM_REGIONS, SIM_WORLD } from "./simRegions.js";
import { ARCHIVE_WORLD } from "./archiveWorld.testHelper.js";

describe("demTileUrl", () => {
  // The decode fixture is a REAL terrarium tile named for its address: z13,
  // x=7516, y=4911 (Blue Gum Forest / Grose Valley). That makes it the one
  // address whose correct URL is independently known.
  it("addresses the tile the committed decode fixture came from", () => {
    expect(demTileUrl(TERRARIUM, 7516, 4911)).toBe(
      "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/13/7516/4911.png",
    );
  });

  it("uses the XYZ row, not the TMS row an MBTiles store flips to", () => {
    // Silent failure guard: the TMS row at z13 (8191 - 4911 = 3280) is also a
    // real tile, so the wrong one returns heights rather than an error.
    expect(demTileUrl(TERRARIUM, 7516, 4911)).not.toContain("3280");
  });
});

describe("the declaration", () => {
  it("ends in a worldwide source, so the walk always has a last resort", () => {
    expect(DEM_SOURCES.at(-1)!.coverage).toBeNull();
  });

  // Mutation: give a source two of a tile set, an archive and an area, or
  // none, and each reader has to guess which one to read.
  it("serves each source one way: a tile set, an archive or an area's", () => {
    const area = sharpenedDemSource({
      id: "a1",
      zmax: 16,
      tiles15: [0, 0, 1, 1],
      coverage: [150, -34, 150.01, -33.99],
      contours: true,
      credit: "Elevation: a survey.",
      createdAt: "2026-10-24T00:00:00.000Z",
    });
    for (const source of [...DEM_SOURCES, area])
      expect(
        [source.urlTemplate, source.archivePath, source.areaId].filter(
          (way) => way != null,
        ),
        source.id,
      ).toHaveLength(1);
  });

  it("credits only the sources a result was read from", () => {
    expect(demCredits(["terrarium"])).toEqual([TERRARIUM.credit]);
    expect(demCredits([])).toEqual([]);
  });

  // Mutation: pair every area with `regions[0]` in demCredits in place of the
  // region `regionOfArea` finds, and an area outside every region is credited
  // to the first one; drop the `coverage` test and an area with none throws.
  it("credits an area with the heights of the region it lies in", () => {
    const area = (coverage: DemSource["coverage"]) => ({
      ...sharpenedDemSource({
        id: "a1",
        zmax: 16,
        tiles15: [0, 0, 1, 1],
        coverage: [0, 0, 0, 0],
        contours: true,
        credit: "Elevation: a survey.",
        createdAt: "2026-10-24T00:00:00.000Z",
      }),
      coverage,
    });
    const nz = SIM_REGIONS.find((r) => r.id === "simnz")!;
    const inNz = area([169.22, -44.08, 169.28, -44.03]);
    expect(demCredits([inNz.id], [inNz], SIM_REGIONS)).toEqual([
      "Elevation: a survey.",
      nz.terrain.heights!.credit,
    ]);
    const nowhere = area([0, 0, 0.01, 0.01]);
    expect(demCredits([nowhere.id], [nowhere], SIM_REGIONS)).toEqual([
      "Elevation: a survey.",
    ]);
    const unplaced = area(null);
    expect(demCredits([unplaced.id], [unplaced], SIM_REGIONS)).toEqual([
      "Elevation: a survey.",
    ]);
  });

  // Mutation: find the area's region with `areasInRegion` (the first region
  // its box touches) in place of `regionOfArea` in demCredits, and an area on
  // a border is credited to the neighbour the worker did not fill it from.
  it("credits a sharpened area with the region that filled it", () => {
    const square = (west: number, east: number) =>
      [
        [west, 0],
        [east, 0],
        [east, 1],
        [west, 1],
      ] as const;
    // Two made-up neighbours that meet at longitude 1.
    const [nz, utah] = SIM_REGIONS;
    const first = { ...nz!, id: "first", borders: [square(0, 1)] };
    const second = { ...utah!, id: "second", borders: [square(1, 2)] };
    // Its box takes in ground of both, and its centre (1.1) is in the second.
    const straddling = {
      ...sharpenedDemSource({
        id: "a1",
        zmax: 16,
        tiles15: [0, 0, 1, 1],
        coverage: [0.9, 0.4, 1.3, 0.6],
        contours: true,
        credit: "Elevation: a survey.",
        createdAt: "2026-10-24T00:00:00.000Z",
      }),
    };
    expect(straddling.coverage).toEqual([0.9, 0.4, 1.3, 0.6]);
    expect(demCredits([straddling.id], [straddling], [first, second])).toEqual([
      "Elevation: a survey.",
      utah!.terrain.heights!.credit,
    ]);
  });

  // Mutation: drop the `worldFillCredit` line from `demCredits`, and a height
  // read from a region's archive past its own data, which holds the world's
  // heights there, is credited to the region alone.
  it("credits the world's heights beside a region's, where the world declares them", () => {
    const [nz] = SIM_REGIONS;
    const heights = nz!.dem[0]!;
    const world = SIM_WORLD.terrain.heights!.credit;
    expect(demCredits([heights.id], [heights], SIM_REGIONS, SIM_WORLD)).toEqual(
      [heights.credit, world],
    );
    const area = sharpenedDemSource({
      id: "a1",
      zmax: 16,
      tiles15: [0, 0, 1, 1],
      coverage: [169.2, -44.1, 169.3, -44.01],
      contours: true,
      credit: "Elevation: a survey.",
      createdAt: "2026-10-24T00:00:00.000Z",
    });
    expect(demCredits([area.id], [area], SIM_REGIONS, SIM_WORLD)).toEqual([
      "Elevation: a survey.",
      heights.credit,
      world,
    ]);
    // The world's own source has no archive to fill: its line once, no more.
    const own = SIM_WORLD.dem[0]!;
    expect(demCredits([own.id], [own], SIM_REGIONS, SIM_WORLD)).toEqual([
      own.credit,
    ]);
  });

  // Mutation: drop the `!heights ||` test from `worldFillCredit`, and NSW's
  // credit throws reading heights from a world that declares none.
  it("adds nothing where the world declares no heights, as prod's does", () => {
    const nsw = NSW_REGION.dem[0]!;
    expect(demCredits([nsw.id], [nsw], [NSW_REGION], WORLD)).toEqual([
      nsw.credit,
    ]);
    expect(demCredits()).toEqual([
      ...new Set(DEM_SOURCES.map((s) => s.credit)),
    ]);
  });

  // Mutation: paste a source's host into a reader instead of importing the
  // declaration, and this names the file. A region declares its own sources,
  // and so do the simulated regions, whose sources join `DEM_SOURCES` when
  // `simRegionsOn()`: they are checked here with the flag off and on.
  // Mutation: paste `master/dem/simnz-heights.pmtiles` into a client source.
  it("is the only place a DEM host is written", () => {
    const prefixes = [
      ...DEM_SOURCES,
      ...[...SIM_REGIONS, SIM_WORLD].flatMap((region) => region.dem),
    ].map((s) => s.archivePath ?? s.urlTemplate!.split("{")[0]!);
    expect(prefixes).toContain("master/dem/simnz-heights.pmtiles");
    const offenders: string[] = [];
    for (const pkg of ["api", "frontend", "mobile", "shared"]) {
      const root = join(import.meta.dirname, "../..", pkg, "src");
      for (const file of readdirSync(root, { recursive: true }) as string[]) {
        if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
        if (
          pkg === "shared" &&
          ["terrarium.ts", "regions.ts", "simRegions.ts"].includes(file)
        )
          continue;
        const text = readFileSync(join(root, file), "utf8");
        if (prefixes.some((prefix) => text.includes(prefix)))
          offenders.push(`${pkg}/src/${file}`);
      }
    }
    expect(
      offenders,
      "read a DEM source's URL from DEM_SOURCES (docs/decisions/0028)",
    ).toEqual([]);
  });
});

describe("the worldwide source", () => {
  /** What the module declares with the simulated regions on at load. */
  async function withSimulatedRegions() {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    try {
      return {
        demSources: await import("./demSources.js"),
        elevation: await import("./elevation.js"),
        simRegions: await import("./simRegions.js"),
      };
    } finally {
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  }

  // Mutation: declare `terrain.heights` on the empty world in regions.ts, and
  // prod's last source is no longer the public tiles it has always asked.
  it("is the public Terrarium tiles while the world declares no archive, and asks as it always did", async () => {
    expect(layerIn(WORLD, "heights"), "premise: prod's world is empty").toBe(
      null,
    );
    expect(worldwideSource()).toBe(TERRARIUM);
    expect(DEM_SOURCES.at(-1)).toBe(TERRARIUM);
    expect(CLIMB_SOURCES).toEqual(["lidar", "nsw-5m", "terrarium", "gps"]);
    // A line far from NSW reaches the last source and asks it for these tiles.
    const asked: string[] = [];
    await sampleDem(
      [{ lon: 115.86, lat: -31.95, distanceM: 0 }],
      async (source, tiles) => {
        for (const tile of tiles)
          asked.push(
            source.id +
              " " +
              demTileUrl(
                source as DemSource & { urlTemplate: string },
                tile.tileX,
                tile.tileY,
              ),
          );
        return new Map();
      },
    );
    expect(asked).toEqual([
      "terrarium https://s3.amazonaws.com/elevation-tiles-prod/terrarium/13/6732/4863.png",
    ]);
  });

  // Mutation: return the archive as it is declared (a box) and its coverage is
  // not null: the slope reading then takes the 30 m worldwide heights.
  it("is the world's archive, read with no coverage box, where the world declares one", async () => {
    const heights = layerIn(ARCHIVE_WORLD, "heights")!;
    expect(heights.coverage).not.toBeNull();
    const source = worldwideSource(ARCHIVE_WORLD);
    expect(source).toMatchObject({
      id: heights.id,
      archivePath: heights.archivePath,
      sampleZoom: heights.sampleZoom,
      urlTemplate: null,
      coverage: null,
    });
    // Too coarse for a slope: the reading finds no regional source and gives none.
    const flat: DemTileReader = async (_source, tiles) =>
      new Map(
        tiles.map((t) => [
          `${t.tileX}/${t.tileY}`,
          new Float32Array(DEM_TILE_SIZE * DEM_TILE_SIZE).fill(500),
        ]),
      );
    expect(await demSlopeAt(10, 50, flat, [source])).toBeNull();
  });

  // Mutation: build `DEM_SOURCES` from `REGIONS` and `TERRARIUM` as before,
  // and a world hillshade draws from an archive the height sampler never reads.
  it("replaces the Terrarium tiles in DEM_SOURCES, last, when the world declares an archive", async () => {
    // The simulated declaration with its world swapped for one with an archive.
    vi.doMock("./simRegions.js", async () => ({
      ...(await vi.importActual("./simRegions.js")),
      SIM_WORLD: ARCHIVE_WORLD,
    }));
    const { demSources } = await withSimulatedRegions();
    vi.doUnmock("./simRegions.js");
    const world = layerIn(ARCHIVE_WORLD, "heights")!;
    expect(demSources.DEM_SOURCES.at(-1)).toMatchObject({
      id: world.id,
      coverage: null,
    });
    expect(demSources.DEM_SOURCES.map((source) => source.id)).not.toContain(
      "terrarium",
    );
    expect(demSources.DEM_SOURCES.at(-2)!.id).toBe("simutah-heights");
  });
});

describe("demSourceCovers", () => {
  const over = (coverage: DemSource["coverage"]): DemSource => ({
    ...TERRARIUM,
    id: "made-up",
    coverage,
  });
  const position = (lon: number, lat = -17.5) => ({ lon, lat, distanceM: 0 });

  // Mutation: compare `position.lon >= west && position.lon <= east` in
  // `demSourceCovers` (no `lonWithin`), and the -179.5 position, which is 180.5
  // for a source whose box is unwrapped, reads as outside it.
  it.each([
    ["unwrapped", [178, -19, 182, -16]],
    ["wrapped", [178, -19, -178, -16]],
  ] as const)(
    "covers a position either side of the date line for a box that is %s",
    (_form, coverage) => {
      const source = over(coverage);
      expect(demSourceCovers(source, position(179.5))).toBe(true);
      expect(demSourceCovers(source, position(-179.5))).toBe(true);
      expect(demSourceCovers(source, position(177.9))).toBe(false);
      expect(demSourceCovers(source, position(-177.9))).toBe(false);
      expect(demSourceCovers(source, position(179.5, -15))).toBe(false);
    },
  );

  // Mutation: return false for a null `coverage` in `demSourceCovers`, and a
  // worldwide source answers for no position.
  it("covers every position for a source with no box", () => {
    expect(demSourceCovers(over(null), position(-179.5))).toBe(true);
  });
});

// NSW's survey and the world's heights meet at its border, and the survey's
// archive holds the world's heights in the margin past it (ADR 0055): a
// position there is the world's, whatever the survey's coverage box says.
describe("a region's source answers inside the region's borders", () => {
  const nsw = NSW_REGION.dem[0]!;
  // Inside NSW's ring, and past its south-east border in the box's coverage
  // (the Victorian coast), a tile apart.
  const INSIDE = { lon: 149.0, lat: -37.0, distanceM: 0 };
  const PAST = { lon: 149.0, lat: -37.5, distanceM: 20_000 };
  const [west, south, east, north] = nsw.coverage!;
  const inBox = (p: { lon: number; lat: number }) =>
    p.lon >= west && p.lon <= east && p.lat >= south && p.lat <= north;

  // The survey's archive: 1000 m in the one tile of the position inside, and
  // 1010 m (the world's height there) in the tile past the border; the world's
  // own tiles read 1010 m everywhere.
  const insideTile = (position: { lon: number; lat: number }) => {
    const n = 2 ** nsw.sampleZoom;
    return `${Math.floor(((position.lon + 180) / 360) * n)}/${Math.floor(
      ((1 - Math.asinh(Math.tan((position.lat * Math.PI) / 180)) / Math.PI) /
        2) *
        n,
    )}`;
  };
  const reader: DemTileReader = async (src, tiles) =>
    new Map(
      tiles.map((t) => [
        `${t.tileX}/${t.tileY}`,
        new Float32Array(DEM_TILE_SIZE * DEM_TILE_SIZE).fill(
          src.id === nsw.id && `${t.tileX}/${t.tileY}` === insideTile(INSIDE)
            ? 1000
            : 1010,
        ),
      ]),
    );

  // Mutation: drop the `regionHolds` test from `demSourceCovers`, and a
  // position past the border but inside the box is answered by the survey.
  it("covers a position inside the border and not one past it that the box holds", () => {
    expect(regionHolds(NSW_REGION, INSIDE.lon, INSIDE.lat)).toBe(true);
    expect(regionHolds(NSW_REGION, PAST.lon, PAST.lat)).toBe(false);
    // The premise: the box alone would hold both.
    expect(inBox(INSIDE) && inBox(PAST)).toBe(true);
    expect(demSourceCovers(nsw, INSIDE)).toBe(true);
    expect(demSourceCovers(nsw, PAST)).toBe(false);
  });

  // Mutation: as above; a height read there is then named, stored and ranked as
  // the survey's ("nsw-5m"), and a recording's source reads "NSW 5 m terrain data".
  it("reads a position past the border under the world's id and rank", async () => {
    const dem = await sampleDem([INSIDE, PAST], reader, [nsw, TERRARIUM]);
    expect(dem.sourceIds).toEqual([nsw.id, TERRARIUM.id]);
    expect(climbRank(dem.sourceIds[1]!)).toBeGreaterThan(climbRank(nsw.id));
    expect(isFinerClimbSource(nsw.id, dem.sourceIds[1])).toBe(true);
  });

  // Mutation: as above, and the track crosses into filled ground reading as
  // one source: the seam's step is skipped, and the 10 m between the survey
  // and the world is counted as climb.
  it("keeps the seam levelling where a track crosses the border", async () => {
    const dem = await sampleDem([INSIDE, PAST], reader, [nsw, TERRARIUM]);
    expect(dem.heights).toEqual([1000, 1010]);
    expect(dem.levelled).toEqual([1000, 1000]);
  });

  // Mutation: as above, and a point slope is read from the world's 30 m
  // heights, labelled as the survey's.
  it("gives no point slope from the survey past the border", async () => {
    const ramp: DemTileReader = async (_src, tiles) =>
      new Map(
        tiles.map((t) => [
          `${t.tileX}/${t.tileY}`,
          new Float32Array(DEM_TILE_SIZE * DEM_TILE_SIZE).map(
            (_, i) => 3 * (i % DEM_TILE_SIZE),
          ),
        ]),
      );
    const there = await demSlopeReading(INSIDE.lon, INSIDE.lat, ramp, [
      nsw,
      TERRARIUM,
    ]);
    expect(there?.sourceId).toBe(nsw.id);
    expect(
      await demSlopeReading(PAST.lon, PAST.lat, ramp, [nsw, TERRARIUM]),
    ).toBeNull();
  });
});

describe("climb sources", () => {
  it("rank every DEM source above GPS heights, finest first", () => {
    expect(CLIMB_SOURCES).toEqual([
      SHARPENED_CLIMB_SOURCE,
      ...DEM_SOURCES.map((source) => source.id),
      GPS_CLIMB_SOURCE,
    ]);
    expect(isFinerClimbSource("lidar", "nsw-5m")).toBe(true);
    expect(isFinerClimbSource("nsw-5m", "lidar")).toBe(false);
    expect(isFinerClimbSource("nsw-5m", "terrarium")).toBe(true);
    expect(isFinerClimbSource("terrarium", "gps")).toBe(true);
    expect(isFinerClimbSource("terrarium", "nsw-5m")).toBe(false);
    expect(isFinerClimbSource("nsw-5m", "nsw-5m")).toBe(false);
    expect(isFinerClimbSource("gps", "gps")).toBe(false);
  });

  it("take a climb with no source beside it as GPS", () => {
    expect(isFinerClimbSource("terrarium", null)).toBe(true);
    expect(isFinerClimbSource("terrarium", undefined)).toBe(true);
  });

  it("never replace a climb from a source this build does not know", () => {
    expect(isFinerClimbSource("nsw-5m", "nsw-1m")).toBe(false);
  });

  // Mutation: rank by `CLIMB_SOURCES.indexOf` alone in `climbRank`, and a
  // track stored from the Terrarium tiles is "replaced" by the archive that
  // took their place, for the same 30 m ground.
  it("rank the Terrarium tiles with the world's archive", async () => {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    vi.doMock("./simRegions.js", async () => ({
      ...(await vi.importActual("./simRegions.js")),
      SIM_WORLD: ARCHIVE_WORLD,
    }));
    try {
      const sources = await import("./demSources.js");
      const elevation = await import("./elevation.js");
      const world = sources.worldwideSource().id;
      expect(world).not.toBe("terrarium");
      // Tracks already carry the Terrarium id, so it stays a climb source.
      expect(sources.CLIMB_SOURCES).toEqual([
        "lidar",
        "nsw-5m",
        "simnz-heights",
        "simutah-heights",
        world,
        "terrarium",
        "gps",
      ]);
      expect(sources.climbRank("terrarium")).toBe(sources.climbRank(world));
      expect(sources.isFinerClimbSource(world, "terrarium")).toBe(false);
      expect(sources.isFinerClimbSource("terrarium", world)).toBe(false);
      expect(sources.isFinerClimbSource(world, "gps")).toBe(true);
      expect(sources.isFinerClimbSource("simnz-heights", world)).toBe(true);
      expect(sources.isFinerClimbSource("simnz-heights", "terrarium")).toBe(
        true,
      );
      // A climb read wholly from the archive is stored under its id.
      const profile = {
        samples: [0, 1].map((distanceM) => ({ distanceM, elevationM: 100 })),
        gainM: 0,
        lossM: 0,
        minM: 100,
        maxM: 100,
        demSourceIds: [world],
      } as Parameters<typeof elevation.climbFromProfile>[0];
      expect(elevation.climbFromProfile(profile)?.elevationSource).toBe(world);
    } finally {
      vi.doUnmock("./simRegions.js");
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  });

  // Mutation: have `climbRank` rank the Terrarium id as another source
  // (`"nsw-5m"`, say), and a stored Terrarium climb no longer ranks at its own
  // `CLIMB_SOURCES` index.
  it("rank the Terrarium tiles where they are the worldwide source, as before", () => {
    expect(climbRank("terrarium")).toBe(CLIMB_SOURCES.indexOf("terrarium"));
  });
});

describe("sampleDem", () => {
  const ZOOM = 13;
  const TILE_X = 7516;
  const TILE_Y = 4911;
  const lonOfColumn = (column: number) =>
    ((TILE_X + column / DEM_TILE_SIZE) / 2 ** ZOOM) * 360 - 180;
  const LAT =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TILE_Y + 0.5)) / 2 ** ZOOM))) *
      180) /
    Math.PI;
  /** A position on the centre of pixel `column`, where a height is exact. */
  const at = (column: number) => ({
    lon: lonOfColumn(column + 0.5),
    lat: LAT,
    distanceM: column * 19,
  });

  /** A source whose height is `base + slope * column`, over [from, to). */
  function source(
    id: string,
    base: number,
    slope: number,
    columns: [from: number, to: number] | null,
  ): DemSource & { tile: Float32Array } {
    return {
      ...TERRARIUM,
      id,
      coverage: columns && [
        lonOfColumn(columns[0]),
        -90,
        lonOfColumn(columns[1]),
        90,
      ],
      tile: new Float32Array(DEM_TILE_SIZE * DEM_TILE_SIZE).map(
        (_, i) => base + slope * (i % DEM_TILE_SIZE),
      ),
    };
  }
  const reader: DemTileReader = async (src, tiles) =>
    new Map(
      tiles.map((t) => [
        `${t.tileX}/${t.tileY}`,
        (src as ReturnType<typeof source>).tile,
      ]),
    );

  const fine = source("fine", 1000, 1, [0, 100]);
  // 10 m higher everywhere: tree canopy against bare earth.
  const coarse = source("coarse", 1010, 1, null);

  // Mutation: compare ranks alone in `sampleDem`, and the real step at a
  // block edge is replaced by the coarser source's flat one.
  it("counts the step where one public block meets the next", async () => {
    const block = (s: ReturnType<typeof source>) => ({
      ...s,
      id: `lidar-${s.id}`,
      archivePath: `${s.id}.pmtiles`,
    });
    const dem = await sampleDem([at(99), at(103)], reader, [
      block(source("west", 1000, 0, [0, 100])),
      block(source("east", 1005, 0, [101, 200])),
      source("under", 500, 0, null),
    ]);
    expect(dem.levelled).toEqual([1000, 1005]);
  });

  // Mutation: drop the size check in `blocksAtLineDetail`, or lower every
  // source rather than the blocks.
  it("reads blocks at z15 only past the tile limit", () => {
    const block = {
      ...source("b", 0, 0, null),
      id: "lidar-b",
      sampleZoom: 17,
      archivePath: "b.pmtiles",
    };
    const area = {
      ...source("a", 0, 0, null),
      id: "lidar-a",
      sampleZoom: 17,
    };
    // Two z17 tiles.
    const line = [
      { lon: 150.3, lat: -33.7, distanceM: 0 },
      { lon: 150.31, lat: -33.7, distanceM: 900 },
    ];
    const zooms = (maxTiles: number) =>
      blocksAtLineDetail([block, area, coarse], line, maxTiles).map(
        (s) => s.sampleZoom,
      );
    expect(zooms(2)).toEqual([17, 17, ZOOM]);
    expect(zooms(1)).toEqual([15, 17, ZOOM]);
  });

  it("gives every position the finest source that has it", async () => {
    const dem = await sampleDem([at(98), at(99), at(100)], reader, [
      fine,
      coarse,
    ]);
    expect(dem.heights).toEqual([1098, 1099, 1110]);
    expect(dem.sourceIds).toEqual(["fine", "fine", "coarse"]);
  });

  it("does not ask a source for tiles outside its coverage", async () => {
    const spy = vi.fn(reader);
    await sampleDem([at(150)], spy, [fine, coarse]);
    expect(spy.mock.calls.map(([src]) => src.id)).toEqual(["coarse"]);
  });

  it("falls through on a missing tile inside the coverage", async () => {
    const holed: DemTileReader = async (src, tiles) =>
      src.id === "fine" ? new Map() : reader(src, tiles);
    const dem = await sampleDem([at(50)], holed, [fine, coarse]);
    expect(dem.sourceIds).toEqual(["coarse"]);
  });

  // Mutation: sum climb from `heights` and the 10 m canopy offset at the join
  // is counted as an 11 m climb on a 1 m rise.
  it("measures the step across a seam in one source", async () => {
    const positions = [at(98), at(99), at(100), at(101)];
    const dem = await sampleDem(positions, reader, [fine, coarse]);
    expect(dem.heights).toEqual([1098, 1099, 1110, 1111]);
    expect(dem.levelled).toEqual([1098, 1099, 1100, 1101]);
    const profile = buildElevationProfile(positions, dem);
    expect(profile.gainM).toBe(0); // 3 m, under the 5 m hysteresis
    expect(profile.maxM).toBe(1111); // the chart shows heights as read
    expect(profile.demSourceIds).toEqual([]); // neither is a declared source
  });

  // Mutation: read the seam from the coarser of the two sources only. It has
  // no height at column 99, so the 2 m step would be dropped.
  it("walks on to a source under both when two footprints only touch", async () => {
    const left = source("left", 1000, 1, [0, 100]);
    const right = source("right", 2000, 1, [100, 200]);
    const under = source("under", 0, 2, null);
    const dem = await sampleDem([at(99), at(100)], reader, [
      left,
      right,
      under,
    ]);
    expect(dem.heights).toEqual([1099, 2100]);
    expect(dem.levelled).toEqual([1099, 1101]);
  });

  // Mutation: start the step at the raw difference between the two heights
  // instead of 0, and the 1001 m jump between unrelated surfaces is climbed.
  it("does not count the step when no source has both points", async () => {
    const left = source("left", 1000, 1, [0, 100]);
    const right = source("right", 2000, 1, [100, 200]);
    const dem = await sampleDem([at(99), at(100), at(101)], reader, [
      left,
      right,
    ]);
    expect(dem.levelled).toEqual([1099, 1099, 1100]);
  });

  // Mutation: forget the last known sample at a null, so the next one starts
  // a fresh run, and the join across the gap is left in `levelled`.
  it("treats a gap between two sources as a seam too", async () => {
    const left = source("left", 1000, 1, [0, 100]);
    const right = source("right", 2000, 1, [110, 200]);
    const dem = await sampleDem([at(99), at(105), at(110)], reader, [
      left,
      right,
    ]);
    expect(dem.heights).toEqual([1099, null, 2110]);
    expect(dem.levelled).toEqual([1099, null, 1099]);
  });

  it("leaves heights untouched when one source answers throughout", async () => {
    const dem = await sampleDem([at(1), at(2)], reader, [coarse]);
    expect(dem.levelled).toEqual(dem.heights);
  });

  describe("a recorded line", () => {
    /** Two flats, 1000 m and 1040 m, meeting in a cliff at column 100. */
    const cliff = {
      ...source("cliff", 0, 0, null),
      tile: new Float32Array(DEM_TILE_SIZE * DEM_TILE_SIZE).map((_, i) =>
        i % DEM_TILE_SIZE < 100 ? 1000 : 1040,
      ),
    };
    // A walk along the foot of the cliff, one fix in three a few metres up it.
    const alongside = [99.6, 99.6, 100, 99.6, 99.6, 100, 99.6].map(at);

    // Mutation: pass `recorded` nowhere in `sampleDem`, and the second climb
    // is the first's.
    it("does not climb the wall it runs beside", async () => {
      const drawn = await sampleDem(alongside, reader, [cliff]);
      const recorded = await sampleDem(alongside, reader, [cliff], {
        recorded: true,
      });
      expect(buildElevationProfile(alongside, drawn).gainM).toBeGreaterThan(20);
      expect(drawn.climbMethod).toBeUndefined();
      const profile = buildElevationProfile(alongside, recorded);
      expect(profile.gainM).toBe(0);
      expect(profile.climbMethod).toBe(RECORDED_CLIMB_METHOD);
      // The chart still shows the heights as read.
      expect(recorded.heights).toEqual(drawn.heights);
    });

    // Mutation: call `walkedHeights` on the whole line, and the wall the last
    // fix before the pause landed on is climbed in the first one after it.
    it("counts nothing across a pause gap", async () => {
      const before = [90, 91, 92, 99.6].map((column) => ({
        ...at(column),
        segment: 0,
      }));
      const after = [50, 51, 52, 53].map((column) => ({
        ...at(column),
        segment: 1,
      }));
      const gain = async (positions: typeof before) =>
        buildElevationProfile(
          positions,
          await sampleDem(positions, reader, [cliff], { recorded: true }),
        ).gainM;
      expect(await gain([...before, ...after])).toBeCloseTo(await gain(before));
    });

    // Mutation: list the tiles in the order they are read, and the ring's
    // come before the second position's own.
    it("asks for the tiles under the line before those beside it", async () => {
      const spy = vi.fn(reader);
      const edge = [
        { ...at(-0.4), distanceM: 0 },
        { ...at(1000), distanceM: 5000 },
      ];
      await sampleDem(edge, spy, [coarse], { recorded: true });
      const columns = spy.mock.calls[0]![1].map((address) => address.tileX);
      expect(columns).toHaveLength(3);
      expect(columns[2]).toBe(columns[0]! - 1);
    });

    // Mutation: leave the ranges in their own source's heights at a seam, and
    // the 10 m canopy offset past column 100 is climbed.
    it("reads the ground around a position in the surface its climb is in", async () => {
      const positions = Array.from({ length: 12 }, (_, i) => at(94 + i));
      const flat = source("flat", 1000, 0, [0, 100]);
      const canopy = source("canopy", 1010, 0, null);
      const dem = await sampleDem(positions, reader, [flat, canopy], {
        recorded: true,
      });
      expect(new Set(dem.sourceIds)).toEqual(new Set(["flat", "canopy"]));
      expect(new Set(dem.levelled)).toEqual(new Set([1000]));
    });
  });

  describe("a pause gap", () => {
    // A height here depends on the column only, so a line that runs north
    // along one column is level. Two of them: recorded at 1020 m, paused,
    // driven 190 m up the hill, resumed.
    const level = (column: number): [number, number][] => [
      [lonOfColumn(column + 0.5), LAT - 0.001],
      [lonOfColumn(column + 0.5), LAT + 0.001],
    ];
    const paused = [level(10), level(200)];

    // Mutation: drop the `gap` test in `sampleDem` and the 190 m between the
    // two segments is counted as climb nobody walked.
    it("is not counted as climb", async () => {
      const positions = densifyLineSegments(paused);
      const dem = await sampleDem(positions, reader, [coarse]);
      expect(new Set(dem.heights)).toEqual(new Set([1020, 1210]));
      expect(new Set(dem.levelled)).toEqual(new Set([1020]));
      const profile = buildElevationProfile(positions, dem);
      expect(profile.gainM).toBe(0);
      expect(profile.lossM).toBe(0);
      expect(profile.minM).toBe(1020); // the chart still shows both levels
      expect(profile.maxM).toBe(1210);
    });

    // Mutation: test for a seam before the gap and the step is read from
    // `coarse` at both ends: 190 m of climb, and a read that was never needed.
    it("is not measured as a seam when the two sides read from different sources", async () => {
      const spy = vi.fn(reader);
      const positions = densifyLineSegments(paused);
      const dem = await sampleDem(positions, spy, [fine, coarse]);
      expect(new Set(dem.sourceIds)).toEqual(new Set(["fine", "coarse"]));
      expect(new Set(dem.levelled)).toEqual(new Set([1010]));
      expect(spy.mock.calls.map(([src]) => src.id)).toEqual(["fine", "coarse"]);
    });

    // Mutation: compare a sample with its neighbour in the list instead of
    // the last one that has a height, and a gap hidden behind a sample no
    // source answered is climbed.
    it("is still a gap when the first sample after it has no height", async () => {
      const far = source("far", 1000, 1, [0, 100]);
      const positions = [
        { ...at(10), segment: 0 },
        { ...at(150), segment: 1 },
        { ...at(60), segment: 1 },
      ];
      const dem = await sampleDem(positions, reader, [far]);
      expect(dem.heights).toEqual([1010, null, 1060]);
      expect(dem.levelled).toEqual([1010, null, 1010]);
    });

    // A line with no gap goes down the path it always did: its positions
    // carry no segment, so the gap test can never be true for it.
    it("leaves a line in one piece exactly as it was", async () => {
      const positions = densifyLineSegments([level(10)]);
      expect(positions.some((position) => "segment" in position)).toBe(false);
    });
  });
});

describe("an open archive", () => {
  // Mutation: keep a failed archive in the cache, and the library's memory of
  // the failed header answers every later read without asking again.
  it("is opened afresh after a read of it fails", async () => {
    let online = false;
    let asked = 0;
    const source = {
      getKey: () => "archive-under-test",
      getBytes: async () => {
        asked++;
        if (!online) throw new Error("no connection");
        return { data: new ArrayBuffer(16384) };
      },
    };
    const first = demArchive(source);
    await expect(
      readDemArchive(first, NSW_REGION.terrain.heights, [
        { tileX: 1, tileY: 1 },
      ]),
    ).rejects.toThrow("no connection");
    const second = demArchive(source);
    expect(second).not.toBe(first);
    online = true;
    const before = asked;
    // The bytes are not an archive, so the read still fails: what matters is
    // that the source was asked again.
    await readDemArchive(second, NSW_REGION.terrain.heights, [
      { tileX: 1, tileY: 1 },
    ]).catch(() => {});
    expect(asked).toBeGreaterThan(before);
    clearDemArchives();
  });
});
