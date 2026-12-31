import {
  extentFromCentreAndSize,
  lat2tileY,
  lon2tileX,
  getMapDimensions,
  wrapTileX,
  type Region,
  NSW_REGION,
  SIM_WORLD,
  RASTER_TEMPLATE_DEFAULTS,
  SIM_NZ,
  SIM_REGIONS,
  type GeoPdfConfig,
  type SharpenedOverlay,
} from "@logjam/shared";
import { describe, expect, it, vi } from "vitest";
import {
  planTerrainBlocks,
  printGeometry,
  openHeights,
  publicTileAddress,
  readSheetTile,
  rasterBaseTiles,
  statewideReads,
  vectorBasemap,
} from "./plan";
import { sheetTerrain } from "./sheetTerrain";
import type { GeoPdfRenderInput } from "./types";

// A made-up point inside the NSW coverage, and one inside the first simulated
// New Zealand box.
const CENTRE = { lat: -30, lon: 150 };
const NZ_CENTRE = { lat: -44.055, lon: 169.25 };

function input(
  over: Partial<GeoPdfConfig>,
  areas: SharpenedOverlay[] = [],
  centre = CENTRE,
): GeoPdfRenderInput {
  const base = {
    paperSize: "A5" as const,
    orientation: "portrait" as const,
    scale: 25000,
  };
  const map = getMapDimensions({
    ...base,
    north: 0,
    south: 0,
    east: 0,
    west: 0,
    coordMode: "latlon",
  });
  return {
    config: {
      ...base,
      extent: extentFromCentreAndSize(
        centre.lat,
        centre.lon,
        base.scale * (map.w / 1000),
        base.scale * (map.h / 1000),
      ),
      elements: { compass: false, scaleText: false, scaleBar: false },
      baseLayer: "six-topo",
      overlays: ["hillshade", "slope"],
      ...over,
    },
    slopeBands: RASTER_TEMPLATE_DEFAULTS.slope.bands,
    areas,
    vegetationUrls: [],
    origin: "https://app.example",
  };
}

const paths = (reads: { path: string }[]) => [
  ...new Set(reads.map((r) => r.path)),
];

