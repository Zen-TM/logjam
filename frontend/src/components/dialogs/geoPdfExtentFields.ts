// Pure helpers for the GeoPdfDialog extent inputs.
//
// The four extent fields are free-text numeric inputs whose displayed value
// depends on the coord mode: WGS84 degrees in "latlon", metres of the grid of
// the ground the extent covers in "enNorthing" (MGA2020 in NSW, NZTM2000 in
// New Zealand, UTM elsewhere: `sheetGrid`). A typed value must be parsed in
// the active coord mode (rather than fed straight to degree-based helpers),
// and inverted or non-numeric values are surfaced inline with validation
// errors:
//   - parseExtentField: raw string → WGS84 degrees honouring the coord mode
//     (inverse grid projection, paired with the same corner the display uses);
//   - extentFieldErrors: per-field inline messages (number required, lat/lng
//     range, North > South, East > West — sign-correct comparisons only, no
//     hemisphere assumptions).

import {
  areaExportGrid,
  areaExportRegion,
  boxCentre,
  GRID_NAMES,
  gridNamedAt,
  hasExportArchives,
  REGIONS,
  soleRegion,
  t,
  WORLD,
  worldFillCredit,
  type AreaBbox,
  type ExtentState,
  type GridId,
  type Region,
} from "@logjam/shared";
import { sheetGrid } from "../../geoPdf/sheetGrid";

export type ExtentFieldKey = "n" | "s" | "e" | "w";
export type ExtentFieldValues = Record<ExtentFieldKey, string>;
export type ExtentFieldErrors = Record<ExtentFieldKey, string | null>;
/** The edges and how they are typed: a GeoPDF's extent, or a free box. */
type Edges = Pick<
  ExtentState,
  "north" | "south" | "east" | "west" | "coordMode"
>;

function rawToNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const v = Number(trimmed);
  return Number.isFinite(v) ? v : null;
}

/**
 * Convert one field's raw string into WGS84 degrees per the coord mode.
 * Returns null when the value is not a finite number.
 *
 * E/N mode inverts exactly the projection the display uses: the dialog shows
 * N as the northing of the (north, west) corner, S of (south, east), E as the
 * easting of (north, east), W of (south, west) — so the typed metre value is
 * paired with the current corner's other coordinate and inverse-projected in
 * the one zone at the extent's centre, as the printed grid is.
 */
export function parseExtentField(
  field: ExtentFieldKey,
  raw: string,
  state: Edges,
): number | null {
  const v = rawToNumber(raw);
  if (v === null) return null;
  if (state.coordMode === "latlon") return v;

  const grid = sheetGrid(state);
  switch (field) {
    case "n":
      return grid.fromGrid(grid.toGrid(state.north, state.west).easting, v).lat;
    case "s":
      return grid.fromGrid(grid.toGrid(state.south, state.east).easting, v).lat;
    case "e":
      return grid.fromGrid(v, grid.toGrid(state.north, state.east).northing)
        .lon;
    case "w":
      return grid.fromGrid(v, grid.toGrid(state.south, state.west).northing)
        .lon;
  }
}

/**
 * One field's text for the edges as they stand: degrees in "latlon", grid
 * metres in "enNorthing", at the corner `parseExtentField` pairs it with, so
 * parsing the text gives the edge back (geoPdfExtentFields.test.ts).
 */
export function extentFieldText(field: ExtentFieldKey, state: Edges): string {
  const [lat, lon] = {
    n: [state.north, state.west],
    s: [state.south, state.east],
    e: [state.north, state.east],
    w: [state.south, state.west],
  }[field];
  const latitude = field === "n" || field === "s";
  if (state.coordMode === "latlon") return (latitude ? lat : lon).toFixed(6);
  const en = sheetGrid(state).toGrid(lat, lon);
  return (latitude ? en.northing : en.easting).toFixed(1);
}

/** The grid the copy names for these edges: the one the Layers popover names for the same ground. */
const gridOf = (
  state: Pick<ExtentState, "north" | "south" | "east" | "west">,
) => gridNamedAt(boxCentre(state));

/** What the E/N chip says it is: the grid printed on the maps of the ground the extent covers. */
export function coordTooltip(
  state: Pick<ExtentState, "north" | "south" | "east" | "west">,
): string {
  switch (gridOf(state)) {
    case "mga2020":
      return t`Lat/Lon is what a GPS shows you. E/N is the MGA2020 grid, the one printed on NSW topo maps.`;
    case "nztm2000":
      return t`Lat/Lon is what a GPS shows you. E/N is the NZTM2000 grid, the one printed on New Zealand topo maps.`;
    case "utm":
      return t`Lat/Lon is what a GPS shows you. E/N is the UTM grid, the one printed on topo maps in much of the world.`;
  }
}

