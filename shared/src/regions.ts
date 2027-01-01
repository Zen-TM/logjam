// The regions Logjam has maps, terrain and a canyon list for, and the one
// declaration each client, the API and topo/ read them from. NSW is the first.
//
// What a map offers follows the ground it shows: a layer, a basemap or a grid
// is offered where its data covers the view, and the regions an account chose
// (`uiPreferences.regions`) only set defaults: where a map first opens, the
// first-run basemap, the first-run units, the canyon-list offers (ADR 0051). `regionInView` is the
// question a map is to ask and `regionsTouching` the one for a box that is
// saved, printed or exported; the basemap gallery asks them through
// `offeredBasemaps` and `basemapHere` (geoPdfBaseLayers.ts). Heights, gauges and the area-export check never took a
// choice: they follow coverage (ADR 0028 for heights). Worldwide sources
// (the public Terrarium tiles, the OSM rasters, Open-Meteo's point forecast)
// belong to no region; the Weather overlay's files are cut to one
// (`terrain.weather`). Guarded for
// heights and the area-export check: `regions.test.ts` (`DEM_SOURCES` holds
// every region's sources) and `areaExport.test.ts` (the check reads every
// region with terrain).
//
// Each source a region declares (heights, Terrain archives, the vector cut, the
// canyon list, the gauge feed, the place registry) carries its licence
// (`licences.ts`; guard: `licences.test.ts`).
//
// Stored ids and paths keep their values: `nsw-5m`, `six-*`,
// `master/dem/nsw-5m.pmtiles`, `master/places/v1/` and `master/gauges/v1/` are
// on phones, in tracks' climb labels and in installed builds. A new region's
// archives go under `master/<kind>/<region>-…`, as NSW's terrain already does.
// Guard: `regions.test.ts` ("keeps NSW's stored ids and paths").
import type { DemSource } from "./demSources.js";
import { GAUGE_PREFIX } from "./gauges.js";
import type { GridId } from "./grids.js";
import { t } from "./i18n.js";
import type { LicenceId } from "./licences.js";
import type { ContourUnit, Units } from "./units.js";
import { SYDNEY_TZ } from "./monthlyQuota.js";
import { matchOzUltimateUrl } from "./ozUltimate.js";
import { lonMid, lonWidth, wrapLon } from "./placeGeo.js";
import { PLACE_REGISTRY_PREFIX } from "./placeRegistry.js";

import { SIM_REGIONS, SIM_WORLD } from "./simRegions.js";

/**
 * The rating system a canyon's grade is written in: the French one (V, A and
 * commitment) or the American Canyoneering Association's. ADR 0053.
 */
export type CanyonGradeSystem = "french" | "aca";

/** One closed outline of [lon, lat]; the last vertex joins the first. */
export type Ring = readonly (readonly [lon: number, lat: number])[];

/**
 * Measured bytes of one stored tile at each zoom an archive holds: what an
 * offline save of it costs (`planRegionForBasemaps`). Guard:
 * `mapRegionEstimate.test.ts` ("holds figures for every zoom a save clips").
 */
export type TileBytes = Readonly<
  Record<number, { meanBytes: number; p90Bytes: number }>
>;

/** A layer archive Logjam builds and serves under the CDN's `/master`. */
export type TerrainArchive = {
  /** A saved clip is filed under this, beside the area it was saved with. */
  id: string;
  archivePath: string;
  minzoom: number;
  maxzoom: number;
  coverage: readonly [number, number, number, number];
  credit: string;
  creditHtml: string;
  /** What the source is licensed under (`licences.ts`). */
  licence: LicenceId;
  tileBytes: TileBytes;
  /**
   * The deepest zoom a map reads online, where the set has one past `maxzoom`,
   * which stays what a save keeps and what a region's claim is cut at
   * (`regionClaim`). Read it through `drawnMaxzoom`.
   */
  onlineMaxzoom?: number;
  /**
   * True where the archive holds the world's heights (or, for contours, lines
   * cut from them) past the region's own data, written there by
   * `topo/margin_fill.py` (ADR 0055). Declared, not inferred from the world:
   * `regions.test.ts` ("declares a region's archives filled exactly where its
   * world declares that layer") fails when the world gains heights, slope or
   * contours and the region's does not set this, and `margin_fill.py` writes an
   * archive only where it is.
   */
  margin?: true;
};

/**
 * A layer that is either an archive (`TerrainArchive`) or, with a null
 * `archivePath`, tiles read straight from a public set (terrarium.ts).
 */
export type TileLayer = Omit<TerrainArchive, "archivePath"> & {
  archivePath: string | null;
  urlTemplate?: string | null;
};

/** The deepest zoom of `layer` a map draws online. */
export function drawnMaxzoom(
  layer: Pick<TileLayer, "maxzoom" | "onlineMaxzoom">,
): number {
  return Math.max(layer.maxzoom, layer.onlineMaxzoom ?? 0);
}

/** The height source the other archives are cut from; one of the region's `dem`. */
export type HeightsArchive = DemSource & {
  /** What a save's list calls the clip, after "Elevation data,": "NSW 5 m". */
  name: string;
  /** How detailed a height read from it is, as the map point panel says it. */
  detail: string;
  coverage: TerrainArchive["coverage"];
  tileBytes: TileBytes;
  /** As `TerrainArchive.margin`. */
  margin?: true;
};
export type LandArchive = TerrainArchive & {
  sourceLayer: string;
  /** The tile attribute that holds a feature's class: one of `classes`' `source`. */
  classProperty: string;
  /**
   * The source's classes, in the order a legend lists them, each with what a
   * person reads and its colour. A class not listed is left undrawn.
   */
  classes: readonly [
    { source: string; name: string; colour: string },
    ...{ source: string; name: string; colour: string }[],
  ];
  /** What the source gets wrong, said beside the legend it qualifies. */
  caveat: string;
};
export type FireArchive = TerrainArchive & {
  sourceLayer: string;
  yearProperty: string;
  monthProperty: string;
  typeProperty: string;
  /** The source's fire-type codes, as "What is here?" names them. */
  types: Readonly<Record<number, string>>;
  /** What the source gets wrong, said beside the legend it qualifies. */
  caveat: string;
};
export type CoverageArchive = TerrainArchive & {
  sourceLayer: string;
  carrierProperty: string;
  levelProperty: string;
  /** The networks a user picks from; `id` is the `carrierProperty` value. */
  carriers: readonly [
    { id: string; name: string },
    ...{ id: string; name: string }[],
  ];
  /** What the source gets wrong, said beside the legend it qualifies. */
  caveat: string;
};

