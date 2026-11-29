import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { lonLatToTile } from "./mapRegionEstimate.js";
import { layerIn, REGIONS, WORLD, type Region } from "./regions.js";
import { terrainTileArchive, type SharpenedArea } from "./sharpen.js";
import { SIM_NZ, SIM_REGIONS, SIM_UTAH, SIM_WORLD } from "./simRegions.js";
import {
  CLAIM_ZOOM,
  claimAt,
  claimMeets,
  regionClaim,
  terrainTileSource,
  type TierKey,
} from "./terrainTiers.js";

const tileAt = (lon: number, lat: number, z: number) =>
  lonLatToTile(lon, lat, z);
// Makarora (the NZ box's south island) and the sea between the islands.
const MAKARORA = [169.25, -44.05] as const;
const BETWEEN = [172.5, -40.5] as const;
const KAUAERANGA = [175.63, -37.1] as const;

// The simulated world draws heights and hillshade only: this one also has
// slope, as a world that was built for it would.
const WORLD_WITH_SLOPE: Region = {
  ...SIM_WORLD,
  terrain: {
    ...SIM_WORLD.terrain,
    slope: { ...SIM_WORLD.terrain.hillshade!, id: "simworld-slope" },
  },
};

const answer = (
  key: TierKey,
  at: readonly [number, number],
  z: number,
  areas: readonly SharpenedArea[] = [],
  world: Region | null = WORLD_WITH_SLOPE,
  region: Region = SIM_NZ,
) => {
  const { x, y } = tileAt(at[0], at[1], z);
  const got = terrainTileSource(region, world, areas, key, z, x, y);
  return typeof got === "string" ? got : got.id;
};

const area = (over: Partial<SharpenedArea>): SharpenedArea => {
  const { x, y } = tileAt(MAKARORA[0], MAKARORA[1], 15);
  const x0 = x & ~1;
  const y0 = y & ~1;
  return {
    id: "a",
    zmax: 16,
    tiles15: [x0, y0, x0 + 1, y0 + 1],
    coverage: [169.2, -44.1, 169.3, -44.01],
    contours: true,
    credit: "Made-up credit",
    createdAt: "2026-10-20T00:00:00.000Z",
    ...over,
  };
};

describe("regionClaim", () => {
  // Mutation: return one box round every ring's box from `regionClaim`, and
  // the sea between New Zealand's two islands is the region's.
  it("holds each border ring's box, not the one box round them", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const ranges = regionClaim(SIM_NZ, hillshade);
    expect(ranges).toHaveLength(2);
    for (const at of [MAKARORA, KAUAERANGA]) {
      const { x, y } = tileAt(at[0], at[1], 15);
      expect(claimMeets(ranges, 15, x, y)).toBe(true);
    }
    const between = tileAt(BETWEEN[0], BETWEEN[1], 15);
    expect(claimMeets(ranges, 15, between.x, between.y)).toBe(false);
  });

  // Mutation: delete the four `Math.max`/`Math.min` lines that cut a ring's box
  // to the coverage in `regionClaim`, and a ring that reaches past what the
  // archive was built for claims tiles it cannot read.
  it("stops at the archive's coverage", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const coverage = [169.25, -44.08, 169.27, -44.06] as const;
    const nw = tileAt(coverage[0], coverage[3], 15);
    const se = tileAt(coverage[2], coverage[1], 15);
    expect(regionClaim(SIM_NZ, { ...hillshade, coverage })).toEqual([
      [nw.x, nw.y, se.x, se.y],
    ]);
  });

  // Mutation: delete the `continue` on a ring outside the coverage in
  // `regionClaim`, and it claims a range of tiles the archive has none of.
  it("drops a ring outside the archive's coverage", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const elsewhere = { ...hillshade, coverage: [0, 0, 1, 1] as const };
    expect(regionClaim(SIM_NZ, elsewhere)).toEqual([]);
  });
});

