import { PbfWriter } from "pbf";
import { zxyToTileId, type Source } from "pmtiles";
import { describe, expect, it } from "vitest";

import { NSW_REGION, type Region } from "./regions.js";
import { SIM_NZ, SIM_UTAH, SIM_WORLD } from "./simRegions.js";
import { fetchSnapLines, SNAP_TILE_ZOOM, snapArchiveFor } from "./snapTiles.js";

const two = [NSW_REGION, SIM_NZ];

describe("snapArchiveFor", () => {
  // Mutation: return the first region's archive whatever the segment, and a
  // segment in New Zealand snaps to NSW's archive, which holds no ways there.
  it("is the archive of the region the segment is in", () => {
    expect(snapArchiveFor([150.3, -33.7], [150.31, -33.71], two)).toBe(
      NSW_REGION.vector,
    );
    expect(snapArchiveFor([169.25, -44.06], [169.26, -44.05], two)).toBe(
      SIM_NZ.vector,
    );
  });

  // Mutation: read the box only as given in `regionTouchesBox` (set `first` and
  // `last` to 0) and the centre unwrapped in `regionInView`, and a segment
  // drawn on a map panned a turn round the world finds no region. Either
  // change alone stays green: `regionsTouching` answers.
  it("reads a segment drawn a turn past the antimeridian where it is on the globe", () => {
    const [lon, lat] = SIM_NZ.view.center;
    expect(snapArchiveFor([lon + 360, lat], [lon + 360.01, lat], two)).toBe(
      SIM_NZ.vector,
    );
  });

  // Mutation: fall back to any declared archive, and snapping outside every
  // region reads an archive that has nothing there.
  it("is none where no region is, unless a world archive is declared", () => {
    expect(snapArchiveFor([160, -40], [160.01, -40], two)).toBeNull();
    expect(snapArchiveFor([160, -40], [160.01, -40], two, SIM_WORLD)).toBe(
      SIM_WORLD.vector,
    );
  });

  // Mutation: fall back to the first declared archive when the region in view
  // has none, and a region with no vector extract snaps to NSW's.
  it("is none where the region in view declares no vector archive", () => {
    const bare: Region = { ...SIM_UTAH, vector: null };
    const [lon, lat] = bare.view.center;
    expect(snapArchiveFor([lon, lat], [lon + 0.01, lat], [bare])).toBeNull();
  });

  // Mutation: drop the `maxzoom` test, and an archive that stops at z12 is
  // asked for z15 tiles it does not hold, which reads as "no ways here".
  it("is none where the archive stops short of the zoom snapping reads", () => {
    const shallow: Region = {
      ...SIM_NZ,
      vector: {
        archivePath: "master/basemap/shallow.pmtiles",
        maxzoom: SNAP_TILE_ZOOM - 1,
        licence: "odbl",
      },
    };
    const [lon, lat] = shallow.view.center;
    expect(snapArchiveFor([lon, lat], [lon + 0.01, lat], [shallow])).toBeNull();
  });
});

/** An arbitrary z15 tile (about lon 160.58, lat -36.88), with one path across it. */
const TILE = { x: 31_000, y: 20_000 };

/** An uncompressed one-tile MVT: a "roads" layer with one `path` line. */
function pathTile(): Uint8Array {
  const zig = (n: number) => (n << 1) ^ (n >> 31);
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_, layer) => {
      layer.writeStringField(1, "roads");
      layer.writeMessage(
        2,
        (__, feature) => {
          feature.writePackedVarint(2, [0, 0]);
          feature.writeVarintField(3, 2);
          feature.writePackedVarint(4, [
            9,
            zig(100),
            zig(100),
            10,
            zig(3000),
            0,
          ]);
        },
        null,
      );
      layer.writeStringField(3, "kind");
      layer.writeMessage(
        4,
        (__, value) => value.writeStringField(1, "path"),
        null,
      );
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return tile.finish();
}

/** A one-tile PMTiles v3 archive, uncompressed, as a pmtiles `Source`. */
function archiveOf(
  key: string,
  tile: Uint8Array,
  failFirst = 0,
): Source & {
  calls: number;
} {
  const dir = new PbfWriter();
  dir.writeVarint(1);
  dir.writeVarint(zxyToTileId(SNAP_TILE_ZOOM, TILE.x, TILE.y));
  dir.writeVarint(1);
  dir.writeVarint(tile.length);
  dir.writeVarint(1);
  const directory = dir.finish();
  const bytes = new Uint8Array(127 + directory.length + tile.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 3]);
  view.setUint32(8, 127, true);
  view.setUint32(16, directory.length, true);
  view.setUint32(56, 127 + directory.length, true);
  view.setUint32(64, tile.length, true);
  bytes.set([1, 1, 1, 1, SNAP_TILE_ZOOM, SNAP_TILE_ZOOM], 96);
  bytes.set(directory, 127);
  bytes.set(tile, 127 + directory.length);
  const source = {
    calls: 0,
    getKey: () => key,
    getBytes: async (offset: number, length: number) => {
      if (source.calls++ < failFirst) throw new Error("network down");
      return { data: bytes.slice(offset, offset + length).buffer };
    },
  };
  return source;
}

// Real coordinates of the test tile's middle.
const mid = (): [number, number] => {
  const n = 2 ** SNAP_TILE_ZOOM;
  const lon = ((TILE.x + 0.5) / n) * 360 - 180;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TILE.y + 0.5)) / n))) * 180) /
    Math.PI;
  return [lon, lat];
};

describe("fetchSnapLines", () => {
  it("reads a way out of the archive", async () => {
    const [lon, lat] = mid();
    const lines = await fetchSnapLines(
      archiveOf("ok", pathTile()),
      "trails",
      [lon, lat],
      [lon + 0.0005, lat],
    );
    expect(lines).toHaveLength(1);
  });

  // Mutation: keep the PMTiles object after a failed read (drop the
  // `archives.delete` in `fetchSnapLines`), and its cache keeps the rejected
  // header promise, so every later snap throws with no request and draws
  // straight until the app restarts.
  it("reads again after a read failed, rather than staying broken", async () => {
    const [lon, lat] = mid();
    const source = archiveOf("flaky", pathTile(), 1);
    const snap = () =>
      fetchSnapLines(source, "trails", [lon, lat], [lon + 0.0005, lat]);
    expect(await snap()).toEqual([]);
    const callsAfterFailure = source.calls;
    expect(await snap()).toHaveLength(1);
    expect(source.calls).toBeGreaterThan(callsAfterFailure);
  });
});