/**
 * The ground a region's Weather overlay covers: the forecast the topo job
 * publishes is cut to this box (`weatherMap.ts`). The files, their credit and
 * their caveat are the model's, the same wherever the overlay is drawn.
 */
export type WeatherFeed = {
  coverage: TerrainArchive["coverage"];
};

/**
 * The Terrain group's archives, and Weather's box (the one member that is not
 * an archive). A member a region lacks is absent: `layerIn`
 * is null.
 */
export type RegionTerrain = {
  heights?: HeightsArchive;
  slope?: TerrainArchive;
  hillshade?: TileLayer;
  contours?: TerrainArchive;
  land?: LandArchive;
  fire?: FireArchive;
  coverage?: CoverageArchive;
  weather?: WeatherFeed;
};

/**
 * `upload`: a user's own download of a survey is sharpened, and where the
 * survey has no ground the area is filled from the region's heights and slope,
 * which therefore stop at z15, where a sharpened area starts (guard:
 * topo/tests/test_regions.py `test_an_upload_region_is_filled_from_z15`). `off`:
 * the worker refuses the survey, with a sentence for the reason
 * (topo/sharpen.py `upload_region`).
 */
export type RegionSharpen =
  | {
      mode: "upload";
      /**
       * Where a user gets the survey. `steps` is what Logjam Web's sharpen
       * dialog walks them through: `elvis` is the errand ELVIS needs (draw the
       * area, take its shapefile there, order the tiles); `link` is only the
       * portal's address and the reminder that an upload is one ZIP. Guard:
       * `sharpen.test.ts` ("gives every upload region a portal").
       */
      portal: { name: string; url: string; steps: "elvis" | "link" };
      /**
       * What the survey's publisher asks a derived product to show.
       * `{extracted}` is where topo/sharpen.py `credit` puts ", extracted
       * <month>", or nothing when the upload does not say.
       */
      credit: string;
      /** Whether the vegetation layer's inputs (topo/pipeline.py) cover the region. */
      vegetation: boolean;
    }
  | {
      mode: "off";
      /** No survey to sharpen from, or heights already as fine as one. */
      reason: "no-lidar" | "already-fine";
    };

/** An archive of the vector basemap: a CDN-relative path and its deepest zoom. */
export type VectorArchive = {
  archivePath: string;
  maxzoom: number;
  licence: LicenceId;
};

/**
 * How a region's contour lines are cut and read: the unit its archive's `elev`
 * is in, the height between lines, and the height between the heavier, labelled
 * ones (a multiple of `interval`). All three are whole numbers in `unit`. The
 * builders and every client read this one declaration, so the archive and what
 * draws it cannot disagree. Guards: `regions.test.ts` ("declares a contour
 * spec its builders and clients can read") and `topo/tests/test_regions.py`
 * (`TestContourSpec`).
 */
export type ContourSpec = {
  unit: ContourUnit;
  interval: number;
  majorEvery: number;
};

export type Region = {
  /**
   * Stored in `uiPreferences.regions`: never change one. Lower-case letters
   * and digits only: a map's layer ids are `${id}${layer}`. Guards:
   * `regions.test.ts` ("keeps NSW's stored ids and paths", "keeps each id to
   * lower-case letters and digits").
   */
  id: string;
  /** What user copy calls it: "Import NSW from RopeWiki". */
  name: string;
  /** What a sentence with room for it calls it: "canyoning in New South Wales". */
  fullName: string;
  /**
   * Who or what the region's heights come from, as a phrase that follows
   * "drawn from" ("the government's survey"): the area export's caveat reads
   * it. A `t` message. Guard: `regions.test.ts` ("names where each region's
   * heights come from, as a phrase after 'drawn from'").
   */
  heightsSource: string;
  /** Where a map opens before the user has moved it. */
  view: { center: readonly [lon: number, lat: number]; zoom: number };
  /** IANA. The leaderboard's season and a trip plan's day read it; gauge days still read `SYDNEY_TZ`. */
  timeZone: string;
  /**
   * The border, simplified, as one ring of [lon, lat] for each island, drawn a
   * little outside the real one so it never cuts off ground the region's data
   * covers. A box would not do: neighbouring countries' boxes overlap. `WORLD`
   * has none. Longitudes are in [-180, 180]: a region across the date line has
   * one ring each side of it, and a view past ±180 is read in every world copy
   * it spans (`regionTouchesBox`). Guard: `regions.test.ts` ("keeps every border
   * longitude in [-180, 180]").
   */
  borders: readonly Ring[];
  /** Ids in `BASEMAP_CATALOG`, each in one region at most (regions.test.ts). */
  basemaps: readonly string[];
  /** The one a map opens on before the user picks: one of `basemaps`, or the vector basemap where `vector` declares a cut. */
  defaultBasemap: string;
  /**
   * The region's cut of the vector basemap, or null where it has none. The one
   * catalogue entry "protomaps" is drawn, snapped to and saved from it, so the
   * entry is offered where the region in view declares one (`vectorIn`) and is
   * never listed in `basemaps`. Guard: `regions.test.ts` ("leaves the vector
   * basemap out of every region's basemaps").
   */
  vector: VectorArchive | null;
  /** Height sources, finest first. `DEM_SOURCES` is every region's, then the worldwide one. */
  dem: readonly DemSource[];
  /**
   * The Terrain group's archives; `{}` where a region has none. A saved clip is
   * filed by its archive's `id` and a save does not dedupe by it, so no two
   * archives of any region share one. Guard: `regions.test.ts` ("gives every
   * terrain archive an id no other has, across every region").
   */
  terrain: RegionTerrain;
  /** The CDN prefix of the place-search registry (ADR 0034), or null. */
  placeSearch: string | null;
  /** The registry's licence: not null exactly where `placeSearch` is not (`licences.test.ts`). */
  placeSearchLicence: LicenceId | null;
  /**
   * The ISO 3166-1 alpha-2 code (lower case) a search over this region asks the
   * geocoder to stay in, so a name ranks inside the region's country. Absent
   * where the region has no one country (`WORLD`): the search is then
   * unrestricted. Guards: `geocode.test.ts` ("sends the region's country code,
   * and none where the region declares none") and `regions.test.ts` ("declares
   * a geocoder country as two lower-case letters").
   */
  geocoderCountry?: string;
  /**
   * The CDN prefix of the gauge feed (ADR 0044), ending in "/" because a feed's
   * paths are this prefix and a file name (`gaugeLatestPath`, `gaugeHistoryUrl`),
   * or null. Guard: `regions.test.ts` ("every gauge feed prefix ends in a slash").
   */
  gauges: string | null;
  /**
   * BCP 47 tags of the languages, beyond the source, that this region's users
   * can read; absent where it declares none (NSW). A tag that is not one of
   * `LANGUAGES` is never offered (`offeredLanguages`, `languageChoice.ts`); a
   * declared region carries only known tags: `languageChoice.test.ts` ("every
   * tag a declared region carries is a language the catalogue knows").
   */
  languages?: readonly string[];
  /** The feed's licence: not null exactly where `gauges` is not (`licences.test.ts`). */
  gaugesLicence: LicenceId | null;
  /** The map grid coordinates are given in. */
  grid: GridId;
  /**
   * The system a canyon's grade is written in here: a canyon form offers that
   * system's fields (`gradeFieldsAt`). Outside every region it is French.
   */
  canyonGrades: CanyonGradeSystem;
  /** How distances and heights are written for an account whose home this is, until it chooses (`unitsOf`). */
  units: Units;
  /**
   * The unit and spacing of the region's contour archive, and what a client
   * filters major lines by and labels them in. Independent of `units`: a
   * region's lines read in the archive's own unit, whatever an account chose.
   */
  contourSpec: ContourSpec;
  /** Whether a LiDAR survey of ground here can be sharpened into an area. */
  sharpen: RegionSharpen;
  /** Where the canyon-list import reads from, or null where there is none. */
  canyons: {
    kind: "ropewiki";
    licence: LicenceId;
    /** RopeWiki's own name for the region, as its `Located in regions` holds it. */
    ropewikiRegion: string;
    /** The hand-exported snapshot in the media bucket (api `ropeWikiCache.ts`). */
    snapshotKey: string;
    /** Links added beside RopeWiki's own, matched by name. */
    extraLinks?: {
      label: string;
      match: (name: string, altNames: string[]) => string | null;
    };
  } | null;
};

