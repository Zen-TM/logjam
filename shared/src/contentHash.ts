// The name a stored photo or video goes by inside one account: SHA-256 of the
// bytes that upload (a photo's after stripPhotoMetadata) in base64, the form S3
// checks an upload against. Both clients send it at presign so a file the
// account already has is attached again rather than uploaded again.

/** Signed into the URL a presign answers a hash with, so S3 refuses bytes that
 *  don't match. */
export const CONTENT_HASH_HEADER = "x-amz-checksum-sha256";

/**
 * What a PUT to `url` sends beside its Content-Type. Nothing unless the URL
 * signed the hash: an API older than the hash signs none, and S3 refuses a
 * header the URL didn't sign, which would fail every upload.
 */
export const contentHashHeaders = (
  url: string,
  contentHash: string | undefined,
): Record<string, string> =>
  contentHash && /[?&]X-Amz-SignedHeaders=[^&]*x-amz-checksum-sha256/.test(url)
    ? { [CONTENT_HASH_HEADER]: contentHash }
    : {};

export const contentHashOf = (sha256: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(sha256)));

export const isContentHash = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9+/]{43}=$/.test(value);
