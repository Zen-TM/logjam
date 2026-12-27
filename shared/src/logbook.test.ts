import { afterEach, describe, expect, it } from "vitest";
import { setDisplayUnits } from "./units.js";

import {
  activityTalliesOverlap,
  countTripsInLastMonths,
  defaultTrackName,
  dateRangeLabel,
  datePresets,
  dateSummary,
  distinctPlaceCount,
  fieldStatDisplay,
  formatTripDate,
  groupTripsByYear,
  logbookActivityLabel,
  logbookRangeById,
  logbookRanges,
  monthBucketsForYear,
  monthlyTripCounts,
  statsCadence,
  statsHeadline,
  statsSpark,
  todayDateKey,
  tripEndDateToSave,
  attributeRows,
  formatDateKey,
  formatFieldValue,
  tripYear,
  yearBuckets,
} from "./logbook.js";
import { computeLogbookStats, UNTAGGED_ACTIVITY } from "./logbookStats.js";
import { inTimeZone } from "./timeZone.testHelper.js";
import type { TripLogCustomFieldDef } from "./tripLogFields.js";

/** UTC midnight of a "YYYY-MM-DD" key — the instant the API stores. */
const fromDateKey = (key: string) => new Date(`${key}T00:00:00.000Z`);

describe("date handling", () => {
  // Mutation: return `endDate || null`; this goes red.
  it.each([
    ["later", "2026-11-08", "2026-11-08"],
    ["the same day", "2026-11-07", null],
    ["earlier", "2026-11-06", null],
    ["empty", "", null],
    ["missing", undefined, null],
  ])("saves an end date only after the start: %s", (_, end, saved) => {
    expect(tripEndDateToSave("2026-11-07", end)).toBe(saved);
  });

  // Mutation: write `formatTripDate` without the weekday, or with the month in full.
  it("reads a UTC-midnight date as its own calendar day", () => {
    // In AEST, a local-time read of this instant is 14 March.
    expect(tripYear("2026-01-01T00:00:00.000Z")).toBe(2026);
    expect(formatTripDate("2026-03-15T00:00:00.000Z")).toBe("Sun, 15 Mar 2026");
  });

  // Mutation: write `formatDateKey` with `localDay` for `utcDay`, and a
  // UTC-midnight date reads as the 14th in Los Angeles.
  it("writes a date-only value as its own day in a zone behind UTC", () => {
    inTimeZone("America/Los_Angeles", () => {
      expect(formatDateKey("2026-03-15T00:00:00.000Z")).toBe("15 Mar 2026");
      expect(formatTripDate("2026-03-15T00:00:00.000Z")).toBe(
        "Sun, 15 Mar 2026",
      );
    });
  });
});

describe("dateRangeLabel", () => {
  it("says an open bound in words", () => {
    expect(dateRangeLabel(null, null)).toBe("Any time → Today");
    expect(dateRangeLabel("2026-01-01", null)).toMatch(/2026 → Today$/);
  });
});

describe("groupTripsByYear", () => {
  it("groups newest year first and keeps input order within a year", () => {
    const trips = [
      { date: "2026-05-01T00:00:00.000Z", id: "a" },
      { date: "2026-01-02T00:00:00.000Z", id: "b" },
      { date: "2024-11-30T00:00:00.000Z", id: "c" },
      { date: "2025-06-01T00:00:00.000Z", id: "d" },
    ];
    expect(groupTripsByYear(trips)).toEqual([
      { year: 2026, trips: [trips[0], trips[1]] },
      { year: 2025, trips: [trips[3]] },
      { year: 2024, trips: [trips[2]] },
    ]);
  });

  it("is empty for no trips", () => {
    expect(groupTripsByYear([])).toEqual([]);
  });

  it("puts a 1 January trip in its own year, not the previous one", () => {
    expect(
      groupTripsByYear([{ date: "2026-01-01T00:00:00.000Z" }])[0].year,
    ).toBe(2026);
  });
});

