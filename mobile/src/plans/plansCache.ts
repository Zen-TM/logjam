// Trip plans on this phone: fetched and cached, not synced (ADR 0017, the
// inbox's pattern in `sync/notificationsCache.ts`). The last GET /plans is
// the list; each plan opened keeps its last GET /plans/:id verbatim, so it
// reads offline. Both tables are mirror tables kept through a mirror reset
// (`keepOnReset` in `sync/mirrorSchema.ts`): sign-out and a user change wipe
// them, a resync or a schema bump does not.
//
// PRIVACY: a cached plan holds names, coordinates, write-ups and people's
// answers (phone numbers among them). App-private, behind the app lock, and
// never logged: errors here are logged as they are thrown, and no payload is
// ever passed to a logger (`sentry/scrubEvent.test.ts` covers a plan's keys).
import {
  ApiError,
  opensPreview,
  type TripPlanSummary,
  type TripPlanView,
} from "@logjam/shared";
import { AppState } from "react-native";

import { assertSpaceFor } from "../offline/freeSpace";
import { canRunNow } from "../offline/networkPolicy";
import {
  getSyncDb,
  notifyMirrorChanged,
  withSyncTransaction,
} from "../sync/syncDb";
import {
  deletePlanFolder,
  downloadPlanFiles,
  fetchPlanFile,
  missingPlanFiles,
  planFileUri,
  planFiles,
  prunePlanFiles,
  sweepPlanFolders,
} from "./planFiles";
import { getPlan, getPlans } from "./plansApi";

export type PlansList = {
  plans: TripPlanSummary[];
  fetchedAt: string;
  etag: string | null;
};

export type CachedPlan = {
  plan: TripPlanView;
  fetchedAt: string;
  downloadedAt: string | null;
};

/** What the list needs to know of each cached plan, without its payload. */
export type CachedPlanStamp = {
  updatedAt: string;
  downloadedAt: string | null;
};

export async function readPlansList(): Promise<PlansList | null> {
  const db = await getSyncDb();
  const row = await db.getFirstAsync<{
    fetched_at: string;
    payload_json: string;
    etag: string | null;
  }>("SELECT fetched_at, payload_json, etag FROM plans_list_cache LIMIT 1");
  if (!row) return null;
  try {
    return {
      plans: JSON.parse(row.payload_json),
      fetchedAt: row.fetched_at,
      etag: row.etag ?? null,
    };
  } catch {
    return null;
  }
}

export async function readCachedPlan(
  planId: string,
): Promise<CachedPlan | null> {
  const db = await getSyncDb();
  const row = await db.getFirstAsync<{
    fetched_at: string;
    downloaded_at: string | null;
    payload_json: string;
  }>(
    "SELECT fetched_at, downloaded_at, payload_json FROM plans_cache WHERE plan_id = ?",
    planId,
  );
  if (!row) return null;
  try {
    const plan = JSON.parse(row.payload_json);
    // A copy downloaded before the API sent points is not refetched offline.
    for (const place of plan.places ?? []) place.points ??= [];
    return {
      plan,
      fetchedAt: row.fetched_at,
      downloadedAt: row.downloaded_at,
    };
  } catch {
    return null;
  }
}

export async function readCachedPlanStamps(): Promise<
  Map<string, CachedPlanStamp>
> {
  const db = await getSyncDb();
  const rows = await db.getAllAsync<{
    plan_id: string;
    plan_updated_at: string;
    downloaded_at: string | null;
  }>("SELECT plan_id, plan_updated_at, downloaded_at FROM plans_cache");
  return new Map(
    rows.map((row) => [
      row.plan_id,
      { updatedAt: row.plan_updated_at, downloadedAt: row.downloaded_at },
    ]),
  );
}

/** Opening a plan online always fetches it: the list's stamp only moves when
 *  the list is polled, so "the list says nothing moved" can be a copy the API
 *  has already left behind. (Only a plan being left or deleted skips it.)
 *  Guard: plansCache.test.ts ("fetchesOnOpen"). */
export function fetchesOnOpen(online: boolean, leaving: boolean): boolean {
  return online && !leaving;
}

