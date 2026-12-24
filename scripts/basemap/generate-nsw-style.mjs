// Generates the NSW vector basemap both clients draw, from NSW Spatial
// Services' own style of its vector tile service. Writes:
//   shared/src/nswStyle.json            the source and layers, ids and icons
//                                       namespaced, our overrides applied
//   frontend/public/nsw-map/<hash>/     the fonts and sprite the layers name,
//                                       served from our own origin and zipped
//                                       into Logjam GPS by fetch-assets.sh
// The folder is named by its contents because the deploy serves every file
// `immutable`.
//
// The tiles hold `_symbol` numbers that mean something only with the style they
// were published with, so `--check` fetches the style again and fails when it
// is no longer the one the committed output was made from.
//
// Run: node scripts/basemap/generate-nsw-style.mjs [--check]
// then bash scripts/basemap/fetch-assets.sh (Logjam GPS's copy).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVICE =
  "https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer";
const FONT_LICENCE =
  "https://raw.githubusercontent.com/uswds/public-sans/v2.001/LICENSE.md";
const SPRITE_FILES = [
  "sprite.json",
  "sprite.png",
  "sprite@2x.json",
  "sprite@2x.png",
];
// Latin and its extensions, combining marks and punctuation: all a NSW name uses.
const GLYPH_RANGES = [
  "0-255",
  "256-511",
  "512-767",
  "768-1023",
  "7680-7935",
  "8192-8447",
  "8448-8703",
];
const PREFIX = "nsw-";
const SOURCE_ID = "nsw-base";
const SPRITE_ID = "nsw";

// The service's tile cache is uneven: it says z22, but bush tiles are empty
// from z16, so the map overzooms z15. Where there are z16 tiles they alone
// hold these (walking tracks are `RoadAgg_M` 8), so the layers that draw them
// read a second source that is only ever z16. Measured by decoding tiles
// around towns and bush, not declared anywhere upstream.
const DETAIL_ID = `${SOURCE_ID}-detail`;
const DETAIL_ONLY = {
  RoadAgg_M: [6, 8, 10],
  "RoadSegment Bridge": [0, 1, 4, 5, 8],
  "RoadSegment Tunnel": [8],
  "Railway Bridge": [0],
  PlacePoint: [5],
};

const TILES = {
  type: "vector",
  tiles: [`${SERVICE}/tile/{z}/{y}/{x}.pbf`],
};

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STYLE_OUT = join(REPO, "shared", "src", "nswStyle.json");
const PUBLIC_OUT = join(REPO, "frontend", "public", "nsw-map");

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

const sha256 = (...parts) =>
  parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");

async function fetchUpstream() {
  const style = JSON.parse(
    await get(`${SERVICE}/resources/styles/root.json`),
  );
  const sprites = [];
  for (const name of SPRITE_FILES)
    sprites.push(await get(`${SERVICE}/resources/sprites/${name}`));
  return {
    style,
    sprites,
    hashes: {
      // Parsed and re-serialised, so whitespace is not a change.
      styleSha256: sha256(JSON.stringify(style)),
      spriteSha256: sha256(...sprites),
    },
  };
}

// ── Our changes to the upstream style ────────────────────────────────────────

/** A width that thins as the map zooms out, where lines crowd together. */
const widening = (far, near) => [
  "interpolate",
  ["linear"],
  ["zoom"],
  12,
  far,
  14,
  near,
];

/** Contours, darker than upstream's, the index (upstream "Major") strongest. */
const CONTOUR_PAINT = {
  "Contours/Contour Line, Major": {
    "line-color": "#7A4E14",
    "line-width": widening(1, 1.6),
  },
  "Contours/Contour Line, Intermediate": {
    "line-color": "#9A6E2E",
    "line-width": widening(0.6, 1.1),
  },
  "Contours/Contour Line, Minor": {
    "line-color": "#AD8750",
    "line-width": widening(0.35, 0.7),
  },
  "Contours/label/Contour Index": { "text-color": "#7A4E14" },
  "Contours/label/Contour 10m": { "text-color": "#7A4E14" },
};

// Upstream draws a cliff as a hair line with tiny ticks and an area as grey
// stipple, which vanish in a gorge: a rock-red band along the top and a tint
// under the stipple, as strong as the SIX Base Map's pink.
const CLIFF_COLOUR = "#C0604C";
const CLIFF_LINE_PAINT = {
  "line-color": "#6E3428",
  "line-width": widening(0.6, 1),
};

