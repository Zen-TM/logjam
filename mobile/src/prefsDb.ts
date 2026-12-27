// Synchronous key/value store for the handful of device preferences that must
// be known BEFORE the first `StyleSheet.create` is evaluated — currently just
// the theme scheme.
//
// Its own tiny database, deliberately: `logjam.db` (mirror + outbox) and
// `logjam-offline.db` (map artifacts) are both opened asynchronously, and this
// has to answer during module evaluation, before any `await` exists. A second
// connection to either of those from module-eval time would be a needless race
// for the sake of one string.
//
// Read failure is not an error: every caller has a correct default (the
// Sandstone scheme), so a missing store just means "no choice recorded".
// WRITE failure is an error, and `lastWriteError` is how the surface that asked
// for the write tells the user their preference didn't stick.
//
// PRIVACY: device preferences only — no place names, no coordinates, no
// account identifiers. App-private storage like every other database here.
import type * as SQLiteModule from "expo-sqlite";

const DB_NAME = "logjam-prefs.db";

type Db = SQLiteModule.SQLiteDatabase;

// `undefined` = not tried yet, `null` = unavailable (see openDatabase).
let database: Db | null | undefined;

/**
 * What a map with no recorded choice showed before the defaults became OSM
 * Vector and hillshade, by preference key (`map/basemapPreference.ts`). A
 * phone reads a default until its owner touches the switch, so without these a
 * phone holding only a saved SIX Topo area would update and open, out of
 * signal, on a map it holds none of.
 */
const EARLIER_MAP_DEFAULTS: Readonly<Record<string, string>> = {
  mapBasemapId: "six-topo",
  mapTerrainLayers: JSON.stringify({ slope: true, hillshade: false }),
};

/**
 * Creates the table on a fresh install; on a phone an earlier build ran on,
 * records that build's map defaults where nothing was chosen, once. The file's
 * `user_version` marks it done. Guard: `prefsDb.test.ts`.
 */
export function preparePrefs(
  db: Pick<Db, "execSync" | "getFirstSync" | "runSync">,
): void {
  const ranBefore =
    db.getFirstSync("SELECT 1 FROM sqlite_master WHERE name = 'prefs'") !==
    null;
  db.execSync(
    "CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  try {
    const version = db.getFirstSync<{ user_version: number }>(
      "PRAGMA user_version",
    );
    if (version?.user_version !== 0) return;
    if (ranBefore)
      for (const [key, value] of Object.entries(EARLIER_MAP_DEFAULTS))
        db.runSync(
          "INSERT OR IGNORE INTO prefs (key, value) VALUES (?, ?)",
          key,
          value,
        );
    db.execSync("PRAGMA user_version = 1");
  } catch (err) {
    // A full disk refuses the write; what is stored still reads, and the next
    // launch tries again.
    console.error(err);
  }
}
/** Why the last write failed. */
export type PrefWriteError = "unavailable" | "not_stored";
let lastWriteError: PrefWriteError | null = null;

function openDatabase(): Db | null {
  if (database !== undefined) return database;
  database = null;
  try {
    // Required lazily rather than imported: this module is reached (through
    // theme.ts) by pure unit tests running in plain node, where loading a
    // native module throws. There, falling back to the defaults is the
    // correct behaviour, not a failure worth logging on every test file.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SQLite = require("expo-sqlite") as typeof SQLiteModule;
    const opened = SQLite.openDatabaseSync(DB_NAME);
    preparePrefs(opened);
    database = opened;
  } catch {
    database = null;
  }
  return database;
}

/** The recorded value, or null when nothing is recorded (or the store is unavailable). */
export function readPref(key: string): string | null {
  const db = openDatabase();
  if (!db) return null;
  try {
    const row = db.getFirstSync<{ value: string }>(
      "SELECT value FROM prefs WHERE key = ?",
      key,
    );
    return row?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * Record a value. Returns false when it could not be stored, so the caller can
 * say so — silently dropping a preference the user just set is the one failure
 * mode this file must not have (prefsDb.test.ts).
 */
export function writePref(key: string, value: string): boolean {
  const db = openDatabase();
  if (!db) {
    lastWriteError = "unavailable";
    return false;
  }
  try {
    db.runSync(
      "INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
    lastWriteError = null;
    return true;
  } catch (err) {
    console.error(err);
    lastWriteError = "not_stored";
    return false;
  }
}

/**
 * Why the last write failed, as a code the surface that requested it words.
 * A code because this file cannot import `t`: it loads before the language is
 * known (language.ts).
 */
export function lastPrefWriteError(): PrefWriteError | null {
  return lastWriteError;
}
