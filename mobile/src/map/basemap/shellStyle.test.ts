import { readFileSync } from "node:fs";
import {
  DEFAULT_THEME_SCHEME_ID,
  NSW_STYLE,
  THEME_SCHEMES,
} from "@logjam/shared";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { BAND_MARKERS } from "../layerOrder";
import { BASEMAP_ASSETS_COMMIT } from "./basemapAssetsVersion";

import {
  BASEMAP_ASSETS_REMOTE_BASE,
  buildShellStyle,
  drawnNsw,
} from "./shellStyle";

const theme = THEME_SCHEMES[DEFAULT_THEME_SCHEME_ID].tokens;

describe("buildShellStyle", () => {
  it("uses bundled file:// URLs when the local assets base is available", () => {
    const style = buildShellStyle(
      "file:///data/user/0/earth.logjam.gps/files/basemap-assets/",
      "light",
      theme,
    );
    expect(style.glyphs).toBe(
      "file:///data/user/0/earth.logjam.gps/files/basemap-assets/fonts/{fontstack}/{range}.pbf",
    );
    expect(style.sprite).toBe(
      "file:///data/user/0/earth.logjam.gps/files/basemap-assets/sprites/v4/light",
    );
  });

  it("falls back to the remote asset host when install failed", () => {
    const style = buildShellStyle(null, "light", theme);
    expect(style.glyphs).toBe(
      `${BASEMAP_ASSETS_REMOTE_BASE}/fonts/{fontstack}/{range}.pbf`,
    );
    expect(style.sprite).toBe(`${BASEMAP_ASSETS_REMOTE_BASE}/sprites/v4/light`);
  });

  it("selects the sprite flavor", () => {
    expect(buildShellStyle(null, "dark", theme).sprite).toMatch(
      /\/sprites\/v4\/dark$/,
    );
  });

  it("is a style OBJECT with a background layer (never an empty style)", () => {
    const style = buildShellStyle(null, "light", theme);
    expect(style.version).toBe(8);
    expect(style.layers[0]?.type).toBe("background");
  });
});

