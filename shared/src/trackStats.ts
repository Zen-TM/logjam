// Track recording pure core. The recorder's native side is a
// dumb pipe: expo-location hands fixes to these functions, accepted points are
// batch-written to SQLite, and stats are recomputed from the stored series.
// Everything with a branch lives here, under vitest, device-free.
//
// PRIVACY: recorded tracks are precise user location history. These helpers
// never log, and callers must keep point data out of logs/telemetry/crash
// reports (root privacy rules; tests: api/src/lib/logger.unit.test.ts,
// mobile/src/sentry/scrubEvent.test.ts).

import { haversineMeters } from "./placeGeo.js";
import { formatDistance, formatSpeed } from "./units.js";
import { GPS_CLIMB_SOURCE, type DemSamples } from "./demSources.js";
import {
  ELEVATION_PROFILE_MAX_SAMPLES,
  buildElevationProfile,
  elevationGainLoss,
  gpsAlongLine,
  lineSegmentOf,
  type ElevationProfile,
  type ElevationSample,
  type GpsFix,
  type GpsHeight,
  type SamplePosition,
} from "./elevation.js";
import type { RoutePoint } from "./routeValidation.js";

/** A fix as delivered by the platform, before acceptance filtering. */
export type CandidateFix = {
  lon: number;
  lat: number;
  /** GPS altitude (ellipsoid-ish, noisy) — null when the fix has none. */
  altitudeM: number | null;
  /** Horizontal accuracy radius — null when the fix has none. */
  accuracyM: number | null;
  /** Fix time, epoch ms. */
  timestampMs: number;
  /**
   * The platform's own velocity and quality channels, recorded but not acted
   * on. Nothing here reads them yet: whether they can separate a wandering
   * fix from real travel is an empirical question, and a field not collected
   * cannot be backfilled. They cost three columns and no extra work because
   * the platform computes them for every fix.
   *
   * `speedMps` is the interesting one. On Android it comes from the GNSS
   * engine's Doppler solution, so it measures velocity INDEPENDENTLY of
   * position differencing — a fix whose reported speed says 1.5 m/s while its
   * displacement implies 3.8 m/s is internally contradictory in a way no
   * position-only test can see.
   *
   * Null means NOT MEASURED — an older row, or a platform that had none for
   * this fix. Never read a null as zero: "the receiver reported no speed" and
   * "the receiver reported standing still" are opposite facts.
   */
  speedMps?: number | null;
  /** Course over ground in degrees clockwise from north, from the receiver. */
  headingDeg?: number | null;
  /** Vertical accuracy, the altitude's counterpart to `accuracyM`. */
  altitudeAccuracyM?: number | null;
};

/**
 * One stored track point. `segment` increments across pause/resume gaps so
 * renderers break the polyline instead of drawing a teleport line.
 *
 * The two suppression fields are the recorder's record of what it REFUSED
 * after this point: `suppressedCount` fixes arrived too close to it to be
 * progress, and the last of them landed `stationaryMs` after it. That is
 * positive evidence of standing still — see `demonstratedStoppedMs`, which is
 * the best evidence of a stop there is once the gap between accepted points is
 * long.
 *
 * Null means NOT MEASURED, never "nothing was suppressed": rows without
 * stationary tracking have null, and an imported series has no field at all.
 */
export type RecordedTrackPoint = CandidateFix & {
  segment: number;
  suppressedCount?: number | null;
  stationaryMs?: number | null;
};

// Fixes worse than this are discarded — a 100 m-radius fix under a place
// wall adds noise distance, not track. 50 m keeps degraded-but-usable fixes
// (deep place GPS is routinely 20–40 m) while dropping cell-tower garbage.
//
// The DEFAULT, not the rule: the recorder passes the user's own limit
// (Settings → Map → Recording), because in a slot 50 m can be the best fix
// available for half an hour and the gate turns that stretch into a gap.
export const MAX_ACCEPTED_ACCURACY_M = 50;

// Floor for the movement gate below. A fix that moved less than this is a
// duplicate, not progress, however good the fix is.
//
// Delivery is unfiltered so refusals are counted (`RecordedTrackPoint.stationaryMs`):
// a fix refused for being too close is positive evidence that the phone was standing still.
//
// test: shared/src/trackStats.test.ts ("counts a long slow gap as stopped time, and keeps it out of moving pace")
export const MIN_POINT_DISTANCE_M = 5;

// Ground-speed ceiling for walking-pace fixes (18 km/h).
//
// A track recorded on a drive in, bus or bike exceeds walking pace continuously.
// If a flat walking ceiling is applied to vehicle travel, every fast fix is
// rejected, leaving `prev` pointing at the last accepted fix so subsequent fixes
// across longer baselines are rejected too.
//
// However, the ceiling cannot simply be raised unconditionally: at 30 m
// accuracy a stationary phone hops ~30 m between samples, which at 3 s is
// 10 m/s, so an unconstrained ceiling lets stationary drift accumulate false
// distance.
//
// What distinguishes vehicle speed from stationary drift is fix precision:
// movement measured between coarse fixes demonstrates nothing, while the same
// movement between precise fixes is real. The ceiling is therefore chosen by
// fix quality: `MAX_VEHICLE_SPEED_MPS` applies only when fixes are precise
// enough (`TRUSTED_SPEED_ACCURACY_M`), while degraded fixes retain this
// walking-pace ceiling.
//
// test: shared/src/trackStats.test.ts (rejectTrackFix drift and plausibility gates)
export const MAX_TRACK_SPEED_MPS = 5;

/** Ceiling for a fix precise enough to demonstrate vehicle speed. 126 km/h
 *  covers any approach drive; the re-acquired fix this gate exists to reject
 *  (500 m between consecutive samples, 50 m/s) is still refused. */
export const MAX_VEHICLE_SPEED_MPS = 35;

/**
 * How precise both fixes must be before the vehicle ceiling applies.
 *
 * A fix with no reported accuracy is NOT trusted with it: unknown precision is
 * not good precision, and the walking ceiling is the safe side of that guess.
 */
export const TRUSTED_SPEED_ACCURACY_M = 10;

// GPS altitude jitters ±5–15 m standing still, and that jitter is a RANDOM
// WALK, not a sawtooth: any per-sample threshold leaks it, because the walk
// eventually wanders past whatever threshold you pick. The series is
// median-smoothed first (below) and only then run through hysteresis at a
// threshold above the smoothed residual.
//
// test: shared/src/trackStats.test.ts (noise rejection (random walk, not sawtooth))
export const ELEVATION_HYSTERESIS_M = 15;

