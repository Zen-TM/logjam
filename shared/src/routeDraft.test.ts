import { describe, it, expect } from "vitest";
import {
  appendAnchor,
  deleteAnchor,
  draftAnchorIndices,
  draftFromRoute,
  draftPointCount,
  draftPoints,
  emptyDraft,
  insertAnchor,
  moveAnchor,
  nearestSegment,
  reverseDraft,
  ROUTE_UNDO_DEPTH,
  applySnapRun,
  withUndoStep,
  type RouteDraft,
} from "./routeDraft.js";
import { haversineMeters } from "./placeGeo.js";
import { snapReachM, snapSegment } from "./snapToPath.js";
import {
  reverseRoute,
  reverseRouteAnchors,
  type RoutePoint,
} from "./routeValidation.js";

const A: RoutePoint = [150, -33];
const B: RoutePoint = [150.01, -33];
const C: RoutePoint = [150.02, -33];
const fillAB: RoutePoint[] = [
  [150.003, -33.001],
  [150.006, -33.001],
];

/** A draft whose anchors are where they were placed. */
function draftOf(anchors: RoutePoint[], filler: RoutePoint[][]): RouteDraft {
  return { anchors, filler, tapped: [...anchors] };
}

/** Two anchors with a snapped run between them. */
const snapped: RouteDraft = draftOf([A, B], [fillAB]);

describe("draftPoints / anchor indices", () => {
  it("is empty for an empty draft", () => {
    expect(draftPoints(emptyDraft)).toEqual([]);
    expect(draftAnchorIndices(emptyDraft)).toEqual([]);
  });

  it("interleaves filler between its anchors", () => {
    expect(draftPoints(snapped)).toEqual([A, ...fillAB, B]);
  });

  it("reports where the anchors landed in the flattened points", () => {
    expect(draftAnchorIndices(snapped)).toEqual([0, 3]);
  });

  it("counts what would be saved", () => {
    expect(draftPointCount(snapped)).toBe(4);
    expect(draftPointCount(emptyDraft)).toBe(0);
  });

  it("keeps indices right across several segments", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, []]);
    expect(draftAnchorIndices(draft)).toEqual([0, 3, 4]);
    expect(draftPoints(draft)).toEqual([A, ...fillAB, B, C]);
  });
});

describe("appendAnchor", () => {
  it("adds the first anchor without a filler slot", () => {
    const draft = appendAnchor(emptyDraft, A);
    expect(draft.anchors).toEqual([A]);
    expect(draft.filler).toEqual([]);
  });

  it("opens a straight segment behind each later anchor", () => {
    const draft = appendAnchor(appendAnchor(emptyDraft, A), B);
    expect(draft.filler).toEqual([[]]);
    expect(draftPoints(draft)).toEqual([A, B]);
  });
});

