// The NSW vector basemap's source and layers, as generated from NSW Spatial
// Services' style by scripts/basemap/generate-nsw-style.mjs: change it there,
// never in the JSON. The catalogue entry "nsw-base" (kind "hosted-vector") is
// what both clients draw with it. Guard: nswStyle.test.ts.
import style from "./nswStyle.json" with { type: "json" };
import { TERRAIN_BASEMAP_ANCHORS } from "./terrain.js";

/** A MapLibre layer. Each client casts it to its own library's type. */
export type NswStyleLayer = {
  id: string;
  type: "background" | "fill" | "line" | "symbol" | "circle";
  source?: string;
  "source-layer"?: string;
  minzoom?: number;
  maxzoom?: number;
  filter?: unknown[];
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};

export const NSW_STYLE = {
  /** Also the catalogue entry's id. */
  sourceId: style.sourceId,
  /** The z16-only source: see `sources`. */
  detailSourceId: style.detailSourceId,
  /** Which tiles exist (`parseNswTileIndex`). */
  tileIndexUrl: style.tileIndexUrl,
  /**
   * `sourceId`'s tiles (to z15, overzoomed beyond) and the z16-only ones some
   * layers need: see the generator.
   */
  sources: style.sources as Record<
    string,
    { type: "vector"; tiles: string[]; minzoom: number; maxzoom: number }
  >,
  /** The upstream {z}/{y}/{x} template both sources read, and a save fetches. */
  tileUrlTemplate: style.sources["nsw-base"].tiles[0]!,
  /** The deepest tiles there are: a saved area holds them all. */
  savedMaxZoom: style.sources["nsw-base-detail"].maxzoom,
  /**
   * The upstream style the layers were made from. Tiles hold `_symbol` numbers
   * that mean something only with that style, so a saved area records it.
   */
  version: style._meta.styleSha256.slice(0, 12),
  /** Icon names in the layers are `<spriteId>:<name>`. */
  spriteId: style.spriteId,
  /** The folder under Logjam Web's origin holding `fonts/` and `sprite`. */
  assets: style.assets,
  /** The font stacks the layers name, each a folder under `fonts/`. */
  fonts: style.fonts,
  /** Each font folder's `<range>.pbf` files, and the sprite's files. */
  glyphRanges: style.glyphRanges,
  spriteFiles: style.spriteFiles,
  layers: style.layers as NswStyleLayer[],
};

/**
 * `terrainBeforeIds`' anchor for this map: the layer a Terrain layer anchored
 * at the Protomaps layer `id` goes under here.
 */
export function nswTerrainAnchor(id: string): string {
  return id === TERRAIN_BASEMAP_ANCHORS.hillshade
    ? style.anchors.water
    : style.anchors.waterStream;
}
