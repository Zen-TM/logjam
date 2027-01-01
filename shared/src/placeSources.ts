// A place's source links, as a form edits them: Logjam Web's `PlaceDialog` and
// Logjam GPS's `PlaceEditSheet` both read the stored pairs into rows with
// `sourceRows` and turn the rows back into pairs with `cleanSources`, so the two
// accept and refuse the same input (`placeSources.test.ts`).
import { PLACE_FORM } from "./contracts/placeForm.js";
import { fieldValue } from "./fieldValues.js";
import { t } from "./i18n.js";
import { SOURCES_FIELD_KEY } from "./placeTypes.js";

export type SourceRow = { label: string; url: string };
/** The stored shape: `[label, url]`. */
export type SourcePair = [string, string];

/**
 * Only http(s) URLs are safe to render as a link or store as a source: any other
 * scheme (`javascript:`, `data:`, `vbscript:`) is an injection sink. The one
 * gate for the save-time refusal and for the render-time `linkable` check.
 */
export function isHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** A link as typed with no scheme ("example.org/x") made https, else null. */
function asWebLink(url: string): string | null {
  if (isHttpUrl(url)) return url;
  // "name:" is a scheme, "host:8080" is not.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url)) return null;
  try {
    const link = `https://${url}`;
    const { hostname, username } = new URL(link);
    // A username is an email address.
    return hostname.includes(".") && !username ? link : null;
  } catch {
    return null;
  }
}

