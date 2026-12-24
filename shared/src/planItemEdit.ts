// A plan item's edit form as words and as a compare-and-set body, for both
// clients (Logjam Web's PlanItemEditDialog, Logjam GPS's PlanItemSheet). Every
// word is a string as typed. A place holds its other names (comma separated),
// position (the Position field's `position` text, and the `latitude` and
// `longitude` words it reads as, `positionWords`), elevation, sources (its
// rows as JSON, one value) and one `attr:<key>` per attribute of its system type; a
// file with no name of its own is blank, so saving untouched never writes its
// filename as its name.
import { gradeFieldsAt, isCanyonGradeKey } from "./canyonGrade.js";
import { positionText, readPosition } from "./coordinates.js";
import { positionMessage } from "./contracts/placeForm.js";
import { fieldValue } from "./fieldValues.js";
import {
  cleanSources,
  planSourcesError,
  sourceRows,
  sourcesPatch,
  type SourceError,
  type SourceRow,
} from "./placeSources.js";
import { t } from "./i18n.js";
import {
  SOURCES_FIELD_KEY,
  SYSTEM_FIELD_DEFS,
  SYSTEM_PLACE_TYPES,
} from "./placeTypes.js";
import { REGIONS, type LonLatBox, type Region } from "./regions.js";
import { lengthFromInput, lengthInputText, lengthUnitLabel } from "./units.js";
import {
  coerceFieldInput,
  fieldInputText,
  type TripLogCustomFieldDef,
} from "./tripLogFields.js";
import type {
  TripPlanFilePatch,
  TripPlanItem,
  TripPlanNewPlace,
  TripPlanPlace,
  TripPlanPlacePatch,
  TripPlanRoutePatch,
} from "./tripPlans.js";

export type ItemWords = {
  name: string;
  notes: string;
  [field: string]: string;
};

export const ITEM_ATTR = "attr:";

export const wordSources = (words: ItemWords): SourceRow[] =>
  JSON.parse(words.sources || "[]") as SourceRow[];
export const sourceWords = (rows: readonly SourceRow[]) => ({
  sources: JSON.stringify(rows),
});
/** The sources as words under a field, as "In the plan now: …" says them. */
export const sourcesLine = (words: ItemWords) =>
  wordSources(words)
    .map((row) => [row.label, row.url].filter(Boolean).join(" "))
    .join(", ");

/**
 * What is wrong with a plan place form's sources, or null. Sources left as the
 * form opened them are not checked: a copied place's may hold what the form
 * would refuse.
 */
export function itemSourcesError(
  now: ItemWords,
  was: ItemWords = { name: "", notes: "" },
): SourceError | null {
  const rows = wordSources(now);
  return "patch" in sourcesPatch(rows, wordSources(was)) &&
    (now.sources || "[]") === (was.sources || "[]")
    ? null
    : planSourcesError(rows);
}

/**
 * The words a Position field's text sets: the text, and the latitude and
 * longitude it reads as (blank while it does not read), which are what the
 * rest of the form and `itemPatch` use. `reference` is where a short grid
 * reference reads: the point the form opened with, else the map it came from.
 * The Position field is the only writer of these three words. Guards: the
 * clients' `coordinateFields.test.ts` and `planItemEdit.test.ts` ("Position
 * words").
 */
export function positionWords(
  text: string,
  reference: LonLatBox | null,
): Record<"position" | "latitude" | "longitude", string> {
  const read = readPosition(text, reference);
  const at = "error" in read ? null : read;
  return {
    position: text,
    latitude: at ? String(at.latitude) : "",
    longitude: at ? String(at.longitude) : "",
  };
}

/**
 * The words that move together when a plan item's form adopts the plan's
 * changes (`tripPlanAdoptTheirs`): a place's Position text and the point it
 * reads as, so one edited axis keeps the user's whole point rather than a mix
 * with someone else's. None for a way or a file. Guard: `planItemEdit.test.ts`
 * ("adopting the plan's changes").
 */
export const itemWordGroups = (item: TripPlanItem) =>
  item.kind === "place"
    ? ([["position", "latitude", "longitude"]] as const)
    : ([] as const);

/**
 * What is wrong with a place form's position, or null. The latitude and
 * longitude words are blank exactly when the text did not read against the
 * form's reference, so the text is read here without one only to say why.
 */
export function itemPositionProblem(words: ItemWords): string | null {
  if (words.latitude?.trim() && words.longitude?.trim()) return null;
  const read = readPosition(words.position ?? "", null);
  return positionMessage("error" in read ? read.error : "unreadable");
}

/**
 * The elevation field's label, with the unit it is typed in ("Elevation (ft)").
 * Guard: `lengthFieldClients.test.ts` for both clients' call, `planItemEdit.test.ts`.
 */
