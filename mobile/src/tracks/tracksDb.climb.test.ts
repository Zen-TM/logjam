// Which tracks the climb upgrade pass is handed, and what a climb write leaves
// on the row, against the real schema in a real SQLite.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RECORDED_CLIMB_METHOD } from "@logjam/shared";

import { SCHEMA_SQL } from "../offline/schema";

let sqlite = new DatabaseSync(":memory:");
const db = {
  runAsync: async (sql: string, ...params: never[]) =>
    sqlite.prepare(sql).run(...params),
  getAllAsync: async (sql: string, ...params: never[]) =>
    sqlite.prepare(sql).all(...params),
};
vi.mock("../offline/registryDb", () => ({ getOfflineDb: async () => db }));
vi.mock("expo-sqlite", () => ({}));

const { getTrack, listTracksDueClimbUpgrade, updateTrack } = await import(
  "./tracksDb"
);

function insert(id: string, source: string | null, method: number | null) {
  sqlite
    .prepare(
      `INSERT INTO track (id, name, state, color, pointCount, elevationSource,
         elevationMethod, startedAt, endedAt, updatedAt)
       VALUES (?, 'Made-up walk', 'done', '#336699', 9, ?, ?, '', ?, '')`,
    )
    .run(id, source, method, id);
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA_SQL);
});

describe("the climb on a track's row", () => {
  // Mutation: drop the `elevationMethod` test from the query, and a climb from
  // the finest source keeps the old arithmetic for good.
  it("is due while its source or its method can improve", async () => {
    insert("a-gps", null, null);
    insert("b-coarse", "terrarium", RECORDED_CLIMB_METHOD);
    insert("c-old-method", "nsw-5m", null);
    insert("d-current", "nsw-5m", RECORDED_CLIMB_METHOD);
    const due = await listTracksDueClimbUpgrade("nsw-5m", "key", 9);
    expect(due.map((track) => track.id)).toEqual([
      "c-old-method",
      "b-coarse",
      "a-gps",
    ]);
  });

  // Mutation: leave `elevationMethod` out of either write.
  it("carries the method with the figures, and loses it with them", async () => {
    insert("t", null, null);
    const climb = {
      elevationGainM: 1,
      elevationLossM: 2,
      elevationSource: "nsw-5m",
      elevationMethod: 2,
    };
    await updateTrack("t", { climb });
    expect(await getTrack("t")).toMatchObject(climb);
    // The recorder's own GPS figures, on a recording continued.
    await updateTrack("t", {
      stats: {
        distanceM: 1,
        durationMs: 1,
        elevationGainM: 3,
        elevationLossM: 4,
        pointCount: 9,
      },
    });
    expect(await getTrack("t")).toMatchObject({
      elevationSource: null,
      elevationMethod: null,
    });
  });
});
