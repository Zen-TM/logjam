import { describe, expect, it, vi } from "vitest";

const getNotifications = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  runAsync: vi.fn(),
  getAllAsync: vi.fn(async () => []),
  getFirstAsync: vi.fn(),
}));
vi.mock("../api/queries", () => ({ getNotifications }));
vi.mock("./syncDb", () => ({
  getSyncDb: async () => db,
  notifyMirrorChanged: vi.fn(),
}));

const { fetchAndCacheNotifications, getCachedUnreadCount } = await import(
  "./notificationsCache"
);

describe("fetchAndCacheNotifications", () => {
  // Mutation: clear the cache before the fetch rather than in the write after it.
  it("leaves the cached inbox alone when the fetch fails", async () => {
    getNotifications.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchAndCacheNotifications()).rejects.toThrow("offline");
    expect(db.runAsync).not.toHaveBeenCalled();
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