describe("regionClaim grown to the world's tiles", () => {
  const cases = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/margin-claims.json", import.meta.url),
      "utf8",
    ),
  ).cases as {
    name: string;
    borders: [number, number][][];
    coverage: [number, number, number, number];
    top: number;
    ranges: [number, number, number, number][];
  }[];

  // Mutation: grow to z15 tiles whatever `top` is (take `grown` as
  // `CLAIM_ZOOM` in `regionClaim`), and every case with a coarser world reads
  // a smaller box than topo/margin_fill.py writes tiles for.
  it("holds the boxes topo/margin_fill.py writes tiles for (the shared cases)", () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases)
      expect(
        regionClaim(
          { borders: c.borders } as Region,
          { coverage: c.coverage },
          c.top,
        ),
        c.name,
      ).toEqual(c.ranges);
  });

  // Mutation: round a box's far edge down (`((se.x + 1) << d) - 1` as
  // `(se.x << d) - 1` in `regionClaim`), and the last world tile of a box is split.
  it("grows each box to whole tiles of the world's deepest zoom, and no finer than z15", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const coverage = [169.25, -44.08, 169.27, -44.06] as const;
    const data = regionClaim(SIM_NZ, { coverage });
    for (const top of [8, 12, 13, 14]) {
      const d = CLAIM_ZOOM - top;
      const [grown] = regionClaim(SIM_NZ, { coverage }, top);
      expect(grown![0] % 2 ** d, `top ${top} x0`).toBe(0);
      expect(grown![1] % 2 ** d, `top ${top} y0`).toBe(0);
      expect((grown![2] + 1) % 2 ** d, `top ${top} x1`).toBe(0);
      expect((grown![3] + 1) % 2 ** d, `top ${top} y1`).toBe(0);
      // It holds what the data's own box does.
      expect(grown![0]).toBeLessThanOrEqual(data[0]![0]);
      expect(grown![2]).toBeGreaterThanOrEqual(data[0]![2]);
    }
    expect(regionClaim(SIM_NZ, { coverage }, 15)).toEqual(data);
    expect(regionClaim(SIM_NZ, { coverage }, 17)).toEqual(data);
    expect(regionClaim(SIM_NZ, hillshade, 13)).not.toEqual(
      regionClaim(SIM_NZ, hillshade),
    );
  });
});

describe("the 180° line", () => {
  // Mutation: read the column as it comes (drop `wrapTileX` in `claimMeets`),
  // and a sheet laid out past the line is told the region's ground is the
  // world's, on the half it has wrapped to.
  it("reads a column past the line as the one it wraps to", () => {
    const ranges = regionClaim(SIM_NZ, layerIn(SIM_NZ, "slope")!);
    for (const z of [13, 15, 16]) {
      const { x, y } = tileAt(MAKARORA[0], MAKARORA[1], z);
      for (const turn of [-1, 1])
        expect(claimMeets(ranges, z, x + turn * 2 ** z, y)).toBe(true);
      expect(claimMeets(ranges, z, x + 2 ** z + 4 * 2 ** (z - 8), y)).toBe(
        false,
      );
    }
  });
});

