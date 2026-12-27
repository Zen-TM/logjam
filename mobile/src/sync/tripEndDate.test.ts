// A trip's end date through the phone: the mirror row, the op a create or an
// edit queues, and a row from the server. Real SQLite, as the claims are about
// rows.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncDeltaTripRow } from "@logjam/shared";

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

const { createTripLocal, updateTripLocal } = await import("./outbox");
const { getMirrorTrip, upsertTrip } = await import("./mirrorStore");

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(createSchemaSql("mirror"));
  sqlite.exec(createSchemaSql("local"));
});

const lastOp = () =>
  JSON.parse(
    (
      sqlite
        .prepare("SELECT fields_json FROM outbox ORDER BY seq DESC LIMIT 1")
        .get() as { fields_json: string }
    ).fields_json,
  ) as Record<string, unknown>;

const DAY = "2026-03-14T00:00:00.000Z";
const NEXT = "2026-03-15T00:00:00.000Z";

describe("a trip's end date on the phone", () => {
  // Mutation: drop `endDate` from TRIP_UPDATE_COLUMNS, from createTripLocal's
  // insert or from its op fields; this goes red.
  it("is kept and queued on create and edit, and null clears it", async () => {
    const id = await createTripLocal({ date: DAY, endDate: NEXT });
    expect((await getMirrorTrip(id))?.endDate).toBe(NEXT);
    expect(lastOp().endDate).toBe(NEXT);
    await updateTripLocal(id, { endDate: null });
    expect((await getMirrorTrip(id))?.endDate).toBeNull();

    const oneDay = await createTripLocal({ date: DAY, endDate: null });
    expect(lastOp()).not.toHaveProperty("endDate");
    await updateTripLocal(oneDay, { endDate: NEXT });
    expect((await getMirrorTrip(oneDay))?.endDate).toBe(NEXT);
  });

  // Mutation: drop `end_date` from upsertTrip; this goes red.
  it("comes down with a server row, and an older server's row has none", async () => {
    const row = {
      id: "t1",
      userId: "u",
      date: DAY,
      displayName: null,
      types: [],
      notes: null,
      customFields: {},
      places: [],
      createdAt: "",
      updatedAt: "",
    } as SyncDeltaTripRow;
    await upsertTrip(db as never, { ...row, endDate: NEXT }, []);
    expect((await getMirrorTrip("t1"))?.endDate).toBe(NEXT);
    await upsertTrip(db as never, row, []);
    expect((await getMirrorTrip("t1"))?.endDate).toBeNull();
  });
});
