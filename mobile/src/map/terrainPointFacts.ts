// What Land tenure, Fire history and Coverage say at a point the user pressed,
// whichever overlays are on: read from each layer's archive at the point
// (shared `terrainPoint.ts`), from the clip saved on the phone or our own CDN,
// not from a mounted map layer. The point and the answers stay in the sheet;
// nothing here logs, and a failure is simply no row.
import {
  coverageAtPoint,
  fireAtPoint,
  landAtPoint,
  layerIn,
  regionAt,
  type CarrierId,
  type TerrainArchive,
} from "@logjam/shared";

import { config } from "../config";
import type { MapArtifact } from "./sourceResolver";
import { fileSource } from "./snapLines";
import { terrainPointSource } from "./terrainPointSource";

export type TerrainPointFacts = {
  land: string | null;
  fire: string | null;
  coverage: string | null;
};

const cdn = (archivePath: string) => `${config.topoCdnBaseUrl}/${archivePath}`;

/**
 * The three figures at `at` ([lng, lat]), each null where its layer is not in
 * the region holding the point, no source can be read (offline outside a saved
 * area, or "Simulating offline mode" with no clip), or nothing is there.
 * `coverage` needs the carrier the user picked.
 */
export async function terrainPointFacts(
  at: readonly [number, number],
  carrier: CarrierId | null,
  artifacts: readonly MapArtifact[],
  allowNetwork: boolean,
): Promise<TerrainPointFacts> {
  const region = regionAt(at[0], at[1]);
  const land = layerIn(region, "land");
  const fire = layerIn(region, "fire");
  const coverage = layerIn(region, "coverage");
  const source = (kind: MapArtifact["kind"], archive: TerrainArchive) =>
    terrainPointSource(
      artifacts,
      kind,
      archive,
      at,
      allowNetwork,
      cdn,
      fileSource,
    );
  const landSource = land && source("land-region", land);
  const fireSource = fire && source("fire-region", fire);
  const coverageSource =
    coverage && carrier && source("coverage-region", coverage);
  const [landName, fireName, coverageName] = await Promise.all([
    land && landSource
      ? landAtPoint(land, landSource.archive, landSource.zoom, at)
      : null,
    fire && fireSource
      ? fireAtPoint(fire, fireSource.archive, fireSource.zoom, at)
      : null,
    coverage && carrier && coverageSource
      ? coverageAtPoint(
          coverage,
          carrier,
          coverageSource.archive,
          coverageSource.zoom,
          at,
        )
      : null,
  ]);
  return { land: landName, fire: fireName, coverage: coverageName };
}
