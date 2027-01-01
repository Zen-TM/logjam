import { beforeEach, describe, expect, it, vi } from "vitest";

// attachMediaLocal deletes the picker/camera source once it has fully copied
// (and, for images/video, read) it — preventing expo-image-picker's and
// expo-document-picker's own cache copies from surviving outside every declared
// store and outside the account-transition wipe.
//
// The guard this test exists to pin: a source under one of THIS APP's own
// declared stores must survive, because its lifecycle is governed elsewhere.
// The live case is saved/assetActions.ts's "attach to place" for a vector
// import, which reuses `vector_import.sourcePath` — the app's only kept
// original of a lossy GPX/KML derivation (mobile/AGENTS.md, "Imports keep
// their ORIGINAL BYTES"). A naive "always delete file.uri" would destroy it.

const calls: { sql: string; args: unknown[] }[] = [];
const unlinked: string[] = [];
let firstRow: unknown = null;

const db = {
  runAsync: (sql: string, ...args: unknown[]) => {
    calls.push({ sql, args });
    return Promise.resolve({ changes: 1, lastInsertRowId: 1 });
  },
  getFirstAsync: (_sql: string, ..._args: unknown[]) =>
    Promise.resolve<unknown>(firstRow),
  getAllAsync: () => Promise.resolve([]),
};

vi.mock("./syncDb", () => ({
  getSyncDb: () => Promise.resolve(db),
  notifyMirrorChanged: () => {},
  withSyncTransaction: async (_db: unknown, task: () => Promise<unknown>) =>
    task(),
}));
vi.mock("./mediaSyncBridge", () => ({ scheduleMutationSync: () => {} }));
const apiFetch = vi.fn((..._args: unknown[]) => Promise.resolve<unknown>({}));
vi.mock("../api/apiFetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const canRunNow = vi.fn((..._args: unknown[]) => Promise.resolve(true));
vi.mock("../offline/networkPolicy", () => ({
  canRunNow: (...args: unknown[]) => canRunNow(...args),
}));
// Real localStores.ts reaches react-native (Flow syntax vitest can't parse);
// same stand-in technique mediaDelete.test.ts already uses, extended with
// WIPED_DIRS since that's the guard under test.
vi.mock("../offline/localStores", () => ({
  MEDIA_CACHE_DIR: "file:///cache/media-cache/",
  WIPED_DIRS: [
    "file:///cache/media-cache/",
    "file:///docs/offline/regions/",
    "file:///docs/offline/overlays/",
    "file:///docs/imports/",
    "file:///scratch/logjam-scratch/",
    "file:///docs/sensor-logs/",
  ],
}));
vi.mock("expo-image-manipulator", () => ({
  manipulateAsync: () => Promise.resolve({ uri: "file:///tmp/thumb.jpg" }),
  SaveFormat: {},
}));
vi.mock("expo-video-thumbnails", () => ({
  getThumbnailAsync: () => Promise.resolve({ uri: "file:///tmp/still.jpg" }),
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: (algorithm: string, bytes: Uint8Array<ArrayBuffer>) =>
    crypto.subtle.digest(algorithm, bytes),
  randomUUID: () => "00000000-0000-4000-8000-000000000000",
}));
const uploaded: string[] = [];
const uploadHeaders: (Record<string, string> | undefined)[] = [];
/** What the next upload task does instead of succeeding. */
let uploadOutcome: { status: number } | Error | null = null;
const written: { uri: string; bytes: Uint8Array }[] = [];
let photoBytes = new Uint8Array();
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    bytes = () => Promise.resolve(photoBytes);
    digest = () => Promise.resolve(`00ff${"0a".repeat(30)}`);
    write = (bytes: Uint8Array) => {
      written.push({ uri: this.uri, bytes });
      return Promise.resolve();
    };
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: (path: string) => {
    unlinked.push(path);
    return Promise.resolve();
  },
  copyAsync: () => Promise.resolve(),
  makeDirectoryAsync: () => Promise.resolve(),
  // A rewritten file has the size it was last written with.
  getInfoAsync: (path: string) =>
    Promise.resolve({
      exists: true,
      size: written.findLast((w) => w.uri === path)?.bytes.length ?? 1,
    }),
  // The media PUT goes through uploadToPresignedUrl, which uses the TASK
  // api so it can cancel a transfer that never starts. The task
  // reports progress immediately here, so the first-byte deadline never fires.
  createUploadTask: (
    _url: string,
    fileUri: string,
    options: { headers?: Record<string, string> },
    onProgress?: (p: { totalBytesSent: number }) => void,
  ) => ({
    uploadAsync: () => {
      onProgress?.({ totalBytesSent: 1 });
      if (uploadOutcome instanceof Error) return Promise.reject(uploadOutcome);
      if (uploadOutcome) return Promise.resolve(uploadOutcome);
      uploaded.push(fileUri);
      uploadHeaders.push(options.headers);
      return Promise.resolve({ status: 200 });
    },
    cancelAsync: () => Promise.resolve(),
  }),
  FileSystemUploadType: { BINARY_CONTENT: "BINARY_CONTENT" },
}));

