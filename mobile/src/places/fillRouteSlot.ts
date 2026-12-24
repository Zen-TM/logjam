// Writing a new way into a place's one route slot — the confirm and the swap,
// in one place, for all five sources.
//
// Split from `routeSlot.ts` (which is pure and tested) only because this half
// reaches the confirm, the mirror and the outbox. The DECISIONS still live there;
// nothing here re-derives an occupant or re-words a sentence.
import { WayRemovalError, replacedUploadId } from "@logjam/shared";
import { confirm } from "../ui";

import {
  occupantKind,
  removeOccupantFirst,
  routeSlotDisplaceConfirm,
  waySourceWrites,
  type RouteSlotOccupant,
  type WaySource,
} from "./routeSlot";
import {
  deleteMediaLocal,
  linkStandaloneMediaLocal,
  queuedLinkReplaces,
} from "../sync/mediaUpload";
import { updateRouteLocal } from "../sync/outbox";

/**
 * Confirm the displacement, then write the new way and remove the incumbent in
 * the order `removeOccupantFirst` gives.
 *
 * Resolves TRUE when the slot was filled and FALSE when the user cancelled the
 * confirm — never swallows a failure, which is the caller's to report.
 *
 * `write` is whatever the source does: link a Route row, create one from a
 * recording, or link a file as place media. It is called at most once, and is
 * given the uploaded file it replaces, if any, to name in a media link: the API
 * deletes that file in the same step, so a link that is refused leaves it.
 */
export async function fillRouteSlot({
  placeName,
  source,
  occupant,
  movedFrom,
  prepare,
  write,
}: {
  placeName: string;
  source: WaySource;
  occupant: RouteSlotOccupant;
  /** The place the incoming file is on now, when it is being moved. */
  movedFrom?: string;
  /** What the write needs that can fail on its own (registering a recording's
   *  file): done before anything is displaced. */
  prepare?: () => Promise<unknown>;
  write: (replaces?: string) => Promise<unknown>;
}): Promise<boolean> {
  const displace = routeSlotDisplaceConfirm(placeName, occupant, movedFrom);
  if (displace && !(await confirm(displace))) return false;
  await prepare?.();

  const writes = waySourceWrites(source);
  const replaces = replacedUploadId(
    writes,
    occupant && {
      kind: occupantKind(occupant),
      id: occupant.kind === "route" ? occupant.id : occupant.media.id,
    },
  );
  const remove =
    occupant && !replaces
      ? () =>
          occupant.kind === "route"
            ? // Written explicitly rather than left to the server's own
              // routeLink rule: the mirror is what this device renders from, and
              // until the next delta pull it would otherwise show two routes on
              // the one place — the state the confirm just said would not exist.
              updateRouteLocal(occupant.id, { placeId: null })
            : occupantKind(occupant) === "upload"
              ? // Uploaded onto the place (no origin): there is nothing to unlink
                // to, and the confirm said it would be deleted.
                deleteMediaLocal(occupant.media)
              : // UNLINK, never delete: an import or recording lives on in Saved.
                linkStandaloneMediaLocal(occupant.media.id, null)
      : null;

  if (remove && removeOccupantFirst(writes, occupant)) {
    // Unlinking drops a link not yet sent, and with it what that one replaced.
    const file = occupant?.kind === "file" ? occupant.media : null;
    const queued = file?.linkedId
      ? await queuedLinkReplaces(file.id, file.linkedId)
      : undefined;
    await remove();
    await write(replaces).catch(async (err: unknown) => {
      // Only a file is removed first, and it was only unlinked: put it back.
      if (file)
        await linkStandaloneMediaLocal(file.id, file.linkedId, queued).catch(
          console.error,
        );
      throw err;
    });
  } else await write(replaces);
  if (remove && !removeOccupantFirst(writes, occupant)) {
    // The new way is in: say that, not that nothing happened.
    await remove().catch((err: unknown) => {
      throw new WayRemovalError(err);
    });
  }
  return true;
}
