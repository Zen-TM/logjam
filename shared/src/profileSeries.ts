// The pure shape of a profile chart: the series builders, with no component
// and no React Native in sight.
//
// Here rather than in either client because both draw the same two charts of a
// track (Logjam GPS's stats panel, Logjam Web's way page): what each axis
// means, which heights are charted and the words around them are decided once
// and each client only draws.
import { MAP_MEASURE } from "./contracts/mapMeasure.js";
import {
  climbSourceOf,
  GPS_CLIMB_SOURCE,
  SHARPENED_CLIMB_SOURCE,
  TERRARIUM,
} from "./demSources.js";
import type { ElevationProfile } from "./elevation.js";
import { PAIRED_STAT_LABELS } from "./statPairs.js";
import {
  formatDistanceM,
  formatClockMs,
  formatDurationMs,
  formatSpeedMps,
  speedClockMs,
  type SpeedProfile,
  type TrackDetail,
} from "./trackStats.js";
import { REGIONS, WORLD } from "./regions.js";
import { formatDayMonthYear, localDay } from "./dateFormat.js";
import { t } from "./i18n.js";
import { formatHeight } from "./units.js";

export type ProfilePoint = { x: number; value: number | null };

/**
 * What the chart draws. `min`/`max` are the SCALE, not the data's extremes —
 * a speed chart wants a floor of 0 (a stop must read as the bottom of the
 * chart) where an elevation chart scales between its own ends, because a
 * place between 700 and 840 m drawn from sea level is a flat bar.
 */
export type ProfileSeries = {
  points: ProfilePoint[];
  min: number | null;
  max: number | null;
};

/** What a chart scales a series' values over: its own range, however small,
 *  so a river that moved 9 cm in a week still fills the chart. A series of one
 *  value has no range, and a chart must not divide by it. */
export function profileSpan(min: number, max: number): number {
  return max - min || 1;
}

/**
 * The shape of a profile chart on both clients: a line with a faint fill under
 * it, over an axis, `height` tall with `axisHeight` of it under the axis so the
 * axis is not flush with whatever sits below. Each client draws `profilePlot`'s
 * paths at this size.
 */
export const PROFILE_CHART = {
  height: 90,
  axisHeight: 14,
  /** The line, in px on screen. */
  strokeWidth: 2,
  /** The fill under the line: the line's own colour, faint. */
  areaOpacity: 0.22,
  /** The axis, in muted text: recessive, so the line is the one strong thing. */
  axisOpacity: 0.4,
} as const;

/** Units kept clear above the top and below the floor, so a 2-unit stroke at
 *  either extreme is not clipped by the edge or hidden under the axis. */
const PLOT_INSET = 2;

/** A known value placed on the chart: `x` across, `y` down from the top. */
export type ProfilePlotPoint = {
  x: number;
  y: number;
  /** Index into the series' `points`, for a caller marking the same spot. */
  index: number;
  /** The series' own x and value, for the readout. */
  at: number;
  value: number;
};

export type ProfilePlot = {
  points: ProfilePlotPoint[];
  /** The line, as SVG `points`: "x,y x,y …". */
  line: string;
  /** The fill under the line, as an SVG path closed along the axis. */
  area: string;
  /** Where the axis runs: the floor of the plot. */
  plotHeight: number;
};

/**
 * A series placed on a chart `width` units wide and `PROFILE_CHART.height`
 * tall, or null when it has fewer than two known values to join.
 *
 * The scale's `min` sits on the floor, so a speed's stop reads as nothing at
 * all and a height profile's low point touches the axis. A value with no data
 * is skipped, and the line joins the known values either side of it.
 */
