import { describe, it, expect, vi, type Mock } from "vitest";

// Return the command input as the "URL" so we can assert what was signed.
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(
    async (_client: unknown, command: { input: unknown }) =>
      `signed:${JSON.stringify(command.input)}`,
  ),
}));

import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  toMediaItem,
  mediaItemsByLinkedId,
  presignGet,
  visibleSourceMediaId,
  type MediaRow,
} from "./mediaPresign";

const signedMock = getSignedUrl as unknown as Mock;

function imageRow(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: "m1",
    linkedType: "place",
    linkedId: "place-1",
    mediaType: "image/jpeg",
    filename: "photo.jpg",
    fileSizeBytes: 2048n,
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    updatedAt: new Date("2026-06-01T00:00:00.000Z"),
    s3KeyDisplay: "display/m1.jpg",
    s3KeyThumbnail: "thumb/m1.jpg",
    color: null,
    origin: null,
    displayName: null,
    metadata: {},
    sourceMediaId: null,
    ...overrides,
  };
}

describe("toMediaItem", () => {
  it("maps a Prisma row to the client DTO with both URLs", async () => {
    const item = await toMediaItem(imageRow());
    expect(item.id).toBe("m1");
    expect(item.linkedId).toBe("place-1");
    expect(item.fileSizeBytes).toBe(2048); // bigint → number
    expect(item.createdAt).toBe("2026-06-01T00:00:00.000Z");
    expect(item.displayUrl).toContain("display/m1.jpg");
    expect(item.thumbnailUrl).toContain("thumb/m1.jpg");
    // An inline image is NOT forced to download.
    expect(item.displayUrl).not.toContain("attachment");
    expect(item.color).toBeNull();
  });

  it("passes the track colour through to the DTO", async () => {
    const item = await toMediaItem(
      imageRow({
        mediaType: "application/gpx+xml",
        filename: "route.gpx",
        s3KeyThumbnail: null,
        color: "#e6194b",
      }),
    );
    expect(item.color).toBe("#e6194b");
  });

  it("forces a download with the original filename for track files", async () => {
    const item = await toMediaItem(
      imageRow({
        mediaType: "application/gpx+xml",
        filename: "route.gpx",
        s3KeyDisplay: "display/m2.gpx",
        s3KeyThumbnail: null,
      }),
    );
    expect(item.thumbnailUrl).toBeNull();
    expect(item.displayUrl).toContain("attachment");
    expect(item.displayUrl).toContain("route.gpx");
  });

  it("strips quotes from the download filename", async () => {
    const item = await toMediaItem(
      imageRow({
        mediaType: "application/gpx+xml",
        filename: 'ro"ute".gpx',
        s3KeyThumbnail: null,
      }),
    );
    expect(item.displayUrl).not.toContain('ro"ute"');
    expect(item.displayUrl).toContain("route.gpx");
  });

  // Mutation: send the name as it is, and S3 answers a download of any file
  // named outside ISO-8859-1 with a 400; drop the surrogate strip, and one
  // broken name makes the whole plan or place throw.
  it("names a download outside ASCII in filename*, with a plain fallback", async () => {
    const disposition = (url: string) =>
      JSON.parse(url.slice("signed:".length)).ResponseContentDisposition;
    const url = await presignGet("k", {
      downloadFilename: "Été – (notes)\ud800.pdf",
    });
    expect(disposition(url)).toBe(
      "attachment; filename=\"_t_ _ (notes)_.pdf\"; filename*=UTF-8''%C3%89t%C3%A9%20%E2%80%93%20%28notes%29_.pdf",
    );
  });
});

describe("mediaItemsByLinkedId", () => {
  it("groups DTOs by their linkedId", async () => {
    signedMock.mockClear();
    const rows = [
      imageRow({ id: "a", linkedId: "trip-1" }),
      imageRow({ id: "b", linkedId: "trip-1" }),
      imageRow({ id: "c", linkedId: "trip-2" }),
    ];
    const grouped = await mediaItemsByLinkedId(rows);
    expect(grouped.get("trip-1")?.map((i) => i.id)).toEqual(["a", "b"]);
    expect(grouped.get("trip-2")?.map((i) => i.id)).toEqual(["c"]);
  });
});

describe("standalone files", () => {
  it("carries origin and stats through to the DTO", async () => {
    const item = await toMediaItem(
      imageRow({
        id: "t1",
        linkedType: "none",
        linkedId: null,
        mediaType: "application/gpx+xml",
        filename: "wollangambe.gpx",
        s3KeyThumbnail: null,
        origin: "track",
        metadata: {
          bbox: [150, -34, 150.5, -33.5],
          distanceM: 4200,
          durationMs: 7_200_000,
          elevationGainM: 310,
          elevationLossM: 290,
          pointCount: 5400,
          startedAt: "2026-09-01T00:10:00.000Z",
          endedAt: "2026-09-01T02:10:00.000Z",
        },
      }),
    );
    expect(item.linkedType).toBe("none");
    expect(item.linkedId).toBeNull();
    expect(item.origin).toBe("track");
    expect(item.metadata.distanceM).toBe(4200);
  });

  it("degrades a malformed stats blob to {} rather than failing the read", async () => {
    const item = await toMediaItem(
      imageRow({ origin: "import", metadata: { bbox: "somewhere" } }),
    );
    expect(item.metadata).toEqual({});
  });

  it("is skipped by linkedId grouping — it is nobody's attachment", async () => {
    const grouped = await mediaItemsByLinkedId([
      imageRow({ id: "a", linkedId: "place-1" }),
      imageRow({
        id: "b",
        linkedType: "none",
        linkedId: null,
        origin: "import",
      }),
    ]);
    expect([...grouped.keys()]).toEqual(["place-1"]);
    expect(grouped.get("place-1")).toHaveLength(1);
  });
});
describe("visibleSourceMediaId", () => {
  // Mutation: return row.sourceMediaId unconditionally, and a place's file
  // (which reaches its sharees) would carry the link.
  it("shows the link on a trip's file only", () => {
    expect(
      visibleSourceMediaId({ linkedType: "tripLog", sourceMediaId: "rec" }),
    ).toBe("rec");
    expect(
      visibleSourceMediaId({ linkedType: "place", sourceMediaId: "rec" }),
    ).toBeNull();
    expect(
      visibleSourceMediaId({ linkedType: "none", sourceMediaId: "rec" }),
    ).toBeNull();
  });
});
