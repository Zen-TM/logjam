// One-off calibration for the `tileBytes` of the SIX entries in
// `src/geoPdfBaseLayers.ts` and the worldwide DEM's in `src/mapRegionEstimate.ts`.
// Samples real tiles from each offline-capable raster basemap over a bush bbox
// and prints mean/p90 bytes per zoom.
//
// Run: node shared/scripts/calibrate-basemap-tile-sizes.mjs
//
// Re-run this (and update the entries + their provenance comment) if a
// provider re-renders its cache or a new offline-capable source is added.
// The estimate is what the user sees before committing to a download, so a
// guessed constant is a lie with a progress bar attached.

// TWO areas, sampled together.
//
// A topo tile over a town carries streets, labels and building fill, and
// measures ~1.5x a tile of bush at the same zoom. Users save the area around a
// trailhead, which is usually a town, so a bush-only calibration is a
// systematically optimistic estimate.
const BBOXES = [
  // Canyon country: dense contours, bush, no streets.
  { name: "bush", west: 150.15, south: -33.85, east: 150.35, north: -33.55 },
  // Katoomba / Leura / Blackheath: where the cars get left.
  { name: "town", west: 150.28, south: -33.75, east: 150.42, north: -33.6 },
];
const SAMPLES_PER_ZOOM_PER_BBOX = 7;

const six = (service) => (z, x, y) =>
  `https://maps.six.nsw.gov.au/arcgis/rest/services/public/${service}/MapServer/tile/${z}/${y}/${x}`;

const SOURCES = [
  { id: "six-topo", url: six("NSW_Topo_Map"), minZoom: 12, maxZoom: 16 },
  { id: "six-base", url: six("NSW_Base_Map"), minZoom: 12, maxZoom: 18 },
  { id: "six-imagery", url: six("NSW_Imagery"), minZoom: 12, maxZoom: 18 },
  // Vector tiles, to the depth a save holds. An area the service has no tile
  // for answers 204, which counts as the 0 bytes a save stores.
  {
    id: "nsw-base",
    url: (z, x, y) =>
      `https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer/tile/${z}/${y}/${x}.pbf`,
    minZoom: 12,
    maxZoom: 16,
  },
  // The DEM the offline elevation download saves. ONE zoom, because that is the
  // only level anything reads it at (`sampleZoom` in src/demSources.ts) — a
  // pyramid would be tiles nothing ever opens.
  {
    id: "terrarium",
    url: (z, x, y) =>
      `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
    minZoom: 13,
    maxZoom: 13,
  },
];

function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const phi = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n);
  return { x, y };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.floor((p / 100) * sorted.length),
  );
  return sorted[index];
}

async function tileBytes(source, z, x, y) {
  const response = await fetch(source.url(z, x, y));
  if (response.status === 404) return null; // uncached area — a "gap", not a size
  if (!response.ok)
    throw new Error(`${source.id} z${z} HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  return buffer.byteLength;
}

// Optional id filter, so re-measuring one source doesn't re-poll the others'
// caches for twenty minutes: `node ... calibrate-basemap-tile-sizes.mjs terrarium`
const only = process.argv.slice(2);

for (const source of SOURCES) {
  if (only.length > 0 && !only.includes(source.id)) continue;
  const perZoom = [];
  const all = [];
  for (let z = source.minZoom; z <= source.maxZoom; z++) {
    const sizes = [];
    let gaps = 0;
    for (const bbox of BBOXES) {
      const min = lonLatToTile(bbox.west, bbox.north, z);
      const max = lonLatToTile(bbox.east, bbox.south, z);
      for (let i = 0; i < SAMPLES_PER_ZOOM_PER_BBOX; i++) {
        const x = min.x + Math.floor(Math.random() * (max.x - min.x + 1));
        const y = min.y + Math.floor(Math.random() * (max.y - min.y + 1));
        const bytes = await tileBytes(source, z, x, y);
        if (bytes == null) gaps++;
        else {
          sizes.push(bytes);
          all.push(bytes);
        }
        // Politeness: the same ~3 tiles/s envelope the downloader itself uses.
        await new Promise((resolve) => setTimeout(resolve, 330));
      }
    }
    sizes.sort((a, b) => a - b);
    perZoom.push({
      z,
      n: sizes.length,
      gaps,
      mean: Math.round(
        sizes.reduce((sum, v) => sum + v, 0) / (sizes.length || 1),
      ),
      p90: percentile(sizes, 90),
    });
  }
  all.sort((a, b) => a - b);
  console.log(`\n=== ${source.id} ===`);
  for (const row of perZoom) {
    console.log(
      `  z${row.z}  n=${row.n} gaps=${row.gaps}  mean=${row.mean}  p90=${row.p90}`,
    );
  }
  console.log(
    `  ALL   mean=${Math.round(all.reduce((sum, v) => sum + v, 0) / all.length)}  p90=${percentile(all, 90)}`,
  );
}
