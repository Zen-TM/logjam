import { beforeEach, describe, expect, it, vi } from "vitest";

const getNotifications = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  runAsync: vi.fn(),
  getAllAsync: vi.fn(async () => []),
  getFirstAsync: vi.fn(),
}));
const notifyMirrorChanged = vi.hoisted(() => vi.fn());
vi.mock("../api/queries", () => ({ getNotifications }));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("../offline/networkPolicy", () => ({
  canRunNow: async () => true,
}));
vi.mock("./syncDb", () => ({
  getSyncDb: async () => db,
  notifyMirrorChanged,
  withSyncTransaction: async (_db: unknown, task: () => Promise<unknown>) =>
    task(),
}));

const {
  fetchAndCacheNotifications,
  getCachedUnreadCount,
  stopNotificationsForWipe,
} = await import("./notificationsCache");

beforeEach(() => {
  db.runAsync.mockReset();
  db.getFirstAsync.mockReset();
  notifyMirrorChanged.mockReset();
});

describe("fetchAndCacheNotifications", () => {
  // Mutation: clear the cache before the fetch rather than in the write after it.
  it("leaves the cached inbox alone when the fetch fails", async () => {
    getNotifications.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchAndCacheNotifications()).rejects.toThrow("offline");
    expect(db.runAsync).not.toHaveBeenCalled();
  });

  // Mutation: drop the epoch check in writeCache, and an inbox fetched before
  // sign-out is written back after the wipe, for the next account to read.
  it("writes nothing when a sign-out wipe began during the fetch", async () => {
    let answer!: (value: unknown) => void;
    getNotifications.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const fetching = fetchAndCacheNotifications();
    await stopNotificationsForWipe();
    answer({ data: [{ id: "a", read: false }], total: 1 });
    await fetching;
    expect(db.runAsync).not.toHaveBeenCalled();
    expect(notifyMirrorChanged).not.toHaveBeenCalled();
  });

  // Mutation: drop the stored-payload comparison, and every foreground wakes
  // every screen listening for mirror changes to re-read for nothing.
  it("writes and announces only a changed inbox", async () => {
    const data = [{ id: "a", read: false }];
    getNotifications.mockResolvedValue({ data, total: 1 });
    db.getFirstAsync.mockResolvedValueOnce({
      payload_json: JSON.stringify({ notifications: data, total: 1 }),
    });
    await fetchAndCacheNotifications();
    expect(db.runAsync).not.toHaveBeenCalled();
    expect(notifyMirrorChanged).not.toHaveBeenCalled();

    db.getFirstAsync.mockResolvedValueOnce({
      payload_json: JSON.stringify({ notifications: [], total: 0 }),
    });
    await fetchAndCacheNotifications();
    expect(db.runAsync).toHaveBeenCalledTimes(2);
    expect(notifyMirrorChanged).toHaveBeenCalledTimes(1);
  });
});

describe("getCachedUnreadCount", () => {
  const row = (id: string, read: boolean) => ({
    id,
    read,
    type: "place_shared",
    payload: {},
    createdAt: "2026-01-01T00:00:00Z",
  });
  const cached = (rows: ReturnType<typeof row>[]) =>
    db.getFirstAsync.mockResolvedValueOnce({
      fetched_at: "2026-01-01T00:00:00Z",
      payload_json: JSON.stringify({ notifications: rows, total: rows.length }),
    });

  // Mutation: ignore `hidden`, and the tab badge keeps counting a swiped-away
  // row until its Undo toast ends.
  it("leaves out the rows a pending delete has hidden", async () => {
    const rows = [row("a", false), row("b", false), row("c", true)];
    cached(rows);
    expect(await getCachedUnreadCount()).toBe(2);
    cached(rows);
    expect(await getCachedUnreadCount(new Set(["a", "c"]))).toBe(1);
  });
});
