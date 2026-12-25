// In plain node expo-sqlite cannot load, which is the "store unavailable" path.
import { describe, expect, it } from "vitest";
import { openSqliteFile } from "./offline/sqliteFixture";
import {
  lastPrefWriteError,
  preparePrefs,
  readPref,
  writePref,
} from "./prefsDb";

describe("prefsDb without a store", () => {
  // Mutation: return true (or leave lastWriteError null) when there is no db.
  it("reports a write it could not keep instead of dropping it silently", () => {
    expect(writePref("scheme", "dark")).toBe(false);
    expect(lastPrefWriteError()).toBe("unavailable");
  });

  it("reads every key as unrecorded, so callers fall back to their default", () => {
    expect(readPref("scheme")).toBeNull();
  });
});

describe("the map a phone shows after an update", () => {
  const open = () => {
    const file = openSqliteFile(":memory:");
    const db = {
      execSync: (sql: string) => file.exec(sql),
      getFirstSync: (sql: string) => file.prepare(sql).get() ?? null,
      runSync: (sql: string, ...values: string[]) =>
        file.prepare(sql).run(...values),
    } as unknown as Parameters<typeof preparePrefs>[0];
    const stored = () =>
      Object.fromEntries(
        file
          .prepare("SELECT key, value FROM prefs")
          .all()
          .map((row) => [row.key, row.value]),
      );
    return { file, db, stored };
  };
  const earlierBuild = (file: ReturnType<typeof openSqliteFile>) =>
    file.exec("CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

  // Mutation: drop the INSERT, and a phone with only SIX Topo saved opens on
  // the vector map, blank with no signal.
  it("stays what the earlier build drew where nothing was chosen", () => {
    const { file, db, stored } = open();
    earlierBuild(file);
    preparePrefs(db);
    expect(stored()).toEqual({
      mapBasemapId: "six-topo",
      mapTerrainLayers: '{"slope":true,"hillshade":false}',
    });
  });

  // Mutation: INSERT OR REPLACE, and the update throws away the user's pick.
  it("keeps what the user chose", () => {
    const { file, db, stored } = open();
    earlierBuild(file);
    file.exec("INSERT INTO prefs VALUES ('mapBasemapId', 'nsw-base')");
    preparePrefs(db);
    expect(stored().mapBasemapId).toBe("nsw-base");
  });

  // Mutation: skip the version write, and a new phone's second launch takes it
  // for an updated one.
  it("is the new defaults on a fresh install, at every launch", () => {
    const { db, stored } = open();
    preparePrefs(db);
    preparePrefs(db);
    expect(stored()).toEqual({});
  });
});
