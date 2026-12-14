import { describe, it, expect } from "vitest";
import {
  SNAP_REACH_PX,
  buildSnapGraph,
  entryNode,
  snapReachM,
  snapSegment,
  type SnapLine,
} from "./snapToPath.js";
import { haversineMeters } from "./placeGeo.js";
import { SNAP_BBOX_MARGIN_M } from "./snapTiles.js";
import type { RoutePoint } from "./routeValidation.js";

const LAT = -33.56;
const LON = 150.4;
// ~11.1 m of latitude — a convenient unit for building test geometry.
const M = 1 / 111_320;
// The reach at zoom 14, where a canyon fills the screen: about 175 m.
const REACH_M = snapReachM(LAT, 14);

/** A line running east from (LON, LAT) with `count` vertices `stepM` apart. */
function eastward(count: number, stepM: number, offsetLatM = 0): SnapLine {
  const coords: RoutePoint[] = [];
  const lonStep = (stepM * M) / Math.cos((LAT * Math.PI) / 180);
  for (let i = 0; i < count; i++) {
    coords.push([LON + lonStep * i, LAT + offsetLatM * M]);
  }
  return { coords };
}

function lengthOf(points: readonly RoutePoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMeters(
      points[i - 1]![1],
      points[i - 1]![0],
      points[i]![1],
      points[i]![0],
    );
  }
  return total;
}

/** Metres from a point to the nearest part of a way. */
function distanceToWay(way: SnapLine, point: RoutePoint): number {
  let best = Infinity;
  for (let i = 1; i < way.coords.length; i++) {
    const a = way.coords[i - 1]!;
    const b = way.coords[i]!;
    const mx = 111_320 * Math.cos((LAT * Math.PI) / 180);
    const bx = (b[0] - a[0]) * mx;
    const by = (b[1] - a[1]) * 111_320;
    const px = (point[0] - a[0]) * mx;
    const py = (point[1] - a[1]) * 111_320;
    const t = Math.max(
      0,
      Math.min(1, (px * bx + py * by) / (bx * bx + by * by)),
    );
    best = Math.min(best, Math.hypot(px - bx * t, py - by * t));
  }
  return best;
}

describe("buildSnapGraph", () => {
  it("turns a polyline into a chain of connected nodes", () => {
    const graph = buildSnapGraph([eastward(4, 50)]);
    expect(graph.nodes).toHaveLength(4);
    expect(graph.nodes[0]!.edges.size).toBe(1);
    expect(graph.nodes[1]!.edges.size).toBe(2);
    expect(graph.nodes[3]!.edges.size).toBe(1);
  });

  it("welds a duplicate of the same feature onto one chain", () => {
    // Vector tiles repeat features into neighbouring tile buffers; two copies
    // must not double the graph.
    const line = eastward(4, 50);
    const graph = buildSnapGraph([line, { coords: [...line.coords] }]);
    expect(graph.nodes).toHaveLength(4);
  });

  it("joins two ways whose ends are near but not identical", () => {
    // Real junctions sit metres apart, not on the same coordinate.
    const first = eastward(3, 50);
    const last = first.coords[first.coords.length - 1]!;
    const second: SnapLine = {
      // Starts 5 m north of where the first ended — inside the weld tolerance.
      coords: [
        [last[0], last[1] + 5 * M],
        [last[0] + 50 * M, last[1] + 5 * M],
      ],
    };
    const graph = buildSnapGraph([first, second]);
    // 3 + 2 vertices, minus the welded pair.
    expect(graph.nodes).toHaveLength(4);
  });

  it("leaves ways further apart than the tolerance disconnected", () => {
    const first = eastward(3, 50);
    const last = first.coords[first.coords.length - 1]!;
    const second: SnapLine = {
      coords: [
        [last[0], last[1] + 100 * M],
        [last[0] + 50 * M, last[1] + 100 * M],
      ],
    };
    const graph = buildSnapGraph([first, second]);
    expect(graph.nodes).toHaveLength(5);
  });

  it("skips non-finite coordinates without joining across the gap", () => {
    const graph = buildSnapGraph([
      {
        coords: [
          [LON, LAT],
          [NaN, NaN] as unknown as RoutePoint,
          [LON + 500 * M, LAT],
        ],
      },
    ]);
    expect(graph.nodes).toHaveLength(2);
    // The two real vertices must NOT have been joined through the bad one.
    expect(graph.nodes[0]!.edges.size).toBe(0);
  });
});