const {
  attachMediaLocal,
  discardPickedFile,
  reclimbStandaloneMediaLocal,
  recolourStandaloneMediaLocal,
  runMediaCreateOp,
  runMediaLinkOp,
  runMediaReclimbOp,
  runMediaRecolourOp,
} = await import("./mediaUpload");
const { isNoResponse } = await import("../api/noResponse");

describe("discardPickedFile", () => {
  // Mutation: drop the owned-store check and a file the app keeps elsewhere
  // (an import's original) is deleted when a form is cancelled.
  it("deletes a picker file but never one under our own stores", async () => {
    unlinked.length = 0;
    await discardPickedFile("file:///data/user/0/app/cache/ImagePicker/a.jpg");
    await discardPickedFile("file:///docs/imports/original.gpx");
    expect(unlinked).toEqual([
      "file:///data/user/0/app/cache/ImagePicker/a.jpg",
    ]);
  });
});

describe("attachMediaLocal", () => {
  beforeEach(() => {
    calls.length = 0;
    unlinked.length = 0;
  });

  it("deletes a picker/camera source once it has been copied", async () => {
    // Not under any of our declared stores — exactly what
    // expo-image-picker's/expo-document-picker's own cache dirs look like
    // from here (localStores.test.ts enforces that nothing else in this
    // codebase names a filesystem root).
    const source = "file:///data/user/0/app/cache/ImagePicker/abc.jpg";
    await attachMediaLocal("place", "place-1", {
      uri: source,
      mimeType: "application/gpx+xml",
      fileName: "track.gpx",
    });
    expect(unlinked).toContain(source);
  });

  it("does not delete a source this app already owns the lifecycle of", async () => {
    const source = "file:///docs/imports/geopdf-or-vector/original.gpx";
    await attachMediaLocal("place", "place-1", {
      uri: source,
      mimeType: "application/gpx+xml",
      fileName: "track.gpx",
    });
    expect(unlinked).not.toContain(source);
  });
});

describe("a photo's embedded metadata", () => {
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  // Start, a comment segment holding "SECRET", a one-byte scan, end.
  const photo = Uint8Array.from([
    ...[0xff, 0xd8, 0xff, 0xfe, 0, 8, ...ascii("SECRET")],
    ...[0xff, 0xda, 0, 2, 7, 0xff, 0xd9],
  ]);
  const attach = () =>
    attachMediaLocal("place", "place-1", {
      uri: "file:///picker/a.jpg",
      mimeType: "image/jpeg",
      fileName: "a.jpg",
    });

  beforeEach(() => {
    calls.length = 0;
    unlinked.length = 0;
    written.length = 0;
  });

  // Mutation: drop the strip from attachMediaLocal and nothing is rewritten;
  // read the size before it and the upload declares the wrong one.
  it("is gone from the copy that is queued for upload", async () => {
    photoBytes = photo;
    await attach();
    const op = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    const { localDisplayPath, sizeBytes } = JSON.parse(op?.args[2] as string);
    expect(written.map((w) => w.uri)).toEqual([localDisplayPath]);
    expect([...written[0].bytes]).toEqual([
      ...[0xff, 0xd8, 0xff, 0xda, 0, 2, 7, 0xff, 0xd9],
    ]);
    expect(sizeBytes).toBe(written[0].bytes.length);
  });

  // Mutation: catch the parse error and carry on, and an unread photo uploads
  // with whatever it holds.
  it("refuses a photo it can't read, queueing nothing", async () => {
    photoBytes = Uint8Array.from(ascii("not a photo"));
    await expect(attach()).rejects.toThrow("could not be parsed");
    expect(calls).toEqual([]);
    expect(unlinked.some((path) => path.endsWith(".display"))).toBe(true);
    expect(unlinked).not.toContain("file:///picker/a.jpg");
  });
});