// Odd, centred window for the altitude median. Median (not mean) because it
// passes a monotone climb through untouched while killing spikes.
export const ELEVATION_SMOOTHING_WINDOW = 5;

// Odd, centred window for the lat/lon mean used by DISTANCE only — the stored
// points, the drawn line and the GPX export stay raw. Mean (not median)
// because position error is gaussian. 5 is the corner-cutting compromise: the
// tightest realistic switchback (15 m amplitude, 80 m wavelength) under-reads
// ~8 %, where a window of 9 under-reads ~19 %.
export const DISTANCE_SMOOTHING_WINDOW = 5;

export type FixRejection =
  "invalid" | "inaccurate" | "out-of-order" | "too-close" | "implausible";

/**
 * Gate a platform fix before persisting it. `prev` is the last ACCEPTED point
 * (null at track/segment start — a resumed segment must pass null, or the
 * first fix after the pause is measured against wherever the user was before
 * it). Returns null to accept, else the reason.
 *
 * `maxAccuracyM` is the user's accuracy gate; `0` disables it, which is the
 * setting that lets a deep slot record at all. It does NOT disable the movement
 * or speed gates below — those are what stop a stationary phone's drift being
 * booked as distance walked, and no preference may switch them off (test:
 * shared/src/trackStats.test.ts, "keeps the movement gate whatever the accuracy ceiling is").
 */
export function rejectTrackFix(
  prev: RecordedTrackPoint | null,
  fix: CandidateFix,
  maxAccuracyM: number = MAX_ACCEPTED_ACCURACY_M,
): FixRejection | null {
  if (
    !Number.isFinite(fix.lon) ||
    !Number.isFinite(fix.lat) ||
    !Number.isFinite(fix.timestampMs) ||
    Math.abs(fix.lat) > 90 ||
    Math.abs(fix.lon) > 180
  ) {
    return "invalid";
  }
  if (
    maxAccuracyM > 0 &&
    fix.accuracyM != null &&
    fix.accuracyM > maxAccuracyM
  ) {
    return "inaccurate";
  }
  if (prev) {
    if (fix.timestampMs <= prev.timestampMs) return "out-of-order";
    const moved = haversineMeters(prev.lat, prev.lon, fix.lat, fix.lon);
    // Movement inside the fix's own error circle is drift, not travel. A
    // 30 m-accurate fix wanders 30 m while the phone sits on a rock, and a
    // flat 5 m gate would book every one of those hops as distance walked
    // (test: shared/src/trackStats.test.ts, "scales the movement gate to the fix's own accuracy radius").
    const driftRadiusM = Math.max(
      MIN_POINT_DISTANCE_M,
      fix.accuracyM ?? 0,
      prev.accuracyM ?? 0,
    );
    if (moved < driftRadiusM) return "too-close";
    // dt > 0 is guaranteed by the out-of-order check above.
    const dtSeconds = (fix.timestampMs - prev.timestampMs) / 1000;
    const bothFixesPrecise =
      fix.accuracyM != null &&
      prev.accuracyM != null &&
      fix.accuracyM <= TRUSTED_SPEED_ACCURACY_M &&
      prev.accuracyM <= TRUSTED_SPEED_ACCURACY_M;
    const speedCeilingMps = bothFixesPrecise
      ? MAX_VEHICLE_SPEED_MPS
      : MAX_TRACK_SPEED_MPS;
    if (moved / dtSeconds > speedCeilingMps) return "implausible";
  }
  return null;
}

/**
 * Half-width of a SYMMETRIC window at `index` — it shrinks near the ends
 * rather than running off them. A one-sided window at the edges would drag
 * the first and last values inward and quietly shorten every track by up to a
 * window's worth of distance; symmetric-shrinking leaves the endpoints exactly
 * where they were measured and passes a straight ramp through untouched.
 */
function symmetricHalfWidth(
  index: number,
  length: number,
  window: number,
): number {
  return Math.min((window - 1) >> 1, index, length - 1 - index);
}

export function movingMean(values: number[], window: number): number[] {
  if (window <= 1) return values.slice();
  return values.map((_, index) => {
    const half = symmetricHalfWidth(index, values.length, window);
    let sum = 0;
    for (let i = index - half; i <= index + half; i++) sum += values[i]!;
    return sum / (2 * half + 1);
  });
}

export function movingMedian(values: number[], window: number): number[] {
  if (window <= 1) return values.slice();
  return values.map((_, index) => {
    const half = symmetricHalfWidth(index, values.length, window);
    const slice = values
      .slice(index - half, index + half + 1)
      .sort((a, b) => a - b);
    return slice[half]!;
  });
}

export type TrackStats = {
  distanceM: number;
  /** Recording time: sum of per-segment spans — pauses excluded. */
  durationMs: number;
  elevationGainM: number;
  elevationLossM: number;
  pointCount: number;
};

/**
 * A point of any track series — recorded here, or read out of an imported
 * file. `RecordedTrackPoint` satisfies it; an import that carried no times
 * passes `timestampMs: null` and gets the distance/elevation half of the
 * answer, which is the half that does not need a clock.
 */
export type TrackSeriesPoint = {
  lon: number;
  lat: number;
  altitudeM: number | null;
  /** null = the source carried no time for this point. */
  timestampMs: number | null;
  segment: number;
  /** Horizontal accuracy radius, when the source knows one. */
  accuracyM?: number | null;
  /** See `RecordedTrackPoint` — absent/null on anything but a recording. */
  stationaryMs?: number | null;
};

/**
 * Below this, an interval is time spent STOPPED rather than travelling, unless
 * `isSlowTravel` finds it part of slow, steady going.
 *
 * Read it against the acceptance filter, not on its own: `rejectTrackFix`
 * DROPS a fix that moved less than the drift radius, so standing still does
 * not produce slow points — it produces a long gap between two accepted ones,
 * whose implied speed is tiny. That is what this classifies.
 *
 * On its own that classification is a COIN FLIP over a long interval, because
 * it can only see the interval's average. A 30 s-rate recording where someone
 * walked for 15 s of a 90 s gap averages 0.23 m/s at 5 km/h (booked: stopped,
 * all 90 s) and 0.32 m/s at 7 km/h (booked: moving, none of it) — the same
 * behaviour landing on opposite sides of a threshold. `demonstratedStoppedMs`
 * exists for that: where the recorder counted its own refusals it can say how
 * much of the interval was PROVEN stationary, and this threshold is the
 * fallback for intervals with no such evidence.
 *
 * ponytail: 0.3 m/s (1.1 km/h) is a judgement, not a measurement — faster than
 * a drift-radius hop. A party wading or scrambling IS slower than this, and
 * lowering it for them books a resting phone's drift as travel, so slow going
 * is told apart by its direction instead: see `isSlowTravel`.
 */
