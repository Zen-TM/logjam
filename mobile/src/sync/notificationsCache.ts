// Notifications offline cache: notifications are
// deliberately NOT in the delta protocol — they're refetch-and-cache. The
// last GET /notifications response is stored, with its ETag and the queued
// inbox ops replayed over it, so the inbox renders offline; a live fetch
// refreshes it and the cache follows. Opening the inbox fetches, and so do
// launch, each return to the foreground and each push that arrives while
// Logjam GPS is open (`registerInboxRefresh`), for the tab badge.
//
// PRIVACY: notification payloads carry place references (ids only by the
// push-payload rule, but titles/names may appear) — app-private, behind the
// app lock, never logged.
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";
import type { TNotification } from "../api/types";
import { getNotifications } from "../api/queries";
import { tallyNotifications } from "@logjam/shared";
import { canRunNow } from "../offline/networkPolicy";
import { getSyncDb, notifyMirrorChanged, withSyncTransaction } from "./syncDb";

export type NotificationsCache = {
  notifications: TNotification[];
  total: number | null;
  fetchedAt: string;
  /** The ETag of the response this copy came from; null once a patch has
   *  changed it here or a queued op was replayed over it, so the next fetch
   *  is a full one. */
  etag: string | null;
};

// The sign-out wipe bumps this, so a GET or a patch in flight when the wipe
// begins cannot write the departing user's inbox back after it (ADR 0006: the
// wipe stops the producers before it deletes). Read before the GET or the
// patch's read, checked inside the write's transaction, which the wipe's
// shares. Guards: notificationsCache.test.ts "writes nothing when a sign-out
// wipe began during the fetch", wipeLocalData.test.ts "stops every producer
// before deleting anything".
let epoch = 0;

/** Called by the sign-out wipe (`offline/wipeLocalData.ts`). */
export async function stopNotificationsForWipe(): Promise<void> {
  epoch += 1;
}

async function writeCache(
  notifications: TNotification[],
  total: number | null,
  began: number,
  etag: string | null = null,
): Promise<void> {
  const db = await getSyncDb();
  // The ETag rides in the payload, not a column: a new mirror column would
  // mean a MIRROR_SCHEMA_VERSION bump, and every phone pulling its mirror again.
  const payload = JSON.stringify({ notifications, total, etag });
  const changed = await withSyncTransaction(db, async () => {
    if (began !== epoch) return false;
    // A refresh that brings back what is already here writes nothing, so it
    // wakes none of the screens listening for mirror changes.
    const stored = await db.getFirstAsync<{ payload_json: string }>(
      "SELECT payload_json FROM notifications_cache LIMIT 1",
    );
    if (stored?.payload_json === payload) return false;
    // Single-row cache: replace wholesale.
    await db.runAsync("DELETE FROM notifications_cache");
    await db.runAsync(
      "INSERT INTO notifications_cache (fetched_at, payload_json) VALUES (?, ?)",
      new Date().toISOString(),
      payload,
    );
    return true;
  });
  // EVERY change announces itself, the fetch's included. AppShell recomputes
  // the badge from this cache, and only on this signal — without notifying on
  // fetch, a refresh bringing back a different read state would update the list
  // and leave the tab badge on the old number. One notify beside the one write
  // is what keeps the two agreeing.
  if (changed) notifyMirrorChanged();
}

