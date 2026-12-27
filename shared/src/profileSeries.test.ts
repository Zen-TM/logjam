// The elevation chart's x axis has to agree with the distance printed above it.
//
// A DEM profile measures the line it was sampled along, built from RAW fix
// positions; the headline distance walks position-smoothed ones, because
// summing raw fix-to-fix hops integrates the error circle as travel. On a real
// 3.4 km walk that gap was 14%, and the chart ran to 4.0 km beside a stat card
// reading 3.4 — which reads as one of them being broken.
import { describe, expect, it, vi } from "vitest";
import { CLIMB_SOURCES } from "./demSources.js";
import type { ElevationProfile } from "./elevation.js";
import type { TrackDetail } from "./trackStats.js";

import {
  recordedFileLabel,
  recordedLabel,
  nearestPlotPoint,
  PROFILE_CHART,
  profilePlot,
  profileSpan,
  elevationSeries,
  storedClimbCaption,
  speedSeries,
  timeOfDayFormatter,
  trackHeights,
  trackStatRows,
} from "./profileSeries.js";

const profile: ElevationProfile = {
  samples: [
    { distanceM: 0, elevationM: 10 },
    { distanceM: 2000, elevationM: 40 },
    { distanceM: 4000, elevationM: 20 },
  ],
  gainM: 30,
  lossM: 20,
  minM: 10,
  maxM: 40,
};

describe("elevationSeries", () => {
  it("ends at the distance the rest of the panel reports", () => {
    const series = elevationSeries(profile, 3400);
    expect(series.points[series.points.length - 1]!.x).toBe(3400);
    expect(series.points[0]!.x).toBe(0);
  });

  it("scales uniformly, so every feature stays where it was along the track", () => {
    const series = elevationSeries(profile, 3400);
    // The midpoint sample was halfway along; it still is.
    expect(series.points[1]!.x).toBe(1700);
    // Heights are untouched — only the axis was wrong.
    expect(series.points.map((p) => p.value)).toEqual([10, 40, 20]);
    expect(series.min).toBe(10);
    expect(series.max).toBe(40);
  });

  it("leaves the profile's own axis alone when given no distance", () => {
    // Routes have no measured-distance counterpart to reconcile with.
    expect(elevationSeries(profile).points[2]!.x).toBe(4000);
  });

  it("does not divide by zero on a degenerate profile", () => {
    const flat: ElevationProfile = {
      ...profile,
      samples: [{ distanceM: 0, elevationM: 5 }],
    };
    expect(elevationSeries(flat, 3400).points[0]!.x).toBe(0);
  });
});

// Red when the day is dropped from an overnight series, or added to a
// same-day one.
describe("timeOfDayFormatter", () => {
  // Local-time constructors, so the test holds in any time zone.
  const evening = new Date(2026, 5, 3, 23, 50).getTime();
  const nextEvening = new Date(2026, 5, 4, 23, 50).getTime();
  const afterMidnight = new Date(2026, 5, 4, 0, 10).getTime();

  it("is the bare time of day when the series stays within one day", () => {
    const format = timeOfDayFormatter(evening - 3_600_000, evening);
    expect(format(evening)).toBe(format(nextEvening));
    expect(format(evening)).not.toBe(format(evening + 60_000));
  });

  it("names the day when the series crosses midnight", () => {
    const format = timeOfDayFormatter(evening, afterMidnight);
    expect(format(evening)).not.toBe(format(nextEvening));
  });
});

