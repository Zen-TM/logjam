import { Router, Response } from "express";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import { bulkImportLimiter } from "../middleware/rateLimit";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { Prisma } from "@prisma/client";
import { resolveUser } from "../lib/resolveUser";
import { assignTripImportKeys } from "../lib/importKeys";
import { deleteTripsCascade } from "../lib/bulkDelete";
import {
  diffFields,
  snapshotWrites,
  tripFields,
  type Change,
} from "../lib/importSnapshot";
import { resolveTripEndDate } from "../lib/tripDates";
import { parseTripTypes, parseDisplayName } from "./tripLogsGlobal";
import {
  malformedRequestSentence,
  enforceCanyoningTag,
  linksCanyon,
  say,
  type UserSentence,
} from "@logjam/shared";

const BULK_DELETE_LIMIT = 500;
// Cap import rows per request so a single authenticated call can't force an
// unbounded IN-list lookup + multi-chunk write transaction (the import path does
// per-element work proportional to length). Mirrors BULK_DELETE_LIMIT; the 1 MB
// body cap and 300/min limiter are the other ceilings. Guarded in
// src/__tests__/tripLogsBulk.test.ts.
const BULK_IMPORT_LIMIT = 2000;
const CHUNK_SIZE = 200;

const router = Router();

type BulkTripInput = {
  placeId: string | null;
  sourcePlaceName: string;
  displayName?: string | null;
  date: string;
  notes?: string | null;
  customFields?: Record<string, unknown>;
  types?: string[] | null;
};

type ImportRequest = {
  importBatchId: string;
  trips: BulkTripInput[];
};

