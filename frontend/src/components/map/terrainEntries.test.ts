import {
  contourClaim,
  layerIn,
  NSW_REGION,
  TERRAIN_LAYER_KEYS,
  type Region,
  type SharpenedOverlay,
  SIM_NZ,
  SIM_UTAH,
  SIM_WORLD,
  WORLD,
} from "@logjam/shared";
import { describe, expect, it } from "vitest";

import { terrainEntryId, terrainKeyOf } from "./layerOrder";
import { routedAttribution, WORLD_BOUNDS } from "./terrainRouter";
import { terrainEntries } from "./terrainEntries";
import { WEATHER_CREDIT_HTML } from "./weatherLayers";

// A made-up area: z15 tiles 30100–30103 × 19654–19657, to z16, in NSW.
const area: SharpenedOverlay = {
  id: "a1",
  zmax: 16,
  tiles15: [30100, 19654, 30103, 19657],
  coverage: [150.7, -33.8, 150.72, -33.78],
  contours: true,
  credit: "Elevation: a survey <made up> & credited.",
  createdAt: "2026-10-24T00:00:00.000Z",
  heightsUrl: "https://bucket.test/h?sig",
  slopeUrl: "https://bucket.test/s?sig",
  contoursUrl: "https://bucket.test/c?sig",
};

const origin = window.location.origin;