describe("claimMeets", () => {
  // Mutation: read a deep tile's x and y as z15 ones (drop the shift in
  // `claimMeets`), and a tile of z16 or deeper never meets the claim.
  it("asks a tile of any zoom against the z15 ranges", () => {
    const ranges = regionClaim(SIM_NZ, layerIn(SIM_NZ, "slope")!);
    for (const z of [13, 15, 16, 17]) {
      const { x, y } = tileAt(MAKARORA[0], MAKARORA[1], z);
      expect(claimMeets(ranges, z, x, y)).toBe(true);
      expect(claimMeets(ranges, z, x + 4 * 2 ** (z - 8), y)).toBe(false);
    }
  });

  // Mutation: round `claimAt`'s `at` outward (`range[0] >> d` for the near
  // edge, `range[2] >> d` for the far), and a tile only partly over the claim is
  // told it is the claim's.
  it("holds a tile of a shallower zoom exactly when it is wholly inside a range", () => {
    const [range] = regionClaim(SIM_NZ, layerIn(SIM_NZ, "slope")!);
    let held = 0;
    let partly = 0;
    for (const z of [8, 10, 12, 13, 14, 15]) {
      const s = CLAIM_ZOOM - z;
      const [x0, y0, x1, y1] = claimAt(range!, z, "out")!;
      for (let x = x0 - 1; x <= x1 + 1; x++)
        for (let y = y0 - 1; y <= y1 + 1; y++) {
          const inside =
            x << s >= range![0] &&
            ((x + 1) << s) - 1 <= range![2] &&
            y << s >= range![1] &&
            ((y + 1) << s) - 1 <= range![3];
          expect(claimMeets([range!], z, x, y), `z${z} ${x},${y}`).toBe(inside);
          if (inside) held++;
          else if (
            x << s <= range![2] &&
            ((x + 1) << s) - 1 >= range![0] &&
            y << s <= range![3] &&
            ((y + 1) << s) - 1 >= range![1]
          )
            partly++;
        }
    }
    // Floors: tiles inside, and tiles only partly over, were both checked.
    expect(held).toBeGreaterThan(50);
    expect(partly).toBeGreaterThan(10);
  });

  // Mutation: return the range's tiles unrounded for a range smaller than a
  // tile (drop the `at[0] <= at[2]` test in `claimAt`), and a z8 tile is
  // claimed by a range of a few z15 tiles, as an inverted range.
  it("holds no tile of a zoom a range is smaller than", () => {
    expect(claimAt([31784, 20851, 31795, 20865], 8)).toBeNull();
    expect(claimAt([31784, 20851, 31795, 20865], 13)).toEqual([
      7946, 5213, 7948, 5215,
    ]);
    expect(claimAt([31784, 20851, 31795, 20865], 15)).toEqual([
      31784, 20851, 31795, 20865,
    ]);
  });
});

