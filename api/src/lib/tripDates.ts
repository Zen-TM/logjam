// What a write does to a trip's days, for every path that writes one: REST,
// sync push, re-import and its undo. `date` is the first day; `endDate` is
// after it, or null for a one-day trip.
// docs/decisions/0058-a-trip-is-one-car-to-car-outing-by-default.md
import { say } from "@logjam/shared";
import { AppError } from "../middleware/errorHandler";

/** A trip's day as stored: UTC midnight, which `tripFilter`'s whole-day
 *  comparisons depend on. */
export function parseTripDate(value: unknown): Date {
  const parsed = new Date(value as string);
  if (Number.isNaN(parsed.getTime()))
    throw new AppError(400, say`The date on this trip isn't a real date.`);
  return utcMidnight(parsed);
}

/** A request's `endDate`: undefined leaves it, null clears it. */
export function parseTripEndDate(value: unknown): Date | null | undefined {
  if (value === undefined || value === null) return value;
  return parseTripDate(value);
}

// Not Date.UTC, which reads years 0 to 99 as 1900 to 1999.
function utcMidnight(date: Date): Date {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

/**
 * The `endDate` to store, given the row before the write (null on a create),
 * the first day after it and the end the write names.
 *
 * A write that moves the first day without naming the end (a Logjam GPS build
 * without the field, a re-import) keeps the stored end, unless the new first
 * day is past it: then the end moves as far as the first day did, keeping the
 * trip's length.
 */
export function resolveTripEndDate(
  stored: { date: Date; endDate: Date | null } | null,
  date: Date,
  endDate: Date | null | undefined,
): Date | null {
  const first = utcMidnight(date).getTime();
  let end = endDate;
  if (end === undefined) {
    end = stored?.endDate ?? null;
    if (stored && end && end.getTime() < first) {
      end = new Date(
        end.getTime() + first - utcMidnight(stored.date).getTime(),
      );
    }
  }
  if (!end) return null;
  if (end.getTime() < first)
    throw new AppError(400, say`A trip can't end before it starts.`);
  return end.getTime() === first ? null : end;
}
