// What topo/ reads of `REGIONS`: topo/regions.json, written from the
// declaration by `scripts/topo-regions.mjs` (run `npm run topo-regions` here)
// so Python never parses TypeScript. The file holds only what a worker needs
// to find a region and name its archives: where it is, where its archives are,
// what they credit and how its contours are cut. Guard: `topoRegions.test.ts`
// ("is what the script writes").
import {
  isSimulatedRegion,
  REGIONS_WITH_SIMULATED,
  WORLDS_WITH_SIMULATED,
  type Region,
  type RegionTerrain,
} from "./regions.js";

type TopoArchive = {
  id: string;
  archivePath: string | null;
  urlTemplate?: string | null;
  minzoom?: number;
  maxzoom?: number;
  onlineMaxzoom?: number;
  sampleZoom?: number;
  coverage: readonly [number, number, number, number];
  credit: string;
  creditHtml: string;
  margin?: true;
};

const NOTE =
  "Written from shared/src/regions.ts: change the declaration and rerun the script in shared/scripts, not this file.";

function archive(a: TopoArchive): TopoArchive {
  // Listed one by one, in this order: the file is a contract with topo/regions.py.
  const out: TopoArchive = {
    id: a.id,
    archivePath: a.archivePath,
    coverage: a.coverage,
    credit: a.credit,
    creditHtml: a.creditHtml,
  };
  if (a.urlTemplate) out.urlTemplate = a.urlTemplate;
  if (a.minzoom !== undefined) out.minzoom = a.minzoom;
  if (a.maxzoom !== undefined) out.maxzoom = a.maxzoom;
  if (a.onlineMaxzoom !== undefined) out.onlineMaxzoom = a.onlineMaxzoom;
  if (a.sampleZoom !== undefined) out.sampleZoom = a.sampleZoom;
  if (a.margin) out.margin = true;
  return out;
}

/**
 * Puts each array of numbers (a coordinate, a ring's points, a box) on one
 * line in JSON text that was written with indentation, and leaves every string
 * as it is. Guard: `topoRegions.test.ts` ("leaves a string that looks like a
 * list alone").
 */
export function inlineNumberLists(json: string): string {
  return json.replace(/"(?:[^"\\]|\\.)*"|\[[-\d.,\s]+\]/g, (match) =>
    match.startsWith('"')
      ? match
      : `[${match.slice(1, -1).trim().replace(/\s+/g, " ")}]`,
  );
}

/**
 * The file's text: NSW, then the simulated regions marked `"sim": true`,
 * which topo/regions.py ignores unless the dev switch is on. It lists the
 * regions `REGIONS` holds with the switch on (topoRegions.test.ts, "lists the
 * regions the declaration holds with the simulated ones on"), and the two
 * worlds a region can be drawn over, prod's and the simulated one (`worlds`;
 * topoRegions.test.ts, "lists the world each setting draws under its regions"):
 * the fill checks the world archive it is given against the one declared.
 */
export function topoRegionsFile(): string {
  const entry = (region: Region, sim = isSimulatedRegion(region)) => ({
    id: region.id,
    name: region.name,
    ...(sim ? { sim: true } : {}),
    borders: region.borders,
    terrain: Object.fromEntries(
      (Object.keys(region.terrain) as (keyof RegionTerrain)[]).flatMap(
        (key) => {
          // Weather's box is no archive, and no worker reads it from this file
          // (topo/tests/test_weather.py reads it from the declaration).
          const a = key === "weather" ? undefined : region.terrain[key];
          return a ? [[key, archive(a)]] : [];
        },
      ),
    ),
    placeSearch: region.placeSearch,
    gauges: region.gauges,
    grid: region.grid,
    contourSpec: region.contourSpec,
    sharpen: region.sharpen,
  });
  const regions = REGIONS_WITH_SIMULATED.map((region) => entry(region));
  const [prod, simulated] = WORLDS_WITH_SIMULATED;
  const worlds = [entry(prod), entry(simulated, true)];
  const text = inlineNumberLists(
    JSON.stringify({ note: NOTE, regions, worlds }, null, 1),
  );
  return `${text}\n`;
}