describe("terrainTileSource", () => {
  for (const key of ["hillshade", "slope"] as const) {
    // Mutations: drop the claim test from the region's branch in
    // `terrainTileSource` (the region answers wherever it is asked, and the
    // world tier disappears round it), or make that branch never hold (the
    // world answers inside the region, two shadings).
    it(`reads a ${key} tile inside the region from the region and one outside from the world`, () => {
      for (const z of [13, 15, 16])
        expect(answer(key, MAKARORA, z)).toBe(
          z > layerIn(SIM_NZ, key)!.maxzoom ? "absent" : "statewide",
        );
      expect(answer(key, BETWEEN, 9)).toBe("world");
      expect(answer(key, BETWEEN, 13)).toBe("world");
      expect(answer(key, KAUAERANGA, 13)).toBe("statewide");
    });

    // Mutation: hold a tile where it meets the claim at every zoom (the old
    // rule: `claimAt` rounding outward in `claimMeets`), and a world tile only
    // partly over a region 0.1 degrees across is replaced by one that is mostly
    // blank.
    it(`reads a ${key} tile only partly over the region from the world`, () => {
      for (const z of [8, 9, 10, 11])
        expect(answer(key, MAKARORA, z), `z${z}`).toBe("world");
      // The grown claim of each ring holds a whole tile from z12.
      expect(answer(key, KAUAERANGA, 11)).toBe("world");
      expect(answer(key, KAUAERANGA, 12)).toBe("statewide");
      expect(answer(key, MAKARORA, 12)).toBe("statewide");
    });

    // Mutation: grow the claim to z15 tiles whatever the world's deepest zoom
    // is (drop `theirs.maxzoom` from the `regionClaim` call in
    // `terrainTileSource`), and the region owns a z15 tile of the margin only
    // where it meets its data's box, splitting the world's z13 tile there: the
    // rest of that tile is blank on Logjam GPS.
    it(`reads a ${key} tile of the margin from the region at z15 and deeper, whole world tiles at a time`, () => {
      const top = layerIn(WORLD_WITH_SLOPE, key)!.maxzoom;
      let region = 0;
      let world = 0;
      const [x13, y13] = [7946, 5213];
      for (let x = x13 - 2; x <= x13 + 14; x++)
        for (let y = y13 - 4; y <= y13 + 24; y++) {
          const owner = (z: number, tx: number, ty: number) =>
            terrainTileSource(SIM_NZ, WORLD_WITH_SLOPE, [], key, z, tx, ty);
          // The world's own tile is absent past its deepest zoom (it is drawn
          // larger), so only the region's ownership is compared.
          const parent = owner(top, x, y) === "statewide";
          for (const z of [15, 16]) {
            const d = 2 ** (z - top);
            for (const [dx, dy] of [
              [0, 0],
              [d - 1, d - 1],
              [d - 1, 0],
              [0, d - 1],
            ])
              expect(
                owner(z, x * d + dx, y * d + dy) === "statewide",
                `z${z} ${x},${y}`,
              ).toBe(parent);
          }
          if (parent) region++;
          else world++;
        }
      // Floors: both owners were met, and the margin is more than the data's
      // own box (a tile of the claim's rim past the data).
      expect(region).toBeGreaterThanOrEqual(15);
      expect(world).toBeGreaterThan(30);
      const { x, y } = tileAt(MAKARORA[0], -44.115, 15);
      expect(
        terrainTileSource(SIM_NZ, WORLD_WITH_SLOPE, [], key, 15, x, y),
      ).toBe("statewide");
    });

    // Mutation: answer "world" without the zoom test, and the renderer never
    // falls back to the parent over the ground the region leaves.
    it(`leaves a ${key} tile past the world's zooms to its parent outside the region`, () => {
      const world = layerIn(WORLD_WITH_SLOPE, key)!;
      expect(answer(key, BETWEEN, world.maxzoom)).toBe("world");
      expect(answer(key, BETWEEN, world.maxzoom + 1)).toBe("absent");
      expect(answer(key, BETWEEN, world.minzoom - 1)).toBe("absent");
    });
  }

  // Mutation: drop `z >= mine.minzoom` from the region's branch, and a map
  // zoomed out over it draws nothing where the world has tiles.
  it("reads the world below the region's first zoom", () => {
    const late: Region = {
      ...SIM_NZ,
      terrain: {
        ...SIM_NZ.terrain,
        hillshade: { ...SIM_NZ.terrain.hillshade!, minzoom: 13 },
      },
    };
    const where = (z: number) =>
      answer("hillshade", MAKARORA, z, [], WORLD_WITH_SLOPE, late);
    expect(where(12)).toBe("world");
    expect(where(13)).toBe("statewide");
  });

  // Mutation: read the world's hillshade archive for every `key`, and the
  // router asks a world that declares no slope for slope tiles it has not got.
  it("leaves a layer the world lacks to the region alone", () => {
    expect(answer("slope", BETWEEN, 12, [], SIM_WORLD)).toBe("statewide");
    expect(answer("hillshade", BETWEEN, 12, [], SIM_WORLD)).toBe("world");
  });

  // Mutations: take no area in `terrainTileSource` (a tile in an area then
  // shades twice), or only an area inside the claim (an area whose box runs
  // past the border is drawn from the world's tile).
  it("reads a tile an area holds from the area, before the region and the world", () => {
    const held = area({});
    expect(answer("hillshade", MAKARORA, 15, [held])).toBe("a");
    expect(answer("slope", MAKARORA, 16, [held])).toBe("a");
    // Past its deepest zoom: the parent draws, not the region's.
    expect(answer("hillshade", MAKARORA, 17, [held])).toBe("absent");
    // An area whose range lies outside the claim still answers its tiles.
    const away = area({
      tiles15: [
        tileAt(BETWEEN[0], BETWEEN[1], 15).x & ~1,
        tileAt(BETWEEN[0], BETWEEN[1], 15).y & ~1,
        (tileAt(BETWEEN[0], BETWEEN[1], 15).x & ~1) + 1,
        (tileAt(BETWEEN[0], BETWEEN[1], 15).y & ~1) + 1,
      ],
    });
    expect(answer("hillshade", BETWEEN, 15, [away])).toBe("a");
  });

  // Mutation: take the claim path whenever a world is given
  // (`!theirs && !world` in place of `!theirs`), and NSW's tiles are read
  // differently from today's where the world declares nothing (prod).
  it("answers as terrainTileArchive does where the world has no archive", () => {
    const bare = { ...SIM_WORLD, terrain: {} };
    const held = area({});
    let checked = 0;
    for (const world of [null, bare])
      for (const key of ["hillshade", "slope"] as const)
        for (const z of [6, 8, 10, 12, 13, 14, 15, 16, 17])
          for (const at of [MAKARORA, BETWEEN, KAUAERANGA]) {
            const { x, y } = tileAt(at[0], at[1], z);
            const layer = key === "hillshade" ? "heights" : "slope";
            const mine = layerIn(SIM_NZ, key)!;
            expect(terrainTileSource(SIM_NZ, world, [held], key, z, x, y)).toBe(
              terrainTileArchive([held], layer, z, x, y, mine.maxzoom),
            );
            checked++;
          }
    expect(checked).toBeGreaterThan(100);
  });

  // Mutation: drop the `world.id !== region.id` test, and the world's own
  // entry, which claims nothing, answers "world" for every tile.
  it("reads the world's own tiles from the world, with nothing under it", () => {
    const { x, y } = tileAt(BETWEEN[0], BETWEEN[1], 10);
    expect(
      terrainTileSource(SIM_WORLD, SIM_WORLD, [], "hillshade", 10, x, y),
    ).toBe("statewide");
  });

  // Mutation: cache one claim for every archive (a single key in `claims`),
  // and Utah's tiles are told apart by New Zealand's rings.
  it("tells one region's ground from another's", () => {
    const utah = tileAt(-112.945, 37.285, 13);
    expect(
      terrainTileSource(
        SIM_UTAH,
        SIM_WORLD,
        [],
        "hillshade",
        13,
        utah.x,
        utah.y,
      ),
    ).toBe("statewide");
    expect(
      terrainTileSource(SIM_NZ, SIM_WORLD, [], "hillshade", 13, utah.x, utah.y),
    ).toBe("world");
  });
});

