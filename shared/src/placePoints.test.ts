import { describe, expect, it } from "vitest";
import {
  MAX_PLACE_POINTS,
  PLACE_POINT_NAME_MAX,
  PLACE_POINT_NOTE_MAX,
  parsePlacePoints,
} from "./placePoints";

const id = (i: number) =>
  `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const point = { id: id(1), name: "Abseil 1", latitude: -33.5, longitude: 150 };

// Mutation that turns it red: drop the trim, an input check or the length cap
// from parsePlacePoints, or raise PLACE_POINT_NOTE_MAX.
describe("parsePlacePoints", () => {
  it("trims, rounds and drops an empty note", () => {
    expect(
      parsePlacePoints([
        { ...point, name: " Exit ", latitude: -33.12345678, note: "  " },
      ]),
    ).toEqual({
      points: [{ ...point, name: "Exit", latitude: -33.123457 }],
    });
  });

  it("refuses what is not a list of points", () => {
    for (const bad of [
      null,
      {},
      [null],
      [{ ...point, id: "1" }],
      [point, point],
      [{ ...point, name: " " }],
      [{ ...point, name: "x".repeat(PLACE_POINT_NAME_MAX + 1) }],
      [{ ...point, latitude: 91 }],
      [{ ...point, note: 4 }],
      [{ ...point, note: "x".repeat(PLACE_POINT_NOTE_MAX + 1) }],
      [{ ...point, type: "abseil" }],
    ])
      expect(parsePlacePoints(bad)).toHaveProperty("error");
  });

  it("caps the list, and a full one fits a sync op", () => {
    const full = Array.from({ length: MAX_PLACE_POINTS }, (_, i) => ({
      id: id(i),
      name: "x".repeat(PLACE_POINT_NAME_MAX),
      latitude: -33.123456,
      longitude: -150.123456,
      note: "x".repeat(PLACE_POINT_NOTE_MAX),
    }));
    expect(parsePlacePoints(full)).toHaveProperty("points");
    expect(JSON.stringify(full).length).toBeLessThanOrEqual(20_000);
    expect(
      parsePlacePoints([...full, { ...point, id: id(99) }]),
    ).toHaveProperty("tooMany", true);
  });
});
