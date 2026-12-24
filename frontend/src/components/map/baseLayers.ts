import {
  LISTED_BASEMAPS,
  basemapHere,
  NSW_STYLE,
  offeredBasemaps,
  vectorBasemapIn,
  type BasemapCatalogEntry,
  type LonLatBox,
} from "@logjam/shared";
import nswThumb from "./nswThumb.png";

/** The Katoomba tile the pictures are of: a hosted-vector server's probe. */
const NSW_PROBE = NSW_STYLE.sources[NSW_STYLE.sourceId]!.tiles[0]!.replace(
  "{z}",
  "13",
)
  .replace("{x}", "7516")
  .replace("{y}", "4911");

// Derived from the canonical shared basemap catalog —
// same ids, order, URLs, and zoom caps as before the consolidation. The
// interactive map uses displayMaxZoom (six-imagery stays capped at 18 here
// while the GeoPDF renderer keeps fetching its native 20).
//
// `kind` rides along because the two entry kinds are not interchangeable
// downstream: a raster entry is an XYZ template, the vector entry a PMTiles
// archive drawn from its style, a hosted-vector entry a provider's vector
// tiles drawn from ours.
const toBaseLayer = (entry: BasemapCatalogEntry) => ({
  id: entry.id,
  name: entry.name,
  kind: entry.kind,
  // Vector has no XYZ template — `tiles` stays empty and the picker falls back
  // to a captioned placeholder instead of a tile thumbnail.
  tiles: entry.kind === "raster" ? [entry.urlTemplate] : [],
  maxzoom: entry.displayMaxZoom,
  attribution: entry.attributionHtml,
  // A hosted-vector entry has no raster tile to show, so its picture is
  // bundled, and its server is asked directly whether it is up.
  ...(entry.kind === "hosted-vector" && {
    thumbnail: nswThumb,
    probe: NSW_PROBE,
  }),
});

/** The gallery's basemaps for the ground a map shows (ADR 0051). */
export const baseLayersFor = (view: LonLatBox) =>
  offeredBasemaps(view).map(toBaseLayer);

/**
 * The basemap Logjam Web draws for a stored pick: the pick where the view
 * offers it, else the vector map where that is offered (what an unoffered pick
 * has always shown), else `basemapHere`'s. Guard: `baseLayers.test.ts`.
 */
export function basemapPicked(stored: string, view: LonLatBox): string {
  const offered = offeredBasemaps(view).map((entry) => entry.id);
  return offered.includes(stored)
    ? stored
    : (vectorBasemapIn(offered) ?? basemapHere(stored, view));
}

const offerOf = (view: LonLatBox) =>
  [
    ...offeredBasemaps(view).map((entry) => entry.id),
    basemapHere("", view),
  ].join();

/**
 * `prev` while `next` lists the same basemaps and falls back to the same one,
 * else `next`: a view held in state this way changes only when the gallery
 * would, so a pan within one region redraws nothing for it.
 */
export const viewForBasemaps = (prev: LonLatBox, next: LonLatBox): LonLatBox =>
  offerOf(prev) === offerOf(next) ? prev : next;

/**
 * The full offered catalogue, wherever the map is, so every basemap source
 * stays mounted and the GeoPDF dialog lists them all. A stored pick that
 * `baseLayersFor` does not list shows `basemapPicked`'s (App.tsx).
 */
export const BASE_LAYERS = LISTED_BASEMAPS.map(toBaseLayer);
