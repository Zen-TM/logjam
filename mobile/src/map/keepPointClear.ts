import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { HostInstance } from "react-native";
import { liftToClearPanel } from "@logjam/shared";

/** The two conversions of MLRN's `MapRef` this needs, in dp from the map view's
 *  top left, as `MapRef` returns them. */
export type PointProjector = {
  project(lngLat: [number, number]): Promise<[number, number]>;
  unproject(point: [number, number]): Promise<[number, number]>;
};

/**
 * Where to put the camera so a point stays above a bottom sheet, or null when
 * it already is. The rule (when, and by how much) is shared's
 * `liftToClearPanel`, the one Logjam Web's docked panels use, so the two
 * clients cannot disagree; what is here is turning its pixels into a camera
 * centre. `map` is the view at `mapTop` (screen dp) and `size` dp, and
 * `sheetTop` is the sheet's top edge in the same screen dp. Guard:
 * `keepPointClear.test.ts`.
 */
export async function centreToClearSheet(
  map: PointProjector,
  lngLat: [number, number],
  sheetTop: number,
  mapTop: number,
  size: { width: number; height: number },
): Promise<[number, number] | null> {
  const [, y] = await map.project(lngLat);
  const lift = liftToClearPanel(mapTop + y, sheetTop, mapTop);
  if (lift <= 0) return null;
  // The point goes up by `lift` when the centre moves to what is that far
  // below the middle of the view; unproject handles a turned map.
  return map.unproject([size.width / 2, size.height / 2 + lift]);
}

/**
 * Where to put the camera so a point sits midway between `upper` (the bottom of
 * the top controls) and `sheetTop`, both in screen dp, at the zoom it has.
 */
export async function centreBetween(
  map: PointProjector,
  lngLat: [number, number],
  upper: number,
  sheetTop: number,
  mapTop: number,
  size: { width: number; height: number },
): Promise<[number, number]> {
  const [x, y] = await map.project(lngLat);
  const down = mapTop + y - (upper + sheetTop) / 2;
  return map.unproject([x, size.height / 2 + down]);
}

/** How long the screen's `pan` eases for. */
export const PIN_EASE_MS = 300;

/** The map view as the screen sees it, in dp. */
export type MapBox = { top: number; width: number; height: number };

/**
 * One pass of keeping a point above its sheet: nothing unless it is enabled
 * and the point, the sheet's top and the map are all known; otherwise measure
 * the view, ask `centreToClearSheet`, and pan if the point was hidden.
 * `isCurrent` is asked once the answer is back: a sheet that has since moved
 * or gone must not pan for its old self. With `upper`, the point is centred
 * between it and the sheet (`centreBetween`) instead, if there is room.
 * Never throws, and logs nothing: the
 * point is the place. Guard: `keepPointClear.test.ts`.
 */
export async function panIfHidden({
  enabled,
  lngLat,
  sheetTop,
  map,
  measure,
  pan,
  isCurrent,
  upper,
}: {
  enabled: boolean;
  lngLat: [number, number] | null;
  sheetTop: number | null;
  map: PointProjector | null;
  measure: () => Promise<MapBox | null>;
  pan: (centre: [number, number]) => void;
  isCurrent: () => boolean;
  upper?: number;
}): Promise<void> {
  if (!enabled || !lngLat || sheetTop === null || !map) return;
  try {
    const box = await measure();
    if (!box) return;
    const centre =
      upper !== undefined && sheetTop > upper
        ? await centreBetween(map, lngLat, upper, sheetTop, box.top, box)
        : await centreToClearSheet(map, lngLat, sheetTop, box.top, box);
    if (centre && isCurrent()) pan(centre);
  } catch {
    // A map that cannot answer (not created yet) leaves the point where it is.
  }
}

/**
 * Keeps the point a bottom sheet is about above the sheet: when the sheet
 * opens, and each time it changes height (Options, a forecast), the map pans
 * just far enough that the point is not behind it. Hand the returned callback
 * to the sheet's `onTopChange`. A point in view never moves the map. `pan` is
 * the screen's camera write (`setCameraStop`, which every move must use).
 *
 * With `centreUnder` (a place pin: the screen dp where the top controls end),
 * the first sheet top for a point centres it between the two, in view or not,
 * and so does a later one that arrives while the map is still easing there
 * (it would otherwise cancel the ease with only a lift).
 */
export function useKeepPointClear(
  mapRef: RefObject<PointProjector | null>,
  viewRef: RefObject<HostInstance | null>,
  lngLat: [number, number] | null,
  enabled: boolean,
  pan: (centre: [number, number]) => void,
  centreUnder?: number,
): (top: number | null) => void {
  const [sheetTop, setSheetTop] = useState<number | null>(null);
  const panRef = useRef(pan);
  useEffect(() => {
    panRef.current = pan;
  });
  const lng = lngLat?.[0];
  const lat = lngLat?.[1];
  // A sheet that unmounts its content reports no close (`closedSheet`), so the
  // last point's top would otherwise be the next one's.
  if (lng === undefined && sheetTop !== null) setSheetTop(null);
  // The point whose centring has landed: later heights only keep it in view.
  const centred = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    let eased: ReturnType<typeof setTimeout> | undefined;
    const point = lng === undefined ? null : `${lng},${lat}`;
    if (point === null) centred.current = null;
    void panIfHidden({
      enabled,
      lngLat: lng === undefined || lat === undefined ? null : [lng, lat],
      sheetTop,
      map: mapRef.current,
      measure: () =>
        new Promise((resolve) => {
          const view = viewRef.current;
          if (!view) return resolve(null);
          view.measureInWindow((_x, top, width, height) =>
            resolve({ top, width, height }),
          );
        }),
      pan: (centre) => panRef.current(centre),
      isCurrent: () => current,
      upper: centred.current === point ? undefined : centreUnder,
    }).then(() => {
      if (current && sheetTop !== null)
        eased = setTimeout(() => (centred.current = point), PIN_EASE_MS);
    });
    return () => {
      current = false;
      clearTimeout(eased);
    };
  }, [enabled, lng, lat, sheetTop, centreUnder, mapRef, viewRef]);
  return useCallback((top: number | null) => setSheetTop(top), []);
}
