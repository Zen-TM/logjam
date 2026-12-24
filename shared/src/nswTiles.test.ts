import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader, PbfWriter } from "pbf";
import { describe, expect, it } from "vitest";

import {
  cutTile,
  isNswTileMissing,
  NSW_MISSING_TILE_BODY,
  nswTileSource,
  parseNswTileIndex,
} from "./nswTiles";

// z1: NW splits again, NE is a tile with no children, SW is nothing, SE is a
// tile whose only child is its own SE.
const INDEX = { index: [[1, 0, 0, 0], 1, 0, [0, 0, 0, 1]] };

describe("the NSW tile index", () => {
  const index = parseNswTileIndex(INDEX);

  // Mutation: read the children as [NW, SW, NE, SE] (swap the bits), accept a
  // walk that meets a number early, or count a final 0 as a tile.
  it("says which tiles exist", () => {
    const held = (z: number) =>
      [...Array(4 ** z).keys()]
        .map((i) => [i % 2 ** z, Math.floor(i / 2 ** z)] as const)
        .filter(([x, y]) => index.has(z, x, y));
    expect(held(0)).toEqual([[0, 0]]);
    expect(held(1)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(held(2)).toEqual([
      [0, 0],
      [3, 3],
    ]);
    expect(held(3)).toEqual([]);
  });

  // Mutation: check only the root, and a subtree pointer (2) reads as a tile.
  it("refuses an answer that is not an index, or a node it does not know", () => {
    expect(() => parseNswTileIndex({ error: "x" })).toThrow();
    for (const node of [2, [1, 0, 0], null])
      expect(() =>
        parseNswTileIndex({ index: [1, [0, node, 0, 0], 0, 0] }),
      ).toThrow();
  });

  // Mutation: stop at the parent, or lose the offset's low bits.
  it("names the deepest ancestor to read for a missing tile", () => {
    expect(nswTileSource(index, 2, 0, 0)).toEqual({
      z: 2,
      x: 0,
      y: 0,
      dz: 0,
      dx: 0,
      dy: 0,
    });
    expect(nswTileSource(index, 4, 13, 2)).toEqual({
      z: 1,
      x: 1,
      y: 0,
      dz: 3,
      dx: 5,
      dy: 2,
    });
    expect(
      nswTileSource(parseNswTileIndex({ index: [0, 0, 0, 0] }), 1, 0, 0),
    ).toEqual({ z: 0, x: 0, y: 0, dz: 1, dx: 0, dy: 0 });
  });
});

describe("a missing tile's answer", () => {
  // Mutation: take every 500 as missing, and an outage is never reported.
  it("is a 204, or the one 500 the server answers for a tile it lacks", () => {
    expect(isNswTileMissing(204, "")).toBe(true);
    expect(isNswTileMissing(500, NSW_MISSING_TILE_BODY)).toBe(true);
    expect(isNswTileMissing(500, "Internal Server Error")).toBe(false);
    expect(isNswTileMissing(503, "")).toBe(false);
    expect(isNswTileMissing(200, "")).toBe(false);
  });
});

/** NSW's own, so that a child's share of it stays at or over 4096. */
const EXTENT = 131072;
type Ring = [number, number][];

/** One feature per geometry type, each a list of parts in parent coordinates. */
function parentTile(
  features: { type: 1 | 2 | 3; parts: Ring[] }[],
  extent = EXTENT,
) {
  const zig = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_, layer) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, "things");
      for (const [i, { type, parts }] of features.entries())
        layer.writeMessage(
          2,
          (__, feature) => {
            const commands: number[] = [];
            let x = 0;
            let y = 0;
            const to = ([px, py]: [number, number]) => {
              commands.push(zig(px - x), zig(py - y));
              [x, y] = [px, py];
            };
            if (type === 1) {
              const points = parts.flat();
              commands.push((points.length << 3) | 1);
              points.forEach(to);
            } else
              for (const [first, ...rest] of parts) {
                commands.push((1 << 3) | 1);
                to(first!);
                commands.push((rest.length << 3) | 2);
                rest.forEach(to);
                if (type === 3) commands.push(15);
              }
            feature.writeVarintField(1, i + 1);
            feature.writePackedVarint(2, [0, i, 1, features.length]);
            feature.writeVarintField(3, type);
            feature.writePackedVarint(4, commands);
          },
          null,
        );
      layer.writeStringField(3, "name");
      layer.writeStringField(3, "_symbol");
      for (let i = 0; i < features.length; i++)
        layer.writeMessage(4, (__, v) => v.writeStringField(1, `f${i}`), null);
      layer.writeMessage(4, (__, v) => v.writeVarintField(5, 7), null);
      layer.writeVarintField(5, extent);
    },
    null,
  );
  return tile.finish();
}

function read(bytes: Uint8Array) {
  const layer = new VectorTile(new PbfReader(bytes)).layers.things;
  return {
    extent: layer?.extent,
    features: Array.from({ length: layer?.length ?? 0 }, (_, i) => {
      const f = layer!.feature(i);
      return {
        id: f.id,
        type: f.type,
        properties: f.properties,
        parts: f.loadGeometry().map((r) => r.map((p) => [p.x, p.y])),
      };
    }),
  };
}

