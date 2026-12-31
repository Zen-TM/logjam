// Where the map's layers sit relative to each other, decided by NAME.
//
// MLRN's `layerIndex` is a position in whatever stack the style holds when the
// layer mounts, and the native side clamps an index past the end to "just
// under the top layer". A LiDAR overlay switched on after the place pins
// mounted — or mounted before them, when the stack was still short — could
// therefore land above the pins. Anchoring to a layer by id cannot: the layer
// waits for its anchor and is inserted directly below it.
//
// Bottom to top: the bands of `BAND_MARKERS`, the offline shade and the outline
// of saved ground, then the ground band (topo overlays, GeoPDFs, vector
// imports), place and trip routes, saved routes, recorded tracks, nav line, place
// pins. The route being drawn is deliberately unanchored and stays on top.

import { TERRAIN_BASEMAP_ANCHORS } from "@logjam/shared";

/** Lowest place-pin layer, always mounted: everything but the pins goes below it. Guard: mobile/src/map/layerOrder.test.ts. */
export const PIN_FLOOR = "shared-place-halo";

/**
 * `beforeId` for the shared-places layers of a `PlacePinsLayer` and for the
 * focused pin's ring: all under the owned halo. A basemap switch re-adds sources
 * in no set order, and unanchored shared pins would then land over the user's
 * own, carrying `PIN_FLOOR` and all that sits below it with them. The ring sits
 * just above `PIN_FLOOR`, so every point and line stays under it, its line over
 * its casing. Guard: mobile/src/map/layerOrder.test.ts.
 */
export function sharedPinBeforeIds(idPrefix: string): Record<string, string> {
  return chainBeforeIds(
    [
      "shared-place-halo",
      "owned-focus-edge",
      "owned-focus-line",
      "shared-focus-edge",
      "shared-focus-line",
      "shared-place-circles",
      "shared-place-badges",
      "shared-place-labels",
    ].map((id) => idPrefix + id),
    `${idPrefix}place-halo`,
  );
}

/** The map grid, drawn at the gauges' height: over the ground band, under every pin. Agrees with frontend/src/components/map/layerOrder.ts (GRID_LINES, GRID_LABELS); guard: layerOrder.test.ts. */
export const GRID_LINES = "mga-grid-lines";
export const GRID_LABELS = "mga-grid-labels";

/** Lowest saved-route layer, always mounted (RoutesLayer never unmounts). Guard: mobile/src/map/layerOrder.test.ts. */
export const ROUTES_FLOOR = "saved-routes-casing";

/**
 * Empty layers of the shell style, bottom to top, each the top of a band of
 * the basemap: a layer goes in directly under its band's marker. Offline there
 * is one basemap stack per saved area, and the Terrain group lies between the
 * layers of a stack (shared TERRAIN_BASEMAP_ANCHORS), so the stacks are mounted
 * band by band, not one above the other: hillshade, slope and contours then lie
 * under the roads and labels of every saved area. A band is filled in mount
 * order, the last on top, so nothing has to remount when a saved area joins.
 * A style reload keeps the bands but can reorder the saved areas inside one,
 * which shows only where saves overlap: they are clips of the same map.
 * Guard: layerOrder.test.ts ("two saved areas and the Terrain group").
 */
export const BAND_MARKERS = {
  /** The bundled overview map, under every basemap: drawn only where nothing better is. */
  overview: "band-overview",
  /**
   * The saved clips of the basemap the user picked, online, at the zooms past
   * the detail they were saved at: UNDER that basemap's own remote source,
   * which is sharper there, and seen where a remote tile is missing. Named,
   * not left to mount order, so it holds however connectivity flaps. Guard: layerOrder.test.ts ("saved clips and the remote basemap").
   */
  savedBelow: "band-saved-below",
  /** A raster basemap, or a vector stack's land fills. */
  land: "band-land",
  /**
   * The pick's saved clips, online and offline: OVER its remote source, whose
   * coarse tiles MapLibre stretches over sharp saved ones while the finer
   * load, and over the basemap that stands in while its server is down. Under
   * the hillshade.
   */
  savedAbove: "band-saved-above",
  /** The hillshade. */
  shading: "band-shading",
  /** A vector stack's water fill. */
  water: "band-water",
  /** The slope, and the contours above it. */
  terrain: "band-terrain",
  /** A vector stack's streams, roads, boundaries and labels. */
  top: "band-top",
} as const;

/**
 * The marker of the Terrain layers anchored at a Protomaps layer. Both anchors
 * start a band of the stack, so this is what `terrainBeforeIds` reads where
 * Logjam Web has the layer itself.
 */
export function terrainBandMarker(anchor: string): string {
  return anchor === TERRAIN_BASEMAP_ANCHORS.hillshade
    ? BAND_MARKERS.shading
    : BAND_MARKERS.terrain;
}

/**
 * `beforeId` of each raster basemap layer that is a saved clip (`placement`,
 * from the resolver), by layer id (`layerId` maps a source key to it), offline
 * as online: oldest to newest under `BAND_MARKERS.savedAbove`, or under
 * `BAND_MARKERS.savedBelow` past its own detail. Any other layer (the remote)
 * is absent: it takes the land band. Used by the map and both
 * pickers. Guard: layerOrder.test.ts ("saved clips and the remote basemap").
 */
export function savedClipBeforeIds(
  resolved: readonly {
    status: string;
    key: string;
    sourceType?: string;
    placement?: "below" | "above";
  }[],
  layerId: (key: string) => string,
): Record<string, string> {
  const clips = (placement: "below" | "above") =>
    resolved
      .filter(
        (r) =>
          r.status === "ok" &&
          r.sourceType === "raster" &&
          r.placement === placement,
      )
      .map((r) => layerId(r.key));
  return {
    ...chainBeforeIds(clips("below"), BAND_MARKERS.savedBelow),
    ...chainBeforeIds(clips("above"), BAND_MARKERS.savedAbove),
  };
}

/**
 * `beforeId` for each id of a stack listed bottom to top: every layer goes
 * directly under the next one, the last under `anchor`. Mount order then no
 * longer matters, which is the point — a layer added later slots into place.
 */
export function chainBeforeIds(
  ids: readonly string[],
  anchor: string,
): Record<string, string> {
  return Object.fromEntries(ids.map((id, i) => [id, ids[i + 1] ?? anchor]));
}
