// Saved routes, drawn from the MIRROR.
//
// Unlike PlaceRoutesLayer (which parses GPX/KML out of the media cache and can
// only draw what this phone has fetched), a route's geometry is a column on the
// synced row — so there is nothing to fetch, nothing to parse, and no
// "unavailable" count to report. It works offline the moment the delta lands.
//
// ONE GeoJSONSource for the same reason as PlaceRoutesLayer: per-feature colour
// via a data-driven style beats N native sources.
import { MAP_INK, SAVED_ROUTE_MIN_ZOOM } from "@logjam/shared";
import { memo, useMemo } from "react";
import { GeoJSONSource, Layer } from "@maplibre/maplibre-react-native";

import type { MirrorRoute } from "../sync/mirrorStore";
import { useTheme } from "../theme";
import {
  ARROW_LAYER_FILTER,
  ROUTE_ARROW_MIN_ZOOM,
  ROUTE_LAYER_FILTER,
  arrowSegmentFeatures,
  routeArrowStyle,
} from "./routeArrowStyle";
import { stopSourcePress } from "./sourcePress";

// The zoom floor for saved routes is SAVED_ROUTE_MIN_ZOOM in `@logjam/shared`
// (`routeArrow.ts`): Logjam Web draws the same routes at the same floor, so the
// two clients cannot show one at different scales. Why that zoom, and why the
// route being drawn is exempt, is documented there.

export const RoutesLayer = memo(function RoutesLayer({
  routes,
  /** Hidden while its geometry is being edited — the draft layer draws it. */
  hiddenRouteId,
  onPressRoute,
}: {
  /** `muted`: drawn faint, beside a plan's ways on the map in plan mode. */
  routes: readonly (Pick<MirrorRoute, "id" | "points" | "color"> & {
    muted?: boolean;
  })[];
  hiddenRouteId: string | null;
  /** Tapping a line opens its options sheet. Absent while a tool owns the
   *  map's taps. */
  onPressRoute?: (routeId: string) => void;
}) {
  // The colour of a route whose server-assigned palette entry hasn't arrived
  // yet (drawn offline, create still queued). It is baked into the features
  // below, so it is a dependency of them.
  const unsyncedRouteColor = useTheme().accent;
  const shape = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: "FeatureCollection",
      features: routes
        .filter(
          (route) => route.id !== hiddenRouteId && route.points.length >= 2,
        )
        .flatMap((route) => {
          const properties = {
            routeId: route.id,
            routeColor: route.color ?? unsyncedRouteColor,
            muted: route.muted === true,
          };
          return [
            {
              type: "Feature" as const,
              geometry: {
                type: "LineString" as const,
                coordinates: route.points as number[][],
              },
              properties,
            },
            // The arrow layer draws on these, not on the route above — see
            // `arrowSegmentFeatures` for why the split is what keeps arrows off
            // the anchors. They keep `routeId` so a tap on one still resolves
            // to its route rather than falling through to the map.
            ...arrowSegmentFeatures(route.points, properties),
          ];
        }),
    }),
    [routes, hiddenRouteId, unsyncedRouteColor],
  );

  // Always mounted — never `return null` when empty. A conditionally-mounted
  // source remounts on the 0↔1 route transition and re-adds its layers to the
  // TOP of the stack, drawing over the waypoint/place markers that are meant to
  // sit above routes. An empty FeatureCollection keeps the source (and its four
  // layers) pinned where MapScreen mounts them, the same pattern RouteDraftLayer
  // uses for its own line.
  return (
    <GeoJSONSource
      id="saved-routes"
      data={shape}
      // A 3px line is far thinner than a fingertip; the hitbox is what makes
      // tapping one a reasonable thing to ask. MLRN's default is 44pt — the
      // platform minimum touch target, and the right number here for the same
      // reason — so this does not set one.
      onPress={
        onPressRoute &&
        ((event) => {
          stopSourcePress(event);
          // A plan's line wins over one of the user's own under it.
          const { features } = event.nativeEvent;
          const routeId = (
            features.find((feature) => !feature.properties?.muted) ??
            features[0]
          )?.properties?.routeId;
          if (typeof routeId === "string") onPressRoute(routeId);
        })
      }
    >
      {/* Casing first: a dark under-stroke keeps a mid-tone line legible over
          both the pale basemap and dark imagery. */}
      <Layer
        key="saved-routes-casing"
        type="line"
        id="saved-routes-casing"
        minzoom={SAVED_ROUTE_MIN_ZOOM}
        filter={ROUTE_LAYER_FILTER}
        style={{
          lineColor: MAP_INK.casing,
          lineWidth: 6,
          lineCap: "round",
          lineJoin: "round",
          lineOpacity: ["case", ["get", "muted"], 0.25, 0.7],
        }}
      />
      <Layer
        key="saved-routes-line"
        type="line"
        id="saved-routes-line"
        minzoom={SAVED_ROUTE_MIN_ZOOM}
        filter={ROUTE_LAYER_FILTER}
        style={{
          lineColor: ["get", "routeColor"],
          lineWidth: 3,
          lineCap: "round",
          lineJoin: "round",
          lineOpacity: ["case", ["get", "muted"], 0.4, 1],
        }}
      />
      <Layer
        key="saved-routes-ends"
        type="circle"
        id="saved-routes-ends"
        minzoom={SAVED_ROUTE_MIN_ZOOM}
        filter={["==", ["geometry-type"], "Point"]}
        style={{
          circleRadius: 4,
          circleColor: ["get", "routeColor"],
          circleStrokeWidth: 1.5,
          circleStrokeColor: MAP_INK.casing,
        }}
      />
      {/* Spaced wider than the draft's: several routes on screen at once is a
          lot of arrows, and here they only answer "which way does this run".
          Colour is data-driven, so all of them are still one native layer. */}
      <Layer
        key="saved-routes-arrows"
        type="symbol"
        id="saved-routes-arrows"
        minzoom={ROUTE_ARROW_MIN_ZOOM}
        filter={ARROW_LAYER_FILTER}
        style={routeArrowStyle(["get", "routeColor"], 140)}
      />
    </GeoJSONSource>
  );
});
