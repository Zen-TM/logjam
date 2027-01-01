import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { nextOwnFix } from "./useOwnFix";

vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("expo-location", () => ({}));

const NOW = 1_800_000_000_000;
const at = (longitude: number, accuracy = 5, timestamp = NOW) => ({
  timestamp,
  coords: {
    latitude: -33.5603,
    longitude,
    accuracy,
    altitude: null,
    altitudeAccuracy: null,
    heading: null,
    speed: null,
  },
});

describe("nextOwnFix", () => {
  const first = nextOwnFix(null, at(150.4033), NOW, false);

  // Mutation: drop the FIX_MOVE_MIN_M filter, and the marker (and what a tap
  // snaps to) jitters with GPS noise.
  it("holds still for a move under 5 m and follows one over it", () => {
    expect(first).toEqual({ coord: [150.4033, -33.5603], quality: "live" });
    expect(nextOwnFix(first, at(150.40331), NOW, false)).toBe(first);
    expect(nextOwnFix(first, at(150.404), NOW, false).coord[0]).toBe(150.404);
  });

  // Mutation: pass `cached: false` through to `arrivedFix`, and last week's
  // position is drawn as if it were current.
  it("greys an old cached fix, which never replaces one already drawn", () => {
    const old = at(150.5, 5, NOW - 3_600_000);
    expect(nextOwnFix(null, old, NOW, true).quality).toBe("stale");
    expect(nextOwnFix(first, old, NOW, true)).toBe(first);
  });

  // Mutation: return `previous` whenever it has not moved, and a marker that
  // went grey stays grey for a user standing still.
  it("takes a new quality without moving", () => {
    const stale = { ...first, quality: "stale" as const };
    expect(nextOwnFix(stale, at(150.4033), NOW, false)).toEqual(first);
  });
});

describe("useOwnFix", () => {
  // Mutation: swap in `requestForegroundPermissionsAsync`, and opening the
  // picker raises the system's location prompt.
  it("reads the location permission and never asks for it", () => {
    const source = readFileSync(join(__dirname, "useOwnFix.ts"), "utf8");
    expect(source).toContain("Location.getForegroundPermissionsAsync()");
    expect(source).not.toMatch(/request\w*Permission|ensure\w*Permission/);
  });
});
