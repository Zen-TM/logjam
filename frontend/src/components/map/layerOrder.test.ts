import { readFileSync } from "node:fs";
import { join } from "node:path";
import { layers, namedFlavor } from "@protomaps/basemaps";
import {
  drawsOverTerrain,
  NSW_REGION,
  TERRAIN_BASEMAP_ANCHORS,
  TERRAIN_LAYER_KEYS,
  SIM_NZ,
  SIM_UTAH,
  TOUCH_TARGET_MIN,
} from "@logjam/shared";
import { describe, expect, it } from "vitest";

import {
  coverageAt,
  coverageFillLayer,
  weatherArrowsLayer,
  weatherFieldLayer,
  fireAt,
  fireEdgeLayer,
  fireFillLayer,
  GAUGE_BELOW,
  GAUGE_LAYER,
  GRID_LABELS,
  GRID_LINES,
  landClassAt,
  landEdgeLayer,
  landFillLayer,
  PLACE_HIT_LAYERS,
  PLACE_HIT_RADIUS,
  PLACE_PRESS_LAYERS,
  PRESSABLE_LAYERS,
  pressedPlaceId,
  terrainEntryId,
  terrainKeyOf,
  pressClosedGauge,
  moveTerrainIntoBasemap,
  pressedGaugeId,
  stackTopoLayers,
  TOPO_CEILING,
} from "./layerOrder";

/** A style's layer list, with MapLibre's `moveLayer` semantics. */
function fakeMap(ids: string[]) {
  return {
    ids,
    getLayer: (id: string) =>
      ids.includes(id) ? ({ id } as never) : undefined,
    moveLayer(id: string, before?: string) {
      ids.splice(ids.indexOf(id), 1);
      ids.splice(before ? ids.indexOf(before) : ids.length, 0, id);
    },
  };
}

