// The save screen's preview draws what the map draws, bar what a save does
// not carry. Read as text: neither screen has a render test.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

/** The JSX elements a screen mounts, by name. */
const mounted = (source: string) =>
  new Set([...source.matchAll(/<([A-Z]\w+)[\s/>]/g)].map((m) => m[1]));

describe("the save screen's preview", () => {
  const preview = mounted(read("RegionDownloadScreen.tsx"));
  const map = mounted(read("MapScreen.tsx"));

  // Mutation: drop any of these from RegionDownloadScreen, and the preview
  // loses that overlay though the map shows it.
  it("mounts the map's own overlay layers", () => {
    const shared = [
      "TerrainGroupLayers",
      "GroundBandLayers",
      "PlaceRoutesLayer",
      "RoutesLayer",
      "TrackMapLayers",
      "GridLayer",
      "PlacePinsLayer",
    ];
    for (const layer of shared) {
      expect(map.has(layer), `MapScreen: ${layer}`).toBe(true);
      expect(preview.has(layer), `preview: ${layer}`).toBe(true);
    }
  });

  // Mutation: drop either PlaceRoutesLayer from RegionDownloadScreen.
  it("mounts both route layers", () => {
    const source = read("RegionDownloadScreen.tsx");
    expect(source).toMatch(/<PlaceRoutesLayer linkedType="place"/);
    expect(source).toMatch(/<PlaceRoutesLayer linkedType="tripLog"/);
  });

  // Mutation: mount WeatherLayers or GaugesLayer in RegionDownloadScreen, and
  // the preview says a save keeps a forecast or a gauge reading it doesn't.
  it("leaves out what a save does not keep", () => {
    expect(map.has("WeatherLayers")).toBe(true);
    expect(map.has("GaugesLayer")).toBe(true);
    expect(preview.has("WeatherLayers")).toBe(false);
    expect(preview.has("GaugesLayer")).toBe(false);
  });

  // Mutation: drop the `rememberShownLayers` call from MapScreen, and the
  // preview draws none of the user's pins, routes, tracks or imports.
  it("reads the switches the map remembered", () => {
    expect(read("MapScreen.tsx")).toMatch(/rememberShownLayers\(\{/);
    expect(read("RegionDownloadScreen.tsx")).toMatch(/readShownLayers\(\)/);
  });
});
