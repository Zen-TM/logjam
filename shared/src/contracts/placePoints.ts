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
import { plural, t } from "../i18n.js";

/** Points show for every place on the map from this zoom; the open place's at
 *  any zoom. */
export const PLACE_POINTS_MIN_ZOOM = 14;
/** The dot's radius: well under a pin's at that zoom (10). */
export const PLACE_POINT_RADIUS = 4;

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
