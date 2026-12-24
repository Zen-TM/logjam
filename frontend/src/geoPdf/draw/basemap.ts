// A vector basemap on the map image: the style the map draws (OSM Vector's,
// `addProtomapsBasemap` in Map.tsx, or the NSW Base Map's, shared `NSW_STYLE`),
// read by MapLibre's own expression evaluator and painted with Canvas2D,
// because a print is drawn in a worker at print resolution where MapLibre
// cannot run (ADR 0043).
//
// Like the contours, everything is decoded and every label placed once, over
// the whole map, before the first strip; a strip only strokes what reaches it.
// Guard: e2e/geopdf-render.spec.ts compares a multi-strip render with a
// one-strip one.
//
// Sizes are the style's CSS pixels at STYLE_DPI, as for the contours.
// ponytail: every label uses the print's one font. OSM Vector's labels sit
// straight and centred and its sprite's icons are left out; give it `mapLayout`
// and a sprite, as the NSW style has, if a print reads worse for it.
import {
  featureFilter,
  latest,
  normalizePropertyExpression,
  type FilterSpecification,
} from "@maplibre/maplibre-gl-style-spec";
import { VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { layers, namedFlavor } from "@protomaps/basemaps";
import {
  NSW_STYLE,
  nswTerrainAnchor,
  TERRAIN_BASEMAP_ANCHORS,
  TILE_SIZE,
  type TileToMapTransform,
} from "@logjam/shared";
import { MAP_FONT, type Ctx } from "./common";
import {
  angleAt,
  glyphsAlong,
  lineLength,
  mergeLines,
  offsetLine,
  pointAt,
  wrapText,
  type Glyph,
} from "./symbols";
import { reachesRows, tileRect, type TileRect } from "./tiles";

type StyleLayer = ReturnType<typeof layers>[number];
type Group = "paint" | "layout";
type Evaluate = (feature?: VectorTileFeature) => unknown;

/** An icon or fill pattern of a style's sprite, `ratio` image px to a style px. */
export type SpriteImage = { image: ImageBitmap; ratio: number };
/** By the name the style's layers use. */
export type Sprite = ReadonlyMap<string, SpriteImage>;

export type PrintStyle = {
  layers: readonly StyleLayer[];
  /** The layers the hillshade and the slope go under (TERRAIN_BASEMAP_ANCHORS). */
  anchors: { hillshade: string; slope: string };
  /**
   * Follow the style's own layout: text anchors, offsets and wrapping, labels
   * and icons along lines, line caps and joins.
   */
  mapLayout?: boolean;
  /** Icons, fill patterns and circles are drawn; without it, none of them. */
  sprite?: Sprite;
  /** The source whose layers are read from the detail tiles. */
  detailSource?: string;
};

/** OSM Vector's style, its labels in `lang` where the data has a name in it. */
export function protomapsStyle(lang = "en"): PrintStyle {
  return {
    layers: layers("protomaps", namedFlavor("light"), { lang }),
    anchors: TERRAIN_BASEMAP_ANCHORS,
  };
}

/** The NSW Base Map's style (generated: scripts/basemap/generate-nsw-style.mjs). */
export function nswPrintStyle(sprite: Sprite): PrintStyle {
  return {
    layers: NSW_STYLE.layers as unknown as StyleLayer[],
    anchors: {
      hillshade: nswTerrainAnchor(TERRAIN_BASEMAP_ANCHORS.hillshade),
      slope: nswTerrainAnchor(TERRAIN_BASEMAP_ANCHORS.slope),
    },
    mapLayout: true,
    sprite,
    detailSource: `${NSW_STYLE.sourceId}-detail`,
  };
}

/** The NSW style's walking tracks, with their bridges and tunnels. */
const WALKING_TRACK = /\/Path(\/|$)/;
/** A road's number means nothing without the shield its sprite draws round it. */
const NEEDS_SPRITE = new Set(["roads_shields"]);
/** MapLibre's own default gap between repeats of a line's label, in style px. */
const LABEL_REPEAT_PX = 250;
/** MapLibre's default `text-padding`, the clear space round a label. */
const LABEL_PADDING_PX = 2;
const LINE_HEIGHT_EM = 1.2;
/** How far past its tile an icon or circle may reach, in style px. */
const MARK_REACH_PX = 64;
/** The side of a cell of the label collision grid, in map px. */
const CELL_PX = 256;
/** The grey a tile that did not load is left, as for a raster base. */
const MISSING_FILL = "#e8e8e8";

/** The bands terrain interleaves with (TERRAIN_BASEMAP_ANCHORS), in draw order. */
export const BASEMAP_BANDS = 3;

function bandOf(style: PrintStyle, index: number): number {
  const before = (id: string) => style.layers.findIndex((l) => l.id === id);
  if (index < before(style.anchors.hillshade)) return 0;
  return index < before(style.anchors.slope) ? 1 : 2;
}

type Stamp = { x: number; y: number; angle: number };
type Ink =
  | {
      kind: "fill";
      color: string;
      opacity: number;
      /** A sprite image the fill is tiled with, instead of `color`. */
      pattern?: string;
      rings: Float64Array[];
    }
  | {
      kind: "line";
      color: string;
      opacity: number;
      width: number;
      dash: number[];
      cap: CanvasLineCap;
      join: CanvasLineJoin;
      rings: Float64Array[];
    }
  | {
      kind: "circle";
      color: string;
      opacity: number;
      radius: number;
      stroke: string;
      strokeWidth: number;
      stamps: Stamp[];
    }
  | { kind: "icon"; name: string; dx: number; dy: number; stamps: Stamp[] };
/** `clip` is false for marks, which sit on a point and may reach past a tile. */
type Paint = { band: number; rect: TileRect; clip: boolean; inks: Ink[] };
type Label = {
  /** The middle of the label's rows, and half their height, halo included. */
  y: number;
  reach: number;
  font: string;
  letterSpacing: number;
  color: string;
  halo: string;
  haloWidth: number;
} & (
  | {
      x: number;
      angle: number;
      lines: string[];
      lineHeight: number;
      align: "left" | "center" | "right";
      width: number;
    }
  | { glyphs: Glyph[] }
);

export type BasemapDrawing = {
  background: string;
  widthPx: number;
  paints: Paint[];
  labels: Label[];
  sprite: Sprite;
  /** Where a tile did not load. */
  missing: TileRect[];
  /** Map px per style px, for the sprite. */
  pxScale: number;
  /** Tiles that decoded: none is a failed read, not an empty map. */
  tilesDrawn: number;
};

/** `data` is null for a tile that did not load: it prints grey. */
export type BasemapTile = { x: number; y: number; data: ArrayBuffer | null };
/** The tiles of `PrintStyle.detailSource`, on their own zoom. */
export type BasemapDetail = {
  tiles: readonly BasemapTile[];
  transform: TileToMapTransform;
};

type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Evaluators for a layer's property, at this zoom. */
function evaluator(layer: StyleLayer, zoom: number) {
  return (group: Group, name: string): Evaluate => {
    const spec = (latest as unknown as Record<string, Record<string, never>>)[
      `${group}_${layer.type}`
    ]![name]! as { default?: unknown };
    const own = (layer as unknown as Record<Group, Record<string, unknown>>)[
      group
    ]?.[name];
    const value = own ?? spec.default;
    if (value === undefined) return () => undefined;
    const expression = normalizePropertyExpression(
      value as never,
      layer.id,
      spec as never,
    );
    return (feature) => expression.evaluate({ zoom }, feature as never);
  };
}

const inZoom = (layer: StyleLayer, zoom: number) =>
  zoom >= (layer.minzoom ?? 0) && zoom < (layer.maxzoom ?? Infinity);

/** The features of the source layers the style names, by source layer. */
function decode(data: ArrayBuffer, wanted: ReadonlySet<string>) {
  const tile = new VectorTile(new PbfReader(data));
  const features = new Map<string, VectorTileFeature[]>();
  for (const [name, layer] of Object.entries(tile.layers)) {
    if (!wanted.has(name)) continue;
    const list: VectorTileFeature[] = [];
    for (let i = 0; i < layer.length; i++) list.push(layer.feature(i));
    features.set(name, list);
  }
  return features;
}

type Decoded = {
  /** Where the tile is on the map image: its corner, its side, and its rect. */
  dx: number;
  dy: number;
  w: number;
  h: number;
  rect: TileRect;
  features: Map<string, VectorTileFeature[]>;
};
type RingsOf = (feature: VectorTileFeature, tile: Decoded) => Float64Array[];
/** The tiles a layer reads and the zoom it is evaluated at. */
type LayerRead = { tiles: readonly Decoded[]; zoom: number };

const within = (t: Decoded, x: number, y: number) =>
  x >= t.dx && x < t.dx + t.w && y >= t.dy && y < t.dy + t.h;

const layerFilter = (layer: StyleLayer) =>
  featureFilter(
    (layer as { filter?: unknown }).filter as FilterSpecification | undefined,
    layer.id,
  );
const sourceLayerOf = (layer: StyleLayer) =>
  "source-layer" in layer ? layer["source-layer"] : undefined;

/**
 * Decode the tiles and place the labels, for `drawBasemapBand` and
 * `drawBasemapLabels`. `detail` holds the tiles of the style's `detailSource`;
 * without it those layers are not drawn. Guard: `basemap.test.ts`
 * ("buildBasemap's labels").
 */
export function buildBasemap(
  tiles: readonly BasemapTile[],
  transform: TileToMapTransform,
  styleZoom: number,
  pxScale: number,
  mapPx: { width: number; height: number },
  measure: Ctx,
  style: PrintStyle = protomapsStyle(),
  detail?: BasemapDetail,
): BasemapDrawing {
  const wanted = new Set(style.layers.flatMap((l) => sourceLayerOf(l) ?? []));
  const missing: TileRect[] = [];
  const decodeAll = (
    list: readonly BasemapTile[],
    t: TileToMapTransform,
  ): Decoded[] =>
    [...list]
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .flatMap((tile) => {
        const rect = tileRect({ z: 0, x: tile.x, y: tile.y }, t);
        if (!tile.data) {
          missing.push(rect);
          return [];
        }
        try {
          return [
            {
              dx: ((tile.x - t.minTileX) * TILE_SIZE - t.offsetX) * t.scaleX,
              dy: ((tile.y - t.minTileY) * TILE_SIZE - t.offsetY) * t.scaleY,
              w: TILE_SIZE * t.scaleX,
              h: TILE_SIZE * t.scaleY,
              rect,
              features: decode(tile.data, wanted),
            },
          ];
        } catch {
          return [];
        }
      });
  const main = decodeAll(tiles, transform);
  const deep = detail ? decodeAll(detail.tiles, detail.transform) : [];

  const readOf = (layer: StyleLayer): LayerRead => {
    const isDetail =
      style.detailSource !== undefined &&
      "source" in layer &&
      layer.source === style.detailSource;
    if (!isDetail) return { tiles: main, zoom: styleZoom };
    // The sheet draws walking tracks from a smaller zoom than the map does: the
    // caller decides that by handing over `detail`. The other detail layers
    // (road bridges, driveways) are sized for their own zoom's wider roads.
    const minzoom = layer.minzoom ?? 0;
    return detail && (styleZoom >= minzoom || WALKING_TRACK.test(layer.id))
      ? { tiles: deep, zoom: Math.max(styleZoom, minzoom) }
      : { tiles: [], zoom: styleZoom };
  };

  /** The feature's rings on the map image, shared by every layer that draws it. */
  const placed = new Map<VectorTileFeature, Float64Array[]>();
  const ringsOf: RingsOf = (feature, tile) => {
    let rings = placed.get(feature);
    if (rings) return rings;
    const sx = tile.w / feature.extent;
    const sy = tile.h / feature.extent;
    rings = feature.loadGeometry().map((ring) => {
      const pts = new Float64Array(ring.length * 2);
      ring.forEach((p, i) => {
        pts[i * 2] = tile.dx + p.x * sx;
        pts[i * 2 + 1] = tile.dy + p.y * sy;
      });
      return pts;
    });
    placed.set(feature, rings);
    return rings;
  };

  let background = "#ffffff";
  const paints: Paint[] = [];
  style.layers.forEach((layer, index) => {
    const { tiles: read, zoom } = readOf(layer);
    if (!inZoom(layer, zoom)) return;
    const prop = evaluator(layer, zoom);
    if (layer.type === "background") {
      background = String(prop("paint", "background-color")());
      return;
    }
    const sourceLayer = sourceLayerOf(layer);
    if (!sourceLayer) return;
    const inksOf = inker(layer, prop, style, pxScale, ringsOf);
    if (!inksOf) return;
    const marks = layer.type === "symbol" || layer.type === "circle";
    const filter = layerFilter(layer);
    for (const tile of read) {
      const inks = new Map<string, Ink>();
      for (const feature of tile.features.get(sourceLayer) ?? []) {
        if (!filter.filter({ zoom }, feature as never)) continue;
        inksOf(feature, tile, inks);
      }
      if (inks.size === 0) continue;
      const reach = marks ? MARK_REACH_PX * pxScale : 0;
      paints.push({
        band: bandOf(style, index),
        rect: {
          x: tile.rect.x - reach,
          y: tile.rect.y - reach,
          w: tile.rect.w + 2 * reach,
          h: tile.rect.h + 2 * reach,
        },
        clip: !marks,
        inks: [...inks.values()],
      });
    }
  });

  return {
    background,
    widthPx: mapPx.width,
    paints,
    labels: placeLabels(style, readOf, ringsOf, pxScale, mapPx, measure),
    sprite: style.sprite ?? new Map(),
    missing,
    pxScale,
    tilesDrawn: main.length,
  };
}

/**
 * What a layer adds to a tile's inks for one feature, or null where the layer
 * paints nothing here (text is placed by `placeLabels`).
 */
function inker(
  layer: StyleLayer,
  prop: ReturnType<typeof evaluator>,
  style: PrintStyle,
  pxScale: number,
  ringsOf: RingsOf,
):
  | ((f: VectorTileFeature, tile: Decoded, inks: Map<string, Ink>) => void)
  | null {
  const ink = <T extends Ink>(
    inks: Map<string, Ink>,
    key: string,
    make: () => T,
  ): T => {
    let found = inks.get(key) as T | undefined;
    if (!found) inks.set(key, (found = make()));
    return found;
  };
  if (layer.type === "fill") {
    const color = prop("paint", "fill-color");
    const opacity = prop("paint", "fill-opacity");
    const pattern = (layer.paint as Record<string, unknown> | undefined)?.[
      "fill-pattern"
    ] as string | undefined;
    if (pattern && !style.sprite) return null;
    return (feature, tile, inks) => {
      const c = String(color(feature));
      const o = (opacity(feature) as number | undefined) ?? 1;
      ink(inks, `${c} ${o} ${pattern}`, () => ({
        kind: "fill" as const,
        color: c,
        opacity: o,
        pattern,
        rings: [] as Float64Array[],
      })).rings.push(...ringsOf(feature, tile));
    };
  }
  if (layer.type === "line") {
    const color = prop("paint", "line-color");
    const opacity = prop("paint", "line-opacity");
    const width = prop("paint", "line-width");
    const gap = prop("paint", "line-gap-width");
    const dash = prop("paint", "line-dasharray");
    const offset = style.mapLayout ? prop("paint", "line-offset") : null;
    const cap = style.mapLayout ? prop("layout", "line-cap") : null;
    const join = style.mapLayout ? prop("layout", "line-join") : null;
    return (feature, tile, inks) => {
      const lineWidth = (width(feature) as number | undefined) ?? 0;
      // A casing is two lines either side of a gap the road's own layer then
      // fills, so one stroke the width of all three looks the same.
      const gapWidth = (gap(feature) as number | undefined) ?? 0;
      const stroke = gapWidth > 0 ? gapWidth + 2 * lineWidth : lineWidth;
      if (stroke <= 0) return;
      const dashes = (dash(feature) as number[] | undefined) ?? [];
      const c = String(color(feature));
      const o = (opacity(feature) as number | undefined) ?? 1;
      const lineCap = (cap?.(feature) as CanvasLineCap | undefined) ?? "butt";
      const lineJoin =
        (join?.(feature) as CanvasLineJoin | undefined) ?? "round";
      const shift = ((offset?.(feature) as number | undefined) ?? 0) * pxScale;
      const rings = ringsOf(feature, tile);
      ink(inks, `${c} ${o} ${stroke} ${dashes.join()} ${lineCap}`, () => ({
        kind: "line" as const,
        color: c,
        opacity: o,
        width: stroke * pxScale,
        dash: dashes.map((d) => d * lineWidth * pxScale),
        cap: lineCap,
        join: lineJoin,
        rings: [] as Float64Array[],
      })).rings.push(
        ...(shift ? rings.map((r) => offsetLine(r, shift)) : rings),
      );
    };
  }
  if (!style.sprite) return null;
  if (layer.type === "circle") {
    const color = prop("paint", "circle-color");
    const opacity = prop("paint", "circle-opacity");
    const radius = prop("paint", "circle-radius");
    const stroke = prop("paint", "circle-stroke-color");
    const strokeWidth = prop("paint", "circle-stroke-width");
    return (feature, tile, inks) => {
      const c = String(color(feature));
      const o = (opacity(feature) as number | undefined) ?? 1;
      const r = (radius(feature) as number) * pxScale;
      const s = String(stroke(feature));
      const w = ((strokeWidth(feature) as number) ?? 0) * pxScale;
      const circle = ink(inks, `${c} ${o} ${r} ${s} ${w}`, () => ({
        kind: "circle" as const,
        color: c,
        opacity: o,
        radius: r,
        stroke: s,
        strokeWidth: w,
        stamps: [] as Stamp[],
      }));
      for (const pts of ringsOf(feature, tile))
        if (within(tile, pts[0]!, pts[1]!))
          circle.stamps.push({ x: pts[0]!, y: pts[1]!, angle: 0 });
    };
  }
  if (layer.type !== "symbol") return null;
  const name = (layer.layout as Record<string, unknown> | undefined)?.[
    "icon-image"
  ] as string | undefined;
  if (!name || !style.sprite.has(name)) return null;
  const onLine = prop("layout", "symbol-placement")() === "line";
  const spacing = (prop("layout", "symbol-spacing")() as number) * pxScale;
  const turn = prop("layout", "icon-rotate");
  const offset = prop("layout", "icon-offset");
  return (feature, tile, inks) => {
    const [dx, dy] = (offset(feature) as [number, number] | undefined) ?? [
      0, 0,
    ];
    const rotate = (((turn(feature) as number) || 0) * Math.PI) / 180;
    const icon = ink(inks, `${dx} ${dy}`, () => ({
      kind: "icon" as const,
      name,
      dx: dx * pxScale,
      dy: dy * pxScale,
      stamps: [] as Stamp[],
    }));
    const stamp = (x: number, y: number, angle: number) => {
      if (within(tile, x, y)) icon.stamps.push({ x, y, angle: angle + rotate });
    };
    for (const pts of ringsOf(feature, tile)) {
      if (!onLine) {
        stamp(pts[0]!, pts[1]!, 0);
        continue;
      }
      const length = lineLength(pts);
      // At least once, in the middle of a line shorter than the spacing.
      for (let at = Math.min(spacing, length) / 2; at < length; at += spacing) {
        const p = pointAt(pts, at);
        stamp(p.x, p.y, angleAt(pts, at, 2 * pxScale));
      }
    }
  };
}

/** The boxes already taken, in a grid so a big sheet's labels stay quick. */
function collisions() {
  const cells = new Map<string, Box[]>();
  const each = (box: Box, visit: (key: string) => void) => {
    for (let i = Math.floor(box.x0 / CELL_PX); i * CELL_PX <= box.x1; i++)
      for (let j = Math.floor(box.y0 / CELL_PX); j * CELL_PX <= box.y1; j++)
        visit(`${i} ${j}`);
  };
  return {
    hit(box: Box) {
      let found = false;
      each(box, (key) => {
        found ||= (cells.get(key) ?? []).some((other) => overlaps(box, other));
      });
      return found;
    },
    take(box: Box) {
      each(box, (key) => {
        const cell = cells.get(key);
        if (cell) cell.push(box);
        else cells.set(key, [box]);
      });
    },
  };
}

/** The text a symbol layer gives a feature: `{field}` tokens filled in. */
function textOf(value: unknown, feature: VectorTileFeature) {
  return String(value ?? "")
    .replace(/\{([^}]+)\}/g, (_, key: string) =>
      String(feature.properties[key] ?? ""),
    )
    .trim();
}

