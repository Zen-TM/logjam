// Offline media cache: delta media rows are metadata
// only — blobs come via POST /media/download-urls (presigned, short-lived,
// never persisted). Policy: after each pull, thumbnails and every route file
// (GPX, KML, GeoJSON) are cached eagerly, so a route draws with no signal;
// full-res photos and videos lazily on view.
//
// PRIVACY: cached blobs are place photos and precise location files —
// app-private storage only (documentDirectory, covered by allowBackup=false),
// paths tracked in the mirror so tombstone apply deletes them with their rows.
import * as FileSystem from "expo-file-system/legacy";
import { AppState } from "react-native";
import { downloadFromPresignedUrl } from "../api/presignedTransfer";
import {
  categoryHasThumbnail,
  MEDIA_SIZE_CAPS,
  mediaCategory,
  TRACK_MIME_TYPES,
} from "@logjam/shared";

import { apiFetch } from "../api/apiFetch";
import { getSyncDb, notifyMirrorChanged, withSyncTransaction } from "./syncDb";
import { hasSpaceFor } from "../offline/freeSpace";
import { canRunNow, isMeteredAllowed } from "../offline/networkPolicy";
import { MEDIA_CACHE_DIR as CACHE_DIR } from "../offline/localStores";

const DOWNLOAD_URLS_BATCH = 100;
/** Smaller than the thumbnails': the URLs last an hour, and a route file may
 *  be 20 MB. */
const ROUTE_BATCH = 20;
const ROUTES_AT_ONCE = 3;
/** An unasked download leaves the phone at least this much. */
const ROUTE_SPACE_FLOOR = 200 * 1024 * 1024;

type DownloadUrlItem = {
  id: string;
  displayUrl: string;
  thumbnailUrl: string | null;
};

async function ensureCacheDir(): Promise<void> {
  await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true }).catch(
    () => {},
  );
}

async function fetchDownloadUrls(ids: string[]): Promise<DownloadUrlItem[]> {
  const { items } = await apiFetch<{ items: DownloadUrlItem[] }>(
    "/media/download-urls",
    { method: "POST", body: { ids } },
  );
  return items;
}

/**
 * Media the server answered WITHOUT a thumbnail URL. Their row keeps
 * `local_thumb_path IS NULL` forever, so without tracking them the eager pass
 * would re-select them and re-POST /media/download-urls after every successful
 * pull — one avoidable round trip per bad row per sync cycle, indefinitely, on
 * the radio the battery rules exist to protect. The lazy view fetch still
 * covers them.
 *
 * ponytail: in-memory, so the first pass of each launch still asks once.
 * Persisting it means a mirror column and a MIRROR_SCHEMA_VERSION bump (which
 * drops and refetches every user's mirror) — not worth it for one request per
 * launch; do it if the row count ever makes that first pass expensive.
 */
const thumbnailMissing = new Set<string>();

/**
 * Eager thumbnail pass — called after each successful pull (best-effort;
 * failures leave rows uncached and the next pass retries). Only rows whose
 * MIME category carries a thumbnail are considered.
 */
