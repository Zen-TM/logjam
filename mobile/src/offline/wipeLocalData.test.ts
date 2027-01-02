import { beforeEach, describe, expect, it, vi } from "vitest";

import { readShownLayers, rememberShownLayers } from "../map/shownLayers";
import { SYNC_TABLES } from "../sync/mirrorSchema";
import { wipeAllLocalData } from "./wipeLocalData";
import { readFocusedPlace, setFocusedPlace } from "../places/focusedPlace";

// wipeAllLocalData is the privacy boundary between two users of one phone;
// localStores.test.ts only guards that the stores are declared. These tests
// guard that the wipe acts on the declarations, in the right order, and that
// one failing store does not spare the rest.

const events: string[] = [];
let failOn: ((event: string) => boolean) | null = null;

function record(event: string) {
  events.push(event);
  if (failOn?.(event)) throw new Error(`boom: ${event}`);
}

function fakeDb() {
  return {
    execAsync: () => Promise.resolve(),
    getFirstAsync: () => Promise.resolve(null),
    getAllAsync: () => Promise.resolve([]),
    runAsync: (sql: string) => {
      record(`sql:${sql}`);
      return Promise.resolve({ changes: 0, lastInsertRowId: 0 });
    },
    withTransactionAsync: (task: () => Promise<void>) => task(),
  };
}

vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: () => Promise.resolve(fakeDb()),
}));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: (uri: string) => {
    record(`delete:${uri}`);
    return Promise.resolve();
  },
  readDirectoryAsync: () =>
    Promise.resolve(["image_cache", "Secret Falls.gpx", "Hidden Gully.kml"]),
}));
// The real file reaches react-native (Flow syntax vitest cannot parse).
vi.mock("./localStores", () => ({
  CACHE_ROOT: "file:///cache/",
  WIPED_DIRS: [
    "file:///docs/offline/regions/",
    "file:///docs/imports/",
    "file:///cache/logjam-scratch/",
  ],
}));
vi.mock("./registryDb", () => ({
  getOfflineDb: () => Promise.resolve(fakeDb()),
  notifyRegistryChanged: () => {},
}));
vi.mock("@logjam/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@logjam/shared")>()),
  clearWeatherTile: () => record("clear:weather-tile"),
}));
vi.mock("./nswStore", () => ({
  stopNswStoreForWipe: () => {
    record("stop:nsw");
    return Promise.resolve();
  },
  resumeNswStoreAfterWipe: () => record("resume:nsw"),
}));
vi.mock("./demLookup", () => ({ clearOfflineDemCache: () => {} }));
vi.mock("../api/apiFetch", () => ({ invalidateCurrentUser: () => {} }));
vi.mock("./regionDownloadQueue", () => ({
  cancelAllRegionDownloads: () => {
    record("stop:regions");
    return Promise.resolve();
  },
}));
vi.mock("../geopdf/importRunner", () => ({
  stopGeoPdfImportRun: () => {
    record("stop:geopdf");
    return Promise.resolve();
  },
}));
const stopTrack = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("../tracks/trackRecorder", () => ({
  stopTrackRecordingForWipe: () => {
    record("stop:track");
    return stopTrack();
  },
}));
const clearRecentSearches = vi.hoisted(() => vi.fn());
vi.mock("../map/recentSearches", () => ({ clearRecentSearches }));
const forgetSlopeBandsEdit = vi.hoisted(() => vi.fn());
vi.mock("../map/slopeBandsPreference", () => ({ forgetSlopeBandsEdit }));
const forgetRegions = vi.hoisted(() => vi.fn());
vi.mock("../regionsPreference", () => ({
  forgetRegions: () => {
    forgetRegions();
    record("forget:regions");
  },
}));
const forgetUnits = vi.hoisted(() => vi.fn());
vi.mock("../unitsPreference", () => ({ forgetUnits }));
vi.mock("./areaNames", () => ({
  stopAreaNamesForWipe: () => {
    record("stop:areanames");
    return Promise.resolve();
  },
  resumeAreaNamesAfterWipe: () => record("resume:areanames"),
}));
vi.mock("./placeRegistry", () => ({
  stopPlaceRegistryForWipe: () => {
    record("stop:placeregistry");
    return Promise.resolve();
  },
  resumePlaceRegistryAfterWipe: () => record("resume:registries"),
  lapsePlaceRegistries: () => {
    record("lapse:registries");
    return Promise.resolve();
  },
}));
vi.mock("../map/sharpenedArchives", () => ({
  stopSharpenedAreasForWipe: () => record("stop:sharpened"),
}));
vi.mock("./sharpenedAreaStore", () => ({
  forgetSharpenedAreas: () => {
    record("stop:sharpened-areas");
    return Promise.resolve();
  },
}));
vi.mock("../weather/weatherStorage", () => ({
  stopWeatherForWipe: () => {
    record("stop:weather");
    return Promise.resolve();
  },
}));
vi.mock("../gauges/gaugeStorage", () => ({
  stopGaugesForWipe: () => {
    record("stop:gauges");
    return Promise.resolve();
  },
}));
vi.mock("../weatherMap/weatherMapStorage", () => ({
  stopWeatherMapForWipe: () => {
    record("stop:weather-map");
    return Promise.resolve();
  },
}));
vi.mock("../notifications/pendingNotificationDeletes", () => ({
  stopPendingNotificationDeletesForWipe: () => {
    record("stop:notification-deletes");
    return Promise.resolve();
  },
}));
vi.mock("../sync/notificationsCache", () => ({
  stopNotificationsForWipe: () => {
    record("stop:notifications");
    return Promise.resolve();
  },
}));
vi.mock("../plans/plansCache", () => ({
  stopPlansForWipe: () => {
    record("stop:plans");
    return Promise.resolve();
  },
}));
vi.mock("../sync/mediaCache", () => ({
  resumeMediaDownloadsAfterWipe: () => record("resume:media"),
  stopMediaDownloadsForWipe: () => {
    record("stop:media");
    return Promise.resolve();
  },
}));
const resetDatabase = vi.hoisted(() => vi.fn());
vi.mock("@maplibre/maplibre-react-native", () => ({
  OfflineManager: { resetDatabase: () => resetDatabase() },
}));
vi.mock("../sync/syncDb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sync/syncDb")>()),
  notifyMirrorChanged: () => {},
}));

