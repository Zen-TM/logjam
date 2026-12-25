// The fixes a recording's acceptance filter refused (`rejectTrackFix`), as the
// phone sends them to the account that recorded them.
//
// PRIVACY: precise location history, and more of it than the track itself, so
// it is never part of the recording's GPX: that file is what a shared place, a
// trip and a sent copy carry (guards: mobile/src/tracks/rejectedFixes.test.ts,
// api/src/__tests__/rejectedFixes.test.ts). The parse errors name fields, never values.
import type { CandidateFix, FixRejection } from "./trackStats.js";

/** A fix the acceptance filter refused, with the reason it gave. */
export type RejectedFix = CandidateFix & {
  reason: FixRejection;
  segment: number;
};

/** Fixes per request: about 160 KB, on the phone's 15-second timeout. */
export const REJECTED_FIXES_PER_BATCH = 2000;
/**
 * Batches kept per recording: 50,000 fixes, about 14 hours of one refused a
 * second. A longer recording keeps its first ones.
 */
export const REJECTED_FIX_BATCHES_MAX = 25;
/**
 * Fixes kept per account, the newest recordings' first: about 70 long days at
 * the Detailed rate. It bounds what the owner's data export holds in memory at
 * once, on an API container of 384 MB.
 */
export const REJECTED_FIXES_PER_ACCOUNT = 250_000;

export class RejectedFixesError extends Error {}

const REASONS = Object.keys({
  invalid: true,
  inaccurate: true,
  "out-of-order": true,
  "too-close": true,
  implausible: true,
} satisfies Record<FixRejection, true>);

/** Each number's decimal places (7 is a centimetre), and whether a fix may
 *  lack it. */
const NUMBERS = {
  segment: { places: 0, optional: false },
  lon: { places: 7, optional: false },
  lat: { places: 7, optional: false },
  timestampMs: { places: 0, optional: false },
  altitudeM: { places: 1, optional: true },
  accuracyM: { places: 1, optional: true },
  speedMps: { places: 2, optional: true },
  headingDeg: { places: 0, optional: true },
  altitudeAccuracyM: { places: 1, optional: true },
} satisfies Record<
  Exclude<keyof RejectedFix, "reason">,
  { places: number; optional: boolean }
>;
const NUMBER_FIELDS = Object.keys(NUMBERS) as (keyof typeof NUMBERS)[];

/**
 * A batch as it is sent, stored and exported: one array per field, all the same
 * length, a third of the size of an object per fix.
 */
export type RejectedFixColumns = { reason: string[] } & Record<
  keyof typeof NUMBERS,
  (number | null)[]
>;

export function packRejectedFixes(fixes: RejectedFix[]): RejectedFixColumns {
  const columns = {
    reason: fixes.map((fix) => fix.reason),
  } as RejectedFixColumns;
  for (const field of NUMBER_FIELDS) {
    const scale = 10 ** NUMBERS[field].places;
    columns[field] = fixes.map((fix) => {
      const value = fix[field] ?? null;
      return value === null ? null : Math.round(value * scale) / scale;
    });
  }
  return columns;
}

/** One batch of an upload: its fields checked, anything undeclared dropped. */
export function parseRejectedFixes(value: unknown): RejectedFixColumns {
  const from = (value ?? {}) as Record<string, unknown>;
  const { reason } = from;
  if (!Array.isArray(reason) || reason.length === 0)
    throw new RejectedFixesError("fixes.reason must be a non-empty array");
  if (!reason.every((entry) => REASONS.includes(entry as string)))
    throw new RejectedFixesError("fixes.reason holds an unknown reason");
  const columns = { reason } as RejectedFixColumns;
  for (const field of NUMBER_FIELDS) {
    const column = from[field];
    if (!Array.isArray(column) || column.length !== reason.length)
      throw new RejectedFixesError(`fixes.${field} must have one per reason`);
    const { optional } = NUMBERS[field];
    if (!column.every((n) => Number.isFinite(n) || (optional && n === null)))
      throw new RejectedFixesError(`fixes.${field} must hold numbers`);
    columns[field] = column as (number | null)[];
  }
  return columns;
}