const byId = (layers, id) => {
  const layer = layers.find((l) => l.id === id);
  if (!layer) throw new Error(`Upstream has no layer "${id}"`);
  return layer;
};

function addCliffs(layers) {
  Object.assign(byId(layers, "DLSLine/CliffTop/1").paint, CLIFF_LINE_PAINT);
  const top = byId(layers, "DLSLine/CliffTop/1");
  const area = byId(layers, "DLSArea/CliffArea");
  layers.splice(layers.indexOf(area), 0, {
    ...area,
    id: "cliff-area-tint",
    paint: { "fill-color": CLIFF_COLOUR, "fill-opacity": 0.28 },
  });
  // Under the contours, so they still read across a cliff.
  layers.splice(
    layers.findIndex((l) => l["source-layer"] === "Contours"),
    0,
    {
      ...top,
      id: "cliff-top-band",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": CLIFF_COLOUR,
        "line-opacity": 0.4,
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          12,
          2,
          14,
          6,
          17,
          12,
        ],
      },
    },
  );
}

/**
 * Creek lines move above the water bodies, so the Terrain group can go where it
 * goes in OSM Vector: the hillshade under all water, the slope over water fills
 * and under creek lines. Returns the layer each of those goes under.
 */
function orderForTerrain(layers) {
  const creek = (l) =>
    l.type === "line" &&
    ["HydroLine", "NamedWatercourse"].includes(l["source-layer"]);
  const creeks = layers.filter(creek);
  const rest = layers.filter((l) => !creek(l));
  const lastWater = rest.findLastIndex(
    (l) => l["source-layer"] === "FuzzyExtentWaterArea" && l.type === "fill",
  );
  if (!creeks.length || lastWater < 0)
    throw new Error("Upstream's water layers are not where they were");
  rest.splice(lastWater + 1, 0, ...creeks);
  const water = rest.find((l) => l["source-layer"] === "HydroArea_Major_G");
  return {
    layers: rest,
    anchors: { water: water.id, waterStream: creeks[0].id },
  };
}

/** Splits each layer between the z15 source and the z16-only one. */
function useDetail(layers) {
  return layers.map((layer) => {
    const only = DETAIL_ONLY[layer["source-layer"]] ?? [];
    const symbols = symbolsOf(layer) ?? [];
    const deep = symbols.filter((s) => only.includes(s));
    if (!deep.length) return layer;
    if (deep.length !== symbols.length)
      throw new Error(`${layer.id}: takes symbols from both sources`);
    return { ...layer, source: DETAIL_ID };
  });
}

// ── Fewer layers, same picture ───────────────────────────────────────────────

const clear = (colour) => /^rgba\([^)]*,\s*0\)$/.test(colour ?? "");

/** A circle layer with a clear fill and no visible stroke draws nothing. */
const drawsNothing = (l) =>
  l.type === "circle" &&
  clear(l.paint["circle-color"]) &&
  (l.paint["circle-stroke-width"] === 0 ||
    clear(l.paint["circle-stroke-color"]));

const symbolsOf = (l) =>
  l.filter?.[1] === "_symbol" && ["==", "in"].includes(l.filter[0])
    ? l.filter.slice(2)
    : null;

/**
 * Joins neighbours that differ only by which `_symbol` they take. Neighbours
 * only: nothing draws between them, so one layer paints the same picture.
 */
function merge(layers) {
  const look = ({ id, filter, ...rest }) => JSON.stringify(rest);
  const out = [];
  for (const layer of layers) {
    const last = out.at(-1);
    const mine = symbolsOf(layer);
    const theirs = last && symbolsOf(last);
    if (mine && theirs && look(layer) === look(last))
      last.filter = ["in", "_symbol", ...theirs, ...mine];
    else out.push({ ...layer });
  }
  return out;
}

// ── Output ───────────────────────────────────────────────────────────────────

function namespaced(layer) {
  const prefix = (group) =>
    Object.fromEntries(
      Object.entries(group ?? {}).map(([key, value]) => {
        if (!["icon-image", "fill-pattern", "line-pattern"].includes(key))
          return [key, value];
        if (typeof value !== "string" || value.includes("{"))
          throw new Error(`${layer.id}: ${key} is not a plain icon name`);
        return [key, `${SPRITE_ID}:${value}`];
      }),
    );
  return {
    ...layer,
    id: PREFIX + layer.id,
    ...(layer.source && {
      source: layer.source === DETAIL_ID ? DETAIL_ID : SOURCE_ID,
    }),
    layout: prefix(layer.layout),
    paint: prefix(layer.paint),
  };
}

