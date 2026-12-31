// The map screen's and the Terrain group's wiring of the world's contours,
// read as text: neither has a render test, and the resolver's tests can't see
// a line here dropped.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

describe("the world's contours on the map", () => {
  // Mutation: credit `contoursResolved` alone, and the world's lines are drawn
  // with no credit.
  it("are credited beside the region's", () => {
    expect(read("MapScreen.tsx")).toMatch(
      /contours: \[\.\.\.worldContoursResolved, \.\.\.contoursResolved\],/,
    );
  });

  // Mutations: drop `worldContoursResolved` from `contourSources`, give its
  // lines the region's spec, or list the layers or draw them from
  // `contoursResolved` alone.
  it("are drawn by the world's spec, with the region's", () => {
    const source = read("TerrainGroup.tsx");
    expect(source).toMatch(
      /\.\.\.group\.worldContoursResolved\.map\(\(r\) => \(\{\s*r,\s*spec: WORLD\.contourSpec,/,
    );
    // Its definition, the layer ids and the layers.
    expect(source.match(/contourSources\b/g)).toHaveLength(3);
  });
});