export async function syncThumbnailCache(): Promise<void> {
  const db = await getSyncDb();
  const rows = await db.getAllAsync<{ id: string; media_type: string }>(
    `SELECT id, media_type FROM media
     WHERE sync_state = 'synced' AND local_thumb_path IS NULL`,
  );
  const wanted = rows.filter((row) => {
    if (thumbnailMissing.has(row.id)) return false;
    const category = mediaCategory(row.media_type);
    return category !== null && categoryHasThumbnail(category);
  });
  if (wanted.length === 0) return;

  await ensureCacheDir();
  let cachedAny = false;
  for (let i = 0; i < wanted.length; i += DOWNLOAD_URLS_BATCH) {
    const batch = wanted.slice(i, i + DOWNLOAD_URLS_BATCH);
    const items = await fetchDownloadUrls(batch.map((row) => row.id));
    for (const item of items) {
      if (!item.thumbnailUrl) {
        // Terminal: the server has decided this row has no thumbnail (a
        // pre-thumbnail legacy row, a category mismatch). Asking again cannot
        // change the answer.
        thumbnailMissing.add(item.id);
        continue;
      }
      const path = `${CACHE_DIR}${item.id}.thumb`;
      try {
        // downloadAsync writes the body regardless of HTTP status — an S3
        // error XML saved as a "thumbnail" poisons the cache, so gate on 200
        // and delete anything else.
        const result = await downloadFromPresignedUrl(item.thumbnailUrl, path);
        if (result.status !== 200) {
          await FileSystem.deleteAsync(path, { idempotent: true });
          continue;
        }
        await db.runAsync(
          "UPDATE media SET local_thumb_path = ? WHERE id = ?",
          path,
          item.id,
        );
        cachedAny = true;
      } catch {
        // Presign expired / network flake: retried on the next pass.
      }
    }
  }
  if (cachedAny) notifyMirrorChanged();
}

/** One download per file: the viewer wraps, so in a set of two the same photo
 *  is the page on both sides, and both ask at once. */
const displayFetches = new Map<string, Promise<string | null>>();

/**
 * Lazy full-res fetch on view. Returns the local file URI, or null
 * when the blob isn't cached and can't be fetched (offline) — the caller
 * renders the thumbnail with an "available online" hint.
 */
export function ensureDisplayCached(mediaId: string): Promise<string | null> {
  const running = displayFetches.get(mediaId);
  if (running) return running;
  const fetching = cacheDisplay(mediaId).finally(() =>
    displayFetches.delete(mediaId),
  );
  displayFetches.set(mediaId, fetching);
  return fetching;
}

async function cacheDisplay(mediaId: string): Promise<string | null> {
  const { signal } = wipeAbort;
  const db = await getSyncDb();
  const row = await db.getFirstAsync<{ local_display_path: string | null }>(
    "SELECT local_display_path FROM media WHERE id = ?",
    mediaId,
  );
  if (row?.local_display_path) {
    const info = await FileSystem.getInfoAsync(row.local_display_path);
    if (info.exists) return row.local_display_path;
  }
  if (signal.aborted) return null; // a wipe is under way
  try {
    const url =
      batchUrls.get(mediaId) ??
      (await fetchDownloadUrls([mediaId]))[0]?.displayUrl;
    if (!url) return null; // invisible/deleted server-side (omitted)
    const writing = writeDisplay(mediaId, url, signal);
    writes.add(writing);
    return await writing.finally(() => writes.delete(writing));
  } catch {
    return null;
  }
}

/** Throws when the transfer fails; null when there is nothing to keep. */
async function writeDisplay(
  mediaId: string,
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  const db = await getSyncDb();
  await ensureCacheDir();
  const path = `${CACHE_DIR}${mediaId}.display`;
  const discard = () => FileSystem.deleteAsync(path, { idempotent: true });
  try {
    const result = await downloadFromPresignedUrl(url, path, undefined, signal);
    if (result.status !== 200) {
      routeFailures.set(mediaId, (routeFailures.get(mediaId) ?? 0) + 1);
      await discard();
      return null;
    }
    // The row may have gone while the file came down (a tombstone, a delete
    // here, a sign-out): then nothing would ever unlink it. In the write lock,
    // so a delta page can't delete the row between reading its paths and this.
    const { changes } = await withSyncTransaction(db, () =>
      db.runAsync(
        `UPDATE media SET local_display_path = ?
         WHERE id = ? AND sync_state != 'pendingDelete'`,
        path,
        mediaId,
      ),
    );
    if (changes === 0) {
      await discard();
      return null;
    }
    return path;
  } catch (err) {
    await discard().catch(() => {});
    throw err;
  }
}

// ── route files, after each pull ─────────────────────────────────────────────

/** The current batch's presigned URLs, so a map layer asking for one of these
 *  files downloads it from the same answer instead of asking again. */
