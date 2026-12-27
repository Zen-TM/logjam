// Where a style's symbols sit on a line or beside a point, as MapLibre lays
// them out, on the map image. Geometry only: basemap.ts decides and draws.

export type Point = { x: number; y: number };
/** A line as x, y pairs. */
export type Line = Float64Array;

export function lineLength(pts: Line): number {
  let length = 0;
  for (let i = 2; i < pts.length; i += 2)
    length += Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!);
  return length;
}

/** The point `distance` along the line, held to its ends. */
export function pointAt(pts: Line, distance: number): Point {
  let walked = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const dx = pts[i]! - pts[i - 2]!;
    const dy = pts[i + 1]! - pts[i - 1]!;
    const step = Math.hypot(dx, dy);
    if (step > 0 && walked + step >= distance) {
      const t = Math.max(0, (distance - walked) / step);
      return { x: pts[i - 2]! + dx * t, y: pts[i - 1]! + dy * t };
    }
    walked += step;
  }
  return { x: pts[pts.length - 2]!, y: pts[pts.length - 1]! };
}

/** The line's direction over `span` px round `distance` along it. */
export function angleAt(pts: Line, distance: number, span: number): number {
  const a = pointAt(pts, distance - span / 2);
  const b = pointAt(pts, distance + span / 2);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function reversed(pts: Line): Line {
  const out = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i += 2) {
    out[i] = pts[pts.length - 2 - i]!;
    out[i + 1] = pts[pts.length - 1 - i]!;
  }
  return out;
}

/** The sharpest turn a name takes between one letter and the next, radians. */
const MAX_TURN = Math.PI / 6;

export type Glyph = { text: string; x: number; y: number; angle: number };

/**
 * The letters of a text of these `advances`, centred `distance` along the line
 * and `drop` px to its right-hand side, reading left to right. Null where the
 * line turns too sharply under them.
 */
export function glyphsAlong(
  line: Line,
  letters: readonly string[],
  advances: readonly number[],
  distance: number,
  drop: number,
): Glyph[] | null {
  const width = advances.reduce((sum, a) => sum + a, 0);
  const span = width / Math.max(letters.length, 1);
  let pts = line;
  let at = distance;
  const run = angleAt(pts, at, width);
  if (Math.abs(run) > Math.PI / 2) {
    pts = reversed(pts);
    at = lineLength(pts) - at;
  }
  const out: Glyph[] = [];
  let along = at - width / 2;
  let last: number | null = null;
  for (let i = 0; i < letters.length; i++) {
    const middle = along + advances[i]! / 2;
    const angle = angleAt(pts, middle, span * 2);
    if (last !== null) {
      const turn = Math.abs(
        Math.atan2(Math.sin(angle - last), Math.cos(angle - last)),
      );
      if (turn > MAX_TURN) return null;
    }
    last = angle;
    const p = pointAt(pts, middle);
    out.push({
      text: letters[i]!,
      x: p.x - Math.sin(angle) * drop,
      y: p.y + Math.cos(angle) * drop,
      angle,
    });
    along += advances[i]!;
  }
  return out;
}

/** The line moved `offset` px to its right-hand side (MapLibre's `line-offset`). */
export function offsetLine(pts: Line, offset: number): Line {
  const n = pts.length / 2;
  if (n < 2) return pts;
  const out = new Float64Array(pts.length);
  const normal = (i: number) => {
    const dx = pts[i * 2 + 2]! - pts[i * 2]!;
    const dy = pts[i * 2 + 3]! - pts[i * 2 + 1]!;
    const length = Math.hypot(dx, dy) || 1;
    return { x: -dy / length, y: dx / length };
  };
  for (let i = 0; i < n; i++) {
    const before = normal(Math.max(i - 1, 0));
    const after = normal(Math.min(i, n - 2));
    const x = before.x + after.x;
    const y = before.y + after.y;
    // The mitre's length, held so a hairpin does not throw a spike.
    const dot = Math.max(
      (x * before.x + y * before.y) / (Math.hypot(x, y) || 1),
      0.5,
    );
    const scale = offset / ((Math.hypot(x, y) || 1) * dot);
    out[i * 2] = pts[i * 2]! + x * scale;
    out[i * 2 + 1] = pts[i * 2 + 1]! + y * scale;
  }
  return out;
}

/**
 * Lines that meet end to end, joined, so a name split over several finds room
 * (MapLibre merges a tile's lines the same way).
 */
export function mergeLines(lines: readonly Line[]): Line[] {
  const rest = [...lines];
  const meets = (ax: number, ay: number, bx: number, by: number) =>
    Math.abs(ax - bx) < 0.5 && Math.abs(ay - by) < 0.5;
  const out: Line[] = [];
  while (rest.length > 0) {
    let line = rest.shift()!;
    for (let i = 0; i < rest.length; i++) {
      const next = rest[i]!;
      const after = meets(
        line[line.length - 2]!,
        line[line.length - 1]!,
        next[0]!,
        next[1]!,
      );
      if (
        !after &&
        !meets(
          next[next.length - 2]!,
          next[next.length - 1]!,
          line[0]!,
          line[1]!,
        )
      )
        continue;
      const [head, tail] = after ? [line, next] : [next, line];
      const joined = new Float64Array(head.length + tail.length - 2);
      joined.set(head);
      joined.set(tail.subarray(2), head.length);
      line = joined;
      rest.splice(i, 1);
      i = -1;
    }
    out.push(line);
  }
  return out;
}

/** The text broken at spaces so no line passes `maxWidth`, where a word fits. */
export function wrapText(
  text: string,
  maxWidth: number,
  width: (line: string) => number,
): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let current = "";
    for (const word of paragraph.split(" ").filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && width(candidate) > maxWidth) {
        lines.push(current);
        current = word;
      } else current = candidate;
    }
    if (current) lines.push(current);
    return lines;
  });
}
