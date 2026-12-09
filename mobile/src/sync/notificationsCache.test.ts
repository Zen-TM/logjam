import { beforeEach, describe, expect, it, vi } from "vitest";

const getNotifications = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  runAsync: vi.fn(),
  getAllAsync: vi.fn(async (): Promise<unknown[]> => []),
  getFirstAsync: vi.fn(),
}));
const notifyMirrorChanged = vi.hoisted(() => vi.fn());
vi.mock("../api/queries", () => ({ getNotifications }));
const triggers = vi.hoisted(() => ({
  appState: null as ((state: string) => void) | null,
  push: null as (() => void) | null,
  allowed: true,
  removed: 0,
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, handler: (state: string) => void) => {
      triggers.appState = handler;
      return { remove: () => (triggers.removed += 1) };
    },
  },
}));
vi.mock("expo-notifications", () => ({
  addNotificationReceivedListener: (handler: () => void) => {
    triggers.push = handler;
    return { remove: () => (triggers.removed += 1) };
  },
}));
vi.mock("../offline/networkPolicy", () => ({
  canRunNow: async () => triggers.allowed,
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
  patchCachedRead,
  registerInboxRefresh,
  stopNotificationsForWipe,
} = await import("./notificationsCache");

/** The cache row every read sees until the next call. */
function stored(payload: unknown): void {
  db.getFirstAsync.mockResolvedValue({
    fetched_at: "2026-01-01T00:00:00Z",
    payload_json: JSON.stringify(payload),
  });
}
/** The payload of the last INSERT into the cache. */
function insertedPayload(): string {
  const insert = db.runAsync.mock.calls.findLast((call) =>
    String(call[0]).startsWith("INSERT"),
  );
  return insert?.[2] as string;
}

beforeEach(() => {
  getNotifications.mockReset();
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
    getNotifications.mockResolvedValue({ data, total: 1, etag: null });
    stored({ notifications: data, total: 1, etag: null });
    await fetchAndCacheNotifications();
    expect(db.runAsync).not.toHaveBeenCalled();
    expect(notifyMirrorChanged).not.toHaveBeenCalled();

    stored({ notifications: [], total: 0, etag: null });
    await fetchAndCacheNotifications();
    expect(db.runAsync).toHaveBeenCalledTimes(2);
    expect(notifyMirrorChanged).toHaveBeenCalledTimes(1);
  });

  // Mutation: send no ETag (every refresh downloads the whole inbox), skip the
  // replay on a 304 (a mark-read queued since the copy was written stops
  // showing), or keep the ETag over a replayed copy (a queued op that never
  // reaches the server stays on screen, every later refresh being a 304).
  it("sends the copy's ETag back, replays queued ops over a 304, and drops the ETag then", async () => {
    const copy = { notifications: [{ id: "a", read: false }], total: 1 };
    stored({ ...copy, etag: 'W/"1"' });
    getNotifications.mockResolvedValue({ data: null, total: 1, etag: 'W/"1"' });
    const unchanged = await fetchAndCacheNotifications();
    expect(getNotifications).toHaveBeenLastCalledWith('W/"1"');
    expect(unchanged.notifications).toEqual(copy.notifications);
    expect(db.runAsync).not.toHaveBeenCalled();

    db.getAllAsync.mockResolvedValueOnce([{ op: "markRead", entity_id: "a" }]);
    await fetchAndCacheNotifications();
    expect(JSON.parse(insertedPayload())).toEqual({
      notifications: [{ id: "a", read: true }],
      total: 1,
      etag: null,
    });
  });

  // Mutation: keep the copy's total on a 304. X-Total-Count is a header, which
  // the ETag does not cover, so a row past the list cap going would never show.
  it("takes the total from a 304", async () => {
    stored({
      notifications: [{ id: "a", read: true }],
      total: 3,
      etag: 'W/"1"',
    });
    getNotifications.mockResolvedValue({ data: null, total: 2, etag: 'W/"1"' });
    await fetchAndCacheNotifications();
    expect(JSON.parse(insertedPayload())).toMatchObject({
      total: 2,
      etag: 'W/"1"',
    });
  });

  // Mutation: answer a 304 from the copy read before the request, and a patch
  // made while it was out is undone, with the ETag it dropped restored.
  it("asks for the whole inbox when the copy changed while a 304 was out", async () => {
    const row = (read: boolean, etag: string | null) => ({
      fetched_at: "2026-01-01T00:00:00Z",
      payload_json: JSON.stringify({
        notifications: [{ id: "a", read }],
        total: 1,
        etag,
      }),
    });
    db.getFirstAsync
      .mockResolvedValueOnce(row(false, 'W/"1"'))
      .mockResolvedValue(row(true, null));
    getNotifications
      .mockResolvedValueOnce({ data: null, total: 1, etag: 'W/"1"' })
      .mockResolvedValueOnce({
        data: [{ id: "a", read: true }],
        total: 1,
        etag: 'W/"2"',
      });
    const result = await fetchAndCacheNotifications();
    expect(getNotifications).toHaveBeenLastCalledWith(null);
    expect(result).toMatchObject({
      notifications: [{ id: "a", read: true }],
      etag: 'W/"2"',
    });
  });

  // Mutation: drop the `stillDeleting === 0` half of the ETag rule, and a
  // queued delete that never reaches the server keeps its row off screen.
  it("drops the ETag when a queued delete took a row out", async () => {
    getNotifications.mockResolvedValue({
      data: [
        { id: "a", read: false },
        { id: "b", read: false },
      ],
      total: 2,
      etag: 'W/"1"',
    });
    db.getAllAsync.mockResolvedValueOnce([{ op: "delete", entity_id: "a" }]);
    await fetchAndCacheNotifications();
    expect(JSON.parse(insertedPayload())).toEqual({
      notifications: [{ id: "b", read: false }],
      total: 1,
      etag: null,
    });
  });
});

