import { Router, Response } from "express";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3 } from "../services/awsClients";
import { getParam } from "../lib/getParam";
import { resolveUser as getUser } from "../lib/resolveUser";
import {
  assertHasStorageQuota,
  incrementStorageUsed,
  decrementStorageUsed,
  getStorageUsage,
} from "../lib/storageQuota";
import { deleteOwnedMedia, lockAccount } from "../lib/deleteMedia";
import { deleteS3KeysBestEffort } from "../lib/s3Cleanup";
import { validateUploadSizes } from "../lib/mediaUploadValidation";
import { toMediaItem } from "../lib/mediaPresign";
import {
  MEDIA_BUCKET,
  UPLOAD_URL_TTL_SECONDS,
  uploadedObject,
} from "../lib/uploadedFile";
import { mediaKeys } from "../lib/mediaKeys";
import { exhaustedEgressOwnerIds } from "../lib/egressQuota";
import { requirePlaceOwnerAccess } from "../lib/placeAccess";
import { placeIdOfMedia, STANDALONE_LINK } from "../lib/mediaLink";
import {
  mediaDeleteTombstones,
  mediaUnlinkTombstones,
  writeTombstones,
} from "../lib/syncTombstones";
import {
  assertClientIdReplayable,
  parseClientSuppliedId,
} from "../lib/clientSuppliedId";
import {
  say,
  CONTENT_HASH_HEADER,
  isContentHash,
  mediaCategory,
  categoryHasThumbnail,
  isMediaOrigin,
  parseMediaMetadata,
  parseSourceMediaId,
  parseTrackClimb,
  MediaMetadataError,
  SourceMediaIdError,
  type MediaLinkedType,
  type MediaOrigin,
  pickNextTrackColor,
  parseRouteColor,
  MEDIA_SIZE_CAPS,
  MEDIA_DISPLAY_NAME_MAX,
  readMediaMetadata,
  parseRejectedFixes,
  REJECTED_FIXES_PER_ACCOUNT,
  REJECTED_FIXES_PER_BATCH,
  REJECTED_FIX_BATCHES_MAX,
  RejectedFixesError,
  type RejectedFixColumns,
  type StandaloneFile,
  MEDIA_EXTENSION_BY_MIME,
  type MediaCategory,
} from "@logjam/shared";

const router = Router();

const THUMBNAIL_MIME = "image/jpeg";

/**
 * The parent a file is being uploaded or moved to, validated as a pair.
 *
 * The two columns only make sense together — `"none"` with an id is a
 * standalone file that claims a parent, and a parent type with a null id is an
 * attachment attached to nothing. Both would pass a field-at-a-time check and
 * neither is a state anything downstream can read.
 *
 * `origin` is required on a standalone file: it is what puts the row in the
 * Saved list's Imports or Tracks category, and a row with neither a parent nor
 * an origin is invisible in every surface the user has.
 */
function parseLinkTarget(body: Record<string, unknown>): {
  linkedType: MediaLinkedType;
  linkedId: string | null;
  origin: MediaOrigin | null;
  sourceMediaId: string | null;
} {
  const { linkedType, linkedId, origin } = body;
  let sourceMediaId: string | null;
  try {
    sourceMediaId = parseSourceMediaId(body.sourceMediaId);
  } catch (err) {
    if (err instanceof SourceMediaIdError) throw malformed(err.message);
    throw err;
  }
  if (sourceMediaId !== null && linkedType !== "tripLog") {
    throw malformed("Only a trip's file can name a source recording");
  }
  if (
    linkedType !== "place" &&
    linkedType !== "tripLog" &&
    linkedType !== "none"
  ) {
    throw malformed("Invalid linkedType");
  }
  if (origin !== undefined && origin !== null && !isMediaOrigin(origin)) {
    throw malformed("Invalid origin");
  }
  const parsedOrigin = isMediaOrigin(origin) ? origin : null;
  if (linkedType === "none") {
    if (linkedId !== undefined && linkedId !== null) {
      throw malformed("A standalone file must not carry a linkedId");
    }
    if (parsedOrigin === null) {
      throw malformed("A standalone file requires an origin");
    }
    return { linkedType, linkedId: null, origin: parsedOrigin, sourceMediaId };
  }
  if (typeof linkedId !== "string" || !linkedId) {
    throw malformed("linkedId is required");
  }
  return { linkedType, linkedId, origin: parsedOrigin, sourceMediaId };
}