// The API answers presign with a finished row when the account already stores
// the photo (api/src/__tests__/sharedPhotos.test.ts).
describe("a photo's hash", () => {
  const STRIPPED = [0xff, 0xd8, 0xff, 0xda, 0, 2, 7, 0xff, 0xd9];
  const queued = async () => {
    photoBytes = Uint8Array.from(STRIPPED);
    calls.length = 0;
    await attachMediaLocal("place", "place-1", {
      uri: "file:///picker/a.jpg",
      mimeType: "image/jpeg",
      fileName: "a.jpg",
    });
    const op = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    return op?.args[2] as string;
  };
  const run = (fields_json: string) =>
    runMediaCreateOp({
      seq: 1,
      entity_id: "media-1",
      fields_json,
      attempts: 0,
    } as Parameters<typeof runMediaCreateOp>[0]);

  // Mutation: leave contentHash out of the outbox fields, the presign body or
  // the PUT's headers.
  it("goes to presign and to S3", async () => {
    uploadHeaders.length = 0;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      Uint8Array.from(STRIPPED),
    );
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    canRunNow.mockReset().mockResolvedValue(true);
    apiFetch.mockReset().mockResolvedValue({
      mediaId: "media-1",
      displayUploadUrl:
        "https://s3.example/display?X-Amz-SignedHeaders=host%3Bx-amz-checksum-sha256",
      thumbnailUploadUrl: "https://s3.example/thumb",
    });
    await run(await queued());
    expect(apiFetch.mock.calls[0][1]).toMatchObject({
      body: { contentHash: hash },
    });
    expect(uploadHeaders).toEqual([
      { "Content-Type": "image/jpeg", "x-amz-checksum-sha256": hash },
      { "Content-Type": "image/jpeg" },
    ]);
  });
});

// Mutation: hash only photos, or send the hex the file system answers with.
it("queues a video's hash in the form presign takes", async () => {
  calls.length = 0;
  await attachMediaLocal("place", "place-1", {
    uri: "file:///picker/a.mp4",
    mimeType: "video/mp4",
    fileName: "a.mp4",
  });
  const op = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
  expect(JSON.parse(op?.args[2] as string).contentHash).toBe(
    Buffer.from([0, 255, ...Array(30).fill(10)]).toString("base64"),
  );
});