describe("trackHeights", () => {
  const gps: ElevationProfile = { ...profile, minM: 12, maxM: 38 };
  const detail = {
    elevation: gps,
    maxAltitudeM: 38,
    minAltitudeM: 12,
  } as TrackDetail;

  it("charts the terrain when it answered the whole line", () => {
    const heights = trackHeights(detail, profile, false);
    expect(heights.elevation).toBe(profile);
    expect(heights.dem).toBe(profile);
    expect(heights.note).toBe("Heights from terrain data");
  });

  it("falls back to GPS for the whole panel when one sample is uncovered", () => {
    const holed: ElevationProfile = {
      ...profile,
      samples: [
        profile.samples[0]!,
        { distanceM: 2000, elevationM: null },
        profile.samples[2]!,
      ],
    };
    const heights = trackHeights(detail, holed, false);
    expect(heights.elevation).toBe(gps);
    expect(heights.dem).toBeNull();
    expect(heights.note).toBe("Terrain data incomplete — heights from GPS");
  });

  it("says GPS is a stand-in while the terrain loads, and when it never comes", () => {
    expect(trackHeights(detail, null, true).note).toBe(
      "Heights from GPS — loading terrain…",
    );
    expect(trackHeights(detail, null, false).note).toBe(
      "Heights from GPS — no terrain data here",
    );
  });

  it("says why there is no chart when neither source has a line", () => {
    const bare = { ...detail, elevation: null } as TrackDetail;
    expect(trackHeights(bare, null, true)).toMatchObject({
      elevation: null,
      note: "Reading the terrain…",
    });
    expect(trackHeights(bare, null, false).note).toBe(
      "Not enough height readings to chart",
    );
    expect(
      trackHeights({ ...bare, maxAltitudeM: null }, null, false).note,
    ).toBe("No heights for this track");
  });
});

describe("trackStatRows", () => {
  const timed = {
    distanceM: 3400,
    durationMs: 3_600_000,
    movingMs: 3_000_000,
    stoppedMs: 600_000,
    averageSpeedMps: 1,
    movingSpeedMps: 1.2,
    elevationGainM: 26,
    elevationLossM: 0,
    maxAltitudeM: 38,
    minAltitudeM: 12,
    elevation: { ...profile, minM: 12, maxM: 38 },
  } as TrackDetail;
  const labels = (detail: TrackDetail, dem: ElevationProfile | null = null) =>
    trackStatRows(detail, trackHeights(detail, dem, false)).map(
      (row) => row.label,
    );

  it("lists a timed track's figures in the panel's order", () => {
    expect(labels(timed)).toEqual([
      "Time",
      "Distance",
      "Moving",
      "Stopped",
      "Ascent",
      "Descent",
      "Avg speed",
      "Avg moving speed",
      "High point",
      "Low point",
    ]);
  });

  it("lists no clock figure for a track without times", () => {
    const untimed = {
      ...timed,
      movingMs: null,
      stoppedMs: null,
      averageSpeedMps: null,
      movingSpeedMps: null,
    } as TrackDetail;
    expect(labels(untimed)).toEqual([
      "Distance",
      "Ascent",
      "Descent",
      "High point",
      "Low point",
    ]);
  });

  it("reads a live recording's time as a clock, a finished one's in words", () => {
    const time = (options?: { elapsedMs: number }) =>
      trackStatRows(timed, trackHeights(timed, null, false), options)[0]?.value;
    expect(time({ elapsedMs: 42_000 })).toBe("0:42");
    expect(time()).toBe("1 h 0 min");
  });

  it("takes every height from the terrain when the chart does", () => {
    const rows = trackStatRows(timed, trackHeights(timed, profile, false));
    const value = (label: string) =>
      rows.find((row) => row.label === label)?.value;
    expect(value("Ascent")).toBe("↑ 30 m");
    expect(value("Descent")).toBe("↓ 20 m");
    expect(value("High point")).toBe("40 m");
    expect(value("Low point")).toBe("10 m");
  });

  it("lists no height band for a track with nothing to chart", () => {
    // A lone altitude reading sets a min and a max and cannot be drawn.
    expect(labels({ ...timed, elevation: null })).not.toContain("High point");
  });
});

