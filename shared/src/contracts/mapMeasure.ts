// THE MEASURE TOOL: points pressed onto the map, answered with how far it is
// along them and, where the terrain can be read, how much it climbs and drops.
// A toolbar over the map on Logjam GPS, a page beside it on Logjam Web
// (frontend/DESIGN.md §2).
//
// A measurement is a question, not a thing: nothing is saved, so leaving the
// tool asks nothing, and Clear is immediate. The points are the same draft the
// route tool edits (`routeDraft.ts`), so undo, drag, delete and snapping are
// the route tool's.
import { routeLengthM, type RoutePoint } from "../routeValidation.js";
import { PAIRED_STAT_LABELS } from "../statPairs.js";
import { formatDistanceM } from "../trackStats.js";
import {
  formatHeight,
  formatHeightRange,
  formatHeightSpoken,
} from "../units.js";
import type { IconIdea } from "../icons.js";
import type { SnapMode } from "../snapToPath.js";
import type { ContractPlatform, ScreenContract } from "./types.js";
import { plural, t } from "../i18n.js";

export const MAP_MEASURE = {
  id: "map.measure",
  question: t`How far is it along this line?`,
  /** The tool's name: its button in the tools tray and its page's title. */
  title: t`Measure distance`,
  sections: [
    { key: "distance" },
    // Both read the terrain, so both are absent until it has been read:
    // offline they never arrive, and a dash would sit there looking broken.
    { key: "ascent" },
    { key: "descent" },
  ],
  copy: {
    distance: t`Distance`,
    ascent: PAIRED_STAT_LABELS.ascent,
    descent: PAIRED_STAT_LABELS.descent,
    /** After the lowest–highest range: "412–655 m above sea level". */
    aboveSeaLevel: t`above sea level`,
    readingTerrain: t`Reading the terrain…`,
    snap: t`Snap to`,
    fromHere: t`Measure from here`,
  },
} as const satisfies ScreenContract;

/** The glyph on the tool's button and on every verb that arms it. */
export const MAP_MEASURE_ICON: IconIdea = "measure";

/**
 * What the next segment of a drawn line follows, in the order each client lists
 * it: the measure tool's and the route tool's setting, so one set of words.
 * Short on purpose: the folded button on Logjam GPS repeats the label, and its
 * row has room for about fifteen characters (`mapSnapButtonLabel`).
 */
export const MAP_SNAP_OPTIONS: readonly { value: SnapMode; label: string }[] = [
  { value: "off", label: t`Nothing` },
  { value: "trails", label: t`Trails` },
  { value: "waterways", label: t`Creeks` },
  { value: "both", label: t`Both` },
];

/**
 * The snap button's own text. The picker folds away between uses, so the
 * remembered choice is on the button, not only inside it. It reads the
 * picker's own label, so the two cannot name a mode differently. Guards:
 * `mapMeasure.test.ts` (each mode reads differently, as its option does) and
 * `mobile/src/map/snapWiring.test.ts` (the panel's button uses it).
 */
export function mapSnapButtonLabel(mode: SnapMode): string {
  const label = MAP_SNAP_OPTIONS.find((option) => option.value === mode)?.label;
  return t`Snap: ${label ?? ""}`;
}

/** Shown until the first point lands. Differs only by how each medium presses. */
export const MAP_MEASURE_START_NOTE: Record<ContractPlatform, string> = {
  web: t`Click the map to measure`,
  gps: t`Tap the map to measure`,
};

type MeasureVerbDeclaration = {
  id: string;
  icon: IconIdea;
  label: string;
  on?: ContractPlatform;
  reason?: string;
  /** Not built yet on the other client; never with a `reason`. */
  gap?: string;
};

/** In the order each client draws them. */
export const MAP_MEASURE_VERBS = [
  { id: "undo", icon: "undo", label: t`Undo the last change` },
  // Empties the points and stays in the tool; undoable. The trash glyph means
  // this and only this on both clients.
  { id: "clear", icon: "delete", label: t`Clear all points` },
  {
    id: "leave",
    icon: "close",
    label: t`Close the tool`,
    on: "gps",
    reason: t`Logjam Web's tool is a page in the panel, and a page is left by the × its hero draws.`,
  },
] as const satisfies readonly MeasureVerbDeclaration[];

export type MapMeasureVerbId = (typeof MAP_MEASURE_VERBS)[number]["id"];

export type MapMeasureVerb = {
  id: MapMeasureVerbId;
  icon: IconIdea;
  label: string;
};

/** The verbs one client has, in the order it draws them. */
export function mapMeasureVerbs(platform: ContractPlatform): MapMeasureVerb[] {
  return (MAP_MEASURE_VERBS as readonly MeasureVerbDeclaration[])
    .filter((verb) => verb.on == null || verb.on === platform)
    .map((verb) => ({
      id: verb.id as MapMeasureVerbId,
      icon: verb.icon,
      label: verb.label,
    }));
}

/** "1 point", "3 points": the user's own presses, never snapped filler. */
export function mapMeasurePointsLabel(anchorCount: number): string {
  return plural(anchorCount, "# point", "# points");
}

/** What the terrain under the line said, as either client's profile holds it. */
export type MapMeasureTerrain = {
  gainM: number;
  lossM: number;
  minM: number | null;
  maxM: number | null;
};

export type MapMeasureFact = {
  key: (typeof MAP_MEASURE.sections)[number]["key"];
  label: string;
  value: string;
  /** For a screen reader, where the figure leans on an arrow. */
  spoken?: string;
};

/**
 * "Ascent 212 metres", or "Ascent 696 feet" for a reader on imperial units.
 * Each is a whole message, so a language can word and order it on its own;
 * guard: `contracts.test.ts` ("keeps the ascent and descent sentences apart").
 */
function spokenHeight(kind: "ascent" | "descent", metres: number): string {
  const height = formatHeightSpoken(metres);
  return kind === "ascent" ? t`Ascent ${height}` : t`Descent ${height}`;
}

/**
 * The figures for a measurement, in order. Distance is a dash until the line
 * has two ends; ascent and descent appear only once `terrain` has been read.
 */
export function mapMeasureFacts(input: {
  points: readonly RoutePoint[];
  terrain: MapMeasureTerrain | null;
}): MapMeasureFact[] {
  const { points, terrain } = input;
  const copy = MAP_MEASURE.copy;
  const facts: MapMeasureFact[] = [
    {
      key: "distance",
      label: copy.distance,
      value: points.length >= 2 ? formatDistanceM(routeLengthM(points)) : "—",
    },
  ];
  if (terrain) {
    facts.push(
      {
        key: "ascent",
        label: copy.ascent,
        value: `↑ ${formatHeight(terrain.gainM)}`,
        spoken: spokenHeight("ascent", terrain.gainM),
      },
      {
        key: "descent",
        label: copy.descent,
        value: `↓ ${formatHeight(terrain.lossM)}`,
        spoken: spokenHeight("descent", terrain.lossM),
      },
    );
  }
  return facts;
}

/** "412–655 m": the lowest and highest ground under the line, or null. */
export function mapMeasureRange(
  terrain: MapMeasureTerrain | null,
): string | null {
  if (terrain?.minM == null || terrain.maxM == null) return null;
  return formatHeightRange(terrain.minM, terrain.maxM);
}
