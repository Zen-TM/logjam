import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { TERRARIUM } from "./demSources.js";
import { layerIn, WORLDS_WITH_SIMULATED } from "./regions.js";
import { SIM_WORLD } from "./simRegions.js";
import { drawnMaxzoom } from "./regions.js";
import { TERRARIUM_TERRAIN, WORLD_CONTOURS } from "./terrarium.js";

describe("the world tier's heights", () => {
  // Mutation: give the hillshade an `archivePath`, a slope, or a maxzoom of 15
  // in terrarium.ts, or point SIM_WORLD back at an archive.
  it("are the public Terrarium tiles, hillshade to z14 online, z13 saved, and no slope", () => {
    const { heights, hillshade } = TERRARIUM_TERRAIN;
    expect(SIM_WORLD.terrain).toMatchObject(TERRARIUM_TERRAIN);
    expect(SIM_WORLD.dem).toEqual([heights]);
    // A stored climb label names this id (ADR 0028).
    expect(heights.id).toBe(TERRARIUM.id);
    for (const layer of [heights, hillshade]) {
      expect(layer.archivePath).toBeNull();
      expect(layer.urlTemplate).toBe(TERRARIUM.urlTemplate);
    }
    expect([hillshade.minzoom, hillshade.maxzoom]).toEqual([0, 13]);
    expect(drawnMaxzoom(hillshade)).toBe(14);
    expect(layerIn(SIM_WORLD, "slope")).toBeNull();
  });

  // Mutation: give `WORLD_CONTOURS` a maxzoom of 14, or leave contours off
  // SIM_WORLD, or declare them on `EMPTY_WORLD`.
  it("has contours in the simulated world, one zoom of them, and none in prod's", () => {
    const contours = layerIn(SIM_WORLD, "contours")!;
    expect([contours.minzoom, contours.maxzoom]).toEqual([12, 12]);
    expect(WORLD_CONTOURS.archivePath).toBe(
      "master/contours/world-10m.pmtiles",
    );
    expect(layerIn(WORLDS_WITH_SIMULATED[0], "contours")).toBeNull();
  });

  // The page is static, so it cannot read the declaration: this holds the two
  // together. Turning the tier on sends every map view outside a region to
  // AWS, which the page's text as it stands does not say.
  // Mutation: set `EMPTY_WORLD`'s `terrain` to `TERRARIUM_TERRAIN` in
  // regions.ts and leave privacy.html as it is.
  it("are named by the privacy page once prod's world declares them", () => {
    const [prod] = WORLDS_WITH_SIMULATED;
    const page = readFileSync(
      join(import.meta.dirname, "../../frontend/public/privacy.html"),
      "utf8",
    ).replace(/\s+/g, " ");
    // The sentence each item must gain, and only with the tier on: the live
    // map's ("Terrain and elevation") and a print's ("GeoPDFs").
    const said = {
      "Terrain and elevation":
        "Over ground outside the regions Logjam covers, the hillshade and heights of the live map come from the same tile set, so the host receives your IP address and the tile coordinates of the areas you view.",
      GeoPDFs:
        "Over ground outside the regions Logjam covers, the hillshade of a GeoPDF comes from the same tile set, so the host receives your IP address and the tile coordinates of the export area.",
    };
    const on = layerIn(prod, "hillshade")?.urlTemplate != null;
    for (const [item, sentence] of Object.entries(said))
      expect(
        page.includes(sentence),
        `privacy.html and the declaration disagree: with the world tier on, the "${item}" item must say "${sentence}" and the page needs a new date (shared/src/consent.ts); with it off, the page must not say it`,
      ).toBe(on);
  });
});
