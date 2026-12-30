import { PbfWriter } from "pbf";
import { afterEach, describe, expect, it, vi } from "vitest";

const archive = vi.hoisted(() => ({
  asked: [] as string[],
  tile: undefined as Uint8Array | undefined,
  fail: false,
  forgotten: 0,
}));
vi.mock("./demSources.js", async (orig) => ({
  ...(await orig<typeof import("./demSources.js")>()),
  // The fake archive: the one tile it holds, whichever tile is asked for.
  demArchive: () => ({
    getZxy: async (z: number, x: number, y: number) => {
      archive.asked.push(`${z}/${x}/${y}`);
      if (archive.fail) throw new Error("https://cdn.example/secret-url");
      return archive.tile ? { data: archive.tile.buffer } : undefined;
    },
  }),
  forgetDemArchive: () => {
    archive.forgotten += 1;
  },
}));

import { demTileCoordinates } from "./demTiles.js";
import { parseLidarIndex, lidarBlockAreas } from "./lidarBlocks.js";
import lidarIndex from "./__fixtures__/lidar-index.json" with { type: "json" };
import { NSW_REGION } from "./regions.js";
import {
  coverageAtPoint,
  fireAtPoint,
  heightDetail,
  landAtPoint,
  terrainPointFacts,
  terrainPointZoom,
} from "./terrainPoint.js";

const { land, fire, coverage } = NSW_REGION.terrain;
// Made up: a point in the Blue Mountains.
const AT: [number, number] = [150.3, -33.7];
const EXTENT = 4096;
/** The lng/lat of the middle of the tile `AT` is in at `zoom`. */
function middleOf(zoom: number): [number, number] {
  const { x, y } = demTileCoordinates(AT[0], AT[1], zoom);
  const [mx, my] = [Math.floor(x) + 0.5, Math.floor(y) + 0.5];
  const n = 2 ** zoom;
  return [
    (mx / n) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * my) / n))) * 180) / Math.PI,
  ];
}
const zig = (v: number) => (v << 1) ^ (v >> 31);

