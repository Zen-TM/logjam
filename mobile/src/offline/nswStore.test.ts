// The merged NSW file, built by the real statements on a real SQLite
// (`node:sqlite`) over real files, which creates a missing file on ATTACH as
// the phone's does.
import { existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { MapArtifact } from "../map/sourceResolver";
import { openSqliteFile } from "./sqliteFixture";

const h = vi.hoisted(() => ({
  dir: "",
  free: 0,
  /** Runs before each statement batch of the build. */
  onExec: (_sql: string) => {},
}));

vi.mock("./localStores", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  h.dir = `${mkdtempSync(`${tmpdir()}/nsw-`)}/`;
  return { REGION_DIR: `file://${h.dir}` };
});
const path = (uri: string) => uri.replace("file://", "");
vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async (uri: string) =>
    existsSync(path(uri))
      ? { exists: true, size: statSync(path(uri)).size }
      : { exists: false },
  deleteAsync: async (uri: string) => rmSync(path(uri), { force: true }),
  moveAsync: async ({ from, to }: { from: string; to: string }) =>
    renameSync(path(from), path(to)),
  readDirectoryAsync: async (uri: string) => readdirSync(path(uri)),
  getFreeDiskStorageAsync: async () => h.free,
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async (name: string, _: unknown, dir: string) => {
    const db = openSqliteFile(`${dir}${name}`);
    return {
      execAsync: async (sql: string) => {
        h.onExec(sql);
        db.exec(sql);
      },
      runAsync: async (sql: string, ...args: string[]) =>
        void db.prepare(sql).run(...args),
      closeAsync: async () => db.close(),
    };
  },
}));

type Store = typeof import("./nswStore");
let store: Store;

/** A save's file holding `tiles` (column → the byte it draws). */
function save(id: string, at: string, tiles: Record<number, number>) {
  const file = `${h.dir}${id}.mbtiles`;
  rmSync(file, { force: true });
  const db = openSqliteFile(file);
  db.exec(
    "CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)",
  );
  for (const [column, byte] of Object.entries(tiles)) {
    db.prepare("INSERT INTO tiles VALUES (8, ?, 0, ?)").run(
      Number(column),
      Uint8Array.of(byte),
    );
  }
  db.close();
  return {
    id,
    kind: "basemap-region",
    logicalKey: "nsw-base",
    path: file,
    downloadedAt: at,
    sizeBytes: 1000,
  } as MapArtifact;
}

function drawn(): [column: number, byte: number][] {
  const db = new DatabaseSync(store.nswStoreNow().path!, { readOnly: true });
  const rows = db
    .prepare("SELECT tile_column, tile_data FROM tiles ORDER BY tile_column")
    .all() as { tile_column: number; tile_data: Uint8Array }[];
  db.close();
  return rows.map((r) => [r.tile_column, r.tile_data[0]!]);
}

const files = () => readdirSync(h.dir).sort();
const merged = () => files().filter((f) => f.startsWith("nsw-merged-"));

beforeEach(async () => {
  vi.useRealTimers();
  vi.resetModules();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.free = 1e9;
  h.onExec = () => {};
  store = await import("./nswStore");
  for (const file of readdirSync(h.dir)) rmSync(`${h.dir}${file}`);
});
// A store's sweep timer is real, and would delete a later test's files.
afterEach(() => store.stopNswStoreForWipe());
afterAll(() => rmSync(h.dir, { recursive: true, force: true }));

