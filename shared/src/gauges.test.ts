import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { setLanguageResolver, t } from "./i18n.js";

import {
  contractSectionKeys,
  GAUGES,
  MAP_OVERLAYS,
  TRIP_PAGE,
} from "./contracts/index.js";
import {
  formatGaugeFlow,
  formatGaugeLevel,
  gaugeAges,
  gaugeAgo,
  gaugeDisplayName,
  gaugeFileNote,
  gaugePageUrl,
  latestGaugeReading,
  gaugeStats,
  gaugeWeekCharts,
  tripGaugeLines,
} from "./contracts/gauges.js";
import {
  type Gauge,
  flowOnDate,
  gaugeHistoryUrl,
  gaugeSeries,
  GAUGE_PREFIX,
  gaugeDay,
  GAUGE_DAY_OFFSET_DEFAULT,
  GAUGE_UNITS_DEFAULT,
  gaugeReadingOnDay,
  levelOnDate,
  tripDatesFor,
  tripGaugeDay,
  nearbyGauges,
  parseGaugeHistory,
  parseGaugeLatest,
} from "./gauges.js";

// Both written by topo/build_gauges.py: topo/tests/test_gauges.py fails when
// the builder stops writing exactly these, so the reader is tested against the
// builder's real output.
const readFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, "__fixtures__", name), "utf8"),
  );
const latest = parseGaugeLatest(readFixture("gauges-latest.json"))!;
const history = parseGaugeHistory(readFixture("gauge-history.json"))!;

const AEST = GAUGE_DAY_OFFSET_DEFAULT;

describe("gauge files", () => {
  it("reads what the builder writes", () => {
    // Mutation: rename a field on either side → red.
    expect(latest.gauges.map((g) => g.id)).toEqual([
      "900001",
      "900002",
      "900003",
    ]);
    expect(history.id).toBe("900001");
  });

  it("refuses another format, a bad id and a short column", () => {
    // Mutation: drop the version, id or length check in the parsers → red.
    const raw = readFixture("gauges-latest.json") as Record<string, unknown>;
    expect(parseGaugeLatest({ ...raw, version: 2 })).toBeNull();
    const gauges = raw.gauges as Record<string, unknown>[];
    expect(
      parseGaugeLatest({ ...raw, gauges: [{ ...gauges[0], id: "../x" }] }),
    ).toBeNull();
    const h = readFixture("gauge-history.json") as Record<string, unknown>;
    expect(parseGaugeHistory({ ...h, flow: [1] })).toBeNull();
  });

  it("states its units and its day, and reads a file that omits them as NSW's", () => {
    // Mutation: drop either field from the builder (topo/tests/test_gauges.py)
    // or from the parser's defaults → red.
    expect(latest.units).toEqual({ level: "m", flow: "ML/d" });
    expect(latest.dayOffsetMinutes).toBe(600);
    const { units, dayOffsetMinutes, ...old } = readFixture(
      "gauges-latest.json",
    ) as Record<string, unknown>;
    expect(units).toBeDefined();
    expect(dayOffsetMinutes).toBeDefined();
    const parsed = parseGaugeLatest(old)!;
    expect(parsed.units).toEqual(GAUGE_UNITS_DEFAULT);
    expect(parsed.dayOffsetMinutes).toBe(GAUGE_DAY_OFFSET_DEFAULT);
  });

  it("refuses units off the allowlist and an offset no clock has", () => {
    // Mutation: accept any string as a unit, or any number as an offset → red.
    const raw = readFixture("gauges-latest.json") as Record<string, unknown>;
    expect(
      parseGaugeLatest({ ...raw, units: { level: "cm", flow: "ML/d" } }),
    ).toBeNull();
    expect(parseGaugeLatest({ ...raw, units: { level: "m" } })).toBeNull();
    expect(parseGaugeLatest({ ...raw, dayOffsetMinutes: 2000 })).toBeNull();
    expect(parseGaugeLatest({ ...raw, dayOffsetMinutes: 600.5 })).toBeNull();
  });

  it("builds URLs only for gauge ids", () => {
    // Mutation: build the URL without the id check, or from `GAUGE_PREFIX`
    // whatever the feed it is handed → red.
    expect(gaugeHistoryUrl("https://cdn", GAUGE_PREFIX, "usgs09380000")).toBe(
      `https://cdn/${GAUGE_PREFIX}history/usgs09380000.json`,
    );
    expect(
      gaugeHistoryUrl("https://cdn", GAUGE_PREFIX, "a".repeat(21)),
    ).toBeNull();
    expect(gaugeHistoryUrl("https://cdn", GAUGE_PREFIX, "900001")).toBe(
      `https://cdn/${GAUGE_PREFIX}history/900001.json`,
    );
    expect(
      gaugeHistoryUrl("https://cdn", GAUGE_PREFIX, "../latest"),
    ).toBeNull();
    expect(gaugeHistoryUrl("https://cdn", "master/gauges/other/v1/", "7")).toBe(
      "https://cdn/master/gauges/other/v1/history/7.json",
    );
  });
});