describe("applySnapRun", () => {
  // Ways and taps in metres east/north of a corner, so lengths are checkable.
  const LAT = -33.56;
  const LON = 150.4;
  const east = (m: number): number =>
    LON + m / 111_320 / Math.cos((LAT * Math.PI) / 180);
  const north = (m: number): number => LAT + m / 111_320;
  const at = (e: number, n: number): RoutePoint => [east(e), north(n)];
  const lengthOf = (points: readonly RoutePoint[]): number => {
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
  };
  const twoTaps = (a: RoutePoint, b: RoutePoint) =>
    appendAnchor(appendAnchor(emptyDraft, a), b);

  // Mutation: leave the anchors where they were tapped, and each off-way tap draws an out-and-back spike: 100 m off adds 200 m.
  it("moves both anchors onto the way, so a tap 100 m off adds no spike", () => {
    const tapA = at(100, 100);
    const tapB = at(500, -100);
    const draft = applySnapRun(twoTaps(tapA, tapB), tapA, tapB, [
      at(100, 0),
      at(500, 0),
    ]);
    expect(draft.anchors).toEqual([at(100, 0), at(500, 0)]);
    expect(draftPoints(draft)).toEqual([at(100, 0), at(500, 0)]);
    expect(Math.abs(lengthOf(draftPoints(draft)) - 400)).toBeLessThan(1);
  });

  it("measures the along-way distance for taps beside a real way", () => {
    // The whole chain, `snapSegment` into the draft, as both clients run it.
    const way = { coords: [at(0, 0), at(600, 0)] };
    const tapA = at(100, 100);
    const tapB = at(500, -100);
    const run = snapSegment([way], tapA, tapB, snapReachM(at(0, 0)[1], 14))!;
    const draft = applySnapRun(twoTaps(tapA, tapB), tapA, tapB, run);
    expect(Math.abs(lengthOf(draftPoints(draft)) - 400)).toBeLessThan(1);
  });

  it("keeps the interior of the run as filler", () => {
    const draft = applySnapRun(twoTaps(A, B), A, B, [A, ...fillAB, B]);
    expect(draftPoints(draft)).toEqual([A, ...fillAB, B]);
    expect(draftAnchorIndices(draft)).toEqual([0, 3]);
  });

  // Mutation: apply a run only to anchors still at the tap (match `from`/`to`
  // against `anchors` alone), and the second segment's snap is dropped.
  it("applies both segments whichever lands first", () => {
    const tapA = at(0, 50);
    const tapB = at(200, 100);
    const tapC = at(400, 50);
    const base = appendAnchor(twoTaps(tapA, tapB), tapC);
    const ab = [at(0, 0), at(200, 0)];
    const bc = [at(200, 0), at(400, 0)];
    const abFirst = applySnapRun(
      applySnapRun(base, tapA, tapB, ab),
      tapB,
      tapC,
      bc,
    );
    const bcFirst = applySnapRun(
      applySnapRun(base, tapB, tapC, bc),
      tapA,
      tapB,
      ab,
    );
    for (const draft of [abFirst, bcFirst]) {
      expect(draftPoints(draft)).toEqual([at(0, 0), at(200, 0), at(400, 0)]);
      expect(Math.abs(lengthOf(draftPoints(draft)) - 400)).toBeLessThan(1);
    }
  });

  // Mutation: always overwrite the anchor with the later run's end, and the
  // first run's end is left behind as a stray point.
  it("keeps the earlier landing when two runs disagree about a shared anchor", () => {
    const tapA = at(0, 20);
    const tapB = at(200, 20);
    const tapC = at(300, 20);
    const base = appendAnchor(twoTaps(tapA, tapB), tapC);
    const first = applySnapRun(base, tapA, tapB, [at(0, 0), at(200, 0)]);
    // The BC run saw B on a different way, 30 m further along it.
    const both = applySnapRun(first, tapB, tapC, [at(230, 0), at(300, 0)]);
    expect(both.anchors[1]).toEqual(at(200, 0));
    expect(draftPoints(both)).toEqual([
      at(0, 0),
      at(200, 0),
      at(230, 0),
      at(300, 0),
    ]);
  });

  // Mutation: drop the `run.length < 2` guard, and a one-point run is taken
  // for both ends of the segment and eats the anchor it belongs to.
  it("returns the same draft for a run under two points", () => {
    const draft = twoTaps(A, B);
    expect(applySnapRun(draft, A, B, [])).toBe(draft);
    expect(applySnapRun(draft, A, B, [fillAB[0]!])).toBe(draft);
  });

  // Mutations: drop `tapped.splice(...)` in `insertAnchor`, the `tapped`
  // filter in `deleteAnchor`, or the `tapped` reverse in `reverseDraft`: the
  // anchors after the edit read as already moved, a later run cannot move
  // them, and the spike is back.
  it("keeps tapped in step through insert, delete and reverse", () => {
    const tapA = at(0, 50);
    const tapB = at(200, 50);
    const tapC = at(300, 50);
    const three = appendAnchor(twoTaps(tapA, tapB), tapC);
    const snappedAB = applySnapRun(three, tapA, tapB, [at(0, 0), at(200, 0)]);
    const inserted = insertAnchor(snappedAB, 0, at(100, 0));
    const deleted = deleteAnchor(inserted, 0);
    const reversed = reverseDraft(deleted);
    for (const draft of [inserted, deleted, reversed]) {
      expect(draft.tapped).toHaveLength(draft.anchors.length);
    }
    expect(reversed.tapped).toEqual([tapC, tapB, at(100, 0)]);
    // C was never snapped: a run for C -> B must still move it onto the way.
    const next = applySnapRun(reversed, tapC, at(200, 0), [
      at(300, 0),
      at(200, 0),
    ]);
    expect(draftPoints(next)).toEqual([at(300, 0), at(200, 0), at(100, 0)]);
  });

  it("ignores a run whose segment no longer exists", () => {
    // The whole point: snapping is async, and the user may have undone the
    // segment before the answer arrived. Applying it would staple a track onto
    // a segment that isn't there.
    const undone = deleteAnchor(twoTaps(A, B), 1);
    expect(applySnapRun(undone, A, B, fillAB)).toBe(undone);
  });

  it("ignores a run whose end anchor has moved", () => {
    const moved = moveAnchor(twoTaps(A, B), 1, C);
    expect(draftPoints(applySnapRun(moved, A, B, [A, ...fillAB, B]))).toEqual([
      A,
      C,
    ]);
  });
});

