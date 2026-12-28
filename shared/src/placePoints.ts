// The points a place carries (an abseil, an exit, a water drop), kept on the
// place's own row and shared, copied and deleted with it. ADR 0059.
//
// PRIVACY: names, notes and positions are as sensitive as a place's own. Nothing
// here logs, and no refusal repeats what was sent.
import { plural, t } from "./i18n.js";
import { isValidLatitude, isValidLongitude } from "./placeValidation.js";
import { isUuidV4 } from "./sync.js";

export type PlacePoint = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  note?: string;
};

// The three caps keep a full list inside one sync push op's ~20 KB budget (see
// MAX_ROUTE_POINTS). Guard: placePoints.test.ts.
export const MAX_PLACE_POINTS = 50;
export const PLACE_POINT_NAME_MAX = 80;
export const PLACE_POINT_NOTE_MAX = 200;

const KEYS = ["id", "name", "latitude", "longitude", "note"];
const PRECISION = 1e6;
const round = (n: number) => Math.round(n * PRECISION) / PRECISION;

/** A list of points as stored: trimmed, 6 decimal places, no empty note. */
export function parsePlacePoints(
  value: unknown,
): { points: PlacePoint[] } | { error: string; tooMany?: true } {
  const shape = () => ({ error: t`Those points can't be read.` });
  if (!Array.isArray(value)) return shape();
  if (value.length > MAX_PLACE_POINTS)
    return {
      error: plural(
        MAX_PLACE_POINTS,
        "A place can have up to # point.",
        "A place can have up to # points.",
      ),
      tooMany: true,
    };
  const points: PlacePoint[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) return shape();
    const { id, name, latitude, longitude, note } = raw as Record<
      string,
      unknown
    >;
    if (!Object.keys(raw).every((key) => KEYS.includes(key))) return shape();
    if (!isUuidV4(id) || ids.has(id)) return shape();
    ids.add(id);
    if (typeof name !== "string" || !name.trim())
      return { error: t`A point needs a name.` };
    if (name.trim().length > PLACE_POINT_NAME_MAX)
      return {
        error: t`A point's name can be up to ${PLACE_POINT_NAME_MAX} characters.`,
      };
    if (!isValidLatitude(latitude) || !isValidLongitude(longitude))
      return { error: t`A point's position is off the map.` };
    if (note !== undefined && note !== null && typeof note !== "string")
      return shape();
    const trimmed = note?.trim() ?? "";
    if (trimmed.length > PLACE_POINT_NOTE_MAX)
      return {
        error: t`A point's note can be up to ${PLACE_POINT_NOTE_MAX} characters.`,
      };
    points.push({
      id,
      name: name.trim(),
      latitude: round(latitude as number),
      longitude: round(longitude as number),
      ...(trimmed && { note: trimmed }),
    });
  }
  return { points };
}
