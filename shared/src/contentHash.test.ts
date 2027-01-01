import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { contentHashOf, isContentHash } from "./contentHash.js";

// Mutation: write the digest in hex, and S3 refuses every photo upload.
it("writes a digest the way S3 reads one", () => {
  const digest = createHash("sha256").update("photo").digest();
  const hash = contentHashOf(new Uint8Array(digest).buffer);
  expect(hash).toBe(digest.toString("base64"));
  expect(isContentHash(hash)).toBe(true);
  expect(isContentHash(digest.toString("hex"))).toBe(false);
  expect(isContentHash(undefined)).toBe(false);
});