describe("distinctPlaceCount", () => {
  it("counts a place done twice once", () => {
    const trips = [
      { date: "2026-01-01T00:00:00.000Z", places: [{ id: "x", name: "X" }] },
      {
        date: "2026-02-01T00:00:00.000Z",
        places: [
          { id: "x", name: "X" },
          { id: "y", name: "Y" },
        ],
      },
      { date: "2026-03-01T00:00:00.000Z", places: [] },
    ];
    expect(distinctPlaceCount(trips)).toBe(2);
  });
});

describe("monthlyTripCounts", () => {
  const now = new Date("2026-07-25T10:00:00.000Z");

  it("returns one bucket per month ending with the current one", () => {
    const buckets = monthlyTripCounts([], now);
    expect(buckets).toHaveLength(12);
    expect(buckets[11].current).toBe(true);
    expect(buckets.filter((bucket) => bucket.current)).toHaveLength(1);
    // Aug 2025 → Jul 2026.
    expect(buckets[0].label).toBe("A");
    expect(buckets[11].label).toBe("J");
  });

  it("tallies trips into their month and ignores older ones", () => {
    const buckets = monthlyTripCounts(
      [
        { date: "2026-07-04T00:00:00.000Z" },
        { date: "2026-07-20T00:00:00.000Z" },
        { date: "2026-03-15T00:00:00.000Z" },
        { date: "2019-01-01T00:00:00.000Z" },
      ],
      now,
    );
    expect(buckets[11].count).toBe(2);
    expect(buckets[7].count).toBe(1);
    expect(buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(3);
  });

  it("crosses the year boundary backwards", () => {
    const buckets = monthlyTripCounts(
      [{ date: "2025-08-02T00:00:00.000Z" }],
      now,
    );
    expect(buckets[0].count).toBe(1);
  });
});

describe("countTripsInLastMonths", () => {
  const now = new Date("2026-07-25T10:00:00.000Z");

  it("counts from the first day of the earliest bucket", () => {
    const trips = [
      { date: "2025-08-01T00:00:00.000Z" },
      { date: "2025-07-31T00:00:00.000Z" },
      { date: "2026-07-25T00:00:00.000Z" },
    ];
    expect(countTripsInLastMonths(trips, now)).toBe(2);
  });

  it("agrees with the spark's own total", () => {
    const trips = [
      { date: "2025-08-01T00:00:00.000Z" },
      { date: "2025-07-31T00:00:00.000Z" },
      { date: "2026-02-14T00:00:00.000Z" },
    ];
    const sparkTotal = monthlyTripCounts(trips, now).reduce(
      (sum, bucket) => sum + bucket.count,
      0,
    );
    expect(countTripsInLastMonths(trips, now)).toBe(sparkTotal);
  });
});

// ── the "now" convention, pinned OUTSIDE UTC ─────────────────────────────────
//
// Every other test here runs in the dev host's timezone, which for this project
// is the users' timezone too — so a bug that only shows east of Greenwich is
// invisible in all of them. These run the same maths under a fixed non-UTC zone
// at the hour of day where local and UTC disagree about the calendar month.
describe("todayDateKey", () => {
  it("is the LOCAL calendar day, not the UTC one", () => {
    // 07:00 on 15 March in Sydney is still 14 March in UTC.
    inTimeZone("Australia/Sydney", () => {
      expect(todayDateKey(new Date("2026-03-14T20:00:00.000Z"))).toBe(
        "2026-03-15",
      );
    });
  });
});

describe("the current-month bucket in a non-UTC timezone", () => {
  // 00:30 on 1 August in Sydney (UTC+10) — still 31 July in UTC. The whole of
  // the local 1st sits in the previous UTC month, and around 40% of every other
  // local day sits in the previous UTC day.
  const earlyOnTheFirst = new Date("2026-07-31T14:30:00.000Z");

  it("buckets a trip logged 'today' into the month the user is in", () => {
    inTimeZone("Australia/Sydney", () => {
      // Exactly what both trip forms store for "today".
      const storedToday = fromDateKey(todayDateKey(earlyOnTheFirst));
      expect(storedToday.toISOString()).toBe("2026-08-01T00:00:00.000Z");

      const trips = [{ date: storedToday.toISOString() }];
      const buckets = monthlyTripCounts(trips, earlyOnTheFirst);
      expect(buckets[11]).toMatchObject({
        label: "A",
        current: true,
        count: 1,
      });
      // Reading `now` in UTC put the last bucket on July and dropped the trip
      // out of the window entirely.
      expect(buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(1);
      expect(countTripsInLastMonths(trips, earlyOnTheFirst)).toBe(1);
    });
  });

  it("starts the window on the first of the local month, 11 months back", () => {
    inTimeZone("Australia/Sydney", () => {
      const trips = [
        { date: "2025-09-01T00:00:00.000Z" },
        { date: "2025-08-31T00:00:00.000Z" },
      ];
      // Window is Sep 2025 → Aug 2026, so only the first trip is in it.
      expect(countTripsInLastMonths(trips, earlyOnTheFirst)).toBe(1);
      expect(monthlyTripCounts(trips, earlyOnTheFirst)[0]).toMatchObject({
        label: "S",
        count: 1,
      });
    });
  });

  it("agrees with itself west of Greenwich too", () => {
    // 23:30 on 31 July in Los Angeles is already 1 August in UTC — the mirror
    // image, and the reason the fix is "read `now` locally", not "subtract 10h".
    const lateOnTheLast = new Date("2026-08-01T06:30:00.000Z");
    inTimeZone("America/Los_Angeles", () => {
      const storedToday = fromDateKey(todayDateKey(lateOnTheLast));
      expect(storedToday.toISOString()).toBe("2026-07-31T00:00:00.000Z");
      const buckets = monthlyTripCounts(
        [{ date: storedToday.toISOString() }],
        lateOnTheLast,
      );
      expect(buckets[11]).toMatchObject({
        label: "J",
        current: true,
        count: 1,
      });
    });
  });
});

describe("logbookRanges", () => {
  it("leads with all time and the relative presets", () => {
    expect(
      logbookRanges([], "2026-09-13")
        .slice(0, 4)
        .map((r) => r.label),
    ).toEqual(["All time", "This year", "Last 12 months", "2025"]);
  });

  it("adds a pill per earlier year the user has trips in, newest first", () => {
    expect(
      logbookRanges([2022, 2024, 2024, 2023], "2026-09-13").map((r) => r.label),
    ).toEqual([
      "All time",
      "This year",
      "Last 12 months",
      "2025",
      "2024",
      "2023",
      "2022",
    ]);
  });

  it("never repeats a year the presets already cover", () => {
    const labels = logbookRanges([2026, 2025], "2026-09-13").map(
      (r) => r.label,
    );
    expect(labels.filter((label) => label === "2025")).toHaveLength(1);
    expect(labels).not.toContain("2026");
  });

  it("bounds a year pill to that calendar year", () => {
    expect(logbookRanges([2023], "2026-09-13").at(-1)).toEqual({
      id: "2023",
      label: "2023",
      from: "2023-01-01",
      to: "2023-12-31",
    });
  });

  it("shares its relative presets with the Logs date filter", () => {
    const ranges = logbookRanges([], "2026-09-13");
    for (const preset of datePresets("2026-09-13")) {
      expect(ranges).toContainEqual(preset);
    }
  });
});

describe("stats spark buckets", () => {
  it("draws twelve months for one year, whatever months have trips", () => {
    const buckets = monthBucketsForYear(
      [
        { year: 2025, month: 2, count: 3 },
        { year: 2026, month: 2, count: 9 },
      ],
      2025,
      new Date("2026-09-13T00:00:00.000Z"),
    );
    expect(buckets).toHaveLength(12);
    expect(buckets[2]).toMatchObject({ count: 3, current: false });
    // A past year has no "you are here" bucket.
    expect(buckets.some((bucket) => bucket.current)).toBe(false);
  });

  it("marks the current month of the current year", () => {
    inTimeZone("Australia/Sydney", () => {
      const buckets = monthBucketsForYear(
        [],
        2026,
        new Date("2026-09-13T00:00:00.000Z"),
      );
      expect(buckets.filter((bucket) => bucket.current)).toHaveLength(1);
      expect(buckets[8].current).toBe(true);
    });
  });

  it("keeps an empty year in the year axis rather than closing the gap", () => {
    expect(
      yearBuckets(
        [
          { year: 2023, count: 2 },
          { year: 2026, count: 5 },
        ],
        new Date("2026-09-13T00:00:00.000Z"),
      ),
    ).toEqual([
      { label: "23", count: 2, current: false },
      { label: "24", count: 0, current: false },
      { label: "25", count: 0, current: false },
      { label: "26", count: 5, current: true },
    ]);
  });

  it("has no year axis with no trips", () => {
    expect(yearBuckets([])).toEqual([]);
  });
});

describe("stats presentation", () => {
  const base = computeLogbookStats({
    trips: [
      {
        id: "1",
        date: "2024-03-02T00:00:00.000Z",
        types: ["canyoning"],
        places: [{ id: "p", name: "Claustral" }],
        customFields: {},
      },
      {
        id: "2",
        date: "2026-03-07T00:00:00.000Z",
        types: ["canyoning", "abseil course"],
        places: [{ id: "p", name: "Claustral" }],
        customFields: {},
      },
      {
        id: "3",
        date: "2026-03-08T00:00:00.000Z",
        types: [],
        places: [],
        customFields: {},
      },
    ],
    places: [
      {
        id: "p",
        name: "Claustral",
        placeTypeId: "t",
        fieldValues: {},
        owned: true,
      },
    ],
    tripDefs: [],
    placeDefs: [],
    placeTypes: [{ id: "t", name: "Canyon", color: "#000000" }],
  });
  const allTime = { id: "all", label: "All time", from: null, to: null };

  it("draws years for a multi-year all-time range, and a year pill's months", () => {
    expect(statsSpark(base, allTime).axis).toBe("year");
    const pill = statsSpark(base, {
      id: "2024",
      label: "2024",
      from: "2024-01-01",
      to: "2024-12-31",
    });
    expect(pill).toMatchObject({ axis: "month", year: 2024 });
    expect(pill.buckets).toHaveLength(12);
  });

  it("names the busiest month and states the cadence in words", () => {
    const { busiest, lines } = statsCadence(base, null);
    expect(busiest).toBe("busiest Mar 2026 · 2 trips");
    expect(lines[0]).toMatch(/^first trip /);
    // 2 Mar 2024, 7 Mar 2026 and 8 Mar 2026: a Saturday, a Saturday, a Sunday.
    expect(lines).toContain("3 of 3 trips fell on a weekend");
    expect(lines).toContain("longest run 2 days back to back");
  });

  // Mutation that turns it red: push the weekend line whatever `trips` is.
  it("says nothing of weekends over only the last days of an earlier trip", () => {
    const tail = { ...base, trips: 0, weekendTrips: 0, days: 2 };
    expect(statsCadence(tail, null).lines.join()).not.toContain("weekend");
  });

  // Mutation: print the bare number again, "longest gap 730".
  it("gives the longest gap its unit", () => {
    const { lines } = statsCadence(base, null);
    expect(lines.find((line) => line.includes("longest gap"))).toMatch(
      /longest gap \d+ days?$/,
    );
  });

  it("swaps New places for Revisited on an unbounded range", () => {
    expect(statsHeadline(base, null, false).map((tile) => tile.label)).toEqual([
      "Trips",
      "Places visited",
      "Trip types",
      "Revisited",
    ]);
    expect(statsHeadline(base, "canyoning", true).at(-1)).toEqual({
      label: "New places",
      value: "1",
    });
  });

  it("files a tag-less trip under No type, and flags double-counted tags", () => {
    expect(logbookActivityLabel(UNTAGGED_ACTIVITY)).toBe("No type");
    expect(logbookActivityLabel("canyoning")).toBe("Canyoning");
    expect(activityTalliesOverlap(base)).toBe(true);
  });

  it("gives a quantity an average and a highest, never a total", () => {
    const display = fieldStatDisplay({
      kind: "quantity",
      key: "pitches",
      label: "Pitches",
      total: 30,
      average: 7.5,
      best: { value: 12, label: "Claustral" },
    });
    expect(display).toEqual({
      metric: { value: "7.5", suffix: "avg" },
      subtitle: "highest 12, Claustral",
    });
  });

  // Mutation: drop the unit from the "quantity" case of `fieldStatDisplay`
  // (`shown` returns `formatStatNumber(n)`), and a longest pitch of 25 m reads
  // "25 avg"; or round the metres first in imperial (`formatStatNumber(n)` into
  // `lengthInputText`), and 10.8204 m reads "35.4 ft".
  it("gives a length its unit in the display units, and another quantity none", () => {
    const stat = (key: string) =>
      ({
        kind: "quantity",
        key,
        label: "Longest pitch",
        total: 60,
        average: 25,
        best: { value: 40, label: "Claustral" },
      }) as const;
    expect(fieldStatDisplay(stat("longest_abseil"))).toEqual({
      metric: { value: "25 m", suffix: "avg" },
      subtitle: "highest 40 m, Claustral",
    });
    expect(fieldStatDisplay(stat("pitches"))).toEqual({
      metric: { value: "25", suffix: "avg" },
      subtitle: "highest 40, Claustral",
    });
    setDisplayUnits("imperial");
    try {
      expect(fieldStatDisplay(stat("longest_abseil"))).toEqual({
        metric: { value: "82 ft", suffix: "avg" },
        subtitle: "highest 131.2 ft, Claustral",
      });
      expect(fieldStatDisplay(stat("pitches")).metric?.value).toBe("25");
      // The place page's own figures: 35 ft is stored as 10.668 m, 100 ft as
      // 30.48 m, and 10.8204 m is 35.5 ft.
      const average = (metres: number) =>
        fieldStatDisplay({ ...stat("longest_abseil"), average: metres }).metric
          ?.value;
      expect(average(10.668)).toBe("35 ft");
      expect(average(30.48)).toBe("100 ft");
      expect(average(10.8204)).toBe("35.5 ft");
    } finally {
      setDisplayUnits("metric");
    }
  });

  it("counts a vocabulary with ×, so a spaced value stays one value", () => {
    expect(
      fieldStatDisplay({
        kind: "vocabulary",
        key: "k",
        label: "Permit",
        values: [{ value: "NPWS 114", count: 4 }],
      }),
    ).toEqual({ subtitle: "NPWS 114 ×4" });
  });
});

describe("attributeRows", () => {
  const capacity: TripLogCustomFieldDef = {
    key: "capacity",
    label: "Capacity",
    type: "integer",
    min: 1,
    max: 5,
  };
  const isCave: TripLogCustomFieldDef = {
    key: "is_cave",
    label: "Is a cave?",
    type: "boolean",
  };
  const permit: TripLogCustomFieldDef = {
    key: "permit",
    label: "Permit",
    type: "string",
  };

  it("lists defined values in definition order under the bare label, then orphans", () => {
    expect(
      attributeRows([capacity, isCave, permit], {
        water_level: "low",
        is_cave: false,
        capacity: 3,
      }),
    ).toEqual([
      ["capacity", "Capacity", 3, "integer"],
      ["is_cave", "Is a cave?", false, "boolean"],
      ["water_level", "Water level", "low", null],
    ]);
  });

  // A shared place labels with the viewer's definitions AND the owner's
  // snapshot, and a key both carry must not print twice.
  it("lists a key defined twice once, under the first label", () => {
    expect(
      attributeRows([permit, { ...permit, label: "Owner's permit" }], {
        permit: "NP-1",
      }),
    ).toEqual([["permit", "Permit", "NP-1", "string"]]);
  });

  it("keeps a stored null, which is an answer the form wrote", () => {
    expect(attributeRows([permit], { permit: null })).toHaveLength(1);
  });

  it("is empty for nothing stored", () => {
    expect(attributeRows([permit], null)).toEqual([]);
  });
});

describe("formatFieldValue", () => {
  it("reads empty as —, a yes/no as Yes/No, and a date in UTC", () => {
    expect(formatFieldValue(null)).toBe("—");
    expect(formatFieldValue("")).toBe("—");
    expect(formatFieldValue(false, "boolean")).toBe("No");
    expect(formatFieldValue("2026-03-01T00:00:00.000Z", "date")).toBe(
      formatDateKey("2026-03-01T00:00:00.000Z"),
    );
    expect(formatFieldValue("2026-03-01T00:00:00.000Z", "string")).toBe(
      "2026-03-01T00:00:00.000Z",
    );
  });
});

describe("dateSummary", () => {
  // A collapsed filter field has to state that it is NOT filtering, which is
  // what separates this from dateRangeLabel's "Any time → Today".
  it("says Any when nothing is set", () => {
    expect(dateSummary(null)).toBe("Any");
    expect(dateSummary([null, null])).toBe("Any");
  });

  it("names both bounds when both are set", () => {
    expect(dateSummary(["2026-01-01", "2026-03-31"])).toBe(
      "2026-01-01 – 2026-03-31",
    );
  });

  it("names the open end when only one is set", () => {
    expect(dateSummary(["2026-01-01", null])).toBe("From 2026-01-01");
    expect(dateSummary([null, "2026-03-31"])).toBe("To 2026-03-31");
  });
});

describe("defaultTrackName", () => {
  // Mutation: build the name with `toLocaleDateString()` and the numeric,
  // order-ambiguous "3/11/2026" is back.
  it("names a track with the day the way every other date reads", () => {
    const name = defaultTrackName(new Date(2026, 10, 3, 9, 30));
    expect(name).toBe(`Track ${formatDateKey("2026-11-03")}`);
    expect(name).toMatch(/Nov/);
    expect(name).not.toContain("/");
  });

  // Mutation: `now.toISOString().slice(0, 10)` reads the 2nd here.
  it("uses the local day, not the UTC one", () => {
    // 01:30 on the 3rd in Sydney (UTC+11) is still the 2nd in UTC.
    inTimeZone("Australia/Sydney", () => {
      expect(defaultTrackName(new Date("2026-11-02T14:30:00.000Z"))).toBe(
        `Track ${formatDateKey("2026-11-03")}`,
      );
    });
  });
});

describe("logbookRangeById", () => {
  afterEach(() => {
    delete (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE;
  });

  // Mutation: key the choice by `label` again (`ranges.find((r) => r.label === id)`),
  // or let a range's `id` come from `t`: the pseudo-language's ids move and a
  // choice saved in English is lost.
  it("names a range by an id that is the same in every language", () => {
    const english = logbookRanges([2023], "2026-09-13");
    (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE = "en-XA";
    const pseudo = logbookRanges([2023], "2026-09-13");
    expect(pseudo.map((r) => r.label)).not.toEqual(english.map((r) => r.label));
    expect(pseudo.map((r) => r.id)).toEqual([
      "all",
      "year",
      "12m",
      "2025",
      "2023",
    ]);
    expect(english.map((r) => r.id)).toEqual(pseudo.map((r) => r.id));
    expect(logbookRangeById(pseudo, "12m").from).toBe("2025-10-01");
  });

  // Mutation: return `undefined` or throw when nothing matches.
  it("reads a stored translated label, a missing id or a dropped year as all time", () => {
    const ranges = logbookRanges([], "2026-09-13");
    for (const stored of ["Last 12 months", "2019", "", null, undefined]) {
      expect(logbookRangeById(ranges, stored).id).toBe("all");
    }
  });
});
