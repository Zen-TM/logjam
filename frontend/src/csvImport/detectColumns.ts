import type { TripLogCustomFieldDef } from "@logjam/shared";

export type ColumnRole =
  | "name"
  | "date"
  | "notes"
  | "type"
  | `cf:${string}`
  | "new-cf"
  | "appendNotes"
  | "discard";

export const NAME_ALIASES = new Set([
  "name",
  "place",
  "place name",
  "location",
  "place",
  "site",
  "canyon",
]);
export const DATE_ALIASES = new Set([
  "date",
  "trip date",
  "trip date",
  "visited",
  "when",
  "visit date",
  "trip",
]);
const NOTES_ALIASES = new Set([
  "notes",
  "comments",
  "comment",
  "description",
  "note",
  "details",
  "remarks",
]);
const PARTY_ALIASES = new Set(["party", "partners", "companions", "who"]);
const TYPE_ALIASES = new Set(["type", "activity", "trip type"]);

function normalize(s: string): string {
  // Split camelCase / letter-digit runs before lowercasing so camelCase headers
  // and custom-field labels collapse to the same spaced tokens.
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

export function detectColumns(
  headers: string[],
  customFieldDefs: TripLogCustomFieldDef[],
): Record<string, ColumnRole> {
  const result: Record<string, ColumnRole> = {};
  for (const header of headers) {
    const n = normalize(header);
    if (NAME_ALIASES.has(n)) {
      result[header] = "name";
    } else if (DATE_ALIASES.has(n)) {
      result[header] = "date";
    } else if (NOTES_ALIASES.has(n)) {
      result[header] = "notes";
    } else if (TYPE_ALIASES.has(n)) {
      result[header] = "type";
    } else {
      const matchDef = customFieldDefs.find(
        (d) => normalize(d.label) === n || d.key === n.replace(/ /g, "_"),
      );
      if (matchDef) {
        result[header] = `cf:${matchDef.key}`;
      } else if (PARTY_ALIASES.has(n)) {
        result[header] = "appendNotes";
      } else {
        result[header] = "discard";
      }
    }
  }
  return result;
}