describe("history", () => {
  it("reads a day, and null outside the series or where it has no value", () => {
    // Mutation: an off-by-one in the day index → red.
    expect(levelOnDate(history, "2026-10-01")).toBe(0.91);
    expect(flowOnDate(history, "2026-10-01")).toBe(120.5);
    expect(levelOnDate(history, "2026-10-02")).toBeNull();
    expect(levelOnDate(history, "2026-09-30")).toBeNull();
    expect(levelOnDate(history, "2030-01-01")).toBeNull();
  });
});

describe("a gauge on a trip's date", () => {
  const now = Date.parse("2026-10-30T12:00:00Z");
  const sec = (iso: string) => Date.parse(iso) / 1000;
  const gauge: Gauge = {
    ...latest.gauges[0]!,
    readings: [
      // 23:30 AEST on the 28th, then 00:30 AEST on the 29th.
      [sec("2026-10-28T13:30:00Z"), 1.0, 10],
      [sec("2026-10-28T14:30:00Z"), 2.0, 20],
      [sec("2026-10-29T01:30:00Z"), 4.0, null],
    ],
  };

  it("takes the day from the date's text, so no time zone moves it", () => {
    // Mutation: build the day with `new Date(date).getDate()` → red in a zone west of UTC.
    expect(tripGaugeDay("2026-03-15T00:00:00.000Z")).toBe("2026-03-15");
    expect(tripGaugeDay("2026-03-15")).toBe("2026-03-15");
    expect(tripGaugeDay("soon")).toBeNull();
  });

  it("puts a moment in its feed's day", () => {
    // Mutation: use the UTC day, or ignore the offset → red.
    expect(gaugeDay(sec("2026-10-28T13:59:59Z") * 1000, AEST)).toBe(
      "2026-10-28",
    );
    expect(gaugeDay(sec("2026-10-28T14:00:00Z") * 1000, AEST)).toBe(
      "2026-10-29",
    );
    // UTC-7: the day turns at 07:00 UTC.
    expect(gaugeDay(sec("2026-10-28T06:59:59Z") * 1000, -420)).toBe(
      "2026-10-27",
    );
    expect(gaugeDay(sec("2026-10-28T07:00:00Z") * 1000, -420)).toBe(
      "2026-10-28",
    );
  });

  it("reads history first", () => {
    expect(gaugeReadingOnDay(gauge, history, "2026-10-01", now, AEST)).toEqual({
      level: 0.91,
      flow: 120.5,
    });
  });

  it("falls back to the latest file's mean for a recent day not in history", () => {
    // Mutation: count the 14:30Z reading in the 28th → red.
    expect(gaugeReadingOnDay(gauge, history, "2026-10-28", now, AEST)).toEqual({
      level: 1.0,
      flow: 10,
    });
    expect(gaugeReadingOnDay(gauge, history, "2026-10-29", now, AEST)).toEqual({
      level: 3.0,
      flow: 20,
    });
  });

  it("shows nothing for a day before history, without a value, or in the future", () => {
    // Mutation: fall back to the latest file for an old day → red.
    expect(
      gaugeReadingOnDay(gauge, history, "2020-01-01", now, AEST),
    ).toBeNull();
    expect(
      gaugeReadingOnDay(gauge, history, "2026-10-02", now, AEST),
    ).toBeNull();
    expect(
      gaugeReadingOnDay(gauge, history, "2026-10-31", now, AEST),
    ).toBeNull();
    expect(gaugeReadingOnDay(gauge, null, "2026-10-20", now, AEST)).toBeNull();
  });

  it("puts the trip's reading beside the current one, flow only where the gauge has it", () => {
    const g = latest.gauges[0]!;
    expect(
      tripGaugeLines(
        [{ gauge: g, history }],
        ["2026-10-01T00:00:00.000Z"],
        "trip",
        now,
        latest,
      ),
    ).toEqual([
      "Made Up River at One: 0.91 m and 121 ML/d on this trip, 0.95 m and 130 ML/d now.",
    ]);
    const noFlow = { ...g, hasFlow: false };
    expect(
      tripGaugeLines(
        [{ gauge: noFlow, history }],
        ["2026-10-01"],
        "lastTrip",
        now,
        latest,
      ),
    ).toEqual([
      "Made Up River at One: 0.91 m on your last trip here, 0.95 m now.",
    ]);
  });

  it("reads only the newest past trip, so the label is true", () => {
    // Mutation: fall back to an older trip, or count a planned trip → red.
    const g = { ...latest.gauges[0]!, hasFlow: false };
    const line = (dates: string[]) =>
      tripGaugeLines([{ gauge: g, history }], dates, "lastTrip", now, latest);
    expect(line(["2026-10-01", "2026-12-25", "2026-09-01"])[0]).toContain(
      "0.91 m on your last trip here",
    );
    // The newest past trip, 2 Oct, has no value: nothing older stands in.
    expect(line(["2026-10-01", "2026-10-02"])).toEqual([
      `${gaugeDisplayName(g.name)} has no reading for that date.`,
    ]);
  });

  it("drops flow from a gauge that has none, so no empty value renders", () => {
    // Mutation: remove the hasFlow check in gaugeReadingOnDay → red.
    const g: Gauge = {
      ...latest.gauges[1]!,
      readings: [[Math.floor(now / 1000) - 60, null, 5]],
    };
    expect(gaugeReadingOnDay(g, null, "2026-10-30", now, AEST)).toBeNull();
    expect(
      tripGaugeLines(
        [{ gauge: g, history: null }],
        ["2026-10-30"],
        "trip",
        now,
        latest,
      ),
    ).toEqual([]);
  });

  it("gives a sharee no trip dates", () => {
    // Mutation: return the dates for a sharee → red.
    expect(tripDatesFor(true, ["2026-10-01"])).toEqual(["2026-10-01"]);
    expect(tripDatesFor(false, ["2026-10-01"])).toEqual([]);
  });

  it("is silent for a gauge with no history file, and one plain line when a file had no value", () => {
    const g = latest.gauges[0]!;
    expect(
      tripGaugeLines(
        [{ gauge: g, history: null }],
        ["2020-01-01"],
        "trip",
        now,
        latest,
      ),
    ).toEqual([]);
    expect(
      tripGaugeLines(
        [{ gauge: g, history }],
        ["2026-10-02"],
        "trip",
        now,
        latest,
      ),
    ).toEqual([`${gaugeDisplayName(g.name)} has no reading for that date.`]);
    expect(
      tripGaugeLines([{ gauge: g, history }], [], "lastTrip", now, latest),
    ).toEqual([]);
  });

  it("says when the gauge has no current reading", () => {
    const g = { ...latest.gauges[2]!, readings: [] };
    expect(
      tripGaugeLines(
        [{ gauge: g, history: { ...history, id: g.id } }],
        ["2026-10-01"],
        "trip",
        now,
        latest,
      )[0],
    ).toMatch(/on this trip, no recent reading now\.$/);
  });
});

