// The plans cache against a real SQLite (node:sqlite), so each assertion is
// about the rows a plan screen will read, not a statement being issued.
import { DatabaseSync } from "node:sqlite";
import { ApiError, todayDateKey } from "@logjam/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sqlite = new DatabaseSync(":memory:");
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
const app = vi.hoisted(() => ({
  currentState: "active",
  listeners: new Set<(state: string) => void>(),
}));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.currentState;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));
vi.mock("../map/connectivity", () => ({ subscribeReconnect: () => () => {} }));
const network = vi.hoisted(() => ({
  canRunNow: vi.fn(async (_job: string) => true),
}));
vi.mock("../offline/networkPolicy", () => network);
const api = vi.hoisted(() => ({ getPlans: vi.fn(), getPlan: vi.fn() }));
// A test answers `{ plans, etag? }` for a 200, or null for a 304; the wire
// shape (`apiFetchIfChanged`'s) is put on here.
vi.mock("./plansApi", () => ({
  getPlan: api.getPlan,
  getPlans: async (etag: string | null) => {
    const answer = await api.getPlans(etag);
    return answer === null
      ? { data: null, total: null, etag }
      : {
          data: { plans: answer.plans },
          total: null,
          etag: answer.etag ?? null,
        };
  },
}));
const files = vi.hoisted(() => ({
  planFiles: vi.fn(() => [
    { id: "f", url: "u", filename: "f.jpg", sizeBytes: 5 },
  ]),
  missingPlanFiles: vi.fn(async (_id: string, all: unknown[]) => all),
  downloadPlanFiles: vi.fn(async () => true),
  // As the real one does: nothing is kept once `alive` says stop.
  fetchPlanFile: vi.fn(
    async (_id: string, _file: unknown, alive: () => boolean) => alive(),
  ),
  planFileUri: (id: string, file: { id: string }) => `${id}/${file.id}`,
  prunePlanFiles: vi.fn(async () => {}),
  deletePlanFolder: vi.fn(async () => {}),
  sweepPlanFolders: vi.fn(async () => {}),
}));
vi.mock("./planFiles", () => files);
const space = vi.hoisted(() => ({ assertSpaceFor: vi.fn(async () => {}) }));
vi.mock("../offline/freeSpace", () => space);

const { clearMirror, onMirrorChanged, wipeAllSyncData, wipeMirror } =
  await import("../sync/syncDb");
const {
  afterPlanWrite,
  downloadPlan,
  fetchesOnOpen,
  fetchPlan,
  opensAsPreview,
  planChanged,
  planFileOnPhone,
  planMovedOn,
  planForUrls,
  pollPlans,
  readCachedPlan,
  readCachedPlanStamps,
  readPlansList,
  readPlansOnPhone,
  registerPlansPoll,
  stopPlansForWipe,
} = await import("./plansCache");

/** A GET held open until the test lets it land. */
function held<T>() {
  let land!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    land = resolve;
  });
  return { promise, land };
}

const summary = (
  id: string,
  status = "active",
  updatedAt = "2026-10-01T00:00:00.000Z",
) => ({
  id,
  name: `Plan ${id}`,
  startDate: null,
  endDate: null,
  tripTypes: [],
  archivedAt: null,
  updatedAt,
  status,
  role: "member",
});
const view = (id: string, updatedAt = "2026-10-01T00:00:00.000Z") => ({
  ...summary(id),
  updatedAt,
  myRole: "member",
  sections: [],
  members: [],
  places: [],
  routes: [],
  files: [],
  forms: [],
});

beforeEach(async () => {
  await stopPlansForWipe();
  await wipeAllSyncData();
  vi.clearAllMocks();
  app.currentState = "active";
  network.canRunNow.mockResolvedValue(true);
  files.planFiles.mockReturnValue([
    { id: "f", url: "u", filename: "f.jpg", sizeBytes: 5 },
  ]);
  files.missingPlanFiles.mockImplementation(async (_id, all) => all);
});

