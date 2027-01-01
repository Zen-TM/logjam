// The Terrain group's tiles once the user can see a sharpened area, or where
// the world tier declares heights: each tile from exactly one archive, a
// sharpened area's, the region's or the world's (`terrainTileSource` in
// shared/src/terrainTiers.ts, ADR 0040, ADR 0051), so no pixel is drawn by
// two and the hillshade's border fill reads real heights across an area's
// edge. Contours come from two sources where the world declares them, the
// region's (`contours`) and the world's beside it (`worldcontours`), each empty
// where the other draws (`contourClaim`).
//
// A tile the router leaves absent is a thrown `AbsentTerrainTile`: MapLibre
// marks it errored and draws the loaded parent, as ordinary overzoom. A null
// `data` draws an empty tile instead, not the parent (MapLibre GL JS 6.14,
// checked on the dev stack; `terrainRouter.test.ts` holds the throw).
//
// PRIVACY: a tile index is a coarse location, and an area's URL is a bearer
// credential. Nothing here logs either (`terrainRouter.test.ts`, "logs
// nothing").
import {
  areasInRegion,
  claimMeets,
  contourClaim,
  layerIn,
  REGIONS,
  type Region,
  SHARPENED_ARCHIVE_URL,
  sharpenedDemSource,
  terrainTileArchive,
  terrainTileSource,
  type SharpenedOverlay,
  type TierKey,
  type TerrainArchiveLayer,
  type OverlayTerrainKey,
  type TerrainLayerKey,
  type TileLayer,
  WORLD,
} from "@logjam/shared";
import { PMTiles } from "pmtiles";
import { WholeRangeSource } from "./wholeRangeSource";
import { masterBase } from "../../masterBase";

export const TERRAIN_PROTOCOL = "logjam-terrain";

/** A routed source's bounds where the world tier is read: the whole map, as its archive's. */
export const WORLD_BOUNDS = [-180, -85.051129, 180, 85.051129] as const;

/** An overlay is no surface a sharpened area replaces: its archive is read as it is. */
export type RoutedTerrainKey = Exclude<TerrainLayerKey, OverlayTerrainKey>;

/** Which of an area's archives a layer reads: the hillshade shades heights. */
const ARCHIVE_LAYER: Record<RoutedTerrainKey, TerrainArchiveLayer> = {
  contours: "contours",
  slope: "slope",
  hillshade: "heights",
};

/** Whether a sharpened area replaces a layer's surface: the others are read as they are. */
export const isRouted = (key: TerrainLayerKey): key is RoutedTerrainKey =>
  key in ARCHIVE_LAYER;

/** The world's contour lines round a region's: a source of its own in the region's URL space. */
export const WORLD_CONTOURS_KEY = "worldcontours";

let routedAreas: readonly SharpenedOverlay[] = [];
let routedRegions: readonly Region[] = [];

/**
 * The areas the router reads: the ones the user can see, with fresh URLs. A
 * tile is answered for the `regions` it knows (every declared region and the
 * world by default), and from the areas each holds; one asked for under any
 * other id is absent. The world entry among them is the tier under every other
 * region's hillshade and slope.
 */
export function setRoutedAreas(
  areas: readonly SharpenedOverlay[],
  regions: readonly Region[] = [...REGIONS, WORLD],
): void {
  routedAreas = areas;
  routedRegions = regions;
  heldIn = new Map();
}

/** `areasInRegion` of the routed areas, worked out once a region: with public
 *  LiDAR blocks listed it costs milliseconds, too much for every tile. */
let heldIn = new Map<Region | null, readonly SharpenedOverlay[]>();
export function heldBy(region: Region | null): readonly SharpenedOverlay[] {
  let held = heldIn.get(region);
  if (!held) heldIn.set(region, (held = areasInRegion(region, routedAreas)));
  return held;
}

const ABSENT = "absent terrain tile";

/** A tile no archive holds at this zoom: its parent is drawn instead. */
export class AbsentTerrainTile extends Error {
  constructor() {
    super(ABSENT);
    this.name = "AbsentTerrainTile";
  }
}

/** By message: the error can reach the map's handler as a copy. */
export function isAbsentTerrainTile(error: unknown): boolean {
  return (error as { message?: unknown } | null)?.message === ABSENT;
}

const archives = new Map<string, PMTiles>();
export function archiveAt(url: string): PMTiles {
  let archive = archives.get(url);
  if (!archive)
    archives.set(url, (archive = new PMTiles(new WholeRangeSource(url))));
  return archive;
}

/**
 * A short key for the set of areas: in each routed tile URL, so a change of
 * set gives the map new sources (a new zmax, and no tile cached from the old
 * set). Fresh presigned URLs keep the key: the router reads them as they are.
 */