export async function readNotificationsCache(): Promise<NotificationsCache | null> {
  const db = await getSyncDb();
  const row = await db.getFirstAsync<{
    fetched_at: string;
    payload_json: string;
  }>("SELECT fetched_at, payload_json FROM notifications_cache LIMIT 1");
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.payload_json) as {
      notifications: TNotification[];
      total: number | null;
      etag?: string | null;
    };
    return {
      notifications: parsed.notifications,
      total: parsed.total,
      fetchedAt: row.fetched_at,
      etag: parsed.etag ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * The inbox mutations this device has made but not yet pushed, read straight
 * off the outbox (the table, not the module — importing `outbox.ts` here would
 * close a cycle through `syncDb`).
 *
 * `GET /notifications` is the authority on `read` and on which rows exist, so
 * a fetch that ignored the queue would undo every pending change the moment it
 * landed: a marked-read row would go back to saying New (the race that already
 * forced `patchCachedPayload` to exist), and a row deleted offline would come
 * back from the dead on the next pull-to-refresh. Replaying the queue over the
 * response is what makes the fetch agree with the screen; the ops themselves
 * then settle it server-side.
 *
 * `deadRemote` ops are skipped — the server row is gone, so they are no longer
 * a statement about anything.
 */
async function pendingInboxOps(): Promise<{
  deleted: Set<string>;
  read: Map<string, boolean>;
}> {
  const db = await getSyncDb();
  const rows = await db.getAllAsync<{ op: string; entity_id: string }>(
    `SELECT op, entity_id FROM outbox
     WHERE entity = 'notification' AND state != 'deadRemote' ORDER BY seq ASC`,
  );
  const deleted = new Set<string>();
  const read = new Map<string, boolean>();
  // In seq order, so the last op for a row wins — the same rule the server
  // applies when the queue eventually flushes.
  for (const row of rows) {
    if (row.op === "delete") deleted.add(row.entity_id);
    else if (row.op === "markRead") read.set(row.entity_id, true);
    else if (row.op === "markUnread") read.set(row.entity_id, false);
  }
  return { deleted, read };
}

/**
 * Fetch notifications and refresh the offline cache. Throws on network
 * failure (the caller falls back to readNotificationsCache) — a failed
 * fetch must NOT wipe a good cache (notificationsCache.test.ts).
 */
export async function fetchAndCacheNotifications(): Promise<NotificationsCache> {
  const began = epoch;
  const sent = (await readNotificationsCache())?.etag ?? null;
  let fresh = await getNotifications(sent);
  let data = fresh.data;
  let total = fresh.total;
  if (data === null) {
    // A 304: the copy is still the server's answer, and it goes through the
    // same replay as a fresh one. Unless it changed while the request was out
    // (a patch, which dropped the ETag, or a wipe): then the whole list after
    // all, rather than a reply about a copy that is no longer here.
    const copy = await readNotificationsCache();
    if (copy !== null && copy.etag === sent) {
      data = copy.notifications;
      total = fresh.total ?? copy.total;
    } else {
      fresh = await getNotifications(null);
      data = fresh.data ?? [];
      total = fresh.total;
    }
  }
  const { etag } = fresh;
  const pending = await pendingInboxOps();
  const notifications = data
    .filter((notification) => !pending.deleted.has(notification.id))
    .map((notification) => {
      const read = pending.read.get(notification.id);
      return read === undefined ? notification : { ...notification, read };
    });
  const stillDeleting = data.length - notifications.length;
  const adjustedTotal =
    total === null
      ? null
      : Math.max(notifications.length, total - stillDeleting);
  // A copy with a queued op replayed over it (a row it drops, or any read
  // flag) is no longer the response its ETag names: kept, an op that never
  // reaches the server (refused, or discarded from Sync issues) would stay on
  // screen, since every later refresh is a 304.
  const kept = stillDeleting === 0 && pending.read.size === 0 ? etag : null;
  await writeCache(notifications, adjustedTotal, began, kept);
  return {
    notifications,
    total: adjustedTotal,
    fetchedAt: new Date().toISOString(),
    etag: kept,
  };
}

/**
 * Refreshes the cache whenever Logjam GPS comes to the front, as the plans poll
 * does, and when a push arrives while it is open (every push is an inbox row),
 * so the tab badge counts what arrived since the inbox was last opened. Best
 * effort, if the connection rule allows: a failed one leaves the cache as it
 * was. Apart from the sync cycle on purpose: that runs after every edit, and
 * this is the whole inbox whenever it changed.
 */
export function registerInboxRefresh(): () => void {
  const run = () =>
    void canRunNow("sync").then((allowed) => {
      if (allowed) fetchAndCacheNotifications().catch(() => {});
    });
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") run();
  });
  const pushed = Notifications.addNotificationReceivedListener(run);
  run();
  return () => {
    foreground.remove();
    pushed.remove();
  };
}

