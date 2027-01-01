// The name a stored photo goes by inside one account: SHA-256 of the bytes that
// upload, after stripPhotoMetadata, in base64, the form S3 checks an upload
// against. Both clients send it at presign so a photo the account already has is
// attached again rather than uploaded again.

/** Sent on the PUT of a photo whose hash went to presign. The URL signs it, so
 *  S3 refuses bytes that don't match. */
export const CONTENT_HASH_HEADER = "x-amz-checksum-sha256";

export const contentHashOf = (sha256: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(sha256)));

export const isContentHash = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9+/]{43}=$/.test(value);
