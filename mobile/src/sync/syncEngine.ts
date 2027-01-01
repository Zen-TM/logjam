// Sync cycle orchestration: cycle = push (outbox flush) then pull (delta).
// Triggers: app foreground while online, connectivity regained, debounced after
// local mutation, manual pull-to-refresh. NEVER a background timer — battery is
// a field resource.
import { AppState } from "react-native";
import {
  ApiError,
  computeBackoffMs,
  SYNC_GIVE_UP_AFTER_MS,
  t,
} from "@logjam/shared";

import { isNoResponse } from "../api/noResponse";
import { isReachableNow, subscribeReconnect } from "../map/connectivity";

import { fetchCurrentUser } from "../api/queries";
import { canRunNow } from "../offline/networkPolicy";
import { runDeltaPull, SyncApplyError } from "./deltaPull";
import { flushOutbox } from "./flush";
import { combineGuestPlaces, noteGuestPlaces } from "./guestMerge";
import { syncRouteFiles, syncThumbnailCache } from "./mediaCache";
import { sendRejectedFixes } from "../tracks/rejectedFixes";
import { sweepTrackBackups } from "../tracks/trackBackup";
import { upgradeTrackClimbs } from "../tracks/trackClimb";
import { setMutationSyncHandler } from "./mediaSyncBridge";
import {
  APPLY_FAILED_KEY,
  clearMirror,
  clearSyncStateValue,
  getSyncStateValue,
  setSyncStateValue,
} from "./syncDb";

/**
 * Why the last cycle failed. `unreachable` is the network — offline, a 5xx, an
 * expired token — and a retry is a real promise. `applyFailed` is the server
 * answering fine and Logjam GPS failing to apply what it sent: a retry re-fetches
 * the same page and fails identically, so the copy must not blame the link or
 * promise a retry, and the failure has to reach the screen built to list sync
 * problems instead of hiding behind a self-healing message.
 *
 * `unsupported` is the server not having the sync endpoints at all (404). Same
 * shape as `applyFailed` — a retry re-sends the same request to the same absent
 * route — but the cause is a server older than Logjam GPS, so there is nothing on
 * the phone to repair and nothing for the user to decide. Without this, the
 * backoff ladder would retry a 404 repeatedly, waking the radio under a status
 * line promising a retry that cannot work.
 */
export type SyncErrorKind = "unreachable" | "applyFailed" | "unsupported";

export type SyncStatus = {
  state: "idle" | "syncing" | "error";
  /** ISO instant of the last successful cycle, null before first sync. */
  lastSyncAt: string | null;
  /** User-safe message for the error state (no row contents). */
  errorMessage: string | null;
  errorKind: SyncErrorKind | null;
  /**
   * ISO instant the queue stopped getting answers, once that has lasted a day
   * of this phone being online with Logjam GPS in front (`noteUnanswered`).
   * Null otherwise. Nothing for the user to resolve: the status line says it.
   */
  waitingSince: string | null;
};

let status: SyncStatus = {
  state: "idle",
  lastSyncAt: null,
  errorMessage: null,
  errorKind: null,
  waitingSince: null,
};
const statusListeners = new Set<(status: SyncStatus) => void>();

export function getSyncStatus(): SyncStatus {
  return status;
}

export function onSyncStatusChanged(
  listener: (status: SyncStatus) => void,
): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function setStatus(next: Partial<SyncStatus>): void {
  status = { ...status, ...next };
  for (const listener of statusListeners) listener(status);
}

// The mirror needs the account's user id to shape share rows (direction /
// counterpart). Persisted, so an offline cycle never blocks on /users/me — but
// re-checked every cycle the server can answer (apiFetch caches the record for
// a minute, so this is not a request per cycle). An id that no longer matches
// the signed-in account silently inverts every share: outgoing stored as 'in',
// incoming as 'out', every counterpart the wrong person (for example where
// changing identity skips the sign-in wipe).
//
// A mismatch rebuilds the MIRROR, which is derived from the id and re-pulls
// from zero. The outbox stays: it is unsent work, and an account switch that
// should have taken it goes through wipeAllLocalData at sign-in, not here.
async function resolveCurrentUserId(): Promise<string> {
  const persisted = await getSyncStateValue("userId");
  let current: string;
  try {
    current = (await fetchCurrentUser()).id;
  } catch (err) {
    // Offline or unauthorised: the push and pull fail the same way, so the
    // persisted id only has to carry the cycle as far as that failure.
    if (persisted) return persisted;
    throw err;
  }
  if (persisted !== current) {
    if (persisted) {
      console.warn(
        "sync: persisted user id did not match the account; rebuilding the mirror",
      );
      await clearMirror();
    }
    // The first cycle after a sign-in. Before the id, so a crash between the
    // two leaves the note to be written again.
    else await noteGuestPlaces();
    await setSyncStateValue("userId", current);
  }
  return current;
}

