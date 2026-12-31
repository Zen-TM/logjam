import { describe, expect, it } from "vitest";

import {
  groundAround,
  RECORDED_GROUND_RADIUS_M,
  walkedHeights,
  type GroundRange,
} from "./recordedClimb.js";
import { elevationGainLoss } from "./elevation.js";
import { haversineMeters } from "./placeGeo.js";

const range = (lowM: number, highM: number): GroundRange => ({ lowM, highM });

/** Gain and loss at the DEM's own 5 m turn. */
const climb = (heights: number[], ranges: GroundRange[]) =>
  elevationGainLoss(walkedHeights(heights, ranges), 5);

describe("groundAround", () => {
  // Mutation: leave out the longitude scale and the ring is an ellipse.
  it("rings the position at the radius, in metres on the ground", () => {
    const at = { lon: 150.2, lat: -33.6, distanceM: 40 };
    const metres = groundAround(at).map((p) =>
      Math.round(haversineMeters(at.lat, at.lon, p.lat, p.lon)),
    );
    expect(new Set(metres)).toEqual(new Set([RECORDED_GROUND_RADIUS_M]));
  });
});

describe("walkedHeights", () => {
  // Mutation: return the heights as read, and a level creek climbs 40 m.
  it("does not climb a wall the position jittered onto", () => {
    const heights = [500, 500, 520, 500, 500, 520, 500];
    const ranges = heights.map(() => range(499, 525));
    expect(climb(heights, ranges)).toEqual({ gainM: 0, lossM: 0 });
  });

  // Mutation: carry the first height unmoved by the ranges and a hill is flat.
  it("climbs a hill, short of it by no more than the slope within reach", () => {
    const heights = Array.from({ length: 21 }, (_, i) => 500 + i * 10);
    const ranges = heights.map((height) => range(height - 3, height + 3));
    expect(climb(heights, ranges)).toEqual({ gainM: 194, lossM: 0 });
  });

  // Mutation: drop the release (the two `RELEASE_M` lines) and the way down
  // and out again reads 0: the rim at 600 is within reach all the way.
  it("goes down a slot whose rim stays within reach, and back out", () => {
    const heights = [600, 580, 560, 540, 540, 540, 560, 580, 600];
    const ranges = heights.map((height) => range(height, 600));
    const { gainM, lossM } = climb(heights, ranges);
    expect(lossM).toBeGreaterThan(40);
    expect(gainM).toBeGreaterThan(40);
  });

  // Mutation: release on this sample alone, without the median around it, and
  // one position that landed at the foot of a cliff is a descent and a climb.
  it("does not follow a single position off a cliff", () => {
    const heights = [600, 600, 600, 540, 600, 600, 600];
    const ranges = heights.map((height) => range(height, 600));
    expect(climb(heights, ranges)).toEqual({ gainM: 0, lossM: 0 });
  });

  // Mutation: carry on from the first height as read, and one bad first fix is
  // a 35 m descent.
  it("does not start on a wall the first position landed on", () => {
    const heights = [540, 500, 500, 500, 500];
    const ranges = heights.map(() => range(500, 540));
    expect(climb(heights, ranges)).toEqual({ gainM: 0, lossM: 0 });
  });

  // Mutation: count a null as a height and the sample after it drops to 0.
  it("leaves a sample with no height out", () => {
    expect(
      walkedHeights([500, null, 510], [range(500, 500), null, range(510, 510)]),
    ).toEqual([500, null, 510]);
  });
});
