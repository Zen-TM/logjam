// The batch inserts against a real SQLite (node:sqlite): what they store, and
// that a batch is not one call per row.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

const sqlite = new DatabaseSync(":memory:");
let inserts = 0;
const db = {
  runAsync: async (sql: string, ...params: never[]) => {
    if (sql.startsWith("INSERT")) inserts += 1;
    sqlite.prepare(sql).run(...(params.flat() as never[]));
    return { changes: 0, lastInsertRowId: 0 };
  },
  getFirstAsync: async (sql: string, ...params: never[]) =>
    sqlite.prepare(sql).get(...params) ?? null,
  withTransactionAsync: async (task: () => Promise<void>) => task(),
};
vi.mock("../offline/registryDb", () => ({ getOfflineDb: async () => db }));
vi.mock("expo-sqlite", () => ({}));

sqlite.exec(`
  CREATE TABLE track (id TEXT, pointCount INTEGER, updatedAt TEXT);
  CREATE TABLE track_point (trackId TEXT, seq INTEGER, segment INTEGER,
    lon REAL, lat REAL, altitudeM REAL, accuracyM REAL, timestampMs INTEGER,
    suppressedCount INTEGER, stationaryMs INTEGER, speedMps REAL,
    headingDeg REAL, altitudeAccuracyM REAL, PRIMARY KEY (trackId, seq));
  CREATE TABLE track_point_rejected (trackId TEXT, seq INTEGER, reason TEXT,
    segment INTEGER, lon REAL, lat REAL, altitudeM REAL, accuracyM REAL,
    timestampMs INTEGER, speedMps REAL, headingDeg REAL,
    altitudeAccuracyM REAL, PRIMARY KEY (trackId, seq));
  INSERT INTO track VALUES ('t1', 0, '');
`);

const { appendRejectedFixes, appendTrackPoints } = await import("./tracksDb");

const points = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    segment: 0,
    lon: 1,
    lat: 2,
    altitudeM: null,
    accuracyM: 5,
    timestampMs: from + i,
  }));

describe("appendTrackPoints", () => {
  // Red if the insert goes back to one call per point, or if a chunk restarts
  // or skips the sequence.
  it("stores a batch in order, in a few statements", async () => {
    await appendTrackPoints("t1", points(0, 3));
    await appendTrackPoints("t1", points(3, 1500));
    expect(inserts).toBe(3);
    const stored = sqlite
      .prepare("SELECT seq, timestampMs FROM track_point ORDER BY seq")
      .all();
    expect(stored).toHaveLength(1503);
    expect(stored.every((r, i) => r.seq === i && r.timestampMs === i)).toBe(
      true,
    );
    expect(sqlite.prepare("SELECT pointCount FROM track").get()).toMatchObject({
      pointCount: 1503,
    });
  });
});

describe("appendRejectedFixes", () => {
  // Red if a column and its value fall out of step in the insert.
  it("stores each fix's own values", async () => {
    const [fix] = points(7, 1);
    await appendRejectedFixes("t1", [
      { ...fix!, reason: "too-close" },
      { ...fix!, reason: "too-close", segment: 1 },
    ]);
    expect(
      sqlite.prepare("SELECT * FROM track_point_rejected ORDER BY seq").all(),
    ).toMatchObject([
      { seq: 0, reason: "too-close", segment: 0, lon: 1, lat: 2, accuracyM: 5 },
      { seq: 1, reason: "too-close", segment: 1, timestampMs: 7 },
    ]);
  });
});
