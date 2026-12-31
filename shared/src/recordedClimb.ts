// The climb of a line somebody WALKED, as a phone recorded it.
//
// A recorded position is a few metres out, and beside a gorge wall a few
// metres sideways is tens of metres of height. Summed as read, a flat creek
// bed climbs its own walls. So a recorded line carries a height along and
// moves it only when the ground around the position says it must. A line drawn
// on the map is where its owner put it, and is summed as read.
//
// PRIVACY: heights and offsets only; no position is logged here.

import type { SamplePosition } from "./elevation.js";

/**
 * Which arithmetic a recorded track's climb was summed with, stored beside the
 * figures so a client can tell that one stored earlier is due a new reading.
 * Raise it with any change to `walkedHeights` that should reach stored climbs.
 * A climb with no method beside it was summed from the heights as read.
 */
export const RECORDED_CLIMB_METHOD = 2;

/**
 * How far around each position the walker may really have been.
 *
 * ponytail: 6 m was picked on six recorded canyon days. Wider hides real
 * climb (simulated walks already read 10 to 15% low), narrower lets the walls
 * back in.
 */
export const RECORDED_GROUND_RADIUS_M = 6;

/** Samples each side that say what the ground is like here: about 50 m. */
const RELEASE_SAMPLES = 2;
/** How far from both this sample and its neighbours the height may stay. */
const RELEASE_M = 5;

/** The lowest and highest ground within `RECORDED_GROUND_RADIUS_M`. */
export type GroundRange = { lowM: number; highM: number };

const RING_POINTS = 12;

/** The positions a `GroundRange` is read at: rings at half and full radius. */
export function groundAround(position: SamplePosition): SamplePosition[] {
  const { lon, lat, distanceM } = position;
  const radiusLat = RECORDED_GROUND_RADIUS_M / 111_320;
  const radiusLon = radiusLat / Math.cos((lat * Math.PI) / 180);
  return [0.5, 1].flatMap((share) =>
    Array.from({ length: RING_POINTS }, (_, i) => {
      const angle = (i * 2 * Math.PI) / RING_POINTS;
      return {
        lon: lon + share * radiusLon * Math.cos(angle),
        lat: lat + share * radiusLat * Math.sin(angle),
        distanceM,
      };
    }),
  );
}

function median(values: number[]): number {
  const sorted = values.sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[half]!
    : (sorted[half - 1]! + sorted[half]!) / 2;
}

/**
 * The height the walker was at, sample by sample: carried from the last one
 * and moved only as far as it takes to be inside `ranges[i]`.
 *
 * On its own that never leaves a rim that stays within reach, so a walk down a
 * narrow slot would lose its descent. When this sample and the median of those
 * around it are both over `RELEASE_M` to the same side, the height follows to
 * within `RELEASE_M` of the nearer.
 *
 * `heights` and `ranges` are in one surface (`DemSamples.levelled`). A null
 * height stays null and moves nothing.
 */
export function walkedHeights(
  heights: readonly (number | null)[],
  ranges: readonly (GroundRange | null)[],
): (number | null)[] {
  let carried: number | null = null;
  return heights.map((height, i) => {
    const range = ranges[i];
    if (height == null || !range) return height;
    carried ??= height;
    carried = Math.min(Math.max(carried, range.lowM), range.highM);
    const typical = median(
      heights
        .slice(Math.max(0, i - RELEASE_SAMPLES), i + RELEASE_SAMPLES + 1)
        .filter((value) => value != null),
    );
    carried = Math.max(carried, Math.min(height, typical) - RELEASE_M);
    carried = Math.min(carried, Math.max(height, typical) + RELEASE_M);
    return carried;
  });
}