/** Unread count derived from the cache — drives the inbox tab badge so it
 * drops immediately on a (possibly offline) mark-read and stays correct
 * offline. Null when no cache exists yet (before the first refresh lands:
 * first launch, or never online since); callers fall back to the server count
 * then.
 *
 * ONE BULK SHARE IS ONE UNREAD THING, not the twelve rows it created
 * (`tallyNotifications`) — the badge has to mean what the list shows, and the
 * list collapses a batch to a single row. Note the server fallback above cannot:
 * `GET /notifications/unread-count` counts rows and knows nothing about
 * batches. It is only ever used before the first fetch, and the first fetch
 * replaces it.
 *
 * `hidden` is the rows a swipe has taken off the list but not yet deleted
 * (`pendingDeletes.hidden()`): the badge leaves them out, as the list does. */
export async function getCachedUnreadCount(
  hidden: ReadonlySet<string> = new Set(),
): Promise<number | null> {
  const cache = await readNotificationsCache();
  if (!cache) return null;
  return tallyNotifications(
    cache.notifications.filter((n) => !hidden.has(n.id)),
  ).unread;
}

/**
 * Optimistically merge fields into ONE cached notification's payload, so a row
 * the user just acted on restyles itself without a refetch.
 *
 * This avoids a race with the outbox push: `GET /notifications` is the
 * authority on `read`, so re-fetching immediately after a mark-read can
 * race the outbox push and write `read: false` back over it — the row the user
 * just answered would go on saying "New". Patching the one field we already
 * know the server will agree with (an accepted send is accepted) keeps the row
 * in place, keeps it read, and costs no request.
 */
export async function patchCachedPayload(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const began = epoch;
  const cache = await readNotificationsCache();
  if (!cache) return;
  const next = cache.notifications.map((notification) =>
    notification.id === id
      ? { ...notification, payload: { ...notification.payload, ...patch } }
      : notification,
  );
  await writeCache(next, cache.total, began);
}

/** Optimistically flip cached read flags so the inbox reflects a mark-read (or
 * a mark-UNread) before the next fetch — which is also what keeps an offline
 * read consistent with the action. `ids === "all"` marks everything. */
export async function patchCachedRead(
  ids: string[] | "all",
  read = true,
): Promise<void> {
  const began = epoch;
  const cache = await readNotificationsCache();
  if (!cache) return;
  const idSet = ids === "all" ? null : new Set(ids);
  const next = cache.notifications.map((notification) =>
    idSet === null || idSet.has(notification.id)
      ? { ...notification, read }
      : notification,
  );
  await writeCache(next, cache.total, began);
}

/**
 * Drop notifications from the cache, so a delete takes the row off screen at
 * once and STAYS off it offline — the queued delete op is what eventually tells
 * the server, and the next fetch after that agrees.
 *
 * `total` is decremented with them: it is the server's count of everything,
 * including rows past the list cap, and leaving it alone would make the
 * truncation arithmetic claim hidden rows that don't exist.
 */
export async function removeCachedNotifications(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const began = epoch;
  const cache = await readNotificationsCache();
  if (!cache) return;
  const idSet = new Set(ids);
  const next = cache.notifications.filter(
    (notification) => !idSet.has(notification.id),
  );
  const removed = cache.notifications.length - next.length;
  await writeCache(
    next,
    cache.total === null ? null : Math.max(next.length, cache.total - removed),
    began,
  );
}
