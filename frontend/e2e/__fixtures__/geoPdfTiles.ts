// Made-up map data for the GeoPDF renderer's e2e: base tiles as PNG, and
// PMTiles archives (heights and slope as terrarium PNG, contours as vector
// tiles) around a generic point, built here so no network or archive is
// needed. Nothing is a real place or a user's data.
import { deflateSync, crc32 } from "node:zlib";
import { NSW_REGION } from "@logjam/shared";
import { PbfWriter } from "pbf";
import { zxyToTileId } from "pmtiles";

/** An obviously generic point, inside the NSW coverage the renderer expects. */
export const CENTRE = { lat: -30, lon: 150 };

const lon2x = (lon: number, z: number) =>
  Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z,
  );
};

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(
    crc32(out.subarray(4, 8 + data.length)) >>> 0,
    8 + data.length,
  );
  return out;
}

/** A 256 x 256 RGBA PNG, every pixel from `pixel(i, j)`. */
export function png(
  pixel: (i: number, j: number) => [number, number, number, number],
) {
  const raw = Buffer.alloc(256 * (1 + 256 * 4));
  for (let j = 0; j < 256; j++) {
    const row = j * (1 + 256 * 4);
    for (let i = 0; i < 256; i++) {
      const [r, g, b, a] = pixel(i, j);
      raw.set([r, g, b, a], row + 1 + i * 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(256, 0);
  header.writeUInt32BE(256, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A base-layer tile: smooth colour waves in global pixel coordinates, so
 *  neighbours join and a scaling or offset fault shows as a shifted wave, while
 *  a one-level sampling difference stays one level (a hard edge would turn it
 *  into a large one). */
export function baseTilePng(z: number, x: number, y: number) {
  const wave = (g: number, period: number, phase: number) =>
    128 + 90 * Math.sin(g / period + phase);
  return png((i, j) => {
    const gx = x * 256 + i;
    const gy = y * 256 + j;
    return [
      wave(gx + gy, 41 * 2 ** (z - 16), 0),
      wave(gx - gy, 67 * 2 ** (z - 16), 2),
      wave(gy, 29 * 2 ** (z - 16), 4),
      255,
    ];
  });
}

// The made-up ground, in z15 pixel coordinates: hills with a steady tilt.
const SIZE_M = 4.1; // metres a z15 pixel spans, about
const height = (gx: number, gy: number) =>
  1500 +
  900 * Math.sin(gx / 230) * Math.cos(gy / 190) +
  300 * Math.sin((gx + gy) / 70);
const gradient = (gx: number, gy: number) => {
  const dx =
    (900 / 230) * Math.cos(gx / 230) * Math.cos(gy / 190) +
    (300 / 70) * Math.cos((gx + gy) / 70);
  const dy =
    (-900 / 190) * Math.sin(gx / 230) * Math.sin(gy / 190) +
    (300 / 70) * Math.cos((gx + gy) / 70);
  return Math.hypot(dx, dy);
};

/** Terrarium encoding: (R * 256 + G + B / 256) - 32768. */
const terrarium = (metres: number): [number, number, number, number] => {
  const v = metres + 32768;
  const whole = Math.floor(v);
  return [whole >> 8, whole & 255, Math.floor((v - whole) * 256), 255];
};

export const heightsPng = (x: number, y: number) =>
  png((i, j) => terrarium(height(x * 256 + i, y * 256 + j)));

/** Slope in whole degrees, as the statewide slope archive holds it (ADR 0039). */
export const slopePng = (x: number, y: number) =>
  png((i, j) =>
    terrarium(
      Math.min(
        89,
        Math.round(
          (Math.atan(gradient(x * 256 + i, y * 256 + j) / SIZE_M) * 180) /
            Math.PI,
        ),
      ),
    ),
  );

/** Land as squares a little wider than their tile, as a real tile's buffer is,
 *  of two classes in a checkerboard: a seam or a doubled tint shows at once. */
export function landMvt(x: number, y: number): Buffer {
  const zig = (v: number) => (v << 1) ^ (v >> 31);
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_o, layer) => {
      layer.writeStringField(1, NSW_REGION.terrain.land.sourceLayer);
      // One shape past the tile's edges, and one whose border crosses the lakes
      // of `basemapMvt` (a lake spans 900 to 2200 of a tile a zoom deeper).
      for (const [lo, side] of [
        [-80, 4256],
        [800, 2496],
      ] as const)
        layer.writeMessage(
          2,
          (_f, pbf) => {
            pbf.writePackedVarint(2, [0, 0]);
            pbf.writeVarintField(3, 3);
            pbf.writePackedVarint(4, [
              (1 << 3) | 1,
              zig(lo),
              zig(lo),
              (3 << 3) | 2,
              zig(side),
              zig(0),
              zig(0),
              zig(side),
              zig(-side),
              zig(0),
              (1 << 3) | 7,
            ]);
          },
          null,
        );
      layer.writeStringField(3, NSW_REGION.terrain.land.classProperty);
      layer.writeMessage(
        4,
        (_v, pbf) =>
          pbf.writeStringField(
            1,
            NSW_REGION.terrain.land.classes[(x + y) % 2 ? 0 : 1]!.source,
          ),
        null,
      );
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return Buffer.from(tile.finish());
}

/** Contours as rings round the centre of z14 tile space: a vector tile with a
 *  `contours` layer, features carrying `elev`. */
export function contoursMvt(z: number, x: number, y: number): Buffer {
  const EXTENT = 4096;
  const cx = (lon2x(CENTRE.lon, z) + 0.5) * EXTENT;
  const cy = (lat2y(CENTRE.lat, z) + 0.5) * EXTENT;
  const elevs: number[] = [];
  for (let e = 650; e <= 1000; e += 10) elevs.push(e);
  const features = elevs.flatMap((elev) => {
    const r = (elev - 600) * 18;
    // Runs of the ring that lie in this tile, with a margin.
    const runs: [number, number][][] = [];
    let run: [number, number][] = [];
    for (let a = 0; a <= 360; a++) {
      const t = (a * Math.PI) / 180;
      const px = Math.round(cx + r * Math.cos(t) - x * EXTENT);
      const py = Math.round(cy + r * 0.8 * Math.sin(t) - y * EXTENT);
      const inside =
        px > -300 && px < EXTENT + 300 && py > -300 && py < EXTENT + 300;
      if (inside) run.push([px, py]);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    }
    if (run.length) runs.push(run);
    return runs.filter((r2) => r2.length >= 2).map((pts) => ({ elev, pts }));
  });
  const zig = (v: number) => (v << 1) ^ (v >> 31);
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_o, layer) => {
      layer.writeStringField(1, "contours");
      for (const f of features) {
        layer.writeMessage(
          2,
          (feat, pbf) => {
            pbf.writePackedVarint(2, [0, feat.elevIndex]);
            pbf.writeVarintField(3, 2);
            const g: number[] = [];
            let [lx, ly] = [0, 0];
            feat.pts.forEach(([px, py], k) => {
              if (k === 0) g.push((1 << 3) | 1);
              else if (k === 1) g.push(((feat.pts.length - 1) << 3) | 2);
              g.push(zig(px - lx), zig(py - ly));
              [lx, ly] = [px, py];
            });
            pbf.writePackedVarint(4, g);
          },
          { pts: f.pts, elevIndex: elevs.indexOf(f.elev) },
        );
      }
      layer.writeStringField(3, "elev");
      for (const e of elevs)
        layer.writeMessage(4, (v, pbf) => pbf.writeVarintField(5, v), e);
      layer.writeVarintField(5, EXTENT);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return Buffer.from(tile.finish());
}

/**
 * A made-up vector basemap tile in the Protomaps schema: land, a lake, a road
 * and a line of invented names, so labels cross tile and strip edges.
 */
export function basemapMvt(x: number, y: number): Buffer {
  const EXTENT = 4096;
  const zig = (v: number) => (v << 1) ^ (v >> 31);
  const command = (id: number, count: number) => (count << 3) | id;
  const square = (a: number, b: number) => [
    command(1, 1),
    zig(a),
    zig(a),
    command(2, 3),
    zig(b - a),
    0,
    0,
    zig(b - a),
    zig(a - b),
    0,
    command(7, 1),
  ];
  const road = [
    command(1, 1),
    zig(-100),
    zig(2048),
    command(2, 1),
    zig(EXTENT + 200),
    zig(((x + y) % 3) * 200 - 200),
  ];
  // A name every eighth of a tile, so that some cross a strip's edge.
  const names = Array.from({ length: 8 }, (_, row) => ({
    geometry: [command(1, 1), zig(row % 2 ? 1024 : 3072), zig(256 + row * 512)],
    text: `Madeup ${x % 7}${y % 7}${row}`,
    kind: "locality",
  }));
  const layers = [
    {
      name: "earth",
      type: 3,
      features: [{ geometry: square(-64, EXTENT + 64) }],
    },
    { name: "water", type: 3, features: [{ geometry: square(900, 2200) }] },
    { name: "roads", type: 2, features: [{ geometry: road, kind: "highway" }] },
    { name: "places", type: 1, features: names },
  ];
  const tile = new PbfWriter();
  for (const layer of layers) {
    tile.writeMessage(
      3,
      (l, pbf) => {
        pbf.writeStringField(1, l.name);
        const values: (string | number)[] = [];
        const value = (v: string | number) => {
          if (!values.includes(v)) values.push(v);
          return values.indexOf(v);
        };
        const keys = ["kind", "name", "name:en", "min_zoom"];
        for (const f of l.features as {
          geometry: number[];
          kind?: string;
          text?: string;
        }[]) {
          pbf.writeMessage(
            2,
            (feat, out) => {
              out.writePackedVarint(2, feat.tags);
              out.writeVarintField(3, l.type);
              out.writePackedVarint(4, feat.geometry);
            },
            {
              geometry: f.geometry,
              tags: [
                ...(f.kind ? [0, value(f.kind)] : []),
                ...(f.text
                  ? [1, value(f.text), 2, value(f.text), 3, value(1)]
                  : []),
              ],
            },
          );
        }
        for (const key of keys) pbf.writeStringField(3, key);
        for (const v of values)
          pbf.writeMessage(
            4,
            (val, w) =>
              typeof val === "number"
                ? w.writeVarintField(5, val)
                : w.writeStringField(1, val),
            v,
          );
        pbf.writeVarintField(5, EXTENT);
        pbf.writeVarintField(15, 2);
      },
      layer,
    );
  }
  return Buffer.from(tile.finish());
}

/**
 * A tile index (`parseNswTileIndex`) holding every tile round CENTRE down to
 * zoom `deepest`, and none below.
 */
export function nswIndex(deepest: number) {
  // Down to z8 only CENTRE's branch is spelled out: whole below it.
  const node = (z: number, x: number, y: number): unknown => {
    if (z === deepest) return 1;
    return [0, 1, 2, 3].map((i) => {
      const [cx, cy] = [x * 2 + (i % 2), y * 2 + (i >> 1)];
      const off =
        z < 8 &&
        (cx !== lon2x(CENTRE.lon, z + 1) || cy !== lat2y(CENTRE.lat, z + 1));
      return off ? 1 : node(z + 1, cx, cy);
    });
  };
  return node(0, 0, 0);
}

/**
 * A made-up NSW Base Map tile: contours, a cliff (its line, ticks and stipple),
 * a creek with a name along it and a walking track, so that every way the NSW
 * style draws meets a strip's edge. The same at every zoom and both sources.
 */
export function nswMvt(x: number, y: number): Buffer {
  const EXTENT = 4096;
  const zig = (v: number) => (v << 1) ^ (v >> 31);
  const line = (points: [number, number][], close = false) => {
    const out: number[] = [];
    let [lx, ly] = [0, 0];
    points.forEach(([px, py], k) => {
      if (k === 0) out.push((1 << 3) | 1);
      else if (k === 1) out.push(((points.length - 1) << 3) | 2);
      out.push(zig(px - lx), zig(py - ly));
      [lx, ly] = [px, py];
    });
    if (close) out.push((1 << 3) | 7);
    return out;
  };
  const wave = (at: number) =>
    Array.from({ length: 17 }, (_, i): [number, number] => [
      i * 272 - 128,
      at + Math.round(Math.sin((i + x * 16 + y) / 3) * 200),
    ]);
  const rows = [200, 900, 1600, 2300, 3000, 3700];
  const layers: [
    string,
    number,
    [number[], Record<string, string | number>][],
  ][] = [
    ["Contours", 2, rows.map((at, i) => [line(wave(at)), { _symbol: i % 3 }])],
    [
      "DLSArea",
      3,
      [
        [
          line(
            [
              [300, 1100],
              [3800, 1100],
              [3800, 1500],
              [300, 1500],
            ],
            true,
          ),
          { _symbol: 9 },
        ],
      ],
    ],
    ["DLSLine", 2, [[line(wave(1100)), { _symbol: 0 }]]],
    ["HydroLine", 2, [[line(wave(2000)), { _symbol: 0 }]]],
    [
      "NamedWatercourse/label",
      2,
      [500, 2000, 3400].map((at) => [
        line(wave(at)),
        { _label_class: 2, _name: `Madeup Creek ${x % 7}${y % 7}` },
      ]),
    ],
    ["RoadAgg_M", 2, [[line(wave(2700)), { _symbol: 8 }]]],
  ];
  const tile = new PbfWriter();
  for (const [name, type, features] of layers) {
    tile.writeMessage(
      3,
      (_o, pbf) => {
        pbf.writeStringField(1, name);
        const keys: string[] = [];
        const values: (string | number)[] = [];
        const index = <T>(list: T[], item: T) => {
          if (!list.includes(item)) list.push(item);
          return list.indexOf(item);
        };
        for (const [geometry, properties] of features)
          pbf.writeMessage(
            2,
            (feature, out) => {
              out.writePackedVarint(2, feature.tags);
              out.writeVarintField(3, type);
              out.writePackedVarint(4, geometry);
            },
            {
              tags: Object.entries(properties).flatMap(([k, v]) => [
                index(keys, k),
                index(values, v),
              ]),
            },
          );
        for (const key of keys) pbf.writeStringField(3, key);
        for (const v of values)
          pbf.writeMessage(
            4,
            (value, out) =>
              typeof value === "number"
                ? out.writeVarintField(5, value)
                : out.writeStringField(1, value),
            v,
          );
        pbf.writeVarintField(5, EXTENT);
        pbf.writeVarintField(15, 2);
      },
      null,
    );
  }
  return Buffer.from(tile.finish());
}

type ArchiveTile = { z: number; x: number; y: number; data: Buffer };

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

/** A PMTiles v3 archive, uncompressed, one root directory. */
export function pmtiles(tiles: ArchiveTile[], tileType: 1 | 2): Buffer {
  const sorted = tiles
    .map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) }))
    .sort((a, b) => a.id - b.id);
  let offset = 0;
  const entries = sorted.map((t) => {
    const e = { id: t.id, offset, length: t.data.length };
    offset += t.data.length;
    return e;
  });
  const dir: number[] = [...varint(entries.length)];
  let last = 0;
  for (const e of entries) {
    dir.push(...varint(e.id - last));
    last = e.id;
  }
  for (let i = 0; i < entries.length; i++) dir.push(...varint(1));
  for (const e of entries) dir.push(...varint(e.length));
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const prev = entries[i - 1];
    dir.push(
      ...varint(
        prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1,
      ),
    );
  }
  const root = Buffer.from(dir);
  const meta = Buffer.from("{}");
  const header = Buffer.alloc(127);
  header.write("PMTiles", 0, "ascii");
  header.writeUInt8(3, 7);
  const u64 = (v: number, at: number) => header.writeBigUInt64LE(BigInt(v), at);
  u64(127, 8); // root directory
  u64(root.length, 16);
  u64(127 + root.length, 24); // metadata
  u64(meta.length, 32);
  u64(0, 40); // leaf directories
  u64(0, 48);
  const dataAt = 127 + root.length + meta.length;
  u64(dataAt, 56);
  u64(offset, 64);
  u64(entries.length, 72);
  u64(entries.length, 80);
  u64(entries.length, 88);
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(1, 97); // internal compression: none
  header.writeUInt8(1, 98); // tile compression: none
  header.writeUInt8(tileType, 99);
  header.writeUInt8(Math.min(...sorted.map((t) => t.z)), 100);
  header.writeUInt8(Math.max(...sorted.map((t) => t.z)), 101);
  header.writeInt32LE(1_400_000_000, 102); // bounds: far wider than any tile here
  header.writeInt32LE(-400_000_000, 106);
  header.writeInt32LE(1_600_000_000, 110);
  header.writeInt32LE(-200_000_000, 114);
  return Buffer.concat([header, root, meta, ...sorted.map((t) => t.data)]);
}