function placeLabels(
  style: PrintStyle,
  readOf: (layer: StyleLayer) => LayerRead,
  ringsOf: RingsOf,
  pxScale: number,
  mapPx: { width: number; height: number },
  measure: Ctx,
): Label[] {
  const labels: Label[] = [];
  const taken = collisions();
  const repeats = new Map<string, { x: number; y: number }[]>();
  const padding = LABEL_PADDING_PX * pxScale;

  /** Take the boxes if every one is on the map and clear. */
  const claim = (boxes: readonly Box[]) => {
    // A name cut by the sheet's edge reads as a different name.
    const free = boxes.every(
      (box) =>
        box.x0 >= 0 &&
        box.y0 >= 0 &&
        box.x1 <= mapPx.width &&
        box.y1 <= mapPx.height &&
        !taken.hit(box),
    );
    if (free) boxes.forEach((box) => taken.take(box));
    return free;
  };
  const boxAt = (
    x: number,
    y: number,
    angle: number,
    width: number,
    height: number,
    halo: number,
  ): Box => {
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const halfW = (cos * width + sin * height) / 2 + halo + padding;
    const halfH = (sin * width + cos * height) / 2 + halo + padding;
    return { x0: x - halfW, y0: y - halfH, x1: x + halfW, y1: y + halfH };
  };

  // Top of the style first, as MapLibre places: a place name beats a road's.
  for (const layer of [...style.layers].reverse()) {
    if (layer.type !== "symbol" || NEEDS_SPRITE.has(layer.id)) continue;
    const { tiles, zoom } = readOf(layer);
    if (!inZoom(layer, zoom) || !layer.layout?.["text-field"]) continue;
    const sourceLayer = sourceLayerOf(layer);
    if (!sourceLayer) continue;
    const prop = evaluator(layer, zoom);
    const filter = layerFilter(layer);
    const onLine = prop("layout", "symbol-placement")() !== "point";
    const sortKey = prop("layout", "symbol-sort-key");
    const repeatPx = style.mapLayout
      ? ((prop("layout", "symbol-spacing")() as number) * pxScale) / 2
      : LABEL_REPEAT_PX * pxScale;
    let candidates = tiles
      .flatMap((tile) =>
        (tile.features.get(sourceLayer) ?? [])
          .filter((f) => filter.filter({ zoom }, f as never))
          .map((feature) => ({
            tile,
            feature,
            rings: null as Float64Array[] | null,
          })),
      )
      .map((c) => ({ ...c, key: (sortKey(c.feature) as number) ?? 0 }))
      .sort((a, b) => a.key - b.key);
    if (style.mapLayout && onLine) {
      // One name's lines in a tile, joined.
      const named = new Map<string, (typeof candidates)[number][]>();
      for (const c of candidates) {
        const key = `${tiles.indexOf(c.tile)} ${textOf(prop("layout", "text-field")(c.feature), c.feature)}`;
        const group = named.get(key);
        if (group) group.push(c);
        else named.set(key, [c]);
      }
      candidates = [...named.values()].map((group) => ({
        ...group[0]!,
        rings: mergeLines(group.flatMap((c) => ringsOf(c.feature, c.tile))),
      }));
    }

    for (const { tile, feature, rings } of candidates) {
      const raw = textOf(prop("layout", "text-field")(feature), feature);
      if (!raw) continue;
      const upper = prop("layout", "text-transform")(feature) === "uppercase";
      const sizePx = (prop("layout", "text-size")(feature) as number) * pxScale;
      const face = ((prop("layout", "text-font")(feature) as string[]) ??
        [])[0];
      const font = `${face?.includes("Italic") ? "italic " : ""}${
        face && /Medium|Semi|Bold/.test(face) ? "bold " : ""
      }${sizePx}px ${MAP_FONT}`;
      const letterSpacing =
        ((prop("layout", "text-letter-spacing")(feature) as number) ?? 0) *
        sizePx;
      measure.font = font;
      const widthOf = (l: string) =>
        measure.measureText(l).width + l.length * letterSpacing;
      const cased = upper ? raw.toUpperCase() : raw;
      // MapLibre wraps a point's label at `text-max-width` ems.
      const lines =
        style.mapLayout && !onLine
          ? wrapText(
              cased,
              (prop("layout", "text-max-width")(feature) as number) * sizePx,
              widthOf,
            )
          : cased
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean);
      const widthPx = Math.max(...lines.map(widthOf));
      const lineHeight = sizePx * LINE_HEIGHT_EM;
      const heightPx = lines.length * lineHeight;
      const haloWidth =
        ((prop("paint", "text-halo-width")(feature) as number) ?? 0) * pxScale;
      const look = {
        font,
        letterSpacing,
        color: String(prop("paint", "text-color")(feature)),
        halo: String(prop("paint", "text-halo-color")(feature)),
        haloWidth,
      };
      let anchor = "center";
      let shift = [0, 0];
      if (style.mapLayout) {
        anchor = String(prop("layout", "text-anchor")(feature));
        const offset = prop("layout", "text-offset")(feature) as number[];
        shift = [offset[0]! * sizePx, offset[1]! * sizePx];
        if (anchor.includes("left")) shift[0]! += widthPx / 2;
        if (anchor.includes("right")) shift[0]! -= widthPx / 2;
        if (anchor.includes("top")) shift[1]! += heightPx / 2;
        if (anchor.includes("bottom")) shift[1]! -= heightPx / 2;
      }
      const seen = repeats.get(raw) ?? [];
      const repeated = (p: { x: number; y: number }) =>
        seen.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < repeatPx);

      if (style.mapLayout && onLine) {
        const letters = Array.from(lines.join(" "));
        const advances = letters.map(widthOf);
        const run = advances.reduce((sum, a) => sum + a, 0);
        const spacing =
          (prop("layout", "symbol-spacing")(feature) as number) * pxScale;
        for (const line of rings ?? ringsOf(feature, tile)) {
          const length = lineLength(line);
          if (length < run) continue;
          const count = Math.max(1, Math.floor(length / spacing));
          for (let i = 0; i < count; i++) {
            const part = length / count;
            // The middle of each part, else a quarter either side of it.
            for (const at of [0.5, 0.25, 0.75]) {
              const distance = (i + at) * part;
              if (distance < run / 2 || distance > length - run / 2) continue;
              const mid = pointAt(line, distance);
              if (repeated(mid)) break;
              const glyphs = glyphsAlong(
                line,
                letters,
                advances,
                distance,
                shift[1]!,
              );
              if (
                !glyphs ||
                !claim(
                  glyphs.map((g, k) =>
                    boxAt(g.x, g.y, g.angle, advances[k]!, sizePx, haloWidth),
                  ),
                )
              )
                continue;
              seen.push(mid);
              repeats.set(raw, seen);
              const ys = glyphs.map((g) => g.y);
              const top = Math.min(...ys);
              const bottom = Math.max(...ys);
              labels.push({
                ...look,
                glyphs,
                y: (top + bottom) / 2,
                reach: (bottom - top) / 2 + sizePx + haloWidth,
              });
              break;
            }
          }
        }
        continue;
      }

      const at = onLine
        ? lineAnchor(ringsOf(feature, tile), widthPx)
        : pointAnchor(ringsOf(feature, tile));
      if (!at || (onLine && repeated(at))) continue;
      // A point outside its tile is a neighbour's, which places it.
      if (style.mapLayout && !within(tile, at.x, at.y)) continue;
      const x = at.x + shift[0]!;
      const y = at.y + shift[1]!;
      const box = boxAt(x, y, at.angle, widthPx, heightPx, haloWidth);
      if (!claim([box])) continue;
      if (onLine) repeats.set(raw, [...seen, at]);
      const justify = style.mapLayout
        ? String(prop("layout", "text-justify")(feature))
        : "center";
      labels.push({
        ...look,
        x,
        y,
        angle: at.angle,
        lines,
        lineHeight,
        align: justify === "left" || justify === "right" ? justify : "center",
        width: widthPx,
        reach: (box.y1 - box.y0) / 2,
      });
    }
  }
  return labels;
}