export function profilePlot(
  series: ProfileSeries,
  width: number,
): ProfilePlot | null {
  const { points, min, max } = series;
  if (min == null || max == null) return null;
  const plotHeight = PROFILE_CHART.height - PROFILE_CHART.axisHeight;
  const startX = points[0]?.x ?? 0;
  const totalX = (points[points.length - 1]?.x ?? 0) - startX;
  const span = profileSpan(min, max);
  const known: ProfilePlotPoint[] = [];
  points.forEach((point, index) => {
    if (point.value == null) return;
    known.push({
      x: totalX === 0 ? 0 : ((point.x - startX) / totalX) * width,
      y:
        plotHeight -
        PLOT_INSET -
        ((point.value - min) / span) * (plotHeight - 2 * PLOT_INSET),
      index,
      at: point.x,
      value: point.value,
    });
  });
  if (known.length < 2) return null;
  const line = known
    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(" ");
  const firstX = known[0]!.x.toFixed(2);
  const lastX = known[known.length - 1]!.x.toFixed(2);
  return {
    points: known,
    line,
    area: `M${firstX},${plotHeight} L${line.replace(/ /g, " L")} L${lastX},${plotHeight} Z`,
    plotHeight,
  };
}

/** The plotted point nearest `x` across: what a finger or a pointer reads. */
export function nearestPlotPoint(
  points: readonly ProfilePlotPoint[],
  x: number,
): ProfilePlotPoint {
  let nearest = points[0]!;
  for (const point of points) {
    if (Math.abs(point.x - x) < Math.abs(nearest.x - x)) nearest = point;
  }
  return nearest;
}

/** A DEM or GPS height profile over DISTANCE, scaled between its own ends. */
export function elevationSeries(
  profile: ElevationProfile,
  /**
   * The distance the rest of the panel reports, when the caller has one.
   *
   * A DEM profile's own x axis is the length of the line it was sampled along,
   * and that line is built from RAW fix positions — while the headline
   * distance walks position-smoothed ones, because summing raw fix-to-fix hops
   * integrates the error circle as travel. On a real 3.4 km walk the two
   * disagreed by 14%: the chart ran to 4.0 km beside a stat card reading
   * 3.4 km, which reads as one of them being broken.
   *
   * The chart's shape is unaffected — this is a uniform scale, so every
   * feature stays at the same fraction along the track. It only stops the
   * axis contradicting the number printed above it.
   */
  alongDistanceM?: number,
): ProfileSeries {
  const lastM = profile.samples[profile.samples.length - 1]?.distanceM ?? 0;
  const scale =
    alongDistanceM != null && alongDistanceM > 0 && lastM > 0
      ? alongDistanceM / lastM
      : 1;
  return {
    points: profile.samples.map((sample) => ({
      x: sample.distanceM * scale,
      value: sample.elevationM,
    })),
    min: profile.minM,
    max: profile.maxM,
  };
}

/** A height as the charts and their readouts print it: `formatHeight` in `units.ts`. */
export function formatElevationM(elevationM: number): string {
  return formatHeight(elevationM);
}

/** A recorded speed series over TIME, scaled from a standstill up. */
export function speedSeries(profile: SpeedProfile): ProfileSeries {
  return {
    points: profile.samples.map((sample) => ({
      x: sample.atMs,
      value: sample.speedMps,
    })),
    min: 0,
    max: profile.maxMps,
  };
}

/**
 * Reads a wall-clock instant as a time of day in the device's time zone, for
 * a series that starts at `startMs` and ends at `endMs`. A series that runs
 * into another day says which day each time is on, because "12:10 am" on an
 * overnight recording is otherwise before its own start.
 */
export function timeOfDayFormatter(
  startMs: number,
  endMs: number,
): (ms: number) => string {
  const overnight =
    new Date(startMs).toDateString() !== new Date(endMs).toDateString();
  return (ms) =>
    new Date(ms).toLocaleString(undefined, {
      weekday: overnight ? "short" : undefined,
      hour: "numeric",
      minute: "2-digit",
    });
}

/** "Recorded 15 Mar 2026, 9:05 am", in the device's zone. Null with no start
 *  time, as on a file that was not recorded. */
export function recordedLabel(
  startedAt: string | null | undefined,
): string | null {
  const ms = Date.parse(startedAt ?? "");
  if (Number.isNaN(ms)) return null;
  const day = formatDayMonthYear(localDay(new Date(ms)));
  const time = timeOfDayFormatter(ms, ms)(ms);
  return t`Recorded ${day}, ${time}`;
}