/**
 * NSW Spatial Services' 5 m DEM: bare earth, from LiDAR in the east and
 * photogrammetry in the west, built by `topo/build_nsw_dem.py`. A z15 pixel is
 * ~4 m at this latitude, the first zoom finer than the data.
 */
const NSW_HEIGHTS = {
  id: "nsw-5m",
  name: t`NSW 5 m`,
  detail: t`5 m NSW elevation model`,
  sampleZoom: 15,
  // NSW and the ACT. Inside it a tile the build did not produce is simply
  // absent, and the position falls through.
  coverage: [140.9, -37.6, 153.7, -28.0],
  urlTemplate: null,
  licence: "cc-by-3-au",
  archivePath: "master/dem/nsw-5m.pmtiles",
  // z15: full tiles of six whole sheets built by `topo/build_nsw_dem.py`, from
  // 4.7 KB on the Hay plain to 36 KB in the ranges. People save rugged ground,
  // so the p90 is the rugged figure, not a statistical one. z8–z14: one figure
  // for all seven, from clips of the Katoomba sheet (single zooms, tiles of
  // 43–56 KB) and of the Katoomba Falls box (the 15 tiles under z15 averaged
  // 59 KB), a rugged place, so it is the p90; the mean is the same 0.72 of it
  // that z15's is. Low zooms have too few whole tiles on the sheet to say more.
  // A save clips z8 to z15, the hillshade's zooms (`demClipMinZoom`).
  tileBytes: {
    8: { meanBytes: 42_000, p90Bytes: 60_000 },
    9: { meanBytes: 42_000, p90Bytes: 60_000 },
    10: { meanBytes: 42_000, p90Bytes: 60_000 },
    11: { meanBytes: 42_000, p90Bytes: 60_000 },
    12: { meanBytes: 42_000, p90Bytes: 60_000 },
    13: { meanBytes: 42_000, p90Bytes: 60_000 },
    14: { meanBytes: 42_000, p90Bytes: 60_000 },
    15: { meanBytes: 24_000, p90Bytes: 36_000 },
  },
  // The licence asks for the credit, the licence's name, a note that this is
  // derived, and the date it was extracted from Spatial Services.
  credit:
    "Elevation: derived from the NSW 5 m Digital Elevation Model, © State of New South Wales (Spatial Services), extracted October 2026. CC BY 3.0 AU.",
  creditHtml:
    'Elevation: derived from the NSW 5 m Digital Elevation Model, © State of New South Wales (<a href="https://www.spatial.nsw.gov.au">Spatial Services</a>), extracted October 2026. <a href="https://creativecommons.org/licenses/by/3.0/au/">CC BY 3.0 AU</a>.',
} as const satisfies DemSource & {
  name: string;
  detail: string;
  tileBytes: TileBytes;
};

/** A layer cut from the heights carries their credit, under its own name. */
const derived = (layer: string) => ({
  coverage: NSW_HEIGHTS.coverage,
  licence: NSW_HEIGHTS.licence,
  credit: NSW_HEIGHTS.credit.replace(/^Elevation/, layer),
  creditHtml: NSW_HEIGHTS.creditHtml.replace(/^Elevation/, layer),
});

