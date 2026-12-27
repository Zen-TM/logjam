// The route files that follow a pull (mediaCache.ts). Real SQLite, as the
// claims are about rows and the files they leave.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createSchemaSql } = await import("./mirrorSchema");

let sqlite = new DatabaseSync(":memory:");
const db = {
  runAsync: (sql: string, ...params: unknown[]) => {
    const { changes } = sqlite.prepare(sql).run(...(params as never[]));
    return Promise.resolve({ changes: Number(changes) });
  },
  getFirstAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).get(...(params as never[])) ?? null),
  getAllAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).all(...(params as never[]))),
};
const notify = vi.fn();
vi.mock("./syncDb", () => ({
  getSyncDb: () => Promise.resolve(db),
  notifyMirrorChanged: () => notify(),
  withSyncTransaction: (_: unknown, task: () => unknown) => task(),
}));

const app = { currentState: "active" };
vi.mock("react-native", () => ({ AppState: app }));

/** Files on the phone. */
const files = new Set<string>();
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///doc/",
  makeDirectoryAsync: () => Promise.resolve(),
  deleteAsync: (path: string) => Promise.resolve(void files.delete(path)),
  getInfoAsync: (path: string) => Promise.resolve({ exists: files.has(path) }),
}));
vi.mock("../offline/localStores", () => ({ MEDIA_CACHE_DIR: "cache/" }));

/** What happens while a file comes down, and the status it ends with. */
let during: (id: string, signal: AbortSignal) => unknown = () => {};
let status = 200;
const downloads: string[] = [];
vi.mock("../api/presignedTransfer", () => ({
  downloadFromPresignedUrl: async (
    url: string,
    path: string,
    _: unknown,
    signal: AbortSignal,
  ) => {
    downloads.push(url);
    files.add(path);
    await during(url, signal);
    if (signal.aborted) throw new Error("cancelled");
    return { status };
  },
}));

/** Ids the server no longer has. */
let gone = new Set<string>();
const asked: string[][] = [];
vi.mock("../api/apiFetch", () => ({
  apiFetch: (_: string, { body }: { body: { ids: string[] } }) => {
    asked.push(body.ids);
    return Promise.resolve({
      items: body.ids
        .filter((id) => !gone.has(id))
        .map((id) => ({ id, displayUrl: id, thumbnailUrl: null })),
    });
  },
}));

let metered = false;
vi.mock("../offline/networkPolicy", () => ({
  // The setting is off; `allowed` is a caller overriding it.
  canRunNow: (_: string, allowed = false) =>
    Promise.resolve(!metered || allowed),
}));
let space: boolean | Promise<boolean> = true;
vi.mock("../offline/freeSpace", () => ({
  hasSpaceFor: () => Promise.resolve(space),
}));

let media: typeof import("./mediaCache");

const add = (id: string, type = "application/gpx+xml") =>
  sqlite
    .prepare(
      `INSERT INTO media (id, linked_type, media_type, sync_state)
       VALUES (?, 'none', ?, 'synced')`,
    )
    .run(id, type);
const addMany = (n: number) => {
  for (let i = 0; i < n; i += 1) add(`r${String(i).padStart(2, "0")}`);
};
const paths = () =>
  sqlite
    .prepare("SELECT id FROM media WHERE local_display_path IS NOT NULL")
    .all().length;

beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(createSchemaSql("mirror"));
  app.currentState = "active";
  files.clear();
  downloads.length = 0;
  asked.length = 0;
  gone = new Set();
  during = () => {};
  status = 200;
  metered = false;
  space = true;
  notify.mockClear();
  // The given-up list is module state.
  vi.resetModules();
  media = await import("./mediaCache");
});

