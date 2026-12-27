// A recording has two rows: the phone's `track` and the media row that backs it
// up to the account. A rename on either side has to reach the other. Run over
// node:sqlite with the real outbox, flush and delta pull.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELTA_ENTITY_ORDER, SYNC_PROTOCOL } from "@logjam/shared";

function adapter() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    execAsync: async (sql: string) => sqlite.exec(sql),
    runAsync: async (sql: string, ...params: unknown[]) =>
      sqlite.prepare(sql).run(...(params as never[])),
    getFirstAsync: async (sql: string, ...params: unknown[]) =>
      sqlite.prepare(sql).get(...(params as never[])) ?? null,
    getAllAsync: async (sql: string, ...params: unknown[]) =>
      sqlite.prepare(sql).all(...(params as never[])),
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
}
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => adapter(),
}));
vi.mock("expo-file-system", () => ({ File: class {} }));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: async () => {},
  getInfoAsync: async () => ({ exists: true, size: 1 }),
  createUploadTask: (
    _url: string,
    _file: string,
    _options: unknown,
    onProgress?: (p: { totalBytesSent: number }) => void,
  ) => ({
    uploadAsync: async () => {
      onProgress?.({ totalBytesSent: 1 });
      return { status: 200 };
    },
    cancelAsync: async () => {},
  }),
  FileSystemUploadType: { BINARY_CONTENT: "BINARY_CONTENT" },
}));
let uuids = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () =>
    `00000000-0000-4000-8000-${String(++uuids).padStart(12, "0")}`,
}));
vi.mock("expo-image-manipulator", () => ({ SaveFormat: {} }));
vi.mock("expo-video-thumbnails", () => ({}));
vi.mock("./mediaSyncBridge", () => ({ scheduleMutationSync: () => {} }));
let unmetered = true;
vi.mock("../offline/networkPolicy", () => ({
  canRunNow: async () => unmetered,
}));
vi.mock("../offline/localStores", () => ({
  MEDIA_CACHE_DIR: "file:///cache/media-cache/",
  WIPED_DIRS: ["file:///documents/recorded-tracks/"],
}));

const AT = "2026-08-01T00:00:00.000Z";
let requests: { path: string; method?: string; body?: unknown }[] = [];
let delta: Record<string, unknown>[] = [];
/** Runs while the confirm is in flight. */
let duringConfirm: () => Promise<void> = async () => {};
const confirmed = (body: { displayName?: string }) => ({
  color: "#336699",
  fileSizeBytes: "1",
  mediaType: "application/gpx+xml",
  filename: "walk.gpx",
  displayName: body.displayName ?? null,
  updatedAt: AT,
});
vi.mock("../api/apiFetch", () => ({
  apiFetch: async (
    path: string,
    options?: { method?: string; body?: never },
  ) => {
    requests.push({ path, ...options });
    if (path.startsWith("/sync/delta")) {
      const changes = Object.fromEntries(
        DELTA_ENTITY_ORDER.map((key) => [key, [] as unknown[]]),
      );
      changes.media = delta;
      return {
        protocol: SYNC_PROTOCOL,
        cursor: "c",
        hasMore: false,
        resetRequired: false,
        changes,
        tombstones: [],
      };
    }
    if (path === "/media/presign") return { displayUploadUrl: "https://put" };
    if (path.endsWith("/confirm")) await duringConfirm();
    return confirmed(options?.body ?? {});
  },
}));

const media = await import("./mediaUpload");
const { flushOutbox } = await import("./flush");
const { runDeltaPull } = await import("./deltaPull");
const { getSyncDb } = await import("./syncDb");
const { getTrack, updateTrack } = await import("../tracks/tracksDb");
const { getOfflineDb } = await import("../offline/registryDb");

const backUp = () =>
  media.createStandaloneMediaLocal({
    filePath: "file:///documents/recorded-tracks/walk.gpx",
    filename: "walk.gpx",
    mediaType: "application/gpx+xml",
    origin: "track",
    displayName: "Walk",
    metadata: {},
    color: "#336699",
  });
const outbox = async () =>
  (await getSyncDb()).getAllAsync<{ op: string; fields_json: string }>(
    "SELECT op, fields_json FROM outbox ORDER BY seq",
  );
const mirrorName = async (id: string) =>
  (
    await (
      await getSyncDb()
    ).getFirstAsync<{ display_name: string }>(
      "SELECT display_name FROM media WHERE id = ?",
      id,
    )
  )?.display_name;

beforeEach(async () => {
  unmetered = true;
  delta = [];
  duringConfirm = async () => {};
  await (await getSyncDb()).runAsync("DELETE FROM outbox");
  requests = [];
});