function pointAnchor(rings: readonly Float64Array[]) {
  const pts = rings[0];
  return pts && pts.length >= 2 ? { x: pts[0]!, y: pts[1]!, angle: 0 } : null;
}

/** The middle of the longest line, if the text fits on it, turned to read upright. */
function lineAnchor(rings: readonly Float64Array[], textPx: number) {
  let best: Float64Array | null = null;
  let bestLength = 0;
  for (const pts of rings) {
    let length = 0;
    for (let i = 2; i < pts.length; i += 2)
      length += Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!);
    if (length > bestLength) {
      bestLength = length;
      best = pts;
    }
  }
  if (!best || bestLength < textPx) return null;
  let walked = 0;
  for (let i = 2; i < best.length; i += 2) {
    const dx = best[i]! - best[i - 2]!;
    const dy = best[i + 1]! - best[i - 1]!;
    const step = Math.hypot(dx, dy);
    if (walked + step >= bestLength / 2) {
      const t = step > 0 ? (bestLength / 2 - walked) / step : 0;
      let angle = Math.atan2(dy, dx);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      return { x: best[i - 2]! + dx * t, y: best[i - 1]! + dy * t, angle };
    }
    walked += step;
  }
  return null;
}

function trace(ctx: Ctx, rings: readonly Float64Array[]) {
  ctx.beginPath();
  for (const pts of rings) {
    ctx.moveTo(pts[0]!, pts[1]!);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i]!, pts[i + 1]!);
  }
}

