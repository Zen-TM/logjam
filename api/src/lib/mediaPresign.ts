import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3 } from "../services/awsClients";
import { getEnv } from "./env";
import {
  isMediaOrigin,
  mediaCategory,
  PDF_MIME_TYPE,
  readMediaMetadata,
  type MediaItem,
  type MediaLinkedType,
} from "@logjam/shared";

const MEDIA_BUCKET = getEnv().S3_BUCKET_MEDIA ?? "";

// Presigned GET URLs are bearer tokens: a leaked link works until it expires.
// Kept short-lived, only ever handed to authenticated owner/share-checked
// callers, and never logged or persisted. See root AGENTS.md privacy rules.
export const MEDIA_PRESIGN_TTL_SECONDS = 3600; // 1 hour

// Subset of the Prisma Media row needed to build a client DTO.
export type MediaRow = {
  id: string;
  linkedType: string;
  linkedId: string | null;
  mediaType: string;
  filename: string;
  fileSizeBytes: bigint;
  createdAt: Date;
  updatedAt: Date;
  s3KeyDisplay: string;
  s3KeyThumbnail: string | null;
  color: string | null;
  origin: string | null;
  displayName: string | null;
  metadata: unknown;
  sourceMediaId: string | null;
};

/**
 * The link a trip copy keeps to its recording. Only a trip's attachment ever
 * has one, and trip media are owner-only; the check keeps it that way if a
 * place's media row ever carried one, since a place's media reaches sharees.
 */
export function visibleSourceMediaId(row: {
  linkedType: string;
  sourceMediaId: string | null;
}): string | null {
  return row.linkedType === "tripLog" ? row.sourceMediaId : null;
}

/**
 * A forced download under `filename`. S3 refuses a header outside ISO-8859-1,
 * so the plain name is ASCII and the real one goes in RFC 5987's `filename*`,
 * which every supported browser prefers.
 */
function attachmentHeader(filename: string): string {
  // Strip quotes (close the filename token) and control chars incl. CR/LF.
  // No proven injection path: this value is a SIGNED query param on a
  // presigned URL (the AWS SDK url-encodes it, so raw CR/LF become %0D%0A
  // and S3 — not this API — emits the eventual header). The control-char
  // strip is belt-and-braces hardening, not a fix for a reachable bug.
  const clean = filename.replace(/["\x00-\x1f]/g, "");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  if (ascii === clean) return `attachment; filename="${clean}"`;
  // A lone surrogate would make encodeURIComponent throw.
  const encoded = encodeURIComponent(
    clean.replace(/\p{Surrogate}/gu, "_"),
  ).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function presignGet(
  key: string,
  opts?: { downloadFilename?: string; contentType?: string },
): Promise<string> {
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: MEDIA_BUCKET,
      Key: key,
      ...(opts?.downloadFilename && {
        ResponseContentDisposition: attachmentHeader(opts.downloadFilename),
      }),
      ...(opts?.contentType && { ResponseContentType: opts.contentType }),
    }),
    { expiresIn: MEDIA_PRESIGN_TTL_SECONDS },
  );
}

// Maps a Media row to the client DTO, minting fresh presigned URLs. Track files
// (no thumbnail) force a download with their original filename; images/videos
// load inline. So does a plan's PDF, which opens in a tab of its own: its type
// is ours, since the uploader's PUT may have stored it as a web page.
export async function toMediaItem(row: MediaRow): Promise<MediaItem> {
  const category = mediaCategory(row.mediaType);
  const displayUrl = await presignGet(
    row.s3KeyDisplay,
    category === "track"
      ? { downloadFilename: row.filename }
      : row.mediaType === PDF_MIME_TYPE
        ? { contentType: PDF_MIME_TYPE }
        : undefined,
  );
  const thumbnailUrl = row.s3KeyThumbnail
    ? await presignGet(row.s3KeyThumbnail)
    : null;
  return {
    id: row.id,
    linkedType: row.linkedType as MediaLinkedType,
    linkedId: row.linkedId,
    mediaType: row.mediaType,
    filename: row.filename,
    fileSizeBytes: Number(row.fileSizeBytes),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    displayUrl,
    thumbnailUrl,
    color: row.color,
    origin: isMediaOrigin(row.origin) ? row.origin : null,
    displayName: row.displayName,
    metadata: readMediaMetadata(row.origin, row.metadata),
    sourceMediaId: visibleSourceMediaId(row),
  };
}

export async function toMediaItems(rows: MediaRow[]): Promise<MediaItem[]> {
  return Promise.all(rows.map(toMediaItem));
}

// Presigns a batch of rows and groups the resulting DTOs by linkedId — used to
// attach per-trip media when reading a place or a list of trip logs. Rows with
// no parent (standalone files) belong to no group and are skipped; they reach
// the client through the delta pull and the Saved list, never as somebody's
// attachments.
export async function mediaItemsByLinkedId(
  rows: MediaRow[],
): Promise<Map<string, MediaItem[]>> {
  const items = await toMediaItems(rows);
  const grouped = new Map<string, MediaItem[]>();
  for (const item of items) {
    if (item.linkedId === null) continue;
    const list = grouped.get(item.linkedId) ?? [];
    list.push(item);
    grouped.set(item.linkedId, list);
  }
  return grouped;
}
