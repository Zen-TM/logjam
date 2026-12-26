import { describe, expect, it } from "vitest";

import {
  drawsOverTerrain,
  normalizeTerrainLayers,
  slopeBandAt,
  slopeLegendRows,
  slopeReliefColor,
  terrainCredit,
  TERRAIN_LAYER_DEFAULTS,
  terrainBeforeIds,
} from "./terrain.js";
import { normalizeUserUiPreferences } from "./themeSchemes.js";
import {
  parseSlopeBands,
  RASTER_TEMPLATE_DEFAULTS,
  rgbaCssFromHex,
  type SlopeBand,
} from "./topoSettings.js";
import { NSW_REGION } from "./regions.js";

/**
 * The colour MapLibre draws at `degrees` under `interpolate ["linear"]`:
 * clamped outside the stops, a stop's own colour on it, and between two stops
 * of different colours a blend of them.
 */
function colourAt(expression: unknown[], degrees: number): unknown {
  const stops = expression.slice(3);
  const at = (i: number) => stops[i] as number;
  if (degrees <= at(0)) return stops[1];
  for (let i = 0; i + 2 < stops.length; i += 2) {
    if (degrees > at(i + 2)) continue;
    if (degrees === at(i)) return stops[i + 1];
    if (degrees === at(i + 2)) return stops[i + 3];
    return stops[i + 1] === stops[i + 3]
      ? stops[i + 1]
      : `a blend of ${String(stops[i + 1])} and ${String(stops[i + 3])}`;
  }
  return stops[stops.length - 1];
}

const CLEAR = "rgba(0,0,0,0)";
const BANDS = RASTER_TEMPLATE_DEFAULTS.slope.bands;

describe("slopeReliefColor", () => {
  const expression = slopeReliefColor(BANDS);

  it("reads the archive's slope as its height", () => {
    expect(expression.slice(0, 3)).toEqual([
      "interpolate",
      ["linear"],
      ["elevation"],
    ]);
  });

  // Mutation: push one stop per edge instead of two, and every band fades into
  // the next over its whole width.
  it("paints each band in its own colour, with hard edges", () => {
    expect(colourAt(expression, 39.9)).toBe(CLEAR);
    expect(colourAt(expression, 40)).toBe(rgbaCssFromHex(BANDS[0]!.colour));
    expect(colourAt(expression, 45)).toBe(rgbaCssFromHex(BANDS[0]!.colour));
    expect(colourAt(expression, 49.99)).toBe(rgbaCssFromHex(BANDS[0]!.colour));
    expect(colourAt(expression, 50)).toBe(rgbaCssFromHex(BANDS[1]!.colour));
    expect(colourAt(expression, 90)).toBe(rgbaCssFromHex(BANDS[3]!.colour));
    const stops = expression.slice(3).filter((_, i) => i % 2 === 0);
    expect(stops).toEqual(
      [...stops].sort((a, b) => (a as number) - (b as number)),
    );
  });

  // Mutation: start `below` at the first band's colour, and no-data (−32768)
  // clamps to it wherever a band starts at 0°.
  it("leaves no-data clear, even under a band from 0°", () => {
    const fromFlat: SlopeBand[] = [
      { fromDeg: 0, toDeg: 10, colour: "#00ff00ff" },
    ];
    const flat = slopeReliefColor(fromFlat);
    expect(colourAt(flat, -32768)).toBe(CLEAR);
    expect(colourAt(flat, 0)).toBe("rgba(0,255,0,1.000)");
  });

  it("clears everything above a top band short of 90°", () => {
    const low: SlopeBand[] = [{ fromDeg: 20, toDeg: 30, colour: "#ff0000ff" }];
    expect(colourAt(slopeReliefColor(low), 29.9)).toBe("rgba(255,0,0,1.000)");
    expect(colourAt(slopeReliefColor(low), 30)).toBe(CLEAR);
  });
});

describe("slopeBandAt", () => {
  const sets: Record<string, readonly SlopeBand[]> = {
    defaults: BANDS,
    "from 0°": [{ fromDeg: 0, toDeg: 10, colour: "#00ff00ff" }],
    "a top short of 90°": [
      { fromDeg: 20, toDeg: 30, colour: "#ff0000ff" },
      { fromDeg: 30, toDeg: 60, colour: "#0000ffff" },
    ],
  };

  // Mutation: `<=` against a band's top, or no special case for a top band
  // that reaches 90°: a degree on an edge then takes the wrong colour.
  it.each(Object.entries(sets))(
    "colours every whole and half degree as the map does (%s)",
    (_, bands) => {
      const expression = slopeReliefColor(bands);
      for (let degrees = 0; degrees <= 90; degrees += 0.5) {
        const band = slopeBandAt(bands, degrees);
        expect(band ? rgbaCssFromHex(band.colour) : CLEAR).toBe(
          colourAt(expression, degrees),
        );
      }
      expect(slopeBandAt(bands, -32768)).toBeNull();
    },
  );
});