export const NSW_REGION = {
  id: "nsw",
  name: "NSW",
  fullName: t`New South Wales`,
  heightsSource: t`the government's survey`,
  // The Blue Mountains.
  view: { center: [150.31, -33.7], zoom: 9 },
  timeZone: SYDNEY_TZ,
  // Geofabrik's outline of its New South Wales extract, which takes in the
  // ACT (© OpenStreetMap contributors, ODbL), cut at 154.2° E to leave out
  // Lord Howe Island and the sea out to it, then buffered and simplified to
  // 0.1°, so it holds the whole of what is left.
  borders: [
    [
      [141.49, -34.32],
      [140.9, -34.04],
      [140.96, -28.91],
      [148.91, -28.9],
      [149.47, -28.48],
      [150.29, -28.44],
      [151.06, -28.65],
      [151.39, -29.02],
      [151.66, -28.78],
      [151.92, -28.82],
      [151.87, -28.45],
      [152.49, -28.15],
      [153.06, -28.24],
      [153.63, -28.04],
      [154.29, -28.41],
      [154.24, -37.73],
      [150.01, -37.63],
      [148.05, -36.89],
      [147.92, -36.2],
      [147.69, -36.05],
      [146.94, -36.22],
      [145.11, -35.94],
      [145.04, -36.16],
      [144.7, -36.22],
      [143.32, -35.27],
      [143.14, -34.82],
      [142.53, -34.88],
      [142.13, -34.28],
    ],
  ],
  basemaps: ["six-topo", "nsw-base", "six-imagery"],
  defaultBasemap: "protomaps",
  // The vector basemap is the region's own extract of OpenStreetMap.
  vector: {
    archivePath: "master/basemap/protomaps-nsw.pmtiles",
    maxzoom: 15,
    licence: "odbl",
  },
  dem: [NSW_HEIGHTS],
  terrain: {
    heights: NSW_HEIGHTS,
    // Baked once as a fake DEM: a terrarium archive whose "height" is the
    // slope in degrees (ADR 0030 encoding), built by `topo/build_nsw_dem.py
    // slope`, beside the heights. z15 is Horn over the z15 height tiles
    // (equal to `demSlopeAt`); each coarser zoom is the max of the one below,
    // so a cliff never fades out of its band as the map zooms out.
    slope: {
      id: "nsw-5m-slope",
      archivePath: "master/dem/nsw-5m-slope.pmtiles",
      minzoom: 8,
      maxzoom: 15,
      // Measured from every whole tile of the Katoomba sheet, one of the most
      // rugged, so the mean is already a mountain figure: 1° steps, PNG level
      // 6. Zooms under 11 take z11's, as the sheet holds no whole tile there.
      tileBytes: {
        8: { meanBytes: 39_000, p90Bytes: 64_000 },
        9: { meanBytes: 39_000, p90Bytes: 64_000 },
        10: { meanBytes: 39_000, p90Bytes: 64_000 },
        11: { meanBytes: 39_000, p90Bytes: 64_000 },
        12: { meanBytes: 40_000, p90Bytes: 58_000 },
        13: { meanBytes: 42_000, p90Bytes: 53_000 },
        14: { meanBytes: 36_000, p90Bytes: 45_000 },
        15: { meanBytes: 28_000, p90Bytes: 33_000 },
      },
      ...derived("Slope"),
    },
    // MapLibre's own `hillshade` layer on the height archive itself, at the
    // zooms it was built at, so it needs no pipeline at all.
    hillshade: {
      id: "nsw-5m-hillshade",
      archivePath: NSW_HEIGHTS.archivePath,
      minzoom: 8,
      maxzoom: NSW_HEIGHTS.sampleZoom,
      // Shaded from the height archive itself, so a save clips it once, as the
      // heights.
      tileBytes: NSW_HEIGHTS.tileBytes,
      ...derived("Hillshade"),
    },
    // Contours at `contourSpec`'s interval (10 m) cut from the heights by
    // `topo/build_nsw_dem.py contours`, in the schema a topo area's own contour
    // layer has, so both clients style it with the code they already have.
    // Deeper zooms overzoom the last (`CONTOUR_ZOOMS` in the build script).
    contours: {
      id: "nsw-contours",
      archivePath: "master/contours/nsw-10m.pmtiles",
      minzoom: 11,
      maxzoom: 14,
      // Measured from single-zoom clips of the Katoomba and Port Hacking
      // sheets. A clip is whole tiles, so a small area costs far more per
      // square kilometre than a large one, and only a tile count says so.
      // People save rugged ground: the p90 is the Grose gorge, the mean leans
      // toward the mountains and away from the coastal plain, which is a third
      // to a quarter of it.
      tileBytes: {
        11: { meanBytes: 110_000, p90Bytes: 147_000 },
        12: { meanBytes: 40_000, p90Bytes: 47_000 },
        13: { meanBytes: 15_000, p90Bytes: 18_000 },
        14: { meanBytes: 24_000, p90Bytes: 28_000 },
      },
      ...derived("Contours"),
    },
    // Who holds the land, from the NSW Land Tenure layer, built by
    // `topo/build_land_tenure.py` (land.ts draws it).
    land: {
      id: "nsw-land",
      archivePath: "master/land/nsw-tenure.pmtiles",
      /** The build script's `SOURCE_LAYER` (test_land_tenure.py). */
      sourceLayer: "land",
      /** The source's attribute, kept as it is (test_land_tenure.py). */
      classProperty: "TenureClass",
      /** The build script's zooms (test_land_tenure.py): z13 is about a metre, and deeper ones overzoom. */
      minzoom: 8,
      maxzoom: 13,
      // Measured as stored (gzip), from every tile of a 40 km Blue Mountains
      // box. A save keeps z12 and z13 (`landClip`).
      tileBytes: {
        12: { meanBytes: 7_000, p90Bytes: 15_000 },
        13: { meanBytes: 3_600, p90Bytes: 8_500 },
      },
      /**
       * `TENURE_CLASSES` in the build script lists the same `source` values,
       * and the build stops on any other, because `landColor` leaves a class
       * it doesn't know undrawn (test_land_tenure.py).
       *
       * The source calls "Aboriginal Area" "Indigenous Owned", but all it
       * holds there are NPWS reserves of that type; Land Council freehold can
       * be under Private.
       */
      classes: [
        { source: "Private", name: t`Private land`, colour: "#8e6bbf" },
        { source: "National Park", name: t`National park`, colour: "#2f9c95" },
        { source: "State Forest", name: t`State forest`, colour: "#7f8f3a" },
        {
          source: "Crownland-Leasehold",
          name: t`Crown leasehold`,
          colour: "#d9a441",
        },
        { source: "Crownland-Other", name: t`Crown land`, colour: "#e6d34f" },
        {
          source: "Indigenous Owned",
          name: t`Aboriginal Area`,
          colour: "#3b78c4",
        },
        {
          source: "Unresolved Tenure",
          name: t`Tenure unresolved`,
          colour: "#8a8a8a",
        },
      ],
      // The source's two known gaps.
      caveat: t`Land Council freehold can show as private land. Roads, waterways and public areas aren't properly mapped around Sydney and Wollongong.`,
      coverage: NSW_HEIGHTS.coverage,
      licence: "cc-by-4",
      credit:
        "Land: NSW Land Tenure, December 2024 v2 © State of New South Wales (Department of Primary Industries and Regional Development), CC BY 4.0",
      creditHtml:
        'Land: <a href="https://data.nsw.gov.au/data/dataset/nsw-land-tenure">NSW Land Tenure</a>, December 2024 v2 &copy; State of New South Wales (Department of Primary Industries and Regional Development), <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
    },
    // How long since the ground last burnt, from NPWS Fire History, built by
    // `topo/build_fire_history.py` (fireHistory.ts draws it). The archive holds
    // the fire's year and month, never how long ago that was: each client
    // works that out from today, so the map doesn't age between builds.
    fire: {
      /** A saved clip is filed under this, beside the area it was saved with. */
      id: "nsw-fire",
      archivePath: "master/fire/nsw-fire-history.pmtiles",
      /** The build script's `OVERLAY_LAYER` (test_fire_overlay.py). */
      sourceLayer: "fire",
      /** The fire's year and month (1 to 12), from its end date, or its start
       *  date while it has none: the vegetation layer's rule. */
      yearProperty: "year",
      monthProperty: "month",
      /** The source's `FireType` code, absent where it had none: `types`. */
      typeProperty: "type",
      /** The build script's zooms: fires are mapped to tens of metres, and z12 is
       *  finer than that. Deeper zooms overzoom. */
      minzoom: 8,
      maxzoom: 12,
      // Measured as stored (gzip), from every tile of a 40 km Blue Mountains
      // box, in the November 2026 build. A coarse tile holds every fire under
      // it, so it weighs most.
      tileBytes: {
        8: { meanBytes: 89_000, p90Bytes: 136_000 },
        9: { meanBytes: 49_000, p90Bytes: 83_000 },
        10: { meanBytes: 23_000, p90Bytes: 64_000 },
        11: { meanBytes: 9_700, p90Bytes: 33_000 },
        12: { meanBytes: 3_100, p90Bytes: 9_000 },
      },
      // A code not listed reads as a plain "Fire" (fireHistory.ts).
      types: { 1: t`Wildfire`, 2: t`Prescribed burn` },
      // The source's gap.
      caveat: t`Mapped by NSW National Parks and Wildlife Service: a fire it didn't map, often on private land, has no colour.`,
      coverage: NSW_HEIGHTS.coverage,
      licence: "cc-by-4",
      credit:
        "Fire history © State Government of NSW and NSW Department of Climate Change, Energy, the Environment and Water 2010 — NPWS Fire History - Wildfires and Prescribed Burns (CC BY 4.0)",
      creditHtml:
        'Fire history &copy; State Government of NSW and NSW Department of Climate Change, Energy, the Environment and Water 2010 — <a href="https://datasets.seed.nsw.gov.au/dataset/fire-history-wildfires-and-prescribed-burns-1e8b6">NPWS Fire History - Wildfires and Prescribed Burns</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)',
    },
    // The Weather overlay's forecast, which `topo/build_weather.py` cuts to this
    // box: NSW's 5 m heights with about 2 degrees round them, so the rain
    // coming in shows (`test_weather.py` holds the two boxes together).
    weather: { coverage: [139.0, -39.5, 156.0, -26.0] },
    // Where the user's carrier predicts a phone won't work, from the ACCC
    // Mobile Infrastructure Report data, built by `topo/build_coverage.py`
    // (coverage.ts draws it). One archive holds every carrier.
    coverage: {
      id: "nsw-coverage",
      archivePath: "master/coverage/nsw-coverage.pmtiles",
      /** The build script's `SOURCE_LAYER` (test_coverage.py). */
      sourceLayer: "coverage",
      /** A `carriers` id. */
      carrierProperty: "carrier",
      /** A `COVERAGE_LEVELS` level. */
      levelProperty: "level",
      /** The build script's zooms: z12 alone, where the overlay is drawn from
       *  (`COVERAGE_MIN_ZOOM`); its grid is about 50 m, finer than the hatch's
       *  spacing (about 190 m at z12). Deeper zooms overzoom. */
      minzoom: 12,
      maxzoom: 12,
      // Measured as stored (gzip), every carrier's together, from every tile
      // of a 40 km Blue Mountains box, in the 2026 release's build.
      tileBytes: { 12: { meanBytes: 8_300, p90Bytes: 13_900 } },
      /**
       * The three networks that own one. `NETWORKS` in the build script has the
       * same ids (test_coverage.py). A reseller uses one of these; Telstra's
       * resellers get less than Telstra's own map, which the caveat says.
       */
      carriers: [
        { id: "telstra", name: "Telstra" },
        { id: "optus", name: "Optus" },
        { id: "tpg", name: "TPG" },
      ],
      // The source's limits.
      caveat: t`It's a prediction, and valley and canyon floors are where it's most often wrong. A reseller on Telstra's network may get less than Telstra's own.`,
      // The ABS coastline in it is CC BY 4.0, which asks no more.
      coverage: NSW_HEIGHTS.coverage,
      licence: "cc-by-2.5-au",
      credit:
        "Mobile coverage: ACCC Mobile Infrastructure Report data release © Commonwealth of Australia (ACCC), CC BY 2.5 AU; coastline © ABS, CC BY 4.0",
      creditHtml:
        'Mobile coverage: <a href="https://data.gov.au/data/dataset/accc-mobile-infrastructure-report-data-release">ACCC Mobile Infrastructure Report data release</a> &copy; Commonwealth of Australia (ACCC), <a href="https://creativecommons.org/licenses/by/2.5/au/">CC BY 2.5 AU</a>; coastline &copy; <a href="https://www.abs.gov.au/statistics/standards/australian-statistical-geography-standard-asgs-edition-3">ABS</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
    },
  },
  placeSearch: PLACE_REGISTRY_PREFIX,
  placeSearchLicence: "odbl",
  geocoderCountry: "au",
  gauges: GAUGE_PREFIX,
  // The readings are WaterNSW's; the history is the Bureau's, under CC BY. The
  // stricter is tagged (ADR 0044).
  gaugesLicence: "waternsw-copyright",
  grid: "mga2020",
  canyonGrades: "french",
  units: "metric",
  // The statewide archive: lines every 10 m, a labelled one every 50 m.
  contourSpec: { unit: "m", interval: 10, majorEvery: 50 },
  sharpen: {
    mode: "upload",
    portal: {
      name: "ELVIS",
      url: "https://elevation.fsdf.org.au/",
      steps: "elvis",
    },
    // What ELVIS's metadata asks of a derived product (CC BY 3.0 AU).
    credit:
      "Elevation: derived from a LiDAR survey, © Department of Customer Service (NSW Spatial Services){extracted}. CC BY 3.0 AU.",
    // The vegetation model is NSW's: SVTM formations and the NPWS fire raster.
    vegetation: true,
  },
  canyons: {
    kind: "ropewiki",
    // The licence and its version were not verified at RopeWiki's own page
    // (`licences.ts`, `cc-by-nc-sa`).
    licence: "cc-by-nc-sa",
    ropewikiRegion: "New South Wales",
    snapshotKey: "reference/ropewiki-nsw.csv",
    extraLinks: { label: "OzUltimate", match: matchOzUltimateUrl },
  },
} as const satisfies Region;

