import { AppError, malformed } from "../middleware/errorHandler";
import {
  say,
  MEDIA_SIZE_CAPS,
  categoryHasThumbnail,
  type MediaCategory,
} from "@logjam/shared";

export interface ValidatedUploadSizes {
  sizeBytes: number;
  thumbnailSizeBytes: number | null;
}

function assertPositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw malformed(`${field} must be a positive integer`);
  }
  return value;
}

/** One declared upload size, at least a byte and no more than `cap`. */
export function validateUploadSize(sizeBytes: unknown, cap: number): number {
  const size = assertPositiveInteger(sizeBytes, "sizeBytes");
  if (size > cap) {
    const limitMb = Math.round(cap / 1024 / 1024);
    throw new AppError(
      413,
      say`That file is too big. The limit is ${limitMb} MB.`,
    );
  }
  return size;
}

/**
 * Validate the client-declared upload sizes for a presign request. Guard:
 * api/src/lib/mediaUploadValidation.unit.test.ts.
 * The declared sizes bound the presigned PUT via a signed Content-Length —
 * without them a client could upload arbitrarily large objects and never
 * confirm, orphaning off-quota bytes. Caps mirror the authoritative
 * confirm-time check against the real S3 object size.
 */
export function validateUploadSizes(
  category: MediaCategory,
  sizeBytes: unknown,
  thumbnailSizeBytes: unknown,
): ValidatedUploadSizes {
  const size = validateUploadSize(sizeBytes, MEDIA_SIZE_CAPS[category]);

  if (!categoryHasThumbnail(category)) {
    if (thumbnailSizeBytes !== undefined && thumbnailSizeBytes !== null) {
      throw malformed(`${category}s do not carry a thumbnail`);
    }
    return { sizeBytes: size, thumbnailSizeBytes: null };
  }

  const thumbCap = MEDIA_SIZE_CAPS.image;
  const thumbSize = assertPositiveInteger(
    thumbnailSizeBytes,
    "thumbnailSizeBytes",
  );
  if (thumbSize > thumbCap) {
    const limitMb = Math.round(thumbCap / 1024 / 1024);
    throw malformed(`Thumbnail exceeds the ${limitMb} MB limit`, 413);
  }
  return { sizeBytes: size, thumbnailSizeBytes: thumbSize };
}
