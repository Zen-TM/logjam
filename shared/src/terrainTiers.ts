// Which archive a Terrain tile is read from where a region's ground is
// drawn over the world tier's: a sharpened area, else the region, else the
// world, so every tile comes from one archive, the finest that holds it, and
// no pixel is shaded twice. Logjam Web asks this per tile (its protocol
// handler); Logjam GPS cuts its sources along the same answer
// (mobile/src/map/terrainRoutes.ts). ADR 0051.
//
// A region holds a tile where the tile meets its claim: whole tiles of the
// world's deepest zoom along each of its border rings, inside the archive's
// coverage (`regionClaim`). The region's archives hold those tiles whole: past
// the region's own data every pixel is the world's height (topo/margin_fill.py,
// ADR 0055), so no strip along a border is blank at any zoom, and on Logjam
// GPS, where the world stops below z15, the world's coarser tile is left out
// exactly where the claim is. One box round the archive's coverage would hold
// the sea between New Zealand's islands.
//
// What the region's data is stays the borders' to say: this file says only
// which archive a tile is read from. Guard: `terrainTiers.test.ts`.
//
// PRIVACY: an area's tile range says where its owner surveyed. Nothing here
// logs.
import { wrapTileX } from "./geoPdfTileMath.js";
import { lonLatToTile } from "./mapRegionEstimate.js";
import {
  drawnMaxzoom,
  layerIn,
  type Region,
  type Ring,
  type TerrainArchive,
} from "./regions.js";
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
 * The most rectangles one border ring's claim is cut into. On Logjam GPS every
 * disjoint rectangle is a map source at each zoom, and a claim that follows a
 * wiggly border tile by tile would be hundreds. Guard: `terrainTiers.test.ts`
 * ("regionClaim": "cuts a ring into at most CLAIM_STRIPS rectangles").
 */
export const CLAIM_STRIPS = 4;

/** The latitude of a tile row's north edge. */
function tileLat(y: number, z: number): number {
  return (
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI
  );
}

/**
 * The tile rows of zoom `z` between `top` and `bottom` (inclusive) a ring
 * meets, each with the first and last tile column it meets, cut to the
 * lon/lat box `cover`. A row's columns run from the westmost to the eastmost
 * point of the ring within the row's latitudes, which is a vertex in the row
 * or an edge crossing one of its two edges.
 */
function ringRows(
  ring: Ring,
  cover: readonly [number, number, number, number],
  z: number,
  top: number,
  bottom: number,
): { y: number; x0: number; x1: number }[] {
  const [cw, , ce] = cover;
  const rows: { y: number; x0: number; x1: number }[] = [];
  for (let y = top; y <= bottom; y++) {
    const north = tileLat(y, z);
    const south = tileLat(y + 1, z);
    let west = Infinity;
    let east = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i]!;
      const [bx, by] = ring[(i + 1) % ring.length]!;
      let lo = 0;
      let hi = 1;
      if (ay === by) {
        if (ay < south || ay > north) continue;
      } else {
        const ts = (south - ay) / (by - ay);
        const tn = (north - ay) / (by - ay);
        lo = Math.max(0, Math.min(ts, tn));
        hi = Math.min(1, Math.max(ts, tn));
        if (lo > hi) continue;
      }
      for (const t of [lo, hi]) {
        const lon = ax + (bx - ax) * t;
        west = Math.min(west, lon);
        east = Math.max(east, lon);
      }
    }
    west = Math.max(west, cw);
    east = Math.min(east, ce);
    if (west > east) continue;
    rows.push({
      y,
      x0: lonLatToTile(west, 0, z).x,
      x1: lonLatToTile(east, 0, z).x,
    });
  }
  return rows;
}

/**
 * `rows` cut into at most `CLAIM_STRIPS` runs of consecutive rows, each the
 * one rectangle round its rows' columns, the cut that holds the fewest tiles
 * (ties: the fewest strips, then the first found). Rows that the ring misses
 * after the cut to the coverage can lie between two of a strip's.
 */
function cutIntoStrips(
  rows: readonly { y: number; x0: number; x1: number }[],
): { x0: number; y0: number; x1: number; y1: number }[] {
  const n = rows.length;
  const most = Math.min(CLAIM_STRIPS, n);
  const cost = Array.from({ length: most + 1 }, () =>
    new Array<number>(n + 1).fill(Infinity),
  );
  const from = Array.from({ length: most + 1 }, () => new Array<number>(n + 1));
  cost[0]![0] = 0;
  for (let k = 1; k <= most; k++)
    for (let j = 1; j <= n; j++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = j - 1; i >= 0; i--) {
        lo = Math.min(lo, rows[i]!.x0);
        hi = Math.max(hi, rows[i]!.x1);
        const c =
          cost[k - 1]![i]! + (hi - lo + 1) * (rows[j - 1]!.y - rows[i]!.y + 1);
        if (c < cost[k]![j]!) {
          cost[k]![j] = c;
          from[k]![j] = i;
        }
      }
    }
  let k = 1;
  for (let m = 2; m <= most; m++) if (cost[m]![n]! < cost[k]![n]!) k = m;
  const strips = [];
  for (let j = n; k > 0; k--) {
    const i = from[k]![j]!;
    const run = rows.slice(i, j);
    strips.unshift({
      x0: Math.min(...run.map((r) => r.x0)),
      y0: run[0]!.y,
      x1: Math.max(...run.map((r) => r.x1)),
      y1: run[run.length - 1]!.y,
    });
    j = i;
  }
  return strips;
}

