// A world that declares a height archive of its own, which no declared world
// does: the simulated one reads the public Terrarium tiles (terrarium.ts). The
// code that reads a world's archive is held by the tests that use this.
import type { Region } from "./regions.js";
import { SIM_WORLD } from "./simRegions.js";

const heights = {
  ...SIM_WORLD.terrain.heights!,
  id: "simworld-heights",
  urlTemplate: null,
  archivePath: "master/dem/simworld-heights.pmtiles",
  licence: "copernicus-dem",
  tileBytes: Object.fromEntries(
    [8, 9, 10, 11, 12, 13].map((z) => [
      z,
      { meanBytes: 30_000, p90Bytes: 45_000 },
    ]),
  ),
} as const;

export const ARCHIVE_WORLD: Region = {
  ...SIM_WORLD,
  dem: [heights],
  terrain: {
    heights,
    hillshade: {
      ...SIM_WORLD.terrain.hillshade!,
      id: "simworld-hillshade",
      urlTemplate: null,
      archivePath: heights.archivePath,
      minzoom: 8,
    },
  },
};