export const MOVING_SPEED_THRESHOLD_MPS = 0.3;

/** The slowest pace `isSlowTravel` can still call moving: 72 m an hour. */
const SLOW_SPEED_THRESHOLD_MPS = 0.02;
/** Points looked at each side of an interval to see whether it heads one way. */
const SLOW_WINDOW_POINTS = 3;
/** Least net distance over path length that counts as heading one way. */
const SLOW_STRAIGHTNESS = 0.5;
/** Shorter than this, a long interval among slow ones is a slow step, not a rest. */
const SLOW_REST_MS = 90_000;
/** Ordinary walking: a long interval among steps this fast is a pause at any length. */
const WALKING_SPEED_MPS = 0.9;

/**
 * Whether the interval from point `i - 1` to point `i` of one segment, slower
 * than MOVING_SPEED_THRESHOLD_MPS, is slow travel and not a resting phone's
 * drift: do the points around it keep heading one way?
 *
 * Drift doubles back on itself, so its net distance is a small part of its
 * path. The path is taken as at least MIN_POINT_DISTANCE_M a step, which every
 * recorded step already is: an imported file has no movement gate, and a watch
 * lying still can creep a few centimetres a second dead straight.
 *
 * A rest sits on a straight line too. It shows as one interval far longer than
 * its neighbours, and is left to the ordinary rule.
 *
 * ponytail: the constants were picked on three recorded canyon days. Known
 * limits: zig-zags with legs under about 40 m, and slow going in an imported
 * file with a fix every second, still read mostly as stopped; a rest of up to
 * about four minutes, no more than three times as long as the slow steps
 * around it, reads as moving.
 */
function isSlowTravel(
  segment: readonly TrackSeriesPoint[],
  i: number,
): boolean {
  const first = Math.max(1, i - SLOW_WINDOW_POINTS);
  const last = Math.min(segment.length - 1, i + SLOW_WINDOW_POINTS);
  // Too few steps to tell travel from drift.
  if (last - first < SLOW_WINDOW_POINTS) return false;
  let pathM = 0;
  let ownStepM = 0;
  const neighbourMs: number[] = [];
  const neighbourMps: number[] = [];
  for (let k = first; k <= last; k++) {
    const from = segment[k - 1]!;
    const to = segment[k]!;
    const stepM = haversineMeters(from.lat, from.lon, to.lat, to.lon);
    pathM += Math.max(MIN_POINT_DISTANCE_M, stepM);
    const ms = to.timestampMs! - from.timestampMs!;
    if (k === i) ownStepM = stepM;
    if (k === i || ms <= 0) continue;
    neighbourMs.push(ms);
    neighbourMps.push(stepM / (ms / 1000));
  }
  const middle = (values: number[]) =>
    values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
  const stepMs = segment[i]!.timestampMs! - segment[i - 1]!.timestampMs!;
  // In slow travel the next point is stored just past the drift radius. One
  // well past it, after a proven stop, is a rest and then a quick move.
  const radiusM = Math.max(
    MIN_POINT_DISTANCE_M,
    segment[i - 1]!.accuracyM ?? 0,
    segment[i]!.accuracyM ?? 0,
  );
  const provenStop =
    demonstratedStoppedMs(
      segment[i - 1]!,
      stepMs,
      MOVING_SPEED_THRESHOLD_MPS,
    ) != null;
  if (provenStop && ownStepM > 2 * radiusM) return false;
  if (
    stepMs > middle(neighbourMs) * LONG_INTERVAL_FACTOR &&
    (stepMs >= SLOW_REST_MS || middle(neighbourMps) >= WALKING_SPEED_MPS)
  )
    return false;
  const from = segment[first - 1]!;
  const to = segment[last]!;
  return (
    haversineMeters(from.lat, from.lon, to.lat, to.lon) >=
    pathM * SLOW_STRAIGHTNESS
  );
}

/**
 * Time after `point` that the recorder can DEMONSTRATE was spent standing
 * still, capped at the interval it is being credited against. Null = no
 * evidence either way, so the caller falls back to the interval's average
 * speed.
 *
 * The evidence is `stationaryMs`: the recorder saw fixes keep arriving inside
 * `point`'s drift radius for that long. Staying inside a radius R for a span S
 * bounds the average speed at R/S, and only a bound BELOW `thresholdMps`
 * proves a stop — which is what stops this from booking slow walking as rest.
 * At the finest rate a 5 km/h walker covers 4.2 m in 3 s and is suppressed too,
 * but that suppression only spans one interval, and 5 m over 3 s bounds nothing
 * (1.7 m/s). Evidence has to accumulate for ~17 s at a 5 m radius before it
 * says anything, which is also the shortest stop this can see; in slow travel
 * (`isSlowTravel`) it is ~250 s.
 */
function demonstratedStoppedMs(
  point: TrackSeriesPoint,
  stepMs: number,
  thresholdMps: number,
): number | null {
  const stationaryMs = point.stationaryMs;
  if (stationaryMs == null || stationaryMs <= 0) return null;
  const radiusM = Math.max(MIN_POINT_DISTANCE_M, point.accuracyM ?? 0);
  if (radiusM / (stationaryMs / 1000) >= thresholdMps) return null;
  return Math.min(stationaryMs, stepMs);
}

/**
 * Odd, centred window for the speed series — the CHART's smoothing, never the
 * stats'. Per-interval GPS speed is d/dt of two positions each carrying metres
 * of error, so the unsmoothed series is spiky enough to be unreadable.
 *
 * Moving and stopped time are classified BEFORE this window is applied, from
 * each interval's own speed (and, for a slow one, the points around it):
 * smoothing across the moment someone stops is
 * exactly what would blur the boundary being measured. Note what that speed
 * already is, though — the step between two POSITION-smoothed points
 * (DISTANCE_SMOOTHING_WINDOW), the same steps the distance total is built from,
 * so moving time and distance agree with each other by construction. It also
 * means the classification inherits that smoothing's corner-cutting.
 */