// Only the owner of the target place (or the place owning the trip log) may
// attach media — even on places shared with them. A standalone file's target
// is the caller themselves, so there is nothing to check.
async function assertOwnsTarget(
  userId: string,
  linkedType: string,
  linkedId: string | null,
) {
  if (linkedType === "none") return;
  if (linkedId === null) throw malformed("linkedId is required");
  if (linkedType === "place") {
    const place = await prisma.place.findUnique({
      where: { id: linkedId },
      select: { id: true, ownerId: true },
    });
    if (!place) throw new AppError(404, say`Couldn't find that place.`);
    // none → 404 (no existence oracle for places the caller can't see);
    // sharee → 403 (legitimately sees the place, just can't attach media).
    await requirePlaceOwnerAccess(
      userId,
      place,
      say`Only the owner can add files to this place.`,
    );
  } else if (linkedType === "tripLog") {
    const trip = await prisma.tripLog.findUnique({
      where: { id: linkedId },
      select: { userId: true },
    });
    // Trip logs are owner-private (no sharing): a non-owner gets the same 404 as
    // a missing trip so the status is not an existence oracle for trip-log IDs.
    if (!trip || trip.userId !== userId)
      throw new AppError(404, say`Couldn't find that trip.`);
  } else {
    throw malformed("Invalid linkedType");
  }
}

// A trip's copy may only name one of the caller's own recordings. A foreign
// id, a missing one and a non-recording all answer the same 400, so the status
// is no oracle for other people's media ids. Guards: "refuses another account's
// recording…" and "refuses a source on confirm…" in
// src/__tests__/tripTrackLink.test.ts.
async function assertOwnsSourceTrack(
  userId: string,
  sourceMediaId: string | null,
) {
  if (sourceMediaId === null) return;
  const source = await prisma.media.findUnique({
    where: { id: sourceMediaId },
    select: { ownerId: true, origin: true },
  });
  if (!source || source.ownerId !== userId || source.origin !== "track") {
    throw malformed("sourceMediaId must name one of your recorded tracks");
  }
}

// A place holds routes, never a track file: the file carries the times its
// owner was there, and a place's files reach its sharees. Guard:
// src/__tests__/placeTracks.test.ts.
function refuseFileOnPlace(linkedType: string, category: MediaCategory) {
  if (linkedType === "place" && category === "track") {
    throw routesNotFiles();
  }
}

const routesNotFiles = () =>
  new AppError(
    400,
    say`A place holds routes, not files. Add it to the place again to make a route from it.`,
  );

/**
 * A user-supplied label, or null. Capped like a trip title: an uncapped label
 * persists something the rename endpoint would then refuse, stranding the file
 * at a name its own edit screen cannot save.
 */
export function parseMediaDisplayName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw malformed("displayName must be a string");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MEDIA_DISPLAY_NAME_MAX) {
    throw new AppError(
      400,
      say`A file's name can be up to ${MEDIA_DISPLAY_NAME_MAX} characters.`,
    );
  }
  return trimmed;
}

/** The body fields of a replacement climb: sent together or not at all. */
const CLIMB_FIELDS = ["elevationGainM", "elevationLossM", "elevationSource"];

/** parseTrackClimb, with its shape complaint turned into a 400. */
function parseTrackClimbOr400(body: Record<string, unknown>) {
  try {
    return parseTrackClimb(body);
  } catch (err) {
    if (err instanceof MediaMetadataError) throw malformed(err.message);
    throw err;
  }
}

/** parseMediaMetadata, with its shape complaint turned into a 400. The message
 * names the offending FIELD and never its value — metadata holds coordinates. */
export function parseMediaMetadataOr400(
  origin: MediaOrigin | null,
  value: unknown,
) {
  try {
    return parseMediaMetadata(origin, value);
  } catch (err) {
    if (err instanceof MediaMetadataError) throw malformed(err.message);
    throw err;
  }
}

