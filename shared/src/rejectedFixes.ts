// The fixes a recording's acceptance filter refused (`rejectTrackFix`), as the
// phone sends them to the account that recorded them.
//
// PRIVACY: precise location history, and more of it than the track itself, so
// it is never part of the recording's GPX: that file is what a shared place, a
// trip and a sent copy carry. The parse errors name fields, never values.
import type { CandidateFix, FixRejection } from "./trackStats.js";

/** A fix the acceptance filter refused, with the reason it gave. */
export type RejectedFix = CandidateFix & {
  reason: FixRejection;
  segment: number;
};

/** Fixes per request, which keeps one well under the API's 1 MB body limit. */
export const REJECTED_FIXES_PER_BATCH = 2000;
/**
 * Batches kept per recording: 50,000 fixes, about 14 hours of one refused a
 * second. A longer recording keeps its first ones.
 */
export const REJECTED_FIX_BATCHES_MAX = 25;

export class RejectedFixesError extends Error {}

const REASONS = Object.keys({
  invalid: true,
  inaccurate: true,
  "out-of-order": true,
  "too-close": true,
  implausible: true,
} satisfies Record<FixRejection, true>);
const REQUIRED = ["lon", "lat", "timestampMs", "segment"] as const;
const OPTIONAL = [
  "altitudeM",
  "accuracyM",
  "speedMps",
  "headingDeg",
  "altitudeAccuracyM",
] as const;

/** One batch of an upload: its fields checked, anything undeclared dropped. */
export function parseRejectedFixes(value: unknown): RejectedFix[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RejectedFixesError("fixes must be a non-empty array");
  }
  return value.map((entry: unknown) => {
    const from = (entry ?? {}) as Record<string, unknown>;
    if (typeof from.reason !== "string" || !REASONS.includes(from.reason))
      throw new RejectedFixesError("fixes[].reason is not a known reason");
    const fix: Record<string, unknown> = { reason: from.reason };
    for (const field of REQUIRED) {
      if (!Number.isFinite(from[field]))
        throw new RejectedFixesError(`fixes[].${field} must be a number`);
      fix[field] = from[field];
    }
    for (const field of OPTIONAL) {
      const given = from[field] ?? null;
      if (given !== null && !Number.isFinite(given))
        throw new RejectedFixesError(
          `fixes[].${field} must be a number or null`,
        );
      fix[field] = given;
    }
    return fix as RejectedFix;
  });
}
