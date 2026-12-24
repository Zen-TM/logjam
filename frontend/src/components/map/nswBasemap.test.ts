import {
  NSW_STYLE,
  nswTerrainAnchor,
  TERRAIN_BASEMAP_ANCHORS,
} from "@logjam/shared";
import { describe, expect, it, vi } from "vitest";

import {
  addNswBasemap,
  NSW_PROTOCOL,
  nswGlyphUrl,
  setNswVisibility,
} from "./nswBasemap";

const ORIGIN = "https://logjam.test";

describe("the NSW basemap on Logjam Web", () => {
  // Mutation: drop the rewrite, or match any font: NSW's labels would ask
  // Protomaps for Public Sans, or OSM Vector's ask us for Noto Sans.
  it("sends NSW's fonts, and only those, to our origin", () => {
    const assets = "https://protomaps.github.io/basemaps-assets/fonts";
    for (const url of [
      `${assets}/Public%20Sans%20Bold/0-255.pbf`,
      `${assets}/Public Sans Bold/0-255.pbf`,
    ])
      expect(nswGlyphUrl(url, ORIGIN)).toBe(
        `${ORIGIN}/${NSW_STYLE.assets}/fonts/Public%20Sans%20Bold/0-255.pbf`,
      );
    expect(
      nswGlyphUrl(`${assets}/Noto%20Sans%20Regular/0-255.pbf`, ORIGIN),
    ).toBeNull();
    expect(nswGlyphUrl(`${ORIGIN}/api/places`, ORIGIN)).toBeNull();
  });

  // Mutation: add the layers visible whatever is picked, or leave one out of
  // the toggle: two basemaps draw at once.
  it("mounts and hides every layer of the style", () => {
    const map = {
      addSprite: vi.fn(),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      setLayoutProperty: vi.fn(),
    };
    addNswBasemap(map as never, "none", ORIGIN);
    expect(map.addSprite).toHaveBeenCalledWith(
      "nsw",
      `${ORIGIN}/${NSW_STYLE.assets}/sprite`,
    );
    expect(map.addLayer).toHaveBeenCalledTimes(NSW_STYLE.layers.length);
    expect(
      map.addLayer.mock.calls.every(([l]) => l.layout.visibility === "none"),
    ).toBe(true);
    setNswVisibility(map, "visible");
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(
      NSW_STYLE.layers.length,
    );
    expect(NSW_STYLE.layers.map((l) => l.id)).toContain(
      nswTerrainAnchor(TERRAIN_BASEMAP_ANCHORS.hillshade),
    );
  });

  // Mutation: drop `sparse` or the protocol, and a pruned tile draws blank.
  it("reads both sources through the protocol, sparse", () => {
    const map = { addSprite: vi.fn(), addSource: vi.fn(), addLayer: vi.fn() };
    addNswBasemap(map as never, "visible", ORIGIN);
    expect(map.addSource).toHaveBeenCalledTimes(2);
    for (const [, source] of map.addSource.mock.calls) {
      expect(source.sparse).toBe(true);
      expect(source.tiles[0]).toMatch(
        new RegExp(`^${NSW_PROTOCOL}://https://`),
      );
    }
  });
});
