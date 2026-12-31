import { PbfWriter } from "pbf";
import { zxyToTileId, type Source } from "pmtiles";
import { describe, expect, it } from "vitest";

import { isAreaNamesFile, NameRows, readAreaNames } from "./areaNames.js";
import { indexPlaceRegistry, searchPlaces } from "./placeRegistry.js";
import { NSW_REGION, type Region } from "./regions.js";

const Z = 15;
/** Two z15 tiles side by side in the Tasman Sea, made-up names on them. */
const X = 31_000;
const Y = 20_000;
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) * 180) / Math.PI;
const BOTH = [
  lonOf(X) + 1e-6,
  latOf(Y + 1) + 1e-6,
  lonOf(X + 2) - 1e-6,
  latOf(Y) - 1e-6,
] as const;

type Feature = [
  layer: string,
  properties: Record<string, string>,
  /** MVT polygon commands; a point in the middle of the tile without them. */
  polygon?: number[],
];

/** An MVT of the features. */
function tileOf(features: Feature[]): Uint8Array {
  const tile = new PbfWriter();
  for (const name of new Set(features.map(([layer]) => layer))) {
    const inLayer = features.filter(([layer]) => layer === name);
    // Each value its own entry: a feature's tags point at its key and value.
    const entries = inLayer.flatMap(([, properties]) =>
      Object.entries(properties),
    );
    tile.writeMessage(
      3,
      (_, layer) => {
        layer.writeStringField(1, name);
        let next = 0;
        for (const [, properties, polygon] of inLayer) {
          const tags = Object.keys(properties).flatMap(() => [next, next++]);
          layer.writeMessage(
            2,
            (__, feature) => {
              feature.writePackedVarint(2, tags);
              feature.writeVarintField(3, polygon ? 3 : 1);
              // MoveTo (2048, 2048).
              feature.writePackedVarint(4, polygon ?? [9, 4096, 4096]);
            },
            null,
          );
        }
        for (const [key] of entries) layer.writeStringField(3, key);
        for (const [, value] of entries) {
          layer.writeMessage(4, (__, v) => v.writeStringField(1, value), null);
        }
        layer.writeVarintField(5, 4096);
        layer.writeVarintField(15, 2);
      },
      null,
    );
  }
  return tile.finish();
}

/** A PMTiles v3 archive of the two tiles, uncompressed. */
function archiveOf(west: Feature[], east: Feature[]): Source {
  const tiles = [
    { id: zxyToTileId(Z, X, Y), bytes: tileOf(west) },
    { id: zxyToTileId(Z, X + 1, Y), bytes: tileOf(east) },
  ].sort((a, b) => a.id - b.id);
  const dir = new PbfWriter();
  dir.writeVarint(tiles.length);
  tiles.forEach((t, i) => dir.writeVarint(t.id - (tiles[i - 1]?.id ?? 0)));
  for (const _ of tiles) dir.writeVarint(1);
  for (const t of tiles) dir.writeVarint(t.bytes.length);
  tiles.forEach((_, i) => dir.writeVarint(i === 0 ? 1 : 0));
  const directory = dir.finish();
  const data = tiles.flatMap((t) => [...t.bytes]);
  const bytes = new Uint8Array(127 + directory.length + data.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 3]);
  view.setUint32(8, 127, true);
  view.setUint32(16, directory.length, true);
  view.setUint32(56, 127 + directory.length, true);
  view.setUint32(64, data.length, true);
  bytes.set([1, 1, 1, 1, Z, Z], 96);
  bytes.set(directory, 127);
  bytes.set(data, 127 + directory.length);
  return {
    getKey: () => "made-up",
    getBytes: async (offset, length) => ({
      data: bytes.slice(offset, offset + length).buffer,
    }),
  };
}

const creek: Feature = ["water", { name: "Invented Creek", kind: "stream" }];
const WEST: Feature[] = [
  creek,
  ["places", { name: "Madeupville", kind: "locality", kind_detail: "village" }],
  ["pois", { name: "Mount Pretend", kind: "peak" }],
  ["pois", { name: "Madeupville", kind: "bus_stop" }],
  ["earth", { kind: "earth" }],
];
const EAST: Feature[] = [
  creek,
  ["roads", { name: "Nowhere Road", kind: "path", kind_detail: "track" }],
  ["pois", { name: "Fiction Lookout", kind: "viewpoint;attraction" }],
  ["water", { name: "Imagined Pool", kind: "water", kind_detail: "lake" }],
  ["pois", { name: "Imagined Pool", kind: "water" }],
];

const now = () => Promise.resolve();

/** A region with a registry, its border running east to `x` (in tiles). */
const regionTo = (x: number) =>
  ({
    ...NSW_REGION,
    borders: [
      [
        [lonOf(X) - 0.001, latOf(Y + 1) - 0.001],
        [lonOf(x), latOf(Y + 1) - 0.001],
        [lonOf(x), latOf(Y) + 0.001],
        [lonOf(X) - 0.001, latOf(Y) + 0.001],
      ],
    ],
  }) as unknown as Region;
