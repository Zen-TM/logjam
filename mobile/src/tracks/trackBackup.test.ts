// What has to hold when a finished recording becomes a file on the account:
// the stats it carries are the recorder's own and survive the API's own
// validator, and a failure anywhere in the chain costs the user nothing but a
// retry — the track row is never touched by one, and no half-written GPX is
// left behind for the next attempt to trip over.
//
// The filesystem and the sync stack are mocked: what is under test is the
// ordering and the failure handling, neither of which is device-dependent.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RecordedTrackPoint } from "@logjam/shared";

const STORE = "file:///documents/recorded-tracks/";
vi.mock("../offline/localStores", () => ({ RECORDED_TRACK_DIR: STORE }));

const written: { path: string; content: string }[] = [];
const deleted: string[] = [];
vi.mock("expo-file-system/legacy", () => ({
  makeDirectoryAsync: vi.fn(async () => {}),
  writeAsStringAsync: vi.fn(async (path: string, content: string) => {
    written.push({ path, content });
  }),
  deleteAsync: vi.fn(async (path: string) => {
    deleted.push(path);
  }),
  EncodingType: { UTF8: "utf8" },
}));

const createStandaloneMediaLocal = vi.fn(async () => "media-1");
const deleteMediaLocal = vi.fn(async () => {});
const linkStandaloneMediaLocal = vi.fn(async () => {});
const queuedLinkReplaces = vi.fn(
  async (): Promise<string | undefined> => undefined,
);
vi.mock("../sync/mediaUpload", () => ({
  createStandaloneMediaLocal: (...args: unknown[]) =>
    createStandaloneMediaLocal(...(args as [])),
  deleteMediaLocal: (...args: unknown[]) => deleteMediaLocal(...(args as [])),
  linkStandaloneMediaLocal: (...args: unknown[]) =>
    linkStandaloneMediaLocal(...(args as [])),
  queuedLinkReplaces: (...args: unknown[]) =>
    queuedLinkReplaces(...(args as [])),
}));

type FileRow = { id: string; linkedType?: string; linkedId?: string };
const getMediaById = vi.fn(
  async (): Promise<FileRow | null> => ({
    id: "media-0",
  }),
);
vi.mock("../sync/mirrorStore", () => ({
  getMediaById: (...args: unknown[]) => getMediaById(...(args as [])),
}));

const updateTrack = vi.fn(async () => {});
const listTracksNeedingBackup = vi.fn(async () => [] as unknown[]);
const listTrackPoints = vi.fn(async () => [] as unknown[]);
const getTrack = vi.fn(async (): Promise<unknown> => null);
vi.mock("./tracksDb", () => ({
  updateTrack: (...args: unknown[]) => updateTrack(...(args as [])),
  getTrack: (...args: unknown[]) => getTrack(...(args as [])),
  listTrackPoints: (...args: unknown[]) => listTrackPoints(...(args as [])),
  listTracksNeedingBackup: () => listTracksNeedingBackup(),
}));

const {
  backUpFinishedTrack,
  linkRecordingToPlace,
  sweepTrackBackups,
  trackBackupMetadata,
  TrackBackupError,
} = await import("./trackBackup");
type Track = Parameters<typeof backUpFinishedTrack>[0];

const STARTED = "2026-09-01T00:00:00.000Z";
const ENDED = "2026-09-01T02:00:00.000Z";

function finishedTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "track-1",
    name: "Track 1/9/2026",
    state: "done",
    color: "#f59e0b",
    visible: true,
    currentSegment: 0,
    distanceM: 4200.5,
    durationMs: 7_200_000,
    elevationGainM: 310,
    elevationLossM: 295,
    elevationSource: null,
    pointCount: 2,
    startedAt: STARTED,
    endedAt: ENDED,
    pausedMs: 0,
    pausedAt: null,
    mediaId: null,
    updatedAt: ENDED,
    ...overrides,
  };
}

