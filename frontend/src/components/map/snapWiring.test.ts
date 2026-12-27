// Logjam Web's snap wiring in Map.tsx, read as text: the map has no render test.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

describe("the draw tool's snap wiring", () => {
  // Mutation: strip the run's ends again (`slice(1, -1)`) or skip a short run:
  // the ends are where the taps meet the way, so stripping them leaves a
  // straight way undrawn and a bend cut diagonally.
  it("applies the snapped run whole", () => {
    const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");
    expect(source).toMatch(
      /if \(between\) onDrawSnapRef\.current\(from, to, between\);/,
    );
    expect(source).not.toMatch(/between\.slice\(/);
  });
});