/** `recordedLabel` for an account file: only a recording has one, though an
 *  import's points may carry times too. */
export function recordedFileLabel(file: {
  origin?: string | null;
  metadata?: { startedAt?: unknown } | null;
}): string | null {
  const startedAt = file.origin === "track" ? file.metadata?.startedAt : null;
  return typeof startedAt === "string" ? recordedLabel(startedAt) : null;
}

/** Reads a speed sample's `atMs` as the time of day it was. */
export function speedTimeFormatter(
  speed: SpeedProfile,
): (atMs: number) => string {
  const format = timeOfDayFormatter(
    speedClockMs(speed, 0),
    speedClockMs(speed, speed.samples[speed.samples.length - 1]!.atMs),
  );
  return (atMs) => format(speedClockMs(speed, atMs));
}

/**
 * The words around a track's two charts. Each title names BOTH axes: the
 * elevation chart runs on distance and the speed chart on time, and a reader
 * who assumes otherwise reads a plateau as a rest.
 */
export const TRACK_PROFILE_COPY = {
  reading: t`Reading the track…`,
  elevationTitle: t`Elevation vs distance`,
  elevationLabel: t`Elevation profile`,
  speedTitle: t`Speed vs time`,
  speedLabel: t`Speed profile`,
} as const;

/**
 * What a reader is told a height came from, by `CLIMB_SOURCES` id, for the
 * sources no region owns. One per id with `regionHeightsName`: "names every
 * source a climb can be stored from" in profileSeries.test.ts.
 */
const HEIGHT_SOURCE_NAMES: Record<string, string> = {
  [SHARPENED_CLIMB_SOURCE]: t`LiDAR terrain data`,
  [TERRARIUM.id]: t`30 m terrain data`,
  [GPS_CLIMB_SOURCE]: t`GPS heights`,
};

/** A region's own heights, named by the archive's `name`: "NSW 5 m terrain data". */
function regionHeightsName(id: string): string | undefined {
  for (const region of [...REGIONS, WORLD]) {
    const heights = region.terrain.heights;
    if (heights?.id === id) return t`${heights.name} terrain data`;
  }
  return undefined;
}

function nameOfHeightSource(id: string): string {
  return regionHeightsName(id) ?? HEIGHT_SOURCE_NAMES[id] ?? UNNAMED_SOURCE;
}
/** A source this build does not know was written by a newer one. */
const UNNAMED_SOURCE = t`terrain data`;

/** The name of the one climb source a profile was read from, if just one. */
function heightSourceName(sourceIds: readonly string[] | undefined): string {
  const sources = new Set(sourceIds?.map(climbSourceOf));
  return sources.size === 1
    ? nameOfHeightSource([...sources][0]!)
    : UNNAMED_SOURCE;
}

/**
 * The line under a finished recording's stored Ascent and Descent, saying
 * which source they were read from (nothing stored beside them means GPS).
 * They are stored and the chart is read live, so the two can come from
 * different sources; each says its own, in the same words.
 */
export function storedClimbCaption(source: string | null | undefined): string {
  return t`Ascent and descent from ${nameOfHeightSource(source ?? GPS_CLIMB_SOURCE)}`;
}

/**
 * Which heights a track's panel shows, and the line that says where they came
 * from.
 *
 * The DEM is preferred over the track's own GPS altitudes, but only when it
 * answered EVERY sample: one uncovered sample would draw a hole the reader
 * cannot tell from the terrain, so a partial DEM falls back to GPS for the
 * whole panel rather than mixing two surfaces. `dem` is that complete profile
 * or null; `elevation` is what to chart, null when neither source can draw a
 * line, and `note` then says why.
 */