describe("nearbyGauges", () => {
  it("lists the nearest first and stops at the limit", () => {
    // Mutation: sort farthest first, or ignore the limit → red.
    const near = nearbyGauges(latest.gauges, -33.4, 150.7, 2);
    expect(near.map((n) => n.gauge.id)).toEqual(["900001", "900002"]);
    expect(near[0]!.distanceM).toBeLessThan(near[1]!.distanceM);
  });
});

describe("gaugeSeries", () => {
  it("charts one variable, keeps gaps as null and scales to its own ends", () => {
    // Mutation: read the flow column for level → red.
    const series = gaugeSeries(latest.gauges[0]!.readings, "level");
    expect(series.points.map((p) => p.value)).toEqual([0.9, 0.95, null]);
    expect(series.min).toBe(0.9);
    expect(series.max).toBe(0.95);
    expect(series.points[0]!.x).toBe(latest.gauges[0]!.readings[0]![0] * 1000);
  });

  it("has no scale for a gauge with no values", () => {
    expect(gaugeSeries([], "flow")).toEqual({
      points: [],
      min: null,
      max: null,
    });
  });
});

describe("the gauge panel's words", () => {
  const now = Date.parse("2026-10-30T12:00:00Z");
  const gauge = latest.gauges[0];

  it("tidies BoM's names for reading", () => {
    // Mutation: drop an entry from nameWords or the "@" padding → red.
    expect(gaugeDisplayName("COLO R @ UPPER COLO")).toBe(
      "Colo River at Upper Colo",
    );
    expect(gaugeDisplayName("COOPERS CK @ F'MEDOW")).toBe(
      "Coopers Creek at F'Medow",
    );
    expect(gaugeDisplayName("CK@AVONDALE")).toBe("Creek at Avondale");
    expect(gaugeDisplayName("HUNTER D/S GLENBAWN")).toBe(
      "Hunter downstream of Glenbawn",
    );
    expect(gaugeDisplayName("McKIMMS CORNER")).toBe("McKIMMS Corner");
    expect(gaugeDisplayName("KOWMUNG RIVER AT CEDAR FORD")).toBe(
      "Kowmung River at Cedar Ford",
    );
    // Mutation: drop the stream rule, and these read "Upstream Lake Lyell"
    // and "Upstream of of".
    expect(gaugeDisplayName("COXS RIVER UPSTREAM LAKE LYELL")).toBe(
      "Coxs River upstream of Lake Lyell",
    );
    expect(gaugeDisplayName("HUNTER RIVER DOWN STREAM SADDLERS CREEK")).toBe(
      "Hunter River downstream of Saddlers Creek",
    );
    expect(gaugeDisplayName("NEUBECKS CREEK UPSTREAM OF WALLERAWANG")).toBe(
      "Neubecks Creek upstream of Wallerawang",
    );
    expect(gaugeDisplayName("WOLLONDILLY RIVER @ ROSSI WEIR (SITE NO.2)")).toBe(
      "Wollondilly River at Rossi Weir (Site No.2)",
    );
    expect(
      gaugeDisplayName("MACLEAY RIVER AT D/S GEORGES RIVER JUNCTION"),
    ).toBe("Macleay River downstream of Georges River Junction");
    expect(gaugeDisplayName("FORBES RIVER AT BIRDWOOD(FILLY FLAT)")).toBe(
      "Forbes River at Birdwood (Filly Flat)",
    );
    expect(gaugeDisplayName("Waratah Rivulet at Fire RD 9J")).toBe(
      "Waratah Rivulet at Fire Road 9J",
    );
  });

  // The name is built from the catalogue's words, so none of the clean-up may
  // read them as English: under the pseudo-language every word is rewritten,
  // and "at" must still drop before a stream phrase.
  // Mutation: replace the `filter` in `gaugeDisplayName` with
  // `.replace(/ at ((?:up|down)stream of) /, " $1 ")` on the joined string.
  it("drops the 'at' before a stream phrase whatever language the words are in", () => {
    setLanguageResolver(() => "en-XA");
    try {
      expect(gaugeDisplayName("OAKEY CK AT D/S WEIR")).toBe(
        ["Oakey", t`Creek`, t`downstream of`, "Weir"].join(" "),
      );
      expect(gaugeDisplayName("OAKEY CK AT DOWNSTREAM WEIR")).toBe(
        ["Oakey", t`Creek`, t`downstream`, t`of`, "Weir"].join(" "),
      );
    } finally {
      setLanguageResolver(() => undefined);
    }
  });

  it("reads the newest level and the newest flow each on their own, within 7 days", () => {
    // Mutation: take both from the same (last) row → red.
    const g = (readings: Gauge["readings"]): Gauge => ({ ...gauge, readings });
    const sec = now / 1000;
    expect(latestGaugeReading(g([]), now)).toBeNull();
    expect(latestGaugeReading(g([[sec - 60, null, null]]), now)).toBeNull();
    expect(
      latestGaugeReading(
        g([
          [sec - 7200, 1.2, 9],
          [sec - 3600, 1.3, null],
          [sec - 60, null, 4],
        ]),
        now,
      ),
    ).toEqual({
      level: 1.3,
      levelAt: (sec - 3600) * 1000,
      flow: 4,
      flowAt: (sec - 60) * 1000,
    });
    // A newest row with no level keeps the level from an hour earlier.
    expect(
      latestGaugeReading(
        g([
          [sec - 3600, 1.3, 4],
          [sec - 60, null, 5],
        ]),
        now,
      )?.level,
    ).toBe(1.3);
    expect(latestGaugeReading(g([[sec - 8 * 86400, 1, 1]]), now)).toBeNull();
    // Level missing everywhere, flow present.
    expect(latestGaugeReading(g([[sec - 60, null, 4]]), now)).toEqual({
      level: null,
      levelAt: null,
      flow: 4,
      flowAt: (sec - 60) * 1000,
    });
  });

  // Mutation: always return the one line → the stale level looks fresh.
  it("says one age for values within an hour and each age otherwise", () => {
    const at = (min: number) => now - min * 60_000;
    expect(
      gaugeAges({ level: 1, levelAt: at(50), flow: 2, flowAt: at(10) }, now),
    ).toEqual({ line: "Latest reading 10 min ago", level: null, flow: null });
    expect(
      gaugeAges({ level: 1, levelAt: null, flow: 2, flowAt: at(10) }, now).line,
    ).toBe("Latest reading 10 min ago");
    expect(
      gaugeAges(
        { level: 1, levelAt: at(5 * 1440), flow: 2, flowAt: at(12) },
        now,
      ),
    ).toEqual({ line: null, level: "5 days ago", flow: "12 min ago" });
  });

  it("formats and ages", () => {
    expect(formatGaugeLevel(1.234, GAUGE_UNITS_DEFAULT)).toBe("1.23 m");
    expect(formatGaugeFlow(4.26, GAUGE_UNITS_DEFAULT)).toBe("4.3 ML/d");
    expect(formatGaugeFlow(1234.6, GAUGE_UNITS_DEFAULT)).toBe("1235 ML/d");
    expect(gaugeAgo(now - 45 * 60_000, now)).toBe("45 min ago");
    expect(gaugeAgo(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(gaugeAgo(now - 2 * 86_400_000, now)).toBe("2 days ago");
    expect(gaugeFileNote("2026-10-30T06:00:00Z", now)).toBeNull();
    expect(gaugeFileNote("2026-10-28T12:00:00Z", now)).toBe(
      "Readings last refreshed 2 days ago",
    );
  });

  // Readings, never advice. Mutation: put "safe" in the copy, or in a sentence a function writes whole (`gaugeAges`, `gaugeFileNote`, `tripGaugeLines`) → red.
  it("has no word of advice and no colour scale", () => {
    const words = JSON.stringify([
      GAUGES.copy,
      TRIP_PAGE.copy.gauge,
      tripGaugeLines(
        [{ gauge: latest.gauges[0]!, history }],
        ["2026-10-01", "2026-10-02"],
        "lastTrip",
        Date.parse("2026-10-30T12:00:00Z"),
        latest,
      ),
      // The sentences written whole in the functions, not in `GAUGES.copy`.
      gaugeAges(
        {
          level: 1,
          levelAt: Date.parse("2026-10-30T11:00:00Z"),
          flow: 2,
          flowAt: Date.parse("2026-10-30T11:00:00Z"),
        },
        Date.parse("2026-10-30T12:00:00Z"),
      ).line,
      gaugeFileNote("2026-10-28T12:00:00Z", Date.parse("2026-10-30T12:00:00Z")),
      ...[true, false].map((withCurrent) =>
        tripGaugeLines(
          [
            {
              gauge: withCurrent
                ? latest.gauges[0]!
                : { ...latest.gauges[0]!, readings: [] },
              history,
            },
          ],
          ["2026-10-01"],
          "trip",
          Date.parse("2026-10-30T12:00:00Z"),
          latest,
        ),
      ),
      MAP_OVERLAYS.copy,
      GAUGES.title,
    ]);
    expect(words).not.toMatch(
      /\b(safe\w*|runnable|high\w*|low\w*|danger\w*|flood\w*|rising|falling|normal|good|bad|dry)\b/i,
    );
  });
});

// The licence's notice, on every use. Mutation: shorten the fallback or the
// builder's ATTRIBUTION → red.
describe("the WaterNSW credit", () => {
  const notice = "© State of New South Wales through WaterNSW";

  it("is the licence's notice in the fallback and in the builder", () => {
    expect(GAUGES.copy.credit).toContain(notice);
    const builder = readFileSync(
      join(import.meta.dirname, "../../topo/build_gauges.py"),
      "utf8",
    );
    const attribution = /ATTRIBUTION = \(([^)]*)\)/.exec(builder)?.[1] ?? "";
    expect(attribution.replace(/"\s*"/g, "")).toContain(notice);
  });
});

describe("the Overlays list", () => {
  // Mutation: move gauges above `geoPdfs` in the contract.
  it.each(["web", "gps"] as const)(
    "ends with the gauges, the grid, then the import, on %s",
    (client) => {
      expect(contractSectionKeys(MAP_OVERLAYS, client).slice(-3)).toEqual([
        "gauges",
        "mgaGrid",
        "importFile",
      ]);
    },
  );
});

describe("gaugeStats", () => {
  const gauge = {
    id: "900001",
    name: "MADE UP R @ ONE",
    lat: -33,
    lon: 150,
    hot: false,
    hasFlow: true,
    readings: [],
  };
  const latest = { level: 0.9, levelAt: 1000, flow: 120, flowAt: 1000 };

  // Mutation: span either stat, or drop the pair from STAT_PAIRS.
  it("sets level beside flow, each on half the line", () => {
    expect(gaugeStats(gauge, latest, 2000, GAUGE_UNITS_DEFAULT)).toEqual([
      { label: "Level", value: "0.90 m", span: false },
      { label: "Flow", value: "120 ML/d", span: false },
    ]);
  });

  it("gives a level with no flow beside it the whole line", () => {
    expect(
      gaugeStats(
        { ...gauge, hasFlow: false },
        latest,
        2000,
        GAUGE_UNITS_DEFAULT,
      ),
    ).toEqual([{ label: "Level", value: "0.90 m", span: true }]);
  });

  // Mutation: match the pair on the labels with their ages in them.
  it("keeps the pair when each value says its own age", () => {
    const stale = { ...latest, levelAt: 0, flowAt: 2 * 3_600_000 };
    expect(
      gaugeStats(gauge, stale, 3 * 3_600_000, GAUGE_UNITS_DEFAULT),
    ).toEqual([
      { label: "Level, 3 h ago", value: "0.90 m", span: false },
      { label: "Flow, 1 h ago", value: "120 ML/d", span: false },
    ]);
  });
});

describe("gaugeWeekCharts", () => {
  const gauge = (readings: [number, number | null, number | null][]) => ({
    id: "900001",
    name: "MADE UP R @ ONE",
    lat: -33,
    lon: 150,
    hot: false,
    hasFlow: true,
    readings,
  });
  const latest = { level: 0.9, levelAt: 1000, flow: 120, flowAt: 1000 };
  const charted = (rows: Parameters<typeof gauge>[0]) =>
    gaugeWeekCharts(gauge(rows), latest).map((chart) => chart.charted);

  it("has nothing to draw from no reading or one", () => {
    expect(gaugeWeekCharts(gauge([]), null)).toEqual([]);
    expect(charted([[1, 0.9, 120]])).toEqual([]);
  });

  // Mutation: return only the first chart.
  it("draws the level above the flow", () => {
    expect(
      charted([
        [1, 0.9, 110],
        [2, 0.8, 120],
      ]),
    ).toEqual(["level", "flow"]);
  });

  // Mutation: count rows rather than values.
  it("counts each value's own readings, not rows", () => {
    expect(
      charted([
        [1, 0.9, null],
        [2, null, 120],
      ]),
    ).toEqual([]);
    expect(
      charted([
        [1, null, 110],
        [2, null, 120],
      ]),
    ).toEqual(["flow"]);
  });
});

// A made-up feed in cfs and feet, whose day turns at 07:00 UTC: everything
// that prints or cuts a day reads the file's own say, never NSW's.
describe("a feed that is not New South Wales's", () => {
  const feed = parseGaugeLatest({
    version: 1,
    generatedAt: "2026-10-30T12:00:00Z",
    coldSweptAt: "2026-10-30T12:00:00Z",
    attribution: "Made up",
    units: { level: "ft", flow: "cfs" },
    dayOffsetMinutes: -420,
    gauges: [
      {
        id: "madeup09380000",
        name: "MADE UP R @ FOUR",
        lat: 36.9,
        lon: -111.5,
        hot: true,
        hasFlow: true,
        // 2026-10-29 05:00 UTC is still the 28th at UTC-7.
        readings: [[Date.parse("2026-10-29T05:00:00Z") / 1000, 4.5, 1200]],
      },
    ],
  })!;
  const gauge = feed.gauges[0]!;

  it("prints the file's units, unconverted", () => {
    // Mutation: print "m" or "ML/d" whatever the file says → red.
    const reading = { level: 4.5, levelAt: 1000, flow: 1200, flowAt: 1000 };
    expect(gaugeStats(gauge, reading, 2000, feed.units)).toEqual([
      { label: "Level", value: "4.50 ft", span: false },
      { label: "Flow", value: "1200 cfs", span: false },
    ]);
  });

  it("cuts a day at the file's offset", () => {
    // Mutation: cut at AEST whatever the file says → red.
    const now = Date.parse("2026-10-30T12:00:00Z");
    const on = (day: string) =>
      gaugeReadingOnDay(gauge, null, day, now, feed.dayOffsetMinutes);
    expect(on("2026-10-28")).toEqual({ level: 4.5, flow: 1200 });
    expect(on("2026-10-29")).toBeNull();
    expect(
      tripGaugeLines(
        [{ gauge, history: null }],
        ["2026-10-28"],
        "trip",
        now,
        feed,
      ),
    ).toEqual([
      "Made Up River at Four: 4.50 ft and 1200 cfs on this trip, 4.50 ft and 1200 cfs now.",
    ]);
  });
});

describe("gaugePageUrl", () => {
  // Mutation: drop the `ppbm` id, and the link opens WaterNSW's front page.
  it("names the station on WaterNSW's real-time page", () => {
    expect(gaugePageUrl({ id: "212260" })).toBe(
      "https://realtimedata.waternsw.com.au/water.stm?ppbm=212260&rs&1&rslf_org",
    );
  });

  // Mutation: build the URL for any id, and a gauge of another feed links to
  // a WaterNSW station that is not it.
  it("has no page for a gauge that is not WaterNSW's", () => {
    expect(gaugePageUrl({ id: "madeup09380000" })).toBeNull();
    expect(gaugePageUrl({ id: "a&b" })).toBeNull();
  });
});
