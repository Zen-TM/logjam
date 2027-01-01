// Bringing a shared place's PHOTOS AND FILES along when it is copied.
//
// Place-level media is what a sharee can already see (the hybrid share model:
// place-level `notes` and place-level `media` reach the recipient, per-trip
// media never does), so copying it grants nothing new — it just stops the copy
// being a strictly worse version of what the user was already looking at.
//
// WHY IT IS OPTIONAL, and why the default is ON. Unlike the place row and its
// route, media costs bytes: new S3 objects charged to the COPIER's 5 GiB
// storage quota. So the user gets a say, remembered in
// `uiPreferences.copyPlaceMedia`. The default is on because the two failure
// directions are not symmetric — not copying is SILENT (the photos are simply
// missing, and after a copy-and-remove the phone has dropped the cached blobs
// too), while copying too eagerly fails LOUDLY at the quota with a 507 the user
// can read and act on.
//
// THIS NEVER THROWS FOR QUOTA. The route preflights the quota before it creates
// anything (`assertHasStorageQuota`), so the ordinary over-quota case is a 507
// with no place created. What is left here is the RACE — a concurrent upload
// eating the headroom between the preflight and the charge — and by then the
// place exists and the user can see it. Failing the whole request at that point
// would report "copy failed" for a copy that happened. So the media is dropped,
// the objects are cleaned up, and the result says so for the client to report.
//
// PRIVACY: filenames and display names are user text that routinely name
// places. Nothing here logs them.
import { randomUUID } from "crypto";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import type { Prisma } from "@prisma/client";
import { TRACK_MIME_TYPES } from "@logjam/shared";

import prisma from "../services/prisma";
import { s3 } from "../services/awsClients";
import { getEnv } from "./env";
import { logger, safeErrorForLog } from "./logger";
import { mediaKeys } from "./mediaKeys";
import { deleteS3KeysBestEffort } from "./s3Cleanup";
import { getStorageUsage, incrementStorageUsed } from "./storageQuota";
import { planNotFound, touchPlanAsMember } from "./planAccess";

const MEDIA_BUCKET = getEnv().S3_BUCKET_MEDIA ?? "";

export type PlaceMediaCopyResult = {
  /** Media rows the copy now owns. */
  copied: number;
  /**
   * Media the copy did NOT get, for whatever reason. The caller states this to
   * the user — a count that goes unmentioned is the silent loss this whole
   * option exists to avoid.
   */
  skipped: number;
  /**
   * Set when the copier ran out of storage between the preflight and the
   * charge. The client says "your storage filled up" rather than the generic
   * couldn't-copy-that.
   */
  outOfSpace?: true;
};

/**
 * Place-level media on a place, and what copying it would cost in bytes.
 * Never a track file: a copy gets the place's routes (guard:
 * src/lib/copyPlaceMedia.unit.test.ts).
 */
export async function placeMediaToCopy(placeId: string) {
  const rows = await prisma.media.findMany({
    where: {
      linkedType: "place",
      linkedId: placeId,
      mediaType: { notIn: [...TRACK_MIME_TYPES] },
    },
    orderBy: { createdAt: "asc" },
  });
  // `fileSizeBytes` is display + thumbnail, as charged at confirm — so summing
  // it is exactly what the copy will add, with no second size convention.
  const totalBytes = rows.reduce((sum, row) => sum + row.fileSizeBytes, 0n);
  return { rows, totalBytes };
}

/**
 * Copy every place-level media item of `sourcePlaceId` onto `targetPlaceId`,
 * owned by `recipientId`.
 *
 * Objects first, rows second, and only the objects that actually landed are
 * charged or recorded: a row pointing at a key that failed to copy is a
 * thumbnail that 404s forever, which is worse than a missing photo.
 */
