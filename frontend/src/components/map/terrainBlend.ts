// The heights under 3D terrain where a region's own data stops and no world
// tier is declared: each tile is the region's heights, and where it has none
// the public Terrarium tiles, eased into the region's over `BLEND_METRES`.
//
// Without it a pixel the region has no height for is terrarium's no-data value,
// -32768 m, which MapLibre draws as a cliff that deep: it has no notion of a
// missing height.
//
// 3D on Logjam Web alone. The 2D hillshade, Logjam GPS and every height
// reading keep the region's archive as published, and where the world tier
// declares heights the archives are filled instead (ADR 0055), so this is not
// used. It does not make the public tiles a world tier: `WORLD` stays empty.
//
// PRIVACY: a tile index is a coarse location. Nothing here logs one.
import {
  DEM_NO_DATA_BELOW,
  DEM_TILE_SIZE,
  demMetresFromRgb,
  layerIn,
  type Region,
  REGIONS,
  type SharpenedOverlay,
  TERRARIUM,
  terrainTileArchive,
} from "@logjam/shared";
import {
  AbsentTerrainTile,
  archiveAt,
  areasKey,
  heldBy,
  isAbsentTerrainTile,
  terrainTile,
  terrainTileTemplate,
} from "./terrainRouter";
import { masterBase } from "../../masterBase";

export const BLEND_PROTOCOL = "logjam-terrain-3d";

/**
 * How far past the region's data its heights still pull the public ones. The
 * two differ by up to tens of metres in forest (the public heights include the
 * canopy). Over 14 places along NSW's border, 500 m brought the step at the
 * join down to about that of the ground beside it, and 1500 m did no better.
 */
export const BLEND_METRES = 500;

/** Pixels past the join over which the offset passes from the nearest pixel's
 *  to the average along the edge. */
const NEAR_PIXELS = 3;

/** The deepest zoom the public tiles have. */
export const BLEND_MAX_ZOOM = 15;

const SIZE = DEM_TILE_SIZE;

export function blendTileTemplate(
  region: Region,
  areas: readonly SharpenedOverlay[],
): string {
  return `${BLEND_PROTOCOL}://${region.id}/${areasKey(areas)}/{z}/{x}/{y}`;
}

const URL_PATTERN = new RegExp(
  `^${BLEND_PROTOCOL}://([a-z0-9]+)/[^/]*/(\\d+)/(\\d+)/(\\d+)$`,
);

const known = (metres: number) => metres > DEM_NO_DATA_BELOW;

/** Running sums twice along each axis of a square grid, from which a tent
 *  weighted sum of any radius is nine reads (`tent`). */
function summed(grid: Float64Array, wide: number): Float64Array {
  for (let y = 0; y < wide; y++) {
    let once = 0;
    let twice = 0;
    for (let i = y * wide; i < (y + 1) * wide; i++) {
      once += grid[i]!;
      twice += once;
      grid[i] = twice;
    }
  }
  const once = new Float64Array(wide);
  const twice = new Float64Array(wide);
  for (let y = 0; y < wide; y++)
    for (let x = 0, i = y * wide; x < wide; x++, i++) {
      once[x]! += grid[i]!;
      twice[x]! += once[x]!;
      grid[i] = twice[x]!;
    }
  return grid;
}

/** The sum round pixel `i` weighted by `(r - |dx|) * (r - |dy|)`. */
function tent(sums: Float64Array, wide: number, i: number, r: number): number {
  const row = (j: number) =>
    sums[j + r - 1]! - 2 * sums[j - 1]! + sums[j - r - 1]!;
  return row(i + (r - 1) * wide) - 2 * row(i - wide) + row(i - (r + 1) * wide);
}

