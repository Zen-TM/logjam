// What each statewide overlay's row says and what the legend behind its help
// button holds, on both clients: one declaration, so the two legends never
// drift, and each client draws any overlay's row and legend the same way
// (Logjam Web `OverlayLegendRow`; Logjam GPS `overlayRow` and
// `OverlayLegendSheet` in `MapLayersSheet.tsx`).
import { MAP_TERRAIN } from "./contracts/mapTerrain.js";
import { MAP_INK } from "./designTokens.js";
import { COVERAGE_HATCH_IMAGE, COVERAGE_HATCH_URIS } from "./coverage.js";
import { FIRE_RAMP, fireLegendRows } from "./fireHistory.js";
import { REGIONS, layerIn, type Region } from "./regions.js";
import type { OverlayTerrainKey } from "./terrain.js";
import {
  WEATHER_LAYER_DEFAULT,
  WEATHER_LAYERS,
  WEATHER_MAP,
  WEATHER_TOTALS_CHIP,
  isWeatherTotal,
  weatherChip,
  weatherChipLayer,
  weatherLegendRows,
} from "./weatherMap.js";

export type OverlayLegend = {
  /** The row's label and the legend's title. */
  title: string;
  /** The help button's label. */
  about: string;
  /** The row's glyph tile. */
  hue: string;
  /** What the colours mean, first in the legend. */
  intro: string;
  /**
   * The key, a swatch per row, in the order the legend lists them: the
   * colour, with `pattern` (an image drawn at `COVERAGE_HATCH_PIXEL_RATIO`)
   * over it. Logjam Web draws it at the map's scale; Logjam GPS's RN `Image`
   * tiles it at device pixels, so its swatch is finer than its map.
   */
  rows: readonly { label: string; colour: string; pattern?: string }[];
  /**
   * The key for a value of `choice`, where the key changes with it (Weather's
   * layer); `rows` is the default choice's.
   */
  rowsFor?: (
    choice: string | undefined,
  ) => readonly { label: string; colour: string }[];
  /**
   * A setting of what the overlay draws, picked at the top of its legend and
   * named under its row: Coverage's carrier. The value is the client's.
   */
  choice?: {
    label: string;
    /**
     * The row's one button until a value is picked: it opens the legend.
     * Absent where a value is always picked (Weather's layer has a default).
     */
    choose?: string;
    options: readonly { value: string; label: string }[];
    /**
     * Where the stored value is finer than the options (Weather's five totals
     * are one option): `chip` is the option a stored value shows as, `pick`
     * the value to store when an option is pressed with `stored` held, and
     * `label` the stored value's own name.
     */
    stored?: {
      chip: (stored: string | null | undefined) => string;
      pick: (
        chip: string,
        stored: string | null | undefined,
        /** What the source has now (Weather's `file.totals`), if known. */
        available?: readonly string[] | null,
      ) => string;
      label: (stored: string | undefined) => string | undefined;
    };
  };
  /** What the source gets wrong, said beside the key it qualifies. */
  caveat: string;
  /** The data's licence credit, which the legend shows in full. */
  credit: string;
};

const copy = MAP_TERRAIN.copy;

/**
 * The legends of the overlays a region has an archive for: a key is absent
 * where the region lacks the layer. Land, Fire history and Coverage say the
 * region's own caveat and credit; Weather's are the model's, the same wherever
 * it is drawn.
 */
