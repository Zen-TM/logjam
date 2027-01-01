// The Points section of a place's page, and how the map draws them: Logjam
// Web's `PlacePointsSection.tsx` and `placePointLayers.ts`, Logjam GPS's
// `places/PlacePointsSection.tsx` and `map/PlacePointsLayer.tsx`. The list's own
// rules are `../placePoints.ts`; every write here replaces the whole list.
import type { IconIdea } from "../icons.js";
import type { PlannedPoint } from "../importSplit.js";
import {
  MAX_PLACE_POINTS,
  parsePlacePoints,
  type PlacePoint,
} from "../placePoints.js";
import { pinHaloRadius } from "../mapPin.js";
import { plural, t } from "../i18n.js";

/** Points show on the map from this zoom in, the open place's as any other's. */
export const PLACE_POINTS_MIN_ZOOM = 14;
/** The dot's radius: well under a pin's at that zoom (10). */
export const PLACE_POINT_RADIUS = 4;

// ── Focus: the place the user last picked, on either client. Its pin wears a
// ring at every zoom, and from PLACE_POINTS_MIN_ZOOM its points stand out from
// every other place's. Held in memory only. ─────────────────────────────────

/** Another place's dot while one place's points stand out: smaller and
 *  quieter, and still pressable at the full touch radius. */
const QUIET_POINT_RADIUS = 3;
const QUIET_POINT_OPACITY = 0.75;

/** The ring round the focused pin: a white line edged in `MAP_INK.casing`, so
 *  it reads on any basemap and in every scheme. It stands `gap` clear of the
 *  pin's own outline, being no part of the pin. */
export const FOCUS_RING = { gap: 2, width: 2, edge: 1.5 } as const;

/** The radii of the ring's two hollow circles round a pin of fill radius `r`:
 *  the edge's stroke, then the line's, `edge` further out. */
export function focusRingRadius(r: number): { edge: number; line: number } {
  const edge = pinHaloRadius(r) + FOCUS_RING.gap;
  return { edge, line: edge + FOCUS_RING.edge };
}

/** Whose points stand out: the focused place's, if the map holds any of them.
 *  Otherwise (nothing in focus, or a focused place that is filtered out,
 *  hidden, gone or has no points) every point is drawn as ever. */
export function focusedPoints(
  focus: string | null,
  drawn: {
    features: readonly { properties: Record<string, unknown> | null }[];
  },
): string | null {
  return drawn.features.some((f) => f.properties?.placeId === focus)
    ? focus
    : null;
}

/** MapLibre's values for the points' layers, as both clients draw them.
 *  `focus` is `focusedPoints`' answer; `dim` is the opacity a point has anyway
 *  (faint beside a plan's). Features carry `placeId` and `name`. */
export function pointStyle(focus: string | null, dim: unknown) {
  const pick = (own: unknown, other: unknown): unknown =>
    focus === null
      ? own
      : ["case", ["==", ["get", "placeId"], focus], own, other];
  return {
    radius: pick(PLACE_POINT_RADIUS, QUIET_POINT_RADIUS),
    haloRadius: pick(
      pinHaloRadius(PLACE_POINT_RADIUS),
      pinHaloRadius(QUIET_POINT_RADIUS),
    ),
    opacity: focus === null ? dim : ["*", dim, pick(1, QUIET_POINT_OPACITY)],
    /** Higher draws above. */
    sortKey: pick(1, 0),
    label: pick(["get", "name"], ""),
  };
}

export const PLACE_POINTS_COPY = {
  empty: t`No points yet.`,
  add: t`Add a point`,
  full: plural(
    MAX_PLACE_POINTS,
    "A place can have up to # point.",
    "A place can have up to # points.",
  ),
  addTitle: t`Add a point`,
  editTitle: t`Edit point`,
  addSubmit: t`Add`,
  editSubmit: t`Save`,
  name: t`Name`,
  nameHint: t`For example, Abseil 3.`,
  note: t`Note`,
  noteHint: t`For example, 25 m, tree on the left.`,
  nameMissing: t`A point needs a name.`,
  saveFailed: t`Couldn't save this place's points.`,
  options: (name: string) => t`Options for ${name}`,
  deleted: (name: string) => t`Deleted “${name}”.`,
  /** The import preview's place picker. */
  pickPlace: t`Find a place`,
  choosePlace: t`Choose a place for the points.`,
  pointsGoOn: (name: string) => t`The points go on ${name}.`,
  imported: (count: number, name: string) =>
    plural(count, "# point added to {0}.", "# points added to {0}.", name),
  notAdded: (name: string) => t`The points weren't added to ${name}.`,
  importUndone: t`Those points were taken off again.`,
  // Logjam GPS's form: a phone knows where it is.
  useMyPosition: t`Use my position`,
  noPermission: t`Location is off for Logjam GPS. Allow it, or type the position.`,
  noFix: t`Couldn't find your position.`,
  accuracy: (distance: string) => t`Your position, to about ${distance}.`,
} as const;

export type PlacePointVerbId = "edit" | "moveUp" | "moveDown" | "delete";

const VERBS: {
  id: PlacePointVerbId;
  icon: IconIdea;
  label: string;
  danger?: true;
}[] = [
  { id: "edit", icon: "edit", label: t`Edit point` },
  { id: "moveUp", icon: "collapse", label: t`Move up` },
  { id: "moveDown", icon: "expand", label: t`Move down` },
  { id: "delete", icon: "delete", label: t`Delete point`, danger: true },
];

/** A point's ⋯, the owner's alone: a sharee reads the list. */
export function placePointVerbs(
  owned: boolean,
  index: number,
  count: number,
): typeof VERBS {
  if (!owned) return [];
  return VERBS.filter(
    (verb) =>
      !(verb.id === "moveUp" && index === 0) &&
      !(verb.id === "moveDown" && index === count - 1),
  );
}

// ── The list's edits. Each takes the freshest list and returns the next one,
// which `parsePlacePoints` then passes or refuses before it is sent. ─────────

/** `point` in the place of the one with its id, else at `at` (the end). */
export function withPoint(
  list: readonly PlacePoint[],
  point: PlacePoint,
  at = list.length,
): PlacePoint[] {
  return list.some((each) => each.id === point.id)
    ? list.map((each) => (each.id === point.id ? point : each))
    : [...list.slice(0, at), point, ...list.slice(at)];
}

export function withoutPoints(
  list: readonly PlacePoint[],
  ids: readonly string[],
): PlacePoint[] {
  return list.filter((each) => !ids.includes(each.id));
}

/** `id` one place up (-1) or down (1); unchanged at an end. */
export function movePoint(
  list: readonly PlacePoint[],
  id: string,
  by: -1 | 1,
): PlacePoint[] {
  const next = [...list];
  const from = next.findIndex((each) => each.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** A file's points after what the place has, each with a new id. Refused whole
 *  over the cap, so nothing is saved of a file that does not fit. */
export function appendPoints(
  list: readonly PlacePoint[],
  planned: readonly PlannedPoint[],
  newId: () => string,
): { points: PlacePoint[]; added: string[] } | { error: string } {
  const made = planned.map((point) => ({ ...point, id: newId() }));
  const parsed = parsePlacePoints([...list, ...made]);
  return "error" in parsed
    ? { error: parsed.error }
    : { points: parsed.points, added: made.map((point) => point.id) };
}
