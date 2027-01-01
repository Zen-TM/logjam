// A phone on an earlier mirror schema opens a newer build: this runs that
// upgrade on a real SQLite instead of asserting which statements get issued.
//
// Two mechanisms meet here and `syncDb.test.ts` only sees them through a mock:
// the version lever DROPS and rebuilds the mirror tables, and
// `ensureLocalColumns` ALTERs the tables that are never dropped (the outbox
// holds writes the server has never seen). Either one throwing on open leaves
// every phone on the older build unable to open its own database.
//
// `LEGACY_DDL` is a frozen literal of the oldest shape this code still
// upgrades: the never-dropped tables before their added columns, and one stale
// mirror table. It is frozen on purpose: built from the declaration, a column
// deleted from the declaration would disappear from the old shape too.
//
// Mutation that turns it red: give a never-dropped table's declared column the
// DDL `TEXT NOT NULL` with no default (the ALTER throws), skip the
// `keepOnReset` tables in `ensureLocalColumns`, stop clearing the cursor in
// `dropStaleMirror`, or raise `MIRROR_SCHEMA_VERSION` without raising
// `REVIEWED_THROUGH` below.
//
// The last test here covers a column AND an index on it added to an existing
// table. No declared table has that yet, so it adds one to the declaration at
// run time. Mutation that turns it red: in `getSyncDb`, run `ensureLocalColumns`
// after the local `createSchemaSql("local")` exec instead of before it (the
// index is then created on a column the old table lacks, and the open throws).
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MIRROR_SCHEMA_VERSION } from "./syncDb";
import { createSchemaSql } from "./mirrorSchema";

// The newest version whose upgrade this file has been checked against. A bump
// that changes a never-dropped table needs its old shape in LEGACY_DDL, the
// rest are covered by the rebuild; either way someone has to look.
const REVIEWED_THROUGH = 14;

const LEGACY_DDL = `
  CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id TEXT NOT NULL UNIQUE,
    entity TEXT NOT NULL,
    op TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    base_updated_at TEXT,
    fields_json TEXT,
    base_fields_json TEXT,
    state TEXT NOT NULL DEFAULT 'queued',
    media_phase TEXT,
    error_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE conflict_shelf (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    field TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE TABLE plans_cache (
    plan_id TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    plan_updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE plans_list_cache (
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE places (id TEXT PRIMARY KEY, name TEXT NOT NULL);
  INSERT INTO plans_list_cache (fetched_at, payload_json)
    VALUES ('2026-01-01T00:00:00.000Z', '[]');
  INSERT INTO sync_state (key, value) VALUES ('cursor', 'old-cursor');
  INSERT INTO outbox (op_id, entity, op, entity_id, created_at)
    VALUES ('op-1', 'place', 'create', 'place-1', '2026-01-01T00:00:00.000Z');
  INSERT INTO conflict_shelf (entity, entity_id, field, at)
    VALUES ('place', 'place-1', 'notes', '2026-01-01T00:00:00.000Z');
  INSERT INTO plans_cache (plan_id, fetched_at, plan_updated_at, payload_json)
    VALUES ('plan-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{}');
  INSERT INTO places (id, name) VALUES ('place-1', 'Made-up gully');
`;

