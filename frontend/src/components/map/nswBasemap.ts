// The NSW vector basemap on Logjam Web: NSW's tiles drawn with the style we
// keep (shared `NSW_STYLE`), its fonts and sprite served from our own origin.
import { BASEMAP_CATALOG, NSW_STYLE } from "@logjam/shared";
import type * as maplibregl from "maplibre-gl";

export function addNswBasemap(
  map: Pick<maplibregl.Map, "addSprite" | "addSource" | "addLayer">,
  visibility: "visible" | "none",
  origin: string,
) {
  const entry = BASEMAP_CATALOG.find((e) => e.id === NSW_STYLE.sourceId);
  if (!entry) throw new Error("nsw-base missing from BASEMAP_CATALOG");
  map.addSprite(NSW_STYLE.spriteId, `${origin}/${NSW_STYLE.assets}/sprite`);
  for (const [id, source] of Object.entries(NSW_STYLE.sources))
    map.addSource(id, { ...source, attribution: entry.attributionHtml });
  for (const layer of NSW_STYLE.layers)
    map.addLayer({
      ...layer,
      layout: { ...layer.layout, visibility },
    } as maplibregl.LayerSpecification);
}

export function setNswVisibility(
  map: Pick<maplibregl.Map, "setLayoutProperty">,
  visibility: "visible" | "none",
) {
  for (const layer of NSW_STYLE.layers)
    map.setLayoutProperty(layer.id, "visibility", visibility);
}

/**
 * A style has one glyphs URL and the map's is Protomaps' assets, so a request
 * for one of NSW's font stacks is sent to our copy instead.
 */
export function nswGlyphUrl(url: string, origin: string): string | null {
  const match = /\/fonts\/([^/]+)\/(\d+-\d+\.pbf)$/.exec(url);
  if (!match) return null;
  const font = decodeURIComponent(match[1]);
  return NSW_STYLE.fonts.includes(font)
    ? `${origin}/${NSW_STYLE.assets}/fonts/${encodeURIComponent(font)}/${match[2]}`
    : null;
}