export function trackHeights(
  detail: TrackDetail,
  demProfile: ElevationProfile | null | undefined,
  demLoading: boolean,
): {
  dem: ElevationProfile | null;
  elevation: ElevationProfile | null;
  note: string;
} {
  const complete =
    demProfile != null &&
    demProfile.samples.every((sample) => sample.elevationM != null);
  const dem = complete ? demProfile : null;
  const elevation = dem ?? detail.elevation;
  const note = !elevation
    ? demLoading
      ? MAP_MEASURE.copy.readingTerrain
      : detail.maxAltitudeM == null
        ? t`No heights for this track`
        : t`Not enough height readings to chart`
    : dem?.filledFromGps
      ? t`Terrain data covers part of this track — the rest is from GPS`
      : dem
        ? // Named only when ONE source answered, counting every sharpened
          // area as one (`lidar`), as a stored climb is: a line read from two
          // has no single name, and the credit beside it lists both.
          t`Heights from ${heightSourceName(dem.demSourceIds)}`
        : demProfile
          ? t`Terrain data incomplete — heights from GPS`
          : demLoading
            ? t`Heights from GPS — loading terrain…`
            : t`Heights from GPS — no terrain data here`;
  return { dem, elevation, note };
}

/**
 * A track's figures, in the order both clients list them.
 *
 * What is absent is as deliberate as what is present: a series with no
 * timestamps has no honest duration or pace, so those rows are NOT LISTED
 * rather than listed as zero. Distance and climb need no clock and are always
 * there.
 *
 * Every height comes from the one surface `trackHeights` chose, so the
 * numbers and the chart agree.
 */
export function trackStatRows(
  detail: TrackDetail,
  heights: Pick<ReturnType<typeof trackHeights>, "dem" | "elevation">,
  options: {
    /** Wall-clock elapsed, for a LIVE recording: see `recordedDurationMs`. */
    elapsedMs?: number;
    /**
     * A FINISHED recording's stored climb and descent. Listed instead of this
     * reading, so the track's page, the Saved list, the Stats totals and both
     * clients give one figure for one track. Omitted for a live recording and
     * an import, which have nothing stored.
     */
    storedClimb?: { gainM: number; lossM: number } | null;
  } = {},
): { label: string; value: string }[] {
  const { dem, elevation } = heights;
  const { elapsedMs, storedClimb } = options;
  const timed = detail.movingMs != null;
  const gainM = storedClimb?.gainM ?? (dem ? dem.gainM : detail.elevationGainM);
  const lossM = storedClimb?.lossM ?? (dem ? dem.lossM : detail.elevationLossM);
  const maxM = dem ? dem.maxM : detail.maxAltitudeM;
  const minM = dem ? dem.minM : detail.minAltitudeM;
  const L = PAIRED_STAT_LABELS;

  const rows: { label: string; value: string }[] = [];
  if (timed || elapsedMs != null) {
    rows.push({
      label: L.time,
      value:
        elapsedMs != null
          ? formatClockMs(elapsedMs)
          : formatDurationMs(detail.durationMs),
    });
  }
  rows.push({ label: L.distance, value: formatDistanceM(detail.distanceM) });
  if (detail.movingMs != null && detail.stoppedMs != null) {
    rows.push({ label: L.moving, value: formatDurationMs(detail.movingMs) });
    rows.push({ label: L.stopped, value: formatDurationMs(detail.stoppedMs) });
  }
  rows.push({ label: L.ascent, value: `↑ ${formatHeight(gainM)}` });
  rows.push({ label: L.descent, value: `↓ ${formatHeight(lossM)}` });
  if (timed) {
    // Two speeds, because they answer different questions: the first is "how
    // long did the day take", the second is "how fast do we walk". A trip with
    // a long lunch has a very different pair, and one number hides that.
    rows.push({
      label: L.avgSpeed,
      value: formatSpeedMps(detail.averageSpeedMps),
    });
    rows.push({
      label: L.avgMovingSpeed,
      value: formatSpeedMps(detail.movingSpeedMps),
    });
  }
  // ONE condition for every height, deliberately. A series with a single
  // altitude reading sets a min and a max — the same number twice — which is
  // not a height band and cannot be drawn, so it says nothing at all.
  if (elevation && maxM != null && minM != null) {
    rows.push({ label: L.highPoint, value: formatElevationM(maxM) });
    rows.push({ label: L.lowPoint, value: formatElevationM(minM) });
  }
  return rows;
}