/** Validates the file's type and name together and hands both back narrowed —
 * callers need the strings, and re-asserting them at each use is how one site
 * ends up trusting an unvalidated one. */
export function validateMediaType(
  rawMediaType: unknown,
  rawFilename: unknown,
): { category: MediaCategory; mediaType: string; filename: string } {
  if (
    typeof rawMediaType !== "string" ||
    typeof rawFilename !== "string" ||
    !rawFilename.trim()
  ) {
    throw malformed("filename and mediaType are required");
  }
  const mediaType = rawMediaType;
  const filename = rawFilename;
  const category = mediaCategory(mediaType);
  if (!category)
    throw new AppError(400, say`Logjam can't take that kind of file.`);
  // Clients report inconsistent MIME types for GPX/KML/GeoJSON, so require a
  // matching extension to pin down the format.
  if (category === "track") {
    const ext = filename.split(".").pop()?.toLowerCase();
    const expected = MEDIA_EXTENSION_BY_MIME[mediaType];
    if (ext !== expected)
      throw malformed(`Track file must have a .${expected} extension`);
  }
  return { category, mediaType, filename };
}

/** Optional: an older client, or one uploading a track, sends none. */
function parseContentHash(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isContentHash(value))
    throw malformed("contentHash must be a base64 SHA-256");
  return value;
}

/**
 * A second row on a photo or video this account already stores, or null if it has none.
 * Only ever the caller's own: a match across accounts would tell one user what
 * another has. Guard: __tests__/sharedPhotos.test.ts ("never matches another
 * account's photo").
 */
function attachStoredFile(
  ownerId: string,
  row: {
    id: string;
    linkedType: string;
    linkedId: string | null;
    mediaType: string;
    filename: string;
    contentHash: string;
  },
) {
  return prisma.$transaction(async (tx) => {
    // The file's last row can't go while this adds one. Guard:
    // __tests__/sharedPhotos.test.ts ("never points at a file a delete took").
    await lockAccount(tx, ownerId);
    // A presign sent twice at once: the first one's row is the answer.
    const mine = await tx.media.findFirst({ where: { id: row.id, ownerId } });
    if (mine) return mine;
    const stored = await tx.media.findFirst({
      where: {
        ownerId,
        contentHash: row.contentHash,
        mediaType: row.mediaType,
      },
    });
    if (!stored) return null;
    return tx.media.create({
      data: {
        ...row,
        ownerId,
        s3KeyDisplay: stored.s3KeyDisplay,
        s3KeyThumbnail: stored.s3KeyThumbnail,
        fileSizeBytes: stored.fileSizeBytes,
      },
    });
  });
}

