import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEDIA_SIZE_CAPS } from "@logjam/shared";

import { uploadMedia } from "./placeUtils";
import { uploadPlanFile } from "./plansApi";

vi.mock("./auth/oidc", () => ({ loadSession: vi.fn() }));

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
// Start, a comment segment holding "SECRET", a one-byte scan, end.
const PHOTO = Uint8Array.from([
  ...[0xff, 0xd8, 0xff, 0xfe, 0, 8, ...ascii("SECRET")],
  ...[0xff, 0xda, 0, 2, 7, 0xff, 0xd9],
]);
const STRIPPED = [0xff, 0xd8, 0xff, 0xda, 0, 2, 7, 0xff, 0xd9];

const puts: Blob[] = [];
const putHeaders: Record<string, string>[] = [];
const sent: { sizeBytes?: number; contentHash?: string }[] = [];
class FakeXhr {
  upload = {};
  status = 200;
  onload?: () => void;
  onloadend?: () => void;
  headers: Record<string, string> = {};
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: Blob) {
    puts.push(body);
    putHeaders.push(this.headers);
    this.onload?.();
    this.onloadend?.();
  }
}

const upload = (bytes: Uint8Array<ArrayBuffer>, mediaType: string) =>
  uploadMedia({
    linkedType: "place",
    linkedId: "p",
    file: new File([bytes], "a"),
    mediaType,
    thumbnail: null,
  });

const uploadToPlan = (bytes: Uint8Array<ArrayBuffer>, mediaType: string) =>
  uploadPlanFile("p", { file: new File([bytes], "a"), mediaType });

describe.each([
  ["uploadMedia", upload],
  ["uploadPlanFile", uploadToPlan],
])("%s and a photo's embedded metadata", (_name, upload) => {
  beforeEach(() => {
    puts.length = 0;
    sent.length = 0;
    // Fake auth, as `make dev` has it: CI has no session to load.
    vi.stubEnv("VITE_AUTH_MODE", "fake");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            mediaId: "m",
            displayUploadUrl: "u",
            thumbnailUploadUrl: null,
          }),
        );
      }),
    );
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Mutation: PUT params.file, or declare params.file.size.
  it("uploads the stripped photo and declares its size", async () => {
    await upload(PHOTO, "image/jpeg");
    expect([...new Uint8Array(await puts[0].arrayBuffer())]).toEqual(STRIPPED);
    expect(sent[0].sizeBytes).toBe(STRIPPED.length);
  });

  // Mutation: fall back to the original file when the strip throws.
  it("sends nothing for a photo it can't read", async () => {
    await expect(
      upload(Uint8Array.from(ascii("not a photo")), "image/jpeg"),
    ).rejects.toThrow("could not be parsed");
    expect(sent).toEqual([]);
    expect(puts).toEqual([]);
  });

  // Mutation: strip every category, and a track is refused.
  it("leaves a track file as it is", async () => {
    const track = Uint8Array.from(ascii("<gpx/>"));
    await upload(track, "application/gpx+xml");
    expect([...new Uint8Array(await puts[0].arrayBuffer())]).toEqual([
      ...track,
    ]);
  });
});

// A photo the account already stores is attached, not uploaded again.
describe("uploadMedia and a photo's hash", () => {
  const answer = (body: object) => {
    vi.stubEnv("VITE_AUTH_MODE", "fake");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify(body));
      }),
    );
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  };
  beforeEach(() => {
    puts.length = 0;
    putHeaders.length = 0;
    sent.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Mutation: hash params.file, whose metadata changes the hash, or leave the
  // header off the PUT, which S3 then refuses.
  it("sends the stripped photo's hash to presign and to S3", async () => {
    answer({
      mediaId: "m",
      displayUploadUrl: "u?X-Amz-SignedHeaders=host%3Bx-amz-checksum-sha256",
      thumbnailUploadUrl: null,
    });
    await upload(PHOTO, "image/jpeg");
    const digest = await crypto.subtle.digest(
      "SHA-256",
      Uint8Array.from(STRIPPED),
    );
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    expect(sent[0].contentHash).toBe(hash);
    expect(putHeaders[0]["x-amz-checksum-sha256"]).toBe(hash);
  });

  // Mutation: hash only the first piece, or only photos.
  it("sends a video's hash, read in pieces", async () => {
    answer({ mediaId: "m", displayUploadUrl: "u", thumbnailUploadUrl: null });
    const video = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
    await upload(video, "video/mp4");
    const digest = await crypto.subtle.digest("SHA-256", video);
    expect(sent[0].contentHash).toBe(
      btoa(String.fromCharCode(...new Uint8Array(digest))),
    );
  });

  // Mutation: drop the size check, and a file of gigabytes is read through
  // before presign gets to refuse it.
  it("reads nothing of a video over the limit", async () => {
    answer({ mediaId: "m", displayUploadUrl: "u", thumbnailUploadUrl: null });
    const file = new File(["a"], "a.mp4");
    Object.defineProperty(file, "size", { value: MEDIA_SIZE_CAPS.video + 1 });
    const slice = vi.spyOn(file, "slice").mockReturnValue(new Blob());
    await uploadMedia({
      linkedType: "place",
      linkedId: "p",
      file,
      mediaType: "video/mp4",
      thumbnail: null,
    });
    expect(slice).not.toHaveBeenCalled();
    expect(sent[0].sizeBytes).toBe(MEDIA_SIZE_CAPS.video + 1);
    expect(sent[0].contentHash).toBeUndefined();
  });

  // Mutation: drop the early return, and it uploads to `undefined`.
  it("uploads nothing when presign answers with the finished item", async () => {
    answer({ id: "m2", displayUrl: "d" });
    await expect(upload(PHOTO, "image/jpeg")).resolves.toMatchObject({
      id: "m2",
    });
    expect(puts).toEqual([]);
    expect(sent).toHaveLength(1);
  });
});