// One cycle at a time; a trigger during a running cycle queues exactly one
// follow-up (coalesced — ten triggers still mean one more cycle).
let running: Promise<void> | null = null;
let followUpRequested = false;

async function runCycleOnce(): Promise<void> {
  const userId = await resolveCurrentUserId();
  try {
    await combineGuestPlaces(userId);
  } catch (err) {
    if (isNoResponse(err)) await noteUnanswered();
    throw err;
  }
  // Cycle order (DESIGN.md): push then pull, so the pull's rebase sees post-flush
  // server state and just-created rows come back confirmed.
  //
  // The pull runs even when the push failed. One unsendable op — a media file
  // the OS reclaimed, say, which throws with no HTTP status and so is never
  // parked — must not abort the cycle before the pull and stop the mirror
  // receiving server changes. Push failure is still a cycle failure; it just
  // isn't a pull failure.
  // BEFORE the flush, so anything it registers goes up in this same cycle
  // rather than waiting for the next one. Best-effort like the thumbnail cache
  // below: a recording that cannot be written to disk is not a reason to stop
  // the mirror receiving server changes, and the sweep itself is the retry.
  await sweepTrackBackups().catch(() => {});
  // After the sweep, so a track it has just registered has a file to carry
  // the new figures, and before the flush for the same reason as the sweep.
  await upgradeTrackClimbs().catch(() => {});
  let flushError: unknown = null;
  let retryingOps = 0;
  try {
    retryingOps = (await flushOutbox()).retrying;
  } catch (err) {
    flushError = err;
  }
  if (isNoResponse(flushError)) await noteUnanswered();
  else await clearUnanswered();
  await runDeltaPull(userId);
  if (flushError) throw flushError;
  // Eager thumbnail cache: best-effort — an offline-again failure
  // must not mark the whole cycle failed (rows retry next pass).
  await syncThumbnailCache().catch(() => {});
  // Not awaited: hundreds of files must not hold the status at "syncing" or
  // the next cycle back.
  void syncRouteFiles().catch(() => {});
  // Nor these, and after the flush: the API keeps them beside a recording it
  // already has.
  void sendRejectedFixes().catch(() => {});
  await clearSyncStateValue(APPLY_FAILED_KEY);
  setStatus({
    state: "idle",
    lastSyncAt: new Date().toISOString(),
    errorMessage: null,
    errorKind: null,
  });
  // Ops the server refused for a reason that may not hold next time. The cycle
  // SUCCEEDED — the mirror is current and the status says so — but work is
  // still waiting, and nothing else would come back for it: the ladder arms on
  // a failed cycle, and this one didn't fail. The counter is deliberately NOT
  // reset here, so a server that keeps saying 503 is asked at growing
  // intervals rather than every few seconds for the day it takes
  // `shouldGiveUpOnSyncOp` to park the op in front of the user.
  if (retryingOps > 0) {
    scheduleBackoffRetry();
    return;
  }
  retryAttempt = 0;
}

// ── queued work nobody is answering ──────────────────────────────────────────
//
// A send that gets no answer is never counted against its op (flush.ts), so an
// op can sit queued for good without reaching Sync issues, and should: there is
// nothing about it for the user to decide. What they are owed is the fact,
// once it has gone on long enough to be one.
//
// "Long enough" is a day of this phone calling itself online with Logjam GPS
// in front of someone. Not wall time: a week in a canyon, or a week in a
// drawer, is Logjam GPS working as designed. And no timer measures it (ADR 0013):
// the only clock is the gap between two failed cycles, which the foreground
// ladder keeps under five minutes, so a longer gap means the time between was
// spent in the background or asleep and adds nothing.
export const UNANSWERED_KEY = "unansweredSends";
/** Above the ladder's five-minute cap plus a cycle of timeouts. */
const UNANSWERED_GAP_MAX_MS = 10 * 60_000;
/** Epoch ms of the last unanswered flush that counted. In memory on purpose:
 *  a restart is a gap. */
let lastUnansweredAt: number | null = null;

