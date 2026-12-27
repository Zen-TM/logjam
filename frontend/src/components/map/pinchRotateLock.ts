import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * A pinch that has started zooming never starts turning the map, as on Logjam
 * GPS (MapLibre Android's `disableRotateWhenScaling`, on by default there). A
 * twist that comes first still turns it. MapLibre GL JS has no option for this,
 * so it widens the rotate handler's own threshold; disabling rotation for the
 * gesture instead would undo the area selection's `disableRotation` on lift.
 * Guard, against a MapLibre upgrade too: `e2e/phone-map-taps.spec.ts`.
 */
export function lockRotationWhilePinching(map: MapLibreMap): void {
  const { _touchZoom: zoom, _touchRotate: rotate } = map.touchZoomRotate;
  const isBelowThreshold = rotate._isBelowThreshold.bind(rotate);
  rotate._isBelowThreshold = (vector) =>
    zoom.isActive() || isBelowThreshold(vector);
}
