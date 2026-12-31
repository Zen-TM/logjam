// The Terrain group's archives once the user can see a sharpened area or the
// world tier is read (online, for the hillshade and slope), cut into
// rectangles that MapLibre Native can draw one each: every tile from exactly
// one archive, the statewide one, an area's or the world's, as
// `terrainTileArchive` and `terrainTileSource` decide (shared/src/sharpen.ts,
// shared/src/terrainTiers.ts, ADR 0040, ADR 0051). With neither an area nor a
// world tier, the statewide source draws alone.
//
// Logjam Web routes each tile in a protocol handler (terrainRouter.ts).
// MapLibre Native has no such hook, and drawing an area over the statewide
// archive leaks: the slope bands paint flat ground clear, so the statewide 5 m
// band shows through around every sharp 1 m one, and two hillshades shade the
// same ground. So the statewide layer stops where routing starts, and from
// there each rectangle is a source of its own whose TileJSON `bounds` keep
// it to its tiles. Guard: terrainRoutes.test.ts and sourceResolver.test.ts
// ("puts the world tier round a region").
//
// PRIVACY: an area's tile range says where its owner surveyed. Nothing here
// logs.
import {
  TERRAIN_ROUTED_FROM,
  claimAt,
  claimMeets,
  hillshadeExaggeration,
  layerIn,
  lonLatToTile,
  terrainTileArchive,
  type Region,
  type RoutedTerrain,
  type TerrainArchiveLayer,
  type TileRange,
} from "@logjam/shared";

/**
 * The zoom the group's one hillshade fade starts at: the region's first, or the
 * world's where the world tier is drawn round the region, or its bands below the
 * region's first zoom would draw at an exaggeration of 0. Guard:
 * `terrainRoutes.test.ts` ("hillshadeFadeFrom").
 */
export function hillshadeFadeFrom(
  region: Region | null,
  world: Region,
  worldDrawn: boolean,
): number {
  const zooms = [region, worldDrawn ? world : null].flatMap(
    (r) => layerIn(r, "hillshade")?.minzoom ?? [],
  );
  return zooms.length > 0 ? Math.min(...zooms) : 0;
}

/**
 * The hillshade's intensity for every source of the group: faded in once from
 * `hillshadeFadeFrom`, not from the zoom a source's own tiles start at, or
 * each band of the world tier (visible for one zoom) would fade 0 to 0.5 and
 * reset at every zoom. Guard: `terrainRoutes.test.ts` ("hillshadeShading": "is
 * the one fade from the region's first zoom, for every hillshade source").
 */
export function hillshadeShading(hillshadeMinZoom: number): number {
  return hillshadeExaggeration(hillshadeMinZoom) as unknown as number;
}

/**
 * The fixed address a source reads one of an area's archives at: a request
 * transform turns it into the area's presigned URL (sharpenedArchives.ts).
 */
export function sharpenedArchiveAddress(
  areaId: string,
  layer: TerrainArchiveLayer,
): string {
  return `https://sharpened-area.invalid/${areaId}/${layer}.pmtiles`;
}

/** One rectangle of tiles, inclusive, at its layer's `TERRAIN_ROUTED_FROM` zoom. */
export type TileRect = readonly [
  x0: number,
  y0: number,
  x1: number,
  y1: number,
];

export type TerrainRoute<A extends RoutedTerrain> = {
  archive: "statewide" | A;
  tiles: TileRect;
};

/**
 * `z`'s tiles cut along `ranges` into rectangles, each of the tiles `pick`
 * gives one answer for: every tile it answers is in exactly one, and one it
 * leaves out (null) in none. A rectangle widens down a column, then across
 * columns of the same rows, in place of starting a new one: fewer sources on
 * the map.
 */
function cut<K>(
  z: number,
  ranges: readonly (readonly number[])[],
  pick: (x: number, y: number) => K | null,
  idOf: (answer: K) => string,
): { answer: K; tiles: number[] }[] {
  // Within a cell between two cuts each way, every tile has the same answer.
  const cuts = (lo: 0 | 1, hi: 2 | 3) =>
    [
      ...new Set([0, 2 ** z, ...ranges.flatMap((r) => [r[lo], r[hi] + 1])]),
    ].sort((a, b) => a - b);
  const xs = cuts(0, 2);
  const ys = cuts(1, 3);
  const routes: { answer: K; tiles: number[] }[] = [];
  // The previous column's routes by answer and rows.
  let previous = new Map<string, (typeof routes)[number]>();
  for (let i = 0; i + 1 < xs.length; i++) {
    const column: (typeof routes)[number][] = [];
    for (let j = 0; j + 1 < ys.length; j++) {
      const answer = pick(xs[i], ys[j]);
      if (answer === null) continue;
      const last = column[column.length - 1];
      if (
        last &&
        idOf(last.answer) === idOf(answer) &&
        last.tiles[3] === ys[j] - 1
      )
        last.tiles[3] = ys[j + 1] - 1;
      else
        column.push({
          answer,
          tiles: [xs[i], ys[j], xs[i + 1] - 1, ys[j + 1] - 1],
        });
    }
    const next = new Map<string, (typeof routes)[number]>();
    for (const route of column) {
      const key = `${idOf(route.answer)}/${route.tiles[1]}/${route.tiles[3]}`;
      const left = previous.get(key);
      if (left) {
        left.tiles[2] = route.tiles[2];
        next.set(key, left);
      } else {
        routes.push(route);
        next.set(key, route);
      }
    }
    previous = next;
  }
  return routes;
}