/**
 * Whether the simulated regions (simRegions.ts) are declared. A module-load
 * read: `DEM_SOURCES` and the clients' entry tables are computed at load, so a
 * runtime that wants them sets the flag before shared loads (Logjam Web in
 * `frontend/src/simRegions.ts`, Logjam GPS in `mobile/src/simRegions.ts`, the
 * API in `api/src/loadEnv.ts`, each refusing it outside a dev stack). Guard:
 * `regions.test.ts` ("puts the simulated regions and their world in the
 * declaration at load").
 */
export function simRegionsOn(): boolean {
  return (
    (globalThis as { LOGJAM_SIM_REGIONS?: unknown }).LOGJAM_SIM_REGIONS === true
  );
}

/**
 * NSW and the simulated regions, whatever the switch says: the list
 * topo/regions.json is written from (topoRegions.ts). `REGIONS` is this list
 * with the switch on.
 */
export const REGIONS_WITH_SIMULATED: readonly Region[] = [
  NSW_REGION,
  ...SIM_REGIONS,
];

/** Whether `region` is one of the simulated ones (simRegions.ts), switch or no switch. */
export function isSimulatedRegion(region: Region): boolean {
  return SIM_REGIONS.includes(region);
}

/** Every region, in the order a picker lists them. */
export const REGIONS: readonly Region[] = simRegionsOn()
  ? REGIONS_WITH_SIMULATED
  : [NSW_REGION];