// POST /media/presign — validate ownership + type, return presigned PUT URL(s).
// The row is created once the upload is confirmed, or here when the account
// already stores the photo or video and nothing needs uploading.
router.post(
  "/presign",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { sizeBytes, thumbnailSizeBytes } = body;
    const { linkedType, linkedId, origin, sourceMediaId } =
      parseLinkTarget(body);
    const { category, mediaType, filename } = validateMediaType(
      body.mediaType,
      body.filename,
    );
    // Shape-checked here as well as at confirm so a bad stats object costs a
    // 400 rather than a wasted upload of the blob it describes.
    parseMediaMetadataOr400(origin, body.metadata);
    // Declared sizes bound the presigned PUTs: they are signed into
    // Content-Length below, so S3 rejects uploads that exceed the declaration.
    const sizes = validateUploadSizes(category, sizeBytes, thumbnailSizeBytes);
    await assertOwnsTarget(user.id, linkedType, linkedId);
    // Optional client-minted mediaId. A client id whose row
    // already exists means the whole three-phase flow already completed —
    // return the existing item (200), never fresh upload URLs. Foreign id →
    // 404 (anti-oracle; see lib/clientSuppliedId.ts).
    //
    // BEFORE the quota check, as in confirm below: a client replays presign
    // when the reply to its confirm was lost, and by then its own file is what
    // fills the quota. A replay is also answered for a file since moved off a
    // place, where a fresh one would be refused.
    const clientMediaId = parseClientSuppliedId(
      (req.body ?? {}).mediaId,
      "mediaId",
    );
    if (clientMediaId) {
      const existing = await prisma.media.findUnique({
        where: { id: clientMediaId },
      });
      if (existing) {
        assertClientIdReplayable(
          existing.ownerId,
          user.id,
          say`Couldn't find that file.`,
        );
        res.status(200).json(await toMediaItem(existing));
        return;
      }
    }
    // After the replay above: a copy that already exists is returned even if
    // its recording has since been deleted (guard: "answers a replay…" in
    // tripTrackLink.test.ts).
    await assertOwnsSourceTrack(user.id, sourceMediaId);
    refuseFileOnPlace(linkedType, category);
    // Before the quota check: what the account already stores costs nothing.
    // Answered like a replay, so a client treats both as already uploaded.
    const contentHash = parseContentHash(body.contentHash);
    if (contentHash && category !== "track" && linkedType !== "none") {
      const again = await attachStoredFile(user.id, {
        id: clientMediaId ?? randomUUID(),
        linkedType,
        linkedId,
        mediaType,
        filename,
        contentHash,
      });
      if (again) {
        res.status(200).json(await toMediaItem(again));
        return;
      }
    }
    // Headroom pre-check including the declared upload; the authoritative
    // quota charge still happens on confirm against the real S3 size.
    await assertHasStorageQuota(
      user.id,
      BigInt(sizes.sizeBytes + (sizes.thumbnailSizeBytes ?? 0)),
    );

    const mediaId = clientMediaId ?? randomUUID();
    const { displayKey, thumbnailKey } = mediaKeys(user.id, mediaId, mediaType);

    const displayUploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({
        Bucket: MEDIA_BUCKET,
        Key: displayKey,
        ContentType: mediaType,
        ContentLength: sizes.sizeBytes,
        ...(contentHash && { ChecksumSHA256: contentHash }),
      }),
      {
        expiresIn: UPLOAD_URL_TTL_SECONDS,
        // A signed header, not a query parameter: S3 checks the bytes against
        // the header, and only a hash it checked is stored (at confirm).
        unhoistableHeaders: new Set([CONTENT_HASH_HEADER]),
      },
    );

    let thumbnailUploadUrl: string | null = null;
    if (categoryHasThumbnail(category)) {
      thumbnailUploadUrl = await getSignedUrl(
        s3,
        new PutObjectCommand({
          Bucket: MEDIA_BUCKET,
          Key: thumbnailKey,
          ContentType: THUMBNAIL_MIME,
          ContentLength: sizes.thumbnailSizeBytes!,
        }),
        { expiresIn: UPLOAD_URL_TTL_SECONDS },
      );
    }

    res.status(201).json({ mediaId, displayUploadUrl, thumbnailUploadUrl });
  },
);