async function noteUnanswered(): Promise<void> {
  const now = Date.now();
  const gap = lastUnansweredAt === null ? 0 : now - lastUnansweredAt;
  if (AppState.currentState === "background" || !(await isReachableNow())) {
    lastUnansweredAt = null;
    return;
  }
  lastUnansweredAt = now;
  let stored: { ms?: unknown; since?: unknown } = {};
  try {
    stored = JSON.parse((await getSyncStateValue(UNANSWERED_KEY)) ?? "{}") as {
      ms?: unknown;
      since?: unknown;
    };
  } catch {
    // Unreadable is the same as absent: the count starts again.
  }
  const ms =
    (typeof stored.ms === "number" ? stored.ms : 0) +
    // A clock set back between two failures is a negative gap, and adding
    // it would take time off the count (syncEngine.test.ts).
    (gap > 0 && gap <= UNANSWERED_GAP_MAX_MS ? gap : 0);
  const since =
    typeof stored.since === "string"
      ? stored.since
      : new Date(now).toISOString();
  await setSyncStateValue(UNANSWERED_KEY, JSON.stringify({ ms, since }));
  setStatus({ waitingSince: ms >= SYNC_GIVE_UP_AFTER_MS ? since : null });
}

async function clearUnanswered(): Promise<void> {
  lastUnansweredAt = null;
  // One write per cycle would be the common case paying for the rare one.
  if ((await getSyncStateValue(UNANSWERED_KEY)) !== null) {
    await clearSyncStateValue(UNANSWERED_KEY);
  }
  if (status.waitingSince !== null) setStatus({ waitingSince: null });
}

// APPLY_FAILED_KEY lives in syncDb (with the other sync_state keys) because
// deltaPull writes it too, and importing it from here would close an
// engine → pull → engine cycle. Re-exported so existing callers are unaffected.
export { APPLY_FAILED_KEY };

export function requestSync(): Promise<void> {
  if (running) {
    followUpRequested = true;
    return running;
  }
  // Triggers are unregistered but an in-flight promise can still resolve into
  // one: refuse to start after the shell handed the engine back.
  if (stopped) return Promise.resolve();
  setStatus({ state: "syncing", errorMessage: null, errorKind: null });
  running = (async () => {
    try {
      await runCycleOnce();
      while (followUpRequested) {
        followUpRequested = false;
        await runCycleOnce();
      }
    } catch (err) {
      followUpRequested = false;
      if (err instanceof SyncApplyError) {
        // Nothing about waiting changes the outcome, so do not schedule a
        // retry the user is then told about. The recovery is a fresh mirror
        // (or a new Logjam GPS version), offered from Sync issues.
        console.error("sync: delta page could not be applied", err.cause);
        await setSyncStateValue(
          APPLY_FAILED_KEY,
          new Date().toISOString(),
        ).catch(() => {});
        setStatus({
          state: "error",
          errorMessage: t`This phone couldn't apply an update.`,
          errorKind: "applyFailed",
        });
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        // The route is missing, not the resource: /sync/push and /sync/delta
        // are the only paths this cycle calls, so a 404 means the server has
        // no sync endpoints. Retrying cannot conjure them, so no ladder — the
        // ordinary triggers (foreground, reconnect) still try again later, for
        // free, which is what recovers this once the API catches up.
        //
        // The outbox is untouched on purpose: the ops stay queued and flush
        // when the server does have the route.
        console.error(`sync: server has no ${err.method} ${err.path}`);
        setStatus({
          state: "error",
          errorMessage: t`This server doesn't support sync yet.`,
          errorKind: "unsupported",
        });
        return;
      }
      // Offline or server trouble: quiet failure — the mirror keeps serving.
      // Exponential-backoff retry (1 s..5 min jitter) on top of the
      // event triggers, so a flaky link recovers without user action.
      setStatus({
        state: "error",
        errorMessage: t`Couldn't sync. Will try again.`,
        errorKind: "unreachable",
      });
      scheduleBackoffRetry();
    } finally {
      running = null;
    }
  })();
  return running;
}

let retryAttempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** Set by the trigger cleanup: no cycle and no timer may outlive sign-out. */
let stopped = false;

