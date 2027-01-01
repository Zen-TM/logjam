// "WHAT IS HERE?": the small panel a press on empty map opens — a sheet on
// Logjam GPS's map, a popover anchored at the point on Logjam Web's. The map
// answers where things are; this answers what a spot you are only pointing at
// is: where it is, how high, and (with a fix) how far and which way from you,
// then one Options button that opens the things worth doing about it.
//
// The facts are one declaration both clients draw (`mapPointFacts`); the verbs
// are declared once with the client that has each. A tap asks and a
// press-and-hold commits (shared/DESIGN.md §3): the tap panel shows the facts
// and puts every verb behind Options, so the question is never crowded by the
// answers. The coordinates copy where they are pressed; there is no verb for it.
//
// PRIVACY (shared/DESIGN.md §13): a coordinate and a distance-from-me belong on
// a DETAIL surface, which is what this is: the user asked about this exact
// spot. Nothing here is logged, toasted or persisted; the point lives in the
// map's state until the panel is dismissed.
import { gridReferenceAt, type GridReferencePart } from "../grids.js";
import { t } from "../i18n.js";
import { haversineMeters } from "../placeGeo.js";
import type { Region } from "../regions.js";
import { formatHeight, formatWholeDistance } from "../units.js";
import { gaugeAgo } from "./gauges.js";
import {
  compassPointFor,
  formatDistanceM,
  initialBearingDegrees,
} from "../trackStats.js";
import type { IconIdea } from "../icons.js";
import { MAP_MEASURE, MAP_MEASURE_ICON } from "./mapMeasure.js";
import type { ContractPlatform, ScreenContract } from "./types.js";
import { WEATHER } from "./weather.js";
import {
  WEATHER_MAP,
  weatherLayer,
  type WeatherLayerKey,
} from "../weatherMap.js";
import { weatherValueText } from "../weatherPoint.js";

export const MAP_POINT = {
  id: "map.point",
  question: t`What is at this spot?`,
  title: t`This point`,
  sections: [
    { key: "position" },
    // In the grid of the ground at the point (grids.ts): what a guidebook
    // gives, so a spot can be checked against one.
    { key: "gridReference" },
    { key: "elevation" },
    // The fix itself, when the point IS the viewer's own position (a press on
    // the location arrow on Logjam GPS).
    {
      key: "accuracy",
      on: "gps",
      reason: t`a call for help is made from the field`,
    },
    {
      key: "fixAge",
      on: "gps",
      reason: t`a call for help is made from the field`,
    },
    // Both need a location fix the device ALREADY has: neither client asks for
    // one to show them.
    { key: "distance" },
    { key: "bearing" },
    // From the API's point route on Logjam Web and from the DEM tiles on
    // Logjam GPS; both say nothing where the fine DEM cannot tell.
    { key: "slope" },
    // How detailed the height is, from the source that gave it
    // (`heightDetail`). A whole line below Elevation and Slope: beside
    // Elevation its sentence widens Logjam Web's panel as it arrives.
    { key: "detail" },
    // Read from the Land overlay's own archive at the point, whether or not
    // the overlay is on (`landAtPoint`): a byte range of our own archive or of
    // the clip saved on the phone, so no coordinate goes anywhere for this.
    { key: "land" },
    // The same, from the Fire history archive.
    { key: "fire" },
    // And from the Coverage archive's, for the carrier the user picked.
    { key: "coverage" },
    // The Weather overlay's own value, from the archive it draws and only
    // while it is on: not the forecast behind Options, which is Open-Meteo's
    // for this height.
    { key: "weatherMap" },
  ],
  copy: {
    position: t`Coordinates`,
    gridReference: t`Grid reference`,
    elevation: t`Elevation`,
    detail: t`Detail`,
    distance: t`Distance`,
    bearing: t`Bearing`,
    slope: t`Slope`,
    land: t`Land tenure`,
    fire: t`Last burnt`,
    coverage: t`Coverage`,
    // Under the weather map's figure: where it comes from, so it is never
    // read as the forecast "Show the weather here" gives for this height.
    // A getter, so the cell's size is written in the units chosen when it is read.
    get weatherMapHint() {
      return t`Weather map, ${formatWholeDistance(WEATHER_MAP.cellKm * 1000)} cell`;
    },
    accuracy: t`Accuracy`,
    fixAge: t`Updated`,
    // The title when the point is the viewer's own fix.
    fixTitle: t`Your position`,
    // The press-and-hold sheet's title: what can go at the point.
    holdTitle: t`What goes here?`,
    // The one button on the tap panel that opens the verbs, and their title.
    options: t`Options`,
    backToPoint: t`Back to this point`,
    notReported: t`Not reported`,
    // The receiver's own height, when no terrain figure arrives for a fix.
    gpsAltitude: t`GPS altitude`,
    elevationChecking: t`Checking…`,
    // Says which of the reasons it is: a "—" opened in a gorge reads as a bug
    // rather than as the terrain being a connection away.
    elevationNeedsConnection: t`Needs a connection`,
    // The marker verb's subtitle once "synced" is not yet true: the phone is
    // offline, a change is still queued, or there is no account to sync to.
    markerSavedHere: t`Saved on this phone`,
    coordinatesCopied: t`Coordinates copied.`,
    coordinatesCopyFailed: t`Couldn't copy the coordinates.`,
    gridReferenceCopied: t`Grid reference copied.`,
    gridReferenceCopyFailed: t`Couldn't copy the grid reference.`,
  },
} as const satisfies ScreenContract;

