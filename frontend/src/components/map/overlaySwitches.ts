// The Layers popover's Overlays switches over the user's own data: Places and
// Ways, and the sub-switches under each. They change what the map draws, never
// a list or its filters.
import type { Dispatch, SetStateAction } from "react";
import {
  MAP_OVERLAY_DEFAULTS,
  WAY_OVERLAYS,
  type WayOverlay,
} from "@logjam/shared";
import { useStoredState } from "../../useStoredState";

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";

export type OverlaySwitches = ReturnType<typeof useOverlaySwitches>;

export function useOverlaySwitches() {
  const [places, setPlaces] = useStoredState(
    "logjam.showPlaces",
    MAP_OVERLAY_DEFAULTS.places,
  );
  // Types are stored as the hidden ones, so a type made later starts on.
  const [hiddenTypes, setHiddenTypes] = useStoredState<string[]>(
    "logjam.hiddenPlaceTypes",
    [],
    undefined,
    isStrings,
  );
  const [points, setPoints] = useStoredState(
    "logjam.showPlacePoints",
    true,
    undefined,
    isBoolean,
  );
  const [shared, setShared] = useStoredState(
    "logjam.showSharedPlaces",
    true,
    undefined,
    isBoolean,
  );
  // Ways was one switch, stored under this key: off there still means every
  // kind off. Guard: `overlaySwitches.test.tsx`.
  const [oneWaysSwitch] = useStoredState("logjam.showWays", true);
  const [hiddenWays, setHiddenWays] = useStoredState<string[]>(
    "logjam.hiddenWays",
    oneWaysSwitch === false ? [...WAY_OVERLAYS] : [],
    undefined,
    isStrings,
  );
  const wayShown = (kind: WayOverlay) => !hiddenWays.includes(kind);

  return {
    places,
    setPlaces,
    hiddenTypes,
    setTypeShown: (id: string, on: boolean) => toggle(setHiddenTypes, id, on),
    points,
    setPoints,
    shared,
    setShared,
    /** The Ways row's own switch: on while any kind is, as on Logjam GPS. */
    ways: WAY_OVERLAYS.some(wayShown),
    setWays: (on: boolean) => setHiddenWays(on ? [] : [...WAY_OVERLAYS]),
    hiddenWays,
    wayShown,
    setWayShown: (kind: WayOverlay, on: boolean) =>
      toggle(setHiddenWays, kind, on),
  };
}

function toggle(
  setHidden: Dispatch<SetStateAction<string[]>>,
  id: string,
  shown: boolean,
): void {
  setHidden((hidden) => [
    ...hidden.filter((each) => each !== id),
    ...(shown ? [] : [id]),
  ]);
}

type Drawn = { id: string; placeTypeId: string };

/**
 * The places the sub-switches take off the map (`hidden`: pin, press target and
 * points), and those whose points alone they take (`pointless`).
 */
export function hiddenPlaces(
  own: readonly Drawn[],
  sharedWithMe: readonly Drawn[],
  switches: {
    hiddenTypes: readonly string[];
    shared: boolean;
    points: boolean;
  },
): { hidden: Set<string>; pointless: Set<string> } {
  const all = [...own, ...sharedWithMe];
  const hidden = new Set(
    [
      ...all.filter((place) =>
        switches.hiddenTypes.includes(place.placeTypeId),
      ),
      ...(switches.shared ? [] : sharedWithMe),
    ].map((place) => place.id),
  );
  return {
    hidden,
    pointless: switches.points ? hidden : new Set(all.map((place) => place.id)),
  };
}
