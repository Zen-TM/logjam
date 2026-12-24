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
  /**
   * `sourceId`'s tiles (to z15, overzoomed beyond) and the z16-only ones some
   * layers need: see the generator.
   */
  sources: style.sources as Record<
    string,
    { type: "vector"; tiles: string[]; minzoom: number; maxzoom: number }
  >,
  /** Icon names in the layers are `<spriteId>:<name>`. */
  spriteId: style.spriteId,
  /** The folder under Logjam Web's origin holding `fonts/` and `sprite`. */
  assets: style.assets,
  /** The font stacks the layers name, each a folder under `fonts/`. */
  fonts: style.fonts,
  layers: style.layers as NswStyleLayer[],
};

/**
 * The vendored files the style cannot name: the glyph ranges of each font
 * (Latin and its extensions, combining marks and punctuation) and the sprite.
 */
export const NSW_GLYPH_RANGES = [
  "0-255",
  "256-511",
  "512-767",
  "768-1023",
  "7680-7935",
  "8192-8447",
  "8448-8703",
];
export const NSW_SPRITE_FILES = [
  "sprite.json",
  "sprite.png",
  "sprite@2x.json",
  "sprite@2x.png",
];

/**
 * `terrainBeforeIds`' anchor for this map: the layer a Terrain layer anchored
 * at the Protomaps layer `id` goes under here.
 */
export function nswTerrainAnchor(id: string): string {
  return id === TERRAIN_BASEMAP_ANCHORS.hillshade
    ? style.anchors.water
    : style.anchors.waterStream;
}
