import { beforeEach, describe, expect, it, vi } from "vitest";

// A bulk delete costs one transaction and one notify however many rows it
// takes: every notify re-reads and redraws each mounted list. Recording
// stand-in for the database, as in tombstone.test.ts.

const queued: unknown[][] = [];
const notify = vi.fn();
const schedule = vi.fn();
const transaction = vi.fn(async (_db: unknown, task: () => Promise<unknown>) =>
  task(),
);

vi.mock("./syncDb", () => ({
  getSyncDb: () =>
    Promise.resolve({
      runAsync: (sql: string, ...args: unknown[]) => {
        if (sql.includes("INSERT INTO outbox")) queued.push(args);
        return Promise.resolve({ changes: 1, lastInsertRowId: 1 });
      },
      getFirstAsync: () => Promise.resolve(null),
      getAllAsync: () => Promise.resolve([]),
    }),
  notifyMirrorChanged: notify,
  withSyncTransaction: transaction,
}));
vi.mock("./mediaSyncBridge", () => ({ scheduleMutationSync: schedule }));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: () => Promise.resolve(),
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000000",
}));

const { deletePlacesLocal, deleteTripsLocal } = await import("./outbox");

describe.each([
  ["tripLog", deleteTripsLocal],
  ["place", deletePlacesLocal],
])("a bulk %s delete", (entity, deleteAll) => {
  beforeEach(() => {
    queued.length = 0;
    vi.clearAllMocks();
  });

  // Turns red if the notify or the transaction moves inside the loop.
  it("queues every row's delete in one transaction and notifies once", async () => {
    const ids = ["a", "b", "c"];
    await deleteAll(ids);
    // Bound in the INSERT's order: op_id, entity, op, entity_id.
    expect(queued.map((args) => args.slice(1, 4))).toEqual(
      ids.map((id) => [entity, "delete", id]),
    );
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledTimes(1);
  });
});
