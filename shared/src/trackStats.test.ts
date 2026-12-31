import { describe, expect, it } from "vitest";

import { ELEVATION_PROFILE_MAX_SAMPLES } from "./elevation.js";
import {
  ELEVATION_HYSTERESIS_M,
  MAX_ACCEPTED_ACCURACY_M,
  compassPointFor,
  computeTrackDetail,
  computeTrackStats,
  formatDistanceM,
  formatClockMs,
  splitUnit,
  formatDurationMs,
  formatSpeedMps,
  initialBearingDegrees,
  recordedDurationMs,
  rejectTrackFix,
  speedClockMs,
  type RecordedTrackPoint,
} from "./trackStats.js";

// Synthetic coords only (repo rule): 150.2–150.3 E, −33.6–−33.7 S.
const BASE_LAT = -33.65;
const BASE_LON = 150.25;

// 0.001° of latitude ≈ 111.19 m everywhere.
const LAT_STEP_M_PER_MILLIDEG = 111.19;

function point(
  overrides: Partial<RecordedTrackPoint> & { timestampMs: number },
): RecordedTrackPoint {
  return {
    lon: BASE_LON,
    lat: BASE_LAT,
    altitudeM: null,
    accuracyM: 10,
    segment: 0,
    ...overrides,
  };
}

describe("rejectTrackFix", () => {
  const prev = point({ timestampMs: 1000 });

  // 0.001° of latitude in 100 s is 1.1 m/s — a walking pace, under the
  // plausibility ceiling. (Covering it in 1 s would be 111 m/s.)
  const WALK_MS = 100_000;

  it("accepts a clean fix", () => {
    expect(
      rejectTrackFix(
        prev,
        point({ lat: BASE_LAT + 0.001, timestampMs: 1000 + WALK_MS }),
      ),
    ).toBeNull();
  });

  it("accepts the first fix of a track (no prev)", () => {
    expect(rejectTrackFix(null, point({ timestampMs: 1000 }))).toBeNull();
  });

  it("rejects non-finite and out-of-range coordinates", () => {
    expect(rejectTrackFix(null, point({ lat: NaN, timestampMs: 1 }))).toBe(
      "invalid",
    );
    expect(rejectTrackFix(null, point({ lon: 181, timestampMs: 1 }))).toBe(
      "invalid",
    );
    expect(rejectTrackFix(null, point({ lat: 91, timestampMs: 1 }))).toBe(
      "invalid",
    );
  });

  it("rejects fixes above the accuracy ceiling, keeps null accuracy", () => {
    expect(
      rejectTrackFix(
        prev,
        point({
          lat: BASE_LAT + 0.001,
          accuracyM: MAX_ACCEPTED_ACCURACY_M + 1,
          timestampMs: 2000,
        }),
      ),
    ).toBe("inaccurate");
    expect(
      rejectTrackFix(
        prev,
        point({
          lat: BASE_LAT + 0.001,
          accuracyM: null,
          timestampMs: 1000 + WALK_MS,
        }),
      ),
    ).toBeNull();
  });

  it("takes the caller's accuracy ceiling, and 0 disables it", () => {
    const rough = point({
      lat: BASE_LAT + 0.001,
      accuracyM: 80,
      timestampMs: 1000 + WALK_MS,
    });
    // Tighter than the default: a fix the default would keep is dropped.
    expect(rejectTrackFix(prev, rough, 20)).toBe("inaccurate");
    // Looser: the same fix lands.
    expect(rejectTrackFix(prev, rough, 100)).toBeNull();
    // 0 = keep all, which is the whole point of the setting — a slot where
    // nothing better than 80 m is on offer still records.
    expect(rejectTrackFix(prev, rough, 0)).toBeNull();
  });

  it("keeps the movement gate whatever the accuracy ceiling is", () => {
    // The drift gate scales with the fix's own accuracy, so a 200 m-accurate
    // fix 1 m away is still drift — "keep all" must not turn a stationary
    // phone's wander into distance walked.
    expect(
      rejectTrackFix(
        prev,
        point({ lat: BASE_LAT + 0.000005, accuracyM: 200, timestampMs: 5000 }),
        0,
      ),
    ).toBe("too-close");
  });

  it("rejects out-of-order and duplicate timestamps", () => {
    expect(
      rejectTrackFix(prev, point({ lat: BASE_LAT + 0.001, timestampMs: 1000 })),
    ).toBe("out-of-order");
    expect(
      rejectTrackFix(prev, point({ lat: BASE_LAT + 0.001, timestampMs: 999 })),
    ).toBe("out-of-order");
  });

  it("rejects sub-threshold movement (replayed last fix)", () => {
    expect(rejectTrackFix(prev, point({ timestampMs: 2000 }))).toBe(
      "too-close",
    );
  });
});

