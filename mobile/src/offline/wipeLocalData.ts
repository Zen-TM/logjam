// Erase everything this device holds for the departing user — the single
// function every account-transition path routes through.
//
// Every account-transition path (sign out, switching users, account deletion)
// must clear all user data so a departing user leaves no traces on disk for
// the next user.
//
// Guest mode especially relies on this: local data includes place coordinates,
// recorded tracks, downloaded map regions, imports, and sync mirrors. A single
// entry point prevents account transition paths from drifting apart.
//
// **Deliberately not wiped:** device preferences (`logjam-prefs.db`), bar the
// recent map searches, which are place names, and the chosen regions, which
// are the account's. Theme,
// app-lock and crash-report choices are statements about this handset, not
// about the account, and clearing them would silently disarm a lock the owner
// turned on. The guest-mode preference is cleared by the caller that knows the
// destination state, not here.
//
// **The list of stores is not maintained here.** On-disk trees come from
// `localStores.ts`, mirror tables from `sync/mirrorSchema.ts` and this
// database's tables from `wipedStores.ts`, which also says which of them hold
// what the sign-out confirmation must name — the same declarations the
// producers are built from, because a list kept beside the wipe would drift
// out of sync as new tables or caches are introduced.
//
// PRIVACY: this IS the privacy boundary between two users of one phone. A
// failure to delete is worth surfacing, so per-store failures are collected and
// returned rather than swallowed — but one failing store never prevents the
// others from being cleared. A step that throws is tried once more first: a
// library still writing to the folder being deleted fails one pass and not the
// next.
import { clearWeatherTile, t } from "@logjam/shared";
import { OfflineManager } from "@maplibre/maplibre-react-native";
import * as FileSystem from "expo-file-system/legacy";

import { invalidateCurrentUser } from "../api/apiFetch";
import { stopGeoPdfImportRun } from "../geopdf/importRunner";
import { forgetSlopeBandsEdit } from "../map/slopeBandsPreference";
import { clearRecentSearches } from "../map/recentSearches";
import { forgetShownLayers } from "../map/shownLayers";
import { stopSharpenedAreasForWipe } from "../map/sharpenedArchives";
import { forgetRegions } from "../regionsPreference";
import { forgetUnits } from "../unitsPreference";
import { stopPendingNotificationDeletesForWipe } from "../notifications/pendingNotificationDeletes";
import { stopPlansForWipe } from "../plans/plansCache";
import { setFocusedPlace } from "../places/focusedPlace";
import {
  resumeMediaDownloadsAfterWipe,
  stopMediaDownloadsForWipe,
} from "../sync/mediaCache";
import { stopNotificationsForWipe } from "../sync/notificationsCache";
import { wipeAllSyncData, withSyncTransaction } from "../sync/syncDb";
import { stopGaugesForWipe } from "../gauges/gaugeStorage";
import { stopWeatherMapForWipe } from "../weatherMap/weatherMapStorage";
import { stopWeatherForWipe } from "../weather/weatherStorage";
import { stopTrackRecordingForWipe } from "../tracks/trackRecorder";
import { CACHE_ROOT, WIPED_DIRS } from "./localStores";
import { clearOfflineDemCache } from "./demLookup";
import { resumeNswStoreAfterWipe, stopNswStoreForWipe } from "./nswStore";
import { cancelAllRegionDownloads } from "./regionDownloadQueue";
import { resumeAreaNamesAfterWipe, stopAreaNamesForWipe } from "./areaNames";
import { forgetSharpenedAreas } from "./sharpenedAreaStore";
import { getOfflineDb, notifyRegistryChanged } from "./registryDb";
import {
  lapsePlaceRegistries,
  resumePlaceRegistryAfterWipe,
  stopPlaceRegistryForWipe,
} from "./placeRegistry";
import { cacheEntryLabel, wipeFailureCause } from "./wipeFailure";
import { OFFLINE_TABLES } from "./wipedStores";

/**
 * How long a worker gets to stop before the wipe proceeds without it. Both
 * workers check their cancel token at a work-item boundary (a tile, a
 * rasteriser batch), so this is generous; blowing through it is reported as a
 * failed store rather than passed over, because a worker still running is a
 * worker that can re-create what is about to be deleted.
 */
const STOP_TIMEOUT_MS = 10_000;

/** How long a failed step waits before its second try. */
const RETRY_DELAY_MS = 300;

export type WipeResult = {
  /** Human-readable names of stores that could not be cleared. Empty = clean. */
  failed: string[];
  /** Why, one per failed step, in `wipeFailure.ts`'s codes. */
  reasons: string[];
};

