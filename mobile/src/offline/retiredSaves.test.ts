// The one step that deletes offline maps by itself, against real SQLite files
// on disk: what goes, what stays, and a launch killed at every point of it.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openSqliteFile } from "./sqliteFixture";

const h = vi.hoisted(() => ({
  root: "",
  /** Writes left before the "process is killed"; every later one fails. */
  budget: Infinity,
  writes: 0,
  /** Map files opened, the registry aside. */
  opened: [] as string[],
  prefs: new Map<string, string>(),
  prefsWork: true,
  weather: 0,
}));

function write(): void {
  if (h.budget <= 0) throw new Error("killed");
  h.budget -= 1;
  h.writes += 1;
}

const plain = (uri: string) => uri.replace(/^file:\/\//, "");

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async (uri: string) => ({ exists: existsSync(plain(uri)) }),
  readDirectoryAsync: async (uri: string) => readdirSync(plain(uri)),
  deleteAsync: async (uri: string) => {
    if (!existsSync(plain(uri))) return;
    write();
    rmSync(plain(uri));
  },
}));

vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async (name: string, _o?: unknown, dir?: string) => {
    if (dir) h.opened.push(name);
    const db = openSqliteFile(join(dir ?? h.root, name));
    return {
      execAsync: async (sql: string) => {
        if (/journal_mode\s*=\s*DELETE/.test(sql)) write();
        db.exec(sql);
      },
      runAsync: async (sql: string, ...args: never[]) => {
        write();
        db.prepare(sql).run(...args);
      },
      getFirstAsync: async (sql: string, ...args: never[]) =>
        db.prepare(sql).get(...args) ?? null,
      getAllAsync: async (sql: string, ...args: never[]) =>
        db.prepare(sql).all(...args),
      closeAsync: async () => db.close(),
    };
  },
}));

vi.mock("./localStores", () => ({
  get REGION_DIR() {
    return `file://${h.root}/regions/`;
  },
}));
vi.mock("../prefsDb", () => ({
  readPref: (key: string) => h.prefs.get(key) ?? null,
  writePref: (key: string, value: string) => {
    if (!h.prefsWork) return false;
    write();
    h.prefs.set(key, value);
    return true;
  },
}));
vi.mock("./regionDownloads", () => ({
  dropKeptWeatherWithoutAreas: async () => {
    h.weather += 1;
  },
}));

/** A fresh process: the registry connection and the once-only run are new. */
async function launch() {
  vi.resetModules();
  return {
    ...(await import("./retiredSaves")),
    ...(await import("./registryDb")),
  };
}

const regions = () => join(h.root, "regions");