/** Location search has one placeholder on both clients. */
export const MAP_SEARCH_PLACEHOLDER = t`Search places and locations`;

/** The words that differ only by how each medium presses. */
export const MAP_POINT_NO_FIX_NOTE: Record<ContractPlatform, string> = {
  web: t`Press the locate button to see the distance.`,
  gps: t`Tap the locate button to see the distance.`,
};

type PointVerbDeclaration = {
  id: string;
  icon: IconIdea;
  label: string;
  subtitle?: string;
  /**
   * Also offered straight from the press-and-hold sheet (Logjam GPS). Logjam
   * Web has no hold: a right-click opens the point panel on Options. `on` and
   * its reason or gap describe the client that has the verb at all, Options
   * included.
   */
  hold?: ContractPlatform;
  /** Left out when the point is the viewer's own position: there is nowhere
   *  to navigate to from where they stand. */
  notAtFix?: true;
} & (
  | { on?: undefined; reason?: undefined }
  // Only one client has it, and `reason` says why.
  | { on: ContractPlatform; reason: string; gap?: undefined }
  // Or the other client lacks it yet, and `gap` says so.
  | { on: ContractPlatform; gap: string; reason?: undefined }
);

/** In the order each client draws them. */
export const MAP_POINT_VERBS = [
  {
    id: "navigate",
    icon: "navigateTo",
    label: t`Navigate to this point`,
    subtitle: t`Live distance and bearing — nothing saved`,
    hold: "gps",
    notAtFix: true,
    on: "gps",
    reason: t`Logjam Web is used at a desk, and a browser on a desk has nowhere to navigate to. Measure from here is its stand-in: the same distance, asked once.`,
  },
  {
    id: "dropMarker",
    icon: "flag",
    label: t`Drop a marker here`,
    subtitle: t`Saved, and synced`,
    hold: "gps",
    on: "gps",
    reason: t`A marker is a quick pin with no form. Logjam Web's place form takes a name and a type, so its verb is Add a place here.`,
  },
  {
    id: "drawRoute",
    icon: "draw",
    label: t`Draw a route from here`,
    hold: "gps",
  },
  {
    id: "addPlace",
    icon: "addPlace",
    label: t`Add a place here`,
    hold: "gps",
  },
  {
    id: "measure",
    icon: MAP_MEASURE_ICON,
    label: MAP_MEASURE.copy.fromHere,
    hold: "gps",
  },
  // Opens the forecast in the panel's place, and backs out to it.
  { id: "weather", icon: "weather", label: WEATHER.copy.show },
] as const satisfies readonly PointVerbDeclaration[];

