// A PLACE'S VERBS, declared once for every surface that acts on one: its row
// in the list, its page, and (Logjam GPS) its pin on the map.
//
// A thing offers the same verbs wherever it appears (shared/DESIGN.md §9).
// The lists differ by exactly one verb each: Open, absent on the page you are
// already on, and Show on map, absent on the map and wherever the page sits
// beside the map (Logjam Web on a desk). Ownership decides the rest:
// a place shared with you is somebody else's ground, so it is copied and let
// go of rather than edited and deleted.
import { LIDAR_JOB_COPY } from "../sharpen.js";
import type { IconIdea } from "../icons.js";
import type { ConfirmCopy } from "./confirm.js";
import type { ContractPlatform } from "./types.js";
import { plural, t } from "../i18n.js";

export type PlaceVerbSurface = "row" | "page" | "pin";

type VerbDeclaration = {
  id: string;
  /** The idea its glyph stands for, the same on both clients. */
  icon: IconIdea;
  /** One label, or one per client where what the verb opens differs. */
  label: string | Record<ContractPlatform, string>;
  /** Whose place offers it. */
  for: "owner" | "sharee" | "both";
  /** The one surface that leaves it out. */
  omitOn?: PlaceVerbSurface;
  /** Only where the page covers the map: Logjam GPS, and Logjam Web at phone
   *  width. Beside the map, opening a place already flies it there. */
  coversMap?: true;
  /** Only this client has it, and `reason` says why. */
  on?: ContractPlatform;
  reason?: string;
  /** Not built yet on the other client; never with a `reason`. */
  gap?: string;
  /** Destructive: the warning look, and a confirm that says what goes. */
  danger?: boolean;
  /** Below a rule, with the verbs that end the user's relationship with the
   *  place. Not the same as `danger`: Remove destroys nothing. */
  separated?: boolean;
};

const NAVIGATED_ON_FOOT = t`A live distance and bearing need the phone's position. Logjam Web is used at a desk.`;

const NO_MAP_FROM_A_PLACE = t`Logjam GPS makes a map from an area framed on its map, not from a place.`;

const MAPS_MADE_AT_A_DESK = t`A GeoPDF is printed and a GIS file is opened at a desk, so both are made on Logjam Web. Logjam GPS saves an area for offline use from its map.`;

/** In menu order. */
export const PLACE_VERBS = [
  {
    id: "open",
    icon: "place",
    label: t`Open place`,
    for: "both",
    omitOn: "page",
  },
  {
    id: "show",
    icon: "map",
    label: t`Show on map`,
    for: "both",
    omitOn: "pin",
    coversMap: true,
  },
  {
    id: "navigate",
    icon: "navigateTo",
    label: t`Navigate here`,
    for: "both",
    on: "gps",
    reason: NAVIGATED_ON_FOOT,
  },
  // Owner only: a trip links only its owner's places, and the API refuses the
  // rest.
  { id: "logTrip", icon: "trip", label: t`Log a trip here`, for: "owner" },
  { id: "edit", icon: "edit", label: t`Edit place`, for: "owner" },
  {
    id: "makeTopo",
    icon: "lidar",
    label: LIDAR_JOB_COPY.makeHere,
    for: "both",
    on: "web",
    reason: NO_MAP_FROM_A_PLACE,
  },
  {
    id: "makeGeoPdf",
    icon: "export",
    label: t`Make a map here`,
    for: "both",
    on: "web",
    reason: MAPS_MADE_AT_A_DESK,
  },
  // Either kind of place: "friends can export it" (sharePromise) holds for a
  // sharee too.
  {
    id: "exportPlace",
    icon: "export",
    label: t`Export…`,
    for: "both",
  },
  {
    id: "share",
    icon: "shareFriend",
    label: { web: t`Share…`, gps: t`Share` },
    for: "owner",
    separated: true,
  },
  { id: "copy", icon: "copy", label: t`Save a copy`, for: "sharee" },
  // Keeping a copy and dropping the share is ONE decision, and it sits with
  // the parting verbs. Copy first, so a failure leaves the user with both
  // rather than neither.
  {
    id: "copyAndRemove",
    icon: "moveCopy",
    label: t`Save a copy and remove`,
    for: "sharee",
    separated: true,
  },
  {
    id: "remove",
    icon: "hide",
    label: t`Remove from my account`,
    for: "sharee",
    separated: true,
  },
  {
    id: "delete",
    icon: "delete",
    label: t`Delete place`,
    for: "owner",
    danger: true,
    separated: true,
  },
  // A place shared with you is somebody's words and photos: tell us about it,
  // or stop them reaching you at all (Google Play's user-generated content
  // policy asks for both).
  {
    id: "report",
    icon: "report",
    label: t`Report this place`,
    for: "sharee",
  },
  {
    id: "blockOwner",
    icon: "block",
    label: t`Block the owner`,
    for: "sharee",
    danger: true,
  },
] as const satisfies readonly VerbDeclaration[];

