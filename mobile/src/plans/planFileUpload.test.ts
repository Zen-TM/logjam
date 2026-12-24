import { beforeEach, describe, expect, it, vi } from "vitest";
import { uploadPlanFile } from "./planFileUpload";

const io = vi.hoisted(() => ({
  presignPlanFile: vi.fn(),
  confirmPlanFile: vi.fn(),
  uploadToPresignedUrl: vi.fn(),
  afterPlanWrite: vi.fn(),
  calls: [] as string[],
}));
vi.mock("./plansApi", () => ({
  presignPlanFile: io.presignPlanFile,
  confirmPlanFile: io.confirmPlanFile,
}));
vi.mock("./plansCache", () => ({ afterPlanWrite: io.afterPlanWrite }));
vi.mock("../api/presignedTransfer", () => ({
  uploadToPresignedUrl: io.uploadToPresignedUrl,
}));

const disk = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  deleted: [] as string[],
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "u1" }));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    bytes = async () => disk.files.get(this.uri);
    write = async (bytes: Uint8Array) => {
      disk.files.set(this.uri, bytes);
    };
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: async (uri: string) => {
    disk.deleted.push(uri);
  },
}));
vi.mock("../offline/localStores", () => ({
  scratchFileUri: async (name: string) => `file:///scratch/${name}`,
}));

const file = {
  uri: "file:///scratch/a.gpx",
  sizeBytes: 123,
  filename: "Ridge.gpx",
  mediaType: "application/gpx+xml",
  displayName: "Ridge",
  metadata: { bbox: [1, 2, 3, 4], featureCount: 1, positionCount: 9 },
};

beforeEach(() => {
  vi.clearAllMocks();
  io.calls.length = 0;
  io.presignPlanFile.mockImplementation(async () => {
    io.calls.push("presign");
    return { mediaId: "m1", displayUploadUrl: "https://s3/put" };
  });
  io.uploadToPresignedUrl.mockImplementation(async () => {
    io.calls.push("put");
    return { status: 200 };
  });
  io.confirmPlanFile.mockImplementation(async () => {
    io.calls.push("confirm");
    return { item: {} };
  });
});

describe("uploadPlanFile", () => {
  // Mutation: skip the PUT, and the API finds no file in storage.
  it("presigns, puts the file, confirms, then refreshes the plan", async () => {
    await uploadPlanFile("p", file);
    expect(io.calls).toEqual(["presign", "put", "confirm"]);
    expect(io.presignPlanFile).toHaveBeenCalledWith("p", {
      filename: "Ridge.gpx",
      mediaType: "application/gpx+xml",
      displayName: "Ridge",
      metadata: file.metadata,
      sizeBytes: 123,
    });
    expect(io.uploadToPresignedUrl).toHaveBeenCalledWith(
      "https://s3/put",
      "file:///scratch/a.gpx",
      { "Content-Type": "application/gpx+xml" },
    );
    expect(io.confirmPlanFile).toHaveBeenCalledWith("p", "m1", {
      filename: "Ridge.gpx",
      mediaType: "application/gpx+xml",
      displayName: "Ridge",
      metadata: file.metadata,
    });
    expect(io.afterPlanWrite).toHaveBeenCalledWith("p");
  });

  // Mutation: ignore the PUT's status, and a refused upload is confirmed.
  it("does not confirm a PUT that storage refused", async () => {
    io.uploadToPresignedUrl.mockResolvedValue({ status: 403 });
    await expect(uploadPlanFile("p", file)).rejects.toThrow("403");
    expect(io.confirmPlanFile).not.toHaveBeenCalled();
    expect(io.afterPlanWrite).not.toHaveBeenCalled();
  });
});

describe("a photo's embedded metadata", () => {
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  // Start, a comment segment holding "SECRET", a one-byte scan, end.
  const PHOTO = Uint8Array.from([
    ...[0xff, 0xd8, 0xff, 0xfe, 0, 8, ...ascii("SECRET")],
    ...[0xff, 0xda, 0, 2, 7, 0xff, 0xd9],
  ]);
  const photo = {
    uri: "file:///picked.jpg",
    sizeBytes: PHOTO.length,
    filename: "a.jpg",
    mediaType: "image/jpeg",
  };
  beforeEach(() => {
    disk.files.clear();
    disk.deleted.length = 0;
  });

  // Mutation: PUT file.uri, or declare the picked size.
  it("puts the stripped copy, declares its size, and drops the copy", async () => {
    disk.files.set(photo.uri, PHOTO);
    await uploadPlanFile("p", photo);
    const copy = "file:///scratch/plan-photo-u1";
    expect(io.uploadToPresignedUrl.mock.calls[0][1]).toBe(copy);
    const sent = disk.files.get(copy)!;
    expect(String.fromCharCode(...sent)).not.toContain("SECRET");
    expect(io.presignPlanFile.mock.calls[0][1].sizeBytes).toBe(sent.length);
    expect(disk.files.get(photo.uri)).toBe(PHOTO);
    expect(disk.deleted).toEqual([copy]);
  });

  // Mutation: fall back to the picked file when the strip throws.
  it("sends nothing for a photo it can't read", async () => {
    disk.files.set(photo.uri, Uint8Array.from(ascii("not a photo")));
    await expect(uploadPlanFile("p", photo)).rejects.toThrow(
      "could not be parsed",
    );
    expect(io.calls).toEqual([]);
  });
});