/** The poll says the plan moved on since this phone's copy was fetched. */
export function planChanged(
  summary: Pick<TripPlanSummary, "updatedAt">,
  stamp: CachedPlanStamp | undefined,
): boolean {
  return (
    stamp !== undefined &&
    Date.parse(summary.updatedAt) > Date.parse(stamp.updatedAt)
  );
}

/** The same question for one plan from the list and the stamps: the list card
 *  and the plan's page both ask it of `plan_updated_at`, so they cannot say
 *  different things about one plan. Guard: plansCache.test.ts ("planMovedOn"). */
export function planMovedOn(
  planId: string,
  list: { plans: Pick<TripPlanSummary, "id" | "updatedAt">[] } | null,
  stamps: ReadonlyMap<string, CachedPlanStamp>,
): boolean {
  const summary = list?.plans.find((row) => row.id === planId);
  return summary != null && planChanged(summary, stamps.get(planId));
}

// The sign-out wipe bumps this, so a GET in flight across it cannot write the
// departing user's plans back after the wipe (ADR 0006: the wipe stops the
// producers before it deletes). Read before the GET, checked inside the
// write's transaction, which the wipe's shares.
let epoch = 0;
// Plans this phone just left or deleted: a fetch begun before the write can
// land after it, and must not put the plan back. A poll that lists one as
// active again (rejoined) takes it off.
const dropped = new Set<string>();

/** Called by the sign-out wipe (`offline/wipeLocalData.ts`). */
export async function stopPlansForWipe(): Promise<void> {
  epoch += 1;
  dropped.clear();
  // A download stops before its next file (`downloadPlanFiles`' `alive`).
  await Promise.allSettled([...downloads]);
}

// Download for the trip runs, so the wipe can wait for them to stop.
const downloads = new Set<Promise<unknown>>();

/**
 * GET /plans, and the cache follows: the list is replaced, and a cached plan
 * the caller is no longer an active member of (missing from the poll, or back
 * to invited) is dropped, unless it was fetched after this poll began: that
 * fetch is newer news than this list. Throws on failure and leaves the cache
 * alone.
 */
export async function pollPlans(): Promise<PlansList> {
  const began = epoch;
  const startedAt = new Date().toISOString();
  const cachedList = await readPlansList();
  // A 304 says the cached list is still the server's answer, and the poll goes
  // on with it: what it drops, sweeps and refetches is decided the same way.
  const fresh = await getPlans(cachedList?.etag ?? null);
  const plans = fresh.data ? fresh.data.plans : (cachedList?.plans ?? []);
  const etag = fresh.data ? fresh.etag : (cachedList?.etag ?? null);
  const fetchedAt = new Date().toISOString();
  const active = new Set(
    plans.filter((plan) => plan.status === "active").map((plan) => plan.id),
  );
  const db = await getSyncDb();
  await withSyncTransaction(db, async () => {
    if (began !== epoch) return;
    for (const id of active) dropped.delete(id);
    await db.runAsync("DELETE FROM plans_list_cache");
    await db.runAsync(
      "INSERT INTO plans_list_cache (fetched_at, payload_json, etag) VALUES (?, ?, ?)",
      fetchedAt,
      JSON.stringify(plans),
      etag,
    );
    const cached = await db.getAllAsync<{ plan_id: string }>(
      "SELECT plan_id FROM plans_cache",
    );
    for (const { plan_id } of cached) {
      if (!active.has(plan_id))
        await db.runAsync(
          "DELETE FROM plans_cache WHERE plan_id = ? AND fetched_at <= ?",
          plan_id,
          startedAt,
        );
    }
  });
  // A dropped plan's files go with it.
  const stamps = await readCachedPlanStamps();
  await sweepPlanFolders(new Set(stamps.keys()));
  notifyMirrorChanged();
  // The poll is how Logjam GPS learns a downloaded plan changed.
  if (began === epoch)
    for (const summary of plans) {
      const stamp = stamps.get(summary.id);
      if (stamp?.downloadedAt && planChanged(summary, stamp))
        void fetchPlan(summary.id).catch(() => {
          // Offline wording is for the user who opens it; the old copy stays.
        });
    }
  return { plans, fetchedAt, etag };
}

/**
 * Whether a plan opened as an invite still opens as its preview. Offline,
 * the cached list decides (`opensPreview`), so an old invite push or Inbox
 * row tapped after joining opens the downloaded plan. Online, the preview's
 * own read decides: a cached "active" may be older than a re-invite.
 */
