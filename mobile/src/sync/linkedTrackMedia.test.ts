// The route layers' query: one kind of owner at a time. Real SQLite, as the
// claim is about rows.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRACK_MIME_TYPES, type SyncDeltaMediaRow } from "@logjam/shared";

const { createSchemaSql } = await import("./mirrorSchema");

let sqlite = new DatabaseSync(":memory:");

const db = {
  runAsync: (sql: string, ...params: unknown[]) => {
    const { changes } = sqlite.prepare(sql).run(...(params as never[]));
    return Promise.resolve({ changes: Number(changes), lastInsertRowId: 0 });
  },
  getFirstAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).get(...(params as never[])) ?? null),
  getAllAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).all(...(params as never[]))),
};

vi.mock("./syncDb", () => ({
  getSyncDb: () => Promise.resolve(db),
  notifyMirrorChanged: () => {},
}));

const { listLinkedTrackMedia, upsertMedia } = await import("./mirrorStore");

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(createSchemaSql("local"));
  sqlite.exec(createSchemaSql("mirror"));
});

const copy = (
  id: string,
  over: Partial<SyncDeltaMediaRow> = {},
): SyncDeltaMediaRow => ({
  id,
  linkedType: "tripLog",
  linkedId: "trip-1",
  mediaType: "application/gpx+xml",
  filename: "a.gpx",
  fileSizeBytes: "10",
  color: null,
  origin: null,
  displayName: null,
  metadata: {},
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

describe("listLinkedTrackMedia", () => {
  // Mutation: fix the query to `linked_type = 'place'`, and Trip routes draws
  // the places' files.
  it("keeps trips' route files apart from places'", async () => {
    await upsertMedia(db as never, copy("trip"));
    await upsertMedia(db as never, copy("place", { linkedType: "place" }));
    await upsertMedia(
      db as never,
      copy("photo", { mediaType: "image/jpeg", filename: "a.jpg" }),
    );
    const ids = async (linkedType: "place" | "tripLog") =>
      (await listLinkedTrackMedia(linkedType, TRACK_MIME_TYPES)).map(
        (row) => row.id,
      );
    expect(await ids("tripLog")).toEqual(["trip"]);
    expect(await ids("place")).toEqual(["place"]);
  });
});