export const itemElevationLabel = (): string =>
  t`Elevation (${lengthUnitLabel()})`;

/** Key order aside: JSONB hands objects back in Postgres's key order. */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, each]) => [key, sorted(each)]),
        )
      : value;

export const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/**
 * The attributes a plan place records: its system type's definitions, with the
 * grade fields cut to those of the system used where the place stands, plus any
 * that already hold a value (`gradeFieldsAt`). The list follows the place as
 * given, so it can differ between the place as a form opened on it and the
 * place as the plan now has it: a form draws and checks the list of the place
 * it holds, and hands that same list to `itemPatch`. Guards:
 * `planItemEdit.test.ts` ("are the list the form drew when the plan has moved
 * the place since") for the patch, and the two clients' calls in
 * `contracts/placePageClients.test.ts` ("Logjam Web's plan item form" and
 * "Logjam GPS's plan item sheet").
 */
export function itemFieldDefs(
  place: Pick<TripPlanPlace, "placeTypeId"> & {
    latitude?: number | null;
    longitude?: number | null;
    fieldValues?: unknown;
  },
  regions: readonly Region[] = REGIONS,
): TripLogCustomFieldDef[] {
  const type = SYSTEM_PLACE_TYPES.find((each) => each.id === place.placeTypeId);
  const grades = gradeFieldsAt(
    place.longitude ?? null,
    place.latitude ?? null,
    place.fieldValues,
    regions,
  );
  return SYSTEM_FIELD_DEFS.filter(
    (def) =>
      type != null &&
      def.placeTypes.includes(type.key) &&
      (!isCanyonGradeKey(def.key) || grades.includes(def.key)),
  ).map(({ key, label, type, min, max }) => ({
    key,
    label,
    type,
    min: min ?? undefined,
    max: max ?? undefined,
  }));
}

export function itemWords(item: TripPlanItem): ItemWords {
  switch (item.kind) {
    case "place": {
      const words: ItemWords = {
        name: item.name,
        notes: item.notes ?? "",
        altNames: item.altNames.join(", "),
        position: positionText(item.latitude, item.longitude),
        latitude: String(item.latitude),
        longitude: String(item.longitude),
        elevation:
          item.elevation == null ? "" : lengthInputText(item.elevation),
        ...sourceWords(sourceRows(item.fieldValues)),
      };
      for (const def of itemFieldDefs(item)) {
        const raw = fieldValue(item.fieldValues, def.key);
        words[ITEM_ATTR + def.key] = fieldInputText(def.key, raw);
      }
      return words;
    }
    case "route":
      return { name: item.name, notes: "" };
    case "media":
      return { name: item.item.displayName ?? "", notes: "" };
  }
}

/**
 * An item edit's compare-and-set body, or null when nothing changed. Each
 * `from` is the stored value of `seen`, never the form's blanked words: the
 * API compares it exactly, and a stored "" is not null. A place's fields are
 * assumed valid (the form checks them first). `defs` is the list the form
 * drew and checked, not one worked out again from `seen`: the plan may have
 * moved the place since, and a field the user typed into must still be sent.
 * Guard: the clients' calls, `contracts/placePageClients.test.ts`.
 */