describe("landClassAt", () => {
  const drawn = (properties: Record<string, unknown>) => ({
    getLayer: (id: string) =>
      id === landFillLayer(NSW_REGION) ? {} : undefined,
    queryRenderedFeatures: () => [{ properties }],
  });

  // Mutation: drop the `getLayer` test, and with the overlay off MapLibre is
  // queried for a layer it does not have, and throws.
  it("reads nothing with the overlay off", () => {
    const off = {
      getLayer: () => undefined,
      queryRenderedFeatures: () => {
        throw new Error("no such layer");
      },
    };
    expect(landClassAt(off, [1, 2], NSW_REGION)).toBeNull();
  });

  // Mutation: query NSW's layer id whatever the region, or answer for a region
  // with no land archive, and a tap in another region reads NSW's classes.
  it("reads the region in view's layer, and nothing where it has no land", () => {
    const asked: string[][] = [];
    const map = {
      getLayer: () => ({}),
      queryRenderedFeatures: (
        _point: [number, number],
        options: { layers: string[] },
      ) => {
        asked.push(options.layers);
        return [];
      },
    };
    landClassAt(map, [1, 2], SIM_NZ);
    expect(asked).toEqual([[landFillLayer(SIM_NZ)]]);
    expect(landClassAt(map, [1, 2], null)).toBeNull();
    expect(
      landClassAt(map, [1, 2], { ...SIM_NZ, terrain: { heights: undefined } }),
    ).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("names the class drawn at the point", () => {
    const map = drawn({
      [NSW_REGION.terrain.land.classProperty]: "State Forest",
    });
    expect(landClassAt(map, [1, 2], NSW_REGION)).toBe("State forest");
  });
});

describe("fireAt", () => {
  // Mutation: drop the `getLayer` test, and with the overlay off MapLibre is
  // queried for a layer it does not have, and throws.
  it("reads nothing with the overlay off", () => {
    const off = {
      getLayer: () => undefined,
      queryRenderedFeatures: () => {
        throw new Error("no such layer");
      },
    };
    expect(fireAt(off, [1, 2], NSW_REGION)).toBeNull();
  });

  // Mutation: query a layer id other than the fill, and a tap over a fire
  // answers nothing.
  it("names the most recent fire drawn at the point", () => {
    const asked: string[][] = [];
    const map = {
      getLayer: (id: string) =>
        id === fireFillLayer(NSW_REGION) ? {} : undefined,
      queryRenderedFeatures: (
        _point: [number, number],
        options: { layers: string[] },
      ) => {
        asked.push(options.layers);
        return [
          {
            properties: {
              [NSW_REGION.terrain.fire.yearProperty]: 2019,
              [NSW_REGION.terrain.fire.monthProperty]: 12,
              [NSW_REGION.terrain.fire.typeProperty]: 1,
            },
          },
        ];
      },
    };
    expect(fireAt(map, [1, 2], NSW_REGION)).toBe("Wildfire, Dec 2019");
    expect(asked).toEqual([[fireFillLayer(NSW_REGION)]]);
  });
});

describe("coverageAt", () => {
  // Mutation: drop the `getLayer` test, and with the overlay off MapLibre is
  // queried for a layer it does not have, and throws.
  it("reads nothing with the overlay off", () => {
    const off = {
      getLayer: () => undefined,
      queryRenderedFeatures: () => {
        throw new Error("no such layer");
      },
    };
    expect(
      coverageAt(off, [1, 2], [150, -33], "telstra", NSW_REGION),
    ).toBeNull();
  });

  // Mutation: query a layer id other than the hatch, or name another carrier
  // than the one drawn, and a tap answers nothing or for the wrong network.
  it("names the drawn carrier's reception at the point", () => {
    const asked: unknown[] = [];
    const map = {
      getLayer: (id: string) =>
        id === coverageFillLayer(NSW_REGION) ? {} : undefined,
      queryRenderedFeatures: (at: unknown, options: { layers: string[] }) => {
        asked.push([at, options.layers]);
        return [{ properties: { level: "external", carrier: "tpg" } }];
      },
    };
    expect(coverageAt(map, [1, 2], [150, -33], "tpg", NSW_REGION)).toBe(
      "TPG: no mobile reception",
    );
    expect(asked).toEqual([[[1, 2], [coverageFillLayer(NSW_REGION)]]]);
  });

  // Mutation: drop `at` on its way to coverageNameOf, or swap it with the
  // pixel point (here or in MapPointPopover), and a tap in a clear patch that
  // is a hole in an "external" area answers "no mobile reception" or nothing.
  it("names the patch a tap is in, not the area it is a hole of", () => {
    const ring = (x0: number, y0: number, x1: number, y1: number) => [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ];
    const map = {
      getLayer: (id: string) =>
        id === coverageFillLayer(NSW_REGION) ? {} : undefined,
      queryRenderedFeatures: () => [
        {
          properties: { level: "external" },
          geometry: {
            type: "Polygon",
            coordinates: [
              ring(150, -34, 151, -33),
              ring(150.4, -33.6, 150.6, -33.4),
            ],
          },
        },
        {
          properties: { level: "outdoor" },
          geometry: {
            type: "Polygon",
            coordinates: [ring(150.4, -33.6, 150.6, -33.4)],
          },
        },
      ],
    };
    expect(coverageAt(map, [1, 2], [150.5, -33.5], "telstra", NSW_REGION)).toBe(
      "Telstra: mobile reception",
    );
  });
});

describe("the overlay layer ids", () => {
  // Mutation: build a layer id from anything but the region's entry id, and
  // the stack and the basemap move never find the layers: Map.tsx owns
  // `topo-<entry id>-*`.
  it("belong to the region's entry for the layer", () => {
    for (const region of [NSW_REGION, SIM_NZ]) {
      for (const id of [fireFillLayer(region), fireEdgeLayer(region)])
        expect(id.startsWith(`topo-${terrainEntryId(region, "fire")}-`)).toBe(
          true,
        );
      for (const id of [landFillLayer(region), landEdgeLayer(region)])
        expect(id.startsWith(`topo-${terrainEntryId(region, "land")}-`)).toBe(
          true,
        );
      expect(
        coverageFillLayer(region).startsWith(
          `topo-${terrainEntryId(region, "coverage")}-`,
        ),
      ).toBe(true);
    }
  });

  // Mutation: change how the Weather ids are built, and the layers Logjam Web
  // has always drawn over NSW take new names under a map that holds the old
  // ones.
  it("names NSW's Weather layers as they have always been named", () => {
    expect(weatherFieldLayer(NSW_REGION)).toBe("topo-nswweather-dem");
    expect(weatherArrowsLayer(NSW_REGION)).toBe("topo-nswweather-arrows");
    expect(weatherFieldLayer(SIM_NZ)).toBe("topo-simnzweather-dem");
  });

  // Mutation: drop the region from a layer id, and a map that crosses into
  // another region keeps the first region's layer under the second's source.
  it("differ between regions", () => {
    expect(fireFillLayer(SIM_NZ)).not.toBe(fireFillLayer(NSW_REGION));
    expect(fireFillLayer(NSW_REGION)).toBe("topo-nswfire-fill");
  });
});

describe("terrainKeyOf", () => {
  // Mutation: let the pattern take a dash, and an id with a job's id before a
  // layer's name ("<job id>-contours") reads as a region's.
  it("reads the layer back from a region's entry id, and nothing from another entry", () => {
    for (const region of [NSW_REGION, SIM_NZ, SIM_UTAH])
      for (const key of TERRAIN_LAYER_KEYS)
        expect(terrainKeyOf(terrainEntryId(region, key))).toBe(key);
    expect(
      terrainKeyOf("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed-vegetation"),
    ).toBe(null);
    expect(terrainKeyOf("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed-contours")).toBe(
      null,
    );
    expect(terrainKeyOf("contours")).toBe(null);
  });

  // Mutation: add a layer key that another key ends in ("shade", which
  // "hillshade" ends with), and a region's hillshade id reads back as the
  // wrong layer.
  it("holds for keys none of which ends another", () => {
    for (const a of TERRAIN_LAYER_KEYS)
      for (const b of TERRAIN_LAYER_KEYS)
        if (a !== b) expect(a.endsWith(b)).toBe(false);
  });
});

describe("stackTopoLayers", () => {
  // Mutation: start from the top of the style instead of `TOPO_CEILING`, and
  // the slope bands tint every route and track drawn under them.
  it("puts the topo band over the basemap and under the tracks and routes", () => {
    const map = fakeMap([
      "basemap",
      TOPO_CEILING,
      "routes-lines",
      "place-circles",
      "topo-slope-dem",
      "topo-hillshade-dem",
      "topo-job-contours",
      "topo-job-labels",
    ]);
    stackTopoLayers(map, [
      ["topo-hillshade-dem"],
      ["topo-slope-dem"],
      ["topo-gone-dem"],
      ["topo-job-contours", "topo-job-labels"],
    ]);
    expect(map.ids).toEqual([
      "basemap",
      "topo-hillshade-dem",
      "topo-slope-dem",
      "topo-job-contours",
      "topo-job-labels",
      TOPO_CEILING,
      "routes-lines",
      "place-circles",
    ]);
  });
});

describe("moveTerrainIntoBasemap", () => {
  // Mutation: move the layers bottom first, and a layer goes under one of its
  // own group still in the topo band: the contour lines stay over the roads.
  it("takes the Terrain group out of the band and under the roads and labels", () => {
    const map = fakeMap([
      "pm-earth",
      "pm-landcover",
      "pm-water",
      "pm-water_stream",
      "pm-roads_minor",
      "pm-places_locality",
      "topo-nswhillshade-dem",
      "topo-nswland-fill",
      "topo-nswslope-dem",
      weatherFieldLayer(NSW_REGION),
      weatherArrowsLayer(NSW_REGION),
      "topo-nswcontours-minor",
      "topo-nswcontours-labels",
      "topo-job-contours",
      TOPO_CEILING,
    ]);
    moveTerrainIntoBasemap(
      map,
      {
        contours: ["topo-nswcontours-minor", "topo-nswcontours-labels"],
        weather: [
          weatherFieldLayer(NSW_REGION),
          weatherArrowsLayer(NSW_REGION),
        ],
        coverage: [],
        fire: [],
        slope: ["topo-nswslope-dem"],
        land: ["topo-nswland-fill"],
        hillshade: ["topo-nswhillshade-dem"],
      },
      "pm-",
    );
    expect(map.ids).toEqual([
      "pm-earth",
      "pm-landcover",
      "topo-nswhillshade-dem",
      "pm-water",
      "topo-nswslope-dem",
      weatherFieldLayer(NSW_REGION),
      weatherArrowsLayer(NSW_REGION),
      "topo-nswland-fill",
      "topo-nswcontours-minor",
      "topo-nswcontours-labels",
      "pm-water_stream",
      "pm-roads_minor",
      "pm-places_locality",
      "topo-job-contours",
      TOPO_CEILING,
    ]);
  });
});

// Mutation: add a track, route or pin layer in Map.tsx before the ceiling, and
// it draws under the topo band.
describe("TOPO_CEILING", () => {
  it("is the first layer Map.tsx adds by name", () => {
    const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");
    expect(/\bid: "([^"]+)"/.exec(source)?.[1]).toBe(TOPO_CEILING);
  });
});

// Mutation: rename an anchor, or pick one the roads or labels sit under, and
// the Terrain group lands nowhere, or over them.
describe("TERRAIN_BASEMAP_ANCHORS in the vector basemap Logjam Web draws", () => {
  const style = layers("protomaps", namedFlavor("light"), { lang: "en" });
  const index = (id: string) => style.findIndex((layer) => layer.id === id);

  it("are layers of the style, the shading's under the slope's", () => {
    for (const anchor of Object.values(TERRAIN_BASEMAP_ANCHORS))
      expect(index(anchor), anchor).toBeGreaterThan(0);
    expect(index(TERRAIN_BASEMAP_ANCHORS.hillshade)).toBeLessThan(
      index(TERRAIN_BASEMAP_ANCHORS.slope),
    );
  });

  it("leave every road, boundary and label above the whole Terrain group", () => {
    const top = Math.max(...Object.values(TERRAIN_BASEMAP_ANCHORS).map(index));
    for (const layer of style.filter(drawsOverTerrain))
      expect(index(layer.id), layer.id).toBeGreaterThanOrEqual(top);
  });
});

// Mutation: add the gauge layer before the pins' highlights are added, or drop
// it from PRESSABLE, and a gauge draws over a pin or a gauge press also opens
// the point popover.
describe("GAUGE_LAYER", () => {
  const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");

  it("is added over the topo ceiling and under the pins", () => {
    expect(source.indexOf("id: GAUGE_LAYER")).toBeGreaterThan(
      source.indexOf(`id: "${TOPO_CEILING}"`),
    );
    expect(source).toContain(`GAUGE_BELOW,\n      );`);
    // The highlight layers are added in a loop over this list.
    const highlights = source.indexOf(`["${GAUGE_BELOW}", "places"]`);
    expect(highlights).toBeGreaterThan(-1);
    expect(highlights).toBeLessThan(source.indexOf("id: GAUGE_LAYER"));
  });

  // Mutation: drop the PRESSABLE_LAYERS query in pressedGaugeId, and a gauge
  // under a pin also opens its panel.
  it("loses a press to a pin, route or track over it", () => {
    const at = (layers: Record<string, Record<string, unknown>[]>) => ({
      getLayer: () => ({}),
      queryRenderedFeatures: (_p: [number, number], o: { layers: string[] }) =>
        o.layers.flatMap((l) => layers[l] ?? []),
    });
    const gauge = { properties: { id: "212290" } };
    expect(pressedGaugeId(at({ [GAUGE_LAYER]: [gauge] }), [1, 1])).toBe(
      "212290",
    );
    expect(
      pressedGaugeId(
        at({ [GAUGE_LAYER]: [gauge], "place-circles": [{}] }),
        [1, 1],
      ),
    ).toBeNull();
    expect(
      pressedGaugeId(
        at({ [GAUGE_LAYER]: [gauge], "routes-hit": [{}] }),
        [1, 1],
      ),
    ).toBeNull();
  });

  // Mutation: return false, and pressing an open gauge reopens its panel.
  it("treats a press on the gauge whose panel it just closed as closing it", () => {
    const closed = { id: "212290", at: 1000 };
    expect(pressClosedGauge("212290", closed, 1100)).toBe(true);
    expect(pressClosedGauge("212291", closed, 1100)).toBe(false);
    expect(pressClosedGauge("212290", closed, 2000)).toBe(false);
    expect(pressClosedGauge("212290", null, 1100)).toBe(false);
  });

  it("is pressable, so a gauge press does not also ask 'what is here?'", () => {
    const pressable = /const PRESSABLE = \[([^\]]*)\]/.exec(source)?.[1];
    expect(pressable).toContain("GAUGE_LAYER");
    expect(pressable).toContain("PRESSABLE_LAYERS");
    expect(GAUGE_LAYER).toBe("gauge-drops");
  });
});

