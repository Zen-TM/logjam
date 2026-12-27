// A place's `_sources` as a request writes it, for an owner's own place and a
// plan's alike.
import { isDeepStrictEqual } from "node:util";
import {
  asFieldValues,
  say,
  SOURCE_LABEL_MAX,
  SOURCE_URL_MAX,
  sourceRowsError,
  SOURCES_FIELD_KEY,
  SOURCES_MAX,
} from "@logjam/shared";
import { AppError, malformed } from "./appError";

/**
 * Why `value` is no list of sources: [label, url] pairs within the caps,
 * http(s) links only since other people click them. Null or absent is none.
 * The caps have sentences of their own because a released phone, whose form
 * doesn't check them, shows the refusal as a sync issue.
 */
function listRefusal(value: unknown): AppError | null {
  if (value === undefined || value === null) return null;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((part) => typeof part === "string"),
    )
  )
    return malformed("sources are a list of [label, url] pairs");
  if (value.length > SOURCES_MAX)
    return new AppError(
      413,
      say`A place can have up to ${SOURCES_MAX} sources.`,
    );
  const pairs = value as [string, string][];
  // Stored as sent, so capped as sent: sourceRowsError measures them trimmed,
  // as a form stores them.
  if (pairs.some(([label]) => label.length > SOURCE_LABEL_MAX))
    return new AppError(
      400,
      say`A source's label can be up to ${SOURCE_LABEL_MAX} characters.`,
    );
  if (pairs.some(([, url]) => url.length > SOURCE_URL_MAX))
    return new AppError(
      400,
      say`A source's link can be up to ${SOURCE_URL_MAX} characters.`,
    );
  // Only the link is left for it to refuse.
  if (sourceRowsError(pairs.map(([label, url]) => ({ label, url }))))
    return new AppError(
      400,
      say`A source's link must start with http:// or https://.`,
    );
  return null;
}

/**
 * Why a write of `fieldValues` can't set its sources, given what is `stored`.
 * A list left as it is stored is never refused: clients send every field value
 * on an edit, and a stored list may predate a limit. Guard:
 * __tests__/placeSources.test.ts.
 */
export function sourcesRefusal(
  fieldValues: unknown,
  stored?: unknown,
): AppError | null {
  const value = asFieldValues(fieldValues)[SOURCES_FIELD_KEY];
  return isDeepStrictEqual(value, asFieldValues(stored)[SOURCES_FIELD_KEY])
    ? null
    : listRefusal(value);
}

export function refuseSources(fieldValues: unknown, stored?: unknown): void {
  const refusal = sourcesRefusal(fieldValues, stored);
  if (refusal) throw refusal;
}
