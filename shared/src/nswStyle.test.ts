// The generated NSW style (scripts/basemap/generate-nsw-style.mjs) against
// what it names: every font and icon is vendored, the ids are namespaced, and
// the Terrain group's anchors are in it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BASEMAP_CATALOG } from "./geoPdfBaseLayers";
import {
  NSW_GLYPH_RANGES,
  NSW_SPRITE_FILES,
  NSW_STYLE,
  nswTerrainAnchor,
} from "./nswStyle";
import { TERRAIN_BASEMAP_ANCHORS } from "./terrain";

const vendored = (path: string) =>
  fileURLToPath(
    new URL(
      `../../frontend/public/${NSW_STYLE.assets}/${path}`,
      import.meta.url,
    ),
  );
const json = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(vendored(path), "utf8"));

const { layers } = NSW_STYLE;
const index = (id: string) => layers.findIndex((layer) => layer.id === id);

describe("the NSW style", () => {
  // Mutation: give the entry another id than the style's, or raise the
  // source's maxzoom to 16.
  it("is the source of the catalogue's hosted-vector entry", () => {
    expect(
      BASEMAP_CATALOG.filter((e) => e.kind === "hosted-vector").map(
        (e) => e.id,
      ),
    ).toEqual([NSW_STYLE.sourceId]);
    // Past 15 most bush tiles are empty, so more would blank the map there.
    expect(NSW_STYLE.sources[NSW_STYLE.sourceId]?.maxzoom).toBe(15);
  });

  // Mutation: have the generator leave a layer out of `nsw-`.
  it("holds the layers, each namespaced and on one of its sources", () => {
    // 418 when written: a generator that drops half the map must not pass.
    expect(layers.length).toBeGreaterThanOrEqual(380);
    expect(new Set(layers.map((l) => l.id)).size).toBe(layers.length);
    for (const layer of layers) {
      expect(layer.id.startsWith("nsw-")).toBe(true);
      if (layer.type !== "background")
        expect(Object.keys(NSW_STYLE.sources)).toContain(layer.source);
    }
  });

  // Mutation: take 8 out of the generator's DETAIL_ONLY for RoadAgg_M.
  it("draws walking tracks from the z16 tiles, which alone hold them", () => {
    const paths = layers.filter(
      (l) =>
        l["source-layer"] === "RoadAgg_M" &&
        JSON.stringify(l.filter) === '["==","_symbol",8]',
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path.minzoom).toBe(16);
      expect(NSW_STYLE.sources[path.source as string]).toMatchObject({
        minzoom: 16,
        maxzoom: 16,
      });
    }
  });

  // Mutation: delete a glyph range or fonts/OFL.txt from frontend/public/nsw-map.
  it("names only vendored fonts", () => {
    const named = new Set(
      layers.flatMap((l) => (l.layout?.["text-font"] as string[]) ?? []),
    );
    expect(named.size).toBeGreaterThanOrEqual(4);
    expect([...named].sort()).toEqual(NSW_STYLE.fonts);
    for (const font of named)
      expect(readdirSync(vendored(`fonts/${font}`)).sort()).toEqual(
        NSW_GLYPH_RANGES.map((range) => `${range}.pbf`).sort(),
      );
    expect(existsSync(vendored("fonts/OFL.txt"))).toBe(true);
  });

  // Mutation: delete a sprite entry or sprite@2x.png from frontend/public/nsw-map.
  it("names only icons the vendored sprite holds, at both densities", () => {
    const icons = layers.flatMap((l) =>
      [
        l.layout?.["icon-image"],
        l.paint?.["fill-pattern"],
        l.paint?.["line-pattern"],
      ].filter((v): v is string => typeof v === "string"),
    );
    expect(icons.length).toBeGreaterThanOrEqual(60);
    for (const file of NSW_SPRITE_FILES)
      expect(existsSync(vendored(file))).toBe(true);
    for (const sheet of ["sprite.json", "sprite@2x.json"]) {
      const held = json(sheet);
      const missing = icons.filter(
        (icon) =>
          !icon.startsWith(`${NSW_STYLE.spriteId}:`) ||
          !(icon.slice(NSW_STYLE.spriteId.length + 1) in held),
      );
      expect(missing).toEqual([]);
    }
  });

  // Mutation: have the generator leave the creek lines under the water fills,
  // or swap the two anchors.
  it("has its Terrain anchors in order, water under the creek lines", () => {
    const hillshade = index(
      nswTerrainAnchor(TERRAIN_BASEMAP_ANCHORS.hillshade),
    );
    const slope = index(nswTerrainAnchor(TERRAIN_BASEMAP_ANCHORS.slope));
    expect(hillshade).toBeGreaterThan(0);
    expect(slope).toBeGreaterThan(hillshade);
    // Contours and labels over the whole Terrain group.
    expect(
      layers.findIndex((l) => l["source-layer"] === "Contours"),
    ).toBeGreaterThan(slope);
    expect(layers.findIndex((l) => l.type === "symbol")).toBeGreaterThan(slope);
  });
});
