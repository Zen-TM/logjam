// The NSW vector basemap on Logjam Web: NSW's tiles drawn with the style we
// keep (shared `NSW_STYLE`), its fonts and sprite served from our own origin.
import { BASEMAP_CATALOG, isNswTileMissing, NSW_STYLE } from "@logjam/shared";
import type * as maplibregl from "maplibre-gl";

/** NSW's tiles go through `nswTile`: a missing one must not draw as empty. */
export const NSW_PROTOCOL = "logjam-nsw";

const missing = new Set<string>();

/** By `status`, as MapLibre reads a tile's failure. */
const tileError = (status: number) =>
  Object.assign(new Error(`NSW tile: ${status}`), { status });

/**
 * MapLibre's protocol handler for `logjam-nsw://<tile URL>`. A tile the server
 * does not hold is a 404, which a `sparse` source cuts from the nearest
 * ancestor; the server's own 204 would draw an empty tile over it.
 */
export async function nswTile(
  params: { url: string },
  abort: AbortController,
): Promise<{ data: ArrayBuffer }> {
  const url = params.url.slice(`${NSW_PROTOCOL}://`.length);
  if (missing.has(url)) throw tileError(404);
  let res: Response;
  try {
    res = await fetch(url, { signal: abort.signal });
  } catch (error) {
    if (abort.signal.aborted) throw error;
    throw tileError(0);
  }
  if (res.ok && res.status !== 204) return { data: await res.arrayBuffer() };
  if (!isNswTileMissing(res.status, await res.text()))
    throw tileError(res.status);
  missing.add(url);
  throw tileError(404);
}

export function addNswBasemap(
  map: Pick<maplibregl.Map, "addSprite" | "addSource" | "addLayer">,
  visibility: "visible" | "none",
  origin: string,
) {
  const entry = BASEMAP_CATALOG.find((e) => e.id === NSW_STYLE.sourceId);
  if (!entry) throw new Error("nsw-base missing from BASEMAP_CATALOG");
  map.addSprite(NSW_STYLE.spriteId, `${origin}/${NSW_STYLE.assets}/sprite`);
  for (const [id, source] of Object.entries(NSW_STYLE.sources))
    map.addSource(id, {
      ...source,
      tiles: source.tiles.map((url) => `${NSW_PROTOCOL}://${url}`),
      // Experimental in MapLibre GL JS: a 404 tile is cut from an ancestor.
      sparse: true,
      attribution: entry.attributionHtml,
    } as maplibregl.SourceSpecification);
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
