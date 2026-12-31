// The user's own position for a map that is not the main one (the point
// picker). MapScreen's watcher stops when a screen is pushed over it, and is
// tied to its camera, recorder and compass, so it cannot be borrowed.
//
// Never asks for the permission: without it there is no marker and the map
// works as before. Guard: useOwnFix.test.ts.
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import * as Location from "expo-location";
import { haversineMeters } from "@logjam/shared";

import {
  arrivedFix,
  FIX_MOVE_MIN_M,
  FIX_STALE_MS,
  fixQuality,
  type FixQuality,
} from "./gpsSignal";

export type OwnFix = { coord: [number, number]; quality: FixQuality };

const asStale = (fix: OwnFix | null): OwnFix | null =>
  fix && { ...fix, quality: "stale" };

/** The marker after a delivery: it moves past the same 5 m filter as the map's
 *  arrow, and the OS's cached fix only fills an empty slot. */
export function nextOwnFix(
  previous: OwnFix | null,
  position: Pick<Location.LocationObject, "coords" | "timestamp">,
  nowMs: number,
  cached: boolean,
): OwnFix {
  if (cached && previous) return previous;
  const { latitude, longitude, accuracy } = position.coords;
  const quality = fixQuality(
    arrivedFix(accuracy, position.timestamp, nowMs, cached),
    nowMs,
  );
  const moved =
    !previous ||
    haversineMeters(
      previous.coord[1],
      previous.coord[0],
      latitude,
      longitude,
    ) >= FIX_MOVE_MIN_M;
  if (!moved && previous.quality === quality) return previous;
  return { coord: moved ? [longitude, latitude] : previous.coord, quality };
}

export function useOwnFix(): OwnFix | null {
  const focused = useIsFocused();
  // `!== "background"`: Android can report "unknown" at first (MapScreen).
  const [appActive, setAppActive] = useState(
    () => AppState.currentState !== "background",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setAppActive(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  const sensorsActive = focused && appActive;

  const [fix, setFix] = useState<OwnFix | null>(null);
  useEffect(() => {
    if (!sensorsActive) return;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const arrived = (position: Location.LocationObject, cached: boolean) => {
      if (cancelled) return;
      setFix((previous) => nextOwnFix(previous, position, Date.now(), cached));
      // Losing the sky is the absence of a delivery, so only a clock sees it.
      clearTimeout(staleTimer);
      staleTimer = setTimeout(() => setFix(asStale), FIX_STALE_MS);
    };
    void (async () => {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (cancelled || status !== "granted") return;
      const lastKnown = await Location.getLastKnownPositionAsync().catch(
        () => null,
      );
      if (cancelled) return;
      if (lastKnown) arrived(lastKnown, true);
      // The same request as the map's watcher, for the reasons given there.
      const started = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 3000,
          distanceInterval: 0,
        },
        (position) => arrived(position, false),
      );
      // Resolved after the teardown: nothing else would ever remove it.
      if (cancelled) started.remove();
      else subscription = started;
    })().catch((err: unknown) => console.error(err));
    return () => {
      cancelled = true;
      clearTimeout(staleTimer);
      subscription?.remove();
      // Unwatched, it may be hours old by the time the screen is back.
      setFix(asStale);
    };
  }, [sensorsActive]);
  return fix;
}
