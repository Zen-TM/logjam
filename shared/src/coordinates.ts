// A form's Position field: one text that reads what the map's search box reads
// (a decimal pair, degrees-minutes-seconds, a full or short grid reference), so
// the forms and the search box cannot drift apart (`parseCoordinates`).
import { parseCoordinates } from "./mapSearch.js";
import type { LonLatBox } from "./regions.js";

export type Position = {
  latitude: number;
  longitude: number;
  /** How the text reads, to show under the field; null when the text already
   *  is that plain decimal pair. */
  readsAs: string | null;
};
export type PositionError = "empty" | "lonely" | "unreadable";
export type PositionRead = Position | { error: PositionError };

// No "-0", and no trailing zeros once written as text.
const six = (n: number) => Number(n.toFixed(6)) || 0;
// `-?`, not `[+-]?`: the parser (`mapSearch.ts`) takes no leading "+", so a
// lonely "+33.6" must not be promised a longitude that then fails to read.
const PLAIN_NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const PLAIN_PAIR = new RegExp(
  String.raw`^(${PLAIN_NUMBER})\s*,\s*(${PLAIN_NUMBER})$`,
);

/**
 * What a Position field's text names. A short grid reference ("GR 441 103") and
 * a pair with no signs or letters read against `reference`: the point an edit
 * form opened with, else the map the form came from. Without one a short
 * reference is unreadable.
 *
 * Two whole numbers on a bare comma are one number with a decimal comma
 * ("-33,15"), so they are refused rather than split. Guard: coordinates.test.ts.
 */
export function readPosition(
  text: string,
  reference: LonLatBox | null,
): PositionRead {
  const plain = text.replace(/−/g, "-").trim();
  if (plain === "") return { error: "empty" };
  if (/^[+-]?\d+,\d+$/.test(plain)) return { error: "unreadable" };
  const point = parseCoordinates(plain, reference);
  if (!point)
    return {
      error: new RegExp(String.raw`^${PLAIN_NUMBER}\s*[,;]?$`).test(plain)
        ? "lonely"
        : "unreadable",
    };
  const [latitude, longitude] = [six(point.lat), six(point.lon)];
  const typed = PLAIN_PAIR.exec(plain);
  const same =
    (typed &&
      Number(typed[1]) === latitude &&
      Number(typed[2]) === longitude) ||
    plain === positionText(latitude, longitude);
  // A grid reference's label names the square; the point it is at follows, so
  // the user sees both. A decimal reading's label already is the point.
  const decimal = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  const label =
    point.label === decimal ? decimal : `${point.label} · ${decimal}`;
  return { latitude, longitude, readsAs: same ? null : label };
}

/** An existing point as the field shows it: a decimal pair at 6 decimals (about
 *  10 cm), as a map pick fills it. "" for a point not recorded. A pair with no
 *  minus sign says N and E, or it would read back over the reference's
 *  hemispheres. Guard: coordinates.test.ts. */
export function positionText(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): string {
  if (latitude == null || longitude == null) return "";
  const [lat, lon] = [six(latitude), six(longitude)];
  return lat < 0 || lon < 0 ? `${lat}, ${lon}` : `${lat}N, ${lon}E`;
}