export async function opensAsPreview(
  planId: string,
  online: boolean,
): Promise<boolean> {
  if (online) return true;
  const list = await readPlansList();
  return opensPreview(
    true,
    list?.plans.find((plan) => plan.id === planId)?.status,
  );
}

/** How old a cached copy's presigned URLs may be and still open: the API
 *  signs a plan's photos and files for an hour (api/src/lib/mediaPresign.ts),
 *  so this leaves ten minutes for a viewer left open. */
export const PLAN_URLS_FRESH_MS = 50 * 60_000;

/**
 * The plan with URLs that will still load: the cached copy while fresh, else
 * fetched again. For opening a file that isn't on the phone, online.
 */
export async function planForUrls(planId: string): Promise<TripPlanView> {
  const cached = await readCachedPlan(planId);
  if (cached && Date.now() - Date.parse(cached.fetchedAt) < PLAN_URLS_FRESH_MS)
    return cached.plan;
  return (await fetchPlan(planId)).plan;
}

/**
 * GET /plans/:id into the cache, keeping when it was downloaded. A 404 means
 * the caller can no longer see it, so the cached copy goes too.
 */
export async function fetchPlan(
  planId: string,
  keepDownloaded = true,
): Promise<CachedPlan> {
  const began = epoch;
  let plan: TripPlanView;
  try {
    plan = await getPlan(planId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      const db = await getSyncDb();
      await db.runAsync("DELETE FROM plans_cache WHERE plan_id = ?", planId);
      await deletePlanFolder(planId);
      notifyMirrorChanged();
    }
    throw err;
  }
  const fetchedAt = new Date().toISOString();
  const db = await getSyncDb();
  const downloadedAt = await withSyncTransaction(db, async () => {
    // Signed out meanwhile: the caller still gets what it asked for, the
    // phone keeps none of it.
    if (began !== epoch || dropped.has(planId)) return null;
    await db.runAsync(
      `INSERT INTO plans_cache (plan_id, fetched_at, plan_updated_at, payload_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(plan_id) DO UPDATE SET fetched_at = excluded.fetched_at,
         plan_updated_at = excluded.plan_updated_at, payload_json = excluded.payload_json`,
      planId,
      fetchedAt,
      plan.updatedAt,
      JSON.stringify(plan),
    );
    const stamp = await db.getFirstAsync<{ downloaded_at: string | null }>(
      "SELECT downloaded_at FROM plans_cache WHERE plan_id = ?",
      planId,
    );
    return stamp?.downloaded_at ?? null;
  });
  notifyMirrorChanged();
  // An item gone from the plan takes its downloaded file with it.
  if (began === epoch)
    void prunePlanFiles(planId, planFiles(plan)).catch(console.error);
  // A downloaded plan keeps itself current: whatever fetched it (the poll
  // saying it moved, a push, opening it), its new files follow. Quiet; the
  // map area is the user's choice and is never re-fetched.
  if (keepDownloaded && downloadedAt && began === epoch)
    void keepDownloadCurrent(planId, plan, began);
  return { plan, fetchedAt, downloadedAt };
}

const keeping = new Set<string>();

/** The files a downloaded plan gained, fetched without a word. A failure
 *  leaves the stamp and the files as they were: the page then offers the rest
 *  from its ⋯, and says why only if the user opens one. Guard: plansCache.test.ts. */
async function keepDownloadCurrent(
  planId: string,
  plan: TripPlanView,
  began: number,
): Promise<void> {
  if (keeping.has(planId)) return;
  keeping.add(planId);
  try {
    await downloadFiles(planId, plan, began, () => {});
  } catch (err) {
    console.error(err);
  } finally {
    keeping.delete(planId);
  }
}

/** Refetch a plan only if this phone already holds it: a push about it. */
export async function refreshCachedPlan(planId: string): Promise<void> {
  if (!(await readCachedPlanStamps()).has(planId)) return;
  await fetchPlan(planId);
}

/**
 * The poll on return to the foreground, and once at sign-in, through the
 * sync job's connection rule: a few kilobytes of JSON (ADR 0013: never a
 * timer). The Plans screen polls on its own when it opens.
 */