export function itemPatch(
  seen: TripPlanItem,
  now: ItemWords,
  defs: readonly TripLogCustomFieldDef[],
): TripPlanPlacePatch | TripPlanRoutePatch | TripPlanFilePatch | null {
  const was = itemWords(seen);
  const name = now.name.trim();
  if (seen.kind === "media")
    return name === was.name
      ? null
      : { displayName: { from: seen.item.displayName, to: name || null } };
  const patch: TripPlanPlacePatch = {};
  if (name !== was.name) patch.name = { from: seen.name, to: name };
  if (seen.kind === "place") {
    if (now.notes !== was.notes)
      patch.notes = { from: seen.notes, to: now.notes.trim() || null };
    const altNames = now.altNames
      .split(",")
      .map((each) => each.trim())
      .filter(Boolean);
    if (!sameValue(altNames, seen.altNames))
      patch.altNames = { from: seen.altNames, to: altNames };
    const latitude = Number(now.latitude);
    const longitude = Number(now.longitude);
    if (latitude !== seen.latitude || longitude !== seen.longitude)
      patch.position = {
        from: { latitude: seen.latitude, longitude: seen.longitude },
        to: { latitude, longitude },
      };
    // Typed in the display units, stored in metres: text the form opened with
    // keeps the stored metres, so a feet figure rounded for display never
    // rewrites an elevation the user did not touch.
    const elevation =
      now.elevation === was.elevation
        ? seen.elevation
        : now.elevation.trim() === ""
          ? null
          : lengthFromInput(Number(now.elevation));
    if (elevation !== seen.elevation)
      patch.elevation = { from: seen.elevation, to: elevation };
    for (const def of defs) {
      const from = fieldValue(seen.fieldValues, def.key) ?? null;
      const to = coerceFieldInput(
        def.key,
        now[ITEM_ATTR + def.key],
        def.type,
        from,
      );
      if (!sameValue(to, from))
        (patch.fieldValues ??= {})[def.key] = { from, to };
    }
    const sources = sourcesPatch(wordSources(now), wordSources(was));
    if ("patch" in sources && SOURCES_FIELD_KEY in sources.patch) {
      const from = fieldValue(seen.fieldValues, SOURCES_FIELD_KEY) ?? null;
      const to = sources.patch[SOURCES_FIELD_KEY];
      if (!sameValue(to, from))
        (patch.fieldValues ??= {})[SOURCES_FIELD_KEY] = { from, to };
    }
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * The words of a place about to be made in a plan: blank but for where it is.
 * The same words `itemWords` gives an existing one, so the edit form fills
 * both; a different type has different attributes, so a type change asks
 * for these again.
 */
export function newPlaceWords(
  placeTypeId: string,
  at?: { latitude: number; longitude: number },
): ItemWords {
  const words: ItemWords = {
    name: "",
    notes: "",
    altNames: "",
    position: at ? positionText(at.latitude, at.longitude) : "",
    latitude: at ? String(at.latitude) : "",
    longitude: at ? String(at.longitude) : "",
    elevation: "",
    ...sourceWords([]),
  };
  for (const def of newPlaceFieldDefs(placeTypeId, words))
    words[ITEM_ATTR + def.key] = "";
  return words;
}

/**
 * The attributes a place being made offers: `itemFieldDefs` at the position
 * typed so far (none until it reads as numbers, which is the French system's)
 * and over the attributes already typed, so a value typed stays on the form.
 * Guard: `planItemEdit.test.ts` ("a place made in a plan").
 */
export function newPlaceFieldDefs(
  placeTypeId: string,
  words: ItemWords,
  regions: readonly Region[] = REGIONS,
): TripLogCustomFieldDef[] {
  const number = (text: string | undefined) =>
    text?.trim() ? Number(text) : Number.NaN;
  const finite = (value: number) => (Number.isFinite(value) ? value : null);
  return itemFieldDefs(
    {
      placeTypeId,
      latitude: finite(number(words.latitude)),
      longitude: finite(number(words.longitude)),
      fieldValues: Object.fromEntries(
        Object.entries(words)
          .filter(([key]) => key.startsWith(ITEM_ATTR))
          .map(([key, text]) => [key.slice(ITEM_ATTR.length), text]),
      ),
    },
    regions,
  );
}

/**
 * The body that makes a place in a plan from its form's words (POST
 * /plans/:id/items, `new`), as `itemPatch` builds an edit's: the same
 * trimming and splitting, an attribute left blank sent as no value. The
 * fields are assumed valid (the form checks them first).
 */
export function newPlaceFromWords(
  placeTypeId: string,
  now: ItemWords,
): TripPlanNewPlace {
  const fieldValues: Record<string, unknown> = {};
  for (const def of newPlaceFieldDefs(placeTypeId, now)) {
    const value = coerceFieldInput(
      def.key,
      now[ITEM_ATTR + def.key] ?? "",
      def.type,
    );
    if (value !== null) fieldValues[def.key] = value;
  }
  const sources = cleanSources(wordSources(now));
  if ("sources" in sources && sources.sources)
    fieldValues[SOURCES_FIELD_KEY] = sources.sources;
  return {
    placeTypeId,
    name: now.name.trim(),
    altNames: now.altNames
      .split(",")
      .map((each) => each.trim())
      .filter(Boolean),
    latitude: Number(now.latitude),
    longitude: Number(now.longitude),
    elevation:
      now.elevation.trim() === ""
        ? null
        : lengthFromInput(Number(now.elevation)),
    notes: now.notes.trim() || null,
    fieldValues,
  };
}

/**
 * A new place's words after its type changed: a type has its own attributes,
 * so the ones typed under the last one go and everything else stays.
 */
export function retypePlaceWords(
  was: ItemWords,
  placeTypeId: string,
): ItemWords {
  return {
    ...newPlaceWords(placeTypeId),
    name: was.name,
    notes: was.notes,
    altNames: was.altNames,
    position: was.position,
    latitude: was.latitude,
    longitude: was.longitude,
    elevation: was.elevation,
    sources: was.sources,
  };
}