/** The rows a form starts from; an entry that is not a pair of strings is skipped. */
export function sourceRows(fieldValues: unknown): SourceRow[] {
  const stored = fieldValue(fieldValues, SOURCES_FIELD_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((pair): SourceRow[] =>
    Array.isArray(pair) &&
    typeof pair[0] === "string" &&
    typeof pair[1] === "string"
      ? [{ label: pair[0], url: pair[1] }]
      : [],
  );
}

/**
 * The RopeWiki page a place came from: the API's own column, else the id in the
 * source link every RopeWiki import writes. A guest's phone creates its places
 * itself and has only the link. Guard: ropewikiCanyons.unit.test.ts (the link
 * the API writes is the one read here).
 */
export function ropeWikiIdOf(place: {
  ropeWikiId?: number | null;
  fieldValues?: unknown;
}): number | null {
  if (place.ropeWikiId != null) return place.ropeWikiId;
  for (const { url } of sourceRows(place.fieldValues)) {
    const id =
      /^https?:\/\/(?:www\.)?ropewiki\.com\/index\.php\?curid=(\d+)$/i.exec(
        url,
      );
    if (id) return Number(id[1]);
  }
  return null;
}

/**
 * The form's rows as the value to store under `_sources`, or what refuses the
 * save (`sourceRowsError`). Of accepted rows, one with no label is dropped and
 * a link left empty is kept. The list is `null` when nothing is left, which
 * removes the key.
 */
export function cleanSources(
  rows: readonly SourceRow[],
): { sources: SourcePair[] | null } | SourceError {
  const problem = sourceRowsError(rows);
  if (problem) return problem;
  const sources = rows
    .filter((row) => row.label.trim())
    .map((row): SourcePair => [row.label.trim(), row.url.trim()]);
  return { sources: sources.length > 0 ? sources : null };
}

/**
 * What a save does about `_sources`: nothing unless the rows differ from the
 * rows the form was seeded with, never from the place as it is by then (a sync
 * pull may have changed that, and an untouched list must not overwrite it).
 * Stored sources can hold what the form would refuse or drop (a CSV import
 * keeps a scheme-less link and an unlabelled entry as they came), and an edit
 * to the name must not be refused for them or rewrite them.
 */
export function sourcesPatch(
  rows: readonly SourceRow[],
  seeded: readonly SourceRow[],
): { patch: Record<string, SourcePair[] | null> } | SourceError {
  if (
    rows.length === seeded.length &&
    rows.every(
      (row, at) => row.label === seeded[at].label && row.url === seeded[at].url,
    )
  )
    return { patch: {} };
  const cleaned = cleanSources(rows);
  return "error" in cleaned
    ? cleaned
    : { patch: { [SOURCES_FIELD_KEY]: cleaned.sources } };
}

/** The limits on a place's sources: the API's and every form's. A link may be
 *  clicked by someone the place is shared with. */
export const SOURCES_MAX = 50;
export const SOURCE_LABEL_MAX = 200;
export const SOURCE_URL_MAX = 2000;

export const sourcesFull = () =>
  t`A place can have up to ${SOURCES_MAX} sources.`;

/** What is wrong with one source row, and under which of its fields. */
export type SourceError = {
  error: string;
  index: number;
  field: "label" | "url";
};

/**
 * Why source rows can't be saved, and where: the API's limits, checked by the
 * form first. Unlabelled rows don't count, as `cleanSources` drops them.
 */
export function sourceRowsError(
  rows: readonly SourceRow[],
): SourceError | null {
  let kept = 0;
  for (const [index, row] of rows.entries()) {
    const label = row.label.trim();
    const url = row.url.trim();
    if (url && !isHttpUrl(url))
      return { error: PLACE_FORM.copy.sourceLinkInvalid, index, field: "url" };
    if (label && ++kept > SOURCES_MAX)
      return { error: sourcesFull(), index, field: "label" };
    if (label.length > SOURCE_LABEL_MAX)
      return {
        error: t`A source's label can be up to ${SOURCE_LABEL_MAX} characters.`,
        index,
        field: "label",
      };
    if (url.length > SOURCE_URL_MAX)
      return {
        error: t`A source's link can be up to ${SOURCE_URL_MAX} characters.`,
        index,
        field: "url",
      };
  }
  return null;
}

/** A source row's delete button, named by its label, else its place in the list. */
export const deleteSourceLabel = (row: SourceRow, index: number) =>
  t`Delete the source ${row.label || index + 1}`;

/** Whether two entries are one source: by link, or by label when neither has one. */
export const isSameSource = (a: SourceRow, b: SourceRow): boolean =>
  a.url || b.url ? a.url === b.url : a.label === b.label;

const asRow = ([label, url]: SourcePair): SourceRow => ({ label, url });

/**
 * Two lists as one (`isSameSource`): every stored pair, then those of
 * `incoming` there is room for. A stored pair is never dropped.
 */
export function unionSources(
  stored: readonly SourcePair[],
  incoming: readonly SourcePair[],
): SourcePair[] {
  const merged = [...stored];
  for (const pair of incoming)
    if (
      merged.length < SOURCES_MAX &&
      !merged.some((kept) => isSameSource(asRow(kept), asRow(pair)))
    )
      merged.push(pair);
  return merged;
}

/**
 * Parsed sources cut to what the API takes (`sourceRowsError`'s limits), with
 * a line for each thing changed that the user would miss: one bad link must
 * not cost the row its place.
 */
export function fitSources(pairs: readonly SourcePair[]): {
  sources: SourcePair[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const sources = pairs.flatMap(([label, raw]): SourcePair[] => {
    const typed = raw.trim();
    let url = typed && asWebLink(typed);
    if (url === null) {
      warnings.push(t`Source link "${typed}" isn't a web address — left empty`);
      url = "";
    } else if (url.length > SOURCE_URL_MAX) {
      warnings.push(
        t`A source's link is over ${SOURCE_URL_MAX} characters — left empty`,
      );
      url = "";
    }
    if (label.length > SOURCE_LABEL_MAX) {
      warnings.push(
        t`A source's label is over ${SOURCE_LABEL_MAX} characters — cut short`,
      );
      label = label.slice(0, SOURCE_LABEL_MAX);
    }
    return label || url ? [[label, url]] : [];
  });
  if (sources.length > SOURCES_MAX)
    warnings.push(t`Only the first ${SOURCES_MAX} sources were kept`);
  return { sources: sources.slice(0, SOURCES_MAX), warnings };
}