// The mirror at schema 13, what 0.1.1 has on phones. Frozen like `LEGACY_DDL`.
const V13_MIRROR_DDL = `
  CREATE TABLE places (
    id TEXT PRIMARY KEY, sync_role TEXT NOT NULL, name TEXT NOT NULL,
    latitude REAL NOT NULL, longitude REAL NOT NULL, alt_names_json TEXT,
    place_type_id TEXT NOT NULL DEFAULT '', notes TEXT, gauge_id TEXT,
    elevation REAL, field_values_json TEXT, field_defs_snapshot_json TEXT,
    foreign_fields_json TEXT, forked_from_id TEXT, created_at TEXT,
    updated_at TEXT, extra_json TEXT, dirty_fields_json TEXT
  );
  CREATE TABLE trip_logs (
    id TEXT PRIMARY KEY, date TEXT NOT NULL, display_name TEXT, types_json
    TEXT, notes TEXT, custom_fields_json TEXT, places_json TEXT NOT NULL
    DEFAULT '[]', created_at TEXT, updated_at TEXT, extra_json TEXT,
    dirty_fields_json TEXT
  );
  CREATE TABLE place_types (
    id TEXT PRIMARY KEY, owner_id TEXT, name TEXT NOT NULL, icon_key TEXT
    NOT NULL, color TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT, updated_at TEXT, extra_json TEXT, dirty_fields_json
    TEXT
  );
  CREATE TABLE custom_field_defs (
    id TEXT PRIMARY KEY, owner_id TEXT, entity TEXT NOT NULL, key TEXT NOT
    NULL, label TEXT NOT NULL, type TEXT NOT NULL, min REAL, max REAL,
    position INTEGER NOT NULL DEFAULT 0, applies_to_all_types INTEGER NOT
    NULL DEFAULT 0, place_type_ids_json TEXT, trip_types_json TEXT,
    created_at TEXT, updated_at TEXT, extra_json TEXT, dirty_fields_json
    TEXT
  );
  CREATE TABLE routes (
    id TEXT PRIMARY KEY, owner_id TEXT, place_id TEXT, name TEXT NOT NULL,
    color TEXT, points_json TEXT NOT NULL, anchors_json TEXT, sync_role
    TEXT, shared_count INTEGER, created_at TEXT, updated_at TEXT, extra_json
    TEXT, dirty_fields_json TEXT
  );
  CREATE TABLE media (
    id TEXT PRIMARY KEY, linked_type TEXT NOT NULL, linked_id TEXT,
    media_type TEXT NOT NULL, filename TEXT, display_name TEXT,
    file_size_bytes TEXT, color TEXT, origin TEXT, metadata_json TEXT,
    created_at TEXT, updated_at TEXT, extra_json TEXT, sync_state TEXT NOT
    NULL DEFAULT 'synced', local_display_path TEXT, local_thumb_path TEXT
  );
`;

let sqlite = new DatabaseSync(":memory:");

/** The subset of expo-sqlite's surface syncDb.ts uses, over node:sqlite. */
const adapter = {
  execAsync: (sql: string) => {
    sqlite.exec(sql);
    return Promise.resolve();
  },
  runAsync: (sql: string, ...params: unknown[]) => {
    sqlite.prepare(sql).run(...(params as never[]));
    return Promise.resolve({ changes: 0, lastInsertRowId: 0 });
  },
  getFirstAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).get(...(params as never[])) ?? null),
  getAllAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).all(...(params as never[]))),
  withTransactionAsync: async (task: () => Promise<void>) => {
    sqlite.exec("BEGIN");
    try {
      await task();
      sqlite.exec("COMMIT");
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  },
};
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: () => Promise.resolve(adapter),
}));

type Column = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
};

/** Every table's columns, as `name type notnull default`, sorted. */
function shapeOf(db: DatabaseSync): Record<string, string[]> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  const out: Record<string, string[]> = {};
  for (const { name } of tables) {
    if (name.startsWith("sqlite_")) continue;
    const columns = db.prepare(`PRAGMA table_info(${name})`).all() as Column[];
    out[name] = columns
      .map((c) => `${c.name} ${c.type} ${c.notnull} ${String(c.dflt_value)}`)
      .sort();
  }
  return out;
}

const fresh = new DatabaseSync(":memory:");
fresh.exec(createSchemaSql());
const FRESH_SHAPE = shapeOf(fresh);

const EARLIER_VERSIONS = Array.from(
  { length: MIRROR_SCHEMA_VERSION - 1 },
  (_, i) => i + 1,
);