describe("renaming a recording before its backup has uploaded", () => {
  // Mutation: drop the `$.displayName` rewrite in renameStandaloneMediaLocal,
  // or let flushMediaOps send a rename while the create is still pending.
  it("uploads it under the new name, and only then PATCHes", async () => {
    unmetered = false;
    const id = await backUp();
    await media.renameStandaloneMediaLocal(id, "Creek");
    await flushOutbox();
    expect(requests.some((r) => r.method === "PATCH")).toBe(false);
    expect((await outbox()).map((op) => op.op)).toEqual(["create", "rename"]);

    unmetered = true;
    await flushOutbox();
    const confirm = requests.find((r) => r.path.endsWith("/confirm"));
    expect(confirm?.body).toMatchObject({ displayName: "Creek" });
    expect(requests.at(-1)).toMatchObject({
      method: "PATCH",
      body: { displayName: "Creek" },
    });
    expect(await mirrorName(id)).toBe("Creek");
    expect(await outbox()).toEqual([]);
  });

  // Mutation: let finalizeConfirmed write `confirmed.displayName` over a
  // queued rename.
  it("keeps it through a confirm already on its way", async () => {
    const id = await backUp();
    const names: (string | undefined)[] = [];
    duringConfirm = () => media.renameStandaloneMediaLocal(id, "Creek");
    const { onMirrorChanged } = await import("./syncDb");
    const stop = onMirrorChanged(() => {
      void mirrorName(id).then((name) => names.push(name));
    });
    await flushOutbox();
    stop();
    expect(names).not.toContain("Walk");
    expect(requests.at(-1)).toMatchObject({ body: { displayName: "Creek" } });
  });

  // Mutation: let finalizeConfirmed write `confirmed.color` over a queued
  // recolour.
  it("keeps a new colour through one too", async () => {
    const id = await backUp();
    const colours: (string | undefined)[] = [];
    const colour = async () =>
      (
        await (
          await getSyncDb()
        ).getFirstAsync<{ color: string }>(
          "SELECT color FROM media WHERE id = ?",
          id,
        )
      )?.color;
    duringConfirm = () => media.recolourStandaloneMediaLocal(id, "#000000");
    const { onMirrorChanged } = await import("./syncDb");
    const stop = onMirrorChanged(() => {
      void colour().then((now) => colours.push(now));
    });
    await flushOutbox();
    stop();
    expect(new Set(colours)).toEqual(new Set(["#000000"]));
  });

  // Mutation: limit either rewrite to `state = 'queued'`, or the hold to
  // links.
  it("keeps the new name and colour on a parked upload", async () => {
    const id = await backUp();
    await (await getSyncDb()).runAsync("UPDATE outbox SET state = 'blocked'");
    await media.renameStandaloneMediaLocal(id, "Creek");
    await media.recolourStandaloneMediaLocal(id, "#000000");
    await flushOutbox();
    expect(requests).toEqual([]);
    const [create, ...held] = await outbox();
    expect(JSON.parse(create.fields_json)).toMatchObject({
      displayName: "Creek",
      color: "#000000",
    });
    expect(held.map((op) => op.op)).toEqual(["rename", "recolour"]);
  });
});

describe("a recording renamed or recoloured on another device", () => {
  const row = (id: string, displayName: string, color = "#336699") => ({
    id,
    linkedType: "none",
    linkedId: null,
    mediaType: "application/gpx+xml",
    filename: "walk.gpx",
    fileSizeBytes: "1",
    color,
    origin: "track",
    displayName,
    metadata: {},
    createdAt: AT,
    updatedAt: AT,
  });
  async function recorded() {
    const id = await backUp();
    await flushOutbox();
    const trackId = `track-${id}`;
    await (await getOfflineDb()).runAsync(
      `INSERT INTO track (id, name, state, color, startedAt, updatedAt, mediaId)
       VALUES (?, 'Walk', 'done', '#336699', ?, ?, ?)`,
      trackId,
      AT,
      AT,
      id,
    );
    return { id, trackId };
  }

  // Mutation: drop the relabelBackedUpTrack call in deltaPull.ts.
  it("takes the new name on the phone that recorded it", async () => {
    const { id, trackId } = await recorded();
    delta = [row(id, "Creek")];
    await runDeltaPull("user-1");
    expect((await getTrack(trackId))?.name).toBe("Creek");
  });

  // Mutation: write every pulled name to the track, changed or not.
  it("leaves alone a name the account never changed", async () => {
    const { id, trackId } = await recorded();
    await updateTrack(trackId, { name: "Only on this phone" });
    delta = [row(id, "Walk")];
    await runDeltaPull("user-1");
    expect((await getTrack(trackId))?.name).toBe("Only on this phone");
  });

  // Mutation: upsertMedia takes the pulled name over a queued rename.
  it("loses to a rename still queued on this phone", async () => {
    const { id, trackId } = await recorded();
    await updateTrack(trackId, { name: "Spur" });
    await media.renameStandaloneMediaLocal(id, "Spur");
    delta = [row(id, "Creek")];
    await runDeltaPull("user-1");
    expect((await getTrack(trackId))?.name).toBe("Spur");
    expect(await mirrorName(id)).toBe("Spur");
  });

  // Mutation: drop `color` from what upsertMedia returns, or from the UPDATE
  // in relabelBackedUpTrack.
  it("takes a new colour, and keeps the name only this phone has", async () => {
    const { id, trackId } = await recorded();
    await updateTrack(trackId, { name: "Only on this phone" });
    delta = [row(id, "Walk", "#3cb44b")];
    await runDeltaPull("user-1");
    expect(await getTrack(trackId)).toMatchObject({
      name: "Only on this phone",
      color: "#3cb44b",
    });
  });

  // Mutation: upsertMedia takes the pulled colour over a queued recolour.
  it("loses to a recolour still queued on this phone", async () => {
    const { id, trackId } = await recorded();
    await updateTrack(trackId, { color: "#000000" });
    await media.recolourStandaloneMediaLocal(id, "#000000");
    delta = [row(id, "Walk", "#3cb44b")];
    await runDeltaPull("user-1");
    expect((await getTrack(trackId))?.color).toBe("#000000");
  });
});
