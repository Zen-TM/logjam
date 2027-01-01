// Which DEM Logjam Web's 3D terrain is drawn from.
//
// MapLibre takes ONE raster-dem source, so terrain cannot walk the list in
// shared/src/demSources.ts the way a height lookup does. The choice is made
// when 3D is switched on, and again when the user's sharpened areas change:
// the heights of the region the map shows (the one `regionInView`
// names, as for the Terrain group) when it has them and the archive opens,
// otherwise the worldwide source (`worldwideTerrainSpec`). While the world tier
// declares no heights, a region's source carries on past its data with the
// public tiles, blended at the join (terrainBlend.ts). With sharpened areas, or
// where the world tier declares heights, the region's source reads
// the terrain router (terrainRouter.ts), so a tile inside an area comes from
// that area, one in the region's ground from the region's own archive and the
// rest from the world's, with one precedence for 2D and 3D.
import type {
  Map as MapLibreMap,
  RasterDEMSourceSpecification,
} from "maplibre-gl";
import {
  areasInRegion,
  drawnMaxzoom,
  layerIn,
  regionInView,
  REGIONS,
  type Region,
  type SharpenedOverlay,
  TERRARIUM,
  WORLD,
  worldFillCredit,
} from "@logjam/shared";
import { BLEND_MAX_ZOOM, blendTileTemplate } from "./terrainBlend";
import {
  areasKey,
  routedAttribution,
  terrainTileTemplate,
  WORLD_BOUNDS,
} from "./terrainRouter";

export const WORLDWIDE_TERRAIN_SOURCE = "3d-terrain-dem";

/** A heights archive read whole, at `url` (same-origin, like the vector basemap). */
function archiveTerrainSource(
  url: string,
  creditHtml: string,
): RasterDEMSourceSpecification {
  return {
    type: "raster-dem",
    url: `pmtiles://${url}`,
    tileSize: 256,
    encoding: "terrarium",
    attribution: creditHtml,
  };
}

/**
 * The worldwide raster-dem source `WORLDWIDE_TERRAIN_SOURCE` holds: the world
 * entry's heights archive where it declares one (same-origin, like a region's
 * below), else the public Terrarium tiles. Guard: `terrainSource.test.ts`
 * ("worldwideTerrainSpec").
 */
export function worldwideTerrainSpec(
  origin: string,
  world: Region = WORLD,
): RasterDEMSourceSpecification {
  const heights = layerIn(world, "heights");
  return heights?.archivePath
    ? archiveTerrainSource(
        `${origin}/${heights.archivePath}`,
        heights.creditHtml,
      )
    : {
        type: "raster-dem",
        tiles: [TERRARIUM.urlTemplate],
        encoding: "terrarium",
        attribution: heights?.creditHtml ?? TERRARIUM.creditHtml,
      };
}
/**
 * A region's source is this and its id, then `-` and the areas' key when areas
 * are routed. Region ids are lower-case letters and digits, so one region's
 * `<prefix><id>-<key>` never equals another's `<prefix><id>`. Guard:
 * `shared/src/regions.test.ts` ("keeps each id to lower-case letters and
 * digits").
 */
export const REGION_TERRAIN_SOURCE = "3d-terrain-dem-";

/**
 * What a drawn 3D terrain depends on: the region the map shows and the set of
 * sharpened areas. A change of it draws terrain again (`useTerrainReapply`); a
 * pan inside one region keeps it, so nothing is read again.
 */
export function terrainReapplyKey(
  region: Region | null,
  areas: readonly SharpenedOverlay[],
): string {
  return `${region?.id ?? ""}|${areasKey(areas)}`;
}

/**
 * The terrain source to use for where the map is now. Adds the region's source
 * the first time it is chosen, and only after `openArchive` has shown the
 * archive is there: a raster-dem source over a missing archive draws nothing and
 * raises a source error on every tile.
 */