describe("the plans poll", () => {
  // Mutation: drop the DELETE loop in pollPlans. A plan the caller left (or
  // was removed from) would stay readable on this phone.
  it("drops a cached plan the poll no longer lists, and keeps the rest", async () => {
    api.getPlan.mockImplementation(async (id: string) => view(id));
    await fetchPlan("kept");
    await fetchPlan("left");
    await fetchPlan("uninvited");
    api.getPlans.mockResolvedValue({
      plans: [summary("kept"), summary("uninvited", "invited")],
    });
    await pollPlans();
    expect([...(await readCachedPlanStamps()).keys()]).toEqual(["kept"]);
    // Mutation: drop the sweep. A left plan's photos stay on the phone.
    expect(files.sweepPlanFolders).toHaveBeenLastCalledWith(new Set(["kept"]));
    expect((await readPlansList())?.plans.map((plan) => plan.id)).toEqual([
      "kept",
      "uninvited",
    ]);
  });

  // Mutation: clear the cache before the fetch. Offline, the list would empty.
  it("leaves the cache alone when the poll fails", async () => {
    api.getPlans.mockResolvedValueOnce({ plans: [summary("a")] });
    await pollPlans();
    api.getPlans.mockRejectedValueOnce(new Error("offline"));
    await expect(pollPlans()).rejects.toThrow("offline");
    expect((await readPlansList())?.plans).toHaveLength(1);
  });

  // Mutation: send no ETag (every poll downloads the whole list again), or
  // stop the poll on a 304 (a plan the caller has left stays readable, since
  // the drop rule never runs on the list it already has).
  it("sends the list's ETag back, and goes on with the cached list on a 304", async () => {
    api.getPlans.mockResolvedValueOnce({
      plans: [summary("kept")],
      etag: 'W/"1"',
    });
    await pollPlans();
    api.getPlan.mockImplementation(async (id: string) => view(id));
    await fetchPlan("left");

    api.getPlans.mockResolvedValueOnce(null);
    await pollPlans();
    expect(api.getPlans).toHaveBeenLastCalledWith('W/"1"');
    expect((await readCachedPlanStamps()).has("left")).toBe(false);
    expect(await readPlansList()).toMatchObject({
      plans: [{ id: "kept" }],
      etag: 'W/"1"',
    });
  });
});

describe("fetching one plan", () => {
  // Mutation: write the row with INSERT OR REPLACE. A refresh would forget
  // the plan was downloaded for the trip.
  it("keeps when it was downloaded across a refetch", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    await fetchPlan("a");
    sqlite.exec(
      "UPDATE plans_cache SET downloaded_at = '2026-10-02T00:00:00.000Z'",
    );
    api.getPlan.mockResolvedValue(view("a", "2026-10-03T00:00:00.000Z"));
    const fresh = await fetchPlan("a");
    expect(fresh.downloadedAt).toBe("2026-10-02T00:00:00.000Z");
    expect((await readCachedPlan("a"))?.plan.updatedAt).toBe(
      "2026-10-03T00:00:00.000Z",
    );
  });

  // Mutation: return the stored payload as it is. A copy downloaded before
  // the API sent points crashes the place sheet, offline.
  it("gives a place in an older copy an empty list of points", async () => {
    api.getPlan.mockResolvedValue({ ...view("a"), places: [{ id: "p" }] });
    await fetchPlan("a");
    expect((await readCachedPlan("a"))?.plan.places).toEqual([
      { id: "p", points: [] },
    ]);
  });

  // Mutation: drop the 404 branch. A plan deleted or left elsewhere would
  // keep reading from the cache.
  it("drops the cached copy when the plan is gone", async () => {
    api.getPlan.mockResolvedValueOnce(view("a"));
    await fetchPlan("a");
    api.getPlan.mockRejectedValueOnce(new ApiError(404, "/plans/a", "GET"));
    await expect(fetchPlan("a")).rejects.toThrow();
    expect(await readCachedPlan("a")).toBeNull();
    // Mutation: drop deletePlanFolder from the 404 path.
    expect(files.deletePlanFolder).toHaveBeenCalledWith("a");
  });
});