/**
 * What answers outside every region: no border, so never in `REGIONS` and
 * never returned by `regionAt`. It declares nothing in prod. Guards:
 * `regions.test.ts` ("declares only NSW unless the simulated-regions flag is
 * set", "never returns the world"). Where it declares `terrain.heights`, those
 * are the last height source in place of the public Terrarium tiles
 * (`worldwideSource` in demSources.ts; guard: `demSources.test.ts`, the
 * describe "the worldwide source"); where it declares none, they stay.
 */
const EMPTY_WORLD: Region = {
  id: "world",
  name: t`The world`,
  fullName: t`The world`,
  heightsSource: t`public terrain data`,
  view: { center: [0, 0], zoom: 2 },
  timeZone: "UTC",
  borders: [],
  basemaps: [],
  // Worldwide entries belong to no region's list (regions.test.ts, "opens each
  // region on one of its own basemaps").
  defaultBasemap: "osm-topo",
  vector: null,
  dem: [],
  terrain: {},
  placeSearch: null,
  placeSearchLicence: null,
  gauges: null,
  gaugesLicence: null,
  grid: "utm",
  canyonGrades: "french",
  units: "metric",
  contourSpec: { unit: "m", interval: 10, majorEvery: 50 },
  sharpen: { mode: "off", reason: "no-lidar" },
  canyons: null,
};
export const WORLD: Region = simRegionsOn() ? SIM_WORLD : EMPTY_WORLD;

/**
 * Prod's world and the simulated one, whatever the switch says: the pair
 * topo/regions.json is written from (topoRegions.ts), and the worlds a region
 * is held against by `regions.test.ts` ("declares a region's archives filled
 * exactly where its world declares that layer"). `WORLD` is the one
 * the switch picks.
 */
export const WORLDS_WITH_SIMULATED: readonly [prod: Region, simulated: Region] =
  [EMPTY_WORLD, SIM_WORLD];

/** What an account that never chose has: everyone who signed up before a second region. */
export const DEFAULT_REGION_IDS: readonly string[] = [NSW_REGION.id];

/**
 * A stored or sent choice as the ids of known regions, in `REGIONS` order:
 * unknown ids dropped, and anything that leaves none (absent, damaged, every
 * id retired) read as the default.
 */
export function normalizeRegionIds(
  value: unknown,
  regions: readonly Region[] = REGIONS,
): string[] {
  const ids = Array.isArray(value) ? value : [];
  const known = regions.filter((r) => ids.includes(r.id)).map((r) => r.id);
  return known.length > 0 ? known : [...DEFAULT_REGION_IDS];
}

/**
 * The account's home: the first of its chosen regions in `REGIONS` order, or
 * the default region for an account that never chose. What a user's season,
 * plan day and first-run map view follow; never what a map offers at a place.
 * Guard: `regions.test.ts` ("accountRegion").
 */
export function accountRegion(
  uiPreferences: unknown,
  regions: readonly Region[] = REGIONS,
): Region {
  const chosen =
    typeof uiPreferences === "object" && uiPreferences !== null
      ? (uiPreferences as { regions?: unknown }).regions
      : undefined;
  return (
    regionsOf(normalizeRegionIds(chosen, regions), regions)[0] ?? regions[0]!
  );
}