function drawInk(ctx: Ctx, drawing: BasemapDrawing, ink: Ink) {
  if (ink.kind === "icon") {
    const sprite = drawing.sprite.get(ink.name)!;
    const scale = drawing.pxScale / sprite.ratio;
    const w = sprite.image.width * scale;
    const h = sprite.image.height * scale;
    ctx.globalAlpha = 1;
    for (const at of ink.stamps) {
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.rotate(at.angle);
      ctx.drawImage(sprite.image, ink.dx - w / 2, ink.dy - h / 2, w, h);
      ctx.restore();
    }
    return;
  }
  ctx.globalAlpha = ink.opacity;
  if (ink.kind === "circle") {
    ctx.fillStyle = ink.color;
    ctx.strokeStyle = ink.stroke;
    ctx.lineWidth = ink.strokeWidth;
    ctx.setLineDash([]);
    for (const at of ink.stamps) {
      ctx.beginPath();
      ctx.arc(at.x, at.y, ink.radius, 0, 2 * Math.PI);
      ctx.fill();
      if (ink.strokeWidth > 0) ctx.stroke();
    }
    return;
  }
  trace(ctx, ink.rings);
  if (ink.kind === "fill") {
    const sprite = ink.pattern ? drawing.sprite.get(ink.pattern) : undefined;
    if (ink.pattern) {
      if (!sprite) return;
      const pattern = ctx.createPattern(sprite.image, "repeat")!;
      const scale = drawing.pxScale / sprite.ratio;
      // Anchored to the map image's corner, so strips and tiles agree.
      pattern.setTransform({ a: scale, d: scale });
      ctx.fillStyle = pattern;
    } else ctx.fillStyle = ink.color;
    ctx.fill();
    return;
  }
  ctx.strokeStyle = ink.color;
  ctx.lineWidth = ink.width;
  ctx.lineCap = ink.cap;
  ctx.lineJoin = ink.join;
  ctx.setLineDash(ink.dash);
  ctx.stroke();
}