// A trip's copy of a recording names it. Mutation: drop `sourceMediaId` from the
// INSERT's extra_json and the recording keeps offering "Log a trip" until the
// next sync; drop it from the outbox fields (or linkBody) and the API never
// learns it.
describe("attachMediaLocal with a source recording", () => {
  beforeEach(() => {
    calls.length = 0;
    apiFetch.mockReset().mockResolvedValue({
      mediaId: "media-1",
      displayUploadUrl: "https://s3.example/display",
      thumbnailUploadUrl: null,
    });
    canRunNow.mockReset().mockResolvedValue(true);
  });

  const attach = (source?: string) =>
    attachMediaLocal(
      "tripLog",
      "trip-1",
      {
        uri: "file:///docs/imports/x.gpx",
        mimeType: "application/gpx+xml",
        fileName: "track.gpx",
      },
      source,
    );

  it("keeps it on the queued row and in the outbox op", async () => {
    await attach("rec-1");
    const insertMedia = calls.find((c) => c.sql.includes("INSERT INTO media"));
    expect(insertMedia?.args).toContain(
      JSON.stringify({ sourceMediaId: "rec-1" }),
    );
    const op = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(JSON.parse(op?.args[2] as string).sourceMediaId).toBe("rec-1");
  });

  it("writes nothing extra when there is no source", async () => {
    await attach();
    const insertMedia = calls.find((c) => c.sql.includes("INSERT INTO media"));
    expect(insertMedia?.args).not.toContain(
      JSON.stringify({ sourceMediaId: undefined }),
    );
    const op = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(JSON.parse(op?.args[2] as string)).not.toHaveProperty(
      "sourceMediaId",
    );
  });

  it("sends it at presign and at confirm", async () => {
    apiFetch
      .mockResolvedValueOnce({
        mediaId: "media-1",
        displayUploadUrl: "https://s3.example/display",
        thumbnailUploadUrl: null,
      })
      .mockResolvedValueOnce({
        id: "media-1",
        linkedType: "tripLog",
        linkedId: "trip-1",
        mediaType: "application/gpx+xml",
        filename: "a.gpx",
        fileSizeBytes: 1,
        color: null,
        createdAt: "2026-08-01T00:00:00.000Z",
      });
    await runMediaCreateOp({
      seq: 8,
      entity_id: "media-1",
      op: "create",
      fields_json: JSON.stringify({
        linkedType: "tripLog",
        linkedId: "trip-1",
        sourceMediaId: "rec-1",
        filename: "a.gpx",
        mediaType: "application/gpx+xml",
        sizeBytes: 1,
        localDisplayPath: "file:///cache/media-cache/media-1.display",
        localThumbPath: null,
      }),
      media_phase: null,
      attempts: 1,
    });
    const bodies = apiFetch.mock.calls.map(
      (call) => (call[1] as { body: Record<string, unknown> }).body,
    );
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body.sourceMediaId).toBe("rec-1");
  });
});

// The link is advisory: a copy whose recording the API no longer knows
// uploads unlinked instead of parking. Mutation: drop `unlinkOn400` from the
// presign or the confirm call and the op parks `blocked` with the 400.
describe("a trip's copy whose recording is gone", () => {
  const row = {
    seq: 9,
    entity_id: "copy-1",
    op: "create",
    fields_json: JSON.stringify({
      linkedType: "tripLog",
      linkedId: "trip-1",
      sourceMediaId: "rec-1",
      filename: "a.gpx",
      mediaType: "application/gpx+xml",
      sizeBytes: 1,
      localDisplayPath: "file:///cache/media-cache/copy-1.display",
      localThumbPath: null,
    }),
    media_phase: null,
    attempts: 1,
  };
  const presigned = {
    mediaId: "copy-1",
    displayUploadUrl: "https://s3.example/display",
    thumbnailUploadUrl: null,
  };
  const confirmed = {
    id: "copy-1",
    linkedType: "tripLog",
    linkedId: "trip-1",
    mediaType: "application/gpx+xml",
    filename: "a.gpx",
    fileSizeBytes: 1,
    color: null,
    createdAt: "2026-08-01T00:00:00.000Z",
  };
  const bad = () => Object.assign(new Error("bad"), { status: 400 });
  const bodies = () =>
    apiFetch.mock.calls.map(
      (call) => (call[1] as { body: Record<string, unknown> }).body,
    );

  beforeEach(() => {
    calls.length = 0;
    apiFetch.mockReset();
    canRunNow.mockReset().mockResolvedValue(true);
    uploadOutcome = null;
  });

  it("is presigned again without it, and the queued op forgets it", async () => {
    apiFetch
      .mockRejectedValueOnce(bad())
      .mockResolvedValueOnce(presigned)
      .mockResolvedValueOnce(confirmed);
    expect(await runMediaCreateOp(row)).toBe("done");
    expect(bodies().map((body) => body.sourceMediaId)).toEqual([
      "rec-1",
      undefined,
      undefined,
    ]);
    const rewritten = calls.find((call) =>
      call.sql.includes("UPDATE outbox SET fields_json"),
    );
    expect(JSON.parse(rewritten?.args[0] as string)).not.toHaveProperty(
      "sourceMediaId",
    );
  });

  it("is confirmed again without it when only the confirm refuses", async () => {
    apiFetch
      .mockResolvedValueOnce(presigned)
      .mockRejectedValueOnce(bad())
      .mockResolvedValueOnce(confirmed);
    expect(await runMediaCreateOp(row)).toBe("done");
    expect(bodies().map((body) => body.sourceMediaId)).toEqual([
      "rec-1",
      "rec-1",
      undefined,
    ]);
  });

  it("parks, not loops, when it is still refused without the link", async () => {
    apiFetch.mockRejectedValue(bad());
    expect(await runMediaCreateOp(row)).toBe("blocked");
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });
});

