import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  layerIn,
  MAP_TERRAIN,
  NSW_REGION,
  SIM_UTAH,
  SIM_WORLD,
  TERRAIN_LAYER_KEYS,
  type Region,
} from "@logjam/shared";
import { terrainSwitch as switchIn } from "./terrainSwitches";

// The cases below are over New South Wales, which has every layer.
const terrainSwitch = (
  key: Parameters<typeof switchIn>[0],
  stored: boolean,
  basemapId: Parameters<typeof switchIn>[2],
  online: boolean,
  artifacts: Parameters<typeof switchIn>[4],
  region: Region | null = NSW_REGION,
  weatherKept = false,
) => switchIn(key, stored, basemapId, online, artifacts, region, weatherKept);

const copy = MAP_TERRAIN.copy;
const clip = (
  kind: string,
  logicalKey: string,
  minzoom: number | null = 8,
) => ({
  kind: kind as never,
  logicalKey,
  minzoom,
});
const saved = [
  clip("contours-region", "nsw-contours"),
  clip("slope-region", "nsw-5m-slope"),
  clip("land-region", "nsw-land"),
  clip("fire-region", "nsw-fire"),
  clip("coverage-region", "nsw-coverage"),
  clip("dem-region", "nsw-5m"),
];

describe("terrainSwitch", () => {
  // Mutation: return `checked: stored` in the basemap cases, and a stored-on
  // contours switch reads ON, dimmed, over a sheet that prints its own.
  it("reads OFF while a basemap disables it, with the basemap's reason", () => {
    expect(terrainSwitch("contours", true, "six-topo", true, saved)).toEqual({
      checked: false,
      disabled: true,
      reason: copy.contoursPrinted,
    });
    expect(
      terrainSwitch("hillshade", true, "six-imagery", true, saved),
    ).toEqual({
      checked: false,
      disabled: true,
      reason: copy.hillshadeImagery,
    });
    // The stored choice comes back on a basemap that can draw it.
    expect(
      terrainSwitch("hillshade", true, "six-topo", true, saved).checked,
    ).toBe(true);
  });

  // Mutation: test `online` before the basemap, and imagery offline says
  // "Needs a connection" instead of the reason that still holds online.
  it("the basemap's reason outranks the connection's", () => {
    expect(
      terrainSwitch("hillshade", true, "six-imagery", false, []).reason,
    ).toBe(copy.hillshadeImagery);
  });

  // Mutation: drop the `saved` test for one key (slope or contours), and a
  // switch is on with nothing to draw, or off despite a saved clip.
  it("offline, every layer needs a saved clip of itself", () => {
    for (const key of TERRAIN_LAYER_KEYS) {
      const off = terrainSwitch(key, true, "protomaps", false, []);
      expect(off).toEqual({
        checked: true,
        disabled: true,
        reason: "Needs a connection",
      });
      expect(
        terrainSwitch(
          key,
          true,
          "protomaps",
          false,
          saved,
          NSW_REGION,
          key === "weather",
        ).disabled,
      ).toBe(false);
      expect(terrainSwitch(key, true, "protomaps", true, []).disabled).toBe(
        false,
      );
    }
    // A clip of another layer, or the height clip saved at z15 alone, is none.
    expect(
      terrainSwitch("slope", true, "protomaps", false, [saved[0]!]).disabled,
    ).toBe(true);
    expect(
      terrainSwitch("hillshade", true, "protomaps", false, [
        clip("dem-region", "nsw-5m", 15),
      ]).disabled,
    ).toBe(true);
    expect(
      terrainSwitch("fire", true, "protomaps", false, [saved[2]!]).disabled,
    ).toBe(true);
    expect(
      terrainSwitch("coverage", true, "protomaps", false, [saved[3]!]).disabled,
    ).toBe(true);
  });

  // Mutation: let any saved clip stand for Weather's kept run (or test
  // `artifacts` for it), and a phone with maps but no kept run switches
  // Weather on over nothing, or one with a run but no clips cannot.
  it("offline, Weather needs a kept run and no clip", () => {
    expect(terrainSwitch("weather", true, "protomaps", false, saved)).toEqual({
      checked: true,
      disabled: true,
      reason: "Needs a connection",
    });
    expect(
      terrainSwitch("weather", true, "protomaps", false, [], NSW_REGION, true)
        .disabled,
    ).toBe(false);
  });
});