/**
 * The z15 tiles a region's `archive` is read for: along each border ring, whole
 * tiles of the world's deepest zoom (`top`, never finer than z15) that the
 * ring meets, cut to the archive's coverage, as at most `CLAIM_STRIPS`
 * rectangles per ring (`cutIntoStrips`). Whole tiles, so a tile at any zoom is
 * inside it, meets it or neither (`claimMeets`). The ground the claim holds
 * past the region's own data is what `topo/margin_fill.py` writes from the
 * world's heights. Guard: `terrainTiers.test.ts` ("regionClaim"), and
 * `topo/tests/test_margin_fill.py`, which reads the same
 * `__fixtures__/margin-claims.json`.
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
  const first = lonLatToTile(cw, cn, grown);
  const last = lonLatToTile(ce, cs, grown);
  const d = CLAIM_ZOOM - grown;
  const ranges: TileRange[] = region.borders.flatMap((ring) => {
    const rows = ringRows(ring, archive.coverage, grown, first.y, last.y);
    return rows.length === 0
      ? []
      : cutIntoStrips(rows).map(
          ({ x0, y0, x1, y1 }) =>
            [
              x0 << d,
              y0 << d,
              ((x1 + 1) << d) - 1,
              ((y1 + 1) << d) - 1,
            ] as const,
        );
  });
  byZoom.set(grown, ranges);
  return ranges;
}

/**
 * The tiles at `z` (15 or shallower) that a z15 `range` meets: a tile of a
 * shallower zoom is the range's wherever any of its z15 tiles is.
 */
export function claimAt(range: TileRange, z: number): TileRange {
  const d = CLAIM_ZOOM - z;
  return [range[0] >> d, range[1] >> d, range[2] >> d, range[3] >> d];
}

/**
 * Whether tile (`z`, `x`, `y`) is the claim's: it meets a range. A claim of
 * whole tiles of the world's deepest zoom (`regionClaim`) splits none of them,
 * so a tile deeper than the world's is the claim's exactly when its ancestor
 * there is, and the region's archive holds a tile of a shallower zoom whole,
 * the margin round it filled from the world (topo/margin_fill.py), so it is
 * the region's wherever it meets the claim. A column past the 180° line is the
 * one the world holds there (`wrapTileX`).
 * Guard: `terrainTiers.test.ts` ("claimMeets": "asks a tile of any zoom
 * against the z15 ranges", "holds a tile of a shallower zoom where it meets a
 * range").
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
    return col >= at[0] && col <= at[2] && y >= at[1] && y <= at[3];
  });
}

/**
 * The claim that splits contour lines between `region` and `world`: a tile that
 * meets it is the region's, any other the world's (`claimMeets`), the rule the
 * hillshade goes by, and the tiles `topo/margin_fill.py` writes the region's
 * contour strip over (ADR 0055). Null where the two do not both declare contours, as in
 * prod: the region's archive then draws as it is. The two are read as separate
 * sources, not one, so each is styled by its own `contourSpec` (a region in
 * feet beside the metric world). Guard: `terrainTiers.test.ts`
 * ("contourClaim").
 */
export function contourClaim(
  region: Region | null,
  world: Region | null,
): readonly TileRange[] | null {
  const mine = layerIn(region, "contours");
  const theirs = layerIn(world, "contours");
  if (!region || !mine || !theirs || region.id === world!.id) return null;
  return regionClaim(region, mine, theirs.maxzoom);
}

/** The world tier's answer on a tile: its own archive. */
export type TierAnswer<A extends RoutedTerrain> =
  TerrainTileAnswer<A> | "world";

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
  if (!theirs)
    return terrainTileArchive(areas, layer, z, x, y, drawnMaxzoom(mine));
  const area = areaHolding(areas, layer, z, x, y);
  if (area) return z <= area.zmax ? area : "absent";
  if (
    z >= mine.minzoom &&
    claimMeets(regionClaim(region, mine, theirs.maxzoom), z, x, y)
  )
    return terrainTileArchive([], layer, z, x, y, mine.maxzoom);
  return z >= theirs.minzoom && z <= drawnMaxzoom(theirs) ? "world" : "absent";
}