describe("the NSW style in the shell", () => {
  const local = "file:///data/basemap-assets/";
  const ids = (assets: string | null) =>
    buildShellStyle(assets, "light", theme, {}).layers.map((l) => l.id);

  // Mutation: put the whole style in one band: the hillshade draws over the
  // roads and labels, or under the land fills.
  it("splits the layers round the Terrain group's bands", () => {
    const all = ids(local);
    const at = (id: string) => all.indexOf(id);
    for (const layer of NSW_STYLE.layers)
      expect(at(layer.id)).toBeGreaterThan(0);
    expect(at("nsw-NPWSReserve/NationalPark")).toBeLessThan(
      at(BAND_MARKERS.land),
    );
    expect(at("nsw-HydroArea/Watercourse/0")).toBeGreaterThan(
      at(BAND_MARKERS.shading),
    );
    expect(at("nsw-HydroArea/Watercourse/0")).toBeLessThan(
      at(BAND_MARKERS.water),
    );
    expect(at("nsw-Contours/Contour Line, Major")).toBeGreaterThan(
      at(BAND_MARKERS.terrain),
    );
  });

  // Mutation: draw the copies over the other roads, at full width, or before
  // their thin line, and a place with tiles changes; drop them, or give them the
  // thin line's own minzoom, and a z13 parent has no local roads.
  it("keeps thin roads over a parent tile, hidden under the rest elsewhere", () => {
    const layers = buildShellStyle(local, "light", theme, {}).layers as {
      id: string;
      minzoom?: number;
      maxzoom?: number;
      filter?: unknown[];
      paint?: Record<string, unknown>;
    }[];
    const originals = layers.filter((l) => !l.id.endsWith(" under"));
    expect(originals.filter((l) => l.id.startsWith("nsw-"))).toEqual(
      NSW_STYLE.layers,
    );
    const copies = layers.filter((l) => l.id.endsWith(" under"));
    expect(copies.map((l) => l.id)).toContain(
      "nsw-RoadAgg_M/Track-Vehicular_1/0 under",
    );
    expect(copies.length).toBeGreaterThanOrEqual(16);
    for (const copy of copies) {
      // Laid out in a z12 tile, invisible until its line may be missing.
      expect(copy.minzoom).toBe(12);
      expect(copy.maxzoom).toBeUndefined();
      const thin = originals.find((l) => `${l.id} under` === copy.id)!;
      const from = thin.minzoom === 12 ? 16 : thin.minzoom!;
      expect(copy.paint!["line-opacity"]).toEqual([
        "step",
        ["zoom"],
        0,
        from,
        1,
      ]);
      // Drawn beside its own line, it is no wider and lies under every road.
      if (from < 16)
        expect(copy.paint!["line-width"]).toBeLessThanOrEqual(
          thin.paint!["line-width"] as number,
        );
      expect(layers.indexOf(copy)).toBeLessThan(
        layers.findIndex(
          (l) => originals.includes(l) && l.id.startsWith("nsw-RoadAgg_M/"),
        ),
      );
      const covers = layers
        .slice(layers.indexOf(copy) + 1)
        .filter(
          (l) =>
            l.id.startsWith("nsw-RoadAgg_M/") &&
            l.minzoom === 16 &&
            !l.id.endsWith(" under") &&
            l.filter?.[2] === copy.filter![2] &&
            !l.paint!["line-dasharray"] &&
            (l.paint!["line-width"] as number) >
              (copy.paint!["line-width"] as number),
        );
      expect(covers, copy.id).not.toEqual([]);
    }
  });

  // Mutation: keep the symbol layers while the bundled copy is missing: they
  // ask Protomaps for Public Sans, and their tiles fail.
  it("draws only what needs no asset until the bundled copy is there", () => {
    const style = buildShellStyle(null, "light", theme, {});
    expect(style.sprite).toBe(`${BASEMAP_ASSETS_REMOTE_BASE}/sprites/v4/light`);
    expect(style.layers.some((l) => l.type === "symbol")).toBe(false);
    expect(ids(null).length).toBeGreaterThan(150);
  });

  // Mutation: decide from the pick: offline, or while another basemap stands
  // in, the NSW layers would still be fetched.
  it("is drawn only when the resolver says so", () => {
    const nsw = {
      status: "ok",
      key: "k",
      sourceType: "hosted-vector",
      origin: "remote",
    } as const;
    expect(drawnNsw([nsw])).toBe(nsw);
    expect(
      drawnNsw([
        { status: "unavailable", key: "k", reason: "online-only-source" },
      ]),
    ).toBeNull();
    expect(buildShellStyle(local, "light", theme).sources).toEqual({});
  });

  // Mutation: keep the world-wide white background offline (it hides the
  // overview map), or leave the service's URL in a source.
  it("offline reads the saved file alone, on white only inside the areas", () => {
    const style = buildShellStyle(local, "light", theme, {
      tiles: ["mbtiles:///files/a.mbtiles"],
      savedBoxes: [[150, -34, 151, -33]],
    });
    for (const id of Object.keys(NSW_STYLE.sources))
      expect(style.sources[id]).toMatchObject({
        tiles: ["mbtiles:///files/a.mbtiles"],
      });
    expect(style.sources["nsw-base"]).toMatchObject({ minzoom: 8 });
    expect(style.layers.find((l) => l.id === "nsw-background")).toMatchObject({
      type: "fill",
      source: "nsw-saved-paper",
    });
  });

  // Mutation: gather the boxes into one MultiPolygon: MapLibre fills it even-odd,
  // so where two saved areas overlap the overview map shows through.
  it("keeps each saved area its own shape, so an overlap stays white", () => {
    const style = buildShellStyle(local, "light", theme, {
      tiles: ["mbtiles:///files/a.mbtiles"],
      savedBoxes: [
        [150, -34, 151, -33],
        [150.5, -34, 151.5, -33],
      ],
    });
    expect(style.sources["nsw-saved-paper"]).toMatchObject({
      data: {
        features: [
          { geometry: { type: "Polygon" } },
          { geometry: { type: "Polygon" } },
        ],
      },
    });
  });

  // Mutation: regenerate the style and skip fetch-assets.sh, or drop a glyph
  // range, a sprite file or the OFL text from the zip: the phone lacks it.
  it("has its fonts and sprite in the bundled zip, under a new version", () => {
    const files = new Set(
      Object.keys(
        unzipSync(
          readFileSync(
            new URL(
              "../../../assets/basemap/basemap-assets.zip",
              import.meta.url,
            ),
          ),
        ),
      ),
    );
    expect(NSW_STYLE.fonts.length).toBeGreaterThanOrEqual(4);
    for (const font of NSW_STYLE.fonts)
      for (const range of NSW_STYLE.glyphRanges)
        expect(files).toContain(`fonts/${font}/${range}.pbf`);
    for (const name of NSW_STYLE.spriteFiles)
      expect(files).toContain(`sprites/nsw/${name}`);
    expect(files).toContain("fonts/OFL-Public-Sans.txt");
    expect(BASEMAP_ASSETS_COMMIT).toContain(
      NSW_STYLE.assets.replace("nsw-map/", "+"),
    );
  });
});
