import {
  isOverlayTerrainKey,
  lonOverlap,
  TERRAIN_LAYER_KEYS,
  VALID_GEOPDF_OVERLAY_NAMES,
  takesContours,
  takesHillshade,
  type TerrainLayerKey,
} from "@logjam/shared";
import { TOPO_LAYERS, type CompletedTopoJob } from "../../topoLayerTypes";
import type { SheetTerrain } from "../../geoPdf/sheetTerrain";

// What a GeoPDF draws over its base layer. Contours, slope and hillshade name
// the Terrain group: the layers of the region the sheet is in, and a LiDAR
// job's own layer of that name over its area. The rest come only from a job.

const TERRAIN: readonly string[] = TERRAIN_LAYER_KEYS;

/** The overlays a job alone can draw, in the order the renderer stacks them. */
export const LIDAR_ONLY_OVERLAYS = TOPO_LAYERS.filter(
  // Nothing draws `features`, and the API refuses it.
  (layer) => !TERRAIN.includes(layer.name) && layer.name !== "features",
);

/** What a new GeoPDF opens with, before the Terrain group's own rule. */
export const seedOverlays = (): Set<string> =>
  new Set(LIDAR_ONLY_OVERLAYS.map((layer) => layer.name));

type Box = { north: number; south: number; east: number; west: number };

/** Whether a job's footprint overlaps the box. A job with no footprint, or
 *  none with coordinates, counts as overlapping, as on the server. */
export function footprintOverlaps(
  job: Pick<CompletedTopoJob, "footprint">,
  area: Box,
): boolean {
  if (!job.footprint) return true;
  const rings =
    job.footprint.type === "Polygon"
      ? job.footprint.coordinates
      : job.footprint.coordinates.flat();
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of rings.flat()) {
    west = Math.min(west, x!);
    east = Math.max(east, x!);
    south = Math.min(south, y!);
    north = Math.max(north, y!);
  }
  if (!Number.isFinite(west)) return true;
  // A footprint is in [-180, 180]; the area may be a world copy over.
  return (
    (lonOverlap(area.west, area.east, west, east) ?? 0) > 0 &&
    north > area.south &&
    south < area.north
  );
}

/**
 * Whether a job the renderer draws, the user's own, lies in the area. True
 * when a job has no stored footprint or the area is not set yet: never
 * wrongly hides. Shared jobs are left out because the renderer leaves them out.
 */
export function ownJobInArea(
  jobs: readonly CompletedTopoJob[],
  area: { north: number; south: number; east: number; west: number },
): boolean {
  const own = jobs.filter((job) => job.syncRole === "owner");
  if (own.length === 0) return false;
  if (area.north <= area.south || area.east <= area.west) return true;
  return own.some((job) => footprintOverlaps(job, area));
}

/**
 * The overlays the form shows and sends. Until the user ticks or unticks a
 * Terrain layer (or applies remembered settings that did), each one follows
 * the map: on where the map shows it (shared/DESIGN.md §11, a preview shows the result as it
 * will be made), and on wherever a job of theirs in the area draws its own,
 * which it printed before the statewide layers existed.
 *
 * A job in the area turns the layer on for the whole sheet, statewide
 * included, whether or not the map shows that job: the wire names cannot tell
 * the job's layer from the statewide one.
 */
export function shownOverlays(
  chosen: ReadonlySet<string>,
  terrainFollowsMap: boolean,
  terrain: Readonly<Record<TerrainLayerKey, boolean>>,
  jobInArea: boolean,
): Set<string> {
  if (!terrainFollowsMap) return new Set(chosen);
  return new Set([
    ...[...chosen].filter((name) => !TERRAIN.includes(name)),
    // No job has an overlay of its own, and what the renderer cannot draw
    // is never asked of it.
    ...TERRAIN_LAYER_KEYS.filter(
      (key) =>
        VALID_GEOPDF_OVERLAY_NAMES.has(key) &&
        (terrain[key] || (jobInArea && !isOverlayTerrainKey(key))),
    ),
  ]);
}

/**
 * Whether ticking Contours could draw nothing: the base layer prints its own,
 * so the statewide lines stay off it as they do on the map, and no LiDAR job
 * of the user's is in the area to draw its own.
 */
export function contoursPrintedHere(
  baseLayer: string,
  lidarOverlap: boolean,
): boolean {
  return !takesContours(baseLayer) && !lidarOverlap;
}

/** Whether ticking Hillshade could draw nothing useful: imagery has its own shadows. */
export function hillshadeShadowedHere(baseLayer: string): boolean {
  return !takesHillshade(baseLayer);
}

/** The archive of `SheetTerrain` each layer a print draws from the region is read from. */
const ARCHIVE_OF = {
  contours: "contours",
  slope: "slope",
  hillshade: "heights",
  land: "land",
} as const;

/**
 * Whether the region the sheet is in has no archive for a layer, so ticking it
 * could draw nothing. `terrain` is null while the area is not set, which
 * judges nothing, and a layer only a job draws (vegetation) is never judged. A
 * job's hillshade, slope and contours share the statewide layers' wire names,
 * so they are judged with them: over a sheet that touches no region, where
 * every archive is null, they read missing even where the user's own LiDAR job
 * lies, because the renderer plans an area's terrain only through its
 * region's plan. The planner reads nothing for a layer this calls missing:
 * `overlaysDrawn` gates hillshade and contours, and slope and land are gated
 * where `statewideReads` plans them.
 * Guard: geoPdfOverlays.test.ts ("offers a layer only where the planner reads
 * its archive").
 */
export function layerMissingHere(
  terrain: SheetTerrain | null,
  key: string,
): boolean {
  const archive = ARCHIVE_OF[key as keyof typeof ARCHIVE_OF];
  return terrain !== null && archive !== undefined && terrain[archive] === null;
}