export function overlayLegends(
  region: Region | null,
): Partial<Record<OverlayTerrainKey, OverlayLegend>> {
  const weather = layerIn(region, "weather");
  const land = layerIn(region, "land");
  const fire = layerIn(region, "fire");
  const coverage = layerIn(region, "coverage");
  return {
    ...(weather && {
      weather: {
        title: copy.weather,
        about: copy.weatherAbout,
        hue: weatherLegendRows("rain")[1]!.colour,
        intro: copy.weatherLegend,
        rows: weatherLegendRows(WEATHER_LAYER_DEFAULT),
        rowsFor: (choice) =>
          weatherLegendRows(
            WEATHER_LAYERS.find((l) => l.key === choice)?.key ??
              WEATHER_LAYER_DEFAULT,
          ),
        choice: {
          label: copy.weatherLayer,
          options: [
            ...WEATHER_LAYERS.filter((l) => !isWeatherTotal(l)).map(
              ({ key, label }) => ({ value: key as string, label }),
            ),
            { value: WEATHER_TOTALS_CHIP, label: copy.weatherTotals },
          ],
          stored: {
            chip: weatherChip,
            pick: weatherChipLayer,
            label: (stored) =>
              WEATHER_LAYERS.find((l) => l.key === stored)?.label,
          },
        },
        caveat: copy.weatherCaveat,
        credit: WEATHER_MAP.credit,
      },
    }),
    ...(land && {
      land: {
        title: copy.land,
        about: copy.landAbout,
        hue: land.classes[0].colour,
        intro: copy.landLegend,
        rows: land.classes.map(({ name, colour }) => ({ label: name, colour })),
        caveat: land.caveat,
        credit: land.credit,
      },
    }),
    ...(fire && {
      fire: {
        title: copy.fire,
        about: copy.fireAbout,
        hue: FIRE_RAMP[0].colour,
        intro: copy.fireLegend,
        rows: fireLegendRows(),
        caveat: fire.caveat,
        credit: fire.credit,
      },
    }),
    ...(coverage && {
      coverage: {
        title: copy.coverage,
        about: copy.coverageAbout,
        hue: MAP_INK.casing,
        intro: copy.coverageLegend,
        // Over the light land of a basemap, as the hatch is drawn on the map.
        rows: [
          {
            label:
              copy.coverageNoReception[0]!.toUpperCase() +
              copy.coverageNoReception.slice(1),
            colour: MAP_INK.label,
            pattern: COVERAGE_HATCH_URIS[COVERAGE_HATCH_IMAGE],
          },
        ],
        choice: {
          label: copy.coverageCarrier,
          choose: copy.coverageChooseCarrier,
          options: coverage.carriers.map(({ id, name }) => ({
            value: id,
            label: name,
          })),
        },
        caveat: coverage.caveat,
        credit: coverage.credit,
      },
    }),
  };
}

/**
 * The home region's legends (the first in `REGIONS`), for a row whose layer the
 * region in view lacks and for the screens that do not ask the region in view.
 */
export const OVERLAY_LEGENDS = overlayLegends(REGIONS[0]) as Readonly<
  Record<OverlayTerrainKey, OverlayLegend>
>;

/** The key `legend` shows for `choice`: its own for that value, if it has one. */
export function overlayLegendRows(
  legend: OverlayLegend,
  choice: string | null | undefined,
): OverlayLegend["rows"] {
  return legend.rowsFor?.(choice ?? undefined) ?? legend.rows;
}

/**
 * Whether `legend`'s row offers its choice (one button that opens the legend)
 * in place of its switch: it has a choice, and nothing is picked yet. Both
 * clients draw the row from this, and a pick made while it holds turns the
 * overlay on, since the button was the request for it.
 */
export function overlayAwaitsChoice(
  legend: OverlayLegend,
  value: string | null | undefined,
): boolean {
  return legend.choice?.choose !== undefined && value === null;
}

/** The label of the option `value` names in `legend`'s choice, if it has one. */
export function overlayChoiceLabel(
  legend: OverlayLegend,
  value: string | undefined,
): string | undefined {
  const { choice } = legend;
  return (
    choice?.stored?.label(value) ??
    choice?.options.find((o) => o.value === value)?.label
  );
}

/** The option of `legend`'s choice that the stored `value` shows as. */
export function overlayChoiceOption(
  legend: OverlayLegend,
  value: string | null | undefined,
): string {
  return legend.choice?.stored?.chip(value) ?? value ?? "";
}

/** The value to store when `option` is pressed with `value` stored. */
export function overlayChoicePick(
  legend: OverlayLegend,
  option: string,
  value: string | null | undefined,
  available?: readonly string[] | null,
): string {
  return legend.choice?.stored?.pick(option, value, available) ?? option;
}