const batchUrls = new Map<string, string>();
/** Files being written, for the wipe to wait on. */
const writes = new Set<Promise<unknown>>();
let wipeAbort = new AbortController();

/** Route files not to ask for again this launch: gone from the server, or
 *  refused twice. Opening one still tries. A transfer that broke off is not
 *  counted: on a weak signal that would give up on every file. */
const routeFailures = new Map<string, number>();
const ROUTE_GIVE_UP = 2;

let routePass: Promise<void> | null = null;
let routeAsked = false;

/**
 * Download every route file the phone lacks, a few at a time. Not awaited by
 * the sync cycle. Stops in the background, on mobile data the user disallowed,
 * short of space or out of reach, and the next sync carries on. `asked` is the
 * user's "Sync now", which runs on mobile data like the rest of that cycle.
 */
export function syncRouteFiles(asked = false): Promise<void> {
  routeAsked ||= asked;
  routePass ??= downloadRouteFiles(wipeAbort.signal).finally(() => {
    routePass = null;
    routeAsked = false;
  });
  return routePass;
}

/** For the wipe: stop the pass and every download, and wait for the writes.
 *  Nothing starts until `resumeMediaDownloadsAfterWipe`, so a sync cycle
 *  still running can't begin another pass. */
export async function stopMediaDownloadsForWipe(): Promise<void> {
  wipeAbort.abort();
  batchUrls.clear();
  await Promise.allSettled([...writes]);
}

export function resumeMediaDownloadsAfterWipe(): void {
  wipeAbort = new AbortController();
}

async function downloadRouteFiles(signal: AbortSignal): Promise<void> {
  const db = await getSyncDb();
  const tried = new Set<string>();
  let cachedAny = false;
  let stopped = false;
  let broken = 0;
  const mayContinue = async () =>
    !stopped &&
    !signal.aborted &&
    AppState.currentState !== "background" &&
    (await canRunNow("sync", routeAsked || isMeteredAllowed("sync")));

  try {
    while (await mayContinue()) {
      const rows = await db.getAllAsync<{
        id: string;
        file_size_bytes: string | null;
      }>(
        `SELECT id, file_size_bytes FROM media
         WHERE sync_state = 'synced' AND local_display_path IS NULL
           AND media_type IN (${TRACK_MIME_TYPES.map(() => "?").join(", ")})`,
        ...TRACK_MIME_TYPES,
      );
      const batch = rows
        .filter(
          (row) =>
            !tried.has(row.id) &&
            (routeFailures.get(row.id) ?? 0) < ROUTE_GIVE_UP,
        )
        .slice(0, ROUTE_BATCH);
      if (batch.length === 0) break;

      const items = await fetchDownloadUrls(batch.map((row) => row.id));
      if (signal.aborted) break;
      for (const item of items) batchUrls.set(item.id, item.displayUrl);

      const next = batch.values();
      const worker = async () => {
        // One iterator between the workers, so each file is taken once.
        for (const row of next) {
          if (!(await mayContinue()) || signal.aborted) return;
          tried.add(row.id);
          if (!batchUrls.has(row.id)) {
            routeFailures.set(row.id, ROUTE_GIVE_UP);
            continue;
          }
          const size = Number(row.file_size_bytes ?? MEDIA_SIZE_CAPS.track);
          if (!(await hasSpaceFor(ROUTE_SPACE_FLOOR + size))) {
            stopped = true;
            return;
          }
          const refusals = routeFailures.get(row.id);
          if (await ensureDisplayCached(row.id)) {
            cachedAny = true;
            broken = 0;
          } else if (routeFailures.get(row.id) === refusals) {
            // Broke off, one after another: the signal, not the files.
            broken += 1;
            if (broken >= ROUTES_AT_ONCE) stopped = true;
          }
        }
      };
      await Promise.all(Array.from({ length: ROUTES_AT_ONCE }, worker));
      batchUrls.clear();
    }
  } finally {
    batchUrls.clear();
    // Once a pass, not once a file: each one re-runs every mirror read.
    if (cachedAny) notifyMirrorChanged();
  }
}