describe("runMediaCreateOp", () => {
  beforeEach(() => {
    calls.length = 0;
    uploaded.length = 0;
    apiFetch.mockReset().mockResolvedValue({
      mediaId: "media-1",
      displayUploadUrl: "https://s3.example/display",
      thumbnailUploadUrl: null,
    });
    canRunNow.mockReset().mockResolvedValue(true);
    uploadOutcome = null;
  });

  const row = {
    seq: 7,
    entity_id: "media-1",
    op: "create",
    fields_json: JSON.stringify({
      linkedType: "place",
      linkedId: "place-1",
      filename: "a.jpg",
      mediaType: "image/jpeg",
      sizeBytes: 1,
      localDisplayPath: "file:///cache/media-cache/media-1.display",
      localThumbPath: null,
    }),
    media_phase: null,
    attempts: 2,
  };

  it("defers the PUT without spending an attempt when metered policy says no", async () => {
    canRunNow.mockResolvedValue(false);
    const outcome = await runMediaCreateOp(row);
    expect(outcome).toBe("blocked");
    // The actual media bytes never moved...
    expect(uploaded).toEqual([]);
    // ...and flush.ts's optimistic bump (attempts already incremented before
    // calling in) is undone: nothing was sent.
    const reset = calls.find((c) => c.sql.includes("state = 'queued'"));
    expect(reset?.args).toEqual([row.attempts, row.seq]);
  });

  it("PUTs the media bytes once metered policy allows it", async () => {
    canRunNow.mockResolvedValue(true);
    apiFetch.mockResolvedValueOnce({
      mediaId: "media-1",
      displayUploadUrl: "https://s3.example/display",
      thumbnailUploadUrl: null,
    });
    apiFetch.mockResolvedValueOnce({
      id: "media-1",
      linkedType: "place",
      linkedId: "place-1",
      mediaType: "image/jpeg",
      filename: "a.jpg",
      fileSizeBytes: 1,
      color: null,
      createdAt: "2026-08-01T00:00:00.000Z",
    });
    const outcome = await runMediaCreateOp(row);
    expect(outcome).toBe("done");
    expect(uploaded).toEqual(["file:///cache/media-cache/media-1.display"]);
  });

  // The flush counts a failure against the op unless it is marked as the
  // link's, and classifies an answer by its status (flush.ts). Mutation: drop
  // the mark or the status in `putFile` and one of these turns red.
  it("marks a transfer that died mid-upload as the link's failure", async () => {
    uploadOutcome = new Error("unexpected end of stream");
    const err = await runMediaCreateOp(row).catch((thrown: unknown) => thrown);
    expect(isNoResponse(err)).toBe(true);
  });

  it("passes on the status S3 answered with, unmarked", async () => {
    uploadOutcome = { status: 503 };
    const err = await runMediaCreateOp(row).catch((thrown: unknown) => thrown);
    expect(isNoResponse(err)).toBe(false);
    expect((err as { status?: number }).status).toBe(503);
  });
});

