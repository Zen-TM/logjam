// AWS's public Terrarium tiles, and the world tier's heights and hillshade drawn
// straight from them: Logjam hosts no archive of its own for either (ADR 0054).
// A leaf module, because regions.ts and simRegions.ts read these values as they
// load and demSources.ts loads after them.
import type { DemSource } from "./demSources.js";
import { t } from "./i18n.js";
import type { RegionTerrain, TerrainArchive, TileBytes } from "./regions.js";

/**
 * AWS Open Data terrain tiles: ~30 m SRTM over Australia. A z13 tile is
 * ~4.9 km across at this latitude, so its 256 px grid lands near 19 m/px: a
 * little finer than the data, and deeper zooms only interpolate.
 */
export const TERRARIUM = {
  id: "terrarium",
  sampleZoom: 13,
  coverage: null,
  archivePath: null,
  urlTemplate:
    "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
  licence: "terrain-tiles",
  credit: "Terrain data: Terrain Tiles (Mapzen / Tilezen), via AWS Open Data.",
  creditHtml:
    'Terrain data: <a href="https://registry.opendata.aws/terrain-tiles">Terrain Tiles</a> (Mapzen / Tilezen).',
} as const satisfies DemSource;

/**
 * MEASURED bytes of one Terrarium tile at z13, the figure every shallower zoom
 * a save keeps is priced by: terrarium PNGs are noise-like height fields, so
 * town and bush cost the same and the spread is narrow. From
 * `shared/scripts/calibrate-basemap-tile-sizes.mjs`, 14 tiles.
 */
const Z13_BYTES = { meanBytes: 34_495, p90Bytes: 38_109 };
const TILE_BYTES: TileBytes = Object.fromEntries(
  [8, 9, 10, 11, 12, 13].map((z) => [z, Z13_BYTES]),
);

const WORLD_COVERAGE = [-180, -85.06, 180, 85.06] as const;

const heights = {
  ...TERRARIUM,
  // A layer cut from heights words its credit by replacing a leading
  // "Elevation" (`terrainCredit`), as NSW's does.
  credit: TERRARIUM.credit.replace(/^Terrain data/, "Elevation"),
  creditHtml: TERRARIUM.creditHtml.replace(/^Terrain data/, "Elevation"),
  name: t`30 m`,
  detail: t`About 30 m, worldwide data`,
  coverage: WORLD_COVERAGE,
  tileBytes: TILE_BYTES,
} as const;

/**
 * The world entry's Terrain group. Its heights keep the source id `terrarium`,
 * so stored climb labels and ranks do not change. No slope: 30 m heights are
 * too coarse for one. Guard: `terrarium.test.ts`.
 */
export const TERRARIUM_TERRAIN = {
  heights,
  hillshade: {
    id: "terrarium-hillshade",
    archivePath: null,
    urlTemplate: TERRARIUM.urlTemplate,
    minzoom: 0,
    // What a save keeps: the data is 30 m over most of the world.
    maxzoom: TERRARIUM.sampleZoom,
    // MapLibre steepens a tile's shading by its zoom below z15, so z13 beside a
    // region's z15 is 1.5 times as strong. z14 halves that and is sharper where
    // the data is finer (the US). z15 is left out: over 30 m data it draws the
    // source's scan lines (seen along NSW's border).
    onlineMaxzoom: 14,
    coverage: WORLD_COVERAGE,
    licence: TERRARIUM.licence,
    credit: TERRARIUM.credit.replace(/^Terrain data/, "Hillshade"),
    creditHtml: TERRARIUM.creditHtml.replace(/^Terrain data/, "Hillshade"),
    tileBytes: TILE_BYTES,
  },
} as const satisfies RegionTerrain;

/**
 * The world's 10 m contours: the one archive of the world tier Logjam hosts
 * (topo/build_world_contours.py). Zoom 12 alone, drawn larger past it, which is
 * where both clients start drawing contours (overlayZoom.ts). Not in
 * `TERRARIUM_TERRAIN`: a world declares it once the file is published.
 */
export const WORLD_CONTOURS = {
  id: "world-contours",
  archivePath: "master/contours/world-10m.pmtiles",
  minzoom: 12,
  maxzoom: 12,
  // The build leaves out the polar ground web mercator stretches.
  coverage: [-180, -60, 180, 72],
  licence: TERRARIUM.licence,
  credit:
    "Contours derived from Terrain Tiles (Mapzen / Tilezen), via AWS Open Data.",
  creditHtml:
    'Contours derived from <a href="https://registry.opendata.aws/terrain-tiles">Terrain Tiles</a> (Mapzen / Tilezen).',
  // ESTIMATE, the top of what the build's sample boxes of rugged ground
  // measured gzipped at z12: mean 30-45 kB, p90 64-91 kB. Flat ground is
  // 1-3 kB and left out: people save the rugged. No archive is published yet.
  tileBytes: { 12: { meanBytes: 45_000, p90Bytes: 91_000 } },
} as const satisfies TerrainArchive;