describe("every region's hillshade", () => {
  // Mutation: point a simulated region's hillshade at an archive of its own
  // (`archivePath: heights.archivePath` in `simTerrain`), and Logjam Web's
  // router reads that archive as heights.
  it("is its heights archive, which is how the router reads it", () => {
    let checked = 0;
    for (const region of [...REGIONS, WORLD, ...SIM_REGIONS, SIM_WORLD]) {
      const { heights, hillshade } = region.terrain;
      if (!heights || !hillshade) continue;
      expect(hillshade.archivePath, region.id).toBe(heights.archivePath);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(4);
  });

  // Mutations: declare a simulated region's hillshade or slope archive at
  // maxzoom 13 (`simTerrain`), and its source per zoom below z15 draws nothing
  // at z14 (`routeTerrain`'s `below`); declare the simulated world's hillshade
  // maxzoom below a region's `minzoom`, and the world's bands end before the
  // region's source starts, so the region is drawn under the world's last
  // tile; declare the simulated world's hillshade `minzoom` below the
  // region's, and a world band is drawn where the one fade from the region's
  // first zoom (`hillshadeShading`) leaves it invisible.
  it("reaches z14, and the world's starts where the region's does and reaches the region's first zoom", () => {
    let archives = 0;
    for (const region of [...REGIONS, ...SIM_REGIONS])
      for (const key of ["hillshade", "slope"] as const) {
        const mine = layerIn(region, key);
        if (!mine) continue;
        expect(mine.maxzoom, `${region.id} ${key}`).toBeGreaterThanOrEqual(14);
        archives++;
      }
    expect(archives).toBeGreaterThanOrEqual(6);
    // Each region against the world of its own setting: prod's declares none.
    let pairs = 0;
    for (const [regions, world] of [
      [REGIONS, WORLD],
      [SIM_REGIONS, SIM_WORLD],
    ] as const)
      for (const region of regions)
        for (const key of ["hillshade", "slope"] as const) {
          const mine = layerIn(region, key);
          const theirs = layerIn(world, key);
          if (!mine || !theirs) continue;
          expect(theirs.maxzoom, `${region.id} ${key}`).toBeGreaterThanOrEqual(
            mine.minzoom,
          );
          if (key === "hillshade")
            expect(theirs.minzoom, region.id).toBeGreaterThanOrEqual(
              mine.minzoom,
            );
          pairs++;
        }
    expect(pairs).toBeGreaterThanOrEqual(2);
  });
});