/** A height archive whose every tile is bytes no decoder reads. */
export function unreadableHeights(): Buffer {
  const cx = lon2x(CENTRE.lon, 15);
  const cy = lat2y(CENTRE.lat, 15);
  const tiles: ArchiveTile[] = [];
  for (let y = cy - 7; y <= cy + 7; y++)
    for (let x = cx - 7; x <= cx + 7; x++)
      tiles.push({ z: 15, x, y, data: Buffer.from("not a png") });
  return pmtiles(tiles, 2);
}

let statewide: ReturnType<typeof buildStatewideArchives> | undefined;

/** The statewide archives round CENTRE. Building them takes seconds and a spec
 *  file and the master stub each want them, so a process builds them once. */
export function statewideArchives() {
  return (statewide ??= buildStatewideArchives());
}

function buildStatewideArchives() {
  const tilesAt = (z: number, radius: number) => {
    const cx = lon2x(CENTRE.lon, z);
    const cy = lat2y(CENTRE.lat, z);
    const out: [number, number][] = [];
    for (let y = cy - radius; y <= cy + radius; y++)
      for (let x = cx - radius; x <= cx + radius; x++) out.push([x, y]);
    return out;
  };
  const z15 = tilesAt(15, 7);
  return {
    heights: pmtiles(
      z15.map(([x, y]) => ({ z: 15, x, y, data: heightsPng(x, y) })),
      2,
    ),
    slope: pmtiles(
      z15.map(([x, y]) => ({ z: 15, x, y, data: slopePng(x, y) })),
      2,
    ),
    basemap: pmtiles(
      tilesAt(14, 3).map(([x, y]) => ({
        z: 14,
        x,
        y,
        data: basemapMvt(x, y),
      })),
      1,
    ),
    contours: pmtiles(
      tilesAt(14, 3).map(([x, y]) => ({
        z: 14,
        x,
        y,
        data: contoursMvt(14, x, y),
      })),
      1,
    ),
    land: pmtiles(
      tilesAt(13, 3).map(([x, y]) => ({ z: 13, x, y, data: landMvt(x, y) })),
      1,
    ),
  };
}
