// The NSW vector service prunes its pyramid: where a tile holds no more than
// its parent, the child does not exist and the parent is to be drawn. These
// say which tiles exist and cut a missing one out of an ancestor. Pure: the
// clients do the fetching.
import { VectorTile, type VectorTileLayer } from "@mapbox/vector-tile";
import { PbfReader, PbfWriter } from "pbf";

/** The body of the 500 the server answers for some tiles that do not exist. */
export const NSW_MISSING_TILE_BODY = '{"error":"Failed to fetch tile"}';

/** Whether an answer says the tile does not exist; elsewhere it answers 204. */
export function isNswTileMissing(status: number, body: string): boolean {
  return status === 204 || (status === 500 && body === NSW_MISSING_TILE_BODY);
}

/** A number is a tile with no children (1) or no tile (0). */
type IndexNode = number | IndexNode[];

export type NswTileIndex = { has(z: number, x: number, y: number): boolean };

/**
 * ArcGIS also has a 2, a subtree held in another file. NSW's index has none;
 * one read as a tile would quietly draw an ancestor where there is a tile.
 */
function checkNode(node: unknown): void {
  if (node === 0 || node === 1) return;
  if (!Array.isArray(node) || node.length !== 4)
    throw new Error("Unknown tile index node");
  node.forEach(checkNode);
}

/** `NSW_STYLE.tileIndexUrl`'s answer: a quadtree, children [NW, NE, SW, SE]. */
export function parseNswTileIndex(json: unknown): NswTileIndex {
  const root = (json as { index?: unknown } | null)?.index;
  if (!Array.isArray(root)) throw new Error("Not a tile index");
  checkNode(root);
  return {
    has(z, x, y) {
      let node = root as IndexNode;
      for (let bit = z - 1; bit >= 0; bit--) {
        if (!Array.isArray(node)) return false;
        node = node[((y >> bit) & 1) * 2 + ((x >> bit) & 1)]!;
      }
      return node !== 0;
    },
  };
}

/**
 * The tile to read for `z/x/y`: itself (`dz` 0) or its deepest existing
 * ancestor, with where `z/x/y` lies in it, as `cutTile` takes it. Null when
 * there is none.
 */
export function nswTileSource(
  index: NswTileIndex,
  z: number,
  x: number,
  y: number,
) {
  for (let dz = 0; dz <= z; dz++) {
    const at = { z: z - dz, x: x >> dz, y: y >> dz };
    if (index.has(at.z, at.x, at.y))
      return { ...at, dz, dx: x - (at.x << dz), dy: y - (at.y << dz) };
  }
  return null;
}

type Point = { x: number; y: number };
type Box = { min: number; max: number };

/** The part of segment `a`–`b` inside the box, or null (Liang–Barsky). */
function clipSegment(a: Point, b: Point, { min, max }: Box) {
  let from = 0;
  let to = 1;
  for (const [start, delta] of [
    [a.x, b.x - a.x],
    [a.y, b.y - a.y],
  ] as const) {
    if (delta === 0) {
      if (start < min || start > max) return null;
      continue;
    }
    const near = ((delta > 0 ? min : max) - start) / delta;
    const far = ((delta > 0 ? max : min) - start) / delta;
    from = Math.max(from, near);
    to = Math.min(to, far);
    if (from > to) return null;
  }
  const at = (t: number) => ({
    x: Math.round(a.x + (b.x - a.x) * t),
    y: Math.round(a.y + (b.y - a.y) * t),
  });
  return [at(from), at(to)] as const;
}

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function clipLine(line: Point[], box: Box): Point[][] {
  const parts: Point[][] = [];
  for (let i = 1; i < line.length; i++) {
    const segment = clipSegment(line[i - 1]!, line[i]!, box);
    if (!segment) continue;
    const [a, b] = segment;
    // A repeated point, or an edge only touched.
    if (samePoint(a, b)) continue;
    const last = parts[parts.length - 1];
    const end = last?.[last.length - 1];
    if (end && samePoint(end, a)) last!.push(b);
    else parts.push([a, b]);
  }
  return parts;
}

/** A closed ring cut to the box, still closed (Sutherland–Hodgman). */
function clipRing(ring: Point[], { min, max }: Box): Point[] {
  let points = ring.slice(0, -1);
  for (const [axis, edge, sign] of [
    ["x", min, 1],
    ["x", max, -1],
    ["y", min, 1],
    ["y", max, -1],
  ] as const) {
    const inside = (p: Point) => (p[axis] - edge) * sign >= 0;
    const next: Point[] = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const q = points[(i + 1) % points.length]!;
      if (inside(p)) next.push(p);
      if (inside(p) !== inside(q)) {
        const t = (edge - p[axis]) / (q[axis] - p[axis]);
        next.push({
          x: Math.round(p.x + (q.x - p.x) * t),
          y: Math.round(p.y + (q.y - p.y) * t),
        });
      }
    }
    points = next;
  }
  // Cutting through a corner repeats it, and a ring only touching the box
  // collapses to nothing: MVT allows neither.
  points = points.filter(
    (p, i) => !samePoint(p, points[(i + 1) % points.length]!),
  );
  const area = points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length]!;
    return sum + p.x * q.y - q.x * p.y;
  }, 0);
  return area === 0 ? [] : [...points, points[0]!];
}