export const SPEED_SMOOTHING_WINDOW = 5;

/**
 * How much longer than the typical interval one has to be before the smoothing
 * window refuses to average across it.
 *
 * The window exists to kill the spikiness of per-interval GPS speed, which is
 * d/dt of two positions each carrying metres of error. That reasoning holds
 * between COMPARABLE samples and fails completely across a rest: a ten-minute
 * gap's speed is not a noisy estimate, it is a very well determined one, and
 * averaging it with the 30-second walking intervals either side pulls the one
 * value on the chart that says "I stopped here" up towards walking pace.
 *
 * So a long interval keeps its own value and acts as a boundary — the same
 * treatment a pause already gets, for the same reason.
 */
export const LONG_INTERVAL_FACTOR = 3;

/**
 * Smooth a segment's speeds, but never across an interval far longer than the
 * rest. Long intervals pass through untouched and split the runs either side.
 */
function smoothSpeedRuns(
  speeds: number[],
  durationsMs: number[],
  stoppedMs: number[],
): number[] {
  if (speeds.length === 0) return [];
  const sorted = durationsMs.slice().sort((a, b) => a - b);
  const longMs = sorted[sorted.length >> 1]! * LONG_INTERVAL_FACTOR;
  const out = new Array<number>(speeds.length);
  let runStart = 0;
  const flushRun = (end: number) => {
    const run = movingMean(speeds.slice(runStart, end), SPEED_SMOOTHING_WINDOW);
    for (let i = 0; i < run.length; i++) out[runStart + i] = run[i]!;
  };
  for (let i = 0; i < speeds.length; i++) {
    // A rest is a boundary whether it is long in absolute terms or merely
    // demonstrated: either way the value either side of it is not noise this
    // window should be averaging across.
    if (durationsMs[i]! < longMs && stoppedMs[i]! <= 0) continue;
    flushRun(i);
    out[i] = speeds[i]!;
    runStart = i + 1;
  }
  flushRun(speeds.length);
  return out;
}

/**
 * One point on the speed series: how fast, how far into the recording.
 *
 * Against TIME, not distance — unlike the elevation profile beside it, and the
 * difference is not cosmetic. A speed series plotted against distance devotes
 * almost no width to the part of the day you stood still (no distance passes
 * while stopped) and stretches the fast sections out, which is exactly
 * backwards: the question a speed profile answers is "when was I moving", and
 * "when" is a clock. Distance-based x also collapses a rest into a single
 * column that reads as a glitch rather than a break.
 */
export type SpeedSample = { atMs: number; speedMps: number };

/**
 * A STEP series, not a line: every interval contributes two samples, one at
 * each end, both at that interval's speed.
 *
 * A speed is a property of a SPAN, and one sample per interval left the
 * renderer interpolating between the midpoints of adjacent spans. A ten-minute
 * rest is a single interval, so it drew as a straight ramp down to one low
 * point and straight back up — a V across ten minutes of chart, which reads as
 * a glitch rather than as the longest thing that happened on the walk. Two
 * samples per interval draw it flat for its whole width, which is what
 * actually happened.
 */

export type SpeedProfile = {
  samples: SpeedSample[];
  /**
   * Where the recording clock meets the wall clock: one anchor per segment,
   * in order. Kept beside the samples rather than on them because `atMs`
   * skips pauses and the samples are thinned, so a time of day interpolated
   * between two samples either side of a pause would be wrong by up to the
   * pause's length. Read it through `speedClockMs`.
   */
  clock: { atMs: number; timestampMs: number }[];
  maxMps: number;
  averageMps: number;
};

/**
 * The wall-clock time (epoch ms) at `atMs` into the recording. Guard: "reads
 * the time of day at a speed sample" in trackStats.test.ts.
 */
export function speedClockMs(profile: SpeedProfile, atMs: number): number {
  let anchor = profile.clock[0]!;
  for (const next of profile.clock) {
    if (next.atMs > atMs) break;
    anchor = next;
  }
  return anchor.timestampMs + (atMs - anchor.atMs);
}

/**
 * Everything derivable from a stored series, in one pass.
 *
 * Time-dependent fields are null when the series carries no timestamps — an
 * imported GPX without `<time>` has a real distance and a real climb, and no
 * honest speed. A caller must render the null as absent, never as zero.
 */
export type TrackDetail = TrackStats & {
  /** Time spent travelling: at walking pace, or slowly but steadily one way. */
  movingMs: number | null;
  /** Recording time that was not moving time. */
  stoppedMs: number | null;
  /** Distance over recording time — the "including stops" number. */
  averageSpeedMps: number | null;
  /** Distance over moving time — the pace actually walked. */
  movingSpeedMps: number | null;
  minAltitudeM: number | null;
  maxAltitudeM: number | null;
  /** Null when no point in the series carried an altitude. */
  elevation: ElevationProfile | null;
  /** Null when the series carries no timestamps. */
  speed: SpeedProfile | null;
};

/**
 * Thin an over-long series to `max` entries, keeping the first and the last.
 *
 * A six-hour recording is thousands of points and a chart is a few hundred
 * pixels; handing the renderer the whole series costs memory and layout for
 * detail below one pixel. Stride sampling (not averaging) because the chart
 * interpolates between whatever it is given.
 */
function decimate<T>(samples: T[], max: number): T[] {
  if (samples.length <= max || max < 2) return samples;
  const out: T[] = [];
  for (let i = 0; i < max; i++) {
    out.push(samples[Math.round((i * (samples.length - 1)) / (max - 1))]!);
  }
  return out;
}

/**
 * Thin the speed series to `max` samples evenly spaced in TIME, each the MEAN
 * speed over its own share of the clock.
 *
 * Not `decimate`: that strides by index, and the speed series is a step — a
 * rest of any length is two samples among hundreds. The stride stepped over
 * one or both, and the chart drew a ramp, or plain walking speed, across the
 * longest stop of the day. Sampling the clock gives a stop the share of the
 * samples it has of the time. Guard: "keeps a long stop flat at zero when the
 * series is thinned" in trackStats.test.ts.
 *
 * A mean, not the speed at one instant: on a long recording each sample stands
 * for dozens of intervals, and picking one of them draws that one's GPS noise
 * as the whole slot — a jagged line whose spikes are aliasing, not walking.
 * Guard: "averages each thinned slot rather than sampling one instant".
 */