export type PlaceVerbId = (typeof PLACE_VERBS)[number]["id"];

/** The verbs one client has, on any surface, for either kind of place. */
export type PlaceVerbIdOn<P extends ContractPlatform> = Exclude<
  (typeof PLACE_VERBS)[number],
  { on: Exclude<ContractPlatform, P> }
>["id"];

export type PlaceVerb<P extends ContractPlatform = ContractPlatform> = {
  id: PlaceVerbIdOn<P>;
  icon: IconIdea;
  label: string;
  danger: boolean;
  separated: boolean;
};

/** Every verb id a client must be able to run. */
export function placeVerbIds<P extends ContractPlatform>(
  platform: P,
): PlaceVerbIdOn<P>[] {
  return (PLACE_VERBS as readonly VerbDeclaration[])
    .filter((verb) => verb.on == null || verb.on === platform)
    .map((verb) => verb.id as PlaceVerbIdOn<P>);
}

/** The verbs of one place on one surface, in order. `coversMap`: the page
 *  covers the map (Logjam GPS, or Logjam Web at phone width), so Show on map
 *  means something. */
export function placeVerbs<P extends ContractPlatform>(
  platform: P,
  surface: PlaceVerbSurface,
  owned: boolean,
  coversMap: boolean = platform === "gps",
): PlaceVerb<P>[] {
  return (PLACE_VERBS as readonly VerbDeclaration[])
    .filter(
      (verb) =>
        (verb.on == null || verb.on === platform) &&
        (coversMap || !verb.coversMap) &&
        verb.omitOn !== surface &&
        (verb.for === "both" || verb.for === (owned ? "owner" : "sharee")),
    )
    .map((verb) => ({
      id: verb.id as PlaceVerbIdOn<P>,
      icon: verb.icon,
      label: typeof verb.label === "string" ? verb.label : verb.label[platform],
      danger: verb.danger ?? false,
      separated: verb.separated ?? false,
    }));
}

/** The done-toast after deleting places, from a page and a list alike. */
export function placeDeleteDone(count: number): string {
  return plural(count, "Place deleted.", "# places deleted.");
}

/**
 * What deleting places costs, said once for every surface that offers Delete:
 * what goes, and what stays.
 *
 * PRIVACY: the place NAME is user-supplied text and belongs only in a confirm
 * the user opened for that place. Nothing here touches its position.
 *
 * @param target one place by name, or how many places a selection holds.
 * @param linkedTripCount trips that link to it and survive it, where the
 *   surface knows. Zero says nothing; unknown says it in general.
 */
export function placeDeleteConfirm(
  target: { name: string } | { count: number },
  linkedTripCount?: number,
): ConfirmCopy {
  const one = "name" in target || target.count === 1;
  const trips =
    linkedTripCount == null
      ? one
        ? t`Trips that link to it stay, unlinked.`
        : t`Trips that link to them stay, unlinked.`
      : linkedTripCount === 0
        ? null
        : plural(
            linkedTripCount,
            "# logged trip stays, unlinked.",
            "# logged trips stay, unlinked.",
          );
  return {
    confirmTitle:
      "name" in target
        ? t`Delete ${target.name}?`
        : one
          ? t`Delete this place?`
          : t`Delete ${target.count} places?`,
    confirmBody: [
      one
        ? t`Its notes, photos, tracks and shares go too.`
        : t`Their notes, photos, tracks and shares go too.`,
      trips,
      t`This can't be undone.`,
    ]
      .filter(Boolean)
      .join(" "),
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}