function scheduleBackoffRetry(): void {
  // A cycle already in flight when the shell unmounts still lands here on
  // failure; it must not install a fresh timer after cleanup has run (which
  // would create a loop issuing authenticated requests with no owner).
  if (stopped || retryTimer) return;
  // The ladder is for a flaky link, not for a phone with no signal and a screen
  // that has been off for six hours. A backgrounded client has two triggers that
  // already recover it — the foreground edge and the offline→online edge — so a
  // retry there can only wake the radio to fail again, and on a trip that is one
  // wakeup every few minutes for the whole day (the recorder's foreground
  // service keeps this process alive the entire time).
  //
  // `=== "background"`, not `!== "active"`: Android reports `"unknown"` until
  // the first AppState event, and the very first cycle of a launch runs inside
  // that window — testing for active would drop the ladder for the one failure
  // most likely to need it.
  //
  // The counter resets rather than carrying over, so the cycle the next
  // foreground fires starts at the bottom of the ladder instead of at the
  // five-minute cap.
  if (AppState.currentState === "background") {
    retryAttempt = 0;
    return;
  }
  const delay = computeBackoffMs(retryAttempt);
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // NOT behind `canRunNow`. It reads as the obvious battery guard and is a
    // trap: a metered-disallowed connection would decline, the ladder would end
    // with nothing to restart it (`subscribeReconnect` is edge-triggered on
    // reachability, and cellular→Wi-Fi is not that edge), and the status line
    // would sit on "Couldn't sync. Will try again." forever.
    void requestSync();
  }, delay);
}

// ── debounced local-mutation trigger (DESIGN.md) ────────────────────────────────────

const MUTATION_SYNC_DEBOUNCE_MS = 10_000;
let mutationTimer: ReturnType<typeof setTimeout> | null = null;

/** Called by the outbox after every enqueue: one cycle fires 10 s after the
 * LAST local edit, so a burst of field edits flushes as one batch. */
export function scheduleMutationSync(): void {
  if (mutationTimer) clearTimeout(mutationTimer);
  mutationTimer = setTimeout(() => {
    mutationTimer = null;
    // Unasked, so it answers to the same connection policy as the other
    // automatic triggers; the work stays in the outbox until one is allowed.
    // NOT through `requestAutoSync`: this trigger is already debounced by ten
    // seconds of quiet, and putting it behind the shared rate limit as well
    // would silently drop the flush of an edit made just after a foreground
    // cycle.
    void canRunNow("sync").then((allowed) => {
      if (allowed) void requestSync();
    });
  }, MUTATION_SYNC_DEBOUNCE_MS);
}

// ── triggers ─────────────────────────────────────────────────────────────────

/** Minimum gap between automatic (non-manual) trigger firings. */
const AUTO_SYNC_MIN_INTERVAL_MS = 10_000;
let lastAutoSyncAt = 0;

/**
 * An UNASKED cycle. Everything the user asks for by hand goes through
 * `requestSync` directly and is never gated — tapping "Sync now" on mobile data
 * is the user saying they want it on mobile data, and a button that silently
 * declines is worse than no button.
 *
 * Sync defaults to allowed on mobile data (`networkPolicy.ts`): a cycle is a
 * few kilobytes of JSON and the route files the phone lacks, and a trip log
 * that waits for Wi-Fi is a trip log that exists on one phone for the week it
 * matters. The switch is for people roaming or on a hard cap.
 */
function requestAutoSync(): void {
  const now = Date.now();
  if (now - lastAutoSyncAt < AUTO_SYNC_MIN_INTERVAL_MS) return;
  lastAutoSyncAt = now;
  void canRunNow("sync").then((allowed) => {
    if (allowed) void requestSync();
  });
}

/**
 * Wire the automatic sync triggers. Call once from the authenticated shell;
 * returns a cleanup for sign-out.
 */
export function registerSyncTriggers(): () => void {
  // A previous registration's cleanup left the engine stopped; a fresh sign-in
  // starts from clean module state rather than inheriting the old one's.
  stopped = false;
  lastUnansweredAt = null;
  // The stored count belongs to the queue and survives; the sentence is
  // restored by the next unanswered cycle, never inherited from a session.
  status = { ...status, waitingSince: null };
  retryAttempt = 0;
  lastAutoSyncAt = 0;
  followUpRequested = false;

  // Wire the post-enqueue trigger (outbox + media paths call it via the
  // bridge), then run the one-time promotion of legacy local-only waypoints
  // into the synced mirror (best-effort; retried next launch on failure).
  setMutationSyncHandler(scheduleMutationSync);
  void import("./outbox")
    .then((outbox) => outbox.migrateLegacyWaypoints())
    .catch(() => {});

  // Logjam GPS returns to foreground.
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") requestAutoSync();
  });

  // Connectivity regained (edge-triggered: offline → online).
  const netInfoUnsub = subscribeReconnect(requestAutoSync);

  // Initial cycle on registration (fresh sign-in / app start).
  requestAutoSync();

  return () => {
    stopped = true;
    followUpRequested = false;
    setMutationSyncHandler(null);
    appStateSub.remove();
    netInfoUnsub();
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (mutationTimer) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
  };
}
