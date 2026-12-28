// Places' points on the map: a small dot and, where it fits, its name. Every
// place shown has them from PLACE_POINTS_MIN_ZOOM; the open one at any zoom,
// which is a second set of the same layers, filtered to it. As Logjam Web's
// `placePointLayers.ts`. All under the pins, so a pin and its name win.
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
  pinHaloRadius,
  PLACE_POINT_RADIUS,
  PLACE_POINTS_MIN_ZOOM,
} from "@logjam/shared";

import { PLAN_DIM } from "../plans/planMap";
import { PIN_FLOOR } from "./layerOrder";
import { POINT_LABEL_TEXT } from "./mapLabelText";

const OPACITY = [
  "case",
  ["==", ["get", "muted"], true],
  PLAN_DIM,
  1,
] as unknown as number;

export const PlacePointsLayer = memo(function PlacePointsLayer({
  points,
  openPlaceId,
  onPress,
}: {
  points: GeoJSON.FeatureCollection;
  /** The place whose points show at any zoom. */
  openPlaceId: string | null;
  onPress: (event: NativeSyntheticEvent<PressEventWithFeatures>) => void;
}) {
  return (
    <GeoJSONSource id="place-points" data={points} onPress={onPress}>
      {(["others", "open"] as const).flatMap((set) => {
        const props = {
          beforeId: PIN_FLOOR,
          filter: [
            set === "open" ? "==" : "!=",
            ["get", "placeId"],
            openPlaceId ?? "",
          ] as never,
          ...(set === "others" && { minzoom: PLACE_POINTS_MIN_ZOOM }),
        };
        return [
          // The pins' white halo, so a dot reads on satellite (shared/DESIGN.md §15).
          <Layer
            key={`place-points-${set}-halo`}
            id={`place-points-${set}-halo`}
            type="circle"
            {...props}
            style={{
              circleRadius: pinHaloRadius(PLACE_POINT_RADIUS),
              circleColor: PIN_HALO_COLOR,
              circleOpacity: OPACITY,
            }}
          />,
          <Layer
            key={`place-points-${set}-dot`}
            id={`place-points-${set}-dot`}
            type="circle"
            {...props}
            style={{
              circleRadius: PLACE_POINT_RADIUS,
              circleColor: ["get", "color"] as unknown as string,
              circleStrokeColor: MAP_INK.casing,
              circleStrokeWidth: PIN_CASING_WIDTH,
              circleOpacity: OPACITY,
              circleStrokeOpacity: OPACITY,
            }}
          />,
          <Layer
            key={`place-points-${set}-label`}
            id={`place-points-${set}-label`}
            type="symbol"
            {...props}
            style={{
              ...POINT_LABEL_TEXT,
              textField: ["get", "name"] as unknown as string,
              textAnchor: "top",
              textOffset: [0, 0.7],
              textColor: MAP_INK.label,
              textHaloColor: MAP_INK.casing,
              textHaloWidth: 1,
              textOpacity: OPACITY,
            }}
          />,
        ];
      })}
    </GeoJSONSource>
  );
});
