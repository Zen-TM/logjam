// What Land tenure, Fire history and Coverage say about a point, read from the
// layer's own archive rather than from the map: "What is here?" answers these
// whichever overlays are on, because the lookup needs no layer mounted or
// drawn. One tile of the archive is read at the point (a byte range of our own
// CDN, or of the clip saved on the phone, so it works offline in a saved area)
// and the point is tested against that tile's polygons.
//
// A tile the archive lacks, or an archive that cannot be reached, is "nothing
// to say", never an error: the panel simply has no such row.
//
// PRIVACY: a point is a precise wilderness coordinate and a tile index a
// coarse location. The tile selects a byte range of an archive of ours; nothing
// here logs, and a failure is returned as null without its message, which
// could carry the archive's URL. Guard: terrainPoint.test.ts ("logs nothing,
// even when the archive cannot be read").
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { Source } from "pmtiles";

import {
  type CarrierId,
  coverageCarrierHere,
  coverageNameOf,
  polygonHolds,
} from "./coverage.js";
import {
  demArchive,
  forgetDemArchive,
  SHARPENED_SOURCE_PREFIX,
  worldwideSource,
} from "./demSources.js";
import { demTileCoordinates } from "./demTiles.js";
import { fireNameOf } from "./fireHistory.js";
import { t } from "./i18n.js";
import { landNameOf } from "./land.js";
import { wrapLon } from "./placeGeo.js";
import {
  isLidarBlock,
  type LidarBlock,
  type SharpenedArea,
} from "./sharpen.js";
import {
  layerIn,
  regionAt,
  REGIONS,
  type CoverageArchive,
  type FireArchive,
  type LandArchive,
  type TerrainArchive,
} from "./regions.js";

/** Where to read an archive from: a URL, or a runtime's `Source` over a saved file. */
export type TerrainPointArchive = string | Source;

type Found = {
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates?: unknown };
};

/**
 * The deepest zoom to read `archive` at: its own `maxzoom`, or a saved clip's
 * when that stops short (a download can be cut shallower), which has no tile
 * deeper.
 */
export function terrainPointZoom(
  archive: TerrainArchive,
  clipMaxzoom?: number | null,
): number {
  return Math.min(archive.maxzoom, clipMaxzoom ?? archive.maxzoom);
}

/**
 * The features of `sourceLayer` whose polygon holds `at` ([lng, lat]), from
 * the one tile of `archive` at `zoom` that contains it. Empty where the tile is
 * absent; rejects only when the archive cannot be read, which a caller treats
 * as nothing to say.
 */
async function featuresAt(
  archive: TerrainPointArchive,
  zoom: number,
  sourceLayer: string,
  at: readonly [number, number],
): Promise<Found[]> {
  const { x, y } = demTileCoordinates(at[0], at[1], zoom);
  const tileX = Math.floor(x);
  const tileY = Math.floor(y);
  const opened = demArchive(archive);
  let tile: Awaited<ReturnType<typeof opened.getZxy>>;
  try {
    tile = await opened.getZxy(zoom, tileX, tileY);
  } catch (error) {
    forgetDemArchive(opened);
    throw error;
  }
  if (!tile) return [];
  const layer = new VectorTile(new PbfReader(new Uint8Array(tile.data))).layers[
    sourceLayer
  ];
  if (!layer) return [];
  const found: Found[] = [];
  for (let i = 0; i < layer.length; i++) {
    const { properties, geometry } = layer
      .feature(i)
      .toGeoJSON(tileX, tileY, zoom);
    if (polygonHolds(geometry, at))
      found.push({ properties: properties ?? {}, geometry });
  }
  return found;
}

/** The Land tenure class's name at `at`, or null. */
export async function landAtPoint(
  land: LandArchive,
  archive: TerrainPointArchive,
  zoom: number,
  at: readonly [number, number],
): Promise<string | null> {
  return landNameOf(
    land,
    await featuresAt(archive, zoom, land.sourceLayer, at).catch(() => []),
  );
}

/** The most recent fire at `at` ("Wildfire, Dec 2019"), or null. */
export async function fireAtPoint(
  fire: FireArchive,
  archive: TerrainPointArchive,
  zoom: number,
  at: readonly [number, number],
): Promise<string | null> {
  return fireNameOf(
    fire,
    await featuresAt(archive, zoom, fire.sourceLayer, at).catch(() => []),
  );
}

/** What `carrier`'s coverage predicts at `at` ("Telstra: no mobile reception"), or null. */
export async function coverageAtPoint(
  coverage: CoverageArchive,
  carrier: CarrierId,
  archive: TerrainPointArchive,
  zoom: number,
  at: readonly [number, number],
): Promise<string | null> {
  const found = await featuresAt(archive, zoom, coverage.sourceLayer, at).catch(
    () => [],
  );
  return coverageNameOf(
    coverage,
    // One archive holds every carrier; the map filters to one, and so does this.
    found.filter((f) => f.properties[coverage.carrierProperty] === carrier),
    carrier,
    at,
  );
}

