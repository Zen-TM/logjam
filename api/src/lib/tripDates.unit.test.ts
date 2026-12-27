import { describe, expect, it } from "vitest";
import { parseTripEndDate, resolveTripEndDate } from "./tripDates";

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
// Fri 30 Jan to Sun 1 Feb.
const stored = { date: day("2026-01-30"), endDate: day("2026-02-01") };

describe("resolveTripEndDate", () => {
  it.each([
    ["earlier keeps the end", "2026-01-29", "2026-02-01"],
    ["inside the trip keeps the end", "2026-01-31", "2026-02-01"],
    ["onto the end leaves a one-day trip", "2026-02-01", null],
    ["past the end moves it as far", "2026-02-27", "2026-03-01"],
  ])("a start moved %s", (_name, start, end) => {
    expect(resolveTripEndDate(stored, day(start), undefined)).toEqual(
      end === null ? null : day(end),
    );
  });

  it("stores a one-day trip with no end, and refuses an end before the start", () => {
    expect(
      resolveTripEndDate(null, day("2026-01-30"), day("2026-01-30")),
    ).toBeNull();
    expect(resolveTripEndDate(stored, stored.date, null)).toBeNull();
    expect(() =>
      resolveTripEndDate(stored, stored.date, day("2026-01-29")),
    ).toThrow("A trip can't end before it starts.");
  });

  it("reads a request's end as a day, and leaves an absent or null one", () => {
    expect(parseTripEndDate("2026-02-01T23:30:00.000Z")).toEqual(
      day("2026-02-01"),
    );
    expect(parseTripEndDate(undefined)).toBeUndefined();
    expect(parseTripEndDate(null)).toBeNull();
    expect(() => parseTripEndDate("soon")).toThrow();
  });
});