/**
 * Following a route (distance left, off-route) is not built on either client,
 * and Navigate to this point is not it: that gives a live distance and bearing
 * to one point, nothing along a line. Recorded so nobody fakes it with that.
 */
export const MAP_POINT_GAPS = {
  routeFollowing: t`Distance remaining and off-route warnings along a route.`,
} as const;

export type MapPointVerbId = (typeof MAP_POINT_VERBS)[number]["id"];

/** The ids one client's hold draws: a `Record` over them is its parity check. */
export type MapHoldVerbId<P extends ContractPlatform> = Extract<
  (typeof MAP_POINT_VERBS)[number],
  { hold: P }
>["id"];

export type MapPointVerb = {
  id: MapPointVerbId;
  icon: IconIdea;
  label: string;
  subtitle: string | null;
};

const asVerb =
  (savedHereOnly: boolean) =>
  (verb: PointVerbDeclaration): MapPointVerb => ({
    id: verb.id as MapPointVerbId,
    icon: verb.icon,
    label: verb.label,
    subtitle:
      verb.id === "dropMarker" && savedHereOnly
        ? MAP_POINT.copy.markerSavedHere
        : (verb.subtitle ?? null),
  });

/**
 * The verbs one client's Options view has, in the order it draws them.
 * `savedHereOnly`: what a marker promises is true only once it has synced, so
 * the verb says "Saved on this phone" while that is all that is known.
 * `atFix`: the point is the viewer's own position, so the verbs that make no
 * sense from where they stand (Navigate to this point) are left out.
 */
export function mapPointVerbs(
  platform: ContractPlatform,
  savedHereOnly = false,
  atFix = false,
): MapPointVerb[] {
  return (MAP_POINT_VERBS as readonly PointVerbDeclaration[])
    .filter((verb) => verb.on == null || verb.on === platform)
    .filter((verb) => !(atFix && verb.notAtFix))
    .map(asVerb(savedHereOnly));
}

/**
 * What can go at a spot, from the gesture that commits: Logjam GPS's
 * press-and-hold sheet draws exactly these, in this order. Logjam Web's
 * right-click opens the point panel on Options instead, which has them all.
 */
export function mapHoldVerbs(
  platform: ContractPlatform,
  savedHereOnly = false,
): MapPointVerb[] {
  return (MAP_POINT_VERBS as readonly PointVerbDeclaration[])
    .filter((verb) => verb.hold === platform)
    .map(asVerb(savedHereOnly));
}

/** The point panel's layers: the facts, Options over them, the forecast over those. */
export type MapPointView = "point" | "options" | "weather";

/**
 * Where a way out goes from `view`, one layer at a time (shared/DESIGN.md §3):
 * the forecast backs out to Options, Options to the facts, and from the facts
 * there is no layer left, so null: close. Escape and the back arrow on Logjam
 * Web, the back gesture, the scrim, the swipe and the arrow on Logjam GPS.
 */
export function mapPointStepBack(view: MapPointView): MapPointView | null {
  return view === "weather" ? "options" : view === "options" ? "point" : null;
}

/** A bare lat/lng, as a map hands one back from a press. */
export type MapPointCoord = { latitude: number; longitude: number };

export type MapPointElevation =
  | { state: "known"; metres: number }
  /** The receiver's altitude, labelled as such: it is not the terrain's height. */
  | { state: "receiver"; metres: number }
  | { state: "checking" }
  | { state: "unavailable" };

