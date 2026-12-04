// Where "What is here?" reads Land tenure, Fire history and Coverage at a
// point: the clip saved on the phone when one holds the point (so it works with
// no signal in a saved area), else our own CDN's archive when the network may
// be used, else nowhere, and the row is not shown.
//
// Its own module so a unit test can stand it up: the file reader and the CDN
// address come from `terrainPointFacts.ts`, which imports expo-file-system.
import {
  lonWithin,
  terrainPointZoom,
  type TerrainArchive,
  type TerrainPointArchive,
} from "@logjam/shared";

import type { MapArtifact } from "./sourceResolver";

export type TerrainPointSource = {
  archive: TerrainPointArchive;
  /** The deepest zoom the source holds. */
  zoom: number;
};

/**
 * The source for `archive` at `at` ([lng, lat]), or null. A saved clip of the
 * same archive (`logicalKey` is its id) answers for a point inside the box it
 * was cut to, at the zoom it holds; a clip of another archive never does.
 * `cdn` is the archive's public address, used only when `allowNetwork` (not
 * "Simulating offline mode") and no saved clip holds the point.
 * Guard: terrainPointSource.test.ts.
 */
export function terrainPointSource(
  artifacts: readonly MapArtifact[],
  kind: MapArtifact["kind"],
  archive: TerrainArchive,
  at: readonly [number, number],
  allowNetwork: boolean,
  cdn: (archivePath: string) => string,
  fromFile: (path: string) => TerrainPointArchive,
): TerrainPointSource | null {
  const [lon, lat] = at;
  const clip = artifacts.find(
    (a) =>
      a.kind === kind &&
      a.format === "pmtiles" &&
      a.logicalKey === archive.id &&
      a.bbox !== null &&
      lonWithin(lon, a.bbox[0], a.bbox[2]) &&
      lat >= a.bbox[1] &&
      lat <= a.bbox[3],
  );
  if (clip)
    return {
      archive: fromFile(clip.path),
      zoom: terrainPointZoom(archive, clip.maxzoom),
    };
  return allowNetwork
    ? { archive: cdn(archive.archivePath), zoom: terrainPointZoom(archive) }
    : null;
}