function points(): RecordedTrackPoint[] {
  return [
    {
      segment: 0,
      lon: 150.4,
      lat: -33.56,
      altitudeM: 500,
      accuracyM: 5,
      timestampMs: Date.parse(STARTED),
    },
    {
      segment: 0,
      lon: 150.41,
      lat: -33.57,
      altitudeM: 540,
      accuracyM: 5,
      timestampMs: Date.parse(ENDED),
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  getTrack.mockResolvedValue(null);
  written.length = 0;
  deleted.length = 0;
  createStandaloneMediaLocal.mockResolvedValue("media-1");
  listTracksNeedingBackup.mockResolvedValue([]);
  listTrackPoints.mockResolvedValue(points());
});

describe("the stats a backed-up recording carries", () => {
  it("takes them from the recorder, and the extent from the points", () => {
    expect(trackBackupMetadata(finishedTrack(), points())).toEqual({
      bbox: [150.4, -33.57, 150.41, -33.56],
      distanceM: 4200.5,
      durationMs: 7_200_000,
      elevationGainM: 310,
      elevationLossM: 295,
      pointCount: 2,
      startedAt: STARTED,
      endedAt: ENDED,
    });
  });

  // The source travels with the figures it describes; a row without one sends
  // none, which every reader takes as GPS.
  it("says where the climb came from when the row knows", () => {
    expect(
      trackBackupMetadata(
        finishedTrack({ elevationSource: "nsw-5m" }),
        points(),
      ).elevationSource,
    ).toBe("nsw-5m");
  });

  // Every field is required server-side and a negative one is a 400, which
  // would park the media op in the outbox with nothing naming the cause.
  it("refuses a number the API would reject, at the finish tap", () => {
    expect(() =>
      trackBackupMetadata(finishedTrack({ distanceM: -1 }), points()),
    ).toThrow(/distanceM/);
  });

  it("refuses a recording with no extent and one that has not finished", () => {
    expect(() => trackBackupMetadata(finishedTrack(), [])).toThrow(/extent/);
    expect(() =>
      trackBackupMetadata(finishedTrack({ endedAt: null }), points()),
    ).toThrow(/finished/);
  });
});

describe("backing a finished recording up", () => {
  it("writes the GPX into the declared store and registers it as a track file", async () => {
    await expect(backUpFinishedTrack(finishedTrack(), points())).resolves.toBe(
      "media-1",
    );

    expect(written).toHaveLength(1);
    expect(written[0]!.path.startsWith(STORE)).toBe(true);
    expect(written[0]!.content).toContain("<trkpt");
    const [args] = createStandaloneMediaLocal.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(args).toMatchObject({
      origin: "track",
      mediaType: "application/gpx+xml",
      filePath: written[0]!.path,
      displayName: "Track 1/9/2026",
      color: "#f59e0b",
    });
    // The join between the recorder's own row and the copy that syncs.
    expect(updateTrack).toHaveBeenCalledWith("track-1", { mediaId: "media-1" });
  });

  it("does nothing at all for a recording that accepted no fixes", async () => {
    await expect(backUpFinishedTrack(finishedTrack(), [])).resolves.toBeNull();
    expect(written).toEqual([]);
    expect(createStandaloneMediaLocal).not.toHaveBeenCalled();
    expect(updateTrack).not.toHaveBeenCalled();
  });

  // continueTrackRecording un-finishes a track and the second finish covers the
  // whole trip; the file from the first one is now half of it.
  it("supersedes the file a previous finish produced", async () => {
    createStandaloneMediaLocal.mockResolvedValue("media-2");

    await backUpFinishedTrack(finishedTrack({ mediaId: "media-0" }), points());

    // Created BEFORE the old one goes, so a failure can never leave no copy.
    expect(createStandaloneMediaLocal).toHaveBeenCalledTimes(1);
    expect(deleteMediaLocal).toHaveBeenCalledWith({ id: "media-0" });
    expect(updateTrack).toHaveBeenCalledWith("track-1", { mediaId: "media-2" });
    expect(linkStandaloneMediaLocal).not.toHaveBeenCalled();
  });

  // Continuing a recording that is a place's route must not take the route
  // off the place. Mutation: drop the re-link in backUpFinishedTrack, or link
  // before the delete (the API refuses a second track on a place).
  it("puts the new file on the place the superseded one was on", async () => {
    createStandaloneMediaLocal.mockResolvedValue("media-2");
    getMediaById.mockResolvedValueOnce({
      id: "media-0",
      linkedType: "place",
      linkedId: "place-1",
    });

    await backUpFinishedTrack(finishedTrack({ mediaId: "media-0" }), points());

    expect(linkStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "media-2",
      "place-1",
      undefined,
    );
    expect(deleteMediaLocal.mock.invocationCallOrder[0]).toBeLessThan(
      linkStandaloneMediaLocal.mock.invocationCallOrder[0]!,
    );
  });

  // The first link has not been sent, so the upload it replaces is still on
  // the place and the API would refuse a second track. Mutation: drop
  // `queuedLinkReplaces` from the re-link.
  it("carries over what the unsent link was to replace", async () => {
    createStandaloneMediaLocal.mockResolvedValue("media-2");
    getMediaById.mockResolvedValueOnce({
      id: "media-0",
      linkedType: "place",
      linkedId: "place-1",
    });
    queuedLinkReplaces.mockResolvedValueOnce("upload-1");

    await backUpFinishedTrack(finishedTrack({ mediaId: "media-0" }), points());

    expect(queuedLinkReplaces).toHaveBeenCalledWith("media-0", "place-1");
    expect(linkStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "media-2",
      "place-1",
      "upload-1",
    );
  });
});

// Mutations: skip the registration and a recording with no account file links
// nothing; always register and a backed-up one is uploaded twice.
describe("linking a recording to a place", () => {
  it("links the account file it already has", async () => {
    getTrack.mockResolvedValue(finishedTrack({ mediaId: "media-0" }));

    await linkRecordingToPlace("track-1", "place-1", "old");

    expect(createStandaloneMediaLocal).not.toHaveBeenCalled();
    expect(linkStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "media-0",
      "place-1",
      "old",
    );
  });

  it.each([
    ["has none", null],
    ["has lost its file", "media-gone"],
  ])("registers the file first when the recording %s", async (_, mediaId) => {
    getTrack.mockResolvedValue(finishedTrack({ mediaId }));
    getMediaById.mockResolvedValue(null);

    await linkRecordingToPlace("track-1", "place-1");

    expect(createStandaloneMediaLocal).toHaveBeenCalledTimes(1);
    expect(linkStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "media-1",
      "place-1",
      undefined,
    );
    getMediaById.mockResolvedValue({ id: "media-0" });
  });
});

// The rule this file exists for: someone who has just walked a place must not
// lose their track because an upload could not be queued.
describe("a failure leaves the recording alone", () => {
  it("keeps the track row untouched and deletes the orphaned GPX", async () => {
    createStandaloneMediaLocal.mockRejectedValue(new Error("no store"));

    await expect(
      backUpFinishedTrack(finishedTrack(), points()),
    ).rejects.toBeInstanceOf(TrackBackupError);

    expect(updateTrack).not.toHaveBeenCalled();
    expect(deleted).toEqual([written[0]!.path]);
  });

  it("keeps the GPX once a media row owns it", async () => {
    // Past registration the file is a queued upload's body: deleting it would
    // turn a retryable failure into a row that can never be sent.
    updateTrack.mockRejectedValueOnce(new Error("db is gone"));

    await expect(
      backUpFinishedTrack(finishedTrack(), points()),
    ).rejects.toBeInstanceOf(TrackBackupError);

    expect(deleted).toEqual([]);
  });

  it("carries the cause rather than swallowing it", async () => {
    const cause = new Error("disk full");
    createStandaloneMediaLocal.mockRejectedValue(cause);

    await expect(
      backUpFinishedTrack(finishedTrack(), points()),
    ).rejects.toMatchObject({
      cause,
    });
  });
});

// The finish-time backup can fail, and its alert offers "Try again". If a
// user taps "Not now", the sweep ensures that recording is still backed up
// on the next sync cycle.
describe("the backup sweep", () => {
  it("registers every finished recording that has no account copy", async () => {
    listTracksNeedingBackup.mockResolvedValue([
      finishedTrack({ id: "a" }),
      finishedTrack({ id: "b" }),
    ]);
    createStandaloneMediaLocal
      .mockResolvedValueOnce("media-a")
      .mockResolvedValueOnce("media-b");

    expect(await sweepTrackBackups()).toBe(2);
    expect(updateTrack).toHaveBeenCalledWith("a", { mediaId: "media-a" });
    expect(updateTrack).toHaveBeenCalledWith("b", { mediaId: "media-b" });
  });

  it("does nothing when every recording is already backed up", async () => {
    expect(await sweepTrackBackups()).toBe(0);
    expect(createStandaloneMediaLocal).not.toHaveBeenCalled();
  });

  it("stops on the first failure instead of working the list", async () => {
    // A registration failure is a fact about the DEVICE — no disk, no
    // directory — so it will hold for every track behind this one, and
    // grinding on would write and delete a GPX each for nothing.
    listTracksNeedingBackup.mockResolvedValue([
      finishedTrack({ id: "a" }),
      finishedTrack({ id: "b" }),
      finishedTrack({ id: "c" }),
    ]);
    createStandaloneMediaLocal.mockRejectedValueOnce(new Error("no space"));

    expect(await sweepTrackBackups()).toBe(0);
    expect(createStandaloneMediaLocal).toHaveBeenCalledTimes(1);
  });

  it("leaves a failure recoverable — the track keeps its null mediaId", async () => {
    listTracksNeedingBackup.mockResolvedValue([finishedTrack({ id: "a" })]);
    createStandaloneMediaLocal.mockRejectedValueOnce(new Error("no space"));

    await sweepTrackBackups();
    // Nothing claims the backup happened, so the next cycle finds it owed
    // again — the sweep IS the retry.
    expect(updateTrack).not.toHaveBeenCalled();
    expect(deleted).toEqual([`${STORE}a-${Date.parse(ENDED)}.gpx`]);
  });

  it("lets a failure to even LIST propagate, for the caller to swallow", async () => {
    // Deliberately not caught here: the sweep cannot tell a transient DB fault
    // from a broken one, and hiding it would leave the caller believing the
    // sweep ran. `syncEngine` is where it is made harmless — the call there is
    // `.catch(() => {})` for exactly the reason the thumbnail cache beside it
    // is, so a cycle never fails over a recording.
    listTracksNeedingBackup.mockRejectedValueOnce(new Error("db gone"));
    await expect(sweepTrackBackups()).rejects.toThrow();
  });
});
