// The direction arrows drawn along a route line, as a pure style builder.
//
// The arrowhead itself, the segment split and the sizes both clients must agree
// on live in `@logjam/shared` (`shared/src/routeArrow.ts`) — Logjam Web draws the
// same arrows; text glyph arrows suffer alignment defects documented there.
// What stays here is the MLRN-shaped style object, because MapLibre Native and
// MapLibre GL JS spell their layer properties differently.
//
// Split out of `RouteDraftLayer` (which pulls in React Native and MLRN) so the
// style can be asserted in a plain node test — the same split
// `topoVectorLayers.ts` uses.
import type {
  FilterSpecification,
  SymbolLayerStyle,
} from "@maplibre/maplibre-react-native";
import {
  ARROW_FEATURE_KIND,
  ROUTE_ARROW_ICON_SIZE,
  ROUTE_ARROW_IMAGE,
  ROUTE_ARROW_SDF_URI,
  MAP_INK,
} from "@logjam/shared";

// Re-exported so this module stays the one import for a layer that draws
// arrows, rather than every call site reaching into two packages.
export {
  ARROW_FEATURE_KIND,
  ROUTE_ARROW_IMAGE,
  ROUTE_ARROW_MIN_ZOOM,
  arrowSegmentFeatures,
} from "@logjam/shared";

/**
 * Which way the line runs, as arrows along it — MapLibre spaces and rotates
 * them itself, so they re-space as you zoom and cost no React views
 * (recreating React view markers on every drag frame causes dragging an anchor
 * to stutter).
 *
 * A STYLE, not a component of ours, and three things here are load-bearing:
 *
 * - The layer has to be a DIRECT child of its `GeoJSONSource`. MLRN injects
 *   `source` onto the source's immediate children with `cloneElement`, so a
 *   layer wrapped in a component of ours never learns which source it belongs
 *   to, falls back to the default source id and draws nothing.
 * - The image must be registered as **SDF**. `iconColor` and `iconHaloColor`
 *   are ignored for an ordinary bitmap, so a non-SDF arrow would be one fixed
 *   colour for every route — the per-feature `["get", "routeColor"]` expression
 *   below only works because the image is a distance field the GPU tints.
 * - `iconAllowOverlap`/`iconIgnorePlacement` so an arrow never loses a
 *   placement contest with a street label, and `iconKeepUpright` off (the
 *   default, stated because it matters) because an arrow that flips itself to
 *   stay readable is then pointing the wrong way. Guard:
 *   mobile/src/map/routeArrowStyle.test.ts.
 */
export function routeArrowStyle(
  color: SymbolLayerStyle["iconColor"],
  spacing = 90,
): SymbolLayerStyle {
  return {
    symbolPlacement: "line",
    symbolSpacing: spacing,
    iconImage: ROUTE_ARROW_IMAGE,
    iconSize: ROUTE_ARROW_ICON_SIZE,
    iconColor: color,
    iconHaloColor: MAP_INK.casing,
    iconHaloWidth: 1,
    iconAllowOverlap: true,
    iconIgnorePlacement: true,
    iconKeepUpright: false,
    iconRotationAlignment: "map",
    iconPitchAlignment: "map",
  };
}

/** Draws arrows; skips the segment features. */
export const ARROW_LAYER_FILTER: FilterSpecification = [
  "==",
  ["get", "kind"],
  ARROW_FEATURE_KIND,
];

/** Draws the route itself; skips the segment features. */
export const ROUTE_LAYER_FILTER: FilterSpecification = [
  "!=",
  ["get", "kind"],
  ARROW_FEATURE_KIND,
];

/**
 * The route direction arrowhead, registered ONCE for every layer that draws
 * one (saved routes and the draft alike) — a style image is global to the map,
 * so two components defining `route-arrow` would race over the same name.
 * A map that draws arrows mounts it once: `<Images images={ROUTE_ARROW_IMAGES} />`.
 *
 * `sdf: true`, unlike the location marker images (MapScreen's
 * `UserMarkerImages`), and the distinction is the
 * reason that one is baked per colour and this one is not: the fringe problem
 * described there came from feeding a RASTERISED shape — anti-aliased edge and
 * all — through the SDF renderer, which treats that soft edge as distance data.
 * `scripts/generate-route-arrow-sdf.mjs` computes the exact distance to the
 * arrowhead's edges instead, so the field is a real one and the halo comes back
 * clean. A route's colour is per-feature (`routeColor`), so baking one image
 * per colour is not available here anyway.
 *
 * Inlined as a data URI rather than `require`d, unlike those: a locally-built
 * debuggable release resolves every `require`d asset to an empty uri and draws
 * nothing, silently. At 389 bytes the base64 is cheaper than the asset entry
 * would be.
 */
export const ROUTE_ARROW_IMAGES = {
  [ROUTE_ARROW_IMAGE]: { source: { uri: ROUTE_ARROW_SDF_URI }, sdf: true },
};