/**
 * The one region of a list, or null for none or several. Copy that names a
 * region names it only while there is one to mean. Guard: `regions.test.ts`
 * ("soleRegion").
 */
export function soleRegion(regions: readonly Region[]): Region | null {
  return regions.length === 1 ? regions[0]! : null;
}

/** The regions behind a choice, in `REGIONS` order. */
export function regionsOf(
  ids: readonly string[],
  regions: readonly Region[] = REGIONS,
): Region[] {
  return regions.filter((r) => ids.includes(r.id));
}

/**
 * The chosen regions Logjam offers a canyon-list import for: one offer each.
 * Guard: `regions.test.ts`.
 */
export function canyonRegionsOf(
  ids: readonly string[],
  regions: readonly Region[] = REGIONS,
): Region[] {
  return regionsOf(ids, regions).filter((region) => region.canyons !== null);
}

/**
 * Whether a user is asked where they canyon: only once there is a choice to
 * make. Guard: each client's region step and settings section tests.
 */
export function offersRegionChoice(
  regions: readonly Region[] = REGIONS,
): boolean {
  return regions.length > 1;
}

export type LonLatBox = {
  west: number;
  south: number;
  east: number;
  north: number;
};

/** The box of one point: the view of a map that has not yet said what it shows. */
export function pointBox(lon: number, lat: number): LonLatBox {
  return { west: lon, south: lat, east: lon, north: lat };
}

/**
 * The box around a region's borders. Throws for a region with none (`WORLD`),
 * which has no box. Guard: `regions.test.ts` ("bounds the border, and refuses a
 * region with none").
 */
export function regionBounds(region: Region): LonLatBox {
  const points = region.borders.flat();
  if (points.length === 0)
    throw new Error(`Region ${region.id} has no border to bound`);
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return {
    west: Math.min(...lons),
    south: Math.min(...lats),
    east: Math.max(...lons),
    north: Math.max(...lats),
  };
}

function inRing(ring: Ring, lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/**
 * Whether a point lies exactly on the ring's edge. `inRing` alone counts the
 * west and south edges in and the east and north ones out; `regionAt` counts
 * every edge in, as the worker's `covers` does. Guard: `regions.test.ts` and
 * `__fixtures__/area-region.json` ("centre exactly on simulated Utah's east edge").
 */
function onRing(ring: Ring, lon: number, lat: number): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    const cross = (lon - xi) * (yj - yi) - (lat - yi) * (xj - xi);
    if (
      cross === 0 &&
      lon >= Math.min(xi, xj) &&
      lon <= Math.max(xi, xj) &&
      lat >= Math.min(yi, yj) &&
      lat <= Math.max(yi, yj)
    )
      return true;
  }
  return false;
}

/** Whether segment p1–p2 crosses segment p3–p4. */
function crosses(
  [x1, y1]: readonly [number, number],
  [x2, y2]: readonly [number, number],
  [x3, y3]: readonly [number, number],
  [x4, y4]: readonly [number, number],
): boolean {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (d === 0) return false;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
  const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function ringTouchesBox(ring: Ring, box: LonLatBox): boolean {
  const corners = [
    [box.west, box.south],
    [box.east, box.south],
    [box.east, box.north],
    [box.west, box.north],
  ] as const;
  if (corners.some(([lon, lat]) => inRing(ring, lon, lat))) return true;
  if (
    ring.some(
      ([lon, lat]) =>
        lon >= box.west &&
        lon <= box.east &&
        lat >= box.south &&
        lat <= box.north,
    )
  )
    return true;
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return corners.some((c, k) => crosses(a, b, c, corners[(k + 1) % 4]!));
  });
}

/**
 * Whether a box and any of a region's borders share ground: a corner of one
 * inside the other, or an edge of each crossing. The box is read in every
 * world copy it spans (a map panned round the world reports longitudes past
 * ±180, a view over the date line has an edge past it, a view wider than a
 * turn spans several) against borders in [-180, 180]. Guard: `regions.test.ts`
 * ("regionTouchesBox across the date line").
 */
export function regionTouchesBox(region: Region, box: LonLatBox): boolean {
  const width = lonWidth(box.west, box.east);
  return region.borders.some((ring) => {
    let ringWest = Infinity;
    let ringEast = -Infinity;
    for (const [lon] of ring) {
      if (lon < ringWest) ringWest = lon;
      if (lon > ringEast) ringEast = lon;
    }
    const east = box.west + width;
    const first = Math.ceil((box.west - ringEast) / 360);
    const last = Math.floor((east - ringWest) / 360);
    for (let turn = first; turn <= last; turn++) {
      const shift = 360 * turn;
      if (
        ringTouchesBox(ring, {
          ...box,
          west: box.west - shift,
          east: east - shift,
        })
      )
        return true;
    }
    return false;
  });
}

/**
 * The areas of `areas` whose survey box shares ground with `region`'s border:
 * the ones a map or a save of that region draws from, the same test the
 * area-export check applies (`areaInTerrainRegion`). A box centred just
 * outside the border still counts. Guard: `regions.test.ts` ("areasInRegion").
 */
export function areasInRegion<
  A extends { coverage: readonly [number, number, number, number] },
>(region: Region | null, areas: readonly A[]): A[] {
  if (!region) return [];
  return areas.filter(({ coverage: [west, south, east, north] }) =>
    regionTouchesBox(region, { west, south, east, north }),
  );
}

/**
 * The region whose border holds a point (a point on the border counts), in
 * `REGIONS` order, or null. Never
 * `WORLD`, which has no border. Guard: `regions.test.ts` ("never returns the
 * world").
 */
export function regionAt(
  lon: number,
  lat: number,
  regions: readonly Region[] = REGIONS,
): Region | null {
  return regions.find((region) => regionHolds(region, lon, lat)) ?? null;
}

/**
 * Whether a region's border holds a point (a point on the border counts): the
 * test `regionAt` makes of each region, and the one a region's own height
 * sources answer by (`demSourceCovers`). `lon` is read as it is, in
 * [-180, 180], like the borders. Guard: `regions.test.ts` ("regionHolds").
 */
export function regionHolds(region: Region, lon: number, lat: number): boolean {
  return region.borders.some(
    (ring) => inRing(ring, lon, lat) || onRing(ring, lon, lat),
  );
}