// A worldwide tier with no contours, as before an archive of them.
const NO_LINES: Region = {
  ...SIM_WORLD,
  terrain: { ...SIM_WORLD.terrain, contours: undefined },
};

describe("terrainSwitch where the region lacks the layer", () => {
  // Mutation: drop the `layerIn(region, key) === null` test, and every switch
  // is live over a region with no archive for it, drawing nothing.
  it("reads OFF and disabled, saying so, for each layer the region lacks", () => {
    let lacking = 0;
    for (const key of TERRAIN_LAYER_KEYS) {
      const state = terrainSwitch(key, true, "protomaps", true, [], SIM_UTAH);
      if (layerIn(SIM_UTAH, key)) {
        expect(state, key).toEqual({ checked: true, disabled: false });
      } else {
        lacking += 1;
        expect(state, key).toEqual({
          checked: false,
          disabled: true,
          reason: copy.notHere,
        });
      }
    }
    // Utah has no coverage and no forecast, so the loop met layers it lacks
    // and ones it has.
    expect(lacking).toBe(2);
  });

  // Mutation: test the basemap or the connection before the region, and
  // contours over the world tier, which has none, read the reason of a sheet
  // that prints its own, or "Needs a connection".
  it("outranks the basemap's reason and the connection's", () => {
    const here = { checked: false, disabled: true, reason: copy.notHere };
    expect(
      terrainSwitch("contours", true, "six-topo", true, [], NO_LINES),
    ).toEqual(here);
    expect(
      terrainSwitch("contours", true, "protomaps", false, [], NO_LINES),
    ).toEqual(here);
    // The world tier has hillshade: that switch falls through to the rest.
    expect(
      terrainSwitch("hillshade", true, "protomaps", true, [], NO_LINES),
    ).toEqual({ checked: true, disabled: false });
  });

  // Mutation: read a null region as New South Wales, and the switches stay
  // live over open ocean.
  it("is not available over ground no region holds", () => {
    for (const key of TERRAIN_LAYER_KEYS) {
      expect(
        terrainSwitch(key, true, "protomaps", true, saved, null).reason,
      ).toBe(copy.notHere);
    }
  });

  // Mutation: keep a saved clip as a way round the reason, and an NSW clip
  // makes the switch live over a region the clip does not cover.
  it("is not lifted by a saved clip of the layer", () => {
    expect(
      terrainSwitch("contours", true, "protomaps", false, saved, NO_LINES)
        .reason,
    ).toBe(copy.notHere);
  });
});

describe("the map's Coverage layer", () => {
  const screen = readFileSync(
    new URL("./MapScreen.tsx", import.meta.url),
    "utf8",
  );
  const group = readFileSync(
    new URL("./TerrainGroup.tsx", import.meta.url),
    "utf8",
  );

  // Mutation: pass the stored `coverageCarrier` to `drawsCoverage`,
  // `coverageLayerFilter`, or `carrierHere` to `useTappedTerrainFacts`, and over a region that lists
  // other carriers the layer fetches tiles for a network the row says is not
  // chosen.
  it("draws, filters and answers a tap with the carrier that counts here", () => {
    expect(group).toContain(
      "const carrierHere = coverageCarrierHere(terrainRegion, coverageCarrier);",
    );
    expect(group).toContain(
      "drawsCoverage(terrainLayers.coverage, carrierHere)",
    );
    expect(group).toContain(
      "coverageLayerFilter(coverageArchive, carrierHere)",
    );
    // The tap's lookup gets the stored pick, which shared `terrainPointFacts`
    // reads against the point's own region (terrainPoint.test.ts).
    expect(screen).toMatch(
      /useTappedTerrainFacts\(\s*artifacts,\s*coverageCarrier\b/,
    );
    expect(group).not.toMatch(/coverageLayerFilter\([^)]*coverageCarrier\b/);
  });
});

describe("the map's Weather layer", () => {
  const screen = readFileSync(
    new URL("./MapScreen.tsx", import.meta.url),
    "utf8",
  );

  // Mutation: read `terrainLayers.weather` alone, and over a region with no
  // forecast the map fetches the run's manifest and draws a forecast cut to
  // another region's ground, though the sheet's switch reads "Not available
  // here".
  it("draws and fetches only where the region in view declares a forecast", () => {
    expect(screen).toMatch(
      /const weatherOn =\s*terrainLayers\.weather && layerIn\(terrainRegion, "weather"\) !== null;/,
    );
    expect(screen).not.toMatch(/const weatherOn = terrainLayers\.weather;/);
  });
});