function thinSpeedSteps(samples: SpeedSample[], max: number): SpeedSample[] {
  if (samples.length <= max || max < 2) return samples;
  // Area under the series up to each sample, read as the chart reads it:
  // straight lines between samples (flat across a step's two ends).
  const area = [0];
  for (let k = 1; k < samples.length; k++) {
    const a = samples[k - 1]!;
    const b = samples[k]!;
    area.push(
      area[k - 1]! + ((a.speedMps + b.speedMps) / 2) * (b.atMs - a.atMs),
    );
  }
  let cursor = 0;
  // Area up to `atMs`; calls must not go backwards in time.
  const areaAt = (atMs: number): number => {
    while (cursor < samples.length - 2 && samples[cursor + 1]!.atMs <= atMs) {
      cursor++;
    }
    const a = samples[cursor]!;
    const b = samples[cursor + 1]!;
    const dt = Math.max(0, Math.min(atMs, b.atMs) - a.atMs);
    const span = b.atMs - a.atMs;
    const atSpeed =
      span > 0
        ? a.speedMps + ((b.speedMps - a.speedMps) * dt) / span
        : a.speedMps;
    return area[cursor]! + ((a.speedMps + atSpeed) / 2) * dt;
  };
  const startMs = samples[0]!.atMs;
  const endMs = samples[samples.length - 1]!.atMs;
  const totalMs = endMs - startMs;
  const stepMs = totalMs / (max - 1);
  const out: SpeedSample[] = [];
  let fromMs = startMs;
  let fromArea = 0;
  for (let i = 0; i < max; i++) {
    // Multiplied before dividing, so the last sample lands exactly on the end.
    const atMs = startMs + (totalMs * i) / (max - 1);
    const toMs = Math.min(endMs, atMs + stepMs / 2);
    const toArea = areaAt(toMs);
    out.push({
      atMs,
      speedMps: toMs > fromMs ? (toArea - fromArea) / (toMs - fromMs) : 0,
    });
    fromMs = toMs;
    fromArea = toArea;
  }
  return out;
}

/**
 * Compute everything from the stored series (assumed already
 * acceptance-filtered and ordered by timestamp).
 *
 * Distance and duration accumulate within a segment only — the gap across a
 * pause is not walked distance and not recording time. Elevation runs across
 * the WHOLE series (a climb made while paused is still a climb the altitude
 * record shows), through a hysteresis filter so idle jitter below
 * ELEVATION_HYSTERESIS_M never accumulates.
 */
