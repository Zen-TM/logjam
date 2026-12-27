import { describe, expect, it } from "vitest";
import type { RecordedTrackPoint } from "@logjam/shared";

import { trackPointsToShape } from "./trackGeoJson";

// Synthetic coords only (repo rule).
function point(
  lon: number,
  lat: number,
  segment: number,
  timestampMs = 0,
): RecordedTrackPoint {
  return {
    lon,
    lat,
    altitudeM: null,
    accuracyM: null,
    timestampMs,
    segment,
  };
}

describe("trackPointsToShape", () => {
  it("empty and single-point tracks produce no line strings", () => {
    expect(trackPointsToShape([]).features[0].geometry.coordinates).toEqual([]);
    expect(
      trackPointsToShape([point(150.2, -33.6, 0)]).features[0].geometry
        .coordinates,
    ).toEqual([]);
  });

  it("splits segments into separate line strings", () => {
    const { features } = trackPointsToShape([
      point(150.2, -33.6, 0),
      point(150.21, -33.6, 0),
      point(150.25, -33.65, 1),
      point(150.26, -33.65, 1),
      point(150.27, -33.65, 1),
    ]);
    expect(features[0].geometry.coordinates).toEqual([
      [
        [150.2, -33.6],
        [150.21, -33.6],
      ],
      [
        [150.25, -33.65],
        [150.26, -33.65],
        [150.27, -33.65],
      ],
    ]);
  });

  it("drops 1-point segments but keeps neighbours", () => {
    const { features } = trackPointsToShape([
      point(150.2, -33.6, 0),
      point(150.21, -33.6, 0),
      point(150.25, -33.65, 1), // lone point after a resume — no line
      point(150.3, -33.7, 2),
      point(150.31, -33.7, 2),
    ]);
    expect(features[0].geometry.coordinates).toHaveLength(2);
    expect(features[0].geometry.coordinates[1][0]).toEqual([150.3, -33.7]);
  });

  // Mutation: draw the segment whole instead of through `splitAtGaps`.
  it("puts a long stretch with no points in the dotted part, never a pause", () => {
    const min = 60_000;
    const { features } = trackPointsToShape([
      point(150.2, -33.6, 0, 0),
      point(150.201, -33.6, 0, min),
      point(150.205, -33.6, 0, 14 * min),
      point(150.206, -33.6, 0, 15 * min),
      point(150.3, -33.6, 1, 60 * min),
      point(150.301, -33.6, 1, 61 * min),
    ]);
    expect(features[0].geometry.coordinates).toHaveLength(3);
    expect(features[1]).toMatchObject({
      properties: { gap: true },
      geometry: {
        coordinates: [
          [
            [150.201, -33.6],
            [150.205, -33.6],
          ],
        ],
      },
    });
  });
});