describe("recolouring a standalone file", () => {
  beforeEach(() => {
    calls.length = 0;
    apiFetch.mockReset().mockResolvedValue({});
  });

  it("paints the row, rewrites a queued create, and queues one PATCH", async () => {
    await recolourStandaloneMediaLocal("m1", "#3cb44b");
    const sql = calls.map((c) => c.sql);
    expect(sql.some((q) => q.startsWith("UPDATE media SET color"))).toBe(true);
    // A file still waiting to upload must confirm with the new colour, or the
    // confirm overwrites the local row with the old one.
    expect(sql.some((q) => q.includes("json_set(fields_json"))).toBe(true);
    const insert = calls.find(
      (c) => c.sql.includes("'recolour'") && c.sql.includes("INSERT"),
    );
    expect(insert?.args[2]).toBe(JSON.stringify({ color: "#3cb44b" }));
  });

  it("PATCHes the colour, and drops the op when the file is already gone", async () => {
    const row = {
      seq: 3,
      entity_id: "m1",
      op: "recolour",
      fields_json: JSON.stringify({ color: "#3cb44b" }),
      media_phase: null,
      attempts: 0,
    };
    expect(await runMediaRecolourOp(row)).toBe("done");
    expect(apiFetch).toHaveBeenCalledWith("/media/m1", {
      method: "PATCH",
      body: { color: "#3cb44b" },
    });
    apiFetch.mockRejectedValueOnce({ status: 404 });
    expect(await runMediaRecolourOp(row)).toBe("done");
  });
});

// An earlier build queues links to a place, which the API now refuses.
describe("a queued link", () => {
  beforeEach(() => {
    calls.length = 0;
    apiFetch.mockReset().mockResolvedValue({});
  });
  const op = (fields: object) => ({
    seq: 7,
    entity_id: "imp",
    op: "link",
    fields_json: JSON.stringify(fields),
    media_phase: null,
    attempts: 0,
  });

  // Mutation: drop the 400 from the statuses that park, and it retries for ever.
  it("parks when refused, and finishes when the file is gone", async () => {
    apiFetch.mockRejectedValueOnce({ status: 400 });
    expect(await runMediaLinkOp(op({ placeId: "place-1" }))).toBe("blocked");
    apiFetch.mockRejectedValueOnce({ status: 404 });
    expect(await runMediaLinkOp(op({ placeId: "place-1" }))).toBe("done");
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("sends an unlink", async () => {
    expect(await runMediaLinkOp(op({ placeId: null }))).toBe("done");
    expect(apiFetch).toHaveBeenCalledWith("/media/imp/link", {
      method: "PATCH",
      body: { linkedType: "none" },
    });
  });
});

describe("replacing a recorded track's climb", () => {
  const CLIMB = {
    elevationGainM: 41,
    elevationLossM: 38,
    elevationSource: "nsw-5m",
  };
  const row = {
    seq: 4,
    entity_id: "m1",
    op: "reclimb",
    fields_json: JSON.stringify(CLIMB),
    media_phase: null,
    attempts: 0,
  };

  beforeEach(() => {
    calls.length = 0;
    apiFetch.mockReset().mockResolvedValue({});
  });

  it("patches the row, rewrites a queued create, and queues one PATCH", async () => {
    await reclimbStandaloneMediaLocal("m1", CLIMB);
    const mirror = calls.find((c) => c.sql.includes("UPDATE media"));
    // Merged into the stats, never replacing them: the row keeps its extent.
    expect(mirror?.sql).toContain("json_patch(COALESCE(metadata_json");
    expect(mirror?.args[0]).toBe(JSON.stringify(CLIMB));
    // A file still waiting to upload must confirm with the new figures.
    const create = calls.find((c) => c.sql.includes("op = 'create'"));
    expect(create?.args[0]).toBe(JSON.stringify({ metadata: CLIMB }));
    const insert = calls.find(
      (c) => c.sql.includes("'reclimb'") && c.sql.includes("INSERT"),
    );
    expect(insert?.args[2]).toBe(JSON.stringify(CLIMB));
  });

  it("PATCHes the three fields together", async () => {
    expect(await runMediaReclimbOp(row)).toBe("done");
    expect(apiFetch).toHaveBeenCalledWith("/media/m1", {
      method: "PATCH",
      body: CLIMB,
    });
  });

  // Mutation: stop treating 400 as done and a phone ahead of the API parks a
  // sync issue for a figure nobody asked for.
  it("drops the op when the file is gone or the API is too old to take it", async () => {
    for (const status of [404, 400]) {
      apiFetch.mockRejectedValueOnce({ status });
      expect(await runMediaReclimbOp(row)).toBe("done");
    }
    apiFetch.mockRejectedValueOnce({ status: 503 });
    await expect(runMediaReclimbOp(row)).rejects.toEqual({ status: 503 });
  });
});