beforeEach(() => {
  events.length = 0;
  failOn = null;
  stopTrack.mockReset().mockResolvedValue(undefined);
  resetDatabase.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("wipeAllLocalData", () => {
  // Mutation: leave the focused place held after a sign-out.
  it("forgets the place in focus", async () => {
    setFocusedPlace("made-up-place");
    await wipeAllLocalData();
    expect(readFocusedPlace()).toBeNull();
  });

  // Red if a directory is dropped from the loop (or from WIPED_DIRS' use).
  // Mutation: drop clearRecentSearches() from wipeAllLocalData.
  it("forgets the recent map searches", async () => {
    await wipeAllLocalData();
    expect(clearRecentSearches).toHaveBeenCalledOnce();
  });

  // Mutation: drop forgetShownLayers() from wipeAllLocalData, and the save
  // screen's preview draws the departing account's pins for the next one.
  it("forgets what the map last drew", async () => {
    const none = { type: "FeatureCollection" as const, features: [] };
    rememberShownLayers({
      ownedPins: none,
      sharedPins: none,
      routes: [],
      placeRoutes: false,
      tripRoutes: false,
      tracks: true,
      imports: [],
      geoPdfs: [],
    });
    expect(readShownLayers()).not.toBeNull();
    await wipeAllLocalData();
    expect(readShownLayers()).toBeNull();
  });

  // Mutation: drop forgetSlopeBandsEdit() from wipeAllLocalData, and the same
  // account signing back in has its slope bands ignored until a restart.
  it("forgets a slope-band edit not yet sent", async () => {
    forgetSlopeBandsEdit.mockClear();
    await wipeAllLocalData();
    expect(forgetSlopeBandsEdit).toHaveBeenCalledOnce();
  });

  // Mutation: drop forgetRegions() from wipeAllLocalData, and the next account
  // on this phone is offered the previous one's regions.
  it("forgets the chosen regions", async () => {
    forgetRegions.mockClear();
    await wipeAllLocalData();
    expect(forgetRegions).toHaveBeenCalledOnce();
  });

  // The place registries a departing account holds are kept by what it chose
  // and saved over, which the wipe has just deleted. Mutation: drop
  // `lapsePlaceRegistries()` from the wipe, move it above `forgetRegions()`, or
  // move it above the offline registry's DELETE, and the next user's phone keeps
  // the regions the last one chose or saved a map over.
  it("lets the place registries lapse after the chosen regions and saved maps are gone", async () => {
    await wipeAllLocalData();
    const lapse = events.indexOf("lapse:registries");
    expect(lapse).toBeGreaterThanOrEqual(0);
    expect(lapse).toBeGreaterThan(events.indexOf("forget:regions"));
    expect(lapse).toBeGreaterThan(
      events.indexOf("sql:DELETE FROM map_artifact"),
    );
  });

  // The registry refresh is held from the wipe's stop until its lapse has
  // finished, and runs again for the next account whatever the lapse did.
  // Mutation: drop `resumePlaceRegistryAfterWipe()` from the wipe, or move it
  // above the lapse, and the next account's place names are never fetched, or a
  // check fetches between the two.
  it("holds the place registry refresh until the lapse has finished, then lets it run again", async () => {
    await wipeAllLocalData();
    const stop = events.indexOf("stop:placeregistry");
    const lapse = events.indexOf("lapse:registries");
    const resume = events.indexOf("resume:registries");
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(lapse).toBeGreaterThan(stop);
    expect(resume).toBeGreaterThan(lapse);

    events.length = 0;
    failOn = (e) => e === "lapse:registries";
    await wipeAllLocalData();
    expect(events).toContain("resume:registries");
  });

  // Mutation: drop `stopAreaNamesForWipe()` from the wipe, and a pass still
  // reading a clip writes the departing account's place names after the delete;
  // drop the resume, and no area is indexed until a restart.
  it("stops the saved areas' names before the files go, then lets them run again", async () => {
    await wipeAllLocalData();
    const gone = events.indexOf("delete:file:///docs/offline/regions/");
    expect(events.indexOf("stop:areanames")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("stop:areanames")).toBeLessThan(gone);
    expect(events.indexOf("resume:areanames")).toBeGreaterThan(gone);
  });

  // A step between the stop and the lapse that throws must not leave the
  // refresh held until the next wipe or an app restart. Mutation: resume only
  // after the lapse, inside the lapse's own `try`, and this goes red.
  it("lets the place registry refresh run again when a step between its stop and its lapse throws", async () => {
    forgetRegions.mockImplementationOnce(() => {
      throw new Error("boom: forgetRegions");
    });
    await expect(wipeAllLocalData()).rejects.toThrow("boom: forgetRegions");
    expect(events).toContain("stop:placeregistry");
    expect(events).not.toContain("lapse:registries");
    expect(events).toContain("resume:registries");
    // Mutation: drop `resumeMediaDownloadsAfterWipe()`, or take it out of the
    // `finally`, and no photo or route file downloads until a restart.
    expect(events).toContain("resume:media");
  });

  // Mutation: drop the try/catch around `lapsePlaceRegistries()` in the wipe, and
  // a copy that will not delete stops the rest of the wipe, or goes unreported.
  it("reports a place registry that will not delete, and still clears the others", async () => {
    failOn = (e) => e === "lapse:registries";
    const { failed } = await wipeAllLocalData();
    expect(failed).toContain("place names");
    expect(events).toContain("delete:file:///cache/logjam-scratch/");
  });

  // Mutation: drop forgetUnits() from wipeAllLocalData, and the next account
  // on this phone reads the previous one's units until its own arrive.
  it("forgets the chosen units", async () => {
    forgetUnits.mockClear();
    await wipeAllLocalData();
    expect(forgetUnits).toHaveBeenCalledOnce();
  });

  it("deletes every declared directory", async () => {
    const { failed } = await wipeAllLocalData();
    expect(failed).toEqual([]);
    for (const dir of [
      "file:///docs/offline/regions/",
      "file:///docs/imports/",
      "file:///cache/logjam-scratch/",
    ]) {
      expect(events).toContain(`delete:${dir}`);
    }
  });

  // Red if wipeAllSyncData stops iterating SYNC_TABLES (mirror, outbox,
  // conflict shelf) or the wipe stops calling it.
  it("clears every declared sync table", async () => {
    await wipeAllLocalData();
    for (const table of SYNC_TABLES) {
      expect(events).toContain(`sql:DELETE FROM ${table.name}`);
    }
  });

  // Red if a table is dropped from OFFLINE_TABLES (map_artifact, tracks, route
  // drafts) or its DELETE is replaced by something that spares rows.
  it("clears the offline registry tables and drops the legacy waypoint table", async () => {
    await wipeAllLocalData();
    for (const table of [
      "map_artifact",
      "track",
      "track_point",
      "geo_pdf_import",
      "route_draft",
    ]) {
      expect(events).toContain(`sql:DELETE FROM ${table}`);
    }
    expect(events).toContain("sql:DROP TABLE IF EXISTS waypoint");
  });

  // Red if the stop calls move after (or are removed from before) the first
  // delete: a live producer would re-create what the wipe just removed, and
  // the sharpened areas' transforms would keep their presigned URLs.
  // Mutation: drop `stopPlansForWipe()` from the wipe, and a plan fetch
  // landing after sign-out writes the departing user's plan back; drop
  // `stopNotificationsForWipe()`, and an inbox fetch does the same; drop
  // `stopPlaceRegistryForWipe()`, and a place-name copy fetched for the
  // departing account's region lands after the lapse; drop
  // `stopWeatherMapForWipe()`, and a kept run lands after the delete; drop
  // `stopPendingNotificationDeletesForWipe()`, and a swipe waiting out its Undo
  // settles into the next account's outbox; drop `stopMediaDownloadsForWipe()`,
  // and a route file coming down is written after the delete.
  it("stops every producer before deleting anything", async () => {
    await wipeAllLocalData();
    const firstDelete = events.findIndex((e) => /^(sql|delete):/.test(e));
    for (const stop of [
      "stop:regions",
      "stop:geopdf",
      "stop:track",
      "stop:weather",
      "stop:gauges",
      "stop:weather-map",
      "stop:sharpened",
      "stop:sharpened-areas",
      "stop:media",
      "stop:plans",
      "stop:notifications",
      "stop:notification-deletes",
      "stop:placeregistry",
      "stop:nsw",
    ]) {
      const at = events.indexOf(stop);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(firstDelete);
    }
  });

  // Mutation: drop `resumeNswStoreAfterWipe()`, and the next account's saves
  // are never drawn.
  it("lets the NSW store run again, after the deletes", async () => {
    await wipeAllLocalData();
    const last = events.findLastIndex((e) => /^(sql|delete):/.test(e));
    expect(events.indexOf("resume:nsw")).toBeGreaterThan(last);
  });

  // Mutation: drop `clearWeatherTile()` from the wipe, and the held forecast
  // tile (archive handle, tile values) outlives the sign-out in memory.
  it("drops the held forecast tile", async () => {
    await wipeAllLocalData();
    expect(events).toContain("clear:weather-tile");
  });

  // Red if the per-directory try/catch is removed or hoisted around the loop,
  // so one failing delete aborts the rest or goes unreported.
  it("reports a failing store and still clears the others", async () => {
    failOn = (e) => e === "delete:file:///docs/imports/";
    const { failed } = await wipeAllLocalData();
    expect(failed).toContain("downloaded files");
    expect(events).toContain("delete:file:///cache/logjam-scratch/");
    expect(events).toContain("sql:DELETE FROM map_artifact");
  });

  // Mutation: call `work` once in `twice`, and a library writing to the folder
  // as it is deleted raises the warning.
  it("tries a failed step again before it reports it", async () => {
    let failures = 0;
    failOn = (e) =>
      e === "delete:file:///cache/image_cache" && ++failures === 1;
    expect(await wipeAllLocalData()).toEqual({ failed: [], reasons: [] });
    expect(
      events.filter((e) => e === "delete:file:///cache/image_cache"),
    ).toHaveLength(2);
  });

  // Mutation: pass the entry's or the error's own text on as the reason.
  it("says which steps failed, with no file's name", async () => {
    failOn = (e) => e.startsWith("delete:file:///cache/") || e === "stop:plans";
    const { failed, reasons } = await wipeAllLocalData();
    expect(failed).toEqual([
      "an active download",
      "downloaded files",
      "cached files",
    ]);
    expect(reasons).toEqual([
      "plans: error",
      "logjam-scratch: error",
      "cache/image_cache: error",
      "cache/other: error",
    ]);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "Secret",
    );
  });

  // Mutation: drop `given.up` from `twice`, and a stop that fails late runs
  // again once the next account is in.
  it("does not try a stop again once the wipe has moved on", async () => {
    vi.useFakeTimers();
    try {
      let reject!: (err: Error) => void;
      stopTrack.mockImplementationOnce(
        () => new Promise<void>((_, no) => (reject = no)),
      );
      const wiping = wipeAllLocalData();
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await wiping).reasons).toEqual([
        "track-recording: still-running",
      ]);
      reject(new Error("late"));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(stopTrack).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  // Red if the area epoch moves after the area list is forgotten: a list
  // landing while the wipe waits would pass the epoch check and put the
  // departing account's areas back after the forget.
  it("moves the sharpened areas' epoch before it forgets the area list", async () => {
    await wipeAllLocalData();
    expect(events.indexOf("stop:sharpened")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("stop:sharpened")).toBeLessThan(
      events.indexOf("stop:sharpened-areas"),
    );
  });

  // Red if a failure in the mirror wipe is swallowed or aborts the later steps.
  it("reports a failing sync wipe and still clears the offline registry", async () => {
    failOn = (e) => e === `sql:DELETE FROM ${SYNC_TABLES[0].name}`;
    const { failed } = await wipeAllLocalData();
    expect(failed).toContain("synced data");
    expect(events).toContain("sql:DELETE FROM map_artifact");
  });
});

// The sign-out wipe resets MapLibre's ambient tile cache, and a failure there
// is reported rather than swallowed. Dropping the `resetDatabase` call turns
// the first test red; dropping the `failed.push(t`map data cache`)` turns the
// second red.
describe("wipeAllLocalData and the MapLibre tile cache", () => {
  it("resets the ambient cache and reports a clean wipe", async () => {
    expect(await wipeAllLocalData()).toEqual({ failed: [], reasons: [] });
    expect(resetDatabase).toHaveBeenCalledOnce();
  });

  it("names the tile cache as failed, and still clears the rest", async () => {
    resetDatabase.mockRejectedValue(new Error("boom"));
    expect(await wipeAllLocalData()).toEqual({
      failed: ["map data cache"],
      reasons: ["map-data-cache: error"],
    });
    expect(events).toContain("sql:DELETE FROM map_artifact");
  });
});
