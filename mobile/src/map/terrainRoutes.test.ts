import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimAt,
  claimMeets,
  hillshadeExaggeration,
  layerIn,
  NSW_REGION,
  TERRAIN_ROUTED_FROM,
  terrainTileArchive,
  type SharpenedArea,
  type TileRange,
} from "@logjam/shared";

import {
  hillshadeShading,
  terrainRoutes,
  tilesInside,
  tilesOutside,
  tileRectBounds,
  tileRectCovering,
  type TerrainRoute,
  type TileRect,
} from "./terrainRoutes";

// Made-up areas: a 1 m one overlapping an older 2 m one (the 1 m one ranks
// first), a third beside the 2 m one on the same rows, and a fourth with no
// contour archive, away from them all.
const area = (
  id: string,
  zmax: 16 | 17,
  tiles15: [number, number, number, number],
  contours = true,
): SharpenedArea => ({
  id,
  zmax,
  tiles15,
  coverage: [0, 0, 0, 0],
  contours,
  credit: "Made-up credit",
  createdAt: "2026-10-01T00:00:00Z",
});
const FINE = area("fine", 17, [100, 200, 103, 203]);
const COARSE = area("coarse", 16, [102, 202, 105, 205]);
const BESIDE = area("beside", 16, [106, 202, 107, 205]);
const BARE = area("bare", 16, [300, 300, 301, 301], false);
const AREAS = [COARSE, BARE, BESIDE, FINE];

const holds = (route: TerrainRoute<SharpenedArea>, x: number, y: number) =>
  x >= route.tiles[0] &&
  x <= route.tiles[2] &&
  y >= route.tiles[1] &&
  y <= route.tiles[3];

describe("terrainRoutes", () => {
  for (const layer of ["heights", "slope", "contours"] as const) {
    // Red if a route widens across archives, or an area drops out of a layer.
    it(`gives each ${layer} tile the archive terrainTileArchive picks, from one route`, () => {
      const z = TERRAIN_ROUTED_FROM[layer];
      const shift = 15 - z;
      const routes = terrainRoutes(AREAS, layer);
      // Around the first three areas, and around the fourth: every tile in
      // between is statewide, and a gap test is the coverage test below.
      for (const [x0, y0, x1, y1] of [
        [96, 196, 110, 210],
        [296, 296, 305, 305],
      ])
        for (let x = (x0 >> shift) - 1; x <= x1 >> shift; x++)
          for (let y = (y0 >> shift) - 1; y <= y1 >> shift; y++) {
            const owners = routes.filter((r) => holds(r, x, y));
            expect(owners).toHaveLength(1);
            expect(owners[0].archive).toBe(
              terrainTileArchive(AREAS, layer, z, x, y, 15),
            );
          }
    });

    // Red if terrainTileArchive routes from a zoom other than
    // TERRAIN_ROUTED_FROM, or an area's tiles are not its range's descendants.
    it(`draws each deeper ${layer} tile from its route's archive, larger past that archive's deepest zoom`, () => {
      const from = TERRAIN_ROUTED_FROM[layer];
      const shift = 15 - from;
      const routes = terrainRoutes(AREAS, layer);
      for (let z = from + 1; z <= 18; z++) {
        const s = 2 ** (z - from);
        for (let x = (98 >> shift) - 1; x <= 108 >> shift; x++)
          for (let y = (198 >> shift) - 1; y <= 208 >> shift; y++) {
            const [route] = routes.filter((r) => holds(r, x, y));
            const answer = terrainTileArchive(
              AREAS,
              layer,
              z,
              x * s + s - 1,
              y * s,
              15,
            );
            if (answer !== "absent") expect(route.archive).toBe(answer);
            // Absent: the route's archive stops above z, and MapLibre draws
            // its deepest tile larger, as Logjam Web draws the parent.
            else
              expect(
                route.archive === "statewide" || route.archive.zmax < z,
              ).toBe(true);
          }
      }
    });

    // Red if a route widens across archives (two routes then hold one tile).
    it(`covers the world at z${TERRAIN_ROUTED_FROM[layer]} with ${layer} routes that never overlap`, () => {
      const z = TERRAIN_ROUTED_FROM[layer];
      const routes = terrainRoutes(AREAS, layer);
      const size = ({ tiles: [x0, y0, x1, y1] }: TerrainRoute<SharpenedArea>) =>
        (x1 - x0 + 1) * (y1 - y0 + 1);
      expect(routes.reduce((sum, r) => sum + size(r), 0)).toBe(4 ** z);
      for (const a of routes)
        for (const b of routes)
          if (a !== b)
            expect(
              a.tiles[0] <= b.tiles[2] &&
                b.tiles[0] <= a.tiles[2] &&
                a.tiles[1] <= b.tiles[3] &&
                b.tiles[1] <= a.tiles[3],
            ).toBe(false);
    });
  }

  it("reads one statewide route when there are no areas", () => {
    expect(terrainRoutes([], "slope")).toEqual([
      { archive: "statewide", tiles: [0, 0, 2 ** 15 - 1, 2 ** 15 - 1] },
    ]);
  });

  it("gives an area with no contour archive the statewide contours", () => {
    const routes = terrainRoutes([BARE], "contours");
    expect(routes.every((r) => r.archive === "statewide")).toBe(true);
  });
});