export function areasKey(areas: readonly SharpenedOverlay[]): string {
  const text = areas
    .map((a) => `${a.id}:${a.zmax}:${a.contours ? 1 : 0}`)
    .sort()
    .join(",");
  let hash = 5381;
  for (let i = 0; i < text.length; i++)
    hash = (hash * 33 + text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

/** The routed URL template for one Terrain layer of `region`. */
export function terrainTileTemplate(
  region: Region,
  key: RoutedTerrainKey | typeof WORLD_CONTOURS_KEY,
  areas: readonly SharpenedOverlay[],
): string {
  return `${TERRAIN_PROTOCOL}://${region.id}/${key}/${areasKey(areas)}/{z}/{x}/{y}`;
}

/**
 * The credit for a routed layer: the region's own, the world tier's where it
 * is read, then every visible area's, each line once (areas from the same
 * month credit alike).
 */
export function routedAttribution(
  statewide: string,
  areas: readonly SharpenedOverlay[],
  world?: string,
): string {
  const lines = areas.map((area) => sharpenedDemSource(area).creditHtml);
  return [statewide, ...(world ? [world] : []), ...new Set(lines)].join(" ");
}

const URL_PATTERN = new RegExp(
  `^${TERRAIN_PROTOCOL}://([a-z0-9]+)/(contours|worldcontours|slope|hillshade)/[^/]*/(\\d+)/(\\d+)/(\\d+)$`,
);

/** Where a layer's tiles are read: the public set's template, or the archive on our map host. */
export function terrainAddress(layer: {
  archivePath: string | null;
  urlTemplate?: string | null;
}): string {
  return layer.urlTemplate ?? `${masterBase()}/${layer.archivePath}`;
}

/** A tile of a public set, or null where it has none to give. */
async function publicTile(
  template: string,
  z: number,
  x: number,
  y: number,
  signal: AbortSignal,
): Promise<{ data: ArrayBuffer } | null> {
  const response = await fetch(
    template
      .replace("{z}", `${z}`)
      .replace("{x}", `${x}`)
      .replace("{y}", `${y}`),
    { signal },
  );
  return response.ok ? { data: await response.arrayBuffer() } : null;
}

/** MapLibre's protocol handler for `logjam-terrain://`. */
export async function terrainTile(
  params: { url: string },
  abort: AbortController,
): Promise<{ data: Uint8Array }> {
  const match = URL_PATTERN.exec(params.url);
  if (!match) throw new Error("Not a terrain tile URL");
  const beside = match[2] === WORLD_CONTOURS_KEY;
  const key = (beside ? "contours" : match[2]) as RoutedTerrainKey;
  const layer = ARCHIVE_LAYER[key];
  const [z, x, y] = [match[3], match[4], match[5]].map(Number) as [
    number,
    number,
    number,
  ];
  const region = routedRegions.find(({ id }) => id === match[1]) ?? null;
  const world = routedRegions.find(({ id }) => id === WORLD.id) ?? null;
  const archive: TileLayer | null = layerIn(region, key);
  if (!archive) throw new AbsentTerrainTile();
  // A contour tile is the region's where it meets its claim and the world's
  // elsewhere; the other source's answer is an empty tile, so no line is drawn
  // twice.
  const claim = key === "contours" ? contourClaim(region, world) : null;
  const claimed = claim !== null && claimMeets(claim, z, x, y);
  if (beside) {
    if (!claim) throw new AbsentTerrainTile();
    if (claimed) return { data: new Uint8Array() };
  }
  const held = heldBy(region);
  // A tile is the region's or the world's whole. The region's archive holds the
  // world's heights past its own data, out to whole tiles of the world's deepest
  // zoom (`regionClaim`, ADR 0055), so no strip along a region's border is
  // blank. Guard: `terrainRouter.test.ts` ("reads the margin the region's
  // archive holds from the region, and the ground past it from the world").
  const answer = beside
    ? "world"
    : key === "contours"
      ? terrainTileArchive(held, layer, z, x, y, archive.maxzoom)
      : terrainTileSource(region, world, held, key, z, x, y);
  if (answer === "absent") throw new AbsentTerrainTile();
  // An area's lines too: past the claim the world's are drawn, whatever is
  // held there.
  if (claim && !claimed && !beside) return { data: new Uint8Array() };
  const own = answer === "statewide";
  const under: TileLayer | null =
    answer === "world" ? layerIn(world, key as TierKey) : null;
  const url = under
    ? terrainAddress(under)
    : own
      ? terrainAddress(archive)
      : answer === "world"
        ? undefined
        : answer[SHARPENED_ARCHIVE_URL[layer]];
  const template = (under ?? (own ? archive : null))?.urlTemplate;
  // The router hands an area contours only where it has them.
  if (!url) throw new AbsentTerrainTile();
  let tile;
  try {
    tile = template
      ? await publicTile(template, z, x, y, abort.signal)
      : await archiveAt(url).getZxy(z, x, y, abort.signal);
  } catch (error) {
    // An area's URL can expire, or its job be deleted, while the map holds
    // it, and the world's file can be missing: the tile is then absent, so
    // the parent draws. Thrown on, the failure would read as the shared source
    // being gone, and the map would drop the region's layer with it. An abort
    // is MapLibre's own, and the region's archive failures are the source's.
    // A public tile that fails is one tile's failure, never the source's.
    if (
      (own && !template) ||
      (error as { name?: unknown })?.name === "AbortError"
    )
      throw error;
    throw new AbsentTerrainTile();
  }
  if (tile) return { data: new Uint8Array(tile.data) };
  // A vector tile with nothing in it is empty, as the pmtiles protocol has
  // it; a raster one is left to its parent.
  if (layer === "contours") return { data: new Uint8Array() };
  throw new AbsentTerrainTile();
}