describe("statewideReads", () => {
  it("names the height and slope tiles of a hillshade and slope print, each once", () => {
    const reads = statewideReads(input({}));
    expect(paths(reads).sort()).toEqual(
      [
        NSW_REGION.terrain.hillshade.archivePath,
        NSW_REGION.terrain.slope.archivePath,
      ].sort(),
    );
    const keys = reads.map((r) => `${r.path} ${r.z}/${r.x}/${r.y}`);
    expect(new Set(keys).size).toBe(keys.length);
    // The map is a few tiles across at z15, with the halo row each side.
    expect(reads.length).toBeGreaterThan(20);
    expect(reads.every((r) => r.z === 15)).toBe(true);
  });

  // Mutation: push a template layer's reads into the plan, and a save tries to
  // open `undefined` as an archive.
  it("plans nothing ahead for heights read from public tiles", () => {
    const ocean = input({ overlays: ["hillshade"] }, [], { lat: 0, lon: 20 });
    const terrain = sheetTerrain(ocean.config.extent, [], SIM_WORLD);
    expect(terrain.heights?.urlTemplate).toBeTruthy();
    expect(statewideReads(ocean, terrain)).toEqual([]);
    // The premise: from an archive, the same print does plan them.
    const archived = {
      ...terrain,
      heights: { ...terrain.heights!, archivePath: "master/dem/w.pmtiles" },
    };
    expect(paths(statewideReads(ocean, archived))).toEqual([
      "master/dem/w.pmtiles",
    ]);
  });

  // Mutation: drop `wrapTileX`, and a sheet across the date line asks for a
  // column the tile set does not have.
  it("fills a public tile's address, wrapping past the date line", () => {
    expect(publicTileAddress("t/{z}/{x}/{y}.png", { z: 2, x: 5, y: 1 })).toBe(
      "t/2/1/1.png",
    );
  });

  // Mutation: drop either branch of `openHeights` or of `readSheetTile`, and a
  // print over public tiles opens a template as an archive, or has no heights.
  it("opens no archive for public tiles, and reads them over HTTP", () => {
    const template = "t/{z}/{x}/{y}.png";
    const world = SIM_WORLD.terrain.heights!;
    const open = vi.fn((path: string) => path);
    const use = vi.fn();
    openHeights({ ...world, urlTemplate: template }, open, use);
    expect(open).not.toHaveBeenCalled();
    expect(use).toHaveBeenCalledWith(template);
    openHeights({ ...world, archivePath: "w.pmtiles" }, open, use);
    expect(open).toHaveBeenCalledWith("w.pmtiles");

    const tile = { z: 2, x: 1, y: 1 };
    const http = vi.fn((address: string) => address);
    const archive = vi.fn(() => "archive");
    expect(readSheetTile(template, tile, http, archive)).toBe("t/2/1/1.png");
    expect(archive).not.toHaveBeenCalled();
    expect(readSheetTile("w.pmtiles", tile, http, archive)).toBe("archive");
  });

  // Mutation: read the layer list from the wrong flag, and a print with no
  // slope asks for the slope archive.
  it("reads only the layers the print draws", () => {
    expect(paths(statewideReads(input({ overlays: [] })))).toEqual([]);
    expect(paths(statewideReads(input({ overlays: ["slope"] })))).toEqual([
      NSW_REGION.terrain.slope.archivePath,
    ]);
    // Imagery carries its own shadows: a hillshade asked for is not drawn.
    expect(
      paths(
        statewideReads(
          input({ baseLayer: "six-imagery", overlays: ["hillshade"] }),
        ),
      ),
    ).toEqual([]);
  });

  it("adds the contours over imagery, which a topographic sheet prints itself", () => {
    const imagery = statewideReads(
      input({ baseLayer: "six-imagery", overlays: ["contours"] }),
    );
    expect(paths(imagery)).toEqual([NSW_REGION.terrain.contours.archivePath]);
    expect(paths(statewideReads(input({ overlays: ["contours"] })))).toEqual(
      [],
    );
  });

  // Mutation: leave Land out of the plan, and a saved print reads it from the
  // network again, or fails offline.
  it("adds Land where the print asks for it, over any sheet", () => {
    expect(paths(statewideReads(input({ overlays: ["land"] })))).toEqual([
      NSW_REGION.terrain.land.archivePath,
    ]);
  });

  it("is empty for a map with no size", () => {
    const empty = input({});
    empty.config.extent = { north: -30, south: -30, east: 150, west: 150 };
    expect(statewideReads(empty)).toEqual([]);
  });

  // Mutation: keep the reads an area serves: they are presigned and never
  // belong to a prefetch.
  it("leaves out what a sharpened area serves", () => {
    const plain = input({});
    const { north, south, east, west } = plain.config.extent;
    const area: SharpenedOverlay = {
      id: "a1",
      zmax: 16,
      tiles15: [
        lon2tileX(west, 15) - 3,
        lat2tileY(north, 15) - 3,
        lon2tileX(east, 15) + 3,
        lat2tileY(south, 15) + 3,
      ],
      coverage: [0, 0, 0, 0],
      contours: false,
      credit: "made up",
      createdAt: "2026-10-24T00:00:00.000Z",
      heightsUrl: "https://b.s3.ap-southeast-2.amazonaws.com/h.pmtiles?sig=1",
      slopeUrl: "https://b.s3.ap-southeast-2.amazonaws.com/s.pmtiles?sig=1",
      contoursUrl: null,
    };
    expect(statewideReads(input({}, [area]))).toEqual([]);
    expect(statewideReads(plain).length).toBeGreaterThan(0);
  });
});