describe("computeTrackStats", () => {
  it("empty and single-point tracks are zero", () => {
    expect(computeTrackStats([])).toEqual({
      distanceM: 0,
      durationMs: 0,
      elevationGainM: 0,
      elevationLossM: 0,
      pointCount: 0,
    });
    expect(computeTrackStats([point({ timestampMs: 0 })]).distanceM).toBe(0);
  });

  it("sums haversine distance along a latitude line", () => {
    // 10 steps of 0.001° lat ≈ 10 × 111.19 m.
    const points = Array.from({ length: 11 }, (_, i) =>
      point({ lat: BASE_LAT + i * 0.001, timestampMs: i * 10_000 }),
    );
    const stats = computeTrackStats(points);
    expect(stats.distanceM).toBeCloseTo(10 * LAT_STEP_M_PER_MILLIDEG, 0);
    expect(stats.durationMs).toBe(100_000);
    expect(stats.pointCount).toBe(11);
  });

  it("excludes the pause gap from distance and duration (segment break)", () => {
    const points = [
      point({ lat: BASE_LAT, timestampMs: 0, segment: 0 }),
      point({ lat: BASE_LAT + 0.001, timestampMs: 10_000, segment: 0 }),
      // 30-minute pause, user teleported 0.01° away.
      point({ lat: BASE_LAT + 0.011, timestampMs: 1_810_000, segment: 1 }),
      point({ lat: BASE_LAT + 0.012, timestampMs: 1_820_000, segment: 1 }),
    ];
    const stats = computeTrackStats(points);
    expect(stats.distanceM).toBeCloseTo(2 * LAT_STEP_M_PER_MILLIDEG, 0);
    expect(stats.durationMs).toBe(20_000);
  });

  it("altitude sawtooth below the hysteresis threshold accumulates nothing", () => {
    const jitter = ELEVATION_HYSTERESIS_M / 2;
    const points = Array.from({ length: 40 }, (_, i) =>
      point({
        lat: BASE_LAT + i * 0.001,
        altitudeM: 600 + (i % 2 === 0 ? 0 : jitter),
        timestampMs: i * 10_000,
      }),
    );
    const stats = computeTrackStats(points);
    expect(stats.elevationGainM).toBe(0);
    expect(stats.elevationLossM).toBe(0);
  });

  it("counts a real climb-then-descend once each", () => {
    // 600 → 700 in 10 m steps, then back down to 650.
    const up = Array.from({ length: 11 }, (_, i) =>
      point({
        lat: BASE_LAT + i * 0.001,
        altitudeM: 600 + i * 10,
        timestampMs: i * 10_000,
      }),
    );
    const down = Array.from({ length: 5 }, (_, i) =>
      point({
        lat: BASE_LAT + (11 + i) * 0.001,
        altitudeM: 690 - i * 10,
        timestampMs: (11 + i) * 10_000,
      }),
    );
    const stats = computeTrackStats([...up, ...down]);
    // 90/40, not 100/50: the altitude median clips a SHARP summit by roughly
    // half a window of climb (here 10 m/sample × 1 sample). That is the price
    // of the smoothing, and it is the right trade — the same series without
    // it reads thousands of metres of gain once real GPS noise is present
    // (see the random-walk test below).
    expect(stats.elevationGainM).toBe(90);
    expect(stats.elevationLossM).toBe(40);
  });

  it("skips null altitudes without breaking the elevation series", () => {
    const points = [
      point({ altitudeM: 600, timestampMs: 0 }),
      point({ lat: BASE_LAT + 0.001, altitudeM: null, timestampMs: 10_000 }),
      point({ lat: BASE_LAT + 0.002, altitudeM: 650, timestampMs: 20_000 }),
    ];
    expect(computeTrackStats(points).elevationGainM).toBe(50);
  });

  it("does not book a pause gap's altitude jump as walked ascent", () => {
    // Pause at 610 m, resume (a new segment) at 700 m: the 90 m in between was
    // a drive, not a climb, so it must not read as ascent the party walked.
    const points = [
      point({ altitudeM: 600, timestampMs: 0, segment: 0 }),
      point({
        lat: BASE_LAT + 0.001,
        altitudeM: 610,
        timestampMs: 10_000,
        segment: 0,
      }),
      point({
        lat: BASE_LAT + 0.002,
        altitudeM: 700,
        timestampMs: 600_000,
        segment: 1,
      }),
    ];
    expect(computeTrackStats(points).elevationGainM).toBe(0);
    expect(computeTrackStats(points).elevationLossM).toBe(0);
  });

  it("sums gain per segment and excludes only the pause jump", () => {
    // Segment 0 climbs 600→650, segment 1 climbs 700→780. The 650→700 jump
    // between them is a relocation, not a climb: total = 50 + 80, not 180.
    const points = [
      point({ altitudeM: 600, timestampMs: 0, segment: 0 }),
      point({
        lat: BASE_LAT + 0.001,
        altitudeM: 625,
        timestampMs: 10_000,
        segment: 0,
      }),
      point({
        lat: BASE_LAT + 0.002,
        altitudeM: 650,
        timestampMs: 20_000,
        segment: 0,
      }),
      point({
        lat: BASE_LAT + 0.003,
        altitudeM: 700,
        timestampMs: 600_000,
        segment: 1,
      }),
      point({
        lat: BASE_LAT + 0.004,
        altitudeM: 740,
        timestampMs: 610_000,
        segment: 1,
      }),
      point({
        lat: BASE_LAT + 0.005,
        altitudeM: 780,
        timestampMs: 620_000,
        segment: 1,
      }),
    ];
    const stats = computeTrackStats(points);
    expect(stats.elevationGainM).toBe(130);
    expect(stats.elevationLossM).toBe(0);
  });
});

describe("initialBearingDegrees / compassPointFor", () => {
  it("cardinal directions", () => {
    expect(
      initialBearingDegrees(BASE_LAT, BASE_LON, BASE_LAT + 0.01, BASE_LON),
    ).toBeCloseTo(0, 5);
    expect(
      initialBearingDegrees(BASE_LAT, BASE_LON, BASE_LAT - 0.01, BASE_LON),
    ).toBeCloseTo(180, 5);
    // Due east/west along a parallel: initial bearing off 90/270 by the
    // convergence term — tiny at 0.01°.
    expect(
      initialBearingDegrees(BASE_LAT, BASE_LON, BASE_LAT, BASE_LON + 0.01),
    ).toBeCloseTo(90, 1);
    expect(
      initialBearingDegrees(BASE_LAT, BASE_LON, BASE_LAT, BASE_LON - 0.01),
    ).toBeCloseTo(270, 1);
  });

  it("compass points wrap and round", () => {
    expect(compassPointFor(0)).toBe("N");
    expect(compassPointFor(44)).toBe("NE");
    expect(compassPointFor(359)).toBe("N");
    expect(compassPointFor(225)).toBe("SW");
    expect(compassPointFor(-45)).toBe("NW");
  });
});