export type MapPointFact = {
  key:
    | "position"
    | "gridReference"
    | "elevation"
    | "detail"
    | "accuracy"
    | "fixAge"
    | "distance"
    | "bearing"
    | "slope"
    | "land"
    | "fire"
    | "coverage"
    | "weatherMap";
  label: string;
  value: string;
  /** Takes the whole line. */
  span?: true;
  /** A caption under the value: why there is no figure (the value is then
   *  "—"), or where the weather map's figure comes from. */
  note?: string;
  /**
   * Pressing the figure copies `text`, on both clients, and says `copied`
   * (or `failed`, where the platform's clipboard can refuse).
   */
  copy?: { text: string; copied: string; failed: string };
  /** `value` in runs a client may set apart: a grid reference's square and
   *  metre figures. */
  parts?: readonly GridReferencePart[];
};

/**
 * Where a point is, as every screen that shows a position gives it: the
 * coordinates, then the grid reference of the ground's grid (none past UTM's
 * latitudes). Each copies itself. "What is here?" opens with these, and the
 * place and plan place pages show them under their Position heading.
 * Guard: contracts.test.ts ("opens What is here? with the position facts").
 */
export function positionFacts(
  point: MapPointCoord,
  regions?: readonly Region[],
): MapPointFact[] {
  const copy = MAP_POINT.copy;
  const coordinates = mapPointPosition(point);
  const facts: MapPointFact[] = [
    {
      key: "position",
      label: copy.position,
      value: coordinates,
      span: true,
      copy: {
        text: coordinates,
        copied: copy.coordinatesCopied,
        failed: copy.coordinatesCopyFailed,
      },
    },
  ];
  const reference = gridReferenceAt(point.latitude, point.longitude, regions);
  if (reference)
    facts.push({
      key: "gridReference",
      label: copy.gridReference,
      value: reference.text,
      parts: reference.parts,
      span: true,
      copy: {
        text: reference.text,
        copied: copy.gridReferenceCopied,
        failed: copy.gridReferenceCopyFailed,
      },
    });
  return facts;
}

/** The position as shown and as copied: five places is under two metres. */
export function mapPointPosition(point: MapPointCoord): string {
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}

/** "12 s ago": how old a fix is, to the second while that matters. */
export function fixAgeLabel(ageMs: number): string {
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 5) return t`just now`;
  if (seconds < 60) return t`${seconds} s ago`;
  return gaugeAgo(0, ageMs);
}

/** A position fix's own figures: the platform's timestamp and radius. */
export type MapPointFix = {
  atMs: number;
  accuracyM: number | null;
  nowMs: number;
};

/**
 * The figures for a point, in order. `from` is the viewer's own fix, or null
 * when the device has none: distance and bearing are then left out rather than
 * asked for. `slopeDegrees` is `demSlopeAt`'s answer: null or absent wherever
 * the fine DEM cannot tell, and then there is no slope figure at all. `land`
 * is `landAtPoint`'s name for the class at the point: null or absent where the
 * archive has nothing or cannot be read, and then there is no land figure.
 * `fire` is `fireAtPoint`'s answer from the Fire history archive, the same
 * way, and `coverage` `coverageAtPoint`'s for the picked carrier. `weatherMap` is
 * what the Weather overlay draws at the point (`weatherPointReading`): absent
 * with the overlay off or no value there, and then there is no figure.
 * `detail` is `heightDetail`'s answer, given only beside a terrain height.
 * `slopePending`, `detailPending` and `weatherMapPending` (the layer being read) hold the row's
 * place with "Checking…" while its figure is still on its way, so a panel
 * drawn before the answer is already the height it ends at (a row that then
 * finds nothing is dropped). Only Logjam Web passes them: it places its panel
 * beside the point and a panel that grew would jump across it, while Logjam
 * GPS's sheet is fixed to the screen's bottom edge and has no side to jump.
 * Guard: contracts.test.ts ("holds a late row's place").
 */