/** MVT geometry commands: every coordinate relative to the one before. */
function commands(type: number, parts: Point[][]): number[] {
  const out: number[] = [];
  let x = 0;
  let y = 0;
  const zigzag = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
  const to = (p: Point) => {
    out.push(zigzag(p.x - x), zigzag(p.y - y));
    ({ x, y } = p);
  };
  if (type === 1) {
    out.push((parts.length << 3) | 1);
    for (const [point] of parts) to(point!);
    return out;
  }
  for (const part of parts) {
    const points = type === 3 ? part.slice(0, -1) : part;
    out.push((1 << 3) | 1);
    to(points[0]!);
    out.push(((points.length - 1) << 3) | 2);
    points.slice(1).forEach(to);
    if (type === 3) out.push((1 << 3) | 7);
  }
  return out;
}

function writeValue(value: number | string | boolean, pbf: PbfWriter) {
  if (typeof value === "string") pbf.writeStringField(1, value);
  else if (typeof value === "boolean") pbf.writeBooleanField(7, value);
  else if (!Number.isInteger(value)) pbf.writeDoubleField(3, value);
  else if (value < 0) pbf.writeSVarintField(6, value);
  else pbf.writeVarintField(5, value);
}

function writeLayer(
  {
    layer,
    dz,
    dx,
    dy,
  }: {
    layer: VectorTileLayer;
    dz: number;
    dx: number;
    dy: number;
  },
  pbf: PbfWriter,
) {
  // The child's share of the parent's grid. Deep down that is too coarse, or
  // no whole number: then it is scaled up to the usual 4096.
  const share = layer.extent / 2 ** dz;
  const extent = share < 4096 || !Number.isInteger(share) ? 4096 : share;
  const scale = extent / share;
  // Past the tile's edge, so a line's join or a polygon's outline is not seen.
  const box = { min: -extent / 16, max: extent + extent / 16 };
  const keys = new Map<string, number>();
  const values = new Map<number | string | boolean, number>();
  const indexOf = <K>(map: Map<K, number>, key: K) =>
    map.get(key) ?? map.set(key, map.size).size - 1;

  pbf.writeVarintField(15, layer.version);
  pbf.writeStringField(1, layer.name);
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const shifted = feature.loadGeometry().map((part) =>
      part.map((p) => ({
        x: Math.round(p.x * scale) - dx * extent,
        y: Math.round(p.y * scale) - dy * extent,
      })),
    );
    const parts =
      feature.type === 1
        ? // A point is one child's alone, or its label is drawn in several.
          shifted.filter(([p]) =>
            [p!.x, p!.y].every((v) => v >= 0 && v < extent),
          )
        : feature.type === 2
          ? shifted.flatMap((line) => clipLine(line, box))
          : shifted
              .map((ring) => clipRing(ring, box))
              .filter((ring) => ring.length);
    if (!parts.length) continue;
    const tags = Object.entries(feature.properties).flatMap(([key, value]) => [
      indexOf(keys, key),
      indexOf(values, value),
    ]);
    pbf.writeMessage(
      2,
      (_, out) => {
        if (feature.id !== undefined) out.writeVarintField(1, feature.id);
        out.writePackedVarint(2, tags);
        out.writeVarintField(3, feature.type);
        out.writePackedVarint(4, commands(feature.type, parts));
      },
      null,
    );
  }
  for (const key of keys.keys()) pbf.writeStringField(3, key);
  for (const value of values.keys()) pbf.writeMessage(4, writeValue, value);
  pbf.writeVarintField(5, extent);
}

/**
 * The child `dz` zooms down, `dx` across and `dy` down, cut out of an
 * ancestor's uncompressed MVT. The extent shrinks, or is scaled up to 4096
 * (`writeLayer`), so nothing is lost. Lines and polygons are cut close to the child:
 * left whole they would overflow MapLibre Native's 16-bit coordinates.
 */
export function cutTile(
  parent: Uint8Array,
  dz: number,
  dx: number,
  dy: number,
): Uint8Array {
  if (dz === 0) return parent;
  const tile = new PbfWriter();
  for (const layer of Object.values(
    new VectorTile(new PbfReader(parent)).layers,
  ))
    tile.writeMessage(3, writeLayer, { layer, dz, dx, dy });
  return tile.finish();
}