// Mutation: add the grid layers without a `GAUGE_BELOW` anchor, or drop the
// ids, and the grid lines draw over every pin; or rename an id on one client
// only and the two layerOrder files disagree.
describe("grid layers", () => {
  const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");
  const mobile = readFileSync(
    join(__dirname, "../../../../mobile/src/map/layerOrder.ts"),
    "utf8",
  );

  it("are added under the pins, at the gauges' height", () => {
    for (const id of ["GRID_LINES", "GRID_LABELS"]) {
      const at = source.indexOf(`id: ${id}`);
      expect(at).toBeGreaterThan(source.indexOf(`id: "${TOPO_CEILING}"`));
      expect(source.slice(at, at + 700)).toContain("GAUGE_BELOW,\n      );");
    }
  });

  it("have the ids Logjam GPS uses", () => {
    expect(mobile).toContain(`GRID_LINES = "${GRID_LINES}"`);
    expect(mobile).toContain(`GRID_LABELS = "${GRID_LABELS}"`);
  });

  // Both clients draw the one shared grid and title it from the same function
  // (ADR 0020). Mutation: build the lines or the row's title in one client
  // with its own code, or leave the old `mgaGrid` call, and that client's
  // file stops naming `mapGrid(` or `gridOverlayTitle(`.
  it("are built by shared mapGrid and titled by gridOverlayTitle on both clients", () => {
    const mobileSrc = (file: string) =>
      readFileSync(join(__dirname, "../../../../mobile/src/map", file), "utf8");
    const clients = [
      {
        draws: source,
        titles: readFileSync(join(__dirname, "LayersPopover.tsx"), "utf8"),
      },
      { draws: mobileSrc("GridLayer.tsx"), titles: mobileSrc("MapScreen.tsx") },
    ];
    expect(clients).toHaveLength(2);
    for (const { draws, titles } of clients) {
      expect(draws).toMatch(/\bmapGrid\(/);
      expect(titles).toMatch(/\bgridOverlayTitle\(/);
    }
  });
});

// Mutation: drop "visited-place-badges" from PLACE_MARK_LAYERS, the click and
// mouseenter registrations, or the showPlaces visibility effect in Map.tsx,
// and the badge on a visited pin asks "What is here?", shows no pointer, or
// stays green with Places hidden.
describe("visited-place-badges", () => {
  const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");
  it("is pressable and follows the Places toggle like its pin", () => {
    expect(PRESSABLE_LAYERS).toContain("visited-place-badges");
    expect(PLACE_PRESS_LAYERS).toContain("visited-place-badges");
    for (const ev of ["click", "mouseenter", "mouseleave"]) {
      expect(source).toContain(`map.on("${ev}", PLACE_PRESS_LAYERS,`);
    }
    expect(source).toMatch(
      /setLayoutProperty\(\s*"visited-place-badges",\s*"visibility"/,
    );
  });
});

describe("place hit discs", () => {
  const source = readFileSync(join(__dirname, "Map.tsx"), "utf8");
  // A map whose pins sit at the given screen points, with the press landing
  // on the drawn marks in `drawn` and the hit discs in `hit`.
  const at = (
    drawn: Record<string, string[]>,
    hit: Record<string, string[]>,
    pins: Record<string, [number, number]>,
  ) => ({
    getLayer: () => ({}),
    queryRenderedFeatures: (_p: [number, number], o: { layers: string[] }) =>
      o.layers.flatMap((l) =>
        (drawn[l] ?? hit[l] ?? []).map((id) => ({
          properties: { id },
          geometry: { type: "Point", coordinates: pins[id] },
        })),
      ),
    // The fake's lng/lat is already the screen point.
    project: ([x, y]: [number, number]) => ({ x, y }),
    unproject: ([x]: [number, number]) => ({ lng: x }),
  });

  // Mutation: return the first hit-disc feature instead of the nearest, and a
  // press beside one pin opens its neighbour.
  it("picks the pin nearest a press that misses every drawn pin", () => {
    const pins: Record<string, [number, number]> = {
      far: [118, 100],
      near: [92, 100],
      shared: [100, 120],
    };
    const map = at(
      {},
      { "place-hit": ["far", "near"], "shared-place-hit": ["shared"] },
      pins,
    );
    expect(pressedPlaceId(map, [100, 100])).toBe("near");
    expect(pressedPlaceId(map, [100, 115])).toBe("shared");
  });

  // Mutation: look at the hit discs first, and a press on a drawn badge opens
  // whichever pin's centre is nearer instead of the badge's own.
  it("gives a press on a drawn pin or badge to that pin", () => {
    const map = at(
      { "shared-place-badges": ["badged"] },
      { "place-hit": ["closer", "badged"] },
      { badged: [110, 90], closer: [101, 100] },
    );
    expect(pressedPlaceId(map, [100, 100])).toBe("badged");
  });

  // Mutation: project the feature's own longitude, and of two pins either side
  // of the 180th meridian the one on the far copy loses however close it is.
  it("measures a pin across the 180th meridian on the copy pressed", () => {
    const map = at(
      {},
      { "place-hit": ["east", "west"] },
      { east: [179, 0], west: [-178, 0] },
    );
    // Pressed at 181°: west (-178° = 182°) is 1 away, east 2.
    expect(pressedPlaceId(map, [181, 0])).toBe("west");
  });

  it("picks nothing where there is no place", () => {
    expect(pressedPlaceId(at({}, {}, {}), [100, 100])).toBeNull();
  });

  // Mutation: draw the discs at the pin's radius, drop them from PRESSABLE or
  // the Places toggle, have a route or track press stop yielding, or let a
  // place press or hover through while Measure or Draw is armed, and a pin is
  // as hard to hit as before, asks "What is here?", stays pressable with
  // Places hidden, opens a route as well, a draw point near a pin opens it,
  // or the crosshair turns into a pointer.
  it("are a finger across, pressable, follow the Places toggle and win over a line", () => {
    expect(PLACE_HIT_RADIUS * 2).toBeGreaterThanOrEqual(TOUCH_TARGET_MIN);
    expect(source).toContain(`"circle-radius": PLACE_HIT_RADIUS`);
    for (const id of PLACE_HIT_LAYERS) {
      expect(PRESSABLE_LAYERS).toContain(id);
      expect(PLACE_PRESS_LAYERS).toContain(id);
    }
    expect(source).toMatch(
      /for \(const id of PLACE_HIT_LAYERS\)\s+mapRef\.current\.setLayoutProperty\(id, "visibility"/,
    );
    for (const ev of ["click", "mouseenter", "mouseleave"]) {
      expect(source).toMatch(
        new RegExp(
          `map\\.on\\("${ev}", PLACE_PRESS_LAYERS, \\([a-z]*\\) => \\{\\n\\s+if \\(pickModeRef\\.current \\|\\| drawingRouteRef\\.current\\) return;`,
        ),
      );
    }
    const yields = source.match(
      /if \(pressedPlaceId\(map, \[e\.point\.x, e\.point\.y\]\)\) return;\n\s+const id = e\.features\?\.\[0\]\?\.properties\?\.(id|mediaId);/g,
    );
    expect(yields).toHaveLength(2);
  });
});
