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
 * Keeps the point a bottom sheet is about above the sheet: when the sheet
 * opens, and each time it changes height (Options, a forecast), the map pans
 * just far enough that the point is not behind it. Hand the returned callback
 * to the sheet's `onTopChange`. A point in view never moves the map. `pan` is
 * the screen's camera write (`setCameraStop`, which every move must use).
 */
export function useKeepPointClear(
  mapRef: RefObject<PointProjector | null>,
  viewRef: RefObject<HostInstance | null>,
  lngLat: [number, number] | null,
  enabled: boolean,
  pan: (centre: [number, number]) => void,
): (top: number | null) => void {
  const [sheetTop, setSheetTop] = useState<number | null>(null);
  const panRef = useRef(pan);
  useEffect(() => {
    panRef.current = pan;
  });
  const lng = lngLat?.[0];
  const lat = lngLat?.[1];
  useEffect(() => {
    const map = mapRef.current;
    const view = viewRef.current;
    if (!enabled || lng === undefined || lat === undefined) return;
    if (sheetTop === null || !map || !view) return;
    let current = true;
    view.measureInWindow((_x, mapTop, width, height) => {
      centreToClearSheet(map, [lng, lat], sheetTop, mapTop, { width, height })
        .then((centre) => {
          if (current && centre) panRef.current(centre);
        })
        // Not a failure to show, and not logged: the point is the place.
        .catch(() => {});
    });
    return () => {
      current = false;
    };
  }, [enabled, lng, lat, sheetTop, mapRef, viewRef]);
  return useCallback((top: number | null) => setSheetTop(top), []);
}