const LAT_FIELDS: ExtentFieldKey[] = ["n", "s"];

/**
 * A latitude must be within ±90. A longitude must be within 180° of the
 * extent's centre, not within ±180: the extent follows the map into another
 * world copy, and its edges there read past 180.
 */
function rangeError(
  field: ExtentFieldKey,
  deg: number,
  grid: string | null,
  centreLon: number,
): string | null {
  if (LAT_FIELDS.includes(field)) {
    if (deg < -90 || deg > 90) {
      return grid === null
        ? t`Must be between -90 and 90`
        : t`Not a valid ${grid} northing`;
    }
  } else if (!(Math.abs(deg - centreLon) <= 180)) {
    return grid === null
      ? t`Must be between -180 and 180`
      : t`Not a valid ${grid} easting`;
  }
  return null;
}

/**
 * Validate all four extent fields together. Returns a message per field, or
 * null when that field is fine. Cross-field problems surface once, on the
 * North / East field respectively.
 */
export function extentFieldErrors(
  values: ExtentFieldValues,
  state: Edges,
): ExtentFieldErrors {
  const grid = state.coordMode === "latlon" ? null : GRID_NAMES[gridOf(state)];
  const centreLon = boxCentre(state).lon;
  const errors: ExtentFieldErrors = { n: null, s: null, e: null, w: null };
  const degrees: Record<ExtentFieldKey, number | null> = {
    n: null,
    s: null,
    e: null,
    w: null,
  };

  for (const field of ["n", "s", "e", "w"] as ExtentFieldKey[]) {
    const deg = parseExtentField(field, values[field], state);
    if (deg === null) {
      errors[field] = t`Enter a number`;
      continue;
    }
    errors[field] = rangeError(field, deg, grid, centreLon);
    if (errors[field] === null) degrees[field] = deg;
  }

  // Sign-correct orientation checks (work in both hemispheres; grid northings/
  // eastings compare the same way after conversion to degrees).
  if (degrees.n !== null && degrees.s !== null && degrees.n <= degrees.s) {
    errors.n = t`Must be north of the South value`;
  }
  if (degrees.e !== null && degrees.w !== null && degrees.e <= degrees.w) {
    errors.e = t`Must be east of the West value`;
  }

  return errors;
}

export function hasExtentFieldError(errors: ExtentFieldErrors): boolean {
  return (
    errors.n !== null ||
    errors.s !== null ||
    errors.e !== null ||
    errors.w !== null
  );
}

/** Inline error for the scale denominator field ("1 : N"). */
export function scaleFieldError(raw: string): string | null {
  const v = rawToNumber(raw);
  if (v === null) return t`Enter a number`;
  if (v < 1) return t`Must be at least 1`;
  return null;
}

/** What a GIS reads a grid's EPSG code as: its datum and projection. */
const GRID_LABELS: Record<GridId, string> = {
  mga2020: "GDA2020 / MGA",
  nztm2000: "NZGD2000 / NZTM 2000",
  utm: "WGS 84 / UTM",
};

/**
 * The grid a GIS file is in, as a GIS reads it: the box's export grid
 * (`areaExportGrid`, the one the worker uses). With no box yet, the one
 * declared region's grid (`gridNamedAt`: prod reads "GDA2020 / MGA" as it
 * always has), and null with two or more, where it follows the ground.
 * Guards: `geoPdfExtentFields.test.ts`, "names the grid a GIS file is in".
 */
export function exportGridLabel(
  area: AreaBbox | null,
  regions: readonly Region[] = REGIONS,
): string | null {
  if (area) return GRID_LABELS[areaExportGrid(area, regions)];
  return regions.length === 1 ? GRID_LABELS[gridNamedAt(null, regions)] : null;
}

/**
 * Where an export's heights come from, for the panel's caveat: the box's
 * export region's `heightsSource`; with no box yet, the one export region's;
 * otherwise (several regions, or a box over none) it says so without a name.
 * Where the region's heights archive is declared filled with the world's
 * heights and the world declares heights (`worldFillCredit`), the world's
 * source is named beside it: the export reads the archive the fill is in.
 * Guards: `geoPdfExtentFields.test.ts`, "names where an export's heights come from".
 */
export function exportSourceLabel(
  area: AreaBbox | null,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): string {
  const region = area
    ? areaExportRegion(area, regions)
    : soleRegion(regions.filter(hasExportArchives));
  if (!region) return t`the terrain data of the area you choose`;
  return worldFillCredit(region, world)
    ? t`${region.heightsSource} and ${world.heightsSource}`
    : region.heightsSource;
}