describe("cutTile", () => {
  for (const dz of [1, 2, 3]) {
    // The child in the last column and second row, so x and y differ.
    const size = EXTENT / 2 ** dz;
    const [dx, dy] = [2 ** dz - 1, 1];
    const at = (x: number, y: number): [number, number] => [
      dx * size + x,
      dy * size + y,
    ];
    const square = (a: number, b: number): Ring => [
      at(a, a),
      at(b, a),
      at(b, b),
      at(a, b),
    ];
    const cut = read(
      cutTile(
        parentTile([
          // Inside, on the far edge (the next tile's), and another child's.
          { type: 1, parts: [[at(10, 20), at(size, 0), at(-size, 5)]] },
          {
            type: 2,
            parts: [
              [at(1, 2), at(30, 40), at(5, 60)],
              [at(7, 7), at(9, 9)],
              [at(-size, -size), at(-size + 1, -size)],
            ],
          },
          // A polygon with a hole, then one wholly in another child.
          { type: 3, parts: [square(10, 90), square(20, 30).reverse()] },
          { type: 3, parts: [square(-size, -size / 2)] },
          { type: 2, parts: [[at(-EXTENT, 100), at(EXTENT, 100)]] },
        ]),
        dz,
        dx,
        dy,
      ),
    );

    // Mutation: swap dx and dy, keep the parent's extent, or keep every
    // point, so that each child labels its neighbours'.
    it(`shifts and shrinks to the child (dz ${dz})`, () => {
      expect(cut.extent).toBe(size);
      const [points, lines, polygon] = cut.features;
      expect(points).toEqual({
        id: 1,
        type: 1,
        properties: { name: "f0", _symbol: 7 },
        parts: [[[10, 20]]],
      });
      expect(lines!.parts).toEqual([
        [
          [1, 2],
          [30, 40],
          [5, 60],
        ],
        [
          [7, 7],
          [9, 9],
        ],
      ]);
      expect(polygon!.parts).toEqual(
        [square(10, 90), square(20, 30).reverse()].map((ring) =>
          [...ring, ring[0]!].map(([x, y]) => [x - dx * size, y - dy * size]),
        ),
      );
    });

    // Mutation: drop the clip, and a line reaches past what MapLibre Native's
    // 16-bit coordinates hold (four tile widths).
    it(`clips to the child and a margin (dz ${dz})`, () => {
      expect(cut.features.map((f) => f.id)).toEqual([1, 2, 3, 5]);
      expect(cut.features[3]!.parts).toEqual([
        [
          [-size / 16, 100],
          [size + size / 16, 100],
        ],
      ]);
    });
  }

  // Mutation: drop either axis from the line's clip, or an edge of the box from
  // the polygon's.
  it("cuts a polygon on x and y, and a line on y", () => {
    const cut = read(
      cutTile(
        parentTile(
          [
            // Over the child's top left and bottom right corners' edges.
            {
              type: 3,
              parts: [
                [
                  [-1000, -1000],
                  [2000, -1000],
                  [2000, 2000],
                  [-1000, 2000],
                ],
              ],
            },
            {
              type: 3,
              parts: [
                [
                  [2000, 2000],
                  [6000, 2000],
                  [6000, 6000],
                  [2000, 6000],
                ],
              ],
            },
            {
              type: 2,
              parts: [
                [
                  [200, -EXTENT],
                  [200, EXTENT],
                ],
              ],
            },
          ],
          8192,
        ),
        1,
        0,
        0,
      ),
    );
    // Rings start wherever the clip left them.
    expect(cut.features.map((f) => f.parts)).toEqual([
      [
        [
          [2000, -256],
          [2000, 2000],
          [-256, 2000],
          [-256, -256],
          [2000, -256],
        ],
      ],
      [
        [
          [2000, 2000],
          [4352, 2000],
          [4352, 4352],
          [2000, 4352],
          [2000, 2000],
        ],
      ],
      [
        [
          [200, -256],
          [200, 4352],
        ],
      ],
    ]);
  });

  // Mutation: keep the divided extent (dz 13 of 4096 is half a unit), or scale
  // the coordinates without the offset.
  it("scales a fine child up to an extent of 4096", () => {
    // Child (3, 1) at dz 13 starts at (1.5, 0.5) of the parent's grid.
    const cut = read(
      cutTile(
        parentTile(
          [
            {
              type: 2,
              parts: [
                [
                  [0, 1],
                  [4, 1],
                ],
              ],
            },
          ],
          4096,
        ),
        13,
        3,
        1,
      ),
    );
    expect(cut.extent).toBe(4096);
    expect(cut.features[0]!.parts).toEqual([
      [
        [-256, 4096],
        [4352, 4096],
      ],
    ]);
  });

  // Mutation: keep an edge's zero-length piece, a repeated point or a ring of
  // no area.
  it("leaves no degenerate geometry", () => {
    // Against the child's box [-256, 4352].
    const cut = read(
      cutTile(
        parentTile(
          [
            // Touches the corner only.
            {
              type: 2,
              parts: [
                [
                  [-456, -56],
                  [-56, -456],
                ],
              ],
            },
            // Stands on the left edge from outside.
            {
              type: 3,
              parts: [
                [
                  [-1000, 0],
                  [-256, 0],
                  [-256, 200],
                  [-1000, 200],
                ],
              ],
            },
            // A repeated point.
            {
              type: 2,
              parts: [
                [
                  [2, 2],
                  [2, 2],
                  [18, 18],
                ],
              ],
            },
            {
              type: 3,
              parts: [
                [
                  [0, 0],
                  [100, 0],
                  [100, 0],
                  [100, 100],
                ],
                // A hole keeps its winding.
                [
                  [40, 20],
                  [40, 40],
                  [60, 20],
                ],
              ],
            },
          ],
          8192,
        ),
        1,
        0,
        0,
      ),
    );
    expect(cut.features.map((f) => f.id)).toEqual([3, 4]);
    expect(cut.features.map((f) => f.parts)).toEqual([
      [
        [
          [2, 2],
          [18, 18],
        ],
      ],
      [
        [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 0],
        ],
        [
          [40, 20],
          [40, 40],
          [60, 20],
          [40, 20],
        ],
      ],
    ]);
  });
});
