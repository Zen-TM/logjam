// Adding a way to a place: Logjam GPS's `AddWaySheet` and Logjam Web's
// `AddWayDialog`, opened from a place's Routes section (on its page and in its
// edit dialog).
// "Way" is the umbrella word for a route, a recording or an import in labels
// and prose; the three stay distinct in code and in the lists.
//
// A place holds several drawn routes, and adding one moves none of them. It
// also holds at most one route FILE (an import, a recording or an upload),
// which any new way displaces. The words for that, and for each source, are
// written here once.
import { messageFromError } from "../apiErrors.js";
import type { ConfirmCopy } from "./confirm.js";
import { SHARE_SENTENCES } from "./share.js";
import { MAX_ROUTES_PER_PLACE, type RoutePoint } from "../routeValidation.js";
import type { ContractPlatform, ScreenContract } from "./types.js";
import { plural, t } from "../i18n.js";
import { routeToGpx } from "../routeExport.js";

/** Where a new way comes from; the order is the order a client lists them in. */
export type WaySource = "route" | "track" | "import" | "file" | "draw";

export const ADD_WAY = {
  id: "places.addWay",
  question: t`Where does this place's route come from?`,
  title: t`Add a way`,
  sections: [
    // What you already have, most likely first; then a file; then the pen.
    { key: "route" },
    { key: "draw" },
    { key: "track" },
    { key: "import" },
    { key: "file" },
  ],
  copy: {
    title: t`Add a way`,

    routeTitle: t`Choose a route you drew`,
    routeSubtitle: t`One of your saved routes`,
    drawTitle: t`Draw a route on the map`,
    drawSubtitle: t`Opens the map to draw a route`,
    // Why the pen is not on offer from a form, on both clients.
    drawNeedsPlace: t`Add the place first.`,
    drawNeedsSave: t`Save your changes first.`,
    trackTitle: t`Use a recorded track`,
    trackSubtitle: t`A track you recorded in Logjam GPS`,
    importTitle: t`Use an imported file`,

    findRoute: t`Find a route`,
    noRoutes: t`You haven't drawn any routes yet.`,
    noRouteMatch: t`No route of yours matches that.`,
    // A row already on the place is shown, not hidden, so it reads as done.
    alreadyHere: t`Already on this place`,
    // The drawn-route sources, once the place holds as many as it can.
    routesFull: t`This place has ${MAX_ROUTES_PER_PLACE} routes, the most it can hold.`,
    // A trip holds several ways, but the same one only once.
    alreadyOnTrip: t`Already on this trip`,

    // The place was deleted (or unshared) while its route was being drawn.
    placeGone: t`That place is gone, so the route was saved on its own.`,

    // What each source says once it has landed.
    routeDone: t`Route added to this place.`,
    linkedDone: t`Added to this place.`,
    fileDone: t`Route file linked to this place.`,
    failed: t`Couldn't add that to this place.`,
    // `failed`, on a trip.
    tripFailed: t`Couldn't add that way to the trip.`,
    // The write landed and taking the old way out did not.
    removalFailed: t`The new route is in place; the old one couldn't be removed.`,
  },
} as const satisfies ScreenContract;

/** What an import or recording says BEFORE it is linked: the share sentence. */
export const IMPORT_TO_PLACE_PROMISE = SHARE_SENTENCES.linkedFile;

export function addWayImportSubtitle(platform: ContractPlatform): string {
  return platform === "gps"
    ? t`A GPX, KML or GeoJSON file already in Saved`
    : t`A GPX, KML or GeoJSON file already in Ways`;
}

/** The file source differs in what it does, so its words differ: Logjam GPS
 *  makes the picked file an import and links it; Logjam Web uploads it onto the
 *  place and nothing else. A trip takes a
 *  copy on either client and imports nothing, so Logjam GPS does not say so. */