describe("the merged NSW file", () => {
  // Mutation: `INSERT OR REPLACE`, or attach the saves oldest first.
  it("takes the newest save's tile where two hold one", async () => {
    const old = save("a", "1", { 1: 10, 2: 10 });
    const fresh = save("b", "2", { 2: 20, 3: 20 });
    await store.requestNswStore([old, fresh]);
    expect(store.nswStoreNow().ids).toEqual(["b", "a"]);
    expect(store.nswStoreNow().copyBytes).toBeGreaterThan(0);
    expect(drawn()).toEqual([
      [1, 10],
      [2, 20],
      [3, 20],
    ]);
  });

  // Mutation: publish `held`'s ids with the old file, or the whole new set
  // while it is being built.
  it("names only the saves the drawn file holds while the next is built", async () => {
    const [a, b, c] = [
      save("a", "1", { 1: 1 }),
      save("b", "2", { 2: 2 }),
      save("c", "3", { 3: 3 }),
    ];
    await store.requestNswStore([a]);
    expect(store.nswStoreNow()).toMatchObject({ path: a.path, ids: ["a"] });
    const seen: string[] = [];
    h.onExec = () => seen.push(store.nswStoreNow().ids.join());
    await store.requestNswStore([a, b]);
    expect(seen[0]).toBe("a");
    const first = store.nswStoreNow().path;
    seen.length = 0;
    await store.requestNswStore([a, b, c]);
    expect(seen[0]).toBe("b,a");
    expect(store.nswStoreNow().path).not.toBe(first);
    expect(store.nswStoreNow().ids).toEqual(["c", "b", "a"]);
  });

  // Mutation: fall back to the newest save before looking for the merged file:
  // a relaunch reloads the style twice and draws white over the older saves.
  it("goes straight to a merged file already on disk", async () => {
    const saves = [save("a", "1", { 1: 1 }), save("b", "2", { 2: 2 })];
    await store.requestNswStore(saves);
    await store.stopNswStoreForWipe();
    vi.resetModules();
    store = await import("./nswStore");
    const published: (string | null)[] = [];
    store.onNswStore(() => published.push(store.nswStoreNow().path));
    await store.requestNswStore(saves);
    expect(published).toEqual([store.nswStoreNow().path]);
    expect(store.nswStoreNow().ids).toEqual(["b", "a"]);
  });

  // Mutation: drop the space check, or leave the older merge published.
  it("draws the newest save alone where the copy does not fit", async () => {
    const [a, b] = [save("a", "1", { 1: 1 }), save("b", "2", { 2: 2 })];
    h.free = 1500;
    await store.requestNswStore([a, b]);
    expect(store.nswStoreNow()).toEqual({
      path: b.path,
      ids: ["b"],
      copyBytes: 0,
    });
    expect(merged()).toEqual([]);
  });

  // Mutation: attach without looking for the file: SQLite creates it, empty.
  it("creates no file for a save that has gone", async () => {
    const [a, b, c] = [
      save("a", "1", { 1: 1 }),
      save("b", "2", { 2: 2 }),
      save("c", "3", { 3: 3 }),
    ];
    h.onExec = (sql) => {
      if (sql.includes("CREATE TABLE")) rmSync(a.path);
    };
    await store.requestNswStore([a, b, c]);
    expect(files()).toEqual(["b.mbtiles", "c.mbtiles"]);
  });

  // Mutation: leave the `.partial` behind in `build`'s `finally`.
  it("leaves nothing behind a build that fails", async () => {
    const saves = [save("a", "1", { 1: 1 }), save("b", "2", { 2: 2 })];
    h.onExec = (sql) => {
      if (sql.includes("INSERT OR IGNORE")) throw new Error("disk full");
    };
    await store.requestNswStore(saves);
    expect(merged()).toEqual([]);
    expect(store.nswStoreNow().ids).toEqual(["b"]);
  });

  // Mutation: reuse whatever file has the name.
  it("builds over an empty merged file", async () => {
    const saves = [save("a", "1", { 1: 1 }), save("b", "2", { 2: 2 })];
    await store.requestNswStore(saves);
    const file = store.nswStoreNow().path!;
    rmSync(file);
    new DatabaseSync(file).close();
    await store.requestNswStore(saves);
    expect(drawn()).toHaveLength(2);
  });

  // Mutation: keep a timer per request, or sweep what is published.
  it("sweeps the older files once, after the last request has settled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const [a, b, c] = [
      save("a", "1", { 1: 1 }),
      save("b", "2", { 2: 2 }),
      save("c", "3", { 3: 3 }),
    ];
    await store.requestNswStore([a, b]);
    await vi.advanceTimersByTimeAsync(4000);
    await store.requestNswStore([a, b, c]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(merged()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    await store.stopNswStoreForWipe();
    expect(merged()).toHaveLength(1);
  });

  // Mutation: drop the generation check between the saves in `build`, or let a
  // request through while the wipe holds the store.
  it("gives up a build and takes no request for the wipe", async () => {
    const saves = [save("a", "1", { 1: 1 }), save("b", "2", { 2: 2 })];
    let stopped!: Promise<void>;
    h.onExec = (sql) => {
      if (sql.includes("CREATE TABLE")) stopped = store.stopNswStoreForWipe();
    };
    await store.requestNswStore(saves);
    await stopped;
    h.onExec = () => {};
    await store.requestNswStore(saves);
    expect(merged()).toEqual([]);
    expect(store.nswStoreNow()).toEqual({ path: null, ids: [], copyBytes: 0 });
    store.resumeNswStoreAfterWipe();
    await store.requestNswStore(saves);
    expect(merged()).toHaveLength(1);
  });
});

describe("nswDrawnArtifacts", () => {
  // Mutation: keep every save, or drop other basemaps' saves too.
  it("keeps every artifact but the NSW saves the file does not hold", () => {
    const a = save("a", "1", {});
    const b = save("b", "2", {});
    const six = { ...a, id: "s", logicalKey: "six-topo" };
    expect(store.nswDrawnArtifacts([a, b, six], ["b"])).toEqual([b, six]);
  });
});