describe("storedClimbCaption", () => {
  // Mutation: delete an entry of `HEIGHT_SOURCE_NAMES`, or make `regionHeightsName` return nothing.
  it("names every source a climb can be stored from", () => {
    const captions = CLIMB_SOURCES.map(storedClimbCaption);
    expect(new Set(captions).size).toBe(CLIMB_SOURCES.length);
    for (const caption of captions) {
      expect(caption).not.toBe("Ascent and descent from terrain data");
    }
  });

  it("takes a climb with no source beside it as GPS", () => {
    expect(storedClimbCaption(undefined)).toBe(
      "Ascent and descent from GPS heights",
    );
  });

  it("names the chart's source in the same words when one source answered", () => {
    const detail = { elevation: profile, maxAltitudeM: 40 } as TrackDetail;
    const fine = { ...profile, demSourceIds: ["nsw-5m"] };
    expect(trackHeights(detail, fine, false).note).toBe(
      "Heights from NSW 5 m terrain data",
    );
    expect(storedClimbCaption("nsw-5m")).toBe(
      "Ascent and descent from NSW 5 m terrain data",
    );
    const mixed = { ...profile, demSourceIds: ["nsw-5m", "terrarium"] };
    expect(trackHeights(detail, mixed, false).note).toBe(
      "Heights from terrain data",
    );
  });

  // Mutation: name only NSW's heights (a table with its id), and a region's
  // own heights read "terrain data" beside its stored climb's name; or stop
  // reading the archive's `name`; or leave `WORLD` out of the lookup in
  // `regionHeightsName`, and the world's archive is nameless.
  it("names each region's own heights by the archive's name", async () => {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    expect(storedClimbCaption("simnz-heights")).toBe(
      "Ascent and descent from terrain data",
    );
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    try {
      const two = await import("./profileSeries.js");
      expect(two.storedClimbCaption("nsw-5m")).toBe(
        "Ascent and descent from NSW 5 m terrain data",
      );
      expect(two.storedClimbCaption("simnz-heights")).toBe(
        "Ascent and descent from New Zealand (simulated) terrain data",
      );
      const sources = await import("./demSources.js");
      expect(two.storedClimbCaption("simworld-heights")).toBe(
        "Ascent and descent from the world (simulated) terrain data",
      );
      // Every source a climb can be stored from under the flag, the
      // Terrarium tiles beside the world's archive, still has its own name.
      const captions = sources.CLIMB_SOURCES.map(two.storedClimbCaption);
      expect(new Set(captions).size).toBe(sources.CLIMB_SOURCES.length);
      expect(captions).not.toContain("Ascent and descent from terrain data");
    } finally {
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  });

  // Mutation: look the chart's name up by the source id itself, and a line
  // read inside a sharpened area (`lidar-<job id>`) is "terrain data" while
  // its stored climb says "LiDAR terrain data".
  it("names a sharpened area's heights as its stored climb does", () => {
    const detail = { elevation: profile, maxAltitudeM: 40 } as TrackDetail;
    for (const demSourceIds of [["lidar-x"], ["lidar-x", "lidar-y"]])
      expect(
        trackHeights(detail, { ...profile, demSourceIds }, false).note,
        demSourceIds.join(),
      ).toBe("Heights from LiDAR terrain data");
    expect(storedClimbCaption("lidar")).toBe(
      "Ascent and descent from LiDAR terrain data",
    );
  });
});

describe("profilePlot", () => {
  const plotHeight = PROFILE_CHART.height - PROFILE_CHART.axisHeight;
  const speed = speedSeries({
    samples: [
      { atMs: 0, speedMps: 0 },
      { atMs: 1000, speedMps: 2 },
      { atMs: 2000, speedMps: 1 },
    ],
    clock: [{ atMs: 0, timestampMs: 0 }],
    maxMps: 2,
    averageMps: 1,
  });

  // Mutation: lift the floor (as Logjam GPS's columns once did), and a stop
  // draws as a slow walk; or scale to anything but max, and the peak falls
  // short of the top.
  it("puts a speed's zero on the floor and its peak at the top", () => {
    const plot = profilePlot(speed, 300)!;
    expect(plot.plotHeight).toBe(plotHeight);
    // The 2-unit inset keeps a 2-unit stroke clear of the axis and the edge.
    expect(plot.points[0]!.y).toBe(plotHeight - 2);
    expect(plot.points[1]!.y).toBe(2);
    expect(plot.points.map((p) => p.x)).toEqual([0, 150, 300]);
  });

  // Mutation: draw a gap at zero, and a missing reading reads as a stop.
  it("skips a gap and joins the readings either side of it", () => {
    const plot = profilePlot(
      {
        points: [
          { x: 0, value: 1 },
          { x: 1, value: null },
          { x: 2, value: 3 },
        ],
        min: 1,
        max: 3,
      },
      100,
    )!;
    expect(plot.points.map((p) => p.index)).toEqual([0, 2]);
    expect(plot.line).toBe(`0.00,${plotHeight - 2}.00 100.00,2.00`);
    expect(plot.area).toBe(
      `M0.00,${plotHeight} L0.00,${plotHeight - 2}.00 L100.00,2.00 L100.00,${plotHeight} Z`,
    );
  });

  // Mutation: close the fill at 0 and the full width, and a gauge's missing
  // first and last readings draw as filled ramps under no line.
  it("fills only under the readings, not past either end of them", () => {
    const plot = profilePlot(
      {
        points: [
          { x: 0, value: null },
          { x: 1, value: 1 },
          { x: 2, value: 3 },
          { x: 3, value: null },
        ],
        min: 1,
        max: 3,
      },
      90,
    )!;
    expect(plot.area).toBe(
      `M30.00,${plotHeight} L30.00,${plotHeight - 2}.00 L60.00,2.00 L60.00,${plotHeight} Z`,
    );
  });

  // Mutation: drop the start offset, and a gauge's week (x in epoch ms) packs
  // into a sliver; or shift `at` with it, and a scrub reads a 1970 time.
  it("spans a series that starts past zero across the width, reading its own x", () => {
    const plot = profilePlot(
      {
        points: [
          { x: 5000, value: 1 },
          { x: 9000, value: 2 },
        ],
        min: 1,
        max: 2,
      },
      100,
    )!;
    expect(plot.points.map((p) => p.x)).toEqual([0, 100]);
    expect(plot.points.map((p) => p.at)).toEqual([5000, 9000]);
  });

  // Mutation: divide by max - min, and a flat series plots NaN.
  it("draws a flat series as a line on the floor", () => {
    const plot = profilePlot(
      {
        points: [
          { x: 0, value: 0.5 },
          { x: 1, value: 0.5 },
        ],
        min: 0.5,
        max: 0.5,
      },
      100,
    )!;
    expect(plot.points.every((p) => p.y === plotHeight - 2)).toBe(true);
  });

  it("has nothing to draw with fewer than two readings", () => {
    const one = { points: [{ x: 0, value: 1 }], min: 1, max: 1 };
    expect(profilePlot(one, 100)).toBeNull();
    expect(profilePlot({ points: [], min: null, max: null }, 100)).toBeNull();
  });

  it("reads the point nearest a finger or a pointer", () => {
    const plot = profilePlot(speed, 300)!;
    expect(nearestPlotPoint(plot.points, 70).index).toBe(0);
    expect(nearestPlotPoint(plot.points, 80).index).toBe(1);
    expect(nearestPlotPoint(plot.points, 999).index).toBe(2);
  });
});

describe("profileSpan", () => {
  // Mutation: floor it at 1, and a gauge that moved 9 cm draws as a flat bar.
  it("is the series' own range, however small", () => {
    expect(profileSpan(0.463, 0.551)).toBeCloseTo(0.088);
  });

  it("is never zero, so a chart of one value can divide by it", () => {
    expect(profileSpan(0.5, 0.5)).toBe(1);
  });
});

describe("recordedLabel", () => {
  // Mutation: format the day only, or return text for a missing start.
  it("says the day and start time, and nothing with no start", () => {
    // Built from local parts, so the answer does not depend on the zone.
    const at = new Date(2026, 2, 15, 9, 5).toISOString();
    expect(recordedLabel(at)).toMatch(/^Recorded 15 Mar 2026, 9:05/);
    expect(recordedLabel(undefined)).toBeNull();
    expect(recordedLabel("not a time")).toBeNull();
  });
});

describe("recordedFileLabel", () => {
  // Mutation: drop the origin check, and an import claims to be recorded.
  it("dates a recording and nothing else", () => {
    const metadata = { startedAt: new Date(2026, 2, 15, 9, 5).toISOString() };
    expect(recordedFileLabel({ origin: "track", metadata })).toMatch(
      /^Recorded 15 Mar 2026/,
    );
    expect(recordedFileLabel({ origin: "import", metadata })).toBeNull();
    expect(recordedFileLabel({ origin: null, metadata: {} })).toBeNull();
  });
});