export function addWayFileRow(
  platform: ContractPlatform,
  target: "place" | "trip" = "place",
): {
  title: string;
  subtitle: string;
} {
  return platform === "gps"
    ? {
        title: target === "trip" ? t`Choose a file` : t`Import a new file`,
        subtitle: t`A GPX, KML or GeoJSON file from this phone`,
      }
    : {
        title: t`Upload a file`,
        subtitle: t`A GPX, KML or GeoJSON file from this computer`,
      };
}

export function addWayNoImports(platform: ContractPlatform): string {
  return platform === "gps"
    ? t`No imported files to use here. Import one from Saved and it shows up here.`
    : t`No imported file is free to use. Import one in Ways or Logjam GPS and it shows up here.`;
}

export function addWayNoTracks(platform: ContractPlatform): string {
  return platform === "gps"
    ? t`No recording to use here. Start one from the map and it shows up here once you stop it.`
    : t`No recorded track is free to use. Record one in Logjam GPS and it shows up here.`;
}

/** The route file a place holds now, as far as the confirm needs to know. */
export type RouteSlotIncumbent = {
  /** A standalone file (import or recording) linked to the place; or a file
   *  uploaded onto it, which has no life apart from it. */
  kind: "file" | "upload";
  name: string;
};

/**
 * The uploaded file a write names as `replaces`, so the API deletes it in the
 * same step that lands the new file, or undefined. Only a write that puts a
 * FILE in the slot can name one, and only an upload can be named: an import or
 * recording is unlinked, never deleted. Deleting the upload first instead would
 * leave the place with no route if the write then failed.
 */
export function replacedUploadId(
  writes: "route" | "media",
  incumbent: { kind: RouteSlotIncumbent["kind"]; id: string } | null,
): string | undefined {
  return writes === "media" && incumbent?.kind === "upload"
    ? incumbent.id
    : undefined;
}

/**
 * What the user agrees to when a new way displaces the incumbent. Null when the
 * slot is free. The incoming way is deliberately not named: some sources have
 * not chosen yet when this is asked, and a sentence that only sometimes names
 * its subject reads differently depending on how you got here.
 */
export function routeSlotDisplaceConfirm(
  platform: ContractPlatform,
  placeName: string,
  incumbent: RouteSlotIncumbent | null,
): ConfirmCopy | null {
  if (!incumbent) return null;
  const confirmTitle = t`${placeName} already has a route file`;
  if (incumbent.kind === "upload") {
    return {
      confirmTitle,
      confirmBody: t`“${incumbent.name}” was uploaded to this place and will be deleted.`,
      confirmLabel: t`Replace`,
      tone: "destructive",
    };
  }
  return {
    confirmTitle,
    confirmBody:
      platform === "gps"
        ? t`“${incumbent.name}” will be unlinked, but the file is kept in Saved.`
        : t`“${incumbent.name}” will be unlinked, but the file is kept in Ways.`,
    confirmLabel: t`Replace`,
    // Unlinked, not deleted: nothing is lost.
    tone: "filled",
  };
}

/** What a move or a delete of one of its ways does to a place. */
export function routeLost(placeName: string): string {
  return t`${placeName} will lose this route.`;
}

/** The same for a delete of many ways, given the place's name once for each
 *  way it loses: a place is named when there is only one, places are counted
 *  when there are more, and null when none loses a route. */
export function routesLost(placeNames: readonly string[]): string | null {
  const [first] = placeNames;
  if (first === undefined) return null;
  const places = new Set(placeNames).size;
  if (places > 1) {
    return plural(
      places,
      "# place will lose routes.",
      "# places will lose routes.",
    );
  }
  return placeNames.length === 1
    ? routeLost(first)
    : t`${first} will lose ${placeNames.length} routes.`;
}

/** A delete confirm's body for a way that may be on a place. Without the
 *  place's name at hand the sentence is left out, never fetched for. */
export function withRouteLost(
  body: string,
  placeName: string | null | undefined,
): string {
  return placeName ? `${body} ${routeLost(placeName)}` : body;
}