describe("patchCachedRead", () => {
  // Mutation: read the epoch at the write instead of before the patch's read,
  // and a mark-read straddling the wipe writes the departing inbox back.
  it("writes nothing when a sign-out wipe began during its read", async () => {
    let answer!: (value: unknown) => void;
    db.getFirstAsync.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const patching = patchCachedRead(["a"]);
    await stopNotificationsForWipe();
    answer({
      fetched_at: "2026-01-01T00:00:00Z",
      payload_json: JSON.stringify({
        notifications: [{ id: "a", read: false }],
        total: 1,
      }),
    });
    await patching;
    expect(db.runAsync).not.toHaveBeenCalled();
  });
});

describe("a patch", () => {
  // Mutation: keep the ETag through a patch. A mark-read the server then
  // refuses would stay on screen, since every later refresh answers 304.
  it("drops the copy's ETag, so the next refresh is a full one", async () => {
    stored({
      notifications: [{ id: "a", read: false }],
      total: 1,
      etag: 'W/"1"',
    });
    await patchCachedRead(["a"]);
    expect(JSON.parse(insertedPayload()).etag).toBeNull();
  });
});

describe("registerInboxRefresh", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // Mutation: drop the `state === "active"` check (every backgrounding
  // refetches the inbox), the push listener (a push while open leaves the
  // badge behind), or the connection rule (a refresh on a connection the
  // user said no to).
  it("refreshes at launch, on each return to the front and on each push", async () => {
    getNotifications.mockResolvedValue({ data: [], total: 0 });
    triggers.allowed = true;
    triggers.removed = 0;
    const stop = registerInboxRefresh();
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(1);

    triggers.appState?.("background");
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(1);
    triggers.appState?.("active");
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(2);
    triggers.push?.();
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(3);

    triggers.allowed = false;
    triggers.push?.();
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(3);

    stop();
    expect(triggers.removed).toBe(2);
  });

  // Mutation: drop the refresh's `.catch`, and a failed fetch is an unhandled
  // rejection, which fails this run.
  it("swallows a failed refresh", async () => {
    getNotifications.mockRejectedValue(new Error("offline"));
    triggers.allowed = true;
    const stop = registerInboxRefresh();
    await settle();
    expect(getNotifications).toHaveBeenCalledTimes(1);
    stop();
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
