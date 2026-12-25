import { memo, useMemo } from "react";
import { GeoJSONSource, Images, Layer } from "@maplibre/maplibre-react-native";
import {
  WIND_ARROW_IMAGE,
  WIND_ARROW_SDF_URI,
  type WeatherWindFile,
  type WindBounds,
} from "@logjam/shared";

import { ResolvedSource } from "./ResolvedSource";
import {
  WEATHER_ARROW_STYLE,
  WEATHER_ARROWS_ID,
  WEATHER_FLOOR_ID,
  WEATHER_WIND_SOURCE_ID,
  weatherArrowData,
  weatherFieldLayerId,
  weatherFieldPaint,
  type WeatherField,
} from "./weatherLayersUtils";

// An SDF, inlined, for the reasons at `ROUTE_ARROW_IMAGES` in routeArrowStyle.ts.
const WIND_ARROW_IMAGES = {
  [WIND_ARROW_IMAGE]: { source: { uri: WIND_ARROW_SDF_URI }, sdf: true },
};

const FLOOR_PAINT = { "background-opacity": 0 };

/**
 * The Weather field and, for wind and gusts, its arrows. `beforeIds` is the
 * Terrain group's anchoring by layer id (MapScreen), which keeps both under the
 * map's roads and labels. `fields` are all mounted and only `shown` is seen:
 * the rest are steps loading (`useWeatherSwap`).
 */
export const WeatherLayers = memo(function WeatherLayers({
  shown,
  fields,
  wind,
  arrows,
  view,
  beforeIds,
}: {
  shown: WeatherField;
  fields: readonly WeatherField[];
  wind: WeatherWindFile | null;
  /** The layer draws arrows (wind and gusts). */
  arrows: boolean;
  /** The ground the map settled on, which the arrows are placed for. */
  view: { bounds: WindBounds; zoom: number } | null;
  beforeIds: Readonly<Record<string, string>>;
}) {
  const data = useMemo(
    () => weatherArrowData(wind, shown.step, view),
    [wind, shown.step, view],
  );
  return (
    <>
      <Layer
        key={WEATHER_FLOOR_ID}
        type="background"
        id={WEATHER_FLOOR_ID}
        beforeId={beforeIds[WEATHER_FLOOR_ID]}
        paint={FLOOR_PAINT}
      />
      {fields.map((field) => {
        const id = weatherFieldLayerId(field.source.key);
        return (
          <ResolvedSource key={field.source.key} resolved={field.source}>
            <Layer
              key={id}
              type="color-relief"
              id={id}
              // What the floor is under, so over the floor.
              beforeId={beforeIds[WEATHER_FLOOR_ID]}
              paint={
                weatherFieldPaint(
                  field.layer,
                  field.source.key === shown.source.key,
                ) as never
              }
            />
          </ResolvedSource>
        );
      })}
      {arrows ? <Images images={WIND_ARROW_IMAGES} /> : null}
      {arrows ? (
        <GeoJSONSource id={WEATHER_WIND_SOURCE_ID} data={data}>
          <Layer
            key={WEATHER_ARROWS_ID}
            type="symbol"
            id={WEATHER_ARROWS_ID}
            beforeId={beforeIds[WEATHER_ARROWS_ID]}
            style={WEATHER_ARROW_STYLE}
          />
        </GeoJSONSource>
      ) : null}
    </>
  );
});