describe("moveAnchor", () => {
  it("moves the point", () => {
    expect(moveAnchor(snapped, 1, C).anchors).toEqual([A, C]);
  });

  it("drops filler that followed a track to the OLD position", () => {
    // Keeping it would leave the line running to where the point used to be.
    expect(draftPoints(moveAnchor(snapped, 1, C))).toEqual([A, C]);
  });

  it("drops filler on both sides of a middle anchor", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, fillAB]);
    const moved = moveAnchor(draft, 1, [150.015, -33.002]);
    expect(moved.filler).toEqual([[], []]);
  });

  it("ignores an out-of-range index", () => {
    expect(moveAnchor(snapped, 9, C)).toBe(snapped);
  });
});

describe("deleteAnchor", () => {
  it("removes the point and joins its neighbours", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, fillAB]);
    const next = deleteAnchor(draft, 1);
    expect(next.anchors).toEqual([A, C]);
    expect(draftPoints(next)).toEqual([A, C]);
  });

  it("drops the leading segment when the first anchor goes", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, []]);
    const next = deleteAnchor(draft, 0);
    expect(next.anchors).toEqual([B, C]);
    expect(next.filler).toEqual([[]]);
  });

  it("drops the trailing segment when the last anchor goes", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, []]);
    const next = deleteAnchor(draft, 2);
    expect(next.anchors).toEqual([A, B]);
    expect(next.filler).toEqual([fillAB]);
  });

  it("leaves no dangling filler when it drops to one anchor", () => {
    const next = deleteAnchor(snapped, 1);
    expect(next.anchors).toEqual([A]);
    expect(next.filler).toEqual([]);
  });
});

describe("insertAnchor", () => {
  it("splits a segment in two, both straight", () => {
    const mid: RoutePoint = [150.005, -33.004];
    const next = insertAnchor(snapped, 0, mid);
    expect(next.anchors).toEqual([A, mid, B]);
    expect(next.filler).toEqual([[], []]);
    expect(draftPoints(next)).toEqual([A, mid, B]);
  });

  it("ignores a segment index past the end", () => {
    expect(insertAnchor(snapped, 5, C)).toBe(snapped);
  });
});

