import { describe, expect, it } from "vitest";
import { liftToClearPanel } from "@logjam/shared";
import { centreToClearSheet, type PointProjector } from "./keepPointClear";

// A 400 x 800 dp map whose top is the screen's top; the view's middle is
// (200, 400). `project` puts the point at a fixed y, and `unproject` names the
// view position it was asked about so the test can read what was asked.
const size = { width: 400, height: 800 };
const mapAt = (pointY: number): PointProjector => ({
  project: async () => [123, pointY],
  unproject: async ([x, y]) => [x, y],
});

describe("centreToClearSheet", () => {
  // Mutation: return the centre of the view without the lift (or ignore the
  // sheet's top) and the first case is red; drop the `lift <= 0` return and
  // the second and third cases pan a visible point.
  it("asks for the centre as far below the middle as the shared rule lifts", async () => {
    const lift = liftToClearPanel(700, 500);
    expect(lift).toBeGreaterThan(0);
    expect(await centreToClearSheet(mapAt(700), [1, 2], 500, 0, size)).toEqual([
      200,
      400 + lift,
    ]);
  });

  it("leaves a point above the sheet alone", async () => {
    expect(
      await centreToClearSheet(mapAt(300), [1, 2], 500, 0, size),
    ).toBeNull();
  });

  it("leaves a point alone when the sheet fills the map", async () => {
    expect(await centreToClearSheet(mapAt(5), [1, 2], 0, 0, size)).toBeNull();
  });

  // Mutation: compare the view's own y to the screen's sheet top (skip
  // `mapTop`) and this case moves a point that is in view.
  it("reads the sheet's top in screen pixels, below a map that starts lower", async () => {
    // The map starts 100 dp down: its y 300 is screen y 400, above a sheet at 500.
    expect(
      await centreToClearSheet(mapAt(300), [1, 2], 500, 100, size),
    ).toBeNull();
    // y 500 is screen y 600, behind it.
    expect(
      await centreToClearSheet(mapAt(500), [1, 2], 500, 100, size),
    ).not.toBeNull();
  });
});