describe("a sheet in another region", () => {
  const nz = SIM_NZ.terrain;
  const read = (over: Partial<GeoPdfConfig>) => {
    const sheet = input(over, [], NZ_CENTRE);
    return statewideReads(
      sheet,
      sheetTerrain(sheet.config.extent, SIM_REGIONS),
    );
  };

  // Mutation: recompute `terrain` from the sheet's extent in statewideReads,
  // ignoring its argument, and a print is planned from the regions the page
  // knows, not the ones it was given.
  it("reads the archives of its own region", () => {
    expect(paths(read({})).sort()).toEqual(
      [nz.hillshade!.archivePath, nz.slope!.archivePath].sort(),
    );
    expect(
      paths(read({ baseLayer: "six-imagery", overlays: ["contours"] })),
    ).toEqual([nz.contours!.archivePath]);
    expect(paths(read({ overlays: ["land"] }))).toEqual([nz.land!.archivePath]);
  });

  // Mutation: add `?? regions[0]` after `regionInView` in sheetTerrain, and a
  // print outside every region prefetches NSW's tiles.
  it("reads nothing where no region holds the sheet", () => {
    const outside = input(
      { overlays: ["hillshade", "slope", "land"] },
      [],
      NZ_CENTRE,
    );
    expect(statewideReads(outside)).toEqual([]);
  });

  // Mutation: pass a literal 15 to `terrainTileReader` in place of
  // `archive.maxzoom` in planTerrainBlocks, and a sheet beside a held area
  // reads its z17 tiles from z15, stretched.
  it("reads at its archive's top zoom, in and beside a sharpened area", () => {
    const { config } = input(
      { scale: 15000, baseLayer: "six-imagery", overlays: ["slope"] },
      [],
      NZ_CENTRE,
    );
    const g = printGeometry(config);
    const whole = [{ from: 0, to: g.nativeH }];
    const zooms = (areas: SharpenedOverlay[]) => {
      const plan = planTerrainBlocks(
        config,
        g,
        areas,
        "slope",
        { maxzoom: 17 },
        whole,
      );
      return {
        demZoom: plan.demZoom,
        read: new Set(plan.blocks.flatMap((b) => b.reads.map((r) => r.z))),
      };
    };
    const x15 = lon2tileX(NZ_CENTRE.lon, 15);
    const y15 = lat2tileY(NZ_CENTRE.lat, 15);
    const held: SharpenedOverlay = {
      id: "nz1",
      zmax: 16,
      tiles15: [x15, y15, x15, y15],
      coverage: [
        NZ_CENTRE.lon,
        NZ_CENTRE.lat,
        NZ_CENTRE.lon + 0.01,
        NZ_CENTRE.lat,
      ],
      contours: false,
      credit: "Elevation: made up.",
      createdAt: "2026-10-24T00:00:00.000Z",
      heightsUrl: "https://bucket.test/h?sig",
      slopeUrl: "https://bucket.test/s?sig",
      contoursUrl: null,
    };
    expect(zooms([])).toEqual({ demZoom: 17, read: new Set([17]) });
    expect(zooms([held])).toEqual({ demZoom: 17, read: new Set([16, 17]) });
  });

  // Mutation: read the zoom from a literal 15 in planTerrainBlocks in place of
  // `archive.maxzoom`, and a region whose archive stops shallower is asked for
  // tiles it does not hold.
  it("reads no deeper than its archive holds", () => {
    const { config } = input({ overlays: ["slope"] });
    const whole = [{ from: 0, to: 1000 }];
    const g = printGeometry(config);
    const plan = (maxzoom: number) =>
      planTerrainBlocks(config, g, [], "slope", { maxzoom }, whole).demZoom;
    expect(plan(12)).toBe(12);
    expect(plan(15)).toBe(15);
  });
});

describe("rasterBaseTiles", () => {
  // Mutation: read at `geometry.zoom`, and a 1:25 000 print's labels land at
  // half the size, off a base with four times the tiles.
  it("reads a base with fixed-size labels shallower than the map image", () => {
    const { config } = input({ baseLayer: "osm-topo", overlays: [] });
    const geometry = printGeometry(config);
    const tiles = rasterBaseTiles(config, geometry);
    expect(geometry.zoom).toBe(16);
    expect(tiles.tiles[0]!.z).toBe(15);
    expect(tiles.scaleX).toBeCloseTo(2, 2);
  });

  it("reads SIX Topo at the map image's own zoom", () => {
    const { config } = input({ baseLayer: "six-topo", overlays: [] });
    expect(rasterBaseTiles(config, printGeometry(config)).tiles[0]!.z).toBe(16);
  });
});