// POST /media/:mediaId/confirm — verify the upload landed in S3, charge the
// authoritative size against the user's quota, then create the DB row.
router.post(
  "/:mediaId/confirm",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const mediaId = getParam(req.params.mediaId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { linkedType, linkedId, origin, sourceMediaId } =
      parseLinkTarget(body);
    const metadata = parseMediaMetadataOr400(origin, body.metadata);
    const { category, mediaType, filename } = validateMediaType(
      body.mediaType,
      body.filename,
    );
    await assertOwnsTarget(user.id, linkedType, linkedId);

    // Idempotent confirm: if the row already exists, this confirm
    // already succeeded — return it (handled below) before any refusal
    // so a retried confirm of the same row is a no-op, without re-charging quota (client retries / double-clicks are benign).
    // A foreign-owned row is 404, not 403: with client-minted presign ids
    // a probed foreign mediaId is reachable here, and 403 would
    // confirm it exists (the anti-oracle rule).
    const existing = await prisma.media.findUnique({ where: { id: mediaId } });
    if (existing) {
      if (existing.ownerId !== user.id)
        throw new AppError(404, say`Couldn't find that file.`);
      res.status(200).json(await toMediaItem(existing));
      return;
    }

    // Authoritative: presign may not have carried the source at all. After the
    // replay above, for the reason given at presign.
    await assertOwnsSourceTrack(user.id, sourceMediaId);
    refuseFileOnPlace(linkedType, category);
    // Before the transaction, so a bad name is a 400 with the blobs left for
    // the client's retry.
    const displayName = parseMediaDisplayName(body.displayName);

    const { displayKey, thumbnailKey } = mediaKeys(user.id, mediaId, mediaType);
    const expectThumb = categoryHasThumbnail(category);

    // Authoritative size from S3 — never trust the client's declared size.
    const { bytes: displayBytes, contentHash } = await uploadedObject(
      displayKey,
      MEDIA_SIZE_CAPS[category],
      [displayKey, thumbnailKey],
    );

    let thumbnailBytes = 0;
    if (expectThumb) {
      try {
        const head = await s3.send(
          new HeadObjectCommand({ Bucket: MEDIA_BUCKET, Key: thumbnailKey }),
        );
        thumbnailBytes = head.ContentLength ?? 0;
      } catch {
        await deleteS3KeysBestEffort(MEDIA_BUCKET, [displayKey]);
        throw malformed("Thumbnail has not been uploaded yet");
      }
    }

    const totalBytes = BigInt(displayBytes + thumbnailBytes);

    // One interactive transaction: the quota charge,
    // the over-quota check and the row creation commit — or roll back —
    // together. No crash window can leave the quota charged without a row,
    // and an over-quota throw undoes the charge without a manual decrement.
    let media;
    try {
      media = await prisma.$transaction(async (tx) => {
        await incrementStorageUsed(user.id, totalBytes, tx);
        const { used, quota } = await getStorageUsage(user.id, tx);
        if (used > quota) {
          throw new AppError(
            507,
            say`Your storage is full. Delete something to make room.`,
            {
              used: used.toString(),
              quota: quota.toString(),
            },
          );
        }

        let assignedColor: string | null = null;
        if (category === "track") {
          const existingTracks = await tx.media.findMany({
            where: {
              OR: [{ ownerId: user.id }, ...(linkedId ? [{ linkedId }] : [])],
              color: { not: null },
            },
            select: { color: true },
          });
          // The phone's own pick wins when it is a palette colour: the line
          // is already drawn in it, and recolouring at upload is the flicker
          // this avoids. Anything else falls back to the next unused colour.
          assignedColor =
            parseRouteColor(body.color) ??
            pickNextTrackColor(existingTracks.map((t) => t.color));
        }

        return tx.media.create({
          data: {
            id: mediaId,
            ownerId: user.id,
            linkedType,
            linkedId,
            origin,
            sourceMediaId,
            displayName,
            metadata,
            s3KeyDisplay: displayKey,
            s3KeyThumbnail: expectThumb ? thumbnailKey : null,
            mediaType,
            filename,
            fileSizeBytes: totalBytes,
            contentHash: category === "track" ? null : contentHash,
            // Tracks get a deterministic next colour avoiding collisions;
            // image/video media carry none.
            color: assignedColor,
          },
        });
      });
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 507) {
        // Transaction rolled back (charge undone); remove the uploaded
        // objects best-effort so the 507 is not masked by a cleanup failure.
        // Unless a row already holds them: a concurrent confirm of the same
        // upload won, and its photo must stay. Guard: __tests__/media.test.ts
        // ("keeps the file when racing confirms of one upload fail the quota").
        const kept = await prisma.media.findUnique({
          where: { id: mediaId },
          select: { id: true },
        });
        if (!kept) {
          await deleteS3KeysBestEffort(
            MEDIA_BUCKET,
            expectThumb ? [displayKey, thumbnailKey] : [displayKey],
          );
        }
        throw err;
      }
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // A concurrent duplicate confirm won the race: this transaction
        // rolled back (nothing double-charged) — return the winner's row.
        const winner = await prisma.media.findUnique({
          where: { id: mediaId },
        });
        if (winner && winner.ownerId === user.id) {
          res.status(200).json(await toMediaItem(winner));
          return;
        }
      }
      throw err;
    }

    res.status(201).json(await toMediaItem(media));
  },
);

// POST /media/download-urls — batch presigned GET URLs for the mobile blob
// cache (delta media rows carry metadata only). Authorization
// per id: owner, or sharee of the place a place-linked row is attached to.
// Rows the caller can't see are OMITTED, never erred — the response must not
// confirm foreign ids (anti-oracle; deliberately supersedes the attach-403
// pattern rather than copying it).
const DOWNLOAD_URLS_MAX_IDS = 100;

