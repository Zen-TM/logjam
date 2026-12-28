// A place's points through the phone: mirror round trip, the outbox op a
// guest or owner queues, and an edit. Real SQLite, as the claims are about rows.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncDeltaPlaceRow } from "@logjam/shared";

const { createSchemaSql } = await import("./mirrorSchema");

let sqlite = new DatabaseSync(":memory:");

const db = {
  runAsync: (sql: string, ...params: unknown[]) => {
    sqlite.prepare(sql).run(...(params as never[]));
    return Promise.resolve({ changes: 0, lastInsertRowId: 0 });
  },
  getFirstAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).get(...(params as never[])) ?? null),
  getAllAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).all(...(params as never[]))),
};

vi.mock("./syncDb", () => ({
  getSyncDb: () => Promise.resolve(db),
  notifyMirrorChanged: () => {},
  withSyncTransaction: async (_db: unknown, task: () => Promise<void>) => {
    await task();
  },
}));
vi.mock("./mediaSyncBridge", () => ({ scheduleMutationSync: () => {} }));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: () => Promise.resolve(),
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () =>
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    }),
}));

// What `syncIssues` would reach the network through.
vi.mock("./syncEngine", () => ({ requestSync: () => {} }));
vi.mock("./deltaPull", () => ({ loadOutboxEntries: () => [] }));
const { createPlaceLocal, updatePlaceLocal } = await import("./outbox");
const { getMirrorPlace, upsertPlace } = await import("./mirrorStore");
const { listShelfEntries, recreateFromDeadRemote } = await import(
  "./syncIssues"
);

const TYPE = "b0000000-0000-4000-8000-000000000001";

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(createSchemaSql("mirror"));
  sqlite.exec(createSchemaSql("local"));
});

const ops = () =>
  sqlite.prepare("SELECT op, fields_json FROM outbox ORDER BY seq").all() as {
    op: string;
    fields_json: string;
  }[];

describe("a place's points", () => {
  const point = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Abseil 1",
    latitude: -33.5,
    longitude: 150.4,
  };

  // Mutation: leave `points` out of `PLACE_KNOWN`'s column in `upsertPlace`.
  it("round-trips a delta row, and an older server's row has none", async () => {
    const row = {
      id: "p1",
      ownerId: "u",
      syncRole: "shared",
      name: "n",
      altNames: [],
      latitude: -33.5,
      longitude: 150.4,
      placeTypeId: TYPE,
      notes: null,
      elevation: null,
      fieldValues: {},
      ropeWikiId: null,
      forkedFromId: null,
      createdAt: "",
      updatedAt: "",
    } as SyncDeltaPlaceRow;
    await upsertPlace(db as never, { ...row, points: [point] }, []);
    expect((await getMirrorPlace("p1"))?.points).toEqual([point]);
    await upsertPlace(db as never, row, []);
    expect((await getMirrorPlace("p1"))?.points).toEqual([]);
  });

  // Mutation: drop `points` from `createPlaceLocal`'s op or from
  // `PLACE_UPDATE_COLUMNS`.
  it("is queued on create and on update", async () => {
    const id = await createPlaceLocal({
      name: "n",
      latitude: -33.5,
      longitude: 150.4,
      placeTypeId: TYPE,
      points: [point],
    });
    expect((await getMirrorPlace(id))?.points).toEqual([point]);
    expect(JSON.parse(ops()[0].fields_json).points).toEqual([point]);
    await updatePlaceLocal(id, { points: [] });
    expect((await getMirrorPlace(id))?.points).toEqual([]);
    expect(JSON.parse(ops()[0].fields_json).points).toEqual([]);
  });

  // Mutation: drop `points` from the recreate draft in `recreateFromDeadRemote`.
  it("comes back with a place recreated from a dead remote", async () => {
    const id = await createPlaceLocal({
      name: "n",
      latitude: -33.5,
      longitude: 150.4,
      placeTypeId: TYPE,
      points: [point],
    });
    sqlite.exec("UPDATE outbox SET state = 'deadRemote'");
    const [parked] = sqlite.prepare("SELECT seq FROM outbox").all() as {
      seq: number;
    }[];
    const next = await recreateFromDeadRemote(parked.seq);
    expect(next).not.toBe(id);
    expect((await getMirrorPlace(next ?? ""))?.points).toEqual([point]);
  });

  // Mutation: compare with `JSON.stringify` in `sameValue`: the server's jsonb
  // hands the keys back in its own order.
  it("does not read a reordered answer as changed since", async () => {
    const id = await createPlaceLocal({
      name: "n",
      latitude: -33.5,
      longitude: 150.4,
      placeTypeId: TYPE,
      points: [{ ...point, note: "25 m" }],
    });
    const wrote = { note: "25 m", ...point };
    sqlite
      .prepare(
        "INSERT INTO conflict_shelf (entity, entity_id, field, shelved_json, at) VALUES ('place', ?, 'points', ?, '')",
      )
      .run(id, JSON.stringify([wrote]));
    expect((await listShelfEntries())[0].changedSince).toBe(false);
  });
});