describe("terrainCredit", () => {
  const HEIGHTS = NSW_REGION.terrain.heights.credit;

  // Mutation: list the layers in the order drawn, not top of the map first.
  it("credits the layers drawn in one line, top of the map first", () => {
    expect(terrainCredit(["hillshade", "contours", "slope"], HEIGHTS)).toBe(
      NSW_REGION.terrain.heights.credit.replace(
        /^Elevation/,
        "Contours, slope and hillshade",
      ),
    );
    expect(terrainCredit(["hillshade", "slope"], HEIGHTS)).toBe(
      NSW_REGION.terrain.heights.credit.replace(
        /^Elevation/,
        "Slope and hillshade",
      ),
    );
    expect(terrainCredit(["slope"], HEIGHTS)).toBe(
      NSW_REGION.terrain.slope.credit,
    );
    expect(terrainCredit([], HEIGHTS)).toBeNull();
  });

  // Mutation: drop the `land` test, and a print of Land credits it to the 5 m
  // DEM, which it does not come from.
  it("leaves Land to its own credit", () => {
    expect(terrainCredit(["land"], HEIGHTS)).toBeNull();
    expect(terrainCredit(["land", "slope"], HEIGHTS)).toBe(
      NSW_REGION.terrain.slope.credit,
    );
  });

  // Mutation: reword only the 5 m credit, ignoring the one passed.
  it("words an area's own credit the same way", () => {
    const survey = "Elevation: derived from a made-up survey. CC BY 3.0 AU.";
    expect(terrainCredit(["contours", "slope"], survey)).toBe(
      "Contours and slope: derived from a made-up survey. CC BY 3.0 AU.",
    );
  });
});

describe("the statewide slope and hillshade", () => {
  it("credit the NSW 5 m DEM they are derived from", () => {
    expect(NSW_REGION.terrain.slope.credit).toMatch(
      /^Slope: derived from the NSW 5 m/,
    );
    expect(NSW_REGION.terrain.hillshade.credit).toMatch(
      /^Hillshade: derived from the NSW 5 m/,
    );
  });

  it("are read from the archives the build writes", () => {
    expect(NSW_REGION.terrain.slope.archivePath).toBe(
      "master/dem/nsw-5m-slope.pmtiles",
    );
    expect(NSW_REGION.terrain.hillshade.archivePath).toBe(
      NSW_REGION.terrain.heights.archivePath,
    );
  });
});

describe("normalizeTerrainLayers", () => {
  // Mutation: default vegetation to false and a sharpened area's vegetation
  // layer, which its owner asked for, is hidden until the user finds the switch.
  it("reads nothing stored as the defaults: contours, hillshade and any vegetation", () => {
    expect(normalizeTerrainLayers(null)).toEqual(TERRAIN_LAYER_DEFAULTS);
    expect(TERRAIN_LAYER_DEFAULTS).toEqual({
      contours: true,
      weather: false,
      coverage: false,
      fire: false,
      slope: false,
      land: false,
      hillshade: true,
      vegetation: true,
    });
  });

  it("keeps what was stored and defaults the rest", () => {
    expect(
      normalizeTerrainLayers({
        contours: false,
        slope: "yes",
        hillshade: false,
      }),
    ).toEqual({
      contours: false,
      weather: false,
      coverage: false,
      fire: false,
      slope: false,
      land: false,
      hillshade: false,
      vegetation: true,
    });
    expect(normalizeTerrainLayers({ vegetation: false }).vegetation).toBe(
      false,
    );
  });
});

describe("slope bands as an account preference", () => {
  const custom: SlopeBand[] = [
    { fromDeg: 30, toDeg: 45, colour: "#ffff00ff" },
    { fromDeg: 45, toDeg: 90, colour: "#ff0000ff" },
  ];

  it("defaults to the LiDAR job's bands", () => {
    expect(normalizeUserUiPreferences({}).slopeBands).toEqual(BANDS);
    expect(normalizeUserUiPreferences(null).slopeBands).toEqual(BANDS);
  });

  // Mutation: return the defaults' own array, and an edit of the preference
  // edits every LiDAR job's default bands with it.
  it("hands out a copy of the defaults", () => {
    expect(normalizeUserUiPreferences({}).slopeBands).not.toBe(BANDS);
    expect(normalizeUserUiPreferences({}).slopeBands[0]).not.toBe(BANDS[0]);
  });

  it("keeps the user's own bands", () => {
    expect(
      normalizeUserUiPreferences({ slopeBands: custom }).slopeBands,
    ).toEqual(custom);
  });

  // Mutation: drop the colour check, and a stored "red" reaches MapLibre,
  // which then draws no slope at all.
  it("refuses bands the editor would not accept", () => {
    expect(parseSlopeBands(custom)).toEqual(custom);
    expect(parseSlopeBands([{ ...custom[0], colour: "red" }])).toBeNull();
    expect(parseSlopeBands([custom[1], custom[0]])).toBeNull();
    expect(parseSlopeBands([])).toBeNull();
    expect(parseSlopeBands([null])).toBeNull();
    expect(parseSlopeBands("40-50")).toBeNull();
    expect(parseSlopeBands([{ ...custom[0], extra: "x" }, custom[1]])).toEqual(
      custom,
    );
  });
});

