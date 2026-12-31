// Places' points on the map: a small dot and, where it fits, its name, from
// PLACE_POINTS_MIN_ZOOM. As Logjam Web's `placePointLayers.ts`. All under the
// pins, so a pin and its name win.
//
// PRIVACY: names and coordinates are the user's own, handed to MapLibre as
// client-side GeoJSON; nothing here logs or sends them.
import { memo } from "react";
import type { NativeSyntheticEvent } from "react-native";
import {
  GeoJSONSource,
  Layer,
  type PressEventWithFeatures,
} from "@maplibre/maplibre-react-native";
import {
  MAP_INK,
  PIN_CASING_WIDTH,
  PIN_HALO_COLOR,
  PLACE_POINTS_MIN_ZOOM,
  pointStyle,
} from "@logjam/shared";

import { PLAN_DIM } from "../plans/planMap";
import { PIN_FLOOR } from "./layerOrder";
import { POINT_LABEL_TEXT } from "./mapLabelText";

const MUTED = ["case", ["==", ["get", "muted"], true], PLAN_DIM, 1];

export const PlacePointsLayer = memo(function PlacePointsLayer({
  points,
  focus,
  onPress,
}: {
  points: GeoJSON.FeatureCollection;
  /** Whose points stand out (`focusedPoints`), or null. */
  focus: string | null;
  onPress: (event: NativeSyntheticEvent<PressEventWithFeatures>) => void;
}) {
  const style = pointStyle(focus, MUTED);
  const opacity = style.opacity as number;
  return (
    <GeoJSONSource id="place-points" data={points} onPress={onPress}>
      {/* The pins' white halo, so a dot reads on satellite (shared/DESIGN.md §15). */}
      <Layer
        key="place-points-halo"
        id="place-points-halo"
        type="circle"
        beforeId={PIN_FLOOR}
        minzoom={PLACE_POINTS_MIN_ZOOM}
        style={{
          circleRadius: style.haloRadius as number,
          circleSortKey: style.sortKey as number,
          circleColor: PIN_HALO_COLOR,
          circleOpacity: opacity,
        }}
      />
      <Layer
        key="place-points-dot"
        id="place-points-dot"
        type="circle"
        beforeId={PIN_FLOOR}
        minzoom={PLACE_POINTS_MIN_ZOOM}
        style={{
          circleRadius: style.radius as number,
          circleSortKey: style.sortKey as number,
          circleColor: ["get", "color"] as unknown as string,
          circleStrokeColor: MAP_INK.casing,
          circleStrokeWidth: PIN_CASING_WIDTH,
          circleOpacity: opacity,
          circleStrokeOpacity: opacity,
        }}
      />
      <Layer
        key="place-points-label"
        id="place-points-label"
        type="symbol"
        beforeId={PIN_FLOOR}
        minzoom={PLACE_POINTS_MIN_ZOOM}
        style={{
          ...POINT_LABEL_TEXT,
          textField: style.label as string,
          textAnchor: "top",
          textOffset: [0, 0.7],
          textColor: MAP_INK.label,
          textHaloColor: MAP_INK.casing,
          textHaloWidth: 1,
          textOpacity: opacity,
        }}
      />
    </GeoJSONSource>
  );
});