describe("terrainEntries", () => {
  // Mutation: read NSW's archives whatever the region, and a map over another
  // region draws NSW's tiles from its own source.
  it("reads each layer from the region's own archive", () => {
    for (const region of [NSW_REGION, SIM_NZ]) {
      const entries = terrainEntries(region, []);
      for (const key of [
        "contours",
        "slope",
        "land",
        "fire",
        "coverage",
      ] as const)
        expect(entries[key]?.pmtilesUrl).toBe(
          `${origin}/${region.terrain[key]!.archivePath}`,
        );
      expect(entries.hillshade?.pmtilesUrl).toBe(
        `${origin}/${region.terrain.heights!.archivePath}`,
      );
    }
  });

  // Mutation: keep an entry for a layer the region lacks, or draw a group over
  // no region, and the map adds a source whose archive does not exist (its
  // failure toasts "map file is missing").
  it("has no entry for a layer the region lacks, and none over no region", () => {
    expect(Object.keys(terrainEntries(SIM_UTAH, [])).sort()).toEqual([
      "contours",
      "fire",
      "hillshade",
      "land",
      "slope",
    ]);
    expect(Object.keys(terrainEntries(SIM_WORLD, []))).toEqual([
      "contours",
      "hillshade",
    ]);
    expect(terrainEntries(null, [area])).toEqual({});
  });

  // Mutation: build an entry's id from anything but `terrainEntryId`, or put a
  // dash in it, and Map.tsx cannot tell which layer a source is, or splits the
  // id at the dash into the wrong layers.
  // Also return no entries at all, and the floor on layers checked fails
  // where a loop that skips an absent entry would pass.
  it("names each entry so its layer is read back from the id", () => {
    let checked = 0;
    for (const region of [NSW_REGION, SIM_NZ, SIM_UTAH]) {
      const entries = terrainEntries(region, [area]);
      for (const key of TERRAIN_LAYER_KEYS) {
        if (!layerIn(region, key)) continue;
        const entry = entries[key];
        expect(entry, `${region.id} ${key}`).toBeDefined();
        expect(entry!.id).toBe(terrainEntryId(region, key));
        expect(entry!.id).not.toContain("-");
        expect(terrainKeyOf(entry!.id)).toBe(key);
        checked++;
      }
    }
    // Every layer of NSW (seven, with Weather) and SIM_NZ (six), and
    // SIM_UTAH's five: a loop that found nothing to check would pass.
    expect(checked).toBe(7 + 6 + 5);
  });

  // Mutation: build the Weather entry for every region, or give it another id,
  // and a map over New Zealand adds a forecast source nothing publishes, or
  // Logjam Web's layer ids stop being the ones it has always drawn.
  it("has a Weather entry only where the region declares a forecast", () => {
    const weather = terrainEntries(NSW_REGION, []).weather;
    expect(weather).toEqual({
      id: "nswweather",
      pmtilesUrl: `${window.location.origin}/master/weather/v1/`,
      format: "weather",
      attribution: WEATHER_CREDIT_HTML,
    });
    expect(terrainEntries(SIM_NZ, []).weather).toBeUndefined();
    expect(terrainEntries(null, []).weather).toBeUndefined();
  });

  // Mutation: credit Land from NSW's archive whatever the region (the entry's
  // `attribution` read from `NSW_REGION.terrain.land`), and a map over another
  // region credits New South Wales's tenure data on its own data.
  it("credits each region's Land with its own credit", () => {
    for (const region of [NSW_REGION, SIM_NZ]) {
      const credit = region.terrain.land!.creditHtml;
      expect(terrainEntries(region, [])["land"]?.attribution).toBe(credit);
    }
    expect(SIM_NZ.terrain.land!.creditHtml).not.toBe(
      NSW_REGION.terrain.land.creditHtml,
    );
  });

  // Mutation: share one id across regions, and crossing into another region
  // keeps the first region's source under the second's layers.
  it("gives a region's entries ids no other region's has", () => {
    const ids = [NSW_REGION, SIM_NZ, SIM_UTAH].flatMap((region) =>
      Object.values(terrainEntries(region, [])).map((entry) => entry.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Mutation: route every user's terrain, and a user with no area reads
  // every Terrain tile through the router for nothing.
  it("reads no tile through the router for a user with no area", () => {
    for (const entry of Object.values(terrainEntries(NSW_REGION, [])))
      expect(entry.tiles).toBeUndefined();
  });

  // Mutation: take `deepest` alone for the routed zoom (drop the
  // `archive.maxzoom` floor), and a region whose archive holds z17 beside an
  // area that stops at z16 is never asked for its z17 tiles.
  it("routes to the region's own top zoom where an area stops shallower", () => {
    const nzArea = {
      ...area,
      coverage: [169.22, -44.08, 169.24, -44.06] as const,
    };
    const entries = terrainEntries(SIM_NZ, [nzArea]);
    expect(SIM_NZ.terrain.slope!.maxzoom).toBe(17);
    expect(entries.slope?.tiles?.maxzoom).toBe(17);
    expect(entries.hillshade?.tiles?.maxzoom).toBe(17);
    expect(entries.contours?.tiles?.maxzoom).toBe(14);
  });

  // Mutations: a routed source that stops at z15 (the area's z16 is never
  // asked for), contours past z14, or the survey's credit left out.
  it("routes each layer to the deepest zoom an area holds, crediting it", () => {
    const entries = terrainEntries(NSW_REGION, [
      area,
      { ...area, id: "a2", zmax: 17 },
    ]);
    expect(entries.slope?.tiles).toMatchObject({ minzoom: 8, maxzoom: 17 });
    expect(entries.hillshade?.tiles?.maxzoom).toBe(17);
    expect(entries.contours?.tiles).toMatchObject({ minzoom: 11, maxzoom: 14 });
    expect(entries.slope?.id).toBe(terrainEntryId(NSW_REGION, "slope"));
    expect(entries.slope?.attribution).toContain(
      "a survey &lt;made up&gt; &amp; credited.",
    );
    expect(entries.slope?.tiles?.bounds).toEqual(
      NSW_REGION.terrain.heights!.coverage,
    );
  });

  // Mutation: route a layer an area does not replace (Land, Fire history,
  // Coverage), and an overlay is read through the router for nothing.
  it("leaves the overlays as they are over an area", () => {
    const entries = terrainEntries(NSW_REGION, [area]);
    for (const key of ["land", "fire", "coverage"] as const)
      expect(entries[key]).toEqual(terrainEntries(NSW_REGION, [])[key]);
  });

  // Mutation: take every area as `held` (drop the `areasInRegion` call), and
  // an area in NSW turns another region's terrain into routed sources whose
  // zooms reach past its archives.
  it("ignores an area another region holds", () => {
    expect(terrainEntries(SIM_NZ, [area])).toEqual(terrainEntries(SIM_NZ, []));
  });

  // Mutation: have `areasInRegion` test the survey box's centre in place of
  // its overlap with the border (rebuild shared first), and an area centred in
  // the sea off NSW's coast stops being routed.
  it("routes an area centred outside the border whose box touches it", () => {
    const coastal = {
      ...area,
      id: "c1",
      coverage: [154.0, -33.9, 155.0, -33.5] as const,
    };
    expect(terrainEntries(NSW_REGION, [coastal]).slope?.tiles).toBeDefined();
  });
});

describe("the world tier under a region", () => {
  const worldShade = SIM_WORLD.terrain.hillshade!;
  const bare: Region = { ...SIM_WORLD, terrain: {} };

  // Mutations: leave `under` out of the `return plain` test in `terrainEntries`
  // (a region's hillshade and slope read its archive whole, and the world tier
  // never draws round it), or bound the source by the region's coverage (the
  // world's tiles are asked for nowhere outside it).
  it("routes the hillshade over the whole world where the world declares it", () => {
    const entries = terrainEntries(SIM_NZ, [], SIM_WORLD);
    const nz = SIM_NZ.terrain.hillshade!;
    expect(entries.hillshade?.tiles).toEqual({
      template: expect.stringMatching(
        /^logjam-terrain:\/\/simnz\/hillshade\/[^/]+\/\{z\}\/\{x\}\/\{y\}$/,
      ),
      minzoom: Math.min(nz.minzoom, worldShade.minzoom),
      maxzoom: Math.max(nz.maxzoom, worldShade.maxzoom),
      bounds: WORLD_BOUNDS,
    });
    expect(entries.hillshade?.pmtilesUrl).toBe(
      entries.hillshade?.tiles?.template,
    );
    expect(entries.hillshade?.attribution).toContain(nz.creditHtml);
    expect(entries.hillshade?.attribution).toContain(worldShade.creditHtml);
  });

  // Mutations: leave `fill` out of `credit` in `terrainEntries`, and a slope
  // whose archive holds the world's heights past the region's data, drawn
  // beside a world that declares heights and no slope tier, credits the region
  // alone; ask the heights' declaration for the slope's, and a slope not
  // refilled is credited a margin; leave it off the plain entry, and a map
  // that reads the archive whole (no router) does not credit it either.
  it("credits the world's heights on each layer declared filled, whatever tiers the world declares", () => {
    const heightsOnly: Region = {
      ...SIM_WORLD,
      terrain: { heights: SIM_WORLD.terrain.heights },
    };
    const world = SIM_WORLD.terrain.heights!.creditHtml;
    for (const over of [heightsOnly, SIM_WORLD])
      for (const key of ["hillshade", "slope"] as const) {
        const entry = terrainEntries(SIM_NZ, [], over)[key]!;
        expect(entry.attribution, key).toContain(
          SIM_NZ.terrain[key]!.creditHtml,
        );
        // The world has no slope, so no slope archive is filled.
        if (key === "slope") expect(entry.attribution).not.toContain(world);
        else expect(entry.attribution).toContain(world);
      }
    // The heights-only world routes neither layer: the plain entry carries it.
    expect(
      terrainEntries(SIM_NZ, [], heightsOnly).slope?.tiles,
    ).toBeUndefined();
    // As a world with a slope of its own would declare it.
    const slopeFilled: Region = {
      ...SIM_NZ,
      terrain: {
        ...SIM_NZ.terrain,
        slope: { ...SIM_NZ.terrain.slope!, margin: true },
      },
    };
    expect(
      terrainEntries(slopeFilled, [], heightsOnly).slope!.attribution,
    ).toContain(world);
    const entries = terrainEntries(SIM_NZ, [], heightsOnly);
    expect(entries.slope!.attribution).not.toContain(world);
    expect(entries.hillshade!.attribution).toContain(world);
    expect(
      terrainEntries(SIM_NZ, [], heightsOnly).contours!.attribution,
    ).toContain(world);
    // Prod's world declares none, and NSW is not declared filled.
    expect(terrainEntries(NSW_REGION, [], WORLD).slope!.attribution).toBe(
      NSW_REGION.terrain.slope!.creditHtml,
    );
  });

  // Mutation: read the world's hillshade for the slope too (`layerIn(world,
  // "hillshade")` for every key), and a world with no slope archive is asked
  // for slope tiles it does not have.
  it("routes the slope only where the world declares a slope archive", () => {
    expect(terrainEntries(SIM_NZ, [], SIM_WORLD).slope?.tiles).toBeUndefined();
    const withSlope: Region = {
      ...SIM_WORLD,
      terrain: {
        ...SIM_WORLD.terrain,
        slope: {
          ...worldShade,
          id: "simworld-slope",
          archivePath: "master/dem/simworld-slope.pmtiles",
        },
      },
    };
    expect(terrainEntries(SIM_NZ, [], withSlope).slope?.tiles?.bounds).toEqual(
      WORLD_BOUNDS,
    );
  });

  // Mutation: drop the `key === "hillshade" || key === "slope"` test, and a
  // region's contour lines are routed with the world's hillshade under them.
  it("leaves the overlays, and contours with no world lines, with the region", () => {
    const over = terrainEntries(SIM_NZ, [], {
      ...SIM_WORLD,
      terrain: { ...SIM_WORLD.terrain, contours: undefined },
    });
    const alone = terrainEntries(SIM_NZ, [], bare);
    for (const key of ["land", "fire", "coverage"] as const)
      expect(over[key]).toEqual(alone[key]);
    // Credited for the filled strip, and otherwise the region's plain archive.
    expect(over.contours?.pmtilesUrl).toBe(alone.contours?.pmtilesUrl);
    expect(over.contours?.tiles).toBeUndefined();
    expect(over.contours?.beside).toBeUndefined();
  });

  // Mutation: fall back to the region's own archive where the world has none
  // (`layerIn(world, key) ?? archive`), and a map over NSW reads its archive
  // through the router in prod, a request it never made.
  it("reads NSW's archives whole where the world declares nothing, as prod's world does", () => {
    for (const world of [bare, WORLD]) {
      const entries = terrainEntries(NSW_REGION, [], world);
      let checked = 0;
      for (const key of TERRAIN_LAYER_KEYS) {
        const entry = entries[key];
        if (!entry) continue;
        expect(entry.tiles, key).toBeUndefined();
        expect(entry.attribution, key).not.toContain("logjam-terrain");
        checked++;
      }
      expect(checked).toBe(7);
      expect(entries.hillshade?.pmtilesUrl).toBe(
        `${origin}/${NSW_REGION.terrain.heights!.archivePath}`,
      );
    }
  });

  // Mutation: drop `!archive.urlTemplate` from the `return plain` test, and a
  // public tile that fails takes the world's whole hillshade off the map.
  it("reads the world's own public tiles through the router", () => {
    expect(terrainEntries(SIM_WORLD, [], SIM_WORLD).hillshade?.tiles).toEqual({
      template: expect.stringMatching(/^logjam-terrain:\/\/world\/hillshade\//),
      minzoom: 0,
      maxzoom: 14,
      bounds: WORLD_BOUNDS,
    });
  });

  // Mutations: take the world's `minzoom` or its `maxzoom` out of the
  // source's, and a map zoomed out past the region's first zoom or in past
  // its last asks for no world tile where the world has one.
  it("covers the zooms of both archives", () => {
    const deep: Region = {
      ...SIM_WORLD,
      terrain: {
        hillshade: { ...worldShade, minzoom: 2, maxzoom: 19 },
      },
    };
    expect(terrainEntries(SIM_NZ, [], deep).hillshade?.tiles).toMatchObject({
      minzoom: 2,
      maxzoom: 19,
    });
  });
});

describe("routedAttribution", () => {
  // Mutation: one line per area, and two areas from the same month credit
  // the survey twice under every Terrain layer.
  it("credits each line once, for every visible area", () => {
    const other = { ...area, id: "a2", credit: "Elevation: another survey." };
    const credit = routedAttribution("Statewide.", [
      area,
      { ...area, id: "a3" },
      other,
    ]);
    expect(credit.split("credited.").length - 1).toBe(1);
    expect(credit).toContain("another survey.");
  });
});

describe("the world's contours beside a region's", () => {
  // Mutations: leave `beside` off the entry, take `contourSpec` from the region
  // (feet on metric lines), or add it where the world declares no contours.
  it("is an entry of its own, read by the world's spec, only where the world has lines", () => {
    const { contours } = terrainEntries(SIM_UTAH, [], SIM_WORLD);
    expect(contours?.tiles?.template).toMatch(/\/simutah\/contours\//);
    const beside = contours!.beside!;
    expect(beside.contourSpec).toEqual(SIM_WORLD.contourSpec);
    expect(beside.contourSpec).not.toEqual(SIM_UTAH.contourSpec);
    expect(beside.tiles).toMatchObject({
      template: expect.stringMatching(/\/simutah\/worldcontours\//),
      minzoom: 12,
      maxzoom: 12,
    });
    expect(terrainKeyOf(beside.id)).toBe("contours");
    expect(beside.id).not.toBe(contours!.id);

    const prod = terrainEntries(NSW_REGION, [], WORLD).contours!;
    expect(prod.beside).toBeUndefined();
    expect(prod.tiles).toBeUndefined();
    expect(prod.pmtilesUrl).toBe(
      `${origin}/${NSW_REGION.terrain.contours.archivePath}`,
    );
    // Over no region, the world's own entry and nothing beside it.
    const alone = terrainEntries(SIM_WORLD, [], SIM_WORLD).contours!;
    expect(alone.beside).toBeUndefined();
    expect(alone.pmtilesUrl).toBe(
      `${origin}/${SIM_WORLD.terrain.contours!.archivePath}`,
    );
  });

  // Mutation: leave `worldLines` out of the bounds' condition in
  // `terrainEntries` (the region's coverage), and MapLibre never asks the region
  // for the claimed ground past it, where the world's source answers empty.
  it("lets the region's source be asked for every tile of its claim", () => {
    // Web mercator degrees of a z15 tile corner.
    const lonOf = (x: number) => (x / 2 ** 15) * 360 - 180;
    const latOf = (y: number) =>
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** 15))) * 180) / Math.PI;
    const [west, south, east, north] = terrainEntries(SIM_UTAH, [], SIM_WORLD)
      .contours!.tiles!.bounds;
    let past = 0;
    for (const [x0, y0, x1, y1] of contourClaim(SIM_UTAH, SIM_WORLD)!) {
      expect(lonOf(x0)).toBeGreaterThanOrEqual(west);
      expect(lonOf(x1 + 1)).toBeLessThanOrEqual(east);
      expect(latOf(y1 + 1)).toBeGreaterThanOrEqual(south);
      expect(latOf(y0)).toBeLessThanOrEqual(north);
      if (lonOf(x1 + 1) > SIM_UTAH.terrain.contours!.coverage[2]) past++;
    }
    // The premise: this claim passes the archive's coverage.
    expect(past).toBeGreaterThan(0);

    // Where the world has no lines, as prod's, the source keeps the coverage.
    const held = terrainEntries(NSW_REGION, [area], WORLD).contours!.tiles!;
    expect(held.bounds).toEqual(NSW_REGION.terrain.heights.coverage);
    // A simulated region with no area is not even routed there.
    const bare = terrainEntries(SIM_UTAH, [], {
      ...SIM_WORLD,
      terrain: { ...SIM_WORLD.terrain, contours: undefined },
    });
    expect(bare.contours!.tiles).toBeUndefined();
  });
});