export function mapPointFacts(input: {
  point: MapPointCoord;
  elevation: MapPointElevation;
  from: MapPointCoord | null;
  detail?: string | null;
  detailPending?: boolean;
  slopeDegrees?: number | null;
  slopePending?: boolean;
  weatherMapPending?: WeatherLayerKey | null;
  land?: string | null;
  fire?: string | null;
  coverage?: string | null;
  weatherMap?: {
    layer: WeatherLayerKey;
    value: number;
    from: number | null;
    shown: string;
  } | null;
  /** Given when the point IS the viewer's fix: how good and how old it is. */
  fix?: MapPointFix;
  /** Which grid the ground uses; a test passes simulated regions. */
  regions?: readonly Region[];
}): MapPointFact[] {
  const {
    point,
    elevation,
    from,
    detail,
    detailPending,
    slopeDegrees,
    slopePending,
    weatherMapPending,
    land,
    fire,
    coverage,
    weatherMap,
    fix,
  } = input;
  const copy = MAP_POINT.copy;
  const facts = positionFacts(point, input.regions);
  facts.push({
    key: "elevation",
    label: elevation.state === "receiver" ? copy.gpsAltitude : copy.elevation,
    value:
      elevation.state === "known" || elevation.state === "receiver"
        ? formatHeight(elevation.metres)
        : elevation.state === "checking"
          ? copy.elevationChecking
          : "—",
    ...(elevation.state === "unavailable"
      ? { note: copy.elevationNeedsConnection }
      : {}),
  });
  if (fix)
    facts.push(
      {
        key: "accuracy",
        label: copy.accuracy,
        value:
          fix.accuracyM == null
            ? copy.notReported
            : `± ${formatHeight(fix.accuracyM)}`,
      },
      {
        key: "fixAge",
        label: copy.fixAge,
        value: fixAgeLabel(fix.nowMs - fix.atMs),
      },
    );
  if (from) {
    const bearing = initialBearingDegrees(
      from.latitude,
      from.longitude,
      point.latitude,
      point.longitude,
    );
    facts.push(
      {
        key: "distance",
        label: copy.distance,
        value: formatDistanceM(
          haversineMeters(
            from.latitude,
            from.longitude,
            point.latitude,
            point.longitude,
          ),
        ),
      },
      {
        key: "bearing",
        label: copy.bearing,
        value: `${compassPointFor(bearing)} ${Math.round(bearing)}°`,
      },
    );
  }
  if (slopeDegrees != null)
    facts.push({
      key: "slope",
      label: copy.slope,
      value: `${Math.round(slopeDegrees)}°`,
    });
  else if (slopePending)
    facts.push({
      key: "slope",
      label: copy.slope,
      value: copy.elevationChecking,
    });
  // Nothing to say of the receiver's own height, or of no height at all.
  if (detailPending)
    facts.push({
      key: "detail",
      label: copy.detail,
      value: copy.elevationChecking,
      span: true,
    });
  else if (detail && elevation.state === "known")
    facts.push({
      key: "detail",
      label: copy.detail,
      value: detail,
      span: true,
    });
  if (land) facts.push({ key: "land", label: copy.land, value: land });
  if (fire) facts.push({ key: "fire", label: copy.fire, value: fire });
  if (coverage)
    facts.push({ key: "coverage", label: copy.coverage, value: coverage });
  if (weatherMap) {
    const layer = weatherLayer(weatherMap.layer);
    // A step says when; a total's name already says its window.
    const when = layer.hours === undefined ? `${weatherMap.shown} · ` : "";
    facts.push({
      key: "weatherMap",
      label: layer.label,
      value:
        weatherMap.from === null
          ? weatherValueText(layer.key, weatherMap.value)
          : t`${weatherValueText(layer.key, weatherMap.value)} from the ${compassPointFor(weatherMap.from)}`,
      note: `${when}${copy.weatherMapHint}`,
    });
  } else if (weatherMapPending)
    facts.push({
      key: "weatherMap",
      label: weatherLayer(weatherMapPending).label,
      value: copy.elevationChecking,
      note: copy.weatherMapHint,
    });
  return facts;
}