/** Fill and stroke one band's layers, on rows `top` to `bottom` of the map image. */
export function drawBasemapBand(
  ctx: Ctx,
  drawing: BasemapDrawing,
  band: number,
  top: number,
  bottom: number,
) {
  if (band === 0) {
    ctx.fillStyle = drawing.background;
    ctx.fillRect(0, top, drawing.widthPx, bottom - top);
    ctx.fillStyle = MISSING_FILL;
    for (const r of drawing.missing)
      if (reachesRows(r, top, bottom)) ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  // Set outside the save below: the map elements drawn later inherit them.
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  for (const paint of drawing.paints) {
    if (paint.band !== band || !reachesRows(paint.rect, top, bottom)) continue;
    // A tile's geometry runs past its edge into a buffer its neighbour also
    // draws: without the clip, a translucent fill would darken every seam.
    ctx.save();
    if (paint.clip) {
      ctx.beginPath();
      ctx.rect(paint.rect.x, paint.rect.y, paint.rect.w, paint.rect.h);
      ctx.clip();
    }
    for (const ink of paint.inks) drawInk(ctx, drawing, ink);
    ctx.restore();
  }
}

/** Draw the labels that reach rows `top` to `bottom`, over everything the base holds. */
export function drawBasemapLabels(
  ctx: Ctx,
  drawing: BasemapDrawing,
  top: number,
  bottom: number,
) {
  for (const label of drawing.labels) {
    if (label.y + label.reach < top || label.y - label.reach > bottom) continue;
    ctx.save();
    ctx.font = label.font;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = label.halo;
    ctx.lineWidth = label.haloWidth * 2;
    ctx.fillStyle = label.color;
    if ("glyphs" in label) {
      ctx.textAlign = "center";
      // Every halo first, or one letter's covers the last.
      for (const ink of ["strokeText", "fillText"] as const) {
        if (ink === "strokeText" && label.haloWidth <= 0) continue;
        for (const g of label.glyphs) {
          ctx.save();
          ctx.translate(g.x, g.y);
          ctx.rotate(g.angle);
          ctx[ink](g.text, 0, 0);
          ctx.restore();
        }
      }
    } else {
      ctx.translate(label.x, label.y);
      ctx.rotate(label.angle);
      // Browsers without it (Safari 17) keep the text's own spacing.
      ctx.letterSpacing = `${label.letterSpacing}px`;
      ctx.textAlign = label.align;
      const x =
        label.align === "center"
          ? 0
          : ((label.align === "left" ? -1 : 1) * label.width) / 2;
      const firstLine = (-(label.lines.length - 1) * label.lineHeight) / 2;
      label.lines.forEach((line, i) => {
        const y = firstLine + i * label.lineHeight;
        if (label.haloWidth > 0) ctx.strokeText(line, x, y);
        ctx.fillText(line, x, y);
      });
    }
    ctx.restore();
  }
}