describe("snapReachM", () => {
  // Mutation: return a fixed distance, or drop the cap; a case turns red.
  it("is a fingertip on screen in metres, up to the tile read's margin", () => {
    // MapLibre's zoom is 512-based: 40075016.686 m / 512 / 2^16 at the equator.
    expect(snapReachM(0, 16)).toBeCloseTo(SNAP_REACH_PX * 1.1943, 2);
    // Zooming in one step halves it, so a tap near a track need not snap.
    expect(snapReachM(LAT, 17)).toBeCloseTo(snapReachM(LAT, 16) / 2, 6);
    // Zoomed out it stops where the tile read stops.
    expect(snapReachM(LAT, 10)).toBe(SNAP_BBOX_MARGIN_M);
  });
});

describe("entryNode", () => {
  // Mutation: measure to the nearest vertex only, and the mid-way and
  // 100-m-off cases here and in `snapSegment` turn red.
  it("enters beside the middle of a long way, far from either vertex", () => {
    // Vertices 500 m apart: a tap 50 m off the middle is 250 m from both, so a
    // vertex-only search would miss it.
    const graph = buildSnapGraph([eastward(2, 500)]);
    const lonStep = (250 * M) / Math.cos((LAT * Math.PI) / 180);
    const found = entryNode(graph, [LON + lonStep, LAT + 50 * M], REACH_M);
    expect(found).not.toBeNull();
    expect(graph.nodes).toHaveLength(3);
    const entry = graph.nodes[found!]!;
    expect(
      haversineMeters(entry.lat, entry.lon, LAT, LON + lonStep),
    ).toBeLessThan(1);
    // The way is now two edges through the new node, not one across it.
    expect(graph.nodes[0]!.edges.has(1)).toBe(false);
    expect(graph.nodes[found!]!.edges.size).toBe(2);
  });

  it("reuses a vertex the tap lands next to", () => {
    const graph = buildSnapGraph([eastward(2, 500)]);
    expect(entryNode(graph, [LON, LAT + 50 * M], REACH_M)).toBe(0);
    expect(graph.nodes).toHaveLength(2);
  });

  it("snaps at the limit and not beyond it", () => {
    const graph = buildSnapGraph([eastward(2, 500)]);
    const lonStep = (250 * M) / Math.cos((LAT * Math.PI) / 180);
    expect(
      entryNode(graph, [LON + lonStep, LAT + (REACH_M - 1) * M], REACH_M),
    ).not.toBeNull();
    expect(
      entryNode(graph, [LON + lonStep, LAT + (REACH_M + 5) * M], REACH_M),
    ).toBeNull();
  });

  it("reuses the nearer end when a hit is within the tolerance of both", () => {
    // Ends 20 m apart, both inside the 12 m weld tolerance of a hit 11 m along.
    // Mutation: return the first end in range, and this gets 0, not 1.
    const graph = buildSnapGraph([eastward(2, 20)]);
    const lonStep = (11 * M) / Math.cos((LAT * Math.PI) / 180);
    expect(entryNode(graph, [LON + lonStep, LAT], REACH_M)).toBe(1);
    expect(graph.nodes).toHaveLength(2);
  });

  it("picks the nearer of two ways, not the first in range", () => {
    const far = eastward(2, 500, 100);
    const near = eastward(2, 500, -30);
    const graph = buildSnapGraph([far, near]);
    const found = entryNode(graph, [LON + 100 * M, LAT], REACH_M);
    expect(graph.nodes[found!]!.lat).toBeCloseTo(LAT - 30 * M, 6);
  });
});

