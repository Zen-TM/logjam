import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * Two fingers turn the map only once they have turned further than they have
 * spread or closed, so a pinch that drifts round only zooms. MapLibre GL JS has
 * no option for this, so it widens the rotate handler's own threshold.
 * Holding the turn as soon as the zoom starts (MapLibre Android's
 * `disableRotateWhenScaling`) loses real twists: the zoom starts at about 5 px
 * a finger, a turn at 25. Disabling rotation for the gesture would undo the
 * area selection's `disableRotation` on lift.
 * Guard, against a MapLibre upgrade too: `e2e/phone-map-taps.spec.ts`.
 */
export function lockRotationWhilePinching(map: MapLibreMap): void {
  const { _touchRotate: rotate } = map.touchZoomRotate;
  const isBelowThreshold = rotate._isBelowThreshold.bind(rotate);
  let start: typeof rotate._startVector;
  let spread = 0; // px a finger, the most this gesture has reached
  rotate._isBelowThreshold = (vector) => {
    if (rotate._startVector !== start) {
      start = rotate._startVector;
      spread = 0;
    }
    if (!start) return true;
    spread = Math.max(spread, Math.abs(vector.mag() - start.mag()) / 2);
    if (isBelowThreshold(vector)) return true;
    // MapLibre's own measure: along the circle at its narrowest.
    const turned =
      (Math.abs(vector.angleWith(start)) * (rotate._minDiameter ?? 0)) / 2;
    return turned < spread;
  };
}