export function computeTrackDetail(
  points: readonly TrackSeriesPoint[],
  options?: {
    /**
     * The recording's own wall-clock length (`recordedDurationMs`), when the
     * caller has one. Imports do not, and pass nothing.
     *
     * Without it, everything here is measured between the FIRST and LAST
     * accepted fix, but a recording's real span is longer at both ends: the
     * wait for a first fix, and the stretch where someone stands still until
     * the Finish tap. If the last fix lands well before Finish, moving and
     * stopped would otherwise fall short of the recording clock.
     *
     * test: shared/src/trackStats.test.ts ("books the time after the last fix as stopped, not as nothing")
     *
     * The remainder is booked as STOPPED, never as moving, and that is a
     * safety property rather than a guess: no distance was recorded across it,
     * so adding it to moving time would divide a real distance by an inflated
     * clock and under-report the pace actually walked. A recorder that died
     * mid-walk reads as a long rest, which is the honest reading of a gap with
     * no positions in it.
     */
    recordedMs?: number | null;
  },
): TrackDetail {
  // One missing timestamp makes the whole series untimed. A part-timed series
  // would report a duration over the timed stretch and a distance over all of
  // it, and divide one by the other to produce a speed for neither.
  const timed =
    points.length > 0 &&
    points.every(
      (point) =>
        point.timestampMs != null && Number.isFinite(point.timestampMs),
    );

  let distanceM = 0;
  let durationMs = 0;
  let movingMs = 0;
  const rawSpeeds: SpeedSample[] = [];
  const clock: SpeedProfile["clock"] = [];
  // Distance along the line at each POINT, for the profiles' x axis. It shares
  // the smoothed positions the distance total is built from, so the chart's
  // last x and the headline distance are the same number.
  const distanceAt: number[] = new Array(points.length).fill(0);

  // Distance walks a position-SMOOTHED copy of each segment: summing raw
  // fix-to-fix hops integrates the error circle as travel, which over-reads a
  // 4.3 km walk as 32 km on 30 m-accurate place fixes. Smoothing is per
  // segment so a pause gap never averages across the two sides of it.
  for (let start = 0; start < points.length; ) {
    let end = start + 1;
    while (
      end < points.length &&
      points[end]!.segment === points[start]!.segment
    ) {
      end++;
    }
    const segment = points.slice(start, end);
    const lats = movingMean(
      segment.map((point) => point.lat),
      DISTANCE_SMOOTHING_WINDOW,
    );
    const lons = movingMean(
      segment.map((point) => point.lon),
      DISTANCE_SMOOTHING_WINDOW,
    );
    const segmentSpeeds: number[] = [];
    const segmentDurations: number[] = [];
    // Both ends of each interval, so the chart can draw it as a step.
    const segmentStarts: number[] = [];
    const segmentEnds: number[] = [];
    // The part of each interval that was PROVEN standing still, so the chart
    // can draw the same answer the stats give rather than a near-zero average.
    const segmentStopped: number[] = [];
    distanceAt[start] = distanceM;
    if (timed) {
      clock.push({ atMs: durationMs, timestampMs: segment[0]!.timestampMs! });
    }
    for (let i = 1; i < segment.length; i++) {
      const stepM = haversineMeters(
        lats[i - 1]!,
        lons[i - 1]!,
        lats[i]!,
        lons[i]!,
      );
      distanceM += stepM;
      distanceAt[start + i] = distanceM;
      if (!timed) continue;
      // An imported file can carry times that go backwards or repeat; a
      // recorded series cannot (the acceptance filter rejects both). Either
      // way a non-positive step contributes no time and no speed rather than
      // a negative duration or a division by zero.
      const stepMs = segment[i]!.timestampMs! - segment[i - 1]!.timestampMs!;
      if (stepMs <= 0) continue;
      const intervalStartMs = durationMs;
      durationMs += stepMs;
      const speedMps = stepM / (stepMs / 1000);
      // Proven-stationary time first, the interval's average speed only where
      // there is nothing to prove it with.
      const thresholdMps =
        speedMps < MOVING_SPEED_THRESHOLD_MPS && isSlowTravel(segment, i)
          ? SLOW_SPEED_THRESHOLD_MPS
          : MOVING_SPEED_THRESHOLD_MPS;
      const demonstrated = demonstratedStoppedMs(
        segment[i - 1]!,
        stepMs,
        thresholdMps,
      );
      let stoppedStepMs = demonstrated ?? 0;
      if (demonstrated != null) {
        movingMs += stepMs - demonstrated;
      } else if (speedMps >= thresholdMps) {
        movingMs += stepMs;
      } else {
        // Classified stopped by its average speed rather than by evidence.
        // There is nothing to locate the stop WITHIN the interval, so the
        // whole of it is the stop — which is exactly what the moving/stopped
        // totals already assert. The chart draws the classification, so the
        // two cannot disagree about the same interval.
        stoppedStepMs = stepMs;
      }
      // The chart's speed for this interval is the pace over the part that was
      // actually travelled. Averaging a 50 m drift across a ten-minute rest
      // reports 0.1 km/h for standing still, which then has to be explained.
      const travelledMs = stepMs - stoppedStepMs;
      segmentSpeeds.push(travelledMs > 0 ? stepM / (travelledMs / 1000) : 0);
      segmentStopped.push(stoppedStepMs);
      segmentDurations.push(stepMs);
      // Elapsed RECORDING time at each end of this interval — the running
      // durationMs, so the series' last x is the recording's own length and a
      // pause contributes no width to it.
      segmentStarts.push(intervalStartMs);
      segmentEnds.push(durationMs);
    }
    // Smoothed per segment, so a pause gap's own long slow interval never
    // averages into the walking on either side of it — and, within a segment,
    // never across a rest either (see LONG_INTERVAL_FACTOR).
    const smoothedSpeeds = smoothSpeedRuns(
      segmentSpeeds,
      segmentDurations,
      segmentStopped,
    );
    for (let i = 0; i < smoothedSpeeds.length; i++) {
      const startMs = segmentStarts[i]!;
      const stoppedMs = segmentStopped[i]!;
      // A proven stop is drawn AT ZERO, for its proven length, at the start of
      // the interval — which is where the evidence puts it: the refused fixes
      // kept arriving until `stationaryMs` after the previous point, and any
      // travel happened after that.
      if (stoppedMs > 0) {
        rawSpeeds.push({ atMs: startMs, speedMps: 0 });
        rawSpeeds.push({ atMs: startMs + stoppedMs, speedMps: 0 });
      }
      if (stoppedMs < segmentDurations[i]!) {
        rawSpeeds.push({
          atMs: startMs + stoppedMs,
          speedMps: smoothedSpeeds[i]!,
        });
        rawSpeeds.push({ atMs: segmentEnds[i]!, speedMps: smoothedSpeeds[i]! });
      }
    }
    start = end;
  }

  // Hysteresis elevation. The accumulator itself is shared with DEM-derived
  // route profiles (elevation.ts) — same algorithm, different threshold: GPS
  // altitude needs a wide one to survive its random walk, a DEM surface does
  // not. The median smoothing below stays here, because it exists to fight
  // that same GPS jitter and a DEM has none to fight.
  //
  // `withAltitude` keeps each smoothed height's own point index, so the
  // profile's x axis is the distance measured AT that height rather than at
  // whatever position shares its place in a compacted array.
  //
  // Smoothing AND gain/loss run PER SEGMENT: a pause gap's altitude jump (drive
  // from 500 m to 1200 m, then resume) is a climb the altitude record shows but
  // not one the party walked, and smoothing across it would also bleed the two
  // sides' heights into the boundary sample. `altitudes` below is the
  // per-segment smoothed values concatenated in point order, so it still lines
  // up with `withAltitude` for the profile chart and min/max.
  // Grouped by CONSECUTIVE RUN of the same `segment`, never by segment number:
  // keying an array on the number would order `altitudes` by segment id while
  // `withAltitude` is in point order, so a series whose segment ids ever arrive
  // out of order would silently pair every height with another point's
  // distance. A run is also the same rule `trackPointsToShape` and
  // `toElevationLine` group by, so all three break a track in one place.
  const withAltitude: number[] = [];
  const segmentAltitudes: number[][] = [];
  let currentSegment: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    if (currentSegment === null || point.segment !== currentSegment) {
      currentSegment = point.segment;
      segmentAltitudes.push([]);
    }
    const altitudeM = point.altitudeM;
    if (altitudeM == null || !Number.isFinite(altitudeM)) continue;
    withAltitude.push(i);
    segmentAltitudes[segmentAltitudes.length - 1]!.push(altitudeM);
  }
  const altitudes: number[] = [];
  let elevationGainM = 0;
  let elevationLossM = 0;
  for (const segAlts of segmentAltitudes) {
    const smoothed =
      segAlts.length > 0
        ? movingMedian(segAlts, ELEVATION_SMOOTHING_WINDOW)
        : [];
    for (const value of smoothed) altitudes.push(value);
    if (smoothed.length < 2) continue;
    const { gainM, lossM } = elevationGainLoss(
      smoothed,
      ELEVATION_HYSTERESIS_M,
    );
    elevationGainM += gainM;
    elevationLossM += lossM;
  }

  let minAltitudeM: number | null = null;
  let maxAltitudeM: number | null = null;
  const elevationSamples: ElevationSample[] = [];
  for (let k = 0; k < altitudes.length; k++) {
    const elevationM = altitudes[k]!;
    if (minAltitudeM == null || elevationM < minAltitudeM)
      minAltitudeM = elevationM;
    if (maxAltitudeM == null || elevationM > maxAltitudeM)
      maxAltitudeM = elevationM;
    elevationSamples.push({
      distanceM: distanceAt[withAltitude[k]!]!,
      elevationM,
    });
  }

  // The caller's clock wins when it is longer than the fixes' own span — see
  // `recordedMs`. Never shorter: a clock that disagrees downwards would have to
  // discard time the fixes themselves demonstrate.
  const recordedMs = options?.recordedMs;
  const totalMs =
    recordedMs != null && Number.isFinite(recordedMs) && recordedMs > durationMs
      ? recordedMs
      : durationMs;
  const stoppedMs = timed ? Math.max(0, totalMs - movingMs) : null;
  // The wait before Finish, drawn. `recordedMs` counts it as stopped time
  // (see above), so a chart that stopped at the last accepted fix ended short
  // of its own x axis and left the longest rest of the day off the picture.
  if (timed && totalMs > durationMs && rawSpeeds.length > 0) {
    rawSpeeds.push({ atMs: durationMs, speedMps: 0 });
    rawSpeeds.push({ atMs: totalMs, speedMps: 0 });
  }
  const speedSamples = thinSpeedSteps(rawSpeeds, ELEVATION_PROFILE_MAX_SAMPLES);
  // The peak of what is DRAWN, because it is the chart's y-scale and nothing
  // else reads it: the full series' peak is a moment the thinned chart has
  // averaged away, and scaling to it left the line short of the top.
  const maxSpeedMps = speedSamples.reduce(
    (max, sample) => Math.max(max, sample.speedMps),
    0,
  );

  return {
    distanceM,
    durationMs: totalMs,
    elevationGainM,
    elevationLossM,
    pointCount: points.length,
    movingMs: timed ? movingMs : null,
    stoppedMs,
    // Speed over a zero span is not 0 m/s, it is unknown — a track with one
    // point must not claim the party stood still.
    averageSpeedMps: timed && totalMs > 0 ? distanceM / (totalMs / 1000) : null,
    movingSpeedMps:
      timed && movingMs > 0 ? distanceM / (movingMs / 1000) : null,
    minAltitudeM,
    maxAltitudeM,
    elevation:
      elevationSamples.length >= 2
        ? {
            samples: decimate(elevationSamples, ELEVATION_PROFILE_MAX_SAMPLES),
            gainM: elevationGainM,
            lossM: elevationLossM,
            minM: minAltitudeM,
            maxM: maxAltitudeM,
          }
        : null,
    speed:
      speedSamples.length >= 2
        ? {
            samples: speedSamples,
            clock,
            maxMps: maxSpeedMps,
            // The series' own mean, which is NOT distance/duration: it weights
            // every SAMPLE equally (each interval on a short series, each
            // instant on a thinned one). The chart's own baseline, and
            // nothing else's.
            averageMps:
              speedSamples.reduce((sum, s) => sum + s.speedMps, 0) /
              speedSamples.length,
          }
        : null,
  };
}

