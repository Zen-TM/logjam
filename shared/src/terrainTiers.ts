// Which archive a Terrain tile is read from where a region's ground is
// drawn over the world tier's: a sharpened area, else the region, else the
// world, so every tile comes from one archive, the finest that holds it, and
// no pixel is shaded twice. Logjam Web asks this per tile (its protocol
// handler); Logjam GPS cuts its sources along the same answer
// (mobile/src/map/terrainRoutes.ts). ADR 0051.
//
// A region holds a tile of z15 or deeper where the tile meets its claim: the
// boxes round each of its border rings, inside the archive's coverage, grown
// to whole tiles of the world's deepest zoom. The region's archives hold those
// tiles whole: past the region's own data every pixel is the world's height
// (topo/margin_fill.py, ADR 0055), so no strip along a border is blank, and on
// Logjam GPS, where the world stops below z15, the world's coarser tile is left
// out exactly where the claim is. One box round the archive's coverage would
// hold the sea between New Zealand's islands. A shallower tile is the
// region's only when it is wholly inside one of those boxes.
//
// What the region's data is stays the borders' to say: this file says only
// which archive a tile is read from. Guard: `terrainTiers.test.ts`.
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

const claims = new WeakMap<object, Map<number, readonly TileRange[]>>();

/**
 * The z15 tiles a region's `archive` is read for: each border ring's box,
 * cut to the archive's coverage. With the world's deepest zoom as `top`, each
 * box is grown out to whole tiles of that zoom (never finer than z15): the
 * ground the archive holds past the region's own data, which
 * `topo/margin_fill.py` writes from the world's heights. Whole tiles, so a
 * tile at any zoom is inside it, meets it or neither (`claimMeets`). Guard:
 * `terrainTiers.test.ts` ("regionClaim": "grows each box to whole tiles of the
 * world's deepest zoom") and `topo/tests/test_margin_fill.py`, which reads
 * the same `__fixtures__/margin-claims.json`.
 */
export function regionClaim(
  region: Region,
  archive: Pick<TerrainArchive, "coverage">,
  top?: number,
): readonly TileRange[] {
  const grown = Math.min(top ?? CLAIM_ZOOM, CLAIM_ZOOM);
  const byZoom = claims.get(archive) ?? new Map();
  claims.set(archive, byZoom);
  const known = byZoom.get(grown);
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
    const nw = lonLatToTile(west, north, grown);
    const se = lonLatToTile(east, south, grown);
    const d = CLAIM_ZOOM - grown;
    ranges.push([
      nw.x << d,
      nw.y << d,
      ((se.x + 1) << d) - 1,
      ((se.y + 1) << d) - 1,
    ]);
  }
  byZoom.set(grown, ranges);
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
 * meets a range; shallower than z15 it is wholly inside one. A claim grown to
 * whole tiles of the world's deepest zoom (`regionClaim`) splits none of them,
 * so a tile deeper than the world's is the claim's exactly when its ancestor
 * there is. A column past the 180° line is the one the world holds there
 * (`wrapTileX`).
 * Guard: `terrainTiers.test.ts` ("claimMeets": "asks a tile of any zoom
 * against the z15 ranges", "holds a tile of a shallower zoom exactly when it
 * is wholly inside a range").
 */
export function claimMeets(
  ranges: readonly TileRange[],
  z: number,
  x: number,
  y: number,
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
  return ranges.some((range) => {
    const at = claimAt(range, z);
    return !!at && col >= at[0] && col <= at[2] && y >= at[1] && y <= at[3];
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
 * grown to the world's deepest zoom) and is a zoom its archive has, else the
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
    claimMeets(regionClaim(region, mine, theirs.maxzoom), z, x, y)
  )
    return terrainTileArchive([], layer, z, x, y, mine.maxzoom);
  return z >= theirs.minzoom && z <= theirs.maxzoom ? "world" : "absent";
}