/**
 * `own` with its missing heights filled from `world`, for the `SIZE` square
 * `pad` pixels into two grids `SIZE + 2 * pad` wide (row-major metres, no-data
 * at or below `DEM_NO_DATA_BELOW`). A filled pixel is the world's height plus
 * an offset, what the two differ by along the region's edge: at the join the
 * nearest pixel's, and from `NEAR_PIXELS` out the mean of the edge pixels
 * round it, under a tent whose radius is twice its distance from the data (to
 * `pad`, as far as the grids go). So detail along the edge dies out within a
 * few pixels and a cliff the two place differently is not drawn out across the
 * margin, while the broad difference fades to nothing `pad` pixels away. A
 * pixel the region has is never changed. Where the world has no height either,
 * the nearest one the region has is held. `blend` in topo/margin_fill.py is
 * the same rule.
 */
export function blendHeights(
  own: Float32Array,
  world: Float32Array,
  pad: number,
): Float32Array {
  const wide = SIZE + 2 * pad;
  // The nearest known pixel of the region's, as an index, by two sweeps that
  // each hand a pixel its neighbours' nearest: near enough to exact here.
  const nearest = new Int32Array(wide * wide).fill(-1);
  for (let i = 0; i < own.length; i++) if (known(own[i]!)) nearest[i] = i;
  const squared = (i: number, from: number) => {
    const dx = (i % wide) - (from % wide);
    const dy = Math.floor(i / wide) - Math.floor(from / wide);
    return dx * dx + dy * dy;
  };
  const take = (i: number, x: number, y: number) => {
    if (x < 0 || y < 0 || x >= wide || y >= wide) return;
    const from = nearest[y * wide + x]!;
    if (from < 0) return;
    if (nearest[i]! < 0 || squared(i, from) < squared(i, nearest[i]!))
      nearest[i] = from;
  };
  for (const step of [1, -1]) {
    const start = step === 1 ? 0 : wide - 1;
    for (let y = start; y >= 0 && y < wide; y += step) {
      for (let x = start; x >= 0 && x < wide; x += step) {
        const i = y * wide + x;
        if (nearest[i] === i) continue;
        take(i, x - step, y);
        for (const dx of [-1, 0, 1]) take(i, x + dx, y - step);
      }
      for (let x = wide - 1 - start; x >= 0 && x < wide; x -= step) {
        const i = y * wide + x;
        if (nearest[i] !== i) take(i, x + step, y);
      }
    }
  }

  // The offsets along the region's edge, and where it is.
  const weights = new Float64Array(wide * wide);
  const offsets = new Float64Array(wide * wide);
  for (let y = 1; y < wide - 1; y++)
    for (let x = 1; x < wide - 1; x++) {
      const i = y * wide + x;
      if (!known(own[i]!) || !known(world[i]!)) continue;
      if (
        known(own[i - 1]!) &&
        known(own[i + 1]!) &&
        known(own[i - wide]!) &&
        known(own[i + wide]!)
      )
        continue;
      weights[i] = 1;
      offsets[i] = own[i]! - world[i]!;
    }
  summed(weights, wide);
  summed(offsets, wide);
  const out = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++)
    for (let col = 0; col < SIZE; col++) {
      const i = (row + pad) * wide + col + pad;
      let height = own[i]!;
      if (!known(height)) {
        height = world[i]!;
        const from = nearest[i]!;
        if (from >= 0) {
          if (!known(height)) height = own[from]!;
          else if (known(world[from]!)) {
            const distance = Math.sqrt(squared(i, from));
            const near = pad > 0 ? Math.max(0, 1 - distance / pad) : 0;
            if (near > 0) {
              let offset = own[from]! - world[from]!;
              const share = Math.min(1, (distance - 1) / NEAR_PIXELS);
              if (share > 0) {
                const r = Math.min(Math.round(2 * distance), pad - 1);
                const weight = tent(weights, wide, i, r);
                if (weight > 0.5) {
                  const broad = tent(offsets, wide, i, r) / weight;
                  offset += (broad - offset) * share;
                }
              }
              height += offset * near * near * (3 - 2 * near);
            }
          }
        }
      }
      out[row * SIZE + col] = height;
    }
  return out;
}

