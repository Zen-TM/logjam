// The Weather overlay as MapScreen mounts it: one `color-relief` field read
// from a terrarium archive (ADR 0049, drawn as the slope is), and for wind and
// gusts arrows over it. Shared weatherMap.ts holds the colours, the files and
// the arrows' rotation.
import {
  MAP_INK,
  WEATHER_MAP,
  weatherLayerUrl,
  weatherReliefColor,
  windArrowsIn,
  type WindBounds,
  type WeatherLayerKey,
  type WeatherMapFile,
  type WeatherWindFile,
  WIND_ARROW_IMAGE,
} from "@logjam/shared";
import type { SymbolLayerStyle } from "@maplibre/maplibre-react-native";

import { hashKey, type ResolvedTileSource } from "./sourceResolver";

export const WEATHER_ARROWS_ID = "weather-arrows";
export const WEATHER_WIND_SOURCE_ID = "weather-wind";
/**
 * An empty layer directly under the field. The layers around the field anchor
 * to it, so a step, which is a new field layer, never re-adds them.
 */
export const WEATHER_FLOOR_ID = "weather-floor";

export function weatherFieldLayerId(sourceKey: string): string {
  return `weather-field-${sourceKey}`;
}

/**
 * The archive for a layer at a step as a source the resolver's consumers draw,
 * or null for a total the run does not have. A new step or layer is a new URL
 * and so a new key: the source remounts (layer ids carry the key).
 * `base` is where the run's files are: the CDN, or the kept copy on the phone.
 * Guard: weatherLayersUtils.test.ts.
 */
export function weatherSource(
  base: string,
  file: WeatherMapFile,
  layer: WeatherLayerKey,
  step: number,
): Extract<ResolvedTileSource, { status: "ok" }> | null {
  const archive = weatherLayerUrl(base, file, layer, step);
  if (!archive) return null;
  const url = `pmtiles://${archive}`;
  return {
    status: "ok",
    key: `${WEATHER_MAP.id}:${hashKey(url)}`,
    sourceType: "raster-dem",
    url,
    attribution: WEATHER_MAP.credit,
    origin: archive.startsWith("file:") ? "local" : "remote",
  };
}

/** One step of one layer, and the archive it is drawn from. */
export type WeatherField = {
  source: Extract<ResolvedTileSource, { status: "ok" }>;
  layer: WeatherLayerKey;
  step: number;
};

/**
 * The field to show: `wanted` once its tiles are in (`loaded`, by source key),
 * and until then the one shown before it. Another layer's never stays: its
 * numbers under these colours would read as the wrong thing.
 * Guard: weatherLayersUtils.test.ts.
 */
export function weatherShownField(
  shown: WeatherField | null,
  wanted: WeatherField | null,
  loaded: ReadonlySet<string>,
): WeatherField | null {
  return wanted &&
    shown &&
    shown.layer === wanted.layer &&
    !loaded.has(wanted.source.key)
    ? shown
    : wanted;
}

/**
 * The fields to mount, each once: the one shown, and those loading unseen. In
 * step order whatever their roles: React Native moves a reordered child by
 * removing and adding it, and a field re-added may have to load again.
 */
export function weatherFields(
  ...fields: (WeatherField | null)[]
): WeatherField[] {
  const byKey = new Map<string, WeatherField>();
  for (const field of fields) if (field) byKey.set(field.source.key, field);
  return [...byKey.values()].sort((a, b) => a.step - b.step);
}

/** Rounds to nothing on screen, yet is not 0: MapLibre asks for no tiles of a
 *  layer it need not draw. */
const UNSEEN_OPACITY = 0.001;

/**
 * The opacity is in the colour stops (light rain stays light), so the layer
 * shown is itself opaque. One not `shown` loads its tiles unseen.
 */
export function weatherFieldPaint(layer: WeatherLayerKey, shown = true) {
  return {
    // Before the opacity: without it a step fades in over 300 ms, by when the
    // last one is gone.
    "color-relief-opacity-transition": { duration: 0, delay: 0 },
    "color-relief-opacity": shown ? 1 : UNSEEN_OPACITY,
    "color-relief-color": weatherReliefColor(layer),
  };
}

/**
 * The wind arrow (an SDF the screen registers) turned to where the
 * wind blows by each feature's `rotate`. They sit on the grid
 * `windArrowsIn` spaces them by zoom, overlapping anything and blocking
 * nothing; the arrow grows with the speed. Dark with a light halo so they read
 * over every field colour.
 * Guard: weatherLayersUtils.test.ts.
 */
export const WEATHER_ARROW_STYLE: SymbolLayerStyle = {
  iconImage: WIND_ARROW_IMAGE,
  iconRotate: ["get", "rotate"],
  iconRotationAlignment: "map",
  iconPitchAlignment: "map",
  iconAllowOverlap: true,
  iconIgnorePlacement: true,
  iconSize: ["interpolate", ["linear"], ["get", "speed"], 0, 0.4, 60, 0.6],
  iconColor: MAP_INK.casing,
  iconHaloColor: MAP_INK.ring,
  iconHaloWidth: 1.5,
};

/**
 * The arrows of one step for the view the map settled on, or an empty
 * collection when there is no wind file or no settled view yet.
 */
export function weatherArrowData(
  wind: WeatherWindFile | null,
  step: number,
  view: { bounds: WindBounds; zoom: number } | null,
): ReturnType<typeof windArrowsIn> {
  return wind && view
    ? windArrowsIn(wind, step, view.bounds, view.zoom)
    : { type: "FeatureCollection", features: [] };
}
