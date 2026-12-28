// The ONE decision about a place's route FILE: what is in it, what displacing
// that costs, and in which order the swap has to be written.
//
// A place holds several drawn Route rows (`Route.placeId`), which nothing here
// ever moves, and at most one standalone FILE linked as a way
// (`Media.linkedId`): an import the user brought in, or a recording.
//
// Any new way displaces the file. It is linked (not copied), so unlinking
// costs nothing and destroys nothing.
//
// Five sources add a way (a route you drew, an import, a recorded track, a
// file off the phone, a line drawn on the map). All read the occupant, the
// confirmation copy and the write order from here. `fillRouteSlot.ts` is the
// runner that acts on them.
//
// PRIVACY: the place name and the attachment's filename appear only in a
// confirm the user opened for that place — never in a log or an error string.
import {
  IMPORT_TO_PLACE_PROMISE,
  mediaCategory,
  mediaDisplayName,
  routeMoveConfirm,
  routeSlotDisplaceConfirm as sharedDisplaceConfirm,
  type ConfirmCopy,
  type WaySource,
} from "@logjam/shared";
import type { MirrorMedia } from "../sync/mirrorStore";

export { IMPORT_TO_PLACE_PROMISE, type WaySource };

/**
 * What a source actually WRITES. An import, a recording (its account file) and
 * a picked file link the media row itself; a route you chose or drew links the
 * Route row.
 */
export function waySourceWrites(source: WaySource): "route" | "media" {
  return source === "route" || source === "draw" ? "route" : "media";
}

/**
 * Whether an import or recording can be offered for a place, as Logjam Web's
 * `attachableFiles` decides it: on no place, or on this one (shown as done).
 * Moving it off another place would change what that place's sharees see.
 * `placeId` is null for a place not made yet.
 */
export function canTakeFile(
  linkedPlaceId: string | null,
  placeId: string | null,
): boolean {
  return linkedPlaceId === null || linkedPlaceId === placeId;
}

/** The same for a recording made on this phone, whose `file` is its copy in the
 *  account, if it has one yet. One too short to attach is never offered. */
export const offersRecording = (
  canAttach: boolean,
  file: { linkedId: string | null } | undefined,
  placeId: string | null,
): boolean => canAttach && (!file || canTakeFile(file.linkedId, placeId));

export type RouteSlotOccupant = { kind: "file"; media: MirrorMedia } | null;

/**
 * The route file this place holds right now.
 *
 * @param media place track attachments — one place's media or the whole
 *   account's; non-track rows and other places are filtered out here so no
 *   caller has to remember to.
 */
export function routeSlotOccupant(
  placeId: string,
  media: readonly MirrorMedia[],
): RouteSlotOccupant {
  const file = media.find(
    (item) =>
      item.linkedType === "place" &&
      item.linkedId === placeId &&
      mediaCategory(item.mediaType) === "track",
  );
  return file ? { kind: "file", media: file } : null;
}

/**
 * What the user is agreeing to. Null when there is no file — nothing to ask.
 *
 * The incoming way is deliberately NOT named: three of the five sources have
 * not chosen a file yet at the moment this is asked, and a sentence that can
 * only sometimes name the replacement is a sentence that reads differently
 * depending on how you got here.
 *
 * `movedFrom` is the place an import or recording is being taken off, which is
 * asked about even when the slot is free.
 */
export function routeSlotDisplaceConfirm(
  placeName: string,
  occupant: RouteSlotOccupant,
  movedFrom?: string,
): ConfirmCopy | null {
  const incumbent = occupant && {
    kind: occupantKind(occupant),
    name: mediaDisplayName(occupant.media),
  };
  return movedFrom === undefined
    ? sharedDisplaceConfirm("gps", placeName, incumbent)
    : routeMoveConfirm("gps", placeName, incumbent, movedFrom);
}

/**
 * A file with no `origin` was uploaded onto the place (from Logjam Web) and has
 * no life apart from it: the API refuses to unlink one (400), so replacing it
 * deletes it, in the same step as the write that replaces it (shared `replacedUploadId`). An import or recording is unlinked and kept.
 */
export function occupantKind(
  occupant: NonNullable<RouteSlotOccupant>,
): "file" | "upload" {
  return occupant.media.origin === null ? "upload" : "file";
}

/** What taking a file off a place does to it. */
export const slotFileVerb = (media: MirrorMedia): "unlink" | "delete" =>
  occupantKind({ kind: "file", media }) === "file" ? "unlink" : "delete";

/**
 * Does the incumbent have to go BEFORE the new way is written?
 *
 * Normally no: the link is written first and the incumbent removed second, so
 * a failed removal leaves the place briefly showing both (visible, fixable)
 * rather than neither.
 *
 * The ONE exception is file-over-file. `assertPlaceTrackSlotFree`
 * (api/src/routes/media.ts) answers a second track on a place with 409, so
 * writing first doesn't leave two — it parks the link op and lands nothing at
 * all. Unlinking first is cheap and reversible since it destroys nothing,
 * which is what makes this ordering safe rather than merely necessary.
 */
export function removeOccupantFirst(
  writes: "route" | "media",
  occupant: RouteSlotOccupant,
): boolean {
  return writes === "media" && occupant !== null;
}