router.post(
  "/download-urls",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const { ids } = (req.body ?? {}) as { ids?: unknown };
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.some((id) => typeof id !== "string")
    ) {
      throw malformed("ids array is required");
    }
    if (ids.length > DOWNLOAD_URLS_MAX_IDS) {
      throw malformed(`At most ${DOWNLOAD_URLS_MAX_IDS} ids per request`, 413);
    }

    const rows = await prisma.media.findMany({
      where: { id: { in: ids as string[] } },
    });
    // Visibility set derived from the caller's own shares — one query, no
    // per-id role lookups.
    const candidatePlaceIds = Array.from(
      new Set(
        rows
          .filter((m) => m.ownerId !== user.id)
          .map(placeIdOfMedia)
          .filter((placeId): placeId is string => placeId !== null),
      ),
    );
    const sharedPlaceIds = new Set(
      candidatePlaceIds.length > 0
        ? (
            await prisma.placeShare.findMany({
              where: {
                sharedWithId: user.id,
                placeId: { in: candidatePlaceIds },
              },
              select: { placeId: true },
            })
          ).map((s) => s.placeId)
        : [],
    );
    const visible = rows.filter((m): m is typeof m & { ownerId: string } => {
      if (m.ownerId === user.id) return true;
      // A plan's file (null owner) is nobody's, so never served here.
      if (m.ownerId === null) return false;
      const placeId = placeIdOfMedia(m);
      return placeId !== null && sharedPlaceIds.has(placeId);
    });

    // Monthly egress cap. This is the bulk media pull (the mobile blob cache
    // asks for up to 100 blobs at a time), so it is where a download loop would
    // actually live — the inline presigns on place/trip reads are small and
    // interactive and are deliberately left ungated.
    //
    // Charged to the media's OWNER, so rows belonging to an exhausted owner are
    // dropped. Omitting rather than erroring matches this endpoint's existing
    // contract, which already omits rows the caller may not see.
    const exhausted = await exhaustedEgressOwnerIds(
      Array.from(new Set(visible.map((m) => m.ownerId))),
    );
    const servable = visible.filter((m) => !exhausted.has(m.ownerId));

    const items = await Promise.all(
      servable.map(async (row) => {
        const item = await toMediaItem(row);
        return {
          id: item.id,
          displayUrl: item.displayUrl,
          thumbnailUrl: item.thumbnailUrl,
        };
      }),
    );
    res.json({ items });
  },
);

