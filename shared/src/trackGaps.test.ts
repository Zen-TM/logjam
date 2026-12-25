import { describe, expect, it } from "vitest";

import {
  splitAtGaps,
  splitFeatureAtGaps,
  TRACK_GAP_MIN_M,
  TRACK_GAP_MIN_MS,
} from "./trackGaps.js";

// Made-up coordinates (repo rule). One step north of 0.001° is 111 m.
const at = (step: number): [number, number] => [150, -33 + step * 0.001];
const MIN = 60_000;

describe("splitAtGaps", () => {
  // Mutation: drop either half of the test in `isGap`.
  it("calls it a gap only when both long and far", () => {
    const far = [at(0), at(1)];
    const near = [at(0), at(0.5)];
    expect(splitAtGaps(far, [0, TRACK_GAP_MIN_MS]).gaps).toEqual([far]);
    expect(splitAtGaps(far, [0, TRACK_GAP_MIN_MS - 1]).gaps).toEqual([]);
    expect(splitAtGaps(near, [0, 60 * MIN]).gaps).toEqual([]);
    expect(TRACK_GAP_MIN_M).toBe(100);
  });

  it("cuts the line at the gap and loses no vertex", () => {
    const line = [at(0), at(1), at(4), at(5)];
    expect(splitAtGaps(line, [0, MIN, 14 * MIN, 15 * MIN])).toEqual({
      recorded: [
        [at(0), at(1)],
        [at(4), at(5)],
      ],
      gaps: [[at(1), at(4)]],
    });
  });

  it("joins two gaps at a lone point between them", () => {
    const line = [at(0), at(3), at(6)];
    expect(splitAtGaps(line, [0, 10 * MIN, 20 * MIN])).toEqual({
      recorded: [],
      gaps: [
        [at(0), at(3)],
        [at(3), at(6)],
      ],
    });
  });

  it("finds no gap where a time is missing or unreadable", () => {
    const line = [at(0), at(5), at(9)];
    expect(splitAtGaps(line, []).recorded).toEqual([line]);
    expect(splitAtGaps(line, [0, null, 60 * MIN]).gaps).toEqual([]);
    expect(splitAtGaps(line, [0, Number.NaN, 60 * MIN]).gaps).toEqual([]);
  });
});

describe("splitFeatureAtGaps", () => {
  const iso = (minutes: number) => new Date(minutes * MIN).toISOString();
  const feature = (geometry: object, properties: object) => ({
    type: "Feature" as const,
    geometry: geometry as { type: string },
    properties,
  });

  // Mutation: read only one of the two places a parser leaves the times.
  it("reads the times either client's parser leaves", () => {
    const line = { type: "LineString", coordinates: [at(0), at(4)] };
    const times = [iso(0), iso(13)];
    for (const properties of [
      { name: "Walk", coordTimes: times },
      { name: "Walk", coordinateProperties: { times } },
    ]) {
      const [recorded, gap] = splitFeatureAtGaps(feature(line, properties));
      expect(recorded!.geometry).toEqual({
        type: "MultiLineString",
        coordinates: [],
      });
      expect(gap!.properties).toEqual({ name: "Walk", gap: true });
      expect(gap!.geometry).toEqual({
        type: "MultiLineString",
        coordinates: [[at(0), at(4)]],
      });
    }
  });

  it("never calls the pause between two segments a gap", () => {
    const paused = feature(
      {
        type: "MultiLineString",
        coordinates: [
          [at(0), at(1)],
          [at(8), at(9)],
        ],
      },
      {
        coordinateProperties: {
          times: [
            [iso(0), iso(1)],
            [iso(60), iso(61)],
          ],
        },
      },
    );
    expect(splitFeatureAtGaps(paused)).toEqual([paused]);
  });

  // togeojson leaves an untimed point, or a whole untimed segment, out of its
  // times. Mutation: drop either length check, and later times slide onto
  // earlier points.
  it("ignores times that don't line up with the points", () => {
    const line = [at(0), at(1), at(3), at(3)];
    const shortLine = feature(
      { type: "LineString", coordinates: line },
      { coordinateProperties: { times: [iso(0), iso(1), iso(20)] } },
    );
    const shortFile = feature(
      { type: "MultiLineString", coordinates: [[at(0), at(4)], line] },
      { coordinateProperties: { times: [[iso(0), iso(13)]] } },
    );
    expect(splitFeatureAtGaps(shortLine)).toEqual([shortLine]);
    expect(splitFeatureAtGaps(shortFile)).toEqual([shortFile]);
    const oneShortLine = feature(
      { type: "MultiLineString", coordinates: [line, [at(8), at(9)]] },
      {
        coordinateProperties: {
          times: [
            [iso(0), iso(1), iso(20)],
            [iso(60), iso(61)],
          ],
        },
      },
    );
    expect(splitFeatureAtGaps(oneShortLine)).toEqual([oneShortLine]);
  });

  it("hands back a feature with no times, or no line, as it came", () => {
    const untimed = feature(
      { type: "LineString", coordinates: [at(0), at(9)] },
      {},
    );
    const point = feature(
      { type: "Point", coordinates: at(0) },
      { coordTimes: [iso(0)] },
    );
    expect(splitFeatureAtGaps(untimed)[0]).toBe(untimed);
    expect(splitFeatureAtGaps(point)[0]).toBe(point);
  });
});