describe("formatters", () => {
  it("formats distance", () => {
    expect(formatDistanceM(950)).toBe("950 m");
    expect(formatDistanceM(1050)).toBe("1.1 km");
    expect(formatDistanceM(NaN)).toBe("—");
  });

  it("formats duration", () => {
    expect(formatDurationMs(47 * 60_000)).toBe("47 min");
    expect(formatDurationMs(192 * 60_000)).toBe("3 h 12 min");
    expect(formatDurationMs(-1)).toBe("—");
  });

  it("splits a figure from its unit", () => {
    expect(splitUnit("3.4 km/h")).toEqual(["3.4", " km/h"]);
    expect(splitUnit("—")).toEqual(["—", ""]);
  });

  // Mutation: return `formatDurationMs`'s words, and a recording's first
  // minute reads "0 min" while the clock runs.
  it("formats a running clock in seconds", () => {
    expect(formatClockMs(7_900)).toBe("0:07");
    expect(formatClockMs(12 * 60_000 + 3_000)).toBe("12:03");
    expect(formatClockMs(3_723_000)).toBe("1:02:03");
    expect(formatClockMs(-1)).toBe("—");
  });
});

// --- Noise regressions -----------------------------------------------------
//
// Fixed per-sample thresholds tuned for sawtooth noise pass while a phone
// sitting still on a rock records kilometres of drift and ascent. Real GPS
// error is a RANDOM WALK, not a sawtooth: it wanders past any fixed per-sample
// threshold given enough samples. These feed simulated noise through the whole
// pipeline — acceptance gate first, then stats — which is the only way the
// two interact.