// DELETE /media/:id — remove a single media item (owner only). Bulk/cascade
// deletes on place/trip/account live in their respective routes.
// GET /media/standalone — the caller's own imports and recorded tracks.
//
// For Logjam Web, which is not delta-synced and so has no other way to see a
// file that hangs off no place. Metadata only: presigning every row would put
// the whole list through the egress meter on page load, whether or not anything
// was opened. Content comes from POST /media/download-urls, which is gated.
//
// Owner-scoped by construction — a standalone file is visible to nobody else,
// and one LINKED to a place is reported here for its owner only (a sharee
// sees it as that place's way, through the place).
router.get(
  "/standalone",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const rows = await prisma.media.findMany({
      where: { ownerId: user.id, origin: { not: null } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });
    // The recordings a trip has been logged from: one query bounded by the
    // account's trip files, however many recordings it has.
    const withTrip = new Set(
      (
        await prisma.media.findMany({
          where: {
            ownerId: user.id,
            linkedType: "tripLog",
            sourceMediaId: { not: null },
          },
          select: { sourceMediaId: true },
        })
      ).map((copy) => copy.sourceMediaId),
    );
    const files: StandaloneFile[] = rows.flatMap((row) => {
      if (!isMediaOrigin(row.origin)) return [];
      return [
        {
          id: row.id,
          mediaType: row.mediaType,
          filename: row.filename,
          displayName: row.displayName,
          fileSizeBytes: Number(row.fileSizeBytes),
          color: row.color,
          origin: row.origin,
          metadata: readMediaMetadata(row.origin, row.metadata),
          linkedPlaceId: placeIdOfMedia(row),
          hasTrip: withTrip.has(row.id),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      ];
    });
    res.json(files);
  },
);

// PATCH /media/:id — rename or recolour a standalone file, or replace a
// recorded track's climb.
//
// The label and the colour have to sync or they diverge per device.
// Only `displayName`,
// `color` and a track's climb are editable: the filename is what the download
// is called and what pins the track format, and nothing about the bytes can
// change once they are confirmed. `color` is limited to the shared palette
// (parseRouteColor).
//
// The climb (`elevationGainM`, `elevationLossM`, `elevationSource`, all three
// or none, with `elevationMethod` from a client that has one) is the one part of a track's stats that can improve after the
// recording: the phone that holds the line reads it again when a finer DEM
// can answer. Every other stat on the row is the recorder's and stays.
router.patch(
  "/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const id = getParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const hasClimb = CLIMB_FIELDS.some((field) => field in body);
    if (!("displayName" in body) && !("color" in body) && !hasClimb) {
      throw malformed("displayName, color or a climb is required");
    }
    const data: {
      displayName?: string | null;
      color?: string;
      metadata?: Prisma.InputJsonValue;
    } = {};
    const climb = hasClimb ? parseTrackClimbOr400(body) : null;
    if ("displayName" in body) {
      data.displayName = parseMediaDisplayName(body.displayName);
    }
    if ("color" in body) {
      const color = parseRouteColor(body.color);
      if (color === null) throw malformed("color must be a palette colour");
      data.color = color;
    }

    // Owner-scoped; a foreign id gets the same 404 a missing one gets (the
    // anti-oracle this file's other handlers argue).
    const media = await prisma.media.findFirst({
      where: { id, ownerId: user.id },
    });
    if (!media) throw new AppError(404, say`Couldn't find that file.`);
    if (media.origin === null) {
      throw malformed("Only an import or a recorded track can be edited");
    }

    if (climb) {
      if (media.origin !== "track") {
        throw malformed("Only a recorded track has a climb");
      }
      // A client that names no method summed the climb the old way, so the
      // replaced climb's method must not stay beside its figures.
      const { elevationMethod: _replaced, ...stats } = readMediaMetadata(
        media.origin,
        media.metadata,
      );
      data.metadata = { ...stats, ...climb };
    }

    const updated = await prisma.media.update({
      where: { id },
      data,
    });
    res.json(await toMediaItem(updated));
  },
);

// PUT /media/:id/rejected-fixes/:batch — keep the GPS fixes a recording's
// filter refused, one batch at a time; sending a batch again replaces it.
// Nothing here answers with them: the owner's data export is the way back
// (guard: src/__tests__/rejectedFixes.test.ts).
router.put(
  "/:id/rejected-fixes/:batch",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const mediaId = getParam(req.params.id);
    const batch = Number(getParam(req.params.batch));
    if (
      !Number.isInteger(batch) ||
      batch < 0 ||
      batch >= REJECTED_FIX_BATCHES_MAX
    ) {
      throw malformed("batch is out of range");
    }
    let fixes: RejectedFixColumns;
    try {
      fixes = parseRejectedFixes(
        (req.body as { fixes?: unknown } | undefined)?.fixes,
      );
    } catch (err) {
      if (err instanceof RejectedFixesError) throw malformed(err.message);
      throw err;
    }
    const count = fixes.reason.length;
    if (count > REJECTED_FIXES_PER_BATCH) {
      throw malformed("Too many fixes in one batch", 413);
    }
    // The owner's own recording; anything else is the 404 a missing id gets.
    const media = await prisma.media.findFirst({
      where: { id: mediaId, ownerId: user.id, origin: "track" },
      select: { id: true },
    });
    if (!media) throw new AppError(404, say`Couldn't find that file.`);
    await prisma.trackRejectedFixes.upsert({
      where: { mediaId_batch: { mediaId, batch } },
      create: { mediaId, batch, count, fixes },
      update: { count, fixes },
    });
    // Over the account's cap, its oldest recordings lose theirs: never a
    // refusal, which would keep last year's and drop today's.
    await prisma.$executeRaw`
      DELETE FROM track_rejected_fixes WHERE (media_id, batch) IN (
        SELECT media_id, batch FROM (
          SELECT f.media_id, f.batch, SUM(f.count) OVER (
            ORDER BY m.created_at DESC, f.media_id, f.batch
          ) AS kept
          FROM track_rejected_fixes f JOIN media m ON m.id = f.media_id
          WHERE m.owner_id = ${user.id}
        ) ranked WHERE kept > ${REJECTED_FIXES_PER_ACCOUNT}
      )`;
    res.status(204).send();
  },
);