// A region's claim, two boxes of z15 tiles, one of them round COARSE's range
// so the areas and the claim cut each other.
const CLAIM: readonly TileRange[] = [
  [98, 198, 109, 207],
  [140, 150, 150, 160],
];

describe("terrainRoutes with a claim", () => {
  // Mutations: drop the `claim` ranges from `terrainRoutes`' cuts (a rectangle
  // then widens across its edge), or return the answer whatever `claimMeets`
  // says (the world's ground is kept).
  for (const layer of ["heights", "slope"] as const)
    it(`gives each ${layer} tile of the claim the archive terrainTileArchive picks, and none outside it`, () => {
      const routes = terrainRoutes(AREAS, layer, CLAIM);
      let inside = 0;
      for (let x = 90; x <= 155; x++)
        for (let y = 145; y <= 212; y++) {
          const owners = routes.filter((r) => holds(r, x, y));
          const area = terrainTileArchive(AREAS, layer, 15, x, y, 15);
          const claimed =
            claimMeets(CLAIM, 15, x, y) ||
            (typeof area !== "string" && area !== undefined);
          expect(owners.length, `${x},${y}`).toBe(claimed ? 1 : 0);
          if (claimed) {
            expect(owners[0].archive).toBe(area);
            inside++;
          }
        }
      expect(inside).toBeGreaterThan(120);
    });

  // Mutation: drop a route that is an area's where the claim is not met, and
  // an area whose range lies outside the claim is counted as the world's.
  it("still routes an area outside the claim", () => {
    const routes = terrainRoutes([BARE, FINE], "heights", CLAIM);
    expect(routes.some((r) => r.archive === FINE)).toBe(true);
    expect(routes.some((r) => r.archive === BARE)).toBe(true);
  });
});

// The tiles of zoom `z` wholly inside a range of CLAIM, one by one.
const insideClaim = (z: number, x: number, y: number) =>
  CLAIM.some((range) => {
    const h = claimAt(range, z);
    return !!h && x >= h[0] && x <= h[2] && y >= h[1] && y <= h[3];
  });