describe("vectorBasemap", () => {
  const print = (baseLayer: string, scale: number, centre = CENTRE) => {
    const { config } = input({ baseLayer, overlays: [] }, [], centre);
    const scaled = { ...config, scale };
    return { config: scaled, geometry: printGeometry(scaled) };
  };

  it("is nothing for a raster base", () => {
    const { config, geometry } = print("six-topo", 25000);
    expect(vectorBasemap(config, geometry, NSW_REGION.vector)).toBeNull();
  });

  // Mutation: read at the print's own zoom, and a 1:25 000 print asks for
  // z15 tiles, or for tiles the archive stops short of at a larger scale.
  it("reads at the style's zoom, up to the archive's deepest", () => {
    const coarse = print("protomaps", 25000);
    expect(
      vectorBasemap(coarse.config, coarse.geometry, NSW_REGION.vector)!
        .transform.tiles[0]!.z,
    ).toBe(14);
    const fine = print("protomaps", 2000);
    expect(
      vectorBasemap(fine.config, fine.geometry, NSW_REGION.vector)!.transform
        .tiles[0]!.z,
    ).toBe(15);
  });

  // Mutation: read the deepest zoom from anywhere but the archive it is given
  // (a constant 15), and a print from an archive that stops at z12 asks for
  // tiles it does not hold.
  it("reads the archive it is given, to that archive's own deepest zoom", () => {
    const fine = print("protomaps", 2000);
    const shallow = {
      archivePath: "master/basemap/shallow.pmtiles",
      maxzoom: 12,
      licence: "odbl" as const,
    };
    const drawn = vectorBasemap(fine.config, fine.geometry, shallow)!;
    expect(drawn.path).toBe(shallow.archivePath);
    expect(drawn.transform.tiles[0]!.z).toBe(12);
  });

  // Mutation: fall back to an archive when the sheet's region has none, and a
  // print outside every region reads tiles of a region it is not in.
  it("is nothing where the sheet's region has no vector archive", () => {
    const { config, geometry } = print("protomaps", 25000);
    expect(vectorBasemap(config, geometry, null)).toBeNull();
  });

  it("is warmed by the dialog's prefetch", () => {
    const vector = input({ baseLayer: "protomaps", overlays: [] });
    expect(statewideReads(vector).map((r) => r.path)).toContain(
      "master/basemap/protomaps-nsw.pmtiles",
    );
  });

  // Mutation: read `NSW_REGION.vector` in place of the sheet's region's, and a
  // sheet in simulated New Zealand is warmed from NSW's archive.
  it("warms the archive of the region the sheet is in", () => {
    const sheet = input(
      { baseLayer: "protomaps", overlays: [] },
      [],
      NZ_CENTRE,
    );
    const terrain = sheetTerrain(sheet.config.extent, SIM_REGIONS);
    expect(paths(statewideReads(sheet, terrain))).toEqual([
      SIM_NZ.vector!.archivePath,
    ]);
  });
});

describe("a sheet across the 180° line", () => {
  // Made-up ground, a ring each side of the line as a region's borders are cut.
  const fiji: Region = {
    ...SIM_NZ,
    id: "fiji",
    borders: [
      [
        [177, -19],
        [180, -19],
        [180, -16],
        [177, -16],
      ],
      [
        [-180, -19],
        [-178, -19],
        [-178, -16],
        [-180, -16],
      ],
    ],
  };
  const extent = { north: -17, south: -17.06, east: 180.03, west: 179.97 };

  // Mutation: push `wrapTileX(x, zoom)` in place of `x` in
  // `computeTileToMapTransform`'s tile list: the far half is laid over the
  // near one's pixels, and the columns no longer run on past the world's edge.
  it("keeps its tiles on one row of unwrapped columns, in a region that spans the line", () => {
    const sheet = sheetTerrain(extent, [fiji]);
    expect(sheet.heights).toBe(SIM_NZ.terrain.hillshade);
    const reads = statewideReads(
      input({ extent, scale: 50000 }, [], { lat: -17, lon: 180 }),
      sheet,
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const path of paths(reads)) {
      const columns = [
        ...new Set(reads.filter((r) => r.path === path).map((r) => r.x)),
      ];
      const z = reads.find((r) => r.path === path)!.z;
      const n = 2 ** z;
      // Every column of the sheet is next to the one before it, across the line.
      expect(Math.max(...columns) - Math.min(...columns)).toBe(
        columns.length - 1,
      );
      expect(Math.max(...columns)).toBeGreaterThanOrEqual(n);
      // And each wraps to a tile the archive holds, on both sides of the line.
      const wrapped = columns.map((x) => wrapTileX(x, z));
      expect(wrapped.every((x) => x >= 0 && x < n)).toBe(true);
      expect(wrapped).toContain(0);
      expect(wrapped).toContain(n - 1);
    }
  });
});
