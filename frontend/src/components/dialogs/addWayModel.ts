// What Logjam Web's "Add a way" dialog decides, away from the DOM: which route
// file a place holds, which ways can be added, and what order the swap is
// written in. Logjam GPS's `places/routeSlot.ts` is the same decision over its
// own mirror; the words are `ADD_WAY`'s.
import {
  ApiError,
  attachableRoutes,
  routeSlotDisplaceConfirm,
  type ConfirmCopy,
  mediaCategory,
  mediaDisplayName,
  placeRoutes,
  type MediaItem,
  type RouteSlotIncumbent,
  type StandaloneFile,
  type WaySource,
  WayRemovalError,
  replacedUploadId,
} from "@logjam/shared";
import { deleteMedia, linkMediaToPlace, type TRoute } from "../../placeUtils";

export type SlotIncumbent = RouteSlotIncumbent & { id: string };

/**
 * The place's route file, which a new way displaces. A file with an `origin` is
 * an import or a recording the user keeps elsewhere, so it is unlinked; one
 * without was uploaded onto the place and goes with it. Drawn routes are never
 * displaced.
 */
export function slotIncumbent(
  placeId: string,
  media: readonly MediaItem[],
): SlotIncumbent | null {
  const { file } = placeRoutes(placeId, [], media);
  return file
    ? {
        kind: file.origin === null ? "upload" : "file",
        id: file.id,
        name: mediaDisplayName(file),
      }
    : null;
}

/** The user's own routes the panel offers (`attachableRoutes` decides which). */
export function ownAttachableRoutes(
  routes: readonly TRoute[],
  currentUserId: string | null,
  placeId: string,
  query: string,
): TRoute[] {
  return attachableRoutes(
    routes.filter((route) => route.ownerId === currentUserId),
    placeId,
    query,
  );
}

/**
 * The imports or recordings that can take this place: any not yet on a place,
 * and this one's own (shown as done). Moving a file off another place would
 * quietly change what that place's sharees see, so those are left out.
 */
export function attachableFiles(
  files: readonly StandaloneFile[],
  origin: StandaloneFile["origin"],
  placeId: string,
): StandaloneFile[] {
  return files.filter(
    (file) =>
      file.origin === origin &&
      mediaCategory(file.mediaType) === "track" &&
      (file.linkedPlaceId === null || file.linkedPlaceId === placeId),
  );
}

/**
 * Write a way into the slot and take the incumbent out, in the safe order.
 *
 * Normally the new way goes in first, so a failed removal leaves the place
 * showing both rather than neither; that failure is a `WayRemovalError`, since
 * the new way did land. A file over a file is the exception: the API refuses a
 * second track on a place (409), so the first has to go before the second is
 * written. Unlinking an import or recording destroys nothing, so going first is
 * safe.
 *
 * An UPLOADED file in the slot is never removed here: its id goes to `write`
 * as `replaces`, and the API deletes it in the same step that lands the new
 * file, so a write that fails (network, quota, validation) leaves it where it
 * was.
 */
export async function fillWaySlot({
  incumbent,
  source,
  write,
}: {
  incumbent: SlotIncumbent | null;
  source: WaySource;
  write: (replaces?: string) => Promise<unknown>;
}): Promise<void> {
  const fileWay =
    source === "import" || source === "track" || source === "file";
  const replaces = replacedUploadId(fileWay ? "media" : "route", incumbent);
  const remove =
    incumbent && !replaces ? () => removeIncumbent(incumbent) : null;
  const fileOverFile = fileWay && incumbent !== null;
  if (remove && fileOverFile) await remove();
  await write(replaces);
  if (remove && !fileOverFile) {
    await remove().catch((err: unknown) => {
      throw new WayRemovalError(err);
    });
  }
}

function removeIncumbent(incumbent: SlotIncumbent): Promise<unknown> {
  switch (incumbent.kind) {
    case "file":
      return linkMediaToPlace(incumbent.id, null);
    case "upload":
      return deleteMedia(incumbent.id);
  }
}

/** The place a drawing is added to; an edit never links. */
export function drawTarget(
  editingRouteId: string | null,
  drawPlaceId: string | null,
): string | null {
  return editingRouteId ? null : drawPlaceId;
}

/** Where leaving the Route tool goes: back to the plan or the place it was
 *  armed from, to the way being edited, or to the list a new route came from. */
export function drawExitPanel({
  drawPlanId,
  drawPlaceId,
  editingRouteId,
  selectedWayId,
}: {
  drawPlanId: string | null;
  drawPlaceId: string | null;
  editingRouteId: string | null;
  selectedWayId: string | null;
}): "plan-detail" | "place-detail" | "way-detail" | "ways" {
  if (drawPlanId) return "plan-detail";
  if (drawPlaceId) return "place-detail";
  return editingRouteId && selectedWayId === editingRouteId
    ? "way-detail"
    : "ways";
}

/** A place that was deleted, or unshared from the user, while the pen was out. */
export function placeIsGone(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 403);
}

export type DrawnSave =
  | { kind: "standalone" }
  | {
      kind: "place";
      incumbent: SlotIncumbent | null;
      /** Null when the place has no route file. */
      confirm: ConfirmCopy | null;
    };

/**
 * What saving a drawing armed for `placeId` should do, read at the moment of
 * the save: the place may have gained a file since the pen was armed, or be
 * gone, in which case the drawing is kept as a route of its own rather than
 * lost. Any other failure is the caller's to show.
 */
export async function planDrawnSave(
  placeId: string,
  getDetail: (id: string) => Promise<{ name: string; media: MediaItem[] }>,
): Promise<DrawnSave> {
  try {
    const detail = await getDetail(placeId);
    const incumbent = slotIncumbent(placeId, detail.media);
    return {
      kind: "place",
      incumbent,
      confirm: routeSlotDisplaceConfirm("web", detail.name, incumbent),
    };
  } catch (err) {
    if (placeIsGone(err)) return { kind: "standalone" };
    throw err;
  }
}