/** How many pixels `BLEND_METRES` is on tile row `y`, at most one tile. */
export function blendPixels(z: number, y: number): number {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  const metres = (40_075_017 * Math.cos(lat)) / (2 ** z * SIZE);
  return Math.min(SIZE, Math.floor(BLEND_METRES / metres));
}

async function decode(bytes: BlobPart): Promise<Float32Array> {
  const image = await createImageBitmap(new Blob([bytes]), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  image.close();
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const metres = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < metres.length; i++)
    metres[i] = demMetresFromRgb(
      data[i * 4]!,
      data[i * 4 + 1]!,
      data[i * 4 + 2]!,
    );
  return metres;
}

/** A source tile: its bytes as served, and its heights. */
type Tile = { bytes: ArrayBuffer; metres: Float32Array };

/**
 * The source tiles read lately: a tile near the edge is read for itself and for
 * its eight neighbours. At about 350 KB each, `CACHE_TILES` of them are some
 * 35 MB.
 *
 * A read takes no abort signal: several map tiles wait on one read.
 */
const cache = new Map<string, Promise<Tile | null>>();
const CACHE_TILES = 100;

function read(
  key: string,
  load: () => Promise<ArrayBuffer | null | undefined>,
): Promise<Tile | null> {
  const found = cache.get(key);
  const tile =
    found ??
    load()
      .then(async (bytes) => bytes && { bytes, metres: await decode(bytes) })
      .then((loaded) => loaded || null);
  // Last in the map is the latest used.
  cache.delete(key);
  cache.set(key, tile);
  if (!found) {
    // A failure is asked again, not kept.
    tile.catch(() => cache.get(key) === tile && cache.delete(key));
    if (cache.size > CACHE_TILES) cache.delete(cache.keys().next().value!);
  }
  return tile;
}

/** Empties the tile cache, for tests. */
export const forgetTiles = () => cache.clear();