describe("drawsOverTerrain", () => {
  // Mutation: return false, or drop the symbol, boundaries or roads clause,
  // or the runway and taxiway exclusion, and the clients' anchor tests check
  // fewer layers than must draw over the group, or the wrong ones.
  it("is every label, boundary and road but the airport surfaces", () => {
    const over = [
      { id: "roads_minor", type: "line" },
      { id: "boundaries_country", type: "line" },
      { id: "places_locality", type: "symbol" },
    ];
    const under = [
      { id: "roads_runway", type: "line" },
      { id: "roads_taxiway", type: "line" },
      { id: "water", type: "fill" },
      { id: "water_stream", type: "line" },
      { id: "earth", type: "fill" },
    ];
    for (const layer of over)
      expect(drawsOverTerrain(layer), layer.id).toBe(true);
    for (const layer of under)
      expect(drawsOverTerrain(layer), layer.id).toBe(false);
  });
});

describe("terrainBeforeIds", () => {
  /** A style's layer list after moving each layer under its `beforeId`. */
  function stacked(style: string[], moves: [string, string][]): string[] {
    const ids = [...style];
    for (const [id, before] of moves) {
      if (ids.includes(id)) ids.splice(ids.indexOf(id), 1);
      ids.splice(ids.indexOf(before), 0, id);
    }
    return ids;
  }

  // Mutation: anchor the slope apart from the contours (say under `water`, with
  // the shading), and a water fill or a land fill lands between them.
  // Mutation: anchor fire, coverage, weather or Land under the water, with the
  // shading, and the slope colours cover them; list Land under fire, the hatch
  // or the weather, and they wash out its edges.
  it("puts the shading over the land, and the slope, the fire tint, the coverage hatch, the weather then Land's edges directly under the contours, under the roads", () => {
    const style = [
      "pm-earth",
      "pm-landcover",
      "pm-water",
      "pm-water_stream",
      "pm-roads_minor",
      "pm-places_locality",
    ];
    const moves = terrainBeforeIds(
      {
        contours: ["c-minor", "c-major", "c-labels"],
        weather: ["weather-field", "weather-arrows"],
        coverage: ["coverage-fill"],
        fire: ["fire-fill", "fire-edge"],
        slope: ["slope"],
        land: ["land"],
        hillshade: ["shade"],
      },
      (id) => `pm-${id}`,
    );
    expect(stacked(style, moves)).toEqual([
      "pm-earth",
      "pm-landcover",
      "shade",
      "pm-water",
      "slope",
      "fire-fill",
      "fire-edge",
      "coverage-fill",
      "weather-field",
      "weather-arrows",
      "land",
      "c-minor",
      "c-major",
      "c-labels",
      "pm-water_stream",
      "pm-roads_minor",
      "pm-places_locality",
    ]);
  });
});

describe("slopeLegendRows", () => {
  // Mutation: label a top band "40–90°" (drop the `>= 90` branch), or key the
  // rows by `rgbaCssFromHex` of the wrong band, and this goes red.
  it("labels each band as the map paints it, a band to vertical as open-ended", () => {
    const bands = RASTER_TEMPLATE_DEFAULTS.slope.bands;
    const rows = slopeLegendRows(bands);
    expect(rows).toHaveLength(bands.length);
    rows.forEach((row, i) => {
      expect(row.colour).toBe(rgbaCssFromHex(bands[i]!.colour));
      expect(row.label).toBe(
        bands[i]!.toDeg >= 90
          ? `${bands[i]!.fromDeg}°+`
          : `${bands[i]!.fromDeg}–${bands[i]!.toDeg}°`,
      );
    });
    expect(
      slopeLegendRows([{ fromDeg: 40, toDeg: 90, colour: "#ff0000ff" }])[0]!
        .label,
    ).toBe("40°+");
  });
});