/** The western tile and a sliver of the eastern, short of its names. */
const WESTERN = regionTo(X + 1.1);

describe("readAreaNames", () => {
  // Mutation: drop the merge in `NameRows.add` (always push), and the creek
  // and the pool are listed twice.
  it("reads every layer's names once, in the registry's shape", async () => {
    const file = (await readAreaNames(archiveOf(WEST, EAST), BOTH, now, []))!;
    expect(isAreaNamesFile(file)).toBe(true);
    expect(
      file.names.map((name, i) => `${name} ${file.kinds[file.kind[i]]}`).sort(),
    ).toEqual([
      "Fiction Lookout tourism=viewpoint",
      "Imagined Pool water=lake",
      "Invented Creek waterway=stream",
      "Madeupville place=village",
      "Mount Pretend natural=peak",
      "Nowhere Road highway=track",
    ]);
    const [hit] = searchPlaces(indexPlaceRegistry(file), "invented", 5);
    expect(hit).toMatchObject({
      name: "Invented Creek",
      kind: "Creek",
      near: "Madeupville",
    });
    expect(hit.lat).toBeGreaterThan(latOf(Y + 1));
    expect(hit.lat).toBeLessThan(latOf(Y));
  });

  // Mutation: drop `covered(point[0], point[1])` in `readAreaNames`, and a
  // tile across a border brings the registry's side of it in.
  it("keeps only names no registry covers, and is null when one covers all", async () => {
    const read = (
      bbox: typeof BOTH | readonly [number, number, number, number],
      region: Region,
    ) => readAreaNames(archiveOf(WEST, EAST), bbox, now, [region]);
    const file = await read(BOTH, WESTERN);
    expect(file!.names).not.toContain("Mount Pretend");
    expect(file!.names).toContain("Nowhere Road");
    // Past the eastern names, short of the tile's corner.
    expect((await read(BOTH, regionTo(X + 1.75)))!.names).toEqual([]);
    const west = [BOTH[0], BOTH[1], lonOf(X + 1) - 1e-6, BOTH[3]] as const;
    expect(await read(west, WESTERN)).toBeNull();
  });

  // Mutation: read `coordinates[0][0]` in `pointOn` without the `?.`.
  it("skips a polygon whose rings have no area, and keeps the other names", async () => {
    // Two rings of three points in a line each: the decoder drops both.
    const flat = [9, 20, 20, 18, 2, 0, 2, 0, 15, 9, 2, 2, 18, 2, 0, 2, 0, 15];
    const file = await readAreaNames(
      archiveOf(
        [
          ["water", { name: "Flat Tarn", kind: "lake" }, flat],
          ["places", { name: "Tasman Hut", kind: "locality" }],
        ],
        [],
      ),
      BOTH,
      async () => {},
      [],
    );
    expect(file?.names).toEqual(["Tasman Hut"]);
  });

  // Mutation: swallow `pause`'s rejection, and a wipe cannot stop a build.
  it("stops where pause rejects", async () => {
    let calls = 0;
    await expect(
      readAreaNames(
        archiveOf(WEST, EAST),
        BOTH,
        () => (calls++ === 0 ? Promise.reject(new Error("stopped")) : now()),
        [],
      ),
    ).rejects.toThrow("stopped");
  });
});

describe("NameRows", () => {
  // Mutation: drop `!POINT_KINDS.has(kind)` in `add`, and the trailhead is
  // taken for a piece of its track and the falls for a piece of their creek.
  it("keeps a place on a line apart from it, and a lake's label with it", async () => {
    const rows = new NameRows();
    rows.add("Invented Track", "highway=track", 160, -37);
    rows.add("Invented Track", "highway=trailhead", 160, -37);
    rows.add("Invented Creek", "waterway=stream", 160, -37);
    rows.add("Invented Creek", "waterway=waterfall", 160, -37);
    rows.add("Imagined Pool", "water=lake", 160, -37);
    rows.add("Imagined Pool", "water=water", 160, -37);
    const combined = new NameRows();
    combined.addFile(await rows.file(now));
    expect(combined.size).toBe(5);
  });

  // Mutation: drop the MERGE_GAP_DEG test in `add`, and two creeks of a name
  // in different places become one.
  it("keeps namesakes further apart than the gap", async () => {
    const rows = new NameRows();
    rows.add("Invented Creek", "waterway=stream", 160, -37);
    rows.add("Invented Creek", "waterway=river", 160.04, -37);
    rows.add("Invented Creek", "waterway=stream", 160.5, -37);
    const combined = new NameRows();
    combined.addFile(await rows.file(now));
    combined.addFile(await rows.file(now));
    expect(combined.size).toBe(2);
  });
});
