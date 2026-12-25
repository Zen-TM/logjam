import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackPointsToGpx } from "@logjam/shared";

import { exportTrack } from "../fileExport";
import { ensureDisplayCached } from "../sync/mediaCache";
import { notifyMirrorChanged } from "../sync/syncDb";
import { exportRecordingFile, readRecordingFile } from "./recordingFile";

// Made-up points: two segments, the pause between them being the point.
const at = (segment: number, i: number) => ({
  lon: Number((150.3 + i / 1000).toFixed(3)),
  lat: -33.6,
  altitudeM: 800 + i,
  timestampMs: Date.UTC(2026, 2, 15, 9, i),
  segment,
});
const points = [at(0, 0), at(0, 1), at(1, 10), at(1, 11)];
let text = "";
vi.mock("expo-file-system/legacy", () => ({
  readAsStringAsync: () => Promise.resolve(text),
}));
vi.mock("../sync/mediaCache", () => ({ ensureDisplayCached: vi.fn() }));
vi.mock("../sync/syncDb", () => ({ notifyMirrorChanged: vi.fn() }));
vi.mock("../fileExport", () => ({
  exportTrack: vi.fn(() => Promise.resolve("Creek.kml")),
}));

const file = { id: "m1", filename: "old.gpx", localDisplayPath: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ensureDisplayCached).mockResolvedValue("file:///cache/m1.display");
  text = trackPointsToGpx(
    "Old",
    points.map((point) => ({ ...point, accuracyM: 5 })),
  );
});

describe("a recording made on another device", () => {
  // Mutation: drop the segment or the times from what is read back.
  it("reads back the points the other phone wrote", async () => {
    expect(await readRecordingFile(file)).toEqual(points);
  });

  // Or Saved goes on saying "Needs a connection" for a file it has. Mutation:
  // drop the call, or make it on every read.
  it("says so once the file has come down", async () => {
    await readRecordingFile(file);
    expect(notifyMirrorChanged).toHaveBeenCalledOnce();
    await readRecordingFile({ ...file, localDisplayPath: "file:///m1" });
    expect(notifyMirrorChanged).toHaveBeenCalledOnce();
  });

  // Mutation: export under `file.filename`, or in a fixed format.
  it("exports them as a recording made here would be", async () => {
    await expect(exportRecordingFile(file, "Creek", "kml")).resolves.toBe(
      "Creek.kml",
    );
    expect(exportTrack).toHaveBeenCalledExactlyOnceWith(
      {
        name: "Creek",
        points: points.map((point) => ({ ...point, accuracyM: null })),
      },
      "kml",
    );
  });

  // Mutation: drop the null test on `ensureDisplayCached`.
  it("fails rather than writing an empty file with no signal", async () => {
    vi.mocked(ensureDisplayCached).mockResolvedValue(null);
    await expect(exportRecordingFile(file, "Creek", "gpx")).rejects.toThrow(
      "isn't here",
    );
    expect(exportTrack).not.toHaveBeenCalled();
  });
});