// PATCH /media/:id/link — take a standalone file off a place.
//
// Nothing is put ON a place: it holds routes (`refuseFileOnPlace`). The route
// stays for the link a shipped build has queued, which is refused, and for its
// unlink.
router.patch(
  "/:id/link",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const id = getParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;

    const { linkedType, linkedId } = body;
    if (linkedType !== "place" && linkedType !== "none") {
      throw malformed('linkedType must be "place" or "none"');
    }
    if (linkedType === "none" && linkedId !== undefined && linkedId !== null) {
      throw malformed("Unlinking must not carry a linkedId");
    }

    // Owner-scoped lookup, and a foreign id gets the SAME 404 a missing one
    // gets — a sharee sees place-level media ids in a shared place payload,
    // so a 403 here would confirm which of them are real (the anti-oracle this
    // file's DELETE and presign already argue).
    const media = await prisma.media.findFirst({
      where: { id, ownerId: user.id },
    });
    if (!media) throw new AppError(404, say`Couldn't find that file.`);
    if (media.origin === null) {
      throw malformed("Only an import or a recorded track can be linked");
    }
    if (linkedType === "place") throw routesNotFiles();

    // Whoever could see this file through its place must be told to forget it,
    // in the same transaction as the move (the tombstone rule).
    const losingPlaceId = placeIdOfMedia(media);
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.media.update({
        where: { id },
        data: STANDALONE_LINK,
      });
      if (losingPlaceId !== null) {
        const sharees = await tx.placeShare.findMany({
          where: { placeId: losingPlaceId },
          select: { sharedWithId: true },
        });
        await writeTombstones(
          tx,
          mediaUnlinkTombstones({
            mediaId: id,
            shareeIds: sharees.map((share) => share.sharedWithId),
          }),
        );
      }
      return row;
    });
    res.json(await toMediaItem(updated));
  },
);

router.delete(
  "/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await getUser(req.user!.sub);
    const id = getParam(req.params.id);
    // Owner-scoped: a foreign media id gets the SAME 404 a non-existent one
    // gets. A sharee sees place-level media ids in a shared place payload,
    // so a 403 here would confirm which of them are real —
    // the presign path in this same file already argues exactly that.
    const media = await prisma.media.findFirst({
      where: { id, ownerId: user.id },
    });
    if (!media) throw new AppError(404, say`Couldn't find that file.`);

    // The rows, the quota and the tombstones commit together; the file goes
    // after, and only when no other place or trip holds it.
    const freedKeys = await prisma.$transaction(async (tx) => {
      // Place-level media is visible to the place's sharees (hybrid model),
      // so they must be told to forget it too. Trip media is owner-private —
      // no fan-out (sync tombstone rule, same transaction as the delete).
      const deletedFromPlaceId = placeIdOfMedia(media);
      const sharees =
        deletedFromPlaceId !== null
          ? await tx.placeShare.findMany({
              where: { placeId: deletedFromPlaceId },
              select: { sharedWithId: true },
            })
          : [];
      const freed = await deleteOwnedMedia(tx, user.id, Prisma.sql`id = ${id}`);
      // A racing delete of the same row won, and wrote the tombstones.
      if (freed.count === 0) return [];
      await decrementStorageUsed(user.id, freed.freedBytes, tx);
      await writeTombstones(
        tx,
        mediaDeleteTombstones({
          ownerId: user.id,
          mediaId: id,
          shareeIds: sharees.map((s) => s.sharedWithId),
        }),
      );
      return freed.freedKeys;
    });
    await deleteS3KeysBestEffort(MEDIA_BUCKET, freedKeys);

    res.status(204).send();
  },
);

export default router;