describe("the account's plans leave with it", () => {
  // Mutation: wipeAllSyncData deletes only the `local` tables.
  it("on sign-out", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    await fetchPlan("a");
    await pollPlans();
    await wipeAllSyncData();
    expect(await readCachedPlan("a")).toBeNull();
    expect(await readPlansList()).toBeNull();
  });

  // Mutation: list the plans tables as `local` in mirrorSchema.ts, or have
  // clearMirror skip `keepOnReset` tables.
  it("on a user change (clearMirror)", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    await fetchPlan("a");
    await pollPlans();
    await clearMirror();
    expect(await readCachedPlan("a")).toBeNull();
    expect(await readPlansList()).toBeNull();
  });

  // Mutation: drop the epoch check in pollPlans. A poll in flight at sign-out
  // would write the departing user's list back after the wipe.
  it("even when a poll lands after the wipe", async () => {
    const get = held<{ plans: ReturnType<typeof summary>[] }>();
    api.getPlans.mockReturnValueOnce(get.promise);
    const poll = pollPlans();
    await stopPlansForWipe();
    await wipeAllSyncData();
    get.land({ plans: [summary("a")] });
    await poll;
    expect(await readPlansList()).toBeNull();
  });

  // Mutation: drop the epoch check in fetchPlan.
  it("even when a plan's fetch lands after the wipe", async () => {
    const get = held<ReturnType<typeof view>>();
    api.getPlan.mockReturnValueOnce(get.promise);
    const fetch = fetchPlan("a");
    await stopPlansForWipe();
    await wipeAllSyncData();
    get.land(view("a"));
    await fetch;
    expect(await readCachedPlan("a")).toBeNull();
  });
});

describe("a mirror reset keeps the plans", () => {
  // Mutation: wipeMirror stops skipping `keepOnReset` tables. Resync from
  // scratch would delete every plan downloaded for the trip.
  it("through wipeMirror, with when it was downloaded", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    await fetchPlan("a");
    await pollPlans();
    sqlite.exec(
      "UPDATE plans_cache SET downloaded_at = '2026-10-02T00:00:00.000Z'",
    );
    await wipeMirror();
    expect((await readCachedPlan("a"))?.downloadedAt).toBe(
      "2026-10-02T00:00:00.000Z",
    );
    expect(await readPlansList()).not.toBeNull();
  });

  // Mutation: dropStaleMirror stops skipping `keepOnReset` tables. An app
  // update that bumps the mirror schema would drop every cached plan.
  it("through a schema-version bump", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    await fetchPlan("a");
    sqlite.exec(
      "UPDATE sync_state SET value = '0' WHERE key = 'schemaVersion'",
    );
    vi.resetModules();
    const reopened = await import("./plansCache");
    expect(await reopened.readCachedPlan("a")).not.toBeNull();
  });
});

