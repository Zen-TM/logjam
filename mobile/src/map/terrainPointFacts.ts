// Where Logjam GPS reads Land tenure, Fire history and Coverage at a point the
// user pressed (shared `terrainPointFacts`): from the clip saved on the phone,
// else our own CDN, not from a mounted map layer. Nothing here logs, and a
// failure is simply no row.
import type { TerrainPointSources } from "@logjam/shared";

import { config } from "../config";
import type { MapArtifact } from "./sourceResolver";
import { fileSource } from "./snapLines";
import { terrainPointSource } from "./terrainPointSource";

const cdn = (archivePath: string) => `${config.topoCdnBaseUrl}/${archivePath}`;

const KIND = {
  land: "land-region",
  fire: "fire-region",
  coverage: "coverage-region",
} as const;

/**
 * The source of each layer's archive at `at` ([lng, lat]): a saved clip that
 * holds the point, else the CDN unless `allowNetwork` is off ("Simulating
 * offline mode"), else null.
 */
export function terrainPointSources(
  at: readonly [number, number],
  artifacts: readonly MapArtifact[],
  allowNetwork: boolean,
): TerrainPointSources {
  return (layer, archive) =>
    terrainPointSource(
      artifacts,
      KIND[layer],
      archive,
      at,
      allowNetwork,
      cdn,
      fileSource,
    );
}
