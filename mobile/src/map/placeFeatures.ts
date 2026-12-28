// Pure GeoJSON shaping for the place pins; kept out of PlacePinsLayer.tsx so
// it loads without the native map module (placeFeatures.test.ts).
import { SYSTEM_PLACE_TYPES, type PlacePoint } from "@logjam/shared";

export const OWNED_PLACE_COLOR = SYSTEM_PLACE_TYPES[0].color;

export type PlaceFeatureCollection = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: string;
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: {
      id: string;
      name: string;
      color: string;
      visited?: boolean;
    };
  }[];
};

/**
 * The shape both maps hand this component.
 *
 * `typeColors` maps a place type id to its colour. A place whose type is not
 * in it — one created on another device and not pulled yet — draws in the
 * fallback rather than vanishing or drawing transparent: an unknown type is a
 * gap in the vocabulary, not a reason to hide a place from someone standing
 * next to it.
 */
export function toPlaceFeatureCollection(
  places: {
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    placeTypeId?: string;
  }[],
  typeColors: Record<string, string> = {},
  visitedIds?: ReadonlySet<string>,
): PlaceFeatureCollection {
  return {
    type: "FeatureCollection",
    features: places.map((place) => ({
      type: "Feature" as const,
      id: place.id,
      geometry: {
        type: "Point" as const,
        coordinates: [place.longitude, place.latitude] as [number, number],
      },
      properties: {
        id: place.id,
        name: place.name,
        visited: visitedIds?.has(place.id) ?? false,
        color:
          (place.placeTypeId ? typeColors[place.placeTypeId] : undefined) ??
          OWNED_PLACE_COLOR,
      },
    })),
  };
}

/**
 * The points of every place that has a pin in `pins`, so whatever hides a pin
 * hides its points, and one drawn faint has faint points in its own colour.
 */
export function toPointFeatures(
  pins: readonly PlaceFeatureCollection[],
  places: readonly { id: string; points?: readonly PlacePoint[] }[],
): GeoJSON.FeatureCollection {
  const points = new Map(places.map((place) => [place.id, place.points ?? []]));
  return {
    type: "FeatureCollection",
    features: pins.flatMap((fc) =>
      fc.features.flatMap((pin) =>
        (points.get(pin.id) ?? []).map((point) => ({
          type: "Feature" as const,
          geometry: {
            type: "Point" as const,
            coordinates: [point.longitude, point.latitude],
          },
          properties: {
            ...pin.properties,
            placeId: pin.id,
            id: point.id,
            name: point.name,
          },
        })),
      ),
    ),
  };
}