type Prop = string | number;
/** One tile, one layer, polygons given as rings in tile units (outer, then holes). */
function tile(
  sourceLayer: string,
  features: { props: Record<string, Prop>; rings: [number, number][][] }[],
): Uint8Array {
  const keys = [...new Set(features.flatMap((f) => Object.keys(f.props)))];
  const values: Prop[] = [];
  const tags = (props: Record<string, Prop>) =>
    Object.entries(props).flatMap(([k, v]) => {
      let at = values.indexOf(v);
      if (at < 0) at = values.push(v) - 1;
      return [keys.indexOf(k), at];
    });
  const out = new PbfWriter();
  out.writeMessage(
    3,
    (_o, layer) => {
      layer.writeStringField(1, sourceLayer);
      for (const { props, rings } of features) {
        layer.writeMessage(
          2,
          (_f, pbf) => {
            pbf.writePackedVarint(2, tags(props));
            pbf.writeVarintField(3, 3);
            const g: number[] = [];
            // Moves are relative to the cursor, which a ring's close leaves at
            // that ring's last point.
            let [cx, cy] = [0, 0];
            for (const ring of rings) {
              const [first, ...rest] = ring;
              g.push((1 << 3) | 1, zig(first![0] - cx), zig(first![1] - cy));
              [cx, cy] = first!;
              g.push((rest.length << 3) | 2);
              for (const [x, y] of rest) {
                g.push(zig(x - cx), zig(y - cy));
                [cx, cy] = [x, y];
              }
              g.push((1 << 3) | 7);
            }
            pbf.writePackedVarint(4, g);
          },
          null,
        );
      }
      for (const k of keys) layer.writeStringField(3, k);
      for (const v of values)
        layer.writeMessage(
          4,
          (_v, pbf) =>
            typeof v === "string"
              ? pbf.writeStringField(1, v)
              : pbf.writeSVarintField(6, v),
          null,
        );
      layer.writeVarintField(5, EXTENT);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return out.finish();
}

const WHOLE: [number, number][] = [
  [0, 0],
  [EXTENT, 0],
  [EXTENT, EXTENT],
  [0, EXTENT],
];
/** The tile's left quarter only: the point is somewhere else in it. */
const LEFT_QUARTER: [number, number][] = [
  [0, 0],
  [EXTENT / 4, 0],
  [EXTENT / 4, EXTENT],
  [0, EXTENT],
];

afterEach(() => {
  vi.restoreAllMocks();
  archive.asked = [];
  archive.tile = undefined;
  archive.fail = false;
  archive.forgotten = 0;
});

describe("terrainPointZoom", () => {
  // Mutation: always use the archive's maxzoom, and a clip saved shallower is
  // asked for a tile it does not hold, which reads as "nothing here".
  it("is the archive's deepest zoom, or a shallower clip's", () => {
    expect(terrainPointZoom(fire)).toBe(fire.maxzoom);
    expect(terrainPointZoom(fire, fire.maxzoom - 2)).toBe(fire.maxzoom - 2);
    expect(terrainPointZoom(fire, fire.maxzoom + 3)).toBe(fire.maxzoom);
  });
});

describe("landAtPoint", () => {
  const zoom = terrainPointZoom(land);

  // Mutation: read another tile than the one the point is in (floor the wrong
  // axis), or drop the class lookup, and the row names the wrong ground.
  it("names the class of the polygon that holds the point, from the point's own tile", async () => {
    archive.tile = tile(land.sourceLayer, [
      {
        props: { [land.classProperty]: land.classes[0].source },
        rings: [WHOLE],
      },
    ]);
    expect(await landAtPoint(land, "https://cdn.example/x", zoom, AT)).toBe(
      land.classes[0].name,
    );
    const { x, y } = demTileCoordinates(AT[0], AT[1], zoom);
    expect(archive.asked).toEqual([
      `${zoom}/${Math.floor(x)}/${Math.floor(y)}`,
    ]);
  });

  // Mutation: skip the polygon test (take the first feature of the tile), and
  // a point beside the polygon is named for it.
  it("says nothing for a point the tile's polygons do not hold", async () => {
    archive.tile = tile(land.sourceLayer, [
      {
        props: { [land.classProperty]: land.classes[0].source },
        rings: [LEFT_QUARTER],
      },
    ]);
    // The tile's middle is well right of its first quarter.
    expect(
      await landAtPoint(land, "https://cdn.example/x", zoom, middleOf(zoom)),
    ).toBeNull();
  });

  // Mutation: let the read's failure out, and a tap over an archive that
  // cannot be reached shows an error, not a panel without the row.
  it("says nothing, quietly, for a tile the archive lacks or cannot give", async () => {
    expect(
      await landAtPoint(land, "https://cdn.example/x", zoom, AT),
    ).toBeNull();
    archive.fail = true;
    expect(
      await landAtPoint(land, "https://cdn.example/x", zoom, AT),
    ).toBeNull();
    expect(archive.forgotten).toBe(1);
  });
});

describe("fireAtPoint", () => {
  // Mutation: take the first fire found, and an older burn over a newer one is
  // named.
  it("names the newest fire that holds the point", async () => {
    archive.tile = tile(fire.sourceLayer, [
      {
        props: {
          [fire.yearProperty]: 2013,
          [fire.monthProperty]: 10,
          [fire.typeProperty]: 2,
        },
        rings: [WHOLE],
      },
      {
        props: {
          [fire.yearProperty]: 2019,
          [fire.monthProperty]: 12,
          [fire.typeProperty]: 1,
        },
        rings: [WHOLE],
      },
      {
        props: { [fire.yearProperty]: 2024, [fire.monthProperty]: 1 },
        rings: [LEFT_QUARTER],
      },
    ]);
    // The middle of the tile: the 2024 burn covers only its left quarter.
    expect(
      await fireAtPoint(
        fire,
        "https://cdn.example/x",
        terrainPointZoom(fire),
        middleOf(terrainPointZoom(fire)),
      ),
    ).toBe("Wildfire, Dec 2019");
  });
});

describe("coverageAtPoint", () => {
  const zoom = terrainPointZoom(coverage);
  const level = (carrier: string, name: string, holes = false) => ({
    props: {
      [coverage.carrierProperty]: carrier,
      [coverage.levelProperty]: name,
    },
    rings: holes
      ? [
          WHOLE,
          // A hole round the point, wound the other way.
          [
            [EXTENT / 4, EXTENT / 4],
            [EXTENT / 4, (3 * EXTENT) / 4],
            [(3 * EXTENT) / 4, (3 * EXTENT) / 4],
            [(3 * EXTENT) / 4, EXTENT / 4],
          ] as [number, number][],
        ]
      : [WHOLE],
  });

  // Mutation: drop the carrier filter, and Optus's area answers for Telstra.
  it("answers for the carrier asked about, the archive holding every one", async () => {
    archive.tile = tile(coverage.sourceLayer, [
      level("optus", "none"),
      level("telstra", "outdoor"),
    ]);
    expect(
      await coverageAtPoint(
        coverage,
        "telstra",
        "https://cdn.example/x",
        zoom,
        AT,
      ),
    ).toBe("Telstra: mobile reception");
    expect(
      await coverageAtPoint(
        coverage,
        "optus",
        "https://cdn.example/x",
        zoom,
        AT,
      ),
    ).toBe("Optus: no mobile reception");
    expect(
      await coverageAtPoint(coverage, "tpg", "https://cdn.example/x", zoom, AT),
    ).toBeNull();
  });

  // Mutation: keep a polygon whose hole holds the point (the native query's
  // behaviour), and a clear patch inside an area says "no reception".
  it("says nothing for a point in a polygon's hole", async () => {
    archive.tile = tile(coverage.sourceLayer, [level("telstra", "none", true)]);
    // The hole is the tile's middle half: the tile's own middle is inside it,
    // and a point near the tile's corner is in the polygon around it.
    expect(
      await coverageAtPoint(
        coverage,
        "telstra",
        "https://cdn.example/x",
        zoom,
        middleOf(zoom),
      ),
    ).toBeNull();
    const { x, y } = demTileCoordinates(AT[0], AT[1], zoom);
    const n = 2 ** zoom;
    const nearCorner: [number, number] = [
      ((Math.floor(x) + 0.05) / n) * 360 - 180,
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Math.floor(y) + 0.05)) / n))) *
        180) /
        Math.PI,
    ];
    expect(
      await coverageAtPoint(
        coverage,
        "telstra",
        "https://cdn.example/x",
        zoom,
        nearCorner,
      ),
    ).toBe("Telstra: no mobile reception");
  });
});

