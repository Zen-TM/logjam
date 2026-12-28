// A place's points on the map: a small dot and, where it fits, its name. Every
// place shown has them from PLACE_POINTS_MIN_ZOOM; the open one at any zoom,
// which is a second set of the same layers, filtered to it.
import {
  MAP_INK,
  MAP_LABEL_SIZE,
  PLACE_POINT_RADIUS,
  PLACE_POINTS_MIN_ZOOM,
  PLACE_TYPE_COLORS,
  PIN_CASING_WIDTH,
  PIN_HALO_COLOR,
  pinHaloRadius,
  type PlacePoint,
} from "@logjam/shared";
import type * as maplibregl from "maplibre-gl";
import {
  PLACE_MARK_LAYERS,
  PLACE_HIT_LAYERS,
  PLACE_HIT_RADIUS,
  PLACE_POINT_DOT_LAYERS,
  PLACE_POINT_HALO_LAYERS,
  PLACE_POINT_HIT_LAYERS,
  PLACE_POINT_LABEL_LAYERS,
} from "./layerOrder";

export const PLACE_POINT_SOURCE = "place-points";

export const PLACE_POINT_LAYERS = [
  ...PLACE_POINT_HALO_LAYERS,
  ...PLACE_POINT_DOT_LAYERS,
  ...PLACE_POINT_HIT_LAYERS,
  ...PLACE_POINT_LABEL_LAYERS,
];
/** The filter of each of a pair: every place but the open one, and it alone. */
function filters(openId: string | null): maplibregl.ExpressionSpecification[] {
  const id = openId ?? "";
  return [
    ["!=", ["get", "placeId"], id],
    ["==", ["get", "placeId"], id],
  ];
}

export function placePointFeatures(
  places: readonly {
    id: string;
    placeTypeId: string;
    points?: PlacePoint[];
  }[],
  typeColor: ReadonlyMap<string, string>,
  mutedIds: ReadonlySet<string>,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: places.flatMap((place) =>
      (place.points ?? []).map((point) => ({
        type: "Feature" as const,
        geometry: {
          type: "Point" as const,
          coordinates: [point.longitude, point.latitude],
        },
        properties: {
          placeId: place.id,
          pointId: point.id,
          name: point.name,
          color: typeColor.get(place.placeTypeId) ?? PLACE_TYPE_COLORS[0],
          muted: mutedIds.has(place.id),
        },
      })),
    ),
  };
}

const opacity: maplibregl.ExpressionSpecification = [
  "case",
  ["boolean", ["get", "muted"], false],
  0.4,
  1,
];

/** Adds the source, dots and press targets: call before the first pin layer. */
export function addPlacePointDots(map: maplibregl.Map): void {
  map.addSource(PLACE_POINT_SOURCE, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  filters(null).forEach((filter, i) => {
    const zoom = i === 0 ? { minzoom: PLACE_POINTS_MIN_ZOOM } : {};
    map.addLayer({
      id: PLACE_POINT_HIT_LAYERS[i],
      type: "circle",
      source: PLACE_POINT_SOURCE,
      ...zoom,
      filter,
      paint: { "circle-radius": PLACE_HIT_RADIUS, "circle-opacity": 0 },
    });
    // The pins' white halo, so a dot reads on satellite (shared/DESIGN.md §15).
    map.addLayer({
      id: PLACE_POINT_HALO_LAYERS[i],
      type: "circle",
      source: PLACE_POINT_SOURCE,
      ...zoom,
      filter,
      paint: {
        "circle-radius": pinHaloRadius(PLACE_POINT_RADIUS),
        "circle-color": PIN_HALO_COLOR,
        "circle-opacity": opacity,
      },
    });
    map.addLayer({
      id: PLACE_POINT_DOT_LAYERS[i],
      type: "circle",
      source: PLACE_POINT_SOURCE,
      ...zoom,
      filter,
      paint: {
        "circle-radius": PLACE_POINT_RADIUS,
        "circle-color": ["get", "color"],
        "circle-stroke-color": MAP_INK.casing,
        "circle-stroke-width": PIN_CASING_WIDTH,
        "circle-opacity": opacity,
        "circle-stroke-opacity": opacity,
      },
    });
  });
}

/** The names, drawn only where they fit: call before the pins' own labels, which
 *  then take the room first. */
export function addPlacePointLabels(map: maplibregl.Map): void {
  filters(null).forEach((filter, i) => {
    map.addLayer({
      id: PLACE_POINT_LABEL_LAYERS[i],
      type: "symbol",
      source: PLACE_POINT_SOURCE,
      ...(i === 0 ? { minzoom: PLACE_POINTS_MIN_ZOOM } : {}),
      filter,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"],
        "text-size": MAP_LABEL_SIZE.point,
        "text-offset": [0, 0.7],
        "text-anchor": "top",
      },
      paint: {
        "text-color": MAP_INK.label,
        "text-halo-color": MAP_INK.casing,
        "text-halo-width": 1.5,
        "text-opacity": opacity,
      },
    });
  });
}

/** Which place's points show at any zoom: the open one, or none. */
export function setOpenPointsPlace(
  map: maplibregl.Map,
  openId: string | null,
): void {
  const pair = filters(openId);
  for (const ids of [
    PLACE_POINT_HALO_LAYERS,
    PLACE_POINT_DOT_LAYERS,
    PLACE_POINT_HIT_LAYERS,
    PLACE_POINT_LABEL_LAYERS,
  ])
    ids.forEach((id, i) => map.setFilter(id, pair[i]));
}

type Hit = {
  properties?: Record<string, unknown> | null;
  geometry?: { type: string; coordinates?: unknown } | null;
};

/**
 * The point a press at `at` picks, or null. A drawn pin or badge there wins,
 * then a drawn dot; otherwise, of the discs it falls in, a point's or a pin's,
 * the one whose centre is nearest. A point wins over a route and a track.
 */
export function pressedPoint(
  map: {
    getLayer(id: string): unknown;
    queryRenderedFeatures(
      point: [number, number],
      options: { layers: string[] },
    ): Hit[];
    project(lngLat: [number, number]): { x: number; y: number };
    unproject(point: [number, number]): { lng: number };
  },
  at: [number, number],
): { placeId: string; pointId: string } | null {
  const query = (ids: string[]) => {
    const layers = ids.filter((id) => map.getLayer(id));
    return layers.length ? map.queryRenderedFeatures(at, { layers }) : [];
  };
  if (query(PLACE_MARK_LAYERS).length) return null;
  const pressedLng = map.unproject(at).lng;
  const distance = ({ geometry }: Hit) => {
    if (geometry?.type !== "Point") return Number.POSITIVE_INFINITY;
    const [lng, lat] = geometry.coordinates as [number, number];
    // On the world copy pressed, as `pressedPlaceId` does.
    const on = map.project([
      lng + Math.round((pressedLng - lng) / 360) * 360,
      lat,
    ]);
    return Math.hypot(on.x - at[0], on.y - at[1]);
  };
  const drawn = query(PLACE_POINT_DOT_LAYERS)[0];
  const hit =
    drawn ??
    [...query(PLACE_POINT_HIT_LAYERS), ...query(PLACE_HIT_LAYERS)].sort(
      (a, b) => distance(a) - distance(b),
    )[0];
  const { placeId, pointId } = hit?.properties ?? {};
  return typeof placeId === "string" && typeof pointId === "string"
    ? { placeId, pointId }
    : null;
}