describe("draftFromRoute", () => {
  it("treats every point as an anchor when no record exists", () => {
    const draft = draftFromRoute([A, B, C], null);
    expect(draft.anchors).toEqual([A, B, C]);
    expect(draftPoints(draft)).toEqual([A, B, C]);
  });

  it("round-trips a snapped route back to its anchors", () => {
    const points = draftPoints(snapped);
    const indices = draftAnchorIndices(snapped);
    const restored = draftFromRoute(points, indices);
    expect(restored.anchors).toEqual([A, B]);
    expect(restored.filler).toEqual([fillAB]);
  });

  it("falls back to all-anchors on a corrupt record rather than throwing", () => {
    // Indices that don't start at 0, aren't ascending, or run off the end are
    // untrustworthy; every point being an anchor is the safe reading.
    for (const bad of [[1, 3], [0, 99], [3, 0], [0], [0, 1.5, 3]]) {
      const draft = draftFromRoute([A, ...fillAB, B], bad);
      expect(draft.anchors).toHaveLength(4);
    }
  });
});

describe("nearestSegment", () => {
  it("has nothing to report below two anchors", () => {
    expect(nearestSegment(appendAnchor(emptyDraft, A), A)).toBeNull();
  });

  it("picks the segment the point sits on", () => {
    const draft: RouteDraft = draftOf([A, B, C], [[], []]);
    expect(nearestSegment(draft, [150.005, -33])!.index).toBe(0);
    expect(nearestSegment(draft, [150.015, -33])!.index).toBe(1);
  });

  it("measures against the drawn line, including filler", () => {
    // The filler bulges south; a point near the bulge is close to the DRAWN
    // line even though it is far from the straight anchor-to-anchor chord.
    const near = nearestSegment(snapped, [150.0045, -33.001])!;
    expect(near.index).toBe(0);
    expect(near.distanceDegrees).toBeLessThan(0.0005);
  });
});

describe("reverseDraft", () => {
  it("agrees with the saved-route pair — points AND anchor indices", () => {
    // The invariant that matters: whichever shape you reverse in, the route on
    // the wire is the same. Reversing the draft and flattening must equal
    // flattening and reversing, anchors included.
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, []]);
    const points = draftPoints(draft);
    const reversed = reverseDraft(draft);
    expect(draftPoints(reversed)).toEqual(reverseRoute(points));
    expect(draftAnchorIndices(reversed)).toEqual(
      reverseRouteAnchors(draftAnchorIndices(draft), points.length),
    );
  });

  it("keeps each snapped run with the segment it fills", () => {
    // Reversing the runs' order but not their contents (or the other way
    // round) still flattens to the right length, so only the geometry catches
    // it — the filler must come back between the same two anchors.
    const reversed = reverseDraft(snapped);
    expect(reversed.anchors).toEqual([B, A]);
    expect(reversed.filler).toEqual([[...fillAB].reverse()]);
  });

  it("is its own inverse", () => {
    const draft: RouteDraft = draftOf([A, B, C], [fillAB, []]);
    expect(reverseDraft(reverseDraft(draft))).toEqual(draft);
  });

  it("has nothing to do to an empty draft", () => {
    expect(reverseDraft(emptyDraft)).toEqual(emptyDraft);
  });
});

describe("withUndoStep", () => {
  const one = appendAnchor(emptyDraft, [150.3, -33.7]);

  // Mutation: push `before` even when the edit returned it unchanged.
  it("spends no undo step on an edit that changed nothing", () => {
    expect(withUndoStep([], one, one)).toBeNull();
  });

  it("keeps the draft from before the edit, newest last", () => {
    const two = appendAnchor(one, [150.31, -33.71]);
    expect(withUndoStep([emptyDraft], one, two)).toEqual([emptyDraft, one]);
  });

  it("drops the oldest step past ROUTE_UNDO_DEPTH", () => {
    const full = Array.from({ length: ROUTE_UNDO_DEPTH }, () => emptyDraft);
    const next = withUndoStep(full, one, emptyDraft)!;
    expect(next).toHaveLength(ROUTE_UNDO_DEPTH);
    expect(next.at(-1)).toBe(one);
  });
});
