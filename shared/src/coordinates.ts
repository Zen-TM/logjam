// What a coordinate field's text becomes. A point pasted or typed into a
// latitude or longitude field (a latitude and longitude, a grid reference)
// fills both fields: the reading is the search box's (`parseCoordinates`), so
// the forms and the search box cannot drift apart. Anything else is left
// exactly as typed for the field's own validation to flag.
import { parseCoordinates } from "./mapSearch.js";
import { pointBox, type LonLatBox } from "./regions.js";

export type CoordinateFields = { latitude: string; longitude: string };
type Axis = keyof CoordinateFields;
/** A form's texts: a plan's words hold these keys among others. */
export type CoordinateTexts = Record<string, string | undefined>;

/** The previous text with one character typed into it. */
function isKeystroke(text: string, previous: string): boolean {
  if (text.length !== previous.length + 1) return false;
  let at = 0;
  while (at < previous.length && text[at] === previous[at]) at += 1;
  return text.slice(at + 1) === previous.slice(at);
}

/** A coordinate field's text as a number: NaN for empty text and for
 *  anything that is not wholly a number. `parseFloat` reads "-33.6, 150" as
 *  -33.6, and `Number("")` is 0. */
export function coordinateNumber(text: string): number {
  return text.trim() === "" ? NaN : Number(text);
}

/**
 * The point the fields hold, as a box to read a short reference against: null
 * unless both are numbers in range. A form that edits an existing point hands
 * the box of the point it opened with as `view`, because once a reference is
 * typed the fields no longer hold it.
 */
export function coordinateBox(fields: CoordinateTexts): LonLatBox | null {
  const [lat, lon] = [fields.latitude ?? "", fields.longitude ?? ""].map(
    coordinateNumber,
  );
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    ? pointBox(lon, lat)
    : null;
}

/**
 * What a coordinate field's text becomes: a point fills both fields (rounded
 * to 6 decimals, as a map pick is, with no trailing zeros), anything else is
 * only this field's text, untouched.
 *
 * A keystroke never reads, so typing "MGA467143" does not jump at its fourth
 * digit; a paste does, and so does leaving the field, which hands back its own
 * text (`settleCoordinates`). Guard: coordinates.test.ts, "never reads a
 * keystroke" and "converts a typed reference when the field is left".
 *
 * `fields` are the form's current texts. A reference with no zone ("GR 441
 * 103") and a pair with no signs or letters read against where the point is:
 * the fields' own point when both are numbers in range, else `view` (the point
 * an edit form opened with, else the map the form was opened from), else a
 * short reference stays as typed.
 */
export function coordinateEntry(
  text: string,
  axis: Axis,
  fields: CoordinateTexts,
  view?: LonLatBox | null,
): Partial<CoordinateFields> {
  const typed = { [axis]: text };
  const plain = text.replace(/−/g, "-");
  // Two whole numbers on a bare comma are one number with a decimal comma.
  if (
    isKeystroke(text, fields[axis] ?? "") ||
    /^[+-]?\d+,\d+$/.test(plain.trim())
  )
    return typed;
  const point = parseCoordinates(plain, coordinateBox(fields) ?? view);
  if (!point) return typed;
  // As `seedCoord` writes a map pick: no trailing zeros, and no "-0".
  const six = (n: number) => String(Number(n.toFixed(6)));
  return { latitude: six(point.lat), longitude: six(point.lon) };
}

/**
 * The point either field holds as text (a grid reference, a pair), as the two
 * fields' texts, or null when neither does. For the moments a field's text is
 * not a keystroke and the field is not being typed in: leaving it, and a Save
 * or Enter that never left it (a click on Save, or Enter in the field, does not
 * blur it), which must read the form as it will be understood. Guard: coordinates.test.ts ("settleCoordinates") and each
 * client's coordinateFields.test.ts.
 */
export function settleCoordinates(
  fields: CoordinateTexts,
  view?: LonLatBox | null,
): CoordinateFields | null {
  for (const axis of ["latitude", "longitude"] as const) {
    const entry = coordinateEntry(fields[axis] ?? "", axis, fields, view);
    if (entry.latitude !== undefined && entry.longitude !== undefined)
      return { latitude: entry.latitude, longitude: entry.longitude };
  }
  return null;
}
