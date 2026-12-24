import { describe, expect, it } from "vitest";
import { glyphsAlong, mergeLines, offsetLine, wrapText } from "./symbols";

const line = (...xy: number[]) => new Float64Array(xy);

// Mutation: drop the reversal or the turn test in `glyphsAlong`, the sign of
// `offsetLine`'s normal, either end test in `mergeLines`, or the width test in
// `wrapText`.
describe("symbol layout", () => {
  it("letters a westward line left to right, above or below as asked", () => {
    const glyphs = glyphsAlong(
      line(100, 0, 0, 0),
      ["a", "b"],
      [10, 10],
      50,
      -5,
    )!;
    expect(glyphs.map((g) => [Math.round(g.x), g.y, g.angle])).toEqual([
      [45, -5, 0],
      [55, -5, 0],
    ]);
  });

  it("refuses a name that would turn a sharp corner", () => {
    expect(
      glyphsAlong(
        line(0, 0, 50, 0, 50, 50),
        ["a", "b", "c"],
        [10, 10, 10],
        50,
        0,
      ),
    ).toBeNull();
  });

  it("offsets to the right of the line's direction", () => {
    expect([...offsetLine(line(0, 0, 10, 0), 2)]).toEqual([0, 2, 10, 2]);
  });

  it("joins lines that meet, whichever comes first", () => {
    expect(
      mergeLines([line(10, 0, 20, 0), line(0, 0, 10, 0), line(0, 9, 5, 9)]).map(
        (l) => [...l],
      ),
    ).toEqual([
      [0, 0, 10, 0, 20, 0],
      [0, 9, 5, 9],
    ]);
  });

  it("wraps a point's label at the width, never inside a word", () => {
    expect(wrapText("Madeup Long Gully", 11, (l) => l.length)).toEqual([
      "Madeup Long",
      "Gully",
    ]);
  });
});