const ownersOf = (rects: readonly TileRect[], x: number, y: number) =>
  rects.filter((r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);

describe("tilesInside and tilesOutside", () => {
  // Mutations: read a range at the wrong zoom (`claimAt(range, h + 1)` in
  // `tilesInside`, `claimAt(h, z + 1, round)` in `tilesOutside`), or cut at the
  // edge of a range and not one past it (`r[hi]` for `r[hi] + 1` in `cut`).
  it("split the tiles of a zoom into those wholly inside the claim and those that are not, once each", () => {
    let inside = 0;
    let outside = 0;
    for (const z of [11, 12, 13, 14, 15]) {
      const ins = tilesInside(z, CLAIM);
      const outs = tilesOutside(z, CLAIM);
      const pad = 3;
      const s = 15 - z;
      for (let x = Math.max((98 >> s) - pad, 0); x <= (150 >> s) + pad; x++)
        for (
          let y = Math.max((150 >> s) - pad, 0);
          y <= (207 >> s) + pad;
          y++
        ) {
          const held = insideClaim(z, x, y);
          expect(ownersOf(ins, x, y).length, `in z${z} ${x},${y}`).toBe(
            held ? 1 : 0,
          );
          expect(ownersOf(outs, x, y).length, `out z${z} ${x},${y}`).toBe(
            held ? 0 : 1,
          );
          if (held) inside++;
          else outside++;
        }
    }
    // Floors: both sides were checked, and a coarse zoom holds none at all.
    expect(inside).toBeGreaterThan(40);
    expect(outside).toBeGreaterThan(100);
    expect(tilesInside(11, CLAIM)).toEqual([]);
  });

  // Mutation: round a hole in (drop `round` from `claimAt` in `tilesOutside`),
  // and the world is drawn over a tile the region draws from z15, the
  // two shadings the "out" rounding is for.
  it("leaves out every tile a hole meets with 'out'", () => {
    const outs = tilesOutside(11, CLAIM, "out");
    let met = 0;
    for (let x = 3; x < 13; x++)
      for (let y = 6; y < 16; y++) {
        const hole = CLAIM.some(
          (h) =>
            x << 4 <= h[2] &&
            ((x + 1) << 4) - 1 >= h[0] &&
            y << 4 <= h[3] &&
            ((y + 1) << 4) - 1 >= h[1],
        );
        if (hole) met++;
        expect(ownersOf(outs, x, y).length).toBe(hole ? 0 : 1);
      }
    expect(met).toBeGreaterThan(3);
  });

  // Mutation: judge at the tile's own zoom whatever `judgedAt` says (drop
  // `Math.min(z, judgedAt)` for `z` in `tilesInside`), and a z14 tile whose z13
  // parent is only partly inside the claim is drawn beside the world's z13
  // tile, which covers it.
  it("keeps a deeper zoom to the tiles whose ancestor at `judgedAt` is inside", () => {
    const deep = tilesInside(14, CLAIM, 13);
    const own = tilesInside(14, CLAIM);
    let kept = 0;
    for (let x = 0; x < 2 ** 14; x += 1) {
      if (x < 2 * 25 - 4 || x > 2 * 40) continue;
      for (let y = 2 * 37 - 4; y <= 2 * 52; y++) {
        const parent = insideClaim(13, x >> 1, y >> 1);
        expect(ownersOf(deep, x, y).length, `${x},${y}`).toBe(parent ? 1 : 0);
        if (parent) kept++;
      }
    }
    expect(kept).toBeGreaterThan(20);
    // Fewer than at its own zoom: the claim's edge tiles of z14 are the world's.
    const count = (rects: TileRect[]) =>
      rects.reduce((n, r) => n + (r[2] - r[0] + 1) * (r[3] - r[1] + 1), 0);
    expect(count(deep)).toBeLessThan(count(own));
  });

  // Mutation: return no rectangle for an empty hole list, and the world's
  // tier is drawn nowhere where a region has no claim.
  it("covers the whole zoom with no hole", () => {
    expect(tilesOutside(9, [])).toEqual([[0, 0, 511, 511]]);
    expect(tilesInside(9, [])).toEqual([]);
  });
});

describe("hillshadeShading", () => {
  // Mutation: write the paint in `MapScreen.tsx` as a per-source one again
  // (`hillshadeShading(Math.max(r.layerMinZoom ?? 0, hillshadeMinZoom))` in the
  // layer's own `paint`), and each band of the world tier fades in from 0 at
  // every zoom it is visible.
  it("is the one fade from the region's first zoom, for every hillshade source", () => {
    const screen = readFileSync(join(__dirname, "MapScreen.tsx"), "utf8");
    const paints = screen.split('"hillshade-exaggeration":').slice(1);
    expect(paints.length).toBeGreaterThanOrEqual(1);
    for (const paint of paints)
      expect(paint.startsWith(" hillshadeShading(hillshadeMinZoom),")).toBe(
        true,
      );
    expect(hillshadeShading(8)).toEqual(hillshadeExaggeration(8));
  });

  // Mutation: declare NSW's hillshade `minzoom` at 15 (`terrain.hillshade` in
  // regions.ts), and an area's ground over NSW is shaded dimmer at z15 than
  // the statewide ground beside it: the dip the one fade removes.
  it("shades an area's z15 and z16 ground over NSW at the statewide strength", () => {
    const fade = hillshadeShading(
      layerIn(NSW_REGION, "hillshade")!.minzoom,
    ) as unknown as [string, unknown, unknown, ...number[]];
    const [, , , zoom0, from, zoom1, to] = fade;
    const at = (z: number) =>
      from +
      (to - from) * Math.min(1, Math.max(0, (z - zoom0) / (zoom1 - zoom0)));
    expect(at(14)).toBe(0.5);
    expect(at(15)).toBe(0.5);
    expect(at(16)).toBe(0.5);
    expect(zoom0).toBeLessThan(15);
  });
});

describe("tileRectBounds", () => {
  // Back from degrees to tiles, as MapLibre does when it reads `bounds`.
  const tileX = (lon: number, z: number) =>
    Math.floor(((lon + 180) / 360) * 2 ** z);
  const tileY = (lat: number, z: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(
      ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z,
    );
  };

  // Red if the bounds are not drawn in: the neighbouring row is then inside.
  it("holds the rectangle's tiles and none of their neighbours, at every zoom to z17", () => {
    const rect = [30062, 19646, 30065, 19649] as const;
    const [west, south, east, north] = tileRectBounds(15, rect);
    for (let z = 15; z <= 17; z++) {
      const s = 2 ** (z - 15);
      expect(tileX(west, z)).toBe(rect[0] * s);
      expect(tileX(east, z)).toBe((rect[2] + 1) * s - 1);
      expect(tileY(north, z)).toBe(rect[1] * s);
      expect(tileY(south, z)).toBe((rect[3] + 1) * s - 1);
    }
  });
});

describe("tileRectCovering", () => {
  // Red if the inverse drifts from tileRectBounds: an area clip saved as its
  // bounds would read back as a rectangle a tile wider or narrower.
  it("reads a rectangle's bounds back as the rectangle", () => {
    for (const rect of [
      [30062, 19646, 30065, 19649],
      [30064, 19652, 30067, 19655],
      [0, 0, 1, 1],
    ] as const)
      expect(tileRectCovering(15, tileRectBounds(15, rect))).toEqual(rect);
  });
});
