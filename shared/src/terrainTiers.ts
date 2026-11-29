// Which archive a Terrain tile is read from where a region's ground is
// drawn over the world tier's: a sharpened area, else the region, else the
// world, so every tile comes from one archive, the finest that holds it, and
// no pixel is shaded twice. Logjam Web asks this per tile (its protocol
// handler); Logjam GPS cuts its sources along the same answer
// (mobile/src/map/terrainRoutes.ts). ADR 0051.
//
// A region holds a tile where the tile meets its claim: the boxes round each
// of its border rings, inside the archive's coverage. One box round the
// archive's coverage would hold the sea between New Zealand's islands.
//
// PRIVACY: an area's tile range says where its owner surveyed. Nothing here
// logs.
import { wrapTileX } from "./geoPdfTileMath.js";
import { lonLatToTile } from "./mapRegionEstimate.js";
import { layerIn, type Region, type TerrainArchive } from "./regions.js";
import {
  areaHolding,
  terrainTileArchive,
  type RoutedTerrain,
  type TerrainArchiveLayer,
  type TerrainTileAnswer,
} from "./sharpen.js";

/** The Terrain layers a region's tiles and the world's are told apart for. */
export type TierKey = "hillshade" | "slope";

/** The area archive each tiered layer replaces. */
export const TIER_ARCHIVE_LAYER: Record<TierKey, TerrainArchiveLayer> = {
  hillshade: "heights",
  slope: "slope",
};

/** The tiered layer each area archive's layer is drawn as (contours are not tiered). */
export const TIER_OF_ARCHIVE_LAYER = {
  heights: "hillshade",
  slope: "slope",
} as const satisfies Partial<Record<TerrainArchiveLayer, TierKey>>;

/** Inclusive tiles [x0, y0, x1, y1] at one zoom. */
export type TileRange = readonly [
  x0: number,
  y0: number,
  x1: number,
  y1: number,
];

/** The zoom a claim's ranges are written at: the one areas are routed from. */
export const CLAIM_ZOOM = 15;

const claims = new WeakMap<object, readonly TileRange[]>();

/**
 * The z15 tiles a region's `archive` is read for: each border ring's box,
 * cut to the archive's coverage. Whole tiles, so a tile at any zoom meets it
 * or not (`claimMeets`).
 */
export function regionClaim(
  region: Region,
  archive: Pick<TerrainArchive, "coverage">,
): readonly TileRange[] {
  const known = claims.get(archive);
  if (known) return known;
  const [cw, cs, ce, cn] = archive.coverage;
  const ranges: TileRange[] = [];
  for (const ring of region.borders) {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const [lon, lat] of ring) {
      west = Math.min(west, lon);
      south = Math.min(south, lat);
      east = Math.max(east, lon);
      north = Math.max(north, lat);
    }
    west = Math.max(west, cw);
    south = Math.max(south, cs);
    east = Math.min(east, ce);
    north = Math.min(north, cn);
    if (west > east || south > north) continue;
    const nw = lonLatToTile(west, north, CLAIM_ZOOM);
    const se = lonLatToTile(east, south, CLAIM_ZOOM);
    ranges.push([nw.x, nw.y, se.x, se.y]);
  }
  claims.set(archive, ranges);
  return ranges;
}

/** The tiles at `z` (15 or shallower) that a z15 `range` meets. */
export function claimAt(range: TileRange, z: number): TileRange {
  const s = CLAIM_ZOOM - z;
  return [range[0] >> s, range[1] >> s, range[2] >> s, range[3] >> s];
}

/**
 * Whether tile (`z`, `x`, `y`) meets the claim: it holds, or is inside, a
 * range. A column past the 180° line is the one the world holds there
 * (`wrapTileX`).
 */
export function claimMeets(
  ranges: readonly TileRange[],
  z: number,
  x: number,
  y: number,
): boolean {
  const s = z - CLAIM_ZOOM;
  const col = wrapTileX(x, z);
  const [cx, cy] = s >= 0 ? [col >> s, y >> s] : [col, y];
  return ranges.some((range) => {
    const [x0, y0, x1, y1] = s >= 0 ? range : claimAt(range, z);
    return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
  });
}

/** The world tier's answer on a tile: its own archive. */
export type TierAnswer<A extends RoutedTerrain> =
  | TerrainTileAnswer<A>
  | "world";

/**
 * The one archive a `key` tile is read from where `region` is drawn over
 * `world`: the first sharpened area that holds it (`terrainTileArchive`'s
 * rule), else the region where it meets the region's claim and is a zoom its
 * archive has, else the world where it is a zoom the world's has, else none
 * (the renderer draws the parent). `"statewide"` is the region's archive.
 *
 * With no world archive for the layer the answer is `terrainTileArchive`'s,
 * for the whole view, as it was before the world tier was drawn here: the
 * region's archive answers wherever it is asked.
 *
 * Guard: `terrainTiers.test.ts`.
 */
export function terrainTileSource<A extends RoutedTerrain>(
  region: Region | null,
  world: Region | null,
  areas: readonly A[],
  key: TierKey,
  z: number,
  x: number,
  y: number,
): TierAnswer<A> {
  const mine = layerIn(region, key);
  if (!mine || !region) return "absent";
  const layer = TIER_ARCHIVE_LAYER[key];
  const theirs = world && world.id !== region.id ? layerIn(world, key) : null;
  if (!theirs) return terrainTileArchive(areas, layer, z, x, y, mine.maxzoom);
  const area = areaHolding(areas, layer, z, x, y);
  if (area) return z <= area.zmax ? area : "absent";
  if (z >= mine.minzoom && claimMeets(regionClaim(region, mine), z, x, y))
    return terrainTileArchive([], layer, z, x, y, mine.maxzoom);
  return z >= theirs.minzoom && z <= theirs.maxzoom ? "world" : "absent";
}
