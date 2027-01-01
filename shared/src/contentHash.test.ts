import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  contentHashHeaders,
  contentHashOf,
  isContentHash,
} from "./contentHash.js";

// Mutation: send the header whenever there is a hash.
it("sends the hash to S3 only when the URL signed it", () => {
  const url = (signed: string) =>
    `https://s3.example/a?X-Amz-SignedHeaders=${signed}&x-id=PutObject`;
  const signs = url("content-length%3Bhost%3Bx-amz-checksum-sha256");
  expect(contentHashHeaders(signs, "h")).toEqual({
    "x-amz-checksum-sha256": "h",
  });
  expect(contentHashHeaders(url("content-length%3Bhost"), "h")).toEqual({});
  expect(contentHashHeaders(signs, undefined)).toEqual({});
});

// Mutation: write the digest in hex, and S3 refuses every photo upload.
it("writes a digest the way S3 reads one", () => {
  const digest = createHash("sha256").update("photo").digest();
  const hash = contentHashOf(new Uint8Array(digest).buffer);
  expect(hash).toBe(digest.toString("base64"));
  expect(isContentHash(hash)).toBe(true);
  expect(isContentHash(digest.toString("hex"))).toBe(false);
  expect(isContentHash(undefined)).toBe(false);
});
