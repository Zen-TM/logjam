import { describe, expect, it } from "vitest";

import { lonLatToTile } from "./mapRegionEstimate.js";
import { layerIn, type Region } from "./regions.js";
import { terrainTileArchive, type SharpenedArea } from "./sharpen.js";
import { SIM_NZ, SIM_UTAH, SIM_WORLD } from "./simRegions.js";
import {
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
  // Mutation: claim the archive's coverage box instead of the border rings'
  // boxes, and the sea between New Zealand's two islands is the region's.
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

  // Mutation: leave the archive's coverage out of the cut, and a ring that
  // reaches past what the archive was built for claims tiles it cannot read.
  it("stops at the archive's coverage", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const coverage = [169.25, -44.08, 169.27, -44.06] as const;
    const nw = tileAt(coverage[0], coverage[3], 15);
    const se = tileAt(coverage[2], coverage[1], 15);
    expect(regionClaim(SIM_NZ, { ...hillshade, coverage })).toEqual([
      [nw.x, nw.y, se.x, se.y],
    ]);
  });

  // Mutation: count a ring that only touches the coverage's edge from outside.
  it("drops a ring outside the archive's coverage", () => {
    const hillshade = layerIn(SIM_NZ, "hillshade")!;
    const elsewhere = { ...hillshade, coverage: [0, 0, 1, 1] as const };
    expect(regionClaim(SIM_NZ, elsewhere)).toEqual([]);
  });
});

describe("claimMeets", () => {
  // Mutation: read a shallow tile's x and y as z15 ones, or a deep tile's as
  // its own: either misses the ground the claim is over.
  it("asks a tile of any zoom against the z15 ranges", () => {
    const ranges = regionClaim(SIM_NZ, layerIn(SIM_NZ, "slope")!);
    for (const z of [8, 11, 15, 16, 17]) {
      const { x, y } = tileAt(MAKARORA[0], MAKARORA[1], z);
      expect(claimMeets(ranges, z, x, y)).toBe(true);
      expect(claimMeets(ranges, z, x + 4 * 2 ** (z - 8), y)).toBe(false);
    }
  });

  // Mutation: round a shallow tile's range in (>> on the far edge only).
  it("agrees with claimAt, the range a source's bounds are drawn from", () => {
    const [range] = regionClaim(SIM_NZ, layerIn(SIM_NZ, "slope")!);
    for (const z of [8, 10, 12, 14, 15]) {
      const [x0, y0, x1, y1] = claimAt(range!, z);
      for (let x = x0 - 1; x <= x1 + 1; x++)
        for (let y = y0 - 1; y <= y1 + 1; y++)
          expect(claimMeets([range!], z, x, y)).toBe(
            x >= x0 && x <= x1 && y >= y0 && y <= y1,
          );
    }
  });
});

describe("terrainTileSource", () => {
  for (const key of ["hillshade", "slope"] as const) {
    // Mutations: answer the region where it does not meet the claim (the world
    // tier disappears round it), or the world inside it (two shadings).
    it(`reads a ${key} tile inside the region from the region and one outside from the world`, () => {
      for (const z of [9, 12, 15, 16])
        expect(answer(key, MAKARORA, z)).toBe(
          z > layerIn(SIM_NZ, key)!.maxzoom ? "absent" : "statewide",
        );
      expect(answer(key, BETWEEN, 9)).toBe("world");
      expect(answer(key, BETWEEN, 13)).toBe("world");
      expect(answer(key, KAUAERANGA, 12)).toBe("statewide");
    });

    // Mutation: ask the world for a zoom it has no tiles at, and the renderer
    // never falls back to the parent over the ground the region leaves.
    it(`leaves a ${key} tile past the world's zooms to its parent outside the region`, () => {
      const world = layerIn(WORLD_WITH_SLOPE, key)!;
      expect(answer(key, BETWEEN, world.maxzoom)).toBe("world");
      expect(answer(key, BETWEEN, world.maxzoom + 1)).toBe("absent");
      expect(answer(key, BETWEEN, world.minzoom - 1)).toBe("absent");
    });
  }

  // Mutation: let the region answer below its own first zoom, and a map
  // zoomed out over it draws nothing where the world has tiles.
  it("reads the world below the region's first zoom", () => {
    const late: Region = {
      ...SIM_NZ,
      terrain: {
        ...SIM_NZ.terrain,
        hillshade: { ...SIM_NZ.terrain.hillshade!, minzoom: 11 },
      },
    };
    const where = (z: number) =>
      answer("hillshade", MAKARORA, z, [], WORLD_WITH_SLOPE, late);
    expect(where(10)).toBe("world");
    expect(where(11)).toBe("statewide");
  });

  // Mutation: let a world that declares only the other layer answer this one
  // (the slope bands would draw nothing outside the region, where the region
  // has no tile either way, but the router would read a file that is not
  // there).
  it("leaves a layer the world lacks to the region alone", () => {
    expect(answer("slope", BETWEEN, 12, [], SIM_WORLD)).toBe("statewide");
    expect(answer("hillshade", BETWEEN, 12, [], SIM_WORLD)).toBe("world");
  });

  // Mutation: let the region win over an area (a tile in an area then shades
  // twice), or the world win over one outside the claim (an area whose box
  // runs past the border).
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

  // Mutation: let the world's presence change an answer where it declares
  // nothing (prod: EMPTY_WORLD), and NSW's tiles are read differently from
  // today's.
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

  // Mutation: a region drawn as its own world (the world entry's tiles),
  // which would claim nothing and answer "world" for every tile.
  it("reads the world's own tiles from the world, with nothing under it", () => {
    const { x, y } = tileAt(BETWEEN[0], BETWEEN[1], 10);
    expect(
      terrainTileSource(SIM_WORLD, SIM_WORLD, [], "hillshade", 10, x, y),
    ).toBe("statewide");
  });

  // Mutation: key the claim on the region and not its archive, and Utah's
  // tiles are told apart by New Zealand's rings.
  it("tells one region's ground from another's", () => {
    const utah = tileAt(-112.945, 37.285, 12);
    expect(
      terrainTileSource(
        SIM_UTAH,
        SIM_WORLD,
        [],
        "hillshade",
        12,
        utah.x,
        utah.y,
      ),
    ).toBe("statewide");
    expect(
      terrainTileSource(SIM_NZ, SIM_WORLD, [], "hillshade", 12, utah.x, utah.y),
    ).toBe("world");
  });
});