describe("syncRouteFiles", () => {
  // Mutations: drop `.slice(0, ROUTE_BATCH)`, or have `cacheDisplay` ignore
  // `batchUrls`; notify inside the worker.
  it("asks in batches and notifies once", async () => {
    addMany(45);
    await media.syncRouteFiles();
    expect(asked.map((ids) => ids.length)).toEqual([20, 20, 5]);
    expect(downloads).toHaveLength(45);
    expect(paths()).toBe(45);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  // Mutation: drop the `media_type IN` clause.
  it("never fetches a photo or a video", async () => {
    add("photo", "image/jpeg");
    add("video", "video/mp4");
    add("kml", "application/vnd.google-earth.kml+xml");
    await media.syncRouteFiles();
    expect(downloads).toEqual(["kml"]);
  });

  // Mutation: drop `??=` (start a pass on every call), or `displayFetches`.
  it("downloads a file once for the pass and a screen asking", async () => {
    addMany(5);
    const pass = media.syncRouteFiles();
    void media.syncRouteFiles();
    await Promise.all([pass, media.ensureDisplayCached("r00")]);
    expect(asked.filter((ids) => ids.length > 1)).toHaveLength(1);
    expect(downloads.filter((id) => id === "r00")).toHaveLength(1);
    expect(downloads).toHaveLength(5);
  });

  // Mutation: drop the AppState test from `mayContinue`.
  it("stops between files in the background, and carries on later", async () => {
    addMany(10);
    during = () => (app.currentState = "background");
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(3);
    app.currentState = "active";
    during = () => {};
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(10);
  });

  // "Sync now" included: it runs this same pass. Mutation: drop `canRunNow`
  // from `mayContinue`, or pass it `true`.
  it("stops on mobile data with the setting off, until Wi-Fi", async () => {
    addMany(10);
    during = () => (metered = true);
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(3);
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(3);
    during = () => {};
    metered = false;
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(10);
  });

  // Mutation: drop the `hasSpaceFor` test.
  it("stops when the phone is short of space", async () => {
    addMany(3);
    space = false;
    await media.syncRouteFiles();
    expect(downloads).toEqual([]);
  });

  // Mutations: drop the `routeFailures` filter, or the count on a refusal.
  it("gives up on a missing file at once and a failing one twice", async () => {
    add("gone");
    add("bad");
    gone = new Set(["gone"]);
    status = 500;
    for (let i = 0; i < 4; i += 1) await media.syncRouteFiles();
    expect(asked.flat().filter((id) => id === "gone")).toHaveLength(1);
    expect(downloads).toEqual(["bad", "bad"]);
    expect(files.size).toBe(0);
  });

  // Mutations: count a transfer that broke off as a refusal, or drop `broken`.
  it("ends the pass on a weak signal, and blames no file for it", async () => {
    addMany(10);
    during = () => Promise.reject(new Error("timed out"));
    await media.syncRouteFiles();
    expect(downloads.length).toBeLessThan(10);
    for (let i = 0; i < 2; i += 1) await media.syncRouteFiles();
    during = () => {};
    await media.syncRouteFiles();
    expect(paths()).toBe(10);
  });

  // Mutation: drop the `changes === 0` discard, or the `pendingDelete` test.
  it.each([
    "DELETE FROM media",
    "UPDATE media SET sync_state = 'pendingDelete'",
  ])("leaves no file when the row goes mid-download (%s)", async (sql) => {
    add("a");
    during = () => sqlite.exec(sql);
    await media.syncRouteFiles();
    expect(downloads).toEqual(["a"]);
    expect(files.size).toBe(0);
    expect(paths()).toBe(0);
  });

  // Mutations: drop `wipeAbort.abort()`, or the signal from the download; or
  // have the stop not wait for `writes`.
  it("leaves no file and takes no more when a wipe stops it", async () => {
    addMany(10);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    during = () => held;
    const pass = media.syncRouteFiles();
    await vi.waitFor(() => expect(downloads).toHaveLength(3));
    const stopped = media.stopMediaDownloadsForWipe();
    release();
    await stopped;
    expect(files.size).toBe(0);
    await pass;
    expect(downloads).toHaveLength(3);
    expect(paths()).toBe(0);
  });

  // Mutation: have the stop put a fresh controller in at once.
  it("starts no file once a wipe has begun, until it ends", async () => {
    addMany(3);
    let answer!: (enough: boolean) => void;
    space = new Promise((resolve) => (answer = resolve));
    const pass = media.syncRouteFiles();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve));
    await media.stopMediaDownloadsForWipe();
    answer(true);
    await pass;
    await media.syncRouteFiles();
    await media.ensureDisplayCached("r00");
    expect(downloads).toEqual([]);
    media.resumeMediaDownloadsAfterWipe();
    await media.syncRouteFiles();
    expect(downloads).toHaveLength(3);
  });
});