describe("the mirror database upgrade", () => {
  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
  });

  it("has an upgrade case for the current schema version", () => {
    expect(
      MIRROR_SCHEMA_VERSION,
      `MIRROR_SCHEMA_VERSION is ${MIRROR_SCHEMA_VERSION}: check what upgrading from ${MIRROR_SCHEMA_VERSION - 1} needs. If the bump gave a mirror table a NOT NULL column, declare its DEFAULT, or a guest's rows in that table are lost. If it changed a table that is never dropped (outbox, conflict_shelf, sync_state, a keepOnReset table), put its previous shape in LEGACY_DDL; then set REVIEWED_THROUGH in syncDbUpgrade.test.ts to ${MIRROR_SCHEMA_VERSION}`,
    ).toBe(REVIEWED_THROUGH);
    expect(EARLIER_VERSIONS.length).toBeGreaterThanOrEqual(1);
  });

  it.each(EARLIER_VERSIONS)(
    "upgrades a phone stamped at schema %i and keeps its unsent writes",
    async (version) => {
      sqlite.exec(LEGACY_DDL);
      sqlite
        .prepare("INSERT INTO sync_state (key, value) VALUES (?, ?)")
        .run("schemaVersion", String(version));

      vi.resetModules();
      const { getSyncDb } = await import("./syncDb");
      await getSyncDb();

      const upgraded = shapeOf(sqlite);
      for (const table of Object.keys(FRESH_SHAPE)) {
        expect(
          upgraded[table],
          `${table} after the upgrade differs from a fresh install: a declared column is missing from the upgrade path (mirrorSchema.ts, syncDb.ts)`,
        ).toEqual(FRESH_SHAPE[table]);
      }

      // The never-dropped tables keep what they held.
      expect(sqlite.prepare("SELECT op_id, state FROM outbox").all()).toEqual([
        { op_id: "op-1", state: "queued" },
      ]);
      expect(
        sqlite
          .prepare("SELECT entity_id, entity_name FROM conflict_shelf")
          .all(),
      ).toEqual([{ entity_id: "place-1", entity_name: null }]);
      expect(
        sqlite.prepare("SELECT plan_id, downloaded_at FROM plans_cache").all(),
      ).toEqual([{ plan_id: "plan-1", downloaded_at: null }]);
      expect(
        sqlite.prepare("SELECT payload_json, etag FROM plans_list_cache").all(),
      ).toEqual([{ payload_json: "[]", etag: null }]);

      // The rebuildable mirror was rebuilt empty and must refetch from zero. This
      // place is unsent, but its table is too old to say where it is: the open
      // must survive that, without the row.
      expect(sqlite.prepare("SELECT id FROM places").all()).toEqual([]);
      expect(
        sqlite
          .prepare("SELECT value FROM sync_state WHERE key = 'cursor'")
          .all(),
      ).toEqual([]);
      expect(
        sqlite
          .prepare("SELECT value FROM sync_state WHERE key = 'schemaVersion'")
          .get(),
      ).toEqual({ value: String(MIRROR_SCHEMA_VERSION) });
    },
  );

  // A row the server has never seen exists only here: everything a guest has,
  // and a signed-in user's unsent work with its photo's path. A bump must carry
  // it across, whatever table it is in.
  // Mutation: drop the re-insert from `dropStaleMirror`, or its `op = 'create'`
  // (a row the server holds would then outlive the rebuild).
  it("keeps the rows no server has, and only those", async () => {
    sqlite.exec(createSchemaSql("local"));
    sqlite.exec(V13_MIRROR_DDL);
    sqlite.exec(`
      INSERT INTO sync_state (key, value)
        VALUES ('schemaVersion', '13'), ('cursor', 'old-cursor');
      INSERT INTO places (id, sync_role, name, latitude, longitude, notes)
        VALUES ('place-new', 'owner', 'Made-up gully', -33.5, 150.4, 'wet'),
               ('place-sent', 'owner', 'Made-up slot', -33.6, 150.3, NULL);
      INSERT INTO trip_logs (id, date, places_json)
        VALUES ('trip-new', '2026-01-01', '["place-new"]');
      INSERT INTO place_types (id, name, icon_key, color)
        VALUES ('type-new', 'Cave', 'place', '#123456');
      INSERT INTO custom_field_defs (id, entity, key, label, type)
        VALUES ('def-new', 'place', 'depth', 'Depth', 'number');
      INSERT INTO routes (id, place_id, name, points_json)
        VALUES ('route-new', 'place-new', 'Way in', '[[150.4,-33.5]]');
      INSERT INTO media
          (id, linked_type, linked_id, media_type, sync_state, local_display_path)
        VALUES ('media-new', 'place', 'place-new', 'photo', 'pendingUpload', 'file:///a.jpg');
    `);
    const queue = sqlite.prepare(
      "INSERT INTO outbox (op_id, entity, op, entity_id, created_at) VALUES (?, 'any', ?, ?, '')",
    );
    const unsent = ["place", "trip", "type", "def", "route", "media"];
    for (const kind of unsent) queue.run(`op-${kind}`, "create", `${kind}-new`);
    queue.run("op-edit", "update", "place-sent");
    const carried = [
      "places",
      "trip_logs",
      "place_types",
      "custom_field_defs",
      "routes",
      "media",
    ];
    const rowsOf = (table: string) =>
      sqlite
        .prepare(
          `SELECT * FROM ${table} WHERE id IN (SELECT entity_id FROM outbox WHERE op = 'create')`,
        )
        .all();
    const before = carried.map(rowsOf);
    expect(before.map((rows) => rows.length)).toEqual(carried.map(() => 1));

    vi.resetModules();
    const { getSyncDb } = await import("./syncDb");
    await getSyncDb();

    carried.forEach((table, i) => {
      expect(sqlite.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([
        expect.objectContaining(before[i][0] as object),
      ]);
    });
    expect(shapeOf(sqlite)).toEqual(FRESH_SHAPE);
    expect(
      sqlite.prepare("SELECT value FROM sync_state WHERE key = 'cursor'").all(),
    ).toEqual([]);
  });

  // `points_json` joins a current mirror without a version bump.
  // Mutation: drop the UPDATE from `addPlacePointsColumn`.
  it("moves points already pulled into their column, keeping the rows", async () => {
    sqlite.exec(createSchemaSql());
    sqlite.exec("ALTER TABLE places DROP COLUMN points_json");
    sqlite
      .prepare("INSERT INTO sync_state (key, value) VALUES (?, ?)")
      .run("schemaVersion", String(MIRROR_SCHEMA_VERSION));
    const insert = sqlite.prepare(
      "INSERT INTO places (id, sync_role, name, latitude, longitude, extra_json) VALUES (?, 'owner', 'n', -33.5, 150.4, ?)",
    );
    insert.run("with", JSON.stringify({ points: [{ name: "Abseil 1" }] }));
    insert.run("without", null);

    vi.resetModules();
    const { getSyncDb } = await import("./syncDb");
    await getSyncDb();

    expect(
      sqlite.prepare("SELECT id, points_json FROM places ORDER BY id").all(),
    ).toEqual([
      { id: "with", points_json: '[{"name":"Abseil 1"}]' },
      { id: "without", points_json: null },
    ]);
  });

  // Mutation: drop either statement from `dropPlaceLinks`.
  it("drops linked places and their queued changes, keeping the places", async () => {
    sqlite.exec(createSchemaSql());
    sqlite.exec("CREATE TABLE place_links (id TEXT PRIMARY KEY)");
    sqlite
      .prepare("INSERT INTO sync_state (key, value) VALUES (?, ?)")
      .run("schemaVersion", String(MIRROR_SCHEMA_VERSION));
    sqlite.exec(
      "INSERT INTO places (id, sync_role, name, latitude, longitude) VALUES ('p', 'owner', 'n', -33.5, 150.4)",
    );
    const queue = sqlite.prepare(
      "INSERT INTO outbox (op_id, entity, op, entity_id, created_at) VALUES (?, ?, 'create', ?, '')",
    );
    queue.run("op-place", "place", "p");
    queue.run("op-link", "placeLink", "l");
    sqlite.exec(
      "INSERT INTO conflict_shelf (entity, entity_id, field, at) VALUES ('placeLink', 'l', 'f', '')",
    );

    vi.resetModules();
    const { getSyncDb } = await import("./syncDb");
    await getSyncDb();

    expect(shapeOf(sqlite)).not.toHaveProperty("place_links");
    expect(sqlite.prepare("SELECT op_id FROM outbox").all()).toEqual([
      { op_id: "op-place" },
    ]);
    expect(sqlite.prepare("SELECT id FROM conflict_shelf").all()).toEqual([]);
    expect(sqlite.prepare("SELECT id FROM places").all()).toEqual([
      { id: "p" },
    ]);
  });

  // A later column with an index on it, on one never-dropped table of each
  // kind: `local` (indexed by the local exec) and `keepOnReset` (by the mirror
  // exec). Both must gain the column before their index is created.
  it("opens an old never-dropped table that gains an indexed column", async () => {
    sqlite.exec(`
      CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE conflict_shelf (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        field TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE TABLE plans_cache (
        plan_id TEXT PRIMARY KEY,
        fetched_at TEXT NOT NULL,
        plan_updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      INSERT INTO conflict_shelf (entity, entity_id, field, at)
        VALUES ('place', 'place-1', 'notes', '2026-01-01T00:00:00.000Z');
    `);

    vi.resetModules();
    const { tableSchema } = await import("./mirrorSchema");
    const shelf = tableSchema("conflict_shelf");
    const plans = tableSchema("plans_cache");
    if (!shelf || !plans) throw new Error("declaration changed");
    shelf.columns.late_col = "TEXT";
    shelf.indexes = [
      { name: "conflict_shelf_late", on: "conflict_shelf(late_col)" },
    ];
    plans.columns.late_col = "TEXT";
    plans.indexes = [{ name: "plans_cache_late", on: "plans_cache(late_col)" }];

    const { getSyncDb } = await import("./syncDb");
    await getSyncDb();

    for (const [table, index] of [
      ["conflict_shelf", "conflict_shelf_late"],
      ["plans_cache", "plans_cache_late"],
    ]) {
      const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as {
        name: string;
      }[];
      expect(columns.map((c) => c.name)).toContain("late_col");
      expect(
        sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?",
          )
          .get(index),
      ).toEqual({ name: index });
    }
    expect(
      sqlite.prepare("SELECT entity_id FROM conflict_shelf").all(),
    ).toEqual([{ entity_id: "place-1" }]);
  });
});