/**
 * Asked before a file is moved off the place it is on (`fromName`) onto another,
 * in place of the displace confirm so a taken target is asked about once.
 */
export function routeMoveConfirm(
  platform: ContractPlatform,
  placeName: string,
  incumbent: RouteSlotIncumbent | null,
  fromName: string,
): ConfirmCopy {
  const left = routeLost(fromName);
  const displace = routeSlotDisplaceConfirm(platform, placeName, incumbent);
  return displace
    ? { ...displace, confirmBody: `${displace.confirmBody} ${left}` }
    : {
        confirmTitle: t`Move it from ${fromName}?`,
        confirmBody: left,
        confirmLabel: t`Move`,
        tone: "filled",
      };
}

/**
 * The new way was written and the incumbent could not be removed afterwards:
 * the place holds both, and "couldn't set that" would be untrue.
 */
export class WayRemovalError extends Error {
  constructor(readonly removalCause: unknown) {
    super(ADD_WAY.copy.removalFailed);
    this.name = "WayRemovalError";
  }
}

/** A way refused before anything was written; its message is the user's. */
export class WayRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WayRefusedError";
  }
}

/** What to tell the user when filling the slot threw. */
export function wayFailureMessage(
  err: unknown,
  fallback: string = ADD_WAY.copy.failed,
): string {
  return err instanceof WayRemovalError || err instanceof WayRefusedError
    ? err.message
    : messageFromError(err, fallback);
}

/**
 * Which of the user's own routes the panel offers for a place: those on no
 * place, and this one's own (shown done), narrowed by what they typed. Moving a
 * route off another place would revoke that place's sharees' sight of it, so
 * those are left out, as imports and recordings are.
 */
export function attachableRoutes<
  R extends { name: string; placeId: string | null },
>(routes: readonly R[], placeId: string, query: string): R[] {
  return routesMatching(
    routes.filter(
      (route) => route.placeId === null || route.placeId === placeId,
    ),
    query,
  );
}

/** The routes whose name contains what they typed. A trip takes a copy of a
 *  route's line, so unlike a place every route of theirs is on offer. */
export function routesMatching<R extends { name: string }>(
  routes: readonly R[],
  query: string,
): R[] {
  const needle = query.trim().toLowerCase();
  return routes.filter(
    (route) => !needle || route.name.toLowerCase().includes(needle),
  );
}

/** A file as a trip would hold it. `text` is its content, where the client has
 *  it without a wait or has fetched it. */
export type TripWayFile = {
  filename: string;
  sizeBytes: number;
  text?: string;
};

/** A drawn route's copy: the same bytes every time for the same name and line,
 *  which is what lets a trip's copy be recognised. */
export function routeTripFile(route: {
  name: string;
  points: readonly RoutePoint[];
}): Required<TripWayFile> {
  const text = routeToGpx(route.name, route.points);
  let sizeBytes = 0;
  // UTF-8 length; `TextEncoder` is not in this package's types.
  for (const char of text) {
    const code = char.codePointAt(0)!;
    sizeBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return { filename: `${route.name}.gpx`, sizeBytes, text };
}

/**
 * Whether a way is already on a trip, which holds a copy and no link back. A
 * recording's copy names it (`sourceMediaId`). Anything else is known by
 * filename and size, then by content where both sides have it: two routes of
 * one name and point count are the same size.
 */
export function isWayOnTrip(
  way: { sourceMediaId: string } | TripWayFile,
  onTrip: readonly (TripWayFile & { sourceMediaId?: string | null })[],
): boolean {
  return onTrip.some((copy) =>
    "sourceMediaId" in way
      ? copy.sourceMediaId === way.sourceMediaId
      : copy.filename === way.filename &&
        copy.sizeBytes === way.sizeBytes &&
        (copy.text === undefined ||
          way.text === undefined ||
          copy.text === way.text),
  );
}