/**
 * Clear the sync mirror, the outbox, the offline registry and every on-disk
 * data tree.
 *
 * The caller owns any "you have N unsynced changes" confirmation — this does
 * not ask, and by the time it runs the decision is already made.
 */
export async function wipeAllLocalData(): Promise<WipeResult> {
  const failed = new Set<string>();
  const reasons = new Set<string>();
  const fail = (store: string, step: string, cause: string) => {
    console.error(`Wipe: ${step}: ${cause}`);
    failed.add(store);
    reasons.add(`${step}: ${cause}`);
  };
  /** One step, tried twice. `step` is a fixed name, never a user's. */
  const clear = async (
    store: string,
    step: string,
    work: () => Promise<unknown>,
  ) => {
    try {
      await twice(work);
    } catch (err) {
      fail(store, step, wipeFailureCause(err));
    }
  };

  // STOP THE PRODUCERS FIRST. A region download or a GeoPDF import running
  // through the wipe re-created the directory the wipe had just deleted and
  // re-inserted its `map_artifact` row — the departing user's bounding box
  // landing in the next user's install AFTER the wipe reported `failed: []`.
  // Both calls also clear the module-level job state (region labels, bboxes,
  // the import's sheet name), which otherwise outlived sign-out for the life
  // of the JS context and rendered on the next account's Saved screen.
  //
  // A live track recording is a producer too: its foreground service keeps
  // delivering fixes into a `track` row this wipe is about to delete, and its
  // in-memory point series is the departing user's location history.
  //
  // The sharpened areas the map still has on screen: MLRN's request
  // transforms hold each one's presigned URL, and the map, mounted until the
  // wipe ends, would write their tile ranges into TileJSONs and the area list
  // again. Stopped first, so the area list's pending write sees it
  // (wipeLocalData.test.ts, "moves the sharpened areas' epoch before it
  // forgets the area list").
  stopSharpenedAreasForWipe();
  const stop = async (step: string, work: () => Promise<void>) => {
    try {
      if (!(await stoppedInTime(work)))
        fail(t`an active download`, step, "still-running");
    } catch (err) {
      fail(t`an active download`, step, wipeFailureCause(err));
    }
  };
  await Promise.all([
    stop("offline-map-downloads", () => cancelAllRegionDownloads()),
    // The merged NSW map is copied from the saves: held until the deletes are done.
    stop("nsw-map", () => stopNswStoreForWipe()),
    stop("geopdf-import", () => stopGeoPdfImportRun()),
    stop("track-recording", () => stopTrackRecordingForWipe()),
    stop("weather", () => stopWeatherForWipe()),
    stop("river-gauges", () => stopGaugesForWipe()),
    stop("weather-map", () => stopWeatherMapForWipe()),
    stop("sharpened-areas", () => forgetSharpenedAreas()),
    stop("plans", () => stopPlansForWipe()),
    stop("media-downloads", () => stopMediaDownloadsForWipe()),
    stop("notifications", () => stopNotificationsForWipe()),
    // A swiped-away notification waiting out its Undo toast would otherwise
    // settle into the next account's outbox.
    stop("notification-deletes", () => stopPendingNotificationDeletesForWipe()),
    // The place registry refresh is a producer too: held from here until the
    // lapse below has finished (nothing fetched, nothing installed), or a copy
    // of the departing account's region landing after the lapse would outlive it.
    stop("place-registry", () => stopPlaceRegistryForWipe()),
    // Writes beside the saved clips, and holds their names in memory.
    stop("area-names", () => stopAreaNamesForWipe()),
  ]);

  // The place registry refresh is held since its stop above: it resumes however
  // this ends, or one step that throws would leave it held until the next wipe.
  try {
    // In-memory DEM tiles, which are the terrain around the departing user's
    // saved areas. The files go with the region directory below; this is the copy
    // that would otherwise outlive them in the process.
    clearOfflineDemCache();

    // The held forecast tile (its archive handle and a z5 tile of values): in
    // memory like the DEM tiles, so the wipe path drops it too (ADR 0006).
    clearWeatherTile();

    // The in-memory `/users/me` record (username, email, preferences). Cached for
    // a minute to stop eight screens re-fetching it; a minute is long enough for
    // the next account to read the departing one's name off a settings screen.
    invalidateCurrentUser();
    // The departing user's last picked place.
    setFocusedPlace(null);

    // A slope-band edit not yet sent belongs to the account that made it.
    forgetSlopeBandsEdit();

    // The chosen regions are the departing account's: the next one is offered
    // the default until its own arrive.
    forgetRegions();

    // And the units they chose: the next account reads its own region's until
    // its choice arrives.
    forgetUnits();

    // The departing account's pins, routes and imports, as the map last drew
    // them for the save screen's preview.
    forgetShownLayers();

    // Recent map searches are place names in the device prefs store, which the
    // wipe otherwise leaves alone.
    clearRecentSearches();

    // MapLibre's own ambient cache. Every ONLINE basemap and topo tile the
    // previous user browsed is in there keyed by z/x/y — which IS the area they
    // were looking at, at the zoom they were working at (confirmed on device:
    // 13 tile rows survived a full sign-out byte-for-byte). `resetDatabase`
    // deletes the whole mbgl store, ambient cache and any pack alike; this app
    // keeps no MapLibre packs of its own (regions are our MBTiles files).
    //
    // A static import on purpose: in a dev build every `import()` is a fetch
    // from Metro, so this step failed whenever the dev server was unreachable
    // (release bundles resolve it in-process). Sign-out must not depend on it.
    await clear(t`map data cache`, "map-data-cache", () =>
      OfflineManager.resetDatabase(),
    );

    // Mirror + outbox + conflict shelf + notifications cache + sync bookkeeping.
    await clear(t`synced data`, "sync-tables", wipeAllSyncData);

    await clear(t`offline maps and tracks`, "offline-tables", async () => {
      const db = await getOfflineDb();
      await withSyncTransaction(db, async () => {
        for (const table of OFFLINE_TABLES) {
          await db.runAsync(`DELETE FROM ${table}`);
        }
        // Legacy waypoint leftovers on a device that never completed the
        // promotion — coordinates, so they go with everything else. IF EXISTS,
        // because the normal case is that the table is long gone.
        await db.runAsync("DROP TABLE IF EXISTS waypoint");
      });
      notifyRegistryChanged();
    });

    // The place registries of the regions the departing account chose or saved a
    // map over: with the chosen regions forgotten and the saved maps gone above,
    // only the default region's copy is left, as it was for an account that never
    // chose (placeRegistry.ts, WHICH COPIES). After the registry rows, because
    // "saved a map over" is read from them, and after the downloads are
    // cancelled, because a save still queued keeps its region.
    await clear(t`place names`, "place-names", lapsePlaceRegistries);

    // Files last: the registry rows that point at them are already gone, so a
    // failure here leaves orphaned blobs rather than rows pointing at nothing.
    for (const dir of WIPED_DIRS) {
      // Ours, so its name says nothing about the user.
      await clear(t`downloaded files`, dir.split("/").at(-2) ?? "folder", () =>
        FileSystem.deleteAsync(dir, { idempotent: true }),
      );
    }

    // Then everything else in the app's cache directory. The OS pickers copy
    // each attachment into a subdirectory of their own before handing us a URI;
    // the attach path deletes its copy, but files left there by earlier builds
    // outlive sign-out — confirmed on a handset after a full wipe.
    //
    // This is deliberately NOT a list of expo-image-picker's paths: those mirror
    // a third-party native module's internals and drift on upgrade. "Empty the
    // cache directory" names nothing that can drift and catches pre-existing
    // files as well as future ones. It is safe by contract — on Android `cacheDir`
    // is app-private scratch space the OS may delete at any moment to reclaim
    // storage, so nothing durable is allowed to live there, and every store
    // Logjam GPS keeps is under `documentDirectory` (localStores.ts).
    //
    // Last, and non-fatal: the privacy-critical stores above are already gone by
    // the time this runs, so a cache that will not empty is reported like any
    // other failed store rather than costing the rest of the wipe.
    let entries: string[] = [];
    await clear(t`cached files`, "cache", async () => {
      if (!CACHE_ROOT) throw new Error("No cacheDirectory to empty");
      entries = await FileSystem.readDirectoryAsync(CACHE_ROOT);
    });
    for (const entry of entries)
      await clear(t`cached files`, `cache/${cacheEntryLabel(entry)}`, () =>
        FileSystem.deleteAsync(`${CACHE_ROOT}${entry}`, { idempotent: true }),
      );

    return { failed: [...failed], reasons: [...reasons] };
  } finally {
    resumeMediaDownloadsAfterWipe();
    resumePlaceRegistryAfterWipe();
    resumeNswStoreAfterWipe();
    resumeAreaNamesAfterWipe();
  }
}

async function twice(
  work: () => Promise<unknown>,
  given: { up: boolean } = { up: false },
): Promise<void> {
  try {
    await work();
  } catch (err) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    // The wipe has moved on: a second stop now would reach the next account.
    if (given.up) throw err;
    await work();
  }
}

/** True when `work` finished on its own; false when the timeout beat it. Throws as it does. */
async function stoppedInTime(work: () => Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const given = { up: false };
  try {
    return await Promise.race([
      twice(work, given).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          given.up = true;
          resolve(false);
        }, STOP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
