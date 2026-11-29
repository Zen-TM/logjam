// The map's Terrain group: a tab of the layers control on both clients
// (`MAP_LAYERS`), one switch per layer of the shape of the ground, listed top
// of the map first (`TERRAIN_LAYER_KEYS` in terrain.ts, which both clients
// also stack them by).
import type { ContourSpec } from "../regions.js";
import { formatContourInterval } from "../units.js";
import type { ScreenContract } from "./types.js";
import { t } from "../i18n.js";
import { WEATHER } from "./weather.js";

export const MAP_TERRAIN = {
  id: "map.terrain",
  title: t`Terrain`,
  sections: [
    { key: "contours" },
    { key: "slope" },
    // Opened from the Slope row on Logjam Web, a row of its own on Logjam GPS.
    { key: "slopeBands" },
    { key: "hillshade" },
    // Only while a sharpened area of the user's has a vegetation layer.
    { key: "vegetation" },
    {
      key: "sharpenedAreas",
      on: "web",
      reason: t`Making a sharpened area, and deleting it from the account, is planning, done at home: Logjam GPS draws the ones the account has and, from Saved, shares one, saves it and deletes its device copy.`,
    },
  ],
  copy: {
    // Each client's `switchCopy.test.ts` ("keeps to the limit") holds the
    // switches' labels and hints to `SWITCH_COPY_MAX`.
    contours: t`Contours`,
    slope: t`Slope`,
    land: t`Land tenure`,
    hillshade: t`Hillshade`,
    vegetation: t`Vegetation`,
    sharpenedAreas: t`Sharpened areas`,
    // Behind the Sharpened areas row's help button, titled with its label.
    sharpenedAreasAbout: t`About sharpened areas`,
    sharpenedAreasLegend: t`A sharpened area redraws contours, slope and hillshade from LiDAR you supply, at the survey's own detail instead of the statewide layers'. It is yours alone until you share it with a friend.`,
    vegetationHint: t`Scrub density for bushbashing`,
    // Behind the Vegetation row's help button, titled with its label.
    vegetationAbout: t`About vegetation`,
    vegetationLegend: t`Scrub density for bushbashing: denser reads darker. Orange stripes mark ground burnt since the survey, so the scrub there may have changed.`,
    // Land tenure, Fire history and Coverage stack with this group, but their
    // rows are in `MAP_OVERLAYS` (Weather has a tab of its own): none is part
    // of the shape of the ground.
    // Behind that row's help button, titled with its label.
    landAbout: t`About land tenure`,
    // Each source's own caveat is the region's (`LandArchive.caveat`).
    landLegend: t`Each colour shows who holds the land, not whether you may enter it. Crossing private land is up to its owner.`,
    fire: t`Fire history`,
    // Behind that row's help button, titled with its label; the legend's rows
    // are `fireLegendRows`.
    fireAbout: t`About fire history`,
    fireLegend: t`Each area is coloured by how long since it last burnt: darkest within the year, fading out by 10 years. Older fires and ground with no recorded fire have no colour.`,
    coverage: t`Coverage`,
    // Behind that row's help button, titled with its label, over a picker of
    // the region's carriers and a swatch of the hatch.
    coverageAbout: t`About coverage`,
    coverageCarrier: t`Your carrier`,
    // In place of the row's switch until a carrier is picked: the overlay
    // draws one carrier's map, and there is no default.
    coverageChooseCarrier: t`Choose your carrier`,
    coverageLegend: t`Hatching marks where your carrier's own model predicts no mobile reception for a phone in your hand outdoors.`,
    // What "What is here?" says after the carrier; the first is the
    // legend's swatch too.
    coverageNoReception: t`no mobile reception`,
    // The legend row's heading: the same words as a sentence of their own.
    coverageNoReceptionRow: t`No mobile reception`,
    coverageReception: t`mobile reception`,
    weather: t`Weather`,
    // The Weather tab's (`MAP_LAYERS`): its switch, a picker of the stepped
    // `WEATHER_LAYERS` and one chip for the totals, and the chosen layer's key,
    // inline.
    weatherAbout: t`About the weather map`,
    weatherLayer: t`Show`,
    // The picker's one chip for the five rain totals, and the card's rail of
    // them (`WEATHER_PERIODS`, whose labels are the `period` of each total in
    // `WEATHER_LAYERS`): the chip says what they are, the card's group name says
    // what the chips on it choose.
    weatherTotals: t`Rain accumulation`,
    weatherPeriod: t`Rain accumulation period`,
    // Under the rail, only while a period is greyed: a run drops a total when
    // an hour it needs is missing, and a forecast total runs out
    // (`WEATHER_MAP.forecastTotalHours`).
    weatherPeriodMissing: t`A greyed period isn't in this run or has run out.`,
    weatherPast168: t`Past 7 days`,
    weatherPast72: t`Past 72 h`,
    weatherPast24: t`Past 24 h`,
    weatherNext24: t`Next 24 h`,
    weatherNext72: t`Next 72 h`,
    weatherLegend: t`ECMWF's forecast, coloured by what you pick. Drag the bar on the map to move through the week; past rain is the model's estimate of what fell, not a gauge's.`,
    // The model's limits, said beside the key they qualify: one sentence.
    weatherCaveat: t`Cells are about 9 km across, so this shows the big systems, not a storm over one catchment.`,
    // The bar over the map while Weather is on.
    weatherPlay: t`Play`,
    weatherPause: t`Pause`,
    weatherEarlier: t`Earlier`,
    weatherLater: t`Later`,
    // The X on the bar, and the layer's name on it (a press opens Layers).
    weatherHide: t`Hide the weather map`,
    weatherChoose: t`Choose what the weather map shows`,
    weatherLoading: t`Getting the weather map…`,
    weatherFailed: t`Couldn't get the weather map.`,
    weatherOutOfDate: WEATHER.copy.outOfDate,
    slopeBands: t`Slope bands`,
    // One sentence under each switch. Slope's colours are the account's bands,
    // so its key is `slopeLegendRows`, behind the row's help button. The
    // contours' is `terrainHint`'s: it names the region's own spacing.
    slopeHint: t`Coloured by steepness`,
    hillshadeHint: t`Ridges and gullies stand out`,
    slopeAbout: t`About slope`,
    slopeLegend: t`Steepness in degrees from flat. An easy walk is under 10°, a steep scramble around 30°, and a cliff 45° or more. Ground flatter than the first band has no colour.`,
    // At the top of the editor on both clients.
    slopeBandsIntro: t`Colour terrain based on how steep it is.`,
    // The Contours switch over a topographic sheet, which has its own.
    contoursPrinted: t`This map prints its own`,
    // The Hillshade switch over imagery.
    hillshadeImagery: t`The photos have their own shadows`,
    // A layer's switch where the ground on screen has no data for it.
    notHere: t`Not available here`,
  },
} as const satisfies ScreenContract;

/**
 * The sentence under a Terrain switch: Contours says the spacing of the region
 * in view, in the unit its archive is cut in ("A line every 10 m of height",
 * "A line every 40 ft of height"); the others are `copy`'s. Guard:
 * `contracts.test.ts` ("writes the contours' hint from the region's spec").
 */
export function terrainHint(
  key: "contours" | "slope" | "hillshade",
  spec: ContourSpec,
): string {
  return key === "contours"
    ? t`A line every ${formatContourInterval(spec)} of height`
    : MAP_TERRAIN.copy[`${key}Hint`];
}