describe("an older poll and a newer fetch", () => {
  // Mutation: drop `fetched_at <= ?` from the poll's DELETE. A poll answered
  // before the caller was let in would delete the plan they just opened.
  it("keeps a plan fetched after the poll began", async () => {
    // A frozen clock, moved on by hand: the fetch has to land in a later
    // millisecond than the poll began in, and a real sleep may not get there.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-22T08:00:00.000Z"));
      const get = held<{ plans: ReturnType<typeof summary>[] }>();
      api.getPlans.mockReturnValueOnce(get.promise);
      const poll = pollPlans();
      vi.setSystemTime(new Date("2026-10-22T08:00:00.010Z"));
      api.getPlan.mockResolvedValueOnce(view("p"));
      await fetchPlan("p");
      get.land({ plans: [summary("p", "requested")] });
      await poll;
      expect(await readCachedPlan("p")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("after a write", () => {
  // Mutation: drop the DELETE in afterPlanWrite's `gone` branch. A plan the
  // caller just left would stay readable until the next poll.
  it("drops the plan the caller left, before the list says so", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    await fetchPlan("a");
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    await afterPlanWrite("a", true);
    expect(await readCachedPlan("a")).toBeNull();
    expect(api.getPlan).toHaveBeenCalledTimes(1);
    // Mutation: drop deletePlanFolder from the gone path.
    expect(files.deletePlanFolder).toHaveBeenCalledWith("a");
  });

  // Mutation: drop the `dropped` check in fetchPlan. A fetch begun before a
  // Leave would put the plan back after it.
  it("keeps a left plan off the phone when an older fetch lands", async () => {
    const get = held<ReturnType<typeof view>>();
    api.getPlan.mockReturnValueOnce(get.promise);
    const fetch = fetchPlan("a");
    api.getPlans.mockResolvedValue({ plans: [] });
    await afterPlanWrite("a", true);
    get.land(view("a"));
    await fetch;
    expect(await readCachedPlan("a")).toBeNull();
  });

  it("fetches the plan again otherwise", async () => {
    api.getPlan.mockResolvedValueOnce(view("a"));
    await fetchPlan("a");
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    api.getPlan.mockResolvedValueOnce(view("a", "2026-10-05T00:00:00.000Z"));
    await afterPlanWrite("a");
    expect((await readCachedPlan("a"))?.plan.updatedAt).toBe(
      "2026-10-05T00:00:00.000Z",
    );
  });
});

describe("Download for the trip", () => {
  // Mutation: drop the epoch check after the fetch. A download running at
  // sign-out would fetch the departing user's files after the wipe.
  it("stops when the wipe comes while it fetches the plan", async () => {
    const get = held<ReturnType<typeof view>>();
    api.getPlan.mockReturnValueOnce(get.promise);
    const run = downloadPlan("a", () => {});
    const stop = stopPlansForWipe();
    await wipeAllSyncData();
    get.land(view("a"));
    await run;
    await stop;
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
    expect(await readCachedPlan("a")).toBeNull();
  });

  // Mutation: remove the assertSpaceFor call. A full phone would fail
  // partway through hundreds of MB.
  it("asks whether the files fit before writing any", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    space.assertSpaceFor.mockRejectedValueOnce(new Error("full"));
    await expect(downloadPlan("a", () => {})).rejects.toThrow("full");
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
  });

  // Mutation: back to sweeping by an emptied cache. A Resync from scratch
  // would delete every downloaded plan's files on the next poll.
  it("keeps a downloaded plan's files through a mirror reset", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    await downloadPlan("a", () => {});
    await wipeMirror();
    api.getPlans.mockResolvedValue({ plans: [summary("a")] });
    await pollPlans();
    expect(files.sweepPlanFolders).toHaveBeenLastCalledWith(new Set(["a"]));
  });

  // Mutation: stamp before the files are fetched. A failed download would
  // say Downloaded with photos missing.
  it("stamps the plan downloaded only once its files are on the phone", async () => {
    api.getPlan.mockResolvedValue(view("a"));
    files.downloadPlanFiles.mockRejectedValueOnce(new Error("signal"));
    await expect(downloadPlan("a", () => {})).rejects.toThrow("signal");
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
    await downloadPlan("a", () => {});
    expect((await readCachedPlan("a"))?.downloadedAt).not.toBeNull();
  });
});

describe("a downloaded plan keeps itself current", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const downloaded = async () => {
    api.getPlan.mockResolvedValue(view("a"));
    await downloadPlan("a", () => {});
    files.downloadPlanFiles.mockClear();
    api.getPlan.mockClear();
  };

  // Mutation: drop the planChanged loop in pollPlans. A downloaded plan would
  // wait for the user to open it.
  it("refetches the plan and its files when the poll says it moved", async () => {
    await downloaded();
    api.getPlan.mockResolvedValue(view("a", "2026-10-05T00:00:00.000Z"));
    api.getPlans.mockResolvedValue({
      plans: [summary("a", "active", "2026-10-05T00:00:00.000Z")],
    });
    await pollPlans();
    await settle();
    expect(api.getPlan).toHaveBeenCalledTimes(1);
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    expect((await readCachedPlan("a"))?.plan.updatedAt).toBe(
      "2026-10-05T00:00:00.000Z",
    );
  });

  // Mutation: have wantsFiles say yes to every plan. Each one ever opened
  // would pull its photos onto the phone.
  it("brings no files for a plan with no dates that was never downloaded", async () => {
    api.getPlan.mockResolvedValue(view("b"));
    await fetchPlan("b");
    api.getPlan.mockClear();
    api.getPlans.mockResolvedValue({
      plans: [summary("b", "active", "2026-10-05T00:00:00.000Z")],
    });
    await pollPlans();
    await settle();
    expect(api.getPlan).toHaveBeenCalledTimes(1);
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
  });

  // Mutation: delete the cached row before the GET. A failed background
  // refresh would lose the copy the user can read in a canyon.
  it("keeps the old copy, silently, when the fetch fails", async () => {
    await downloaded();
    const before = await readCachedPlan("a");
    api.getPlan.mockRejectedValue(new Error("no signal"));
    api.getPlans.mockResolvedValue({
      plans: [summary("a", "active", "2026-10-05T00:00:00.000Z")],
    });
    await expect(pollPlans()).resolves.toBeDefined();
    await settle();
    expect(await readCachedPlan("a")).toEqual(before);
  });

  // Mutation: stamp before the files land. A refresh that dies on a photo
  // would say Downloaded with the photo missing.
  it("keeps the old stamp when the files fail", async () => {
    await downloaded();
    const stamp = (await readCachedPlan("a"))?.downloadedAt;
    files.downloadPlanFiles.mockRejectedValueOnce(new Error("signal"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    api.getPlan.mockResolvedValue(view("a", "2026-10-05T00:00:00.000Z"));
    await fetchPlan("a");
    await settle();
    expect((await readCachedPlan("a"))?.downloadedAt).toBe(stamp);
  });
});

const downloadedCopy = async () => {
  api.getPlan.mockResolvedValue(view("a"));
  await downloadPlan("a", () => {});
};

describe("fetchesOnOpen", () => {
  // Mutation: gate the fetch on the list's stamp again. A plan the list had
  // not yet seen move opened on its old copy (UAT 2026-11-02).
  it("fetches whenever online, and refreshes a downloaded copy", async () => {
    await downloadedCopy();
    expect(fetchesOnOpen(true, false)).toBe(true);
    expect(fetchesOnOpen(false, false)).toBe(false);
    expect(fetchesOnOpen(true, true)).toBe(false);
    api.getPlan.mockResolvedValue(view("a", "2026-10-05T00:00:00.000Z"));
    await fetchPlan("a");
    expect((await readCachedPlan("a"))?.plan.updatedAt).toBe(
      "2026-10-05T00:00:00.000Z",
    );
    expect((await readCachedPlan("a"))?.downloadedAt).not.toBeNull();
  });
});

describe("planMovedOn", () => {
  const stamps = new Map([
    ["a", { updatedAt: "2026-10-01T00:00:00.000Z", downloadedAt: null }],
  ]);
  const list = (updatedAt: string) => ({ plans: [{ id: "a", updatedAt }] });
  // Mutation: read the cached payload's own updatedAt, as the page once did,
  // and the page and the list card disagree about one plan.
  it("is the list card's answer from the same stamps", () => {
    expect(planMovedOn("a", list("2026-10-02T00:00:00.000Z"), stamps)).toBe(
      true,
    );
    expect(planMovedOn("a", list("2026-10-01T00:00:00.000Z"), stamps)).toBe(
      false,
    );
    expect(planMovedOn("a", null, stamps)).toBe(false);
    expect(planMovedOn("b", list("2026-10-02T00:00:00.000Z"), stamps)).toBe(
      false,
    );
  });
});

describe("planChanged", () => {
  const stamp = { updatedAt: "2026-10-01T00:00:00.000Z", downloadedAt: null };
  // Mutation: compare with `>=`, or treat a missing cached stamp as changed.
  it("is true only when the poll's plan is newer than the cached copy", () => {
    expect(planChanged({ updatedAt: "2026-10-02T00:00:00.000Z" }, stamp)).toBe(
      true,
    );
    expect(planChanged({ updatedAt: stamp.updatedAt }, stamp)).toBe(false);
    expect(planChanged({ updatedAt: stamp.updatedAt }, undefined)).toBe(false);
  });
});

describe("planForUrls", () => {
  // Mutation: drop the age check, and a photo opened from a plan fetched
  // yesterday loads a presigned URL that expired an hour after the fetch.
  it("fetches the plan again once its URLs are near their hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-22T08:00:00.000Z"));
      api.getPlan.mockImplementation(async (id: string) => view(id));
      await fetchPlan("a");
      vi.setSystemTime(new Date("2026-10-22T08:10:00.000Z"));
      await planForUrls("a");
      expect(api.getPlan).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date("2026-10-22T08:51:00.000Z"));
      await planForUrls("a");
      expect(api.getPlan).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("opensAsPreview", () => {
  // Mutation: decide from the push alone (return true), and an old invite
  // tapped offline after joining strands the reader on "Needs a connection"
  // instead of the plan they downloaded.
  it("opens the member's page once the list has the reader in", async () => {
    api.getPlans.mockResolvedValueOnce({
      plans: [summary("joined"), summary("asked", "invited")],
    });
    await pollPlans();
    expect(await opensAsPreview("joined", false)).toBe(false);
    expect(await opensAsPreview("asked", false)).toBe(true);
    // Not in the list yet: the invite arrived since the last poll.
    expect(await opensAsPreview("new", false)).toBe(true);
  });

  // Mutation: drop the online guard, and a reader re-invited to a plan the
  // cache still lists as active skips the invite for a member page that
  // 404s.
  it("lets the preview decide online, whatever the list says", async () => {
    api.getPlans.mockResolvedValueOnce({ plans: [summary("left")] });
    await pollPlans();
    expect(await opensAsPreview("left", true)).toBe(true);
  });
});

describe("one file brought to the phone to open or save", () => {
  beforeEach(async () => {
    api.getPlan.mockResolvedValue({ id: "p", updatedAt: "2026-10-01" });
    await fetchPlan("p");
    vi.clearAllMocks();
  });

  // Mutation: drop the missingPlanFiles check, and a downloaded PDF needs a
  // connection to open.
  it("opens the phone's copy without a request", async () => {
    files.missingPlanFiles.mockResolvedValueOnce([]);
    expect(await planFileOnPhone("p", "f")).toBe("p/f");
    expect(api.getPlan).not.toHaveBeenCalled();
    expect(files.fetchPlanFile).not.toHaveBeenCalled();
  });

  it("fetches one that isn't here, and nothing the plan no longer has", async () => {
    expect(await planFileOnPhone("p", "f")).toBe("p/f");
    expect(files.fetchPlanFile).toHaveBeenCalledOnce();
    expect(await planFileOnPhone("p", "gone")).toBeNull();
    expect(files.fetchPlanFile).toHaveBeenCalledOnce();
  });

  // Mutation: leave the run out of `downloads`, or pass `() => true` as
  // `alive`, and a file lands on the phone after the sign-out wipe.
  it("is waited for by the sign-out wipe, and keeps nothing after it", async () => {
    const landing = held<void>();
    files.fetchPlanFile.mockImplementationOnce(async (_id, _file, alive) => {
      await landing.promise;
      return alive();
    });
    const opening = planFileOnPhone("p", "f");
    await vi.waitFor(() => expect(files.fetchPlanFile).toHaveBeenCalled());
    let wiped = false;
    const wipe = stopPlansForWipe().then(() => {
      wiped = true;
    });
    await Promise.resolve();
    expect(wiped).toBe(false);
    landing.land();
    await wipe;
    expect(await opening).toBeNull();
  });
});

describe("plans that come to the phone unasked", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return todayDateKey(date);
  };
  const trip = (id: string, startDate: string | null) => {
    api.getPlan.mockResolvedValue({ ...view(id), startDate });
    api.getPlans.mockResolvedValue({ plans: [{ ...summary(id), startDate }] });
  };
  const poll = async () => {
    await pollPlans();
    await settle();
    await settle();
  };

  // Mutation: fetch only plans that have a stamp. A plan joined and never
  // opened has no write-up in the canyon.
  it("keeps a plan ahead readable, though it was never opened", async () => {
    trip("a", day(60));
    await poll();
    expect(await readCachedPlan("a")).not.toBeNull();
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
  });

  // Mutation: drop the bucket check, or the status check: every old trip's
  // plan, or one the caller is only invited to, is fetched.
  it("leaves a past plan and an invite alone", async () => {
    api.getPlans.mockResolvedValue({
      plans: [
        { ...summary("past"), startDate: day(-3) },
        { ...summary("asked", "invited"), startDate: day(3) },
      ],
    });
    await poll();
    expect(api.getPlan).not.toHaveBeenCalled();
  });

  // Mutation: drop tripPlanStartsSoon from wantsFiles.
  it("downloads the files of a trip starting soon", async () => {
    trip("a", day(3));
    await poll();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    expect((await readCachedPlan("a"))?.downloadedAt).not.toBeNull();
  });

  // Mutation: drop canRunNow("planFiles") from autoDownload (a video comes
  // over mobile data), or lacksFiles from the poll (Wi-Fi later brings
  // nothing, since the plan itself has not changed).
  it("waits for Wi-Fi, then fetches what is missing", async () => {
    network.canRunNow.mockImplementation(async (job) => job === "sync");
    trip("a", day(3));
    await poll();
    expect(await readCachedPlan("a")).not.toBeNull();
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
    network.canRunNow.mockResolvedValue(true);
    await poll();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
  });

  // Mutation: drop canRunNow("planFiles"): a file added to a downloaded plan
  // comes over mobile data.
  it("holds a downloaded plan's new files to Wi-Fi too", async () => {
    await downloadedCopy();
    files.downloadPlanFiles.mockClear();
    network.canRunNow.mockImplementation(async (job) => job === "sync");
    await fetchPlan("a");
    await settle();
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
  });

  // Mutation: fetch in the plan's order, or stop at the first failure: a
  // broken or oversized video keeps a permit off the phone.
  it("goes smallest first, and past a file that fails", async () => {
    files.planFiles.mockReturnValue([
      { id: "video", url: "u", filename: "v.mp4", sizeBytes: 500 },
      { id: "bad", url: "u", filename: "b.jpg", sizeBytes: 1 },
      { id: "permit", url: "u", filename: "p.pdf", sizeBytes: 5 },
    ]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    files.downloadPlanFiles.mockRejectedValueOnce(new Error("signal"));
    trip("a", day(3));
    await poll();
    expect(
      files.downloadPlanFiles.mock.calls.map(
        (call) => (call as unknown as [string, { id: string }[]])[1][0]?.id,
      ),
    ).toEqual(["bad", "permit", "video"]);
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
  });

  // Mutation: drop the background check from autoDownload or the abort from
  // registerPlansPoll (ADR 0013).
  it("stops when Logjam GPS leaves the screen", async () => {
    let signal: AbortSignal | undefined;
    files.downloadPlanFiles.mockImplementationOnce((...args: unknown[]) => {
      signal = args[4] as AbortSignal;
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    });
    trip("a", day(3));
    const off = registerPlansPoll();
    await vi.waitFor(() => expect(files.downloadPlanFiles).toHaveBeenCalled());
    expect(signal?.aborted).toBe(false);
    app.currentState = "background";
    for (const listener of app.listeners) listener("background");
    expect(signal?.aborted).toBe(true);
    await settle();
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
    files.downloadPlanFiles.mockClear();
    await fetchPlan("a");
    await settle();
    expect(files.downloadPlanFiles).not.toHaveBeenCalled();
    off();
  });

  // Mutation: return instead of break once `alive` says stop. An open plan
  // page goes on calling the files that did land missing.
  it("says which files landed when it is cut short", async () => {
    files.planFiles.mockReturnValue([
      { id: "one", url: "u", filename: "1.jpg", sizeBytes: 1 },
      { id: "two", url: "u", filename: "2.mp4", sizeBytes: 2 },
    ]);
    const second = held<boolean>();
    files.downloadPlanFiles
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(second.promise);
    trip("a", day(3));
    const off = registerPlansPoll();
    await vi.waitFor(() =>
      expect(files.downloadPlanFiles).toHaveBeenCalledTimes(2),
    );
    await settle();
    const told = vi.fn();
    const unsubscribe = onMirrorChanged(told);
    for (const listener of app.listeners) listener("background");
    second.land(false);
    await settle();
    unsubscribe();
    off();
    expect(told).toHaveBeenCalled();
  });

  // Mutation: drop the autoRuns wait from runDownload. Two loops write one
  // partial, and leaving the screen would stop what the user asked for.
  it("is taken over by a press on Download", async () => {
    const landing = held<boolean>();
    files.downloadPlanFiles.mockReturnValueOnce(landing.promise);
    trip("a", day(3));
    const off = registerPlansPoll();
    await vi.waitFor(() => expect(files.downloadPlanFiles).toHaveBeenCalled());
    const pressed = downloadPlan("a", () => {});
    await settle();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    for (const listener of app.listeners) listener("background");
    const signal = (files.downloadPlanFiles.mock.calls[0] as unknown[])[4];
    expect((signal as AbortSignal).aborted).toBe(false);
    files.missingPlanFiles.mockResolvedValue([]);
    landing.land(true);
    expect(await pressed).toBe(true);
    off();
  });

  // Mutation: drop the abort from stopPlansForWipe. Sign-out waits for a
  // whole video nobody asked for.
  it("is cancelled by the sign-out wipe", async () => {
    files.downloadPlanFiles.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_resolve, reject) =>
          (args[4] as AbortSignal).addEventListener("abort", () =>
            reject(new Error("stopped")),
          ),
        ),
    );
    trip("a", day(3));
    await poll();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    await stopPlansForWipe();
    expect((await readCachedPlan("a"))?.downloadedAt).toBeNull();
  });

  // Mutation: read `downloadedAt` alone in readPlansOnPhone. The list says
  // Downloaded while a file added since waits for Wi-Fi.
  it("does not call a plan downloaded while a file of it waits", async () => {
    await downloadedCopy();
    files.missingPlanFiles.mockResolvedValue([]);
    expect(await readPlansOnPhone()).toEqual(new Set(["a"]));
    files.missingPlanFiles.mockImplementation(async (_id, all) => all);
    expect(await readPlansOnPhone()).toEqual(new Set());
  });

  // Mutation: drop `began === epoch` beside `due` in bringPlansToPhone. The
  // departing user's plan is fetched and kept after the wipe.
  it("fetches nothing once a sign-out wipe came while it asked", async () => {
    const asked = held<boolean>();
    network.canRunNow.mockReturnValueOnce(asked.promise);
    trip("a", day(3));
    await pollPlans();
    await stopPlansForWipe();
    await wipeAllSyncData();
    asked.land(true);
    await settle();
    expect(api.getPlan).not.toHaveBeenCalled();
    expect(await readCachedPlan("a")).toBeNull();
  });

  // Mutation: drop the stopAutoRun loop from pollPlans, or its call from the
  // 404 path or afterPlanWrite. Files of a plan the caller was removed from
  // keep landing after its folder went.
  it.each([
    [
      "the poll drops the plan",
      async () => {
        // The row is dropped only when older than the poll.
        await new Promise((resolve) => setTimeout(resolve, 5));
        api.getPlans.mockResolvedValue({ plans: [] });
        await pollPlans();
      },
    ],
    [
      "the plan answers 404",
      async () => {
        api.getPlan.mockRejectedValue(new ApiError(404, "/plans/a", "GET"));
        await fetchPlan("a").catch(() => {});
      },
    ],
    [
      "the caller leaves",
      async () => {
        api.getPlans.mockResolvedValue({ plans: [] });
        await afterPlanWrite("a", true);
      },
    ],
  ])("stops when %s", async (_name, drop) => {
    files.planFiles.mockReturnValue([
      { id: "one", url: "u", filename: "1.jpg", sizeBytes: 1 },
      { id: "two", url: "u", filename: "2.jpg", sizeBytes: 2 },
    ]);
    const landing = held<boolean>();
    files.downloadPlanFiles.mockReturnValueOnce(landing.promise);
    trip("a", day(3));
    await poll();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    await drop();
    const signal = (files.downloadPlanFiles.mock.calls[0] as unknown[])[4];
    expect((signal as AbortSignal).aborted).toBe(true);
    landing.land(true);
    await settle();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
  });

  // Mutation: drop the askedFor check from startAutoRun. A poll or a push
  // during a pressed Download starts a second writer of the same partial.
  it("starts nothing beside a pressed Download", async () => {
    const landing = held<boolean>();
    files.downloadPlanFiles.mockReturnValueOnce(landing.promise);
    trip("a", day(3));
    const pressed = downloadPlan("a", () => {});
    await vi.waitFor(() => expect(files.downloadPlanFiles).toHaveBeenCalled());
    await fetchPlan("a");
    await settle();
    expect(files.downloadPlanFiles).toHaveBeenCalledTimes(1);
    landing.land(true);
    await pressed;
  });
});
