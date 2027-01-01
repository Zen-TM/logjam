// The wiring of the world's contours into the map, read as text: no render
// test covers it, and `terrainEntries.test.ts` sees only the entries.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

describe("the world's contours on the map", () => {
  // Mutation: hand the map `entries[key]` alone, and the world's lines beside a
  // region are never added.
  it("are handed to the map with the region's", () => {
    expect(read("../App.tsx")).toMatch(
      /\[entries\[key\]\.beside, entries\[key\]\]/,
    );
  });

  // Mutation: read every contour entry by `contourSpecOf(region)`, and the
  // world's metres are labelled and weighted as a region in feet.
  it("are styled by their own spec", () => {
    expect(read("Map.tsx")).toMatch(
      /const spec = contourSpec \?\? contourSpecOf\(region\);/,
    );
    expect(read("Map.tsx")).toMatch(/^\s+contourSpec,$/m);
  });
});
