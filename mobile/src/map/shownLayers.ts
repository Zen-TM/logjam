// What the map last drew of the user's own things, so the save screen's
// preview draws the same: the switches behind these live in MapScreen's state,
// not in a preference. The Terrain group, vegetation and the grid are stored
// switches, which the save screen reads itself (basemapPreference.ts).
//
// A module store, as `lastCamera.ts` is and for the same reason: the save
// screen is reached from the map, from Saved and from a plan.
//
// PRIVACY: in memory, never persisted, never logged; the sign-out wipe forgets
// it (offline/wipeLocalData.ts; guard: wipeLocalData.test.ts, "forgets what the
// map last drew").
import type { GeoPdfImport } from "../geopdf/geoPdfImportsDb";
import type { VectorImport } from "../imports/importsDb";
import type { MirrorRoute } from "../sync/mirrorStore";
import type { PlaceFeatureCollection } from "./placeFeatures";

export type ShownLayers = {
  ownedPins: PlaceFeatureCollection;
  sharedPins: PlaceFeatureCollection;
  /** The saved routes drawn, by the My routes and Place routes switches. */
  routes: readonly MirrorRoute[];
  /** The Place routes switch, which also draws every place's route file. */
  placeRoutes: boolean;
  /** The Trip routes switch, which draws every trip's route file. */
  tripRoutes: boolean;
  tracks: boolean;
  imports: readonly VectorImport[];
  geoPdfs: readonly GeoPdfImport[];
};

let shown: ShownLayers | null = null;

export function rememberShownLayers(layers: ShownLayers): void {
  shown = layers;
}

export function forgetShownLayers(): void {
  shown = null;
}

/** Null before the map has drawn — the preview then draws none of these. */
export function readShownLayers(): ShownLayers | null {
  return shown;
}
