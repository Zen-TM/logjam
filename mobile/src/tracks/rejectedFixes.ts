// Sends the fixes a finished recording refused to the account's copy of it, so a
// lost or reset phone does not take them with it.
//
// PRIVACY: location history the recorder's owner alone may read. It goes to its
// own endpoint, never into the GPX, which a shared place or a sent copy carries
// (shared/src/rejectedFixes.ts). Nothing here logs.
import {
  REJECTED_FIX_BATCHES_MAX,
  REJECTED_FIXES_PER_BATCH,
} from "@logjam/shared";

import { apiFetch } from "../api/apiFetch";
import { canRunNow } from "../offline/networkPolicy";
import { getMediaById } from "../sync/mirrorStore";
import {
  listRejectedFixes,
  listTracksOwingRejectedFixes,
  markRejectedFixesSent,
} from "./tracksDb";

/** Recordings per sync cycle, so a first catch-up does not hold one open. */
const TRACKS_PER_PASS = 3;

/**
 * Called from the sync cycle after the flush, since the API keeps these only
 * beside a file it already has. On the recording's own upload policy, so not on
 * mobile data unless uploads may use it.
 *
 * Returns how many recordings it finished with.
 */
export async function sendRejectedFixes(): Promise<number> {
  const owed = await listTracksOwingRejectedFixes();
  if (owed.length === 0 || !(await canRunNow("mediaUpload"))) return 0;
  let sent = 0;
  for (const { id, mediaId } of owed) {
    if (sent >= TRACKS_PER_PASS) break;
    // Its file is still queued, or was deleted on another device.
    if ((await getMediaById(mediaId))?.syncState !== "synced") continue;
    try {
      for (let batch = 0; batch < REJECTED_FIX_BATCHES_MAX; batch += 1) {
        const fixes = await listRejectedFixes(
          id,
          batch * REJECTED_FIXES_PER_BATCH,
          REJECTED_FIXES_PER_BATCH,
        );
        if (fixes.length === 0) break;
        await apiFetch(`/media/${mediaId}/rejected-fixes/${batch}`, {
          method: "PUT",
          body: { fixes },
        });
      }
    } catch (err) {
      const status = (err as { status?: number }).status;
      // Deleted since the mirror was last pulled; the pull will say so.
      if (status === 404) continue;
      // A 400 is about these fixes and will be the same answer every time.
      // Anything else is true of every recording left.
      if (status !== 400) break;
    }
    await markRejectedFixesSent(id, mediaId);
    sent += 1;
  }
  return sent;
}