export function registerPlansPoll(): () => void {
  const run = () =>
    void canRunNow("sync").then((allowed) => {
      if (allowed) pollPlans().catch(console.error);
    });
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") run();
  });
  run();
  return () => subscription.remove();
}

/**
 * After a write: the plan, unless it is gone for the caller (left, deleted),
 * is fetched again, so the page reads what the API now holds; the caller
 * waits for that alone. The list follows in the background, since no sheet
 * is waiting on it. A failed refetch is logged, not thrown: the write itself
 * succeeded.
 */
export async function afterPlanWrite(
  planId: string,
  gone = false,
): Promise<void> {
  if (gone) {
    dropped.add(planId);
    const db = await getSyncDb();
    await db.runAsync("DELETE FROM plans_cache WHERE plan_id = ?", planId);
    await deletePlanFolder(planId);
    // Told now: the poll below may fail, and the list must not keep its mark.
    notifyMirrorChanged();
  }
  void pollPlans().catch(console.error);
  if (!gone) await fetchPlan(planId).catch(console.error);
}

/**
 * Download for the trip: the plan fetched again (fresh presigned URLs), then
 * every file it points at that is not on the phone yet, then stamped
 * downloaded. A failure leaves what was fetched and no stamp. False when the
 * sign-out wipe stopped it: nothing was downloaded to report.
 */
export function downloadPlan(
  planId: string,
  onProgress: (doneBytes: number, totalBytes: number) => void,
): Promise<boolean> {
  const run = runDownload(planId, onProgress);
  downloads.add(run);
  void run.catch(() => {}).finally(() => downloads.delete(run));
  return run;
}

/**
 * One of a plan's files on this phone, fetched first if it isn't (its URL
 * signed afresh when the cached one may have expired): what the PDF viewer and
 * Download read. It stays with the plan's other files, so it opens offline
 * from then on. Null when the plan no longer has it, or the sign-out wipe
 * stopped it.
 */
export function planFileOnPhone(
  planId: string,
  fileId: string,
): Promise<string | null> {
  const run = fetchOne(planId, fileId);
  downloads.add(run);
  void run.catch(() => {}).finally(() => downloads.delete(run));
  return run;
}

async function fetchOne(
  planId: string,
  fileId: string,
): Promise<string | null> {
  const began = epoch;
  const find = (plan: TripPlanView | undefined) =>
    plan && planFiles(plan).find((each) => each.id === fileId);
  const cached = find((await readCachedPlan(planId))?.plan);
  if (cached && (await missingPlanFiles(planId, [cached])).length === 0)
    return planFileUri(planId, cached);
  const file = find(await planForUrls(planId));
  if (!file) return null;
  await assertSpaceFor(file.sizeBytes);
  if (!(await fetchPlanFile(planId, file, () => began === epoch))) return null;
  // The plan's page reads again which files are here.
  notifyMirrorChanged();
  return planFileUri(planId, file);
}

async function runDownload(
  planId: string,
  onProgress: (doneBytes: number, totalBytes: number) => void,
): Promise<boolean> {
  const began = epoch;
  const alive = () => began === epoch;
  const { plan } = await fetchPlan(planId, false);
  if (!alive()) return false;
  return downloadFiles(planId, plan, began, onProgress);
}

async function downloadFiles(
  planId: string,
  plan: TripPlanView,
  began: number,
  onProgress: (doneBytes: number, totalBytes: number) => void,
): Promise<boolean> {
  const alive = () => began === epoch;
  const missing = await missingPlanFiles(planId, planFiles(plan));
  const total = missing.reduce((sum, file) => sum + file.sizeBytes, 0);
  // ADR 0005: nothing large is written without asking whether it fits.
  await assertSpaceFor(total);
  onProgress(0, total);
  const complete = await downloadPlanFiles(
    planId,
    missing,
    (done) => onProgress(done, total),
    alive,
  );
  if (!complete) return false;
  const db = await getSyncDb();
  let stamped = false;
  await withSyncTransaction(db, async () => {
    if (!alive()) return;
    await db.runAsync(
      "UPDATE plans_cache SET downloaded_at = ? WHERE plan_id = ?",
      new Date().toISOString(),
      planId,
    );
    stamped = true;
  });
  notifyMirrorChanged();
  return stamped;
}