/** Heights as an opaque terrarium image, which MapLibre takes undecoded. */
function encode(metres: Float32Array): Promise<ImageBitmap> {
  const image = new ImageData(SIZE, SIZE);
  for (let i = 0; i < metres.length; i++) {
    // In 1/256 m, the encoding's own step.
    const value = Math.max(0, Math.round((metres[i]! + 32768) * 256));
    image.data[i * 4] = value >> 16;
    image.data[i * 4 + 1] = (value >> 8) & 255;
    image.data[i * 4 + 2] = value & 255;
    image.data[i * 4 + 3] = 255;
  }
  return createImageBitmap(image, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
}

/** The 3 × 3 tiles round one, cut to `pad` pixels past the middle tile. */
function around(
  tiles: readonly (Float32Array | null)[],
  pad: number,
): Float32Array {
  const wide = SIZE + 2 * pad;
  const grid = new Float32Array(wide * wide).fill(-32768);
  for (let y = 0; y < wide; y++) {
    const py = y - pad + SIZE;
    for (let x = 0; x < wide; ) {
      const px = x - pad + SIZE;
      const run = Math.min(SIZE - (px % SIZE), wide - x);
      const tile = tiles[Math.floor(py / SIZE) * 3 + Math.floor(px / SIZE)];
      const at = (py % SIZE) * SIZE + (px % SIZE);
      if (tile) grid.set(tile.subarray(at, at + run), y * wide + x);
      x += run;
    }
  }
  return grid;
}

/** MapLibre's protocol handler for `logjam-terrain-3d://`. */
export async function blendTile(
  params: { url: string },
  abort: AbortController,
): Promise<{ data: Uint8Array | ImageBitmap }> {
  const match = URL_PATTERN.exec(params.url);
  if (!match) throw new Error("Not a 3D terrain tile URL");
  const [z, x, y] = [match[2], match[3], match[4]].map(Number) as [
    number,
    number,
    number,
  ];
  const region = REGIONS.find(({ id }) => id === match[1]) ?? null;
  // The heights archive with the zooms it holds (`terrainSource.ts`).
  const heights = layerIn(region, "hillshade");
  if (!region || !heights?.archivePath) throw new AbsentTerrainTile();
  const { signal } = abort;
  // A sharpened area's tile, and one deeper than the public tiles go, are the
  // router's. It can have holes as well: a survey at the coast or the border is
  // filled from the region's heights, which stop there too.
  const areas = heldBy(region);
  let routed: Tile | null = null;
  if (
    z > BLEND_MAX_ZOOM ||
    terrainTileArchive(areas, "heights", z, x, y, heights.maxzoom) !==
      "statewide"
  ) {
    const answer = await terrainTile(
      {
        url: terrainTileTemplate(region, "hillshade", areas).replace(
          "{z}/{x}/{y}",
          `${z}/${x}/${y}`,
        ),
      },
      abort,
    ).catch((error: unknown) => {
      // A survey keeps no tile it has nothing in: read as outside it.
      if (z <= BLEND_MAX_ZOOM && isAbsentTerrainTile(error)) return null;
      throw error;
    });
    if (answer) {
      const bytes = answer.data.slice().buffer;
      routed = { bytes, metres: await decode(bytes) };
      signal.throwIfAborted();
    }
    // Deeper than the public tiles, holes are left to the parent, which has
    // them filled.
    if (z > BLEND_MAX_ZOOM && !routed?.metres.every(known))
      throw new AbsentTerrainTile();
  }
  const across = 2 ** z;
  const url = `${masterBase()}/${heights.archivePath}`;
  const at = (dx: number, dy: number) =>
    y + dy < 0 || y + dy >= across
      ? null
      : { col: (x + dx + across) % across, row: y + dy };
  const readOwn = async (dx: number, dy: number) => {
    const tile = at(dx, dy);
    if (!tile || z < heights.minzoom) return null;
    const { col, row } = tile;
    return read(`${url}/${z}/${col}/${row}`, async () => {
      return (await archiveAt(url).getZxy(z, col, row))?.data;
    });
  };
  // The public tiles' failure is a gap in them, never an error.
  const readWorld = async (dx: number, dy: number) => {
    const tile = at(dx, dy);
    if (!tile) return null;
    const from = TERRARIUM.urlTemplate
      .replace("{z}", `${z}`)
      .replace("{x}", `${tile.col}`)
      .replace("{y}", `${tile.row}`);
    return read(from, async () => {
      const response = await fetch(from);
      if (!response.ok) throw new Error("No public tile");
      return response.arrayBuffer();
    }).catch(() => null);
  };
  const served = ({ bytes }: Tile) => ({ data: new Uint8Array(bytes.slice()) });

  const own = routed ?? (await readOwn(0, 0));
  signal.throwIfAborted();
  if (own?.metres.every(known)) return served(own);

  const pad = blendPixels(z, y);
  const round = [-1, 0, 1].flatMap((dy) =>
    [-1, 0, 1].map((dx) => [dx, dy] as const),
  );
  const owns = await Promise.all(
    round.map(([dx, dy]) =>
      !dx && !dy ? own : pad > 0 ? readOwn(dx, dy) : null,
    ),
  );
  signal.throwIfAborted();
  const middle = await readWorld(0, 0);
  signal.throwIfAborted();
  if (!middle && !own) throw new AbsentTerrainTile();
  // Nowhere near the region's data: the public tile as it is.
  if (middle && owns.every((tile) => !tile)) return served(middle);
  // A neighbour's public heights are read only beside the region's own.
  const worlds = await Promise.all(
    round.map(([dx, dy], i) =>
      !dx && !dy ? middle : owns[i] ? readWorld(dx, dy) : null,
    ),
  );
  signal.throwIfAborted();
  const grid = (tiles: readonly (Tile | null)[]) =>
    around(
      tiles.map((tile) => tile && tile.metres),
      pad,
    );
  return { data: await encode(blendHeights(grid(owns), grid(worlds), pad)) };
}