export async function copyPlaceMedia(args: {
  sourcePlaceId: string;
  targetPlaceId: string;
  /** Who is charged, and whose key prefix the objects get. */
  recipientId: string;
  /** Set when the target is a plan's place: the rows are the plan's. */
  planId?: string;
}): Promise<PlaceMediaCopyResult> {
  const { rows } = await placeMediaToCopy(args.sourcePlaceId);
  if (rows.length === 0) return { copied: 0, skipped: 0 };

  const landed: Prisma.MediaCreateManyInput[] = [];
  const landedKeys: string[] = [];
  let landedBytes = 0n;

  for (const row of rows) {
    const copy = await copyMediaObjects(row, args.recipientId);
    if (!copy) continue;
    landedKeys.push(...copy.keys);
    landedBytes += row.fileSizeBytes;
    landed.push({
      id: copy.mediaId,
      ...(args.planId
        ? {
            planId: args.planId,
            addedById: args.recipientId,
            chargedToId: args.recipientId,
          }
        : { ownerId: args.recipientId }),
      linkedType: "place",
      linkedId: args.targetPlaceId,
      s3KeyDisplay: copy.displayKey,
      s3KeyThumbnail: copy.thumbnailKey,
      mediaType: row.mediaType,
      filename: row.filename,
      fileSizeBytes: row.fileSizeBytes,
      // The same bytes, so adding the photo again finds this copy.
      contentHash: args.planId ? null : row.contentHash,
      // A place attachment carries no origin and no displayName (those belong
      // to standalone files).
      color: row.color,
      metadata: row.metadata as Prisma.InputJsonValue,
    });
  }

  if (landed.length === 0) return { copied: 0, skipped: rows.length };

  try {
    // The charge and the rows commit together, and the authoritative
    // over-quota check runs inside — the same shape POST /media/:id/confirm
    // uses, for the same reason: no crash window may leave the quota charged
    // with nothing to show for it.
    await prisma.$transaction(async (tx) => {
      if (args.planId) {
        await touchPlanAsMember(tx, args.planId, args.recipientId);
        // The place was made in an earlier transaction; a leader may have
        // removed it during the copy.
        const placeCount = await tx.place.count({
          where: { id: args.targetPlaceId, planId: args.planId },
        });
        if (placeCount === 0) throw planNotFound();
      }
      await incrementStorageUsed(args.recipientId, landedBytes, tx);
      const { used, quota } = await getStorageUsage(args.recipientId, tx);
      if (used > quota) throw new OutOfSpace();
      await tx.media.createMany({ data: landed });
    });
  } catch (err) {
    await deleteS3KeysBestEffort(MEDIA_BUCKET, landedKeys);
    if (err instanceof OutOfSpace) {
      return { copied: 0, skipped: rows.length, outOfSpace: true };
    }
    throw err;
  }

  return { copied: landed.length, skipped: rows.length - landed.length };
}

/**
 * Server-side copy of one media row's objects to fresh keys under
 * `recipientId`'s prefix. Null when a copy failed; whatever landed of it is
 * removed again. The one object copy that place copies and Plans share.
 */
export async function copyMediaObjects(
  row: {
    mediaType: string;
    s3KeyDisplay: string;
    s3KeyThumbnail: string | null;
  },
  recipientId: string,
): Promise<{
  mediaId: string;
  displayKey: string;
  thumbnailKey: string | null;
  keys: string[];
} | null> {
  const mediaId = randomUUID();
  const target = mediaKeys(recipientId, mediaId, row.mediaType);
  const pairs: [from: string, to: string][] = [
    [row.s3KeyDisplay, target.displayKey],
    ...(row.s3KeyThumbnail
      ? ([[row.s3KeyThumbnail, target.thumbnailKey]] as [string, string][])
      : []),
  ];
  const keys = pairs.map(([, to]) => to);
  try {
    for (const [from, to] of pairs) {
      await s3.send(
        new CopyObjectCommand({
          Bucket: MEDIA_BUCKET,
          // Same bucket, so this is a server-side copy: no download, no
          // egress charged to anyone, and the sharee's own egress allowance
          // is untouched.
          CopySource: `${MEDIA_BUCKET}/${encodeURIComponent(from).replace(/%2F/g, "/")}`,
          Key: to,
        }),
      );
    }
  } catch (err) {
    // Ids and counts only — never the filename.
    logger.warn(
      { mediaId, err: safeErrorForLog(err) },
      "place_copy_media_object_failed",
    );
    await deleteS3KeysBestEffort(MEDIA_BUCKET, keys);
    return null;
  }
  return {
    mediaId,
    displayKey: target.displayKey,
    thumbnailKey: row.s3KeyThumbnail ? target.thumbnailKey : null,
    keys,
  };
}

/** Internal rollback signal — never reaches a response. */
class OutOfSpace extends Error {}