// POST /trips/bulk — idempotent file-import endpoint
router.post(
  "/",
  requireAuth,
  bulkImportLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const body = req.body as ImportRequest;

    if (!body.importBatchId || typeof body.importBatchId !== "string") {
      throw malformed("importBatchId is required");
    }
    if (!Array.isArray(body.trips) || body.trips.length === 0) {
      throw malformed("trips array is required");
    }
    if (body.trips.length > BULK_IMPORT_LIMIT) {
      throw new AppError(
        413,
        say`You can import up to ${BULK_IMPORT_LIMIT} trips at a time.`,
      );
    }

    // ---- Phase 1: Validate ALL rows before ANY write ----
    // Logjam Web shows each as "Row N: error".
    const errors: { index: number; error: UserSentence }[] = [];

    // Ownership-check all non-null placeIds.
    const placeIds = Array.from(
      new Set(
        body.trips
          .map((t) => t.placeId)
          .filter((id): id is string => id != null && id !== ""),
      ),
    );
    const ownedPlaces =
      placeIds.length > 0
        ? await prisma.place.findMany({
            where: { id: { in: placeIds }, ownerId: user.id },
            select: { id: true, placeTypeId: true },
          })
        : [];
    const placeTypeById = new Map(
      ownedPlaces.map((c) => [c.id, c.placeTypeId]),
    );

    type ValidatedTrip = {
      index: number;
      placeId: string | null;
      displayName: string | null;
      date: Date;
      notes: string | null;
      customFields: Record<string, unknown>;
      sourcePlaceName: string;
      types: string[];
    };

    const validTrips: ValidatedTrip[] = [];
    for (let i = 0; i < body.trips.length; i++) {
      const t = body.trips[i];

      if (typeof t.sourcePlaceName !== "string") {
        errors.push({ index: i, error: malformedRequestSentence() });
        continue;
      }

      if (!t.date) {
        errors.push({ index: i, error: say`A trip needs a date.` });
        continue;
      }
      const date = new Date(t.date);
      if (isNaN(date.getTime())) {
        errors.push({ index: i, error: say`The date isn't a real date.` });
        continue;
      }

      // placeId is nullable — a place-less trip is valid.
      let placeId: string | null = null;
      if (t.placeId != null && t.placeId !== "") {
        // One sentence for "missing" and "someone else's": a distinct one
        // would tell a caller which place ids exist.
        if (!placeTypeById.has(t.placeId)) {
          errors.push({
            index: i,
            error: say`Couldn't find the place for this trip.`,
          });
          continue;
        }
        placeId = t.placeId;
      }

      // types is an optional free-text list (trip categories) — reuse the same
      // validator as the single-trip routes rather than re-deriving the rules
      // here. Row-level so a bad `types` value doesn't abort the whole batch.
      // A canyon-linked trip always carries the `canyoning` tag — the same
      // invariant POST/PATCH /trips maintain (tripLogsGlobal.ts). displayName
      // gets the same trim + TRIP_NAME_MAX_LENGTH cap, or an imported row lands
      // over the limit and PATCH /trips/:id can never save it again.
      let types: string[];
      let displayName: string | null;
      try {
        types = enforceCanyoningTag(
          parseTripTypes(t.types) ?? [],
          linksCanyon(placeId !== null ? [placeTypeById.get(placeId)!] : []),
        );
        displayName = parseDisplayName(t.displayName) ?? null;
      } catch (e) {
        if (e instanceof AppError) {
          errors.push({ index: i, error: e.message });
          continue;
        }
        throw e;
      }

      validTrips.push({
        index: i,
        placeId,
        displayName,
        date,
        notes: t.notes ?? null,
        customFields: t.customFields ?? {},
        sourcePlaceName: t.sourcePlaceName,
        types,
      });
    }

    // ---- Phase 2: Compute import keys ----
    // Use the original body.trips (not just validTrips) for occurrence tracking,
    // but only valid trips will be processed. We need occurrence to be stable
    // relative to all rows that share the same contentHash in file order.
    // Since we filtered invalid rows, we assign keys only among the valid set.
    // NOTE: the hash inputs below (sourcePlaceName/date/notes/customFields)
    // must stay exactly as-is — adding `types` (or placeId) here would change
    // every previously-computed importKey and break idempotency for anyone
    // re-importing a batch from before this field existed.
    const keyAssignments = assignTripImportKeys(
      validTrips.map((t) => ({
        sourcePlaceName: t.sourcePlaceName,
        date: t.date.toISOString().slice(0, 10),
        notes: t.notes,
        customFields: t.customFields,
      })),
    );

    // Look up existing trips by importKey for upsert.
    const allImportKeys = keyAssignments.map((k) => k.importKey);
    const existingTrips =
      allImportKeys.length > 0
        ? await prisma.tripLog.findMany({
            where: { userId: user.id, importKey: { in: allImportKeys } },
            select: {
              id: true,
              importKey: true,
              importBatchId: true,
              displayName: true,
              types: true,
              date: true,
              endDate: true,
              notes: true,
              customFields: true,
              places: { select: { placeId: true, position: true } },
            },
          })
        : [];
    const existingByKey = new Map(
      existingTrips.map((row) => [row.importKey, row]),
    );

    // ---- Phase 3: Build create/update operations ----
    // Creates use `.create()` (not `createMany`) because attaching the place
    // join row is a nested write, which `createMany` cannot do — one place
    // per CSV row, linked via TripLogPlace at position 0.
    type CreateOp = { data: Prisma.TripLogCreateInput };
    type UpdateOp = {
      id: string;
      data: Prisma.TripLogUpdateInput;
      change: Change | null;
    };

    const creates: CreateOp[] = [];
    const updates: UpdateOp[] = [];

    for (let i = 0; i < validTrips.length; i++) {
      const trip = validTrips[i];
      const { importKey } = keyAssignments[i];
      const existing = existingByKey.get(importKey);

      const placeLink = trip.placeId
        ? { create: [{ placeId: trip.placeId, position: 0 }] }
        : {};

      if (existing) {
        // Update in place — re-apply resolution outputs (place link,
        // displayName, types) and fully replace the place join (single row,
        // or none). The change is what Undo restores, unless this batch
        // created the trip, which Undo deletes.
        const stored = tripFields(existing);
        // A row has no end date; a re-import keeps the trip's own.
        const endDate = resolveTripEndDate(existing, trip.date, undefined);
        updates.push({
          change:
            existing.importBatchId === body.importBatchId
              ? null
              : diffFields(stored, {
                  ...stored,
                  displayName: trip.displayName,
                  types: trip.types,
                  date: trip.date.toISOString(),
                  endDate: endDate?.toISOString() ?? null,
                  notes: trip.notes,
                  customFields: trip.customFields,
                  placeIds: trip.placeId ? [trip.placeId] : [],
                }),
          id: existing.id,
          data: {
            displayName: trip.displayName,
            types: trip.types,
            date: trip.date,
            endDate,
            notes: trip.notes,
            customFields: trip.customFields as Prisma.InputJsonValue,
            places: { deleteMany: {}, ...placeLink },
          },
        });
      } else {
        // Create with importBatchId.
        creates.push({
          data: {
            user: { connect: { id: user.id } },
            displayName: trip.displayName,
            types: trip.types,
            date: trip.date,
            notes: trip.notes,
            customFields: trip.customFields as Prisma.InputJsonValue,
            importKey,
            importBatchId: body.importBatchId,
            places: placeLink,
          },
        });
      }
    }

    // ---- Phase 4: Execute in chunked transactions (size 200) ----
    for (let i = 0; i < creates.length; i += CHUNK_SIZE) {
      const chunk = creates.slice(i, i + CHUNK_SIZE);
      await prisma.$transaction(
        chunk.map((op) => prisma.tripLog.create({ data: op.data })),
      );
    }

    for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
      const chunk = updates.slice(i, i + CHUNK_SIZE);
      const changes = new Map(
        chunk.flatMap((op) => (op.change ? [[op.id, op.change] as const] : [])),
      );
      await prisma.$transaction([
        ...chunk.map((op) =>
          prisma.tripLog.update({
            where: { id: op.id },
            data: op.data,
          }),
        ),
        ...(await snapshotWrites(
          user.id,
          body.importBatchId,
          "tripLogId",
          changes,
        )),
      ]);
    }

    res.json({
      batchId: body.importBatchId,
      imported: creates.length,
      updated: updates.length,
      errors,
    });
  },
);

// POST /trips/bulk/delete — bulk delete trip logs by ID (owner only)
router.post(
  "/delete",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const { ids } = req.body as { ids: unknown };
    if (!Array.isArray(ids) || ids.length === 0) {
      throw malformed("ids array is required");
    }
    if (ids.length > BULK_DELETE_LIMIT) {
      throw new AppError(
        413,
        say`You can delete up to ${BULK_DELETE_LIMIT} trips at a time.`,
      );
    }

    const deletedIds = await deleteTripsCascade(user.id, ids as string[]);
    res.json({ deletedIds });
  },
);

export default router;