/**
 * The region a sharpened area was filled from and is credited to: the one that
 * holds the centre of its survey box, which is how topo/regions.py
 * `region_of_area` picks it when the area is made. Not `areasInRegion`, which
 * asks where an area is drawn and counts every region its box touches. Guard:
 * `regions.test.ts` ("regionOfArea"), on the cases the worker's test reads.
 */
export function regionOfArea(
  [west, south, east, north]: readonly [number, number, number, number],
  regions: readonly Region[] = REGIONS,
): Region | null {
  return regionAt((west + east) / 2, (south + north) / 2, regions);
}

/**
 * Every region whose border shares ground with a box, in `REGIONS` order: what
 * covers a box that is saved, printed or exported.
 */
export function regionsTouching(
  box: LonLatBox,
  regions: readonly Region[] = REGIONS,
): Region[] {
  return regions.filter((region) => regionTouchesBox(region, box));
}

/** Whether a region declares a vector basemap or any Terrain archive. */
export function declaresAnything(region: Region): boolean {
  return (
    region.vector !== null ||
    Object.values(region.terrain).some((archive) => archive !== undefined)
  );
}

/**
 * The one region a map draws from: the one holding the view's centre, else the
 * first touching the view, else `world` when it declares anything, else null.
 * The view is read as a map reports it: longitudes past ±180, in any world
 * copy, are the ground they wrap to (`regionTouchesBox`). Guard:
 * `regions.test.ts`, the describe "a view panned round the world" ("reads a
 * view past the antimeridian by whole turns", "takes the region under the
 * centre, in whatever world copy the view is").
 * // ponytail: the vector basemap, the contours and the overlays of a map draw
 * from this one region, so with two regions on screen the one under the centre
 * wins. The hillshade, slope and 3D heights are drawn tile by tile, each from
 * the finest archive that holds it (`terrainTileSource`), so the tile fill
 * covers the one region in view over the world tier: a second region in the
 * same view draws from the world until the centre moves into it. Contours
 * wait on regions' own contour specs. Upgrade: a source per region per layer
 * for the rest.
 */
export function regionInView(
  view: LonLatBox,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): Region | null {
  return (
    regionAt(
      wrapLon(lonMid(view.west, view.east)),
      (view.south + view.north) / 2,
      regions,
    ) ??
    regionsTouching(view, regions)[0] ??
    (declaresAnything(world) ? world : null)
  );
}

/** A region that declares a place registry (ADR 0034): `placeSearch` is its CDN prefix. */
export type RegionWithRegistry = Region & { placeSearch: string };

/**
 * The regions that declare a place registry, in `REGIONS` order. Guard:
 * `regions.test.ts` ("regionsWithRegistry and regionWithRegistry").
 */
export function regionsWithRegistry(
  regions: readonly Region[] = REGIONS,
): RegionWithRegistry[] {
  return regions.filter((r): r is RegionWithRegistry => r.placeSearch !== null);
}

/**
 * The region with this id if it declares a place registry, else null. `id` is
 * `unknown` because a request body names it. Guard: `regions.test.ts`
 * ("regionsWithRegistry and regionWithRegistry").
 */
export function regionWithRegistry(
  id: unknown,
  regions: readonly Region[] = REGIONS,
): RegionWithRegistry | null {
  return regionsWithRegistry(regions).find((r) => r.id === id) ?? null;
}

/**
 * The region the map shows, when it has a place registry (ADR 0034), or null:
 * no registry answers here, and a client offers only the geocoder row. An
 * unknown view reads as none. Guard: `regions.test.ts` ("placeRegistryIn").
 */
export function placeRegistryIn(
  view: LonLatBox | null | undefined,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): RegionWithRegistry | null {
  const region = view ? regionInView(view, regions, world) : null;
  return region ? regionWithRegistry(region.id, [region]) : null;
}

/** A region's vector basemap archive, or null: the vector map is not available here. */
export function vectorIn(region: Region | null): VectorArchive | null {
  return region?.vector ?? null;
}

/**
 * The vector archive at this CDN path, in a region or the world, or null: no
 * one declares it now (a simulated region's, with the switch off). Guard:
 * `regions.test.ts` ("vectorArchiveAt").
 */
export function vectorArchiveAt(
  archivePath: string,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): VectorArchive | null {
  return (
    [...regions, world]
      .map(vectorIn)
      .find((archive) => archive?.archivePath === archivePath) ?? null
  );
}

/**
 * The vector archives a save of `box` clips: that of every region touching it,
 * else `world`'s when no region does, else none. Guard: `regions.test.ts`
 * ("vectorsTouching").
 */
export function vectorsTouching(
  box: LonLatBox,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): VectorArchive[] {
  const touching = regionsTouching(box, regions);
  return (touching.length > 0 ? touching : [world]).flatMap((region) => {
    const archive = vectorIn(region);
    return archive ? [archive] : [];
  });
}

/** A region's archive for a Terrain layer, or null: the layer is not available here. */
export function layerIn<K extends keyof RegionTerrain>(
  region: Region | null,
  key: K,
): NonNullable<RegionTerrain[K]> | null {
  return (region?.terrain[key] ?? null) as NonNullable<RegionTerrain[K]> | null;
}

/**
 * The credit of the world's heights where a region's archives hold them: past
 * the region's own data its heights and slope archives (and the hillshade, which
 * is its heights) are the world's heights, written there by
 * `topo/margin_fill.py`, and its contours there are cut from them (ADR 0055). Every reader that credits what a region's
 * archive shows adds this line to the region's, for the archive `layer` it
 * shows. Null where the world declares no heights (prod's, so nothing is
 * filled and nothing is added), where the region's archive is not declared
 * filled (`TerrainArchive.margin`; the world's own archives are not). Guard:
 * `regions.test.ts` ("worldFillCredit").
 */
export function worldFillCredit(
  region: Region | null,
  world: Region = WORLD,
  layer: "heights" | "slope" | "contours" = "heights",
): { credit: string; creditHtml: string } | null {
  const heights = layerIn(world, "heights");
  if (!region || !heights) return null;
  if (!layerIn(region, layer)?.margin) return null;
  return { credit: heights.credit, creditHtml: heights.creditHtml };
}