/**
 * The world at `TERRAIN_ROUTED_FROM[layer]`, cut along every area's range
 * (and, with a `claim`, the region's) into rectangles each read from one
 * archive. Every tile is in exactly one, and its archive is the one
 * `terrainTileArchive` picks for the tile and for every descendant it has.
 * With a `claim`, the ground it does not meet and no area holds (for contours,
 * held or not) is the world tier's, left out here: `tilesOutside` cuts that.
 */
export function terrainRoutes<A extends RoutedTerrain>(
  areas: readonly A[],
  layer: TerrainArchiveLayer,
  claim?: readonly TileRange[],
): TerrainRoute<A>[] {
  const z = TERRAIN_ROUTED_FROM[layer];
  const shift = 15 - z;
  const ranges = [
    ...areas
      .filter((a) => layer !== "contours" || a.contours)
      .map((a) => a.tiles15.map((v) => v >> shift)),
    ...(claim ?? []).map((r) => r.map((v) => v >> shift)),
  ];
  return cut<"statewide" | A>(
    z,
    ranges,
    (x, y) => {
      // At the routed zoom the answer does not depend on how deep the
      // region's archive goes, so `z` stands for it. Guard: `sharpen.test.ts`
      // ("answers at the routed zoom, and for contours, whatever the
      // archive's deepest zoom").
      const answer = terrainTileArchive(areas, layer, z, x, y, z);
      // At the zoom routing starts a tile is never absent.
      if (answer === "absent") return null;
      // Past a claim the ground is the world's, though an area's surface still
      // stands there. Its contour lines do not: the world's are cut at the
      // claim alone.
      return claim &&
        (layer === "contours" || answer === "statewide") &&
        !claimMeets(claim, z, x, y)
        ? null
        : answer;
    },
    (archive) => (archive === "statewide" ? "" : archive.id),
  ).map((r) => ({
    archive: r.answer,
    tiles: r.tiles as unknown as TileRect,
  }));
}

/**
 * The tiles of zoom `z` (15 or shallower) that meet a range of `ranges` (z15
 * tiles), as rectangles: what a region's source draws at `z`. The region's
 * archive holds such a tile whole, the margin round its data filled from the
 * world (`claimMeets`).
 * Guard: `terrainRoutes.test.ts` ("tilesMeeting and tilesOutside": "split the
 * tiles of a zoom into those that meet the claim and those that do not, once
 * each").
 */
export function tilesMeeting(
  z: number,
  ranges: readonly TileRange[],
): TileRect[] {
  const at = ranges.map((range) => claimAt(range, z));
  return cut<true>(
    z,
    at,
    (x, y) =>
      at.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)
        ? true
        : null,
    () => "",
  ).map((r) => r.tiles as unknown as TileRect);
}

/**
 * The tiles of zoom `z` (15 or shallower) that `tilesMeeting` leaves, as
 * rectangles: what the world tier draws where a region's source draws every
 * tile that meets its claim.
 */
export function tilesOutside(
  z: number,
  holes: readonly TileRange[],
): TileRect[] {
  const at = holes.map((h) => claimAt(h, z));
  return cut<true>(
    z,
    at,
    (x, y) =>
      at.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)
        ? null
        : true,
    () => "",
  ).map((r) => r.tiles as unknown as TileRect);
}

/**
 * A rectangle's `[west, south, east, north]` for a TileJSON, drawn in by a
 * hair: MapLibre counts a tile whose edge touches the bounds as inside, so
 * exact edges would draw the neighbouring row twice.
 */
export function tileRectBounds(
  z: number,
  [x0, y0, x1, y1]: TileRect,
): [number, number, number, number] {
  const n = 2 ** z;
  const lon = (x: number) => (x / n) * 360 - 180;
  const lat = (y: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const inset = 1e-7;
  return [
    lon(x0) + inset,
    lat(y1 + 1) + inset,
    lon(x1 + 1) - inset,
    lat(y0) - inset,
  ];
}

/**
 * The tiles at `z` that `[west, south, east, north]` touches, inclusive: the
 * inverse of `tileRectBounds`, so a rectangle saved as its bounds reads back
 * as itself (terrainRoutes.test.ts).
 */
export function tileRectCovering(
  z: number,
  [west, south, east, north]: readonly [number, number, number, number],
): TileRect {
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  return [nw.x, nw.y, se.x, se.y];
}