/** Deterministic LCG: these assertions must not flake. */
function makeNoise(seed: number): (sigma: number) => number {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  return (sigma) => {
    const u = Math.max(next(), 1e-9);
    return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
}

const M_PER_DEG_LAT = 111_132;
const M_PER_DEG_LON = 111_320 * Math.cos((BASE_LAT * Math.PI) / 180);

/** Simulate a walk east at `speedMps` under gaussian fix noise. */
function simulate(options: {
  minutes: number;
  speedMps: number;
  sigmaM: number;
  accuracyM: number;
  climbM: number;
}): RecordedTrackPoint[] {
  const { minutes, speedMps, sigmaM, accuracyM, climbM } = options;
  const noise = makeNoise(42);
  const stepMs = 3000;
  const samples = Math.floor((minutes * 60_000) / stepMs);
  const accepted: RecordedTrackPoint[] = [];
  let prev: RecordedTrackPoint | null = null;
  for (let i = 0; i < samples; i++) {
    const eastM = speedMps * ((i * stepMs) / 1000);
    const fix = {
      lat: BASE_LAT + noise(sigmaM) / M_PER_DEG_LAT,
      lon: BASE_LON + (eastM + noise(sigmaM)) / M_PER_DEG_LON,
      altitudeM: 500 + (climbM * i) / samples + noise(sigmaM),
      accuracyM,
      timestampMs: 1_700_000_000_000 + i * stepMs,
    };
    if (rejectTrackFix(prev, fix) !== null) continue;
    const point: RecordedTrackPoint = { ...fix, segment: 0 };
    accepted.push(point);
    prev = point;
  }
  return accepted;
}

describe("noise rejection (random walk, not sawtooth)", () => {
  it("a phone sitting still for 20 minutes records almost nothing", () => {
    // 30 m-accurate fixes, 15 m of drift each way: an accuracy-scaled gate
    // prevents random walk noise from accumulating kilometres of false movement.
    const stats = computeTrackStats(
      simulate({
        minutes: 20,
        speedMps: 0,
        sigmaM: 15,
        accuracyM: 30,
        climbM: 0,
      }),
    );
    expect(stats.distanceM).toBeLessThan(700);
    expect(stats.elevationGainM).toBeLessThan(200);
  });

  it("a real walk under place-grade noise reads close to the truth", () => {
    // 60 min at 1.2 m/s = 4.32 km, climbing 400 m, on 30 m fixes.
    const stats = computeTrackStats(
      simulate({
        minutes: 60,
        speedMps: 1.2,
        sigmaM: 15,
        accuracyM: 30,
        climbM: 400,
      }),
    );
    expect(stats.distanceM).toBeGreaterThan(4000);
    expect(stats.distanceM).toBeLessThan(5000);
    expect(stats.elevationGainM).toBeGreaterThan(330);
    expect(stats.elevationGainM).toBeLessThan(520);
  });

  it("open-sky fixes stay accurate too (the gate is not just conservative)", () => {
    const stats = computeTrackStats(
      simulate({
        minutes: 60,
        speedMps: 1.2,
        sigmaM: 4,
        accuracyM: 8,
        climbM: 400,
      }),
    );
    expect(stats.distanceM).toBeGreaterThan(4100);
    expect(stats.distanceM).toBeLessThan(4700);
    expect(stats.elevationGainM).toBeGreaterThan(360);
    expect(stats.elevationGainM).toBeLessThan(440);
  });
});

describe("rejectTrackFix drift and plausibility gates", () => {
  it("scales the movement gate to the fix's own accuracy radius", () => {
    const coarse = point({ timestampMs: 0, accuracyM: 30 });
    // 20 m of movement is inside a 30 m error circle — drift, not travel.
    const twentyMetres = 20 / M_PER_DEG_LAT;
    expect(
      rejectTrackFix(
        coarse,
        point({
          lat: BASE_LAT + twentyMetres,
          accuracyM: 30,
          timestampMs: 60_000,
        }),
      ),
    ).toBe("too-close");
    // 40 m over the same minute clears it.
    expect(
      rejectTrackFix(
        coarse,
        point({
          lat: BASE_LAT + 40 / M_PER_DEG_LAT,
          accuracyM: 30,
          timestampMs: 60_000,
        }),
      ),
    ).toBeNull();
  });

  it("keeps the 5 m floor when the fix reports a tiny accuracy radius", () => {
    const sharp = point({ timestampMs: 0, accuracyM: 1 });
    expect(
      rejectTrackFix(
        sharp,
        point({
          lat: BASE_LAT + 3 / M_PER_DEG_LAT,
          accuracyM: 1,
          timestampMs: 60_000,
        }),
      ),
    ).toBe("too-close");
  });

  it("rejects a teleport no canyoner can walk", () => {
    // 500 m in 10 s = 50 m/s — a re-acquired fix, not movement.
    expect(
      rejectTrackFix(
        point({ timestampMs: 0, accuracyM: 10 }),
        point({
          lat: BASE_LAT + 500 / M_PER_DEG_LAT,
          accuracyM: 10,
          timestampMs: 10_000,
        }),
      ),
    ).toBe("implausible");
  });

  it("allows vehicle speed FROM PRECISE FIXES — the drive in is a recording too", () => {
    // 60 km/h (16.7 m/s) for 3 s, from two 5 m fixes. Without vehicle speed
    // headroom on precise fixes, a rejection leaves `prev` behind, causing
    // subsequent fixes across longer baselines to also be rejected.
    expect(
      rejectTrackFix(
        point({ timestampMs: 0, accuracyM: 5 }),
        point({
          lat: BASE_LAT + 50 / M_PER_DEG_LAT,
          accuracyM: 5,
          timestampMs: 3_000,
        }),
      ),
    ).toBeNull();
  });

  it("refuses the same speed from fixes too coarse to demonstrate it", () => {
    // The identical movement, measured by two 30 m fixes: at place-grade
    // accuracy that is a jittering phone, not a vehicle, and this is what stops
    // the vehicle allowance from becoming a drift allowance.
    expect(
      rejectTrackFix(
        point({ timestampMs: 0, accuracyM: 30 }),
        point({
          lat: BASE_LAT + 50 / M_PER_DEG_LAT,
          accuracyM: 30,
          timestampMs: 3_000,
        }),
      ),
    ).toBe("implausible");
  });

  it("does not extend the vehicle ceiling to a fix with no accuracy at all", () => {
    expect(
      rejectTrackFix(
        point({ timestampMs: 0, accuracyM: null }),
        point({
          lat: BASE_LAT + 50 / M_PER_DEG_LAT,
          accuracyM: null,
          timestampMs: 3_000,
        }),
      ),
    ).toBe("implausible");
  });

  it("allows a long gap to cover a long distance (pocket, lost signal)", () => {
    // Same 500 m, but an hour later — 0.14 m/s, entirely plausible.
    expect(
      rejectTrackFix(
        point({ timestampMs: 0, accuracyM: 10 }),
        point({
          lat: BASE_LAT + 500 / M_PER_DEG_LAT,
          accuracyM: 10,
          timestampMs: 3_600_000,
        }),
      ),
    ).toBeNull();
  });
});

describe("recordedDurationMs", () => {
  const startedAtMs = 1_700_000_000_000;

  it("counts wall-clock time past the last fix (the Finish-tap gap)", () => {
    expect(
      recordedDurationMs({
        startedAtMs,
        endedAtMs: startedAtMs + 60 * 60_000,
        pausedMs: 0,
        pausedAtMs: null,
        nowMs: startedAtMs + 99 * 60_000,
      }),
    ).toBe(60 * 60_000);
  });

  it("ticks while recording, so a stationary user's clock keeps moving", () => {
    expect(
      recordedDurationMs({
        startedAtMs,
        endedAtMs: null,
        pausedMs: 0,
        pausedAtMs: null,
        nowMs: startedAtMs + 90_000,
      }),
    ).toBe(90_000);
  });

  it("excludes completed and in-progress pauses", () => {
    expect(
      recordedDurationMs({
        startedAtMs,
        endedAtMs: null,
        pausedMs: 10 * 60_000,
        pausedAtMs: startedAtMs + 50 * 60_000,
        nowMs: startedAtMs + 60 * 60_000,
      }),
    ).toBe(40 * 60_000);
  });

  it("never goes negative when the device clock is wound back", () => {
    expect(
      recordedDurationMs({
        startedAtMs,
        endedAtMs: null,
        pausedMs: 0,
        pausedAtMs: null,
        nowMs: startedAtMs - 60_000,
      }),
    ).toBe(0);
  });
});

describe("computeTrackDetail", () => {
  // A straight walk north: `count` points, `stepMilliDeg` of latitude apart,
  // `stepMs` between them. The position smoothing is symmetric, so a straight
  // line passes through it untouched and the distance is exact.
  function walk(input: {
    count: number;
    stepMilliDeg: number;
    stepMs: number;
    startMs?: number;
    altitudeStepM?: number;
    segment?: number;
  }): RecordedTrackPoint[] {
    const { count, stepMilliDeg, stepMs, startMs = 0, altitudeStepM } = input;
    return Array.from({ length: count }, (_, i) =>
      point({
        lat: BASE_LAT + i * stepMilliDeg * 0.001,
        timestampMs: startMs + i * stepMs,
        segment: input.segment ?? 0,
        altitudeM: altitudeStepM == null ? null : 700 + i * altitudeStepM,
      }),
    );
  }

  it("is all zeros and all nulls on an empty series", () => {
    const detail = computeTrackDetail([]);
    expect(detail.distanceM).toBe(0);
    expect(detail.pointCount).toBe(0);
    expect(detail.movingMs).toBeNull();
    expect(detail.averageSpeedMps).toBeNull();
    expect(detail.elevation).toBeNull();
    expect(detail.speed).toBeNull();
  });

  it("reports average speed over the whole recording", () => {
    // 10 points, 1 milli-degree (111.19 m) apart, 100 s apart: 1.1119 m/s.
    const detail = computeTrackDetail(
      walk({ count: 10, stepMilliDeg: 1, stepMs: 100_000 }),
    );
    expect(detail.distanceM).toBeCloseTo(9 * LAT_STEP_M_PER_MILLIDEG, 0);
    expect(detail.durationMs).toBe(900_000);
    expect(detail.averageSpeedMps).toBeCloseTo(1.1119, 3);
  });

  it("counts a long slow gap as stopped time, and keeps it out of moving pace", () => {
    // Walk, then one interval covering 11 m in an hour (0.003 m/s — the shape
    // a stationary phone makes once the drift gate has dropped its fixes),
    // then walk on at the original pace.
    const walked = walk({ count: 5, stepMilliDeg: 1, stepMs: 100_000 });
    const last = walked[walked.length - 1]!;
    const afterStop = point({
      lat: last.lat + 0.0001,
      timestampMs: last.timestampMs + 3_600_000,
    });
    const detail = computeTrackDetail([...walked, afterStop]);

    expect(detail.durationMs).toBe(400_000 + 3_600_000);
    expect(detail.movingMs).toBe(400_000);
    expect(detail.stoppedMs).toBe(3_600_000);
    // Including the stop: ~0.11 m/s. Excluding it: the walking pace.
    expect(detail.averageSpeedMps!).toBeLessThan(0.2);
    expect(detail.movingSpeedMps!).toBeGreaterThan(1.1);
  });

  // Slow going, as the recorder stores it: a step every `everyMs`, the fixes
  // before it refused for as long as they stayed inside the 5 m radius.
  function slowSteps(
    steps: readonly { northM: number; everyMs: number }[],
  ): RecordedTrackPoint[] {
    let northM = 0;
    let atMs = 0;
    const out = [point({ timestampMs: 0, accuracyM: 5 })];
    for (const step of steps) {
      out[out.length - 1]!.stationaryMs = step.everyMs - 3_000;
      northM += step.northM;
      atMs += step.everyMs;
      out.push(
        point({
          lat: BASE_LAT + northM / M_PER_DEG_LAT,
          timestampMs: atMs,
          accuracyM: 5,
        }),
      );
    }
    return out;
  }
  const slowly = (count: number, everyMs = 90_000) =>
    Array.from({ length: count }, () => ({ northM: 6, everyMs }));

  it("counts slow steps that keep heading one way as moving", () => {
    // 6 m every 90 s is 240 m/h: wading, scrambling, waiting on nothing.
    const detail = computeTrackDetail(slowSteps(slowly(20)));
    expect(detail.movingMs).toBe(20 * 90_000);
    expect(detail.stoppedMs).toBe(0);
  });

  it("keeps drift around one spot as stopped", () => {
    // Red if straightness is not asked for: the same steps, back and forth.
    const drift = slowSteps(
      slowly(20).map((s, i) => ({ ...s, northM: i % 2 ? -12 : 12 })),
    ).map((p) => ({ ...p, stationaryMs: null }));
    const detail = computeTrackDetail(drift);
    expect(detail.movingMs! / detail.durationMs).toBeLessThan(0.1);
  });

  it("keeps a short rest on a walk as stopped", () => {
    // Red without SLOW_REST_MS: the walk either side of a 2-minute rest is as
    // straight as slow going is.
    const walking = slowly(10, 10_000);
    const detail = computeTrackDetail(
      slowSteps([...walking, { northM: 6, everyMs: 126_000 }, ...walking]),
    );
    expect(detail.stoppedMs).toBe(123_000);
  });

  it("keeps a pause of under a minute on an ordinary walk as stopped", () => {
    // Red without WALKING_SPEED_MPS: too short for SLOW_REST_MS to catch.
    const walking = slowly(10, 5_000);
    const detail = computeTrackDetail(
      slowSteps([...walking, { northM: 6, everyMs: 43_000 }, ...walking]),
    );
    expect(detail.stoppedMs).toBe(40_000);
  });

  it("keeps a proven stop that a quick move followed", () => {
    // Red without the 2-radius limit on the step: 77 s inside a 5 m radius,
    // then 20 m away. A slow walker is stored just past the radius.
    const walking = slowly(10, 10_000);
    const detail = computeTrackDetail(
      slowSteps([...walking, { northM: 20, everyMs: 80_000 }, ...walking]),
    );
    expect(detail.stoppedMs).toBe(77_000);
  });

  it("keeps a crawl under 72 m an hour as stopped", () => {
    // Red with SLOW_SPEED_THRESHOLD_MPS at 0: 6 m every 400 s, dead straight.
    const crawl = slowSteps(slowly(20, 400_000)).map((p) => ({
      ...p,
      stationaryMs: null,
    }));
    expect(computeTrackDetail(crawl).movingMs).toBe(0);
  });

  it("does not read a creeping position at rest as slow going", () => {
    // Red without the MIN_POINT_DISTANCE_M floor on the path: an imported
    // file has no movement gate, so a resting watch can drift dead straight.
    const creep = Array.from({ length: 60 }, (_, i) =>
      point({
        lat: BASE_LAT + (i * 0.05) / M_PER_DEG_LAT,
        timestampMs: i * 1000,
      }),
    );
    expect(computeTrackDetail(creep).movingMs).toBe(0);
  });

  // Suppressed-fix evidence. Two points 111 m and 90 s apart imply 1.24 m/s —
  // well over the moving threshold, so the average-speed fallback books the
  // whole interval as moving and every case below is a departure from that.
  function pausedInterval(
    overrides: Partial<RecordedTrackPoint>,
  ): RecordedTrackPoint[] {
    return [
      point({ timestampMs: 0, accuracyM: 5, ...overrides }),
      point({ timestampMs: 90_000, lat: BASE_LAT + 0.001, accuracyM: 5 }),
    ];
  }

  it("credits the stop the recorder proved, not the interval's average speed", () => {
    // 60 s of fixes refused for being inside a 5 m radius bounds the speed at
    // 0.083 m/s — a stop, whatever the endpoints average out to.
    const detail = computeTrackDetail(pausedInterval({ stationaryMs: 60_000 }));
    expect(detail.durationMs).toBe(90_000);
    expect(detail.stoppedMs).toBe(60_000);
    expect(detail.movingMs).toBe(30_000);
  });

  it("proves nothing from a suppression too short to bound the speed", () => {
    // One 3 s refusal at the finest rate: a 5 km/h walker covers 4.2 m and is
    // suppressed too, so 5 m over 3 s (1.7 m/s) must not read as a stop.
    const detail = computeTrackDetail(pausedInterval({ stationaryMs: 3_000 }));
    expect(detail.stoppedMs).toBe(0);
    expect(detail.movingMs).toBe(90_000);
  });

  it("needs longer evidence from a less accurate point", () => {
    // Same 60 s, but the fixes could have wandered 30 m inside it: 0.5 m/s
    // bounds nothing useful.
    const detail = computeTrackDetail(
      pausedInterval({ stationaryMs: 60_000, accuracyM: 30 }),
    );
    expect(detail.stoppedMs).toBe(0);
  });

  it("never credits more stopped time than the interval holds", () => {
    // A stop straddling a delivery boundary can carry a span longer than the
    // gap to the next accepted point; the surplus belongs to nobody.
    const detail = computeTrackDetail(
      pausedInterval({ stationaryMs: 200_000 }),
    );
    expect(detail.stoppedMs).toBe(90_000);
    expect(detail.movingMs).toBe(0);
  });

  it("falls back to average speed on a series that never measured suppression", () => {
    // Imported files and rows without stationary tracking: null is
    // "not measured", and must not read as "nothing was suppressed".
    const detail = computeTrackDetail(pausedInterval({ stationaryMs: null }));
    expect(detail.stoppedMs).toBe(0);
    expect(detail.movingMs).toBe(90_000);
  });

  it("books the time after the last fix as stopped, not as nothing", () => {
    // When the last accepted fix lands well before the Finish tap, moving +
    // stopped must sum to the recording's span rather than only to the fixes' span.
    const walked = walk({ count: 5, stepMilliDeg: 1, stepMs: 100_000 });
    const fixSpanMs = 400_000;
    const detail = computeTrackDetail(walked, {
      recordedMs: fixSpanMs + 1_140_000,
    });

    expect(detail.durationMs).toBe(fixSpanMs + 1_140_000);
    expect(detail.movingMs! + detail.stoppedMs!).toBe(detail.durationMs);
    // The tail is all stopped: no distance was recorded across it.
    expect(detail.stoppedMs).toBe(1_140_000);
  });

  it("does not let the tail deflate the pace actually walked", () => {
    // The reason the tail is never credited as moving: moving time is the
    // denominator of moving pace, and there is no distance to go with it.
    const walked = walk({ count: 5, stepMilliDeg: 1, stepMs: 100_000 });
    const withTail = computeTrackDetail(walked, { recordedMs: 3_000_000 });
    const without = computeTrackDetail(walked);

    expect(withTail.movingSpeedMps).toBeCloseTo(without.movingSpeedMps!, 6);
    // The all-in average DOES fall — that one is meant to include the stop.
    expect(withTail.averageSpeedMps!).toBeLessThan(without.averageSpeedMps!);
  });

  it("ignores a clock shorter than the fixes' own span", () => {
    // A clock disagreeing downwards would discard time the fixes demonstrate.
    const walked = walk({ count: 5, stepMilliDeg: 1, stepMs: 100_000 });
    const detail = computeTrackDetail(walked, { recordedMs: 1_000 });
    expect(detail.durationMs).toBe(400_000);
  });

  it("leaves an untimed series untimed however long the clock says", () => {
    const untimed = walk({ count: 5, stepMilliDeg: 1, stepMs: 0 }).map((p) => ({
      ...p,
      timestampMs: null,
    }));
    const detail = computeTrackDetail(untimed, { recordedMs: 600_000 });
    expect(detail.movingMs).toBeNull();
    expect(detail.stoppedMs).toBeNull();
  });

  it("draws exactly the stopped time it reports, and runs the full recording", () => {
    // The chart and the headline numbers are two renderings of ONE
    // classification. A chart reading 0.1 km/h beside a stat saying "stopped"
    // is Logjam GPS disagreeing with itself, and a chart ending at the last fix
    // leaves the longest rest of the day off the picture entirely.
    const walked = walk({ count: 6, stepMilliDeg: 1, stepMs: 30_000 });
    // A proven rest inside the track, and a long wait before Finish.
    walked[2] = { ...walked[2]!, stationaryMs: 120_000, accuracyM: 5 };
    const paused = walked.map((point, i) =>
      i < 3 ? point : { ...point, timestampMs: point.timestampMs + 150_000 },
    );
    const detail = computeTrackDetail(paused, { recordedMs: 900_000 });
    const samples = detail.speed!.samples;

    expect(samples[samples.length - 1]!.atMs).toBe(detail.durationMs);
    let zeroMs = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i]!.speedMps === 0 && samples[i - 1]!.speedMps === 0) {
        zeroMs += samples[i]!.atMs - samples[i - 1]!.atMs;
      }
    }
    expect(zeroMs).toBe(detail.stoppedMs);
  });

  it("puts a proven stop at the START of its interval, where the evidence is", () => {
    // The refused fixes kept arriving until `stationaryMs` after the previous
    // point, so that is when the party was standing still; whatever travel the
    // interval contains happened after.
    const walked = walk({ count: 3, stepMilliDeg: 1, stepMs: 200_000 });
    walked[0] = { ...walked[0]!, stationaryMs: 120_000, accuracyM: 5 };
    const samples = computeTrackDetail(walked).speed!.samples;

    expect(samples[0]).toEqual({ atMs: 0, speedMps: 0 });
    expect(samples[1]).toEqual({ atMs: 120_000, speedMps: 0 });
    // Then the interval's remaining 80 s, at the pace actually walked.
    expect(samples[2]!.atMs).toBe(120_000);
    expect(samples[2]!.speedMps).toBeGreaterThan(1);
  });

  it("has no time-derived stat at all when the series carries no timestamps", () => {
    // An imported GPX without <time>: real distance, real climb, no speed.
    const untimed = walk({
      count: 10,
      stepMilliDeg: 1,
      stepMs: 0,
      altitudeStepM: 20,
    }).map((p) => ({ ...p, timestampMs: null }));
    const detail = computeTrackDetail(untimed);

    expect(detail.distanceM).toBeCloseTo(9 * LAT_STEP_M_PER_MILLIDEG, 0);
    expect(detail.elevationGainM).toBeGreaterThan(0);
    expect(detail.durationMs).toBe(0);
    expect(detail.movingMs).toBeNull();
    expect(detail.stoppedMs).toBeNull();
    expect(detail.averageSpeedMps).toBeNull();
    expect(detail.movingSpeedMps).toBeNull();
    expect(detail.speed).toBeNull();
    // The half that needs no clock still arrives.
    expect(detail.elevation).not.toBeNull();
  });

  it("puts the elevation profile's last sample at the track's own distance", () => {
    const detail = computeTrackDetail(
      walk({ count: 12, stepMilliDeg: 1, stepMs: 60_000, altitudeStepM: 10 }),
    );
    const samples = detail.elevation!.samples;
    expect(samples[0]!.distanceM).toBe(0);
    expect(samples[samples.length - 1]!.distanceM).toBeCloseTo(
      detail.distanceM,
      6,
    );
    expect(detail.minAltitudeM).toBeLessThan(detail.maxAltitudeM!);
  });

  it("excludes the pause gap from distance, duration and speed", () => {
    const first = walk({
      count: 5,
      stepMilliDeg: 1,
      stepMs: 100_000,
      segment: 0,
    });
    // Segment 1 restarts a kilometre away, an hour later: neither the jump nor
    // the hour is the party's.
    const second = walk({
      count: 5,
      stepMilliDeg: 1,
      stepMs: 100_000,
      startMs: 3_600_000 + 400_000,
      segment: 1,
    }).map((p) => ({ ...p, lat: p.lat + 0.01 }));
    const detail = computeTrackDetail([...first, ...second]);

    expect(detail.durationMs).toBe(800_000);
    expect(detail.distanceM).toBeCloseTo(8 * LAT_STEP_M_PER_MILLIDEG, 0);
    expect(detail.averageSpeedMps).toBeCloseTo(1.1119, 3);
  });

  // Red when the clock is anchored once at the start instead of per segment:
  // everything after a pause then reads early by the pause's length.
  it("reads the time of day at a speed sample, through a pause and past the last fix", () => {
    const startedAt = Date.UTC(2026, 9, 3, 12, 50); // 23:50 in Sydney
    const first = walk({
      count: 5,
      stepMilliDeg: 1,
      stepMs: 100_000,
      startMs: startedAt,
      segment: 0,
    });
    const resumedAt = startedAt + 4_000_000;
    const second = walk({
      count: 5,
      stepMilliDeg: 1,
      stepMs: 100_000,
      startMs: resumedAt,
      segment: 1,
    });
    const speed = computeTrackDetail([...first, ...second], {
      recordedMs: 1_000_000,
    }).speed!;

    expect(speedClockMs(speed, 0)).toBe(startedAt);
    expect(speedClockMs(speed, 200_000)).toBe(startedAt + 200_000);
    expect(speedClockMs(speed, 600_000)).toBe(resumedAt + 200_000);
    // The wait before Finish runs on from the last fix.
    expect(speedClockMs(speed, 1_000_000)).toBe(resumedAt + 600_000);
  });

  it("thins a long series down to the chart's cap", () => {
    const detail = computeTrackDetail(
      walk({
        count: 2000,
        stepMilliDeg: 0.1,
        stepMs: 3000,
        altitudeStepM: 0.5,
      }),
    );
    expect(detail.elevation!.samples.length).toBe(
      ELEVATION_PROFILE_MAX_SAMPLES,
    );
    expect(detail.speed!.samples.length).toBe(ELEVATION_PROFILE_MAX_SAMPLES);
    // Thinning keeps the ends: the chart must still start at 0 and finish at
    // the track's full length.
    expect(detail.elevation!.samples[0]!.distanceM).toBe(0);
    expect(
      detail.elevation!.samples[ELEVATION_PROFILE_MAX_SAMPLES - 1]!.distanceM,
    ).toBeCloseTo(detail.distanceM, 6);
  });

  it("plots speed against elapsed recording time, not distance", () => {
    const detail = computeTrackDetail(
      walk({ count: 20, stepMilliDeg: 1, stepMs: 100_000 }),
    );
    const samples = detail.speed!.samples;
    // Non-decreasing in time, ending at the recording's own length — a chart
    // drawn from these has the clock as its x axis. Equal neighbours are the
    // step's vertical riser, where one interval ends and the next begins.
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.atMs).toBeGreaterThanOrEqual(samples[i - 1]!.atMs);
    }
    expect(samples[0]!.atMs).toBe(0);
    expect(samples[samples.length - 1]!.atMs).toBe(detail.durationMs);
  });

  it("draws each interval as a flat step, not a point to interpolate through", () => {
    // One sample per interval left the renderer drawing a ramp between the
    // midpoints of adjacent spans, so a ten-minute rest became a V across ten
    // minutes of chart. A speed belongs to a SPAN and has to be drawn as one.
    const detail = computeTrackDetail(
      walk({ count: 4, stepMilliDeg: 1, stepMs: 100_000 }),
    );
    const samples = detail.speed!.samples;
    // 3 intervals -> 3 flat pairs.
    expect(samples).toHaveLength(6);
    for (let i = 0; i < samples.length; i += 2) {
      expect(samples[i + 1]!.speedMps).toBe(samples[i]!.speedMps);
      expect(samples[i + 1]!.atMs).toBeGreaterThan(samples[i]!.atMs);
    }
  });

  it("does not average a rest into the walking either side of it", () => {
    // The smoothing window kills the spikiness of per-interval GPS speed,
    // which is d/dt of two noisy positions. A ten-minute gap is not a noisy
    // estimate — averaging it with its neighbours raises the one value on the
    // chart that says "I stopped here".
    const walked = walk({ count: 9, stepMilliDeg: 1, stepMs: 30_000 });
    // Insert a long, nearly motionless interval in the middle.
    const paused = walked.map((point, i) =>
      i < 4 ? point : { ...point, timestampMs: point.timestampMs + 900_000 },
    );
    const detail = computeTrackDetail(paused);
    const restSpeed = Math.min(...detail.speed!.samples.map((s) => s.speedMps));
    // The rest covered ~111 m in 930 s = 0.12 m/s. Smoothed across its
    // neighbours it read several times that.
    expect(restSpeed).toBeLessThan(0.2);
  });

  it("gives a long stop its full width on the speed series", () => {
    // The reason the x axis is time: an hour standing still covers no ground,
    // so against DISTANCE the rest is one column wide and reads as a glitch.
    const walked = walk({ count: 5, stepMilliDeg: 1, stepMs: 100_000 });
    const last = walked[walked.length - 1]!;
    const detail = computeTrackDetail([
      ...walked,
      point({
        lat: last.lat + 0.0001,
        timestampMs: last.timestampMs + 3_600_000,
      }),
    ]);
    const samples = detail.speed!.samples;
    const stopSpan =
      samples[samples.length - 1]!.atMs - samples[samples.length - 2]!.atMs;
    expect(stopSpan).toBe(3_600_000);
  });

  it("keeps every height with its own point when segment ids repeat", () => {
    // Segments grouped by CONSECUTIVE RUN, not by id: an id that comes back
    // (0, 1, 0 — a resume that reuses a number) must still leave the elevation
    // samples in point order, or every height pairs with another point's
    // distance. Heights climb monotonically here, so an out-of-order
    // concatenation shows up as a height that goes backwards.
    const points = [
      point({ altitudeM: 700, timestampMs: 0, segment: 0 }),
      point({
        lat: BASE_LAT + 0.001,
        altitudeM: 710,
        timestampMs: 10_000,
        segment: 0,
      }),
      point({
        lat: BASE_LAT + 0.002,
        altitudeM: 720,
        timestampMs: 20_000,
        segment: 1,
      }),
      point({
        lat: BASE_LAT + 0.003,
        altitudeM: 730,
        timestampMs: 30_000,
        segment: 1,
      }),
      point({
        lat: BASE_LAT + 0.004,
        altitudeM: 740,
        timestampMs: 40_000,
        segment: 0,
      }),
      point({
        lat: BASE_LAT + 0.005,
        altitudeM: 750,
        timestampMs: 50_000,
        segment: 0,
      }),
    ];
    const samples = computeTrackDetail(points).elevation!.samples;
    expect(samples.map((sample) => sample.elevationM)).toEqual([
      700, 710, 720, 730, 740, 750,
    ]);
    // Never backwards — and flat across a segment break, which is a gap that
    // adds no walked distance.
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.distanceM).toBeGreaterThanOrEqual(
        samples[i - 1]!.distanceM,
      );
    }
  });

  // Red when the series is thinned by index: a stop is two samples among
  // hundreds, the stride steps over one or both, and the chart draws a ramp
  // (or full walking speed) across the longest rest of the day.
  it("keeps a long stop flat at zero when the series is thinned", () => {
    const out = walk({ count: 200, stepMilliDeg: 0.1, stepMs: 10_000 });
    const lastOut = out[out.length - 1]!;
    const restMs = 40 * 60_000;
    const back = walk({
      count: 200,
      stepMilliDeg: 0.1,
      stepMs: 10_000,
      startMs: lastOut.timestampMs + restMs,
    }).map((p) => ({ ...p, lat: p.lat + (lastOut.lat - BASE_LAT) }));
    const detail = computeTrackDetail([...out, ...back]);
    const samples = detail.speed!.samples;
    expect(samples.length).toBe(ELEVATION_PROFILE_MAX_SAMPLES);

    const restStart = lastOut.timestampMs;
    const during = samples.filter(
      (s) =>
        s.atMs > restStart + 60_000 && s.atMs < restStart + restMs - 60_000,
    );
    // The rest is over a third of the recording, so over a third of the chart.
    expect(during.length).toBeGreaterThan(samples.length / 3);
    expect(during.every((s) => s.speedMps === 0)).toBe(true);
  });

  // A pace that alternates every 10 fixes, far finer than one thinned slot
  // (~80 fixes). Red when a slot takes the speed at one instant: it lands on a
  // fast or a slow block at random, and the chart zigzags between the two
  // paces where the walk's trend is flat.
  function alternatingWalk(): RecordedTrackPoint[] {
    const fastStep = 6 / 111_190; // 2 m/s over 3 s, in degrees
    const slowStep = 1.5 / 111_190; // 0.5 m/s
    let lat = BASE_LAT;
    return Array.from(
      { length: 20 * ELEVATION_PROFILE_MAX_SAMPLES * 4 },
      (_, i) => {
        if (i > 0) lat += Math.floor(i / 10) % 2 === 0 ? fastStep : slowStep;
        return point({ lat, timestampMs: i * 3000 });
      },
    );
  }

  it("averages each thinned slot rather than sampling one instant", () => {
    const samples = computeTrackDetail(alternatingWalk()).speed!.samples;
    expect(samples.length).toBe(ELEVATION_PROFILE_MAX_SAMPLES);
    // Inner samples: the first and last slots are half-width.
    const inner = samples.slice(1, -1).map((s) => s.speedMps);
    // The 1.5 m/s between the two paces would be all spread; a slot of four
    // whole periods leaves only the part period at its edges.
    expect(Math.max(...inner) - Math.min(...inner)).toBeLessThan(0.4);
  });

  // Red when the scale is the full series' peak: a moment the thinned chart
  // averaged away, so the line never reached the top of its box.
  it("scales the speed chart to the peak it draws", () => {
    const speed = computeTrackDetail(alternatingWalk()).speed!;
    const drawnPeak = Math.max(...speed.samples.map((s) => s.speedMps));
    expect(speed.maxMps).toBe(drawnPeak);
  });

  it("agrees with the cached stats the recorder writes", () => {
    const points = walk({
      count: 20,
      stepMilliDeg: 1,
      stepMs: 60_000,
      altitudeStepM: 8,
    });
    const detail = computeTrackDetail(points);
    expect(computeTrackStats(points)).toEqual({
      distanceM: detail.distanceM,
      durationMs: detail.durationMs,
      elevationGainM: detail.elevationGainM,
      elevationLossM: detail.elevationLossM,
      pointCount: detail.pointCount,
    });
  });
});

describe("formatSpeedMps", () => {
  it("reads in km/h", () => {
    expect(formatSpeedMps(1.1119)).toBe("4.0 km/h");
    expect(formatSpeedMps(0)).toBe("0.0 km/h");
  });

  it("says unknown rather than zero when there is no speed", () => {
    expect(formatSpeedMps(null)).toBe("—");
    expect(formatSpeedMps(Number.NaN)).toBe("—");
  });
});
