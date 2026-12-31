import { describe, expect, it } from "vitest";
import {
  noMapDataNotice,
  noMapDataShade,
  shadeOutside,
  type Shade,
} from "./noMapData.js";
import {
  NSW_REGION,
  regionHolds,
  WORLDS_WITH_SIMULATED,
  type Ring,
} from "./regions.js";
import { SIM_NZ, SIM_REGIONS } from "./simRegions.js";

const [EMPTY_WORLD, SIM_WORLD] = WORLDS_WITH_SIMULATED;

/** How many of the shade's pieces hold a point. */
function pieces(shade: Shade, lon: number, lat: number): number {
  return shade.geometry.coordinates.filter(([ring]) =>
    regionHolds({ ...NSW_REGION, borders: [ring!] }, lon, lat),
  ).length;
}

/** Points off any border vertex, over the whole world. */
const grid: [number, number][] = [];
for (let lon = -179.137; lon < 180; lon += 3.71)
  for (let lat = -84.093; lat < 85; lat += 2.93) grid.push([lon, lat]);
// Finer round NSW, where the border is.
for (let lon = 139.013; lon < 156; lon += 0.217)
  for (let lat = -39.017; lat < -26; lat += 0.193) grid.push([lon, lat]);

describe("noMapDataShade", () => {
  // Mutation: draw the region's bounding box in place of its border, or drop a
  // band, and ground in Victoria reads as covered or ground in NSW as not.
  it("covers every point outside the borders once, and none inside", () => {
    const shade = noMapDataShade([NSW_REGION], EMPTY_WORLD)!;
    expect(grid.length).toBeGreaterThan(5_000);
    const wrong = grid.filter(
      ([lon, lat]) =>
        pieces(shade, lon, lat) !== (regionHolds(NSW_REGION, lon, lat) ? 0 : 1),
    );
    expect(wrong).toEqual([]);
    expect(pieces(shade, 150.31, -33.7)).toBe(0);
    expect(pieces(shade, 144.96, -37.81)).toBe(1);
  });

  // Mutation: read the first region alone, and a second region is washed.
  it("leaves out every region", () => {
    const shade = noMapDataShade([NSW_REGION, ...SIM_REGIONS], EMPTY_WORLD)!;
    const [lon, lat] = SIM_NZ.view.center;
    expect(pieces(shade, lon, lat)).toBe(0);
    expect(pieces(shade, 150.31, -33.7)).toBe(0);
  });

  // Mutation: drop the `declaresAnything` check, and a world tier's own ground
  // is washed as having no data.
  it("is null once the world declares data", () => {
    expect(noMapDataShade([NSW_REGION], SIM_WORLD)).toBeNull();
  });
});

describe("shadeOutside", () => {
  const box = (w: number, s: number, e: number, n: number): Ring => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ];

  // Mutation: set `cursor = north` whatever it was, and the ground of a ring
  // above a smaller one inside it is washed.
  it("leaves out ground two overlapping rings share", () => {
    const shade = shadeOutside([box(10, 10, 20, 20), box(15, 12, 25, 30)]);
    for (const [lon, lat] of [
      [17, 15],
      [12, 11],
      [24, 29],
      [17, 25],
    ] as const)
      expect(pieces(shade, lon, lat)).toBe(0);
    expect(pieces(shade, 12, 25)).toBe(1);
    const nested = shadeOutside([box(10, 10, 20, 20), box(12, 12, 14, 14)]);
    expect(pieces(nested, 13, 17)).toBe(0);
  });

  // Mutation: raise SHADE_PIECE to 360, and the fill fails to render on a phone.
  it("cuts no piece wider or taller than 30 degrees", () => {
    const rings = shadeOutside([]).geometry.coordinates.map(([ring]) => ring!);
    expect(rings.length).toBeGreaterThan(0);
    for (const [sw, , ne] of rings) {
      expect(ne![0] - sw![0]).toBeLessThanOrEqual(30.001);
      expect(ne![1] - sw![1]).toBeLessThanOrEqual(30.001);
    }
  });
});

describe("noMapDataNotice", () => {
  // Mutation: name NSW in the message, and a second region is left out of it.
  it("names every region covered", () => {
    expect(noMapDataNotice([NSW_REGION])).toBe(
      "Logjam has no map data here. It covers New South Wales.",
    );
    expect(noMapDataNotice([NSW_REGION, SIM_NZ])).toContain(SIM_NZ.fullName);
  });
});