function mbtiles(path: string, metadata: Record<string, string>): DatabaseSync {
  const db = openSqliteFile(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE metadata (name TEXT, value TEXT);
    CREATE TABLE tiles (zoom_level INTEGER);`);
  for (const [name, value] of Object.entries(metadata)) {
    db.prepare("INSERT INTO metadata VALUES (?, ?)").run(name, value);
  }
  return db;
}

/** As a kill leaves it: everything still in the `-wal`, never checkpointed. */
function unfinished(id: string, source: string, group: string): void {
  const live = join(h.root, `${id}.live`);
  const db = mbtiles(live, {
    "logjam:source": source,
    "logjam:group": group,
    "logjam:build_state": "{}",
  });
  for (const tail of ["", "-wal", "-shm"]) {
    cpSync(live + tail, join(regions(), `${id}.mbtiles${tail}`));
  }
  db.close();
  for (const tail of ["", "-wal", "-shm"]) rmSync(live + tail, { force: true });
}

type Row = [id: string, kind: string, logicalKey: string, group: string];

/** Every sort of file a saved area can hold, beside the six-base ones. */
const KEPT: Row[] = [
  ["topo", "basemap-region", "six-topo", "a"],
  ["imagery", "basemap-region", "six-imagery", "a"],
  ["nsw", "basemap-region", "nsw-base", "a"],
  ["vector", "basemap-region", "protomaps", "b"],
  ["dem", "dem-region", "terrarium", "b"],
  ["heights", "dem-region", "nsw-5m", "b"],
  ["contours", "contours-region", "nsw-contours", "b"],
  ["slope", "slope-region", "nsw-5m-slope", "b"],
  ["land", "land-region", "nsw-land", "a"],
  ["lidar", "basemap-region", "lidar-made-up", "a"],
  // Named like it, and not one of its saves.
  ["overlay", "topo-overlay", "six-base", "a"],
];
const GONE: Row[] = [
  ["base-a", "basemap-region", "six-base", "a"],
  ["base-b", "basemap-region", "six-base", "b"],
];

async function phone(rows: Row[], { partials = true } = {}) {
  const { insertArtifact } = await launch();
  for (const [id, kind, logicalKey, groupId] of rows) {
    const format = id === "vector" ? "pmtiles" : "mbtiles";
    const path = join(regions(), `${id}.${format}`);
    if (format === "pmtiles") writeFileSync(path, "clip");
    // An overlay is no download of this kind, whatever its key says.
    else
      mbtiles(path, {
        "logjam:source": kind === "topo-overlay" ? "lidar" : logicalKey,
      }).close();
    await insertArtifact({
      id,
      kind: kind as "basemap-region",
      logicalKey,
      groupId,
      groupLabel: `Area ${groupId}`,
      format,
      sourceType: "raster",
      path,
      bbox: null,
      minzoom: 12,
      maxzoom: 15,
      sizeBytes: 1,
      downloadedAt: "2026-12-01T00:00:00.000Z",
    });
  }
  if (partials) {
    unfinished("half-base", "six-base", "c");
    unfinished("half-topo", "six-topo", "c");
    mbtiles(join(regions(), "nsw-merged-1.mbtiles"), {}).close();
    writeFileSync(join(regions(), "garbage.mbtiles"), "not a database");
  }
}

/** The files a user would miss: sidecars come and go with any open. */
const files = () =>
  readdirSync(regions())
    .filter((name) => !/-(wal|shm)$/.test(name))
    .sort();
const sidecars = (id: string) =>
  readdirSync(regions()).filter((name) => name.startsWith(`${id}.`));

const EXPECTED_FILES = [
  ...KEPT.map(([id]) => `${id}.${id === "vector" ? "pmtiles" : "mbtiles"}`),
  "half-topo.mbtiles",
  "nsw-merged-1.mbtiles",
  "garbage.mbtiles",
].sort();

beforeEach(() => {
  h.root = mkdtempSync(join(tmpdir(), "retired-"));
  mkdirSync(join(h.root, "regions"));
  h.budget = Infinity;
  h.prefs.clear();
  h.prefsWork = true;
  h.weather = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(h.root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function expectDone() {
  const { listArtifacts, areasThatLostBaseMap } = await launch();
  expect((await listArtifacts()).map((a) => a.id).sort()).toEqual(
    KEPT.map(([id]) => id).sort(),
  );
  expect(files()).toEqual(EXPECTED_FILES);
  expect(sidecars("half-base")).toEqual([]);
  expect(sidecars("base-a")).toEqual([]);
  expect(areasThatLostBaseMap().sort()).toEqual(["a", "b", "c"]);
}

describe("dropRetiredSaves", () => {
  // Mutation: widen either test (drop the kind check, or match a source by
  // prefix), or delete by group instead of by file: something kept is gone.
  it("deletes the six-base files and rows, and nothing else", async () => {
    await phone([...KEPT, ...GONE]);
    const { dropRetiredSaves, listArtifacts } = await launch();
    const before = (await listArtifacts()).filter((a) => a.logicalKey !== "x");
    await dropRetiredSaves();
    await expectDone();
    const after = await (await launch()).listArtifacts();
    expect(after).toEqual(
      before.filter((a) => !GONE.some(([id]) => id === a.id)),
    );
    expect(h.weather).toBe(1);
  }, 30_000);

  // Mutation: skip the directory scan, or delete a save whose area was not
  // remembered: some kill point leaves a file, a row or a silent card behind.
  it("finishes on the next launch wherever it was killed", async () => {
    let kills = 0;
    for (let budget = 0; ; budget++) {
      rmSync(regions(), { recursive: true });
      mkdirSync(regions());
      rmSync(join(h.root, "logjam-offline.db"), { force: true });
      h.prefs.clear();
      h.budget = Infinity;
      await phone([...KEPT, ...GONE]);
      h.budget = budget;
      const first = await launch();
      h.writes = 0;
      await first.dropRetiredSaves();
      const killed = h.budget === 0 && h.writes === budget;
      h.budget = Infinity;
      await (await launch()).dropRetiredSaves();
      await expectDone();
      if (!killed) break;
      kills += 1;
    }
    expect(kills).toBeGreaterThan(8);
    // Every kill point writes a phone's worth of files.
  }, 120_000);

  // Mutation: write or delete before looking, or drop the `finished` check, and
  // a phone with none of these saves has every map written to or opened on
  // every launch.
  it("does nothing when there is nothing to delete", async () => {
    await phone(KEPT, { partials: false });
    const { dropRetiredSaves } = await launch();
    h.writes = 0;
    h.opened.length = 0;
    await dropRetiredSaves();
    expect(h.writes).toBe(0);
    expect(h.opened).toEqual([]);
    expect(h.weather).toBe(0);
  });

  // Mutation: delete whether or not the area was remembered, and the card can
  // no longer say its base map is missing.
  it("keeps the save while the area cannot be remembered", async () => {
    await phone(GONE, { partials: false });
    h.prefsWork = false;
    const { dropRetiredSaves, listArtifacts } = await launch();
    await dropRetiredSaves();
    expect(await listArtifacts()).toHaveLength(2);
    expect(files()).toEqual(["base-a.mbtiles", "base-b.mbtiles"]);
  });
});

describe("needsBaseMap", () => {
  const member = (
    kind: "basemap-region" | "dem-region",
    logicalKey: string,
  ) => ({
    kind,
    logicalKey,
  });
  const bbox = [150.3, -33.8, 150.4, -33.7];
  const area = (...members: ReturnType<typeof member>[]) =>
    ({ key: "a", members, bbox }) as never;

  // Mutation: count the vector clip every area carries as a base map, and no
  // area in New South Wales ever asks.
  it("asks while the area has only what came with the save", async () => {
    const { needsBaseMap } = await launch();
    const bundled = area(
      member("basemap-region", "protomaps"),
      member("dem-region", "terrarium"),
    );
    expect(needsBaseMap(bundled, [], ["a"])).toBe(true);
    expect(needsBaseMap(bundled, [], [])).toBe(false);
    expect(
      needsBaseMap(area(member("basemap-region", "six-topo")), [], ["a"]),
    ).toBe(false);
  });

  // Mutation: drop the coverage check: the new save has a card of its own, so
  // the old one would ask for good.
  it("stops asking once NSW Base Map is saved over the area", async () => {
    const { needsBaseMap } = await launch();
    const bundled = area(member("basemap-region", "protomaps"));
    const save = (logicalKey: string, box: number[]) =>
      [{ kind: "basemap-region", logicalKey, bbox: box }] as never;
    expect(needsBaseMap(bundled, save("nsw-base", bbox), ["a"])).toBe(false);
    expect(needsBaseMap(bundled, save("six-topo", bbox), ["a"])).toBe(true);
    expect(
      needsBaseMap(bundled, save("nsw-base", [150.3, -33.8, 150.35, -33.7]), [
        "a",
      ]),
    ).toBe(true);
  });
});
