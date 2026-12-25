// Sends the fixes a finished recording refused to the account's copy of it, so a
// lost or reset phone does not take them with it.
//
// PRIVACY: location history the recorder's owner alone may read. It goes to its
// own endpoint, never into the GPX, which a shared place or a sent copy carries
// (guard: rejectedFixes.test.ts, "keeps them out of the recording's file").
// Nothing here logs.
import {
  packRejectedFixes,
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

/** Recordings per sync cycle. */
const TRACKS_PER_PASS = 3;

let running: Promise<number> | null = null;

/**
 * Called from the sync cycle after the flush, since the API keeps these only
 * beside a file it already has. On the recording's own upload policy, so not on
 * mobile data unless uploads may use it.
 *
 * One pass at a time: the cycle doesn't wait for it, so the next can start
 * while it runs. Returns how many recordings it finished with.
 */
export function sendRejectedFixes(): Promise<number> {
  running ??= sendOwed().finally(() => {
    running = null;
  });
  return running;
}

async function sendOwed(): Promise<number> {
  const owed = await listTracksOwingRejectedFixes();
  if (owed.length === 0 || !(await canRunNow("mediaUpload"))) return 0;
  let sent = 0;
  for (const { id, mediaId } of owed) {
    if (sent >= TRACKS_PER_PASS) break;
    // Its file is still queued, or was deleted on another device.
    if ((await getMediaById(mediaId))?.syncState !== "synced") continue;
    try {
      await sendBatches(id, mediaId);
    } catch (err) {
      // Deleted since the mirror was last pulled; the pull will say so.
      if ((err as { status?: number }).status === 404) continue;
      // True of every recording left.
      break;
    }
    await markRejectedFixesSent(id, mediaId);
    sent += 1;
  }
  return sent;
}

async function sendBatches(trackId: string, mediaId: string): Promise<void> {
  for (let batch = 0; batch < REJECTED_FIX_BATCHES_MAX; batch += 1) {
    const fixes = await listRejectedFixes(
      trackId,
      batch * REJECTED_FIXES_PER_BATCH,
      REJECTED_FIXES_PER_BATCH,
    );
    if (fixes.length === 0) return;
    try {
      await apiFetch(`/media/${mediaId}/rejected-fixes/${batch}`, {
        method: "PUT",
        body: { fixes: packRejectedFixes(fixes) },
      });
    } catch (err) {
      // A 400 is about these fixes and will be the same answer every time, so
      // the batch is given up and the others still go.
      if ((err as { status?: number }).status !== 400) throw err;
    }
  }
}
