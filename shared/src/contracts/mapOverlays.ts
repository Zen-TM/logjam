// The map's Overlays list: the rows of the layers sheet's (Logjam GPS) and
// popover's (Logjam Web) Overlays tab, in order. Logjam Web's rows are the
// list; Logjam GPS draws the same ones and may refine a row with sub-switches
// under it, declared below, each saying what it refines.
//
// A row's switch draws or hides that kind of thing on the map. Whose a thing is
// never splits a row: "mine" and "shared with me" are the same kind of thing
// drawn the same way, and the pin itself says whose it is. Under a row, both
// clients draw the sub-switches declared below.
import { GRID_NAMES, type GridId } from "../grids.js";
import { wrapLon } from "../placeGeo.js";
import { REGIONS, regionAt, type Region } from "../regions.js";
import { GAUGES } from "./gauges.js";
import { MAP_LAYERS } from "./mapLayers.js";
import { MAP_TERRAIN } from "./mapTerrain.js";
import type { ScreenContract } from "./types.js";
import type { WayKind } from "./ways.js";
import { t } from "../i18n.js";

export const MAP_OVERLAYS = {
  id: "map.overlays",
  sections: [
    { key: "places" },
    { key: "ways" },
    {
      key: "geoPdfs",
      on: "gps",
      reason: t`A GeoPDF is imported onto the phone and drawn by its own switch there; Logjam Web makes them but does not draw them.`,
    },
    { key: "land" },
    { key: "fire" },
    { key: "coverage" },
    { key: "gauges" },
    { key: "mgaGrid" },
    { key: "importFile" },
  ],
  copy: {
    places: MAP_LAYERS.copy.places,
    ways: MAP_LAYERS.copy.ways,
    land: MAP_TERRAIN.copy.land,
    fire: MAP_TERRAIN.copy.fire,
    coverage: MAP_TERRAIN.copy.coverage,
    gauges: GAUGES.copy.overlay,
    geoPdfs: t`GeoPDF maps`,
    importFile: MAP_LAYERS.copy.importFile,
  },
} as const satisfies ScreenContract;

/**
 * The grid the overlay is named for at `at`, the view's centre (`gridZonesFor`
 * picks its grid the same way): the region's there. Where the centre is in no
 * region, one declared region still names its own grid (MGA2020 is the grid of
 * all Australia, so prod reads "MGA" wherever the map is) and two or more name
 * UTM, the grid drawn there. With no view yet it names the first region's grid.
 * Guard: `contracts.test.ts`, "the grid row's title".
 */
export function gridNamedAt(
  at: { lon: number; lat: number } | null,
  regions: readonly Region[] = REGIONS,
): GridId {
  const only = regions.length === 1 ? regions[0] : undefined;
  return at
    ? ((regionAt(wrapLon(at.lon), at.lat, regions) ?? only)?.grid ?? "utm")
    : (regions[0]?.grid ?? "utm");
}

/** The grid row's title: "MGA grid" in NSW. */
export function gridOverlayTitle(
  at: { lon: number; lat: number } | null,
  regions: readonly Region[] = REGIONS,
): string {
  return t`${GRID_NAMES[gridNamedAt(at, regions)]} grid`;
}

/**
 * What a fresh install draws, on both clients: the user's own pins, and
 * nothing that fetches a public file (river gauges) or draws across every map
 * (the map grid) until it is asked for. Ways are left out: they are the
 * sub-switches below. Guards: `contracts.test.ts`, and each
 * client's test that a fresh install reads these.
 */
export const MAP_OVERLAY_DEFAULTS: Readonly<
  Record<"places" | "gauges" | "mgaGrid", boolean>
> = {
  places: true,
  gauges: false,
  mgaGrid: false,
};

/**
 * Sub-switches under a row, one level deep, on both clients. Logjam Web draws no
 * trip's route file on its map, so it has no "Trip routes".
 */
export const MAP_OVERLAY_REFINEMENTS = {
  places: {
    // One per place type, from the user's own vocabulary, then the one axis
    // that crosses every type.
    sharedWithMe: t`Shared with me`,
    // Each place's points, from a zoom.
    points: t`Place points`,
  },
  ways: {
    routes: t`My routes`,
    placeRoutes: t`Place routes`,
    tripRoutes: t`Trip routes`,
    importedWays: t`Imported ways`,
    tracks: t`Tracks`,
  },
} as const;

/** The Ways sub-switches a way can be under: a trip's route file is no way. */
export type WayOverlay = Exclude<
  keyof typeof MAP_OVERLAY_REFINEMENTS.ways,
  "tripRoutes"
>;

export const WAY_OVERLAYS: readonly WayOverlay[] = [
  "routes",
  "placeRoutes",
  "importedWays",
  "tracks",
];

/**
 * Which switch draws a way. A route splits by what it belongs to, not by how it
 * was made: on a place, it is the place's. Guard: `contracts.test.ts`, "which
 * Ways switch draws a way".
 */
export function wayOverlayOf(
  kind: WayKind,
  placeId: string | null | undefined,
): WayOverlay {
  if (kind === "track") return "tracks";
  if (kind === "import") return "importedWays";
  return placeId == null ? "routes" : "placeRoutes";
}
