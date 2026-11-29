// Which archive a Terrain tile is read from where a region's ground is
// drawn over the world tier's: a sharpened area, else the region, else the
// world, so every tile comes from one archive, the finest that holds it, and
// no pixel is shaded twice. Logjam Web asks this per tile (its protocol
// handler); Logjam GPS cuts its sources along the same answer
// (mobile/src/map/terrainRoutes.ts). ADR 0051.
//
// A region holds a tile of z15 or deeper where the tile meets its claim: the
// boxes round each of its border rings, inside the archive's coverage. One
// box round the archive's coverage would hold the sea between New Zealand's
// islands. A shallower tile is the region's only when it is wholly inside one
// of those boxes: the archive holds heights a little past the box and no
// more, so a tile it only meets is mostly blank, and the world's is read.
//
// Along a region's border a strip up to one z15 tile wide can stay blank where
// the region's tile holds no heights beyond its edge. On Logjam GPS, where the
// world stops below z15, the blank round a region at z15 and deeper is up to
// one world-top tile (2^(15 - top) z15 tiles), and Logjam Web draws the
// world's coarser tile there: a source's bounds cut no finer than its tile
// zoom. The pixel fill (the world's tile under the region's no-data pixels)
// is the upgrade. ADR 0051's 2026-11-30 Update names it.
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
 * cut to the archive's coverage. Whole tiles, so a tile at any zoom is inside
 * it, meets it or neither (`claimMeets`).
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

/**
 * The tiles at `z` (15 or shallower) that a z15 `range` holds: the ones
 * wholly inside it, or with `"out"` every one it meets. Null where `"in"`
 * leaves none (a range smaller than one tile of `z`).
 */
export function claimAt(
  range: TileRange,
  z: number,
  round: "in" | "out" = "in",
): TileRange | null {
  const d = CLAIM_ZOOM - z;
  if (round === "out")
    return [range[0] >> d, range[1] >> d, range[2] >> d, range[3] >> d];
  const at: TileRange = [
    (range[0] + 2 ** d - 1) >> d,
    (range[1] + 2 ** d - 1) >> d,
    ((range[2] + 1) >> d) - 1,
    ((range[3] + 1) >> d) - 1,
  ];
  return at[0] <= at[2] && at[1] <= at[3] ? at : null;
}

/**
 * Whether tile (`z`, `x`, `y`) is the claim's. From z15 on (z15 and deeper) it
 * meets a range; shallower than z15 it is wholly inside one, judged at zoom
 * `judgedAt` where that is shallower than `z` (a tile deeper than the world
 * tier's is read by its ancestor there, which the world's own tile cannot be
 * cut finer than). A column past the 180° line is the one the world holds
 * there (`wrapTileX`).
 * Guard: `terrainTiers.test.ts` ("claimMeets": "asks a tile of any zoom
 * against the z15 ranges", "holds a tile of a shallower zoom exactly when it
 * is wholly inside a range", "judges a tile deeper than `judgedAt` by its
 * ancestor there").
 */
export function claimMeets(
  ranges: readonly TileRange[],
  z: number,
  x: number,
  y: number,
  judgedAt = z,
): boolean {
  const col = wrapTileX(x, z);
  if (z >= CLAIM_ZOOM) {
    const s = z - CLAIM_ZOOM;
    return ranges.some(
      (r) =>
        col >> s >= r[0] &&
        col >> s <= r[2] &&
        y >> s >= r[1] &&
        y >> s <= r[3],
    );
  }
  const h = Math.min(z, judgedAt);
  const [cx, cy] = [col >> (z - h), y >> (z - h)];
  return ranges.some((range) => {
    const at = claimAt(range, h);
    return !!at && cx >= at[0] && cx <= at[2] && cy >= at[1] && cy <= at[3];
  });
}

/** The world tier's answer on a tile: its own archive. */
export type TierAnswer<A extends RoutedTerrain> =
  | TerrainTileAnswer<A>
  | "world";

/**
 * The one archive a `key` tile is read from where `region` is drawn over
 * `world`: the first sharpened area that holds it (`terrainTileArchive`'s
 * rule), else the region where the tile is the region's claim (`claimMeets`,
 * judged at the world's deepest zoom) and is a zoom its archive has, else the
 * world where it is a zoom the world's has, else none (the renderer draws the
 * parent). `"statewide"` is the region's archive. Logjam GPS reads the world
 * only to z15 and draws its tile larger past that; Logjam Web reads it to its
 * own deepest zoom.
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
  if (
    z >= mine.minzoom &&
    claimMeets(regionClaim(region, mine), z, x, y, theirs.maxzoom)
  )
    return terrainTileArchive([], layer, z, x, y, mine.maxzoom);
  return z >= theirs.minzoom && z <= theirs.maxzoom ? "world" : "absent";
}
