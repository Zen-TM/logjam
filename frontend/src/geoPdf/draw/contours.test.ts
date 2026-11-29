// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  computeTileToMapTransform,
  NSW_REGION,
  SIM_UTAH,
  VECTOR_STYLE_DEFAULTS,
  type ContourSpec,
} from "@logjam/shared";
import { PbfWriter } from "pbf";
import { buildContours } from "./contours";

const data = readFileSync(
  new URL("../__fixtures__/sample.mvt", import.meta.url),
);
// Made-up: two z14 tiles side by side.
const t = computeTileToMapTransform(14, -29.9, -30.1, 150.1, 149.9, 800, 800);
const tile = (x: number, y: number) => ({ source: "statewide", x, y, data });

describe("buildContours", () => {
  // Mutation: place labels in the order tiles are handed in, as the server
  // did (its order followed whichever fetch finished first).
  it("places the same labels whatever order the tiles arrive in", () => {
    const a = tile(t.minTileX, t.minTileY);
    const b = tile(t.minTileX + 1, t.minTileY);
    // Close enough that one label's 450 px spacing blocks the other.
    const forward = buildContours(
      [a, b],
      t,
      15,
      1,
      VECTOR_STYLE_DEFAULTS,
      NSW_REGION.contourSpec,
    );
    const backward = buildContours(
      [b, a],
      t,
      15,
      1,
      VECTOR_STYLE_DEFAULTS,
      NSW_REGION.contourSpec,
    );
    expect(forward.labels.length).toBeGreaterThan(0);
    expect(backward.labels).toEqual(forward.labels);
    expect(backward.lines).toEqual(forward.lines);
  });

  it("draws no minor lines or labels below z14, only majors", () => {
    const low = buildContours(
      [tile(t.minTileX, t.minTileY)],
      t,
      13,
      1,
      VECTOR_STYLE_DEFAULTS,
      NSW_REGION.contourSpec,
    );
    expect(low.labels).toEqual([]);
  });
});

/**
 * A made-up z14 tile with one straight line for each height in `elevs`, as the
 * contour archive's tiles carry them: a `contours` layer, `elev` on each.
 */
function contourTile(elevs: number[]): Uint8Array {
  const zig = (v: number) => (v << 1) ^ (v >> 31);
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_o, layer) => {
      layer.writeStringField(1, "contours");
      elevs.forEach((_, i) =>
        layer.writeMessage(
          2,
          (index: number, pbf) => {
            pbf.writePackedVarint(2, [0, index]);
            pbf.writeVarintField(3, 2);
            const y = 400 + index * 400;
            pbf.writePackedVarint(4, [
              (1 << 3) | 1,
              zig(100),
              zig(y),
              (1 << 3) | 2,
              zig(3800),
              zig(0),
            ]);
          },
          i,
        ),
      );
      layer.writeStringField(3, "elev");
      for (const e of elevs)
        layer.writeMessage(
          4,
          (v: number, pbf) => pbf.writeVarintField(5, v),
          e,
        );
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return tile.finish();
}

describe("buildContours reads the region's spec", () => {
  const draw = (elevs: number[], spec: ContourSpec) =>
    buildContours(
      [
        {
          source: "statewide",
          x: t.minTileX,
          y: t.minTileY,
          data: contourTile(elevs),
        },
      ],
      t,
      15,
      1,
      VECTOR_STYLE_DEFAULTS,
      spec,
    );

  // Mutation: test `elev % 50 === 0` in `buildContours` again: a foot region's
  // 1050 ft line is drawn major, and its 1000 ft one is major only by chance.
  it("draws a line major on a multiple of the spec's majorEvery", () => {
    const elevs = [1000, 1040, 1050, 1200];
    expect(draw(elevs, SIM_UTAH.contourSpec).lines.map((l) => l.major)).toEqual(
      [true, false, false, true],
    );
    expect(
      draw(elevs, NSW_REGION.contourSpec).lines.map((l) => l.major),
    ).toEqual([true, false, true, true]);
  });

  // Mutation: write the label with `formatFixedMetres` again: a foot region's
  // 1000 ft line reads "1000m" on the printed sheet.
  it("labels a line in the unit of its archive", () => {
    expect(
      draw([1000], SIM_UTAH.contourSpec).labels.map((l) => l.text),
    ).toEqual(["1000ft"]);
    expect(
      draw([1000], NSW_REGION.contourSpec).labels.map((l) => l.text),
    ).toEqual(["1000m"]);
  });
});
