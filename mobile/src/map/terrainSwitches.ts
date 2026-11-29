import {
  layerIn,
  MAP_TERRAIN,
  takesContours,
  takesHillshade,
  type Region,
  type TerrainLayerKey,
} from "@logjam/shared";
import { unavailableReasonText } from "../auth/capabilities";
import {
  holdsContours,
  holdsCoverage,
  holdsFire,
  holdsHillshade,
  holdsLand,
  holdsSlope,
  type BasemapId,
  type MapArtifact,
} from "./sourceResolver";

export type TerrainSwitchState = {
  /** What the switch shows: off while nothing can draw the layer. */
  checked: boolean;
  disabled: boolean;
  /** One plain sentence under the title, when the switch is disabled. */
  reason?: string;
};

/**
 * One Terrain switch on the layers sheet. A region with no archive for the
 * layer (`layerIn`) outranks the basemap's reason (a sheet that prints its own
 * contours, photographs with their own shadows), which outranks the
 * connection's. Both read OFF: a stored choice comes back on ground and a
 * basemap that can draw it. With no connection a layer needs a saved clip of
 * itself. Guard: `terrainSwitches.test.ts`.
 */
export function terrainSwitch(
  key: TerrainLayerKey,
  stored: boolean,
  basemapId: BasemapId,
  online: boolean,
  artifacts: readonly Pick<MapArtifact, "kind" | "logicalKey" | "minzoom">[],
  region: Region | null,
  /** A weather run is kept with a saved area: Weather's "clip", which is not an artifact. */
  weatherKept = false,
): TerrainSwitchState {
  const copy = MAP_TERRAIN.copy;
  if (layerIn(region, key) === null) {
    return { checked: false, disabled: true, reason: copy.notHere };
  }
  if (key === "contours" && !takesContours(basemapId)) {
    return { checked: false, disabled: true, reason: copy.contoursPrinted };
  }
  if (key === "hillshade" && !takesHillshade(basemapId)) {
    return { checked: false, disabled: true, reason: copy.hillshadeImagery };
  }
  const saved =
    key === "weather"
      ? weatherKept
      : artifacts.some((artifact) =>
          key === "contours"
            ? holdsContours(artifact)
            : key === "slope"
              ? holdsSlope(artifact)
              : key === "land"
                ? holdsLand(artifact)
                : key === "fire"
                  ? holdsFire(artifact)
                  : key === "coverage"
                    ? holdsCoverage(artifact)
                    : holdsHillshade(artifact),
        );
  if (!online && !saved) {
    return {
      checked: stored,
      disabled: true,
      reason: unavailableReasonText("needs-connection"),
    };
  }
  return { checked: stored, disabled: false };
}

/** Whether the region in view has a gauge feed, which the Gauges row needs. */
export function hasGauges(region: Region | null): boolean {
  return region?.gauges != null;
}