/**
 * The four cached columns, for the recorder's write path.
 *
 * A thin pick over `computeTrackDetail` — the stats a track ROW stores. The
 * rest of the detail is derived on demand when something wants to show it, so
 * a new stat never means a migration.
 */
export function computeTrackStats(
  points: readonly TrackSeriesPoint[],
): TrackStats {
  const detail = computeTrackDetail(points);
  return {
    distanceM: detail.distanceM,
    durationMs: detail.durationMs,
    elevationGainM: detail.elevationGainM,
    elevationLossM: detail.elevationLossM,
    pointCount: detail.pointCount,
  };
}

/**
 * Elapsed recording time for a LIVE or finished recording, from the wall
 * clock rather than from the fix series.
 *
 * The point-derived `durationMs` in TrackStats stops at the last accepted fix,
 * so the twenty minutes between the last fix and the Finish tap — derigging,
 * eating, waiting — vanish from the saved track, and the on-screen clock
 * freezes whenever the user stands still. Pauses are excluded by accumulating
 * them explicitly at the pause/resume taps, which is also the only way a pause
 * that began after the last fix is counted at all.
 *
 * Returns 0 rather than a negative span if the device clock is wound back
 * mid-recording.
 */
export function recordedDurationMs(input: {
  startedAtMs: number;
  /** Finish time, or null while still recording/paused. */
  endedAtMs: number | null;
  /** Total time already spent paused, summed at each resume. */
  pausedMs: number;
  /** Start of the pause currently in progress, else null. */
  pausedAtMs: number | null;
  /** Now, injected so this stays pure and testable. */
  nowMs: number;
}): number {
  const { startedAtMs, endedAtMs, pausedMs, pausedAtMs, nowMs } = input;
  const until = endedAtMs ?? nowMs;
  const openPauseMs = pausedAtMs == null ? 0 : Math.max(0, until - pausedAtMs);
  return Math.max(0, until - startedAtMs - pausedMs - openPauseMs);
}

/**
 * Initial great-circle bearing from (lat1,lon1) to (lat2,lon2), degrees
 * clockwise from true north in [0, 360). Navigate-to-point readout.
 */
export function initialBearingDegrees(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lon2 - lon1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** "N", "NE", … for a bearing in degrees. */
export function compassPointFor(bearingDeg: number): string {
  const points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return points[Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8];
}

/** Human distance in the display units: `formatDistance` in `units.ts`. */
export function formatDistanceM(distanceM: number): string {
  return formatDistance(distanceM);
}

/** "3.4 km/h" as ["3.4", " km/h"]: a figure and its unit, for a display that
 *  sets them in two sizes. No unit leaves the second empty. */
export function splitUnit(text: string): [string, string] {
  const at = text.indexOf(" ");
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at)];
}

/** Human speed in the display units: `formatSpeed` in `units.ts`. */
export function formatSpeedMps(speedMps: number | null): string {
  return formatSpeed(speedMps);
}

/**
 * A running clock: "0:07", "12:03", "1:02:03". A recording's first minute reads
 * as seconds, not "0 min", so a clock that is running can be seen to run.
 */
