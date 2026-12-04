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
// could carry the archive's URL.
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { Source } from "pmtiles";

import { type CarrierId, coverageNameOf, polygonHolds } from "./coverage.js";
import { demArchive, forgetDemArchive } from "./demSources.js";
import { demTileCoordinates } from "./demTiles.js";
import { fireNameOf } from "./fireHistory.js";
import { landNameOf } from "./land.js";
import type {
  CoverageArchive,
  FireArchive,
  LandArchive,
  TerrainArchive,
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