function build(style) {
  const layers = structuredClone(style.layers);
  for (const [id, paint] of Object.entries(CONTOUR_PAINT))
    Object.assign(byId(layers, id).paint, paint);
  addCliffs(layers);
  const ordered = orderForTerrain(layers.filter((l) => !drawsNothing(l)));
  return {
    // The style assumes white paper and declares none; without it Logjam GPS
    // would draw the map on the theme's page colour.
    layers: [
      {
        id: `${PREFIX}background`,
        type: "background",
        paint: { "background-color": "#FFFFFF" },
      },
      ...merge(useDetail(ordered.layers)).map(namespaced),
    ],
    anchors: {
      water: PREFIX + ordered.anchors.water,
      waterStream: PREFIX + ordered.anchors.waterStream,
    },
  };
}

const fontsOf = (layers) =>
  [...new Set(layers.flatMap((l) => l.layout?.["text-font"] ?? []))].sort();

async function main() {
  const { style, sprites, hashes } = await fetchUpstream();

  if (process.argv.includes("--check")) {
    const made = JSON.parse(readFileSync(STYLE_OUT, "utf8"))._meta;
    const changed = Object.keys(hashes).filter((k) => hashes[k] !== made[k]);
    if (changed.length) {
      console.error(
        `NSW has republished its vector map (${changed.join(", ")} differ), so ` +
          "the committed style may draw its tiles with the wrong symbols.\n" +
          "Run `node scripts/basemap/generate-nsw-style.mjs` and " +
          "`bash scripts/basemap/fetch-assets.sh`, look at the map on both " +
          "clients (contours, cliffs, hillshade), and open a PR.",
      );
      process.exitCode = 1;
    } else console.log("The NSW style is the one we generated from.");
    return;
  }

  const { layers, anchors } = build(style);
  const fonts = fontsOf(layers);
  const files = new Map(SPRITE_FILES.map((name, i) => [name, sprites[i]]));
  for (const font of fonts)
    for (const range of GLYPH_RANGES)
      files.set(
        `fonts/${font}/${range}.pbf`,
        await get(
          `${SERVICE}/resources/fonts/${encodeURIComponent(font)}/${range}.pbf`,
        ),
      );
  files.set("fonts/OFL.txt", await get(FONT_LICENCE));
  const assets = sha256(
    ...[...files].flatMap(([name, body]) => [name, body]),
  ).slice(0, 10);

  rmSync(PUBLIC_OUT, { recursive: true, force: true });
  for (const [name, body] of files) {
    const path = join(PUBLIC_OUT, assets, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }

  const output = {
    _meta: {
      generator: "scripts/basemap/generate-nsw-style.mjs",
      upstream: `${SERVICE}/resources/styles/root.json`,
      upstreamLayers: style.layers.length,
      ...hashes,
    },
    /** The folder under Logjam Web's origin that holds `fonts/` and `sprite`. */
    assets: `nsw-map/${assets}`,
    fonts,
    glyphRanges: GLYPH_RANGES,
    spriteFiles: SPRITE_FILES,
    sourceId: SOURCE_ID,
    detailSourceId: DETAIL_ID,
    spriteId: SPRITE_ID,
    // Which tiles exist: see shared `nswTiles.ts`.
    tileIndexUrl: `${SERVICE}/tilemap?f=json`,
    sources: {
      [SOURCE_ID]: { ...TILES, minzoom: 3, maxzoom: 15 },
      [DETAIL_ID]: { ...TILES, minzoom: 16, maxzoom: 16 },
    },
    anchors,
    layers,
  };
  writeFileSync(STYLE_OUT, `${JSON.stringify(output, null, 1)}\n`);
  // As `make format-check` reads them.
  execFileSync(
    join(REPO, "node_modules", ".bin", "biome"),
    ["format", "--write", STYLE_OUT, PUBLIC_OUT],
    { stdio: "inherit" },
  );
  console.log(
    `wrote ${layers.length} layers from ${style.layers.length}; assets ${assets}`,
  );
}

await main();
