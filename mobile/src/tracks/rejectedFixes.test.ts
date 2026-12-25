// Sending a recording's refused fixes, over a real SQLite (node:sqlite) so the
// "still owed" query is under test and not a copy of it.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  REJECTED_FIX_BATCHES_MAX,
  REJECTED_FIXES_PER_BATCH,
} from "@logjam/shared";

const sqlite = new DatabaseSync(":memory:");
const db = {
  runAsync: async (sql: string, ...params: never[]) =>
    sqlite.prepare(sql).run(...params),
  getAllAsync: async (sql: string, ...params: never[]) =>
    sqlite.prepare(sql).all(...params),
};
vi.mock("../offline/registryDb", () => ({ getOfflineDb: async () => db }));
vi.mock("expo-sqlite", () => ({}));

const canRunNow = vi.fn(async (_job: string) => true);
vi.mock("../offline/networkPolicy", () => ({
  canRunNow: (job: string) => canRunNow(job),
}));
type Sent = { path: string; fixes: unknown[] };
let sent: Sent[] = [];
let answer: (path: string) => void = () => {};
vi.mock("../api/apiFetch", () => ({
  apiFetch: async (path: string, init: { body: { fixes: unknown[] } }) => {
    answer(path);
    sent.push({ path, fixes: init.body.fixes });
  },
}));
let unsynced: string[] = [];
vi.mock("../sync/mirrorStore", () => ({
  getMediaById: async (id: string) => ({
    syncState: unsynced.includes(id) ? "pendingUpload" : "synced",
  }),
}));

sqlite.exec(`
  CREATE TABLE track (id TEXT, state TEXT, mediaId TEXT, endedAt TEXT,
    rejectedSentFor TEXT);
  CREATE TABLE track_point_rejected (trackId TEXT, seq INTEGER, reason TEXT,
    segment INTEGER, lon REAL, lat REAL, altitudeM REAL, accuracyM REAL,
    timestampMs INTEGER, speedMps REAL, headingDeg REAL,
    altitudeAccuracyM REAL, PRIMARY KEY (trackId, seq));
`);

const { sendRejectedFixes } = await import("./rejectedFixes");

function track(id: string, fixes: number, state = "done") {
  sqlite
    .prepare("INSERT INTO track VALUES (?, ?, ?, ?, NULL)")
    .run(id, state, `media-${id}`, `2026-01-0${id}`);
  const insert = sqlite.prepare(
    `INSERT INTO track_point_rejected
     VALUES (?, ?, 'too-close', 0, 1, 2, NULL, 5, ?, NULL, NULL, NULL)`,
  );
  for (let seq = 0; seq < fixes; seq += 1) insert.run(id, seq, seq);
}
const paths = () => sent.map((s) => s.path);
const refuse = (status?: number) => () => {
  throw Object.assign(new Error("refused"), { status });
};

beforeEach(() => {
  sqlite.exec("DELETE FROM track; DELETE FROM track_point_rejected");
  sent = [];
  unsynced = [];
  answer = () => {};
  canRunNow.mockResolvedValue(true);
});

describe("sendRejectedFixes", () => {
  // Mutation: step `fromSeq` by the batch number alone, or never mark.
  it("sends every fix once, in batches", async () => {
    track("1", REJECTED_FIXES_PER_BATCH + 1);
    expect(await sendRejectedFixes()).toBe(1);
    expect(paths()).toEqual([
      "/media/media-1/rejected-fixes/0",
      "/media/media-1/rejected-fixes/1",
    ]);
    expect(sent.flatMap((s) => s.fixes as { timestampMs: number }[])).toSatisfy(
      (all: { timestampMs: number }[]) =>
        all.every((f, i) => f.timestampMs === i),
    );
    expect(sent[1]!.fixes).toHaveLength(1);
    expect(await sendRejectedFixes()).toBe(0);
    expect(sent).toHaveLength(2);
  });

  it("stops at the most batches the API keeps", async () => {
    track("1", REJECTED_FIXES_PER_BATCH * REJECTED_FIX_BATCHES_MAX + 1);
    await sendRejectedFixes();
    expect(sent).toHaveLength(REJECTED_FIX_BATCHES_MAX);
  });

  // Mutation: compare `rejectedSentFor` with NULL instead of the media id.
  it("sends them again beside the new file of a continued recording", async () => {
    track("1", 1);
    await sendRejectedFixes();
    sqlite.exec("UPDATE track SET mediaId = 'media-new'");
    await sendRejectedFixes();
    expect(paths()[1]).toBe("/media/media-new/rejected-fixes/0");
  });

  it("leaves a live recording, one with nothing refused and one not uploaded yet", async () => {
    track("1", 1, "recording");
    track("2", 0);
    track("3", 1);
    unsynced = ["media-3"];
    expect(await sendRejectedFixes()).toBe(0);
    expect(sent).toEqual([]);
  });

  it("waits for a connection uploads may use", async () => {
    track("1", 1);
    canRunNow.mockResolvedValue(false);
    expect(await sendRejectedFixes()).toBe(0);
    expect(canRunNow).toHaveBeenCalledWith("mediaUpload");
    expect(sent).toEqual([]);
  });

  // Mutation: mark on every error, and a dropped connection loses them.
  it.each([
    ["no answer", undefined, 0, true],
    ["a 503", 503, 0, true],
    ["a file already deleted", 404, 0, true],
    ["fixes the API can't read", 400, 1, false],
  ])("after %s", async (_name, status, finished, retries) => {
    track("1", 1);
    answer = refuse(status);
    expect(await sendRejectedFixes()).toBe(finished);
    answer = () => {};
    await sendRejectedFixes();
    expect(sent.length > 0).toBe(retries);
  });
});