export function formatClockMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "—";
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Human duration: "47 min", "3 h 12 min". */
export function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "—";
  const totalMinutes = Math.floor(durationMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`;
}

/**
 * A recorded track's own GPS heights as the source under every DEM: they fill
 * the samples no DEM could answer, so a track that strays past a saved area
 * keeps the DEM for the part inside it.
 *
 * `gps` is every fix's smoothed height by distance along the line
 * (`gpsAlongLine`). A profile no DEM answered anywhere, one with nothing to
 * fill, or a track with no heights comes back untouched.
 *
 * - CLIMB (`climbSeries`): a step with a filled sample at either end is
 *   walked through EVERY fix between the two, in GPS throughout, the way
 *   `sampleDem` measures any seam in one source. So the offset between GPS
 *   and the DEM is never counted, and a rise and fall between two samples
 *   is. GPS is first held still until it has moved `ELEVATION_HYSTERESIS_M`:
 *   the profile is summed at the DEM's finer threshold, which GPS wander
 *   would leak through.
 * - CHART (`heights`): a filled stretch is GPS shifted to meet the DEM at
 *   both ends. The shift is the offset measured at the DEM sample either
 *   side, ramped from one to the other along the stretch, so GPS drift
 *   across it shows as no step at either join.
 *
 * Each segment of the line is filled on its own, from its own fixes and its
 * own DEM samples, and the climb series carries on level from one to the
 * next: a pause gap was not walked, the same rule `computeTrackDetail` and
 * `sampleDem` keep. A segment with no GPS heights stays unfilled.
 */
export function fillDemFromGps(
  dem: DemSamples,
  positions: readonly SamplePosition[],
  gps: readonly GpsHeight[],
): DemSamples {
  if (
    gps.length === 0 ||
    dem.heights.every((height) => height == null) ||
    dem.heights.every((height) => height != null)
  )
    return dem;

  const out = {
    heights: [] as (number | null)[],
    levelled: [] as (number | null)[],
    climbSeries: [] as number[],
    sourceIds: [] as (string | null)[],
    climbMethod: dem.climbMethod,
  };
  let level: number | null = null; // where the climb series has got to
  for (let start = 0, end = 0; start < positions.length; start = end) {
    const segment = lineSegmentOf(positions[start]!);
    while (end < positions.length && lineSegmentOf(positions[end]!) === segment)
      end++;
    const part = fillSegmentFromGps(
      {
        heights: dem.heights.slice(start, end),
        levelled: dem.levelled.slice(start, end),
        sourceIds: dem.sourceIds.slice(start, end),
      },
      positions.slice(start, end),
      gps.filter((fix) => lineSegmentOf(fix) === segment),
    );
    const first = part.climbSeries[0];
    const shift = level != null && first != null ? level - first : 0;
    out.heights.push(...part.heights);
    out.sourceIds.push(...part.sourceIds);
    for (const value of part.levelled)
      out.levelled.push(value == null ? null : value + shift);
    for (const value of part.climbSeries) out.climbSeries.push(value + shift);
    level = out.climbSeries[out.climbSeries.length - 1] ?? level;
  }
  return out;
}

/** `fillDemFromGps` for one segment: its samples, and its fixes only. */
function fillSegmentFromGps(
  dem: DemSamples,
  positions: readonly SamplePosition[],
  gps: readonly GpsHeight[],
): DemSamples & { climbSeries: number[] } {
  const isFill = (i: number) => i >= 0 && dem.heights[i] === null;
  if (gps.length === 0 || dem.heights.every((height) => height != null))
    return {
      ...dem,
      climbSeries: dem.levelled.filter(
        (value): value is number => value != null,
      ),
    };

  const held: number[] = [];
  for (const { heightM } of gps) {
    const hold = held[held.length - 1];
    held.push(
      hold == null || Math.abs(heightM - hold) >= ELEVATION_HYSTERESIS_M
        ? heightM
        : hold,
    );
  }

  // GPS at each sample: between the two fixes either side of it.
  const gpsAt: number[] = [];
  let fix = 0;
  for (const { distanceM } of positions) {
    while (fix < gps.length - 2 && gps[fix + 1]!.distanceM < distanceM) fix++;
    const a = gps[fix]!;
    const b = gps[fix + 1] ?? a;
    const span = b.distanceM - a.distanceM;
    const t = span === 0 ? 0 : (distanceM - a.distanceM) / span;
    gpsAt.push(
      a.heightM + (b.heightM - a.heightM) * Math.min(1, Math.max(0, t)),
    );
  }

  const heights = dem.heights.slice();
  for (let start = 0; start < heights.length; start++) {
    if (!isFill(start)) continue;
    let end = start;
    while (end + 1 < heights.length && isFill(end + 1)) end++;
    const offsetAt = (i: number) =>
      dem.heights[i] == null ? null : dem.heights[i]! - gpsAt[i]!;
    const before = offsetAt(start - 1);
    const after = offsetAt(end + 1);
    const fromM = positions[Math.max(0, start - 1)]!.distanceM;
    const spanM =
      positions[Math.min(heights.length - 1, end + 1)]!.distanceM - fromM;
    for (let i = start; i <= end; i++) {
      const t = spanM === 0 ? 0 : (positions[i]!.distanceM - fromM) / spanM;
      const offset =
        before != null && after != null
          ? before + (after - before) * t
          : (before ?? after ?? 0);
      heights[i] = gpsAt[i]! + offset;
    }
    start = end;
  }

  // The held GPS height at a distance: the last fix at or before it.
  let reached = 0;
  const heldAt = (distanceM: number) => {
    while (reached < gps.length - 1 && gps[reached + 1]!.distanceM <= distanceM)
      reached++;
    return held[reached]!;
  };
  let level = heights[0]!;
  const levelled: number[] = [level];
  const climbSeries: number[] = [level];
  for (let i = 1; i < heights.length; i++) {
    if (!isFill(i) && !isFill(i - 1)) {
      level += dem.levelled[i]! - dem.levelled[i - 1]!;
    } else {
      const from = heldAt(positions[i - 1]!.distanceM);
      const first = reached + 1;
      const to = heldAt(positions[i]!.distanceM);
      for (let k = first; k <= reached; k++)
        climbSeries.push(level + held[k]! - from);
      level += to - from;
    }
    levelled.push(level);
    climbSeries.push(level);
  }

  return {
    heights,
    levelled,
    climbSeries,
    sourceIds: dem.sourceIds.map((id, i) =>
      isFill(i) ? GPS_CLIMB_SOURCE : (id ?? null),
    ),
  };
}

/**
 * A recorded track's profile: the DEM where it answers, the track's own GPS
 * heights where it does not. `gpsFixes` is parallel to `segments`; without it
 * this is `buildElevationProfile`.
 */
export function buildTrackElevationProfile(
  segments: readonly (readonly RoutePoint[])[],
  gpsFixes: readonly (readonly GpsFix[])[] | null | undefined,
  positions: readonly SamplePosition[],
  dem: DemSamples,
): ElevationProfile {
  return buildElevationProfile(
    positions,
    gpsFixes
      ? fillDemFromGps(dem, positions, gpsAlongLine(segments, gpsFixes))
      : dem,
  );
}