describe("what a lookup logs", () => {
  // Mutation: `console.error(error)` in a catch of terrainPoint.ts, and the
  // archive's URL (in the error's message) reaches a log.
  it("logs nothing, even when the archive cannot be read", async () => {
    archive.fail = true;
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (m) => vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const sources = () => ({ archive: "https://cdn.example/x", zoom: 12 });
    const found = terrainPointFacts(AT, "telstra", sources);
    await Promise.all([found.land, found.fire, found.coverage]);
    // The floor: all three archives were read, and failed.
    expect(archive.asked.length).toBeGreaterThanOrEqual(3);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("terrainPointFacts", () => {
  const sources =
    (asked: string[] = []) =>
    (layer: "land" | "fire" | "coverage") => {
      asked.push(layer);
      return { archive: "https://cdn.example/x", zoom: terrainPointZoom(land) };
    };

  // Mutation: ask for coverage with no carrier, or with one the region does
  // not list (the stored pick of another region), and an archive is read for
  // a figure that cannot be told.
  it("asks for coverage only for a carrier the region holding the point lists", async () => {
    const asked: string[] = [];
    await terrainPointFacts(AT, null, sources(asked)).coverage;
    expect(asked).toEqual(["land", "fire"]);
    asked.length = 0;
    await terrainPointFacts(AT, "no-such-carrier" as never, sources(asked))
      .coverage;
    expect(asked).toEqual(["land", "fire"]);
    asked.length = 0;
    await terrainPointFacts(AT, "telstra", sources(asked)).coverage;
    expect(asked).toEqual(["land", "fire", "coverage"]);
  });

  // Mutation: read the region in view (or NSW) instead of the point's, and a
  // point outside every region is read against NSW's archives.
  it("reads nothing where no region holds the point", async () => {
    const asked: string[] = [];
    const found = terrainPointFacts([-30, 0], "telstra", sources(asked));
    expect(await found.land).toBeNull();
    expect(await found.fire).toBeNull();
    expect(await found.coverage).toBeNull();
    expect(asked).toEqual([]);
  });

  // Mutation: return the source's answer whatever the layer says about
  // "nowhere", and a row with no archive to read shows a stale or empty value.
  it("is null for a layer with no source", async () => {
    const found = terrainPointFacts(AT, "telstra", () => null);
    expect(await found.land).toBeNull();
    expect(await found.fire).toBeNull();
    expect(await found.coverage).toBeNull();
  });

  // Mutation: pass the longitude on unwrapped, and a tap on a duplicate world
  // copy of the map finds no region and no tile.
  it("reads the same point on a duplicate world copy", async () => {
    archive.tile = tile(land.sourceLayer, [
      {
        props: { [land.classProperty]: land.classes[0].source },
        rings: [WHOLE],
      },
    ]);
    const there = await terrainPointFacts(AT, null, sources()).land;
    expect(there).not.toBeNull();
    expect(
      await terrainPointFacts([AT[0] + 360, AT[1]], null, sources()).land,
    ).toBe(there);
  });
});

describe("heightDetail", () => {
  const [block] = lidarBlockAreas(parseLidarIndex(lidarIndex)!);
  const user = {
    id: "job",
    zmax: 17 as const,
    tiles15: [0, 0, 1, 1] as const,
    coverage: [150, -34, 151, -33] as const,
    contours: false,
    credit: "x",
    createdAt: "2026-01-01",
  };
  const areas = [
    block!,
    user,
    { ...user, id: "old", zmax: 16 as const, captured: "201106" },
  ];
  const asked: string[] = [];
  const read = (sourceId: string, at = AT) =>
    heightDetail(sourceId, areas, (path) => (asked.push(path), path), at);
  const survey = (props: Record<string, Prop>, rings = [WHOLE]) =>
    tile("surveys", [{ props, rings }]);

  // Mutation: name the block's zoom instead of the survey at the point, and
  // 2 m ground in a z17 block is called 1 m.
  it("names the survey a block has at the point", async () => {
    archive.tile = survey({ res: 2, captured: "201804" });
    expect(await read(`lidar-${block!.id}`, middleOf(12))).toBe(
      "2 m LiDAR, surveyed 2018",
    );
    expect(asked).toContain(block!.surveysPath);
    expect(archive.asked.at(-1)).toMatch(/^12\//);
    archive.tile = survey({ res: 1, captured: "202107" });
    expect(await read(`lidar-${block!.id}`, middleOf(12))).toBe(
      "1 m LiDAR, surveyed 2021",
    );
  });

  // Mutation: answer a block's fill with its survey figure, or an unreadable
  // archive with the region's: either states a detail nobody read.
  it("is the region's 5 m where no survey is, and nothing when unreadable", async () => {
    archive.tile = survey({ res: 1, captured: "201804" }, [LEFT_QUARTER]);
    expect(await read(`lidar-${block!.id}`, middleOf(12))).toBe(
      "5 m NSW elevation model",
    );
    archive.tile = undefined;
    expect(await read(`lidar-${block!.id}`)).toBe("5 m NSW elevation model");
    // Past the region's border the fill is the world's.
    expect(await read(`lidar-${block!.id}`, [-30, 0])).toBe(
      "About 30 m, worldwide data",
    );
    archive.fail = true;
    expect(await read(`lidar-${block!.id}`)).toBeNull();
  });

  // Mutation: drop a branch, and that source reads as another's detail.
  it("answers the other sources without reading anything", async () => {
    expect(await read("lidar-job")).toBe("1 m LiDAR");
    expect(await read("lidar-old")).toBe("2 m LiDAR, surveyed 2011");
    expect(await read("nsw-5m")).toBe("5 m NSW elevation model");
    expect(await read("terrarium")).toBe("About 30 m, worldwide data");
    expect(await read("lidar-gone")).toBeNull();
    expect(await read("from-a-newer-build")).toBeNull();
    expect(archive.asked).toEqual([]);
  });
});