describe("snapSegment", () => {
  it("returns null when there are no candidate ways", () => {
    expect(
      snapSegment([], [LON, LAT], [LON + 500 * M, LAT], REACH_M),
    ).toBeNull();
  });

  it("follows a way between two points near it", () => {
    const track = eastward(11, 50); // 500 m of track
    const from: RoutePoint = [LON, LAT + 10 * M];
    const to: RoutePoint = [track.coords[10]![0], LAT + 10 * M];
    const snapped = snapSegment([track], from, to, REACH_M);
    expect(snapped).not.toBeNull();
    expect(snapped!.length).toBeGreaterThan(2);
  });

  it("prefers the way over the straight line when the way bends", () => {
    // A dog-leg: north 200 m, east 200 m. The straight line is ~283 m; the
    // track is 400 m. Snapping must return the 400 m version.
    const track: SnapLine = {
      coords: [
        [LON, LAT],
        [LON, LAT + 200 * M],
        [LON + (200 * M) / Math.cos((LAT * Math.PI) / 180), LAT + 200 * M],
      ],
    };
    const snapped = snapSegment(
      [track],
      track.coords[0]!,
      track.coords[2]!,
      REACH_M,
    );
    expect(snapped).not.toBeNull();
    expect(lengthOf(snapped!)).toBeGreaterThan(350);
  });

  it("returns null when a tap is far from any way", () => {
    const track = eastward(11, 50);
    const snapped = snapSegment(
      [track],
      [LON, LAT + 1000 * M],
      [track.coords[10]![0], LAT],
      REACH_M,
    );
    expect(snapped).toBeNull();
  });

  it("returns null when the two ways are not connected", () => {
    const a = eastward(3, 50);
    const b = eastward(3, 50, 500); // parallel, 500 m north
    const snapped = snapSegment([a, b], a.coords[0]!, b.coords[2]!, REACH_M);
    expect(snapped).toBeNull();
  });

  it("rejects an absurd detour rather than drawing it", () => {
    // Two points 100 m apart, joined only by a 3 km loop.
    const loop: SnapLine = {
      coords: [
        [LON, LAT],
        [LON, LAT + 1000 * M],
        [LON + (1000 * M) / Math.cos((LAT * Math.PI) / 180), LAT + 1000 * M],
        [LON + (1000 * M) / Math.cos((LAT * Math.PI) / 180), LAT],
        [LON + (100 * M) / Math.cos((LAT * Math.PI) / 180), LAT],
      ],
    };
    const snapped = snapSegment(
      [loop],
      loop.coords[0]!,
      loop.coords[4]!,
      REACH_M,
    );
    expect(snapped).toBeNull();
  });

  it("follows a way when the taps sit 100 m off it, mid-segment", () => {
    // A 600 m straight way with a bend at the far end, vertices far from the taps.
    const east = (m: number) => (m * M) / Math.cos((LAT * Math.PI) / 180);
    const track: SnapLine = {
      coords: [
        [LON, LAT],
        [LON + east(600), LAT],
        [LON + east(600), LAT + 300 * M],
      ],
    };
    const from: RoutePoint = [LON + east(100), LAT - 100 * M];
    const to: RoutePoint = [LON + east(700), LAT + 250 * M];
    const snapped = snapSegment([track], from, to, REACH_M);
    expect(snapped).not.toBeNull();
    // Entry, the bend, exit: every one on the way, none a tap or a diagonal.
    expect(snapped).toHaveLength(3);
    for (const point of snapped!)
      expect(distanceToWay(track, point)).toBeLessThan(1);
  });

  it("returns the two entry points for taps beside one straight way", () => {
    // Mutation: a caller stripping the ends (`slice(1, -1)`) or a result with
    // fewer than the two entries leaves nothing to draw for the commonest case.
    const east = (m: number) => (m * M) / Math.cos((LAT * Math.PI) / 180);
    const track: SnapLine = {
      coords: [
        [LON, LAT],
        [LON + east(600), LAT],
      ],
    };
    const snapped = snapSegment(
      [track],
      [LON + east(150), LAT + 100 * M],
      [LON + east(450), LAT - 100 * M],
      REACH_M,
    );
    expect(snapped).toHaveLength(2);
    for (const point of snapped!)
      expect(distanceToWay(track, point)).toBeLessThan(1);
  });

  it("returns null when both taps land on the same node", () => {
    const track = eastward(3, 50);
    const snapped = snapSegment(
      [track],
      track.coords[0]!,
      [track.coords[0]![0] + 1 * M, track.coords[0]![1]],
      REACH_M,
    );
    expect(snapped).toBeNull();
  });

  it("takes the shorter of two routes to the same place", () => {
    // A 200 m direct link and a 600 m alternative between the same ends.
    const east = (m: number) => (m * M) / Math.cos((LAT * Math.PI) / 180);
    const direct: SnapLine = {
      coords: [
        [LON, LAT],
        [LON + east(200), LAT],
      ],
    };
    const detour: SnapLine = {
      coords: [
        [LON, LAT],
        [LON, LAT + 200 * M],
        [LON + east(200), LAT + 200 * M],
        [LON + east(200), LAT],
      ],
    };
    const snapped = snapSegment(
      [detour, direct],
      [LON, LAT],
      [LON + east(200), LAT],
      REACH_M,
    );
    expect(snapped).not.toBeNull();
    expect(lengthOf(snapped!)).toBeLessThan(250);
  });

  it("stays fast on a graph the size of a real tile block", () => {
    // A typical 3x3 z15 block has ~47 features; 200 is well past that.
    const lines: SnapLine[] = [];
    for (let i = 0; i < 200; i++) lines.push(eastward(40, 25, i * 30));
    const started = Date.now();
    snapSegment(lines, [LON, LAT], [LON + 900 * M, LAT], REACH_M);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