/** Whole sentences, so no unit is spliced into one (`figureUnits.test.ts`). */
function lidarDetail(res: unknown, captured: unknown): string {
  const year = typeof captured === "string" ? captured.slice(0, 4) : "";
  if (res === 1) return year ? t`1 m LiDAR, surveyed ${year}` : t`1 m LiDAR`;
  return year ? t`2 m LiDAR, surveyed ${year}` : t`2 m LiDAR`;
}

/**
 * How detailed the height at `at` ([lng, lat]) is, from `sourceId`, the DEM
 * source that answered there (`demSourceIds[0]`). `areas` is what that reader
 * ranked: the caller's sharpened areas and the public LiDAR blocks. A block
 * holds several surveys and, past them, the region's heights, so its answer is
 * read from the survey outlines; `archiveOf` says where those are.
 *
 * Null, and so no row, for a source this build does not know, an area or block
 * not in `areas`, or outlines that cannot be read: a guess would overstate the
 * height. Nothing is logged. Guard: terrainPoint.test.ts ("heightDetail").
 */
export async function heightDetail(
  sourceId: string,
  areas: readonly (SharpenedArea | LidarBlock)[],
  archiveOf: (path: string) => TerrainPointArchive,
  at: readonly [number, number],
): Promise<string | null> {
  const worldwide = t`About 30 m, worldwide data`;
  if (sourceId === worldwideSource().id) return worldwide;
  for (const region of REGIONS) {
    const heights = layerIn(region, "heights");
    if (heights?.id === sourceId) return heights.detail;
  }
  const area = areas.find(
    (a) => `${SHARPENED_SOURCE_PREFIX}${a.id}` === sourceId,
  );
  if (!area) return null;
  // A sharpened area: one upload, 1 m where its archives go to z17.
  if (!isLidarBlock(area))
    return lidarDetail(area.zmax === 17 ? 1 : 2, area.captured);
  const here: [number, number] = [wrapLon(at[0]), at[1]];
  let survey: Found | undefined;
  try {
    // The outlines are one tile a block, at z12 (topo/build_lidar_blocks.py).
    [survey] = await featuresAt(
      archiveOf(area.surveysPath),
      12,
      "surveys",
      here,
    );
  } catch {
    return null;
  }
  if (survey)
    return lidarDetail(survey.properties.res, survey.properties.captured);
  // No survey here: the block's fill. Past a region's border that is the
  // world's heights.
  return layerIn(regionAt(...here), "heights")?.detail ?? worldwide;
}

export type TerrainPointFacts = {
  land: string | null;
  fire: string | null;
  coverage: string | null;
};

/** Where a layer's archive is read from at the point, and to what zoom; null for nowhere. */
export type TerrainPointSources = (
  layer: "land" | "fire" | "coverage",
  archive: TerrainArchive,
) => { archive: TerrainPointArchive; zoom: number } | null;

/**
 * The three figures at `at` ([lng, lat]), each a promise that settles on its
 * own (a slow archive holds back no other row) and is null where the region
 * holding the point lacks the layer, `sourceOf` has no source, nothing is
 * there, or the archive cannot be read. Coverage needs a carrier the region
 * lists (`coverageCarrierHere` of the user's stored pick). Both clients call
 * this and differ only in `sourceOf`.
 * Guard: terrainPoint.test.ts ("terrainPointFacts").
 */
export function terrainPointFacts(
  at: readonly [number, number],
  storedCarrier: CarrierId | null,
  sourceOf: TerrainPointSources,
): { [K in keyof TerrainPointFacts]: Promise<string | null> } {
  // A duplicate world copy of the map reports a longitude outside [-180, 180).
  const here: [number, number] = [wrapLon(at[0]), at[1]];
  const region = regionAt(here[0], here[1]);
  const carrier = coverageCarrierHere(region, storedCarrier);
  const land = layerIn(region, "land");
  const fire = layerIn(region, "fire");
  const coverage = layerIn(region, "coverage");
  const landSource = land && sourceOf("land", land);
  const fireSource = fire && sourceOf("fire", fire);
  const coverageSource = coverage && carrier && sourceOf("coverage", coverage);
  return {
    land:
      land && landSource
        ? landAtPoint(land, landSource.archive, landSource.zoom, here)
        : Promise.resolve(null),
    fire:
      fire && fireSource
        ? fireAtPoint(fire, fireSource.archive, fireSource.zoom, here)
        : Promise.resolve(null),
    coverage:
      coverage && carrier && coverageSource
        ? coverageAtPoint(
            coverage,
            carrier,
            coverageSource.archive,
            coverageSource.zoom,
            here,
          )
        : Promise.resolve(null),
  };
}