export async function terrainSourceFor(
  map: Pick<MapLibreMap, "getBounds" | "getSource" | "addSource">,
  areas: readonly SharpenedOverlay[],
  /** Rejects when the archive at this URL cannot be opened. */
  openArchive: (url: string) => Promise<unknown>,
  origin: string,
  /** The regions a view is read against, and the tier under them: what the map shows by default. */
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): Promise<string> {
  // Raw longitudes: a map panned round the world reports them past ±180,
  // which `regionInView` reads back into a region's range.
  const bounds = map.getBounds();
  const region = regionInView(
    {
      west: bounds.getWest(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      north: bounds.getNorth(),
    },
    regions,
    world,
  );
  const heights = layerIn(region, "heights");
  // Heights with no archive are the public tiles the worldwide source reads.
  if (!region || !heights?.archivePath) return WORLDWIDE_TERRAIN_SOURCE;
  // The heights archive holds the world's past the region's own data: credited
  // beside the region's (`worldFillCredit`).
  const fill = worldFillCredit(region, world);
  const credit = fill
    ? `${heights.creditHtml} ${fill.creditHtml}`
    : heights.creditHtml;
  // Only the areas this region holds are routed, as in the Terrain group, and
  // the router needs the region's hillshade archive to read its own tiles.
  // The world tier's hillshade is the same archive as its heights, because
  // the router reads it as heights; `terrainTiers.test.ts` ("every region's
  // hillshade") holds every region to that. So a world that declares it fills
  // the ground round the region.
  const held = areasInRegion(region, areas);
  const under = region.id === world.id ? null : layerIn(world, "hillshade");
  // With no world tier under it, a region's heights stop at its data: past it
  // they are the public tiles', blended in per tile (terrainBlend.ts).
  const own = layerIn(region, "hillshade");
  const blend = own && region.id !== world.id && !layerIn(world, "heights");
  const shade = held.length || under ? own : null;
  // One source per set of areas, as the 2D layers have: a new set has a new
  // zmax and no tile cached from the old one.
  const id = shade
    ? `${REGION_TERRAIN_SOURCE}${region.id}-${areasKey(held)}`
    : `${REGION_TERRAIN_SOURCE}${region.id}`;
  if (map.getSource(id)) return id;
  // Same-origin, like the vector basemap: prod serves /master/* from the web
  // distribution and the dev server proxies it (vite.config.ts).
  const url = `${origin}/${heights.archivePath}`;
  try {
    await openArchive(url);
  } catch {
    return WORLDWIDE_TERRAIN_SOURCE;
  }
  // Asked again: a second call may have added it while this one waited.
  if (map.getSource(id)) return id;
  // An absent tile (past an area's zmax, or past the region's archive outside
  // every area) is overzoomed from its parent by MapLibre, as in 2D.
  const deepest = Math.max(own?.maxzoom ?? 0, ...held.map((a) => a.zmax));
  map.addSource(
    id,
    blend
      ? {
          type: "raster-dem",
          tiles: [blendTileTemplate(region, held)],
          minzoom: 0,
          maxzoom: Math.max(BLEND_MAX_ZOOM, deepest),
          bounds: [...WORLD_BOUNDS],
          tileSize: 256,
          encoding: "terrarium",
          attribution: routedAttribution(credit, held, TERRARIUM.creditHtml),
        }
      : shade
        ? {
            type: "raster-dem",
            tiles: [terrainTileTemplate(region, "hillshade", held)],
            minzoom: Math.min(shade.minzoom, under?.minzoom ?? shade.minzoom),
            maxzoom: Math.max(deepest, under ? drawnMaxzoom(under) : 0),
            bounds: under ? [...WORLD_BOUNDS] : [...heights.coverage],
            tileSize: 256,
            encoding: "terrarium",
            attribution: routedAttribution(credit, held, under?.creditHtml),
          }
        : archiveTerrainSource(url, credit),
  );
  return id;
}

/** Removes the regions' terrain sources a newer choice has replaced. */
export function dropStaleTerrainSources(
  map: Pick<MapLibreMap, "getStyle" | "removeSource">,
  keep: string,
): void {
  for (const id of Object.keys(map.getStyle().sources ?? {}))
    if (id.startsWith(REGION_TERRAIN_SOURCE) && id !== keep)
      map.removeSource(id);
}

/**
 * Draws 3D terrain from the source for `areas`, then drops the sources it
 * replaces. `isCurrent` is asked after the archive opens: a newer toggle, or a
 * removed map, makes this answer stale and nothing is drawn.
 */
export async function applyTerrain(
  map: Pick<
    MapLibreMap,
    | "getBounds"
    | "getSource"
    | "addSource"
    | "getStyle"
    | "removeSource"
    | "setTerrain"
    | "once"
  >,
  areas: readonly SharpenedOverlay[],
  openArchive: (url: string) => Promise<unknown>,
  origin: string,
  isCurrent: () => boolean,
  /** Runs once the terrain tiles have loaded (the auto-tilt on turning 3D on). */
  afterIdle?: () => void,
): Promise<void> {
  const source = await terrainSourceFor(map, areas, openArchive, origin);
  if (!isCurrent()) return;
  map.setTerrain({ source, exaggeration: 1 });
  dropStaleTerrainSources(map, source);
  if (afterIdle) map.once("idle", afterIdle);
}
