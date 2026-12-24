import { fieldValueSentence } from "./places";
import { Router, Response } from "express";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import { bulkImportLimiter } from "../middleware/rateLimit";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { Prisma } from "@prisma/client";
import {
  say,
  asFieldValues,
  isSameSource,
  sourceRows,
  SOURCES_MAX,
  defaultPlaceMergePolicy,
  isValidLatitude,
  isValidLongitude,
  LATITUDE_RANGE,
  LONGITUDE_RANGE,
  mergeableFieldsForDefs,
  mergePlace,
  validateFieldValues,
  type PlaceMergePolicy,
  type TripLogCustomFieldDef,
  malformedRequestSentence,
  type UserSentence,
} from "@logjam/shared";
import { sourcesRefusal } from "../lib/placeSources";
import { resolveUser } from "../lib/resolveUser";
import { defsForPlaceType, resolvePlaceTypeId } from "../lib/placeTypes";
import { placeImportKey } from "../lib/importKeys";
import { deletePlacesCascade } from "../lib/bulkDelete";
import {
  diffFields,
  placeFields,
  snapshotWrites,
  type Change,
} from "../lib/importSnapshot";

const BULK_DELETE_LIMIT = 500;
// Cap import rows per request so a single authenticated call can't force an
// unbounded IN-list lookup + multi-chunk write transaction (the import path does
// per-element work proportional to length). Mirrors BULK_DELETE_LIMIT; the 1 MB
// body cap and 300/min limiter are the other ceilings.
const BULK_IMPORT_LIMIT = 2000;
const CHUNK_SIZE = 200;

const router = Router();

type BulkPlaceInput = {
  name: string;
  latitude: number;
  longitude: number;
  altNames?: string[];
  notes?: string | null;
  /** Type-specific values, keyed by definition key, allowing places of any
   *  type to import through the same endpoint. */
  fieldValues?: Record<string, unknown>;
};

// Logjam Web shows each as "Row N: message".
type BulkError = { rowIndex: number; message: UserSentence };

function validateInput(
  input: BulkPlaceInput,
  rowIndex: number,
  errors: BulkError[],
  defs: TripLogCustomFieldDef[],
): boolean {
  // Messages carry no "Row N:" prefix: `rowIndex` is returned alongside so the
  // caller can label the error with the original CSV line (the request-body index
  // isn't the CSV line once unparseable rows are filtered client-side).
  if (!input.name || typeof input.name !== "string" || !input.name.trim()) {
    errors.push({ rowIndex, message: say`A place needs a name.` });
    return false;
  }
  if (!isValidLatitude(input.latitude)) {
    errors.push({
      rowIndex,
      message: say`The latitude isn't a number from ${LATITUDE_RANGE.min} to ${LATITUDE_RANGE.max}.`,
    });
    return false;
  }
  if (!isValidLongitude(input.longitude)) {
    errors.push({
      rowIndex,
      message: say`The longitude isn't a number from ${LONGITUDE_RANGE.min} to ${LONGITUDE_RANGE.max}.`,
    });
    return false;
  }
  // Field values are validated against the definitions in force for the target
  // type, which is the same check POST/PATCH /places runs — so this import path
  // cannot drift from them.
  const values = asFieldValues(input.fieldValues);
  if (validateFieldValues(values, defs)) {
    errors.push({ rowIndex, message: fieldValueSentence(values, defs) });
    return false;
  }
  const sources = sourcesRefusal(values);
  if (sources) {
    errors.push({ rowIndex, message: sources.message });
    return false;
  }
  return true;
}

// Re-validate the client-supplied policy against the fields this type actually
// has — the same list mergePlace enforces and Logjam Web renders switches
// for. The list is derived from the type's definitions to prevent redeclaration
// drift.
//
// A field the policy omits is keepExisting (mergePolicyFor), so a partial
// policy is accepted rather than rejected: rejecting it would revert every
// merge choice the user made the moment they added or deleted a field.
function validateMergePolicy(
  policy: unknown,
  defs: TripLogCustomFieldDef[],
): PlaceMergePolicy | null {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    return null;
  }
  const candidate = policy as Record<string, unknown>;
  const result = {} as PlaceMergePolicy;
  for (const field of mergeableFieldsForDefs(defs)) {
    const value = candidate[field];
    if (value === undefined) continue;
    // A malformed VALUE is still a rejection: garbage must not reach the merge
    // dressed as a decision.
    if (value !== "keepExisting" && value !== "useIncoming") return null;
    result[field] = value;
  }
  return result;
}

type ImportRow = {
  data: BulkPlaceInput;
  resolution: { kind: "create" } | { kind: "merge"; placeId: string };
};

type ImportRequest = {
  importBatchId: string;
  placeTypeId?: unknown;
  rows: ImportRow[];
  mergePolicy?: unknown;
};

// POST /places/bulk — idempotent file-import endpoint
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
    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      throw malformed("rows array is required");
    }
    if (body.rows.length > BULK_IMPORT_LIMIT) {
      throw new AppError(
        413,
        say`You can import up to ${BULK_IMPORT_LIMIT} places at a time.`,
      );
    }

    // Import gains a TYPE: every row of one CSV lands in one type, chosen by
    // the user before column mapping. That is symmetric with creating a place,
    // and it is what makes the column mapping meaningful — the type's field
    // labels are what the columns map ONTO.
    const placeTypeId = await resolvePlaceTypeId(user.id, body.placeTypeId);
    const defs = await defsForPlaceType(user.id, placeTypeId);

    const defaultPolicy = defaultPlaceMergePolicy(mergeableFieldsForDefs(defs));
    const policy: PlaceMergePolicy = body.mergePolicy
      ? (validateMergePolicy(body.mergePolicy, defs) ?? defaultPolicy)
      : defaultPolicy;

    // ---- Phase 1: Validate ALL rows before ANY write ----
    const errors: BulkError[] = [];

    type ValidatedRow = {
      rowIndex: number;
      data: BulkPlaceInput;
      importKey: string;
      resolution: ImportRow["resolution"];
    };

    const validRows: ValidatedRow[] = [];
    for (let i = 0; i < body.rows.length; i++) {
      const row = body.rows[i];
      if (!row.data || !row.resolution) {
        errors.push({
          rowIndex: i,
          message: malformedRequestSentence(),
        });
        continue;
      }
      if (row.resolution.kind !== "create" && row.resolution.kind !== "merge") {
        errors.push({
          rowIndex: i,
          message: malformedRequestSentence(),
        });
        continue;
      }
      if (row.resolution.kind === "merge" && !row.resolution.placeId) {
        errors.push({
          rowIndex: i,
          message: malformedRequestSentence(),
        });
        continue;
      }
      if (!validateInput(row.data, i, errors, defs)) continue;

      const importKey = placeImportKey(
        row.data.name,
        row.data.latitude,
        row.data.longitude,
      );
      validRows.push({
        rowIndex: i,
        data: row.data,
        importKey,
        resolution: row.resolution,
      });
    }

    // Look up merge target places, scoped to the caller's own places. A target
    // owned by someone else simply isn't found — indistinguishable from a
    // nonexistent id — so the response can't confirm a place ID exists to a
    // non-owner (no 403-vs-not-found existence oracle).
    const mergeTargetIds = validRows
      .filter((r) => r.resolution.kind === "merge")
      .map((r) => (r.resolution as { kind: "merge"; placeId: string }).placeId);

    const mergeTargetLookup =
      mergeTargetIds.length > 0
        ? await prisma.place.findMany({
            where: { id: { in: mergeTargetIds }, ownerId: user.id },
            select: {
              id: true,
              ownerId: true,
              importKey: true,
              placeTypeId: true,
              name: true,
              latitude: true,
              longitude: true,
              altNames: true,
              notes: true,
              fieldValues: true,
              importBatchId: true,
            },
          })
        : [];
    const mergeTargetById = new Map(mergeTargetLookup.map((c) => [c.id, c]));

    // Validate merge targets. A target that doesn't exist OR isn't owned by the
    // caller is absent from the owner-scoped lookup above and rejected here as a
    // per-row error — the two cases are deliberately indistinguishable.
    const rowsAfterTargetCheck: ValidatedRow[] = [];
    for (const row of validRows) {
      if (row.resolution.kind === "merge") {
        const targetId = (row.resolution as { kind: "merge"; placeId: string })
          .placeId;
        const target = mergeTargetById.get(targetId);
        if (!target) {
          errors.push({
            rowIndex: row.rowIndex,
            message: say`The place to merge into no longer exists.`,
          });
          continue;
        }
        // Another type's place is never a merge target (ADR 0056); its own
        // fields and its importKey's unique key are that type's.
        if (target.placeTypeId !== placeTypeId) {
          errors.push({
            rowIndex: row.rowIndex,
            message: say`A place can only merge into a place of the same type.`,
          });
          continue;
        }
      }
      rowsAfterTargetCheck.push(row);
    }

    // Look up existing places by importKey for idempotency.
    const allImportKeys = rowsAfterTargetCheck.map((r) => r.importKey);
    const existingByKey = new Map<string, (typeof mergeTargetLookup)[number]>();
    if (allImportKeys.length > 0) {
      const existing = await prisma.place.findMany({
        // Within the import's type only, as the unique key is: the same name
        // and spot under another type is another place (ADR 0056).
        where: {
          ownerId: user.id,
          placeTypeId,
          importKey: { in: allImportKeys },
        },
        select: {
          id: true,
          ownerId: true,
          importKey: true,
          placeTypeId: true,
          name: true,
          latitude: true,
          longitude: true,
          altNames: true,
          notes: true,
          fieldValues: true,
          importBatchId: true,
        },
      });
      for (const row of existing) {
        if (row.importKey) existingByKey.set(row.importKey, row);
      }
    }

    // importKeys that a create row in THIS request will stamp. A create-
    // resolution row only becomes an actual create when its importKey isn't
    // already an existing place (those fold into a merge below); duplicate
    // create rows share one key. A merge op must NOT also stamp one of these
    // keys: creates run first as un-transacted createMany chunks that commit
    // immediately, so a later merge stamping the same (ownerId, importKey) hits
    // the unique constraint → P2002 → 409 with the creates already persisted.
    // Since importKey is best-effort idempotency metadata (it only enables a
    // future re-import to dedupe), dropping it on a merge is harmless versus a
    // half-applied 409.
    const createClaimedImportKeys = new Set<string>();
    for (const row of rowsAfterTargetCheck) {
      if (
        row.resolution.kind !== "merge" &&
        !existingByKey.has(row.importKey)
      ) {
        createClaimedImportKeys.add(row.importKey);
      }
    }
    // importKeys already stamped by an earlier merge op this request, so two
    // merges into different places can't both claim the same key either.
    const mergeClaimedImportKeys = new Set<string>();

    // ---- Phase 2: Build operations ----
    type CreateOp = {
      kind: "create";
      data: Prisma.PlaceCreateManyInput;
    };
    type MergeOp = {
      kind: "merge";
      placeId: string;
      target: (typeof mergeTargetLookup)[number];
      mergedData: Record<string, unknown>;
      setImportKey: string | null; // Set importKey if place didn't have one.
      // Reported back so the completion screen can say WHICH places were folded
      // into which, rather than only how many. sourceName is the incoming row's
      // name (the label the user recognises from their file); targetName is the
      // existing place it merged into. Both are the caller's own places.
      sourceName: string;
      targetName: string;
    };

    const creates: CreateOp[] = [];
    const merges: MergeOp[] = [];
    // Tracks the create op already queued for a given importKey so a second
    // create row with the SAME importKey (identical/near-identical rows — common
    // in real spreadsheets) folds into the first instead of hitting the
    // (ownerId, importKey) unique constraint at write time (which would cause a
    // unique constraint error).
    const createOpByKey = new Map<string, CreateOp>();
    let created = 0;
    // Rows that landed, less some of their sources: a union stops at the cap.
    const warnings: BulkError[] = [];
    const warnLeftOut = (
      row: ValidatedRow,
      merged: { fieldValues: Record<string, unknown> },
    ) => {
      const kept = sourceRows(merged.fieldValues);
      const leftOut = sourceRows(row.data.fieldValues).filter(
        (source) => !kept.some((other) => isSameSource(other, source)),
      ).length;
      if (leftOut > 0)
        warnings.push({
          rowIndex: row.rowIndex,
          message: say`Sources not added: ${leftOut}. A place can have up to ${SOURCES_MAX}.`,
        });
    };

    // What each merged place holds after the rows so far: a second row merges
    // into that, not into the stored place, or it would drop what the first
    // added. `target` stays the stored place, which Undo restores.
    const mergedById = new Map<string, (typeof mergeTargetLookup)[number]>();
    const mergeRow = (
      stored: (typeof mergeTargetLookup)[number],
      row: ValidatedRow,
    ) => {
      const soFar = mergedById.get(stored.id) ?? stored;
      const merged = mergePlace(soFar, row.data, policy);
      warnLeftOut(row, merged);
      const mergedData = {
        altNames: merged.altNames,
        notes: merged.notes ?? null,
        fieldValues: merged.fieldValues as Prisma.InputJsonValue,
      };
      mergedById.set(stored.id, {
        ...soFar,
        ...mergedData,
        fieldValues: merged.fieldValues as Prisma.JsonObject,
      });
      return mergedData;
    };

    for (const row of rowsAfterTargetCheck) {
      const { data, importKey, resolution } = row;

      // Check if a place with this importKey already exists (idempotent).
      const existingPlace = existingByKey.get(importKey);
      if (existingPlace) {
        // Merge into existing — do NOT create, do NOT touch its importBatchId.
        merges.push({
          kind: "merge",
          placeId: existingPlace.id,
          target: existingPlace,
          mergedData: mergeRow(existingPlace, row),
          setImportKey: null, // Already has an importKey.
          sourceName: data.name,
          targetName: existingPlace.name,
        });
        continue;
      }

      if (resolution.kind === "merge") {
        // Merge into a specific pre-existing place.
        const targetId = (resolution as { kind: "merge"; placeId: string })
          .placeId;
        const target = mergeTargetById.get(targetId)!;
        // Set importKey if currently null (so future re-imports are idempotent)
        // — but only if no create row and no earlier merge in this request
        // already claims it, otherwise the write races to the same
        // (ownerId, importKey) unique constraint. importKey is
        // best-effort metadata, so dropping it here is harmless.
        // Do NOT set importBatchId (pre-existing row — must survive undo).
        let setImportKey: string | null = target.importKey ? null : importKey;
        if (
          setImportKey &&
          (createClaimedImportKeys.has(setImportKey) ||
            mergeClaimedImportKeys.has(setImportKey))
        ) {
          setImportKey = null;
        }
        if (setImportKey) mergeClaimedImportKeys.add(setImportKey);
        merges.push({
          kind: "merge",
          placeId: targetId,
          target,
          mergedData: mergeRow(target, row),
          setImportKey,
          sourceName: data.name,
          targetName: target.name,
        });
      } else {
        // Fold a duplicate create (same importKey within this request) into the
        // first one — fill nulls under the merge policy, keep name/lat/lng — so a
        // repeated row never collides on the unique constraint.
        const priorOp = createOpByKey.get(importKey);
        if (priorOp) {
          const folded = mergePlace(
            {
              name: priorOp.data.name,
              latitude: priorOp.data.latitude,
              longitude: priorOp.data.longitude,
              altNames: priorOp.data.altNames as string[] | undefined,
              notes: priorOp.data.notes,
              fieldValues: priorOp.data.fieldValues,
            },
            data,
            policy,
          );
          warnLeftOut(row, folded);
          priorOp.data.altNames = folded.altNames;
          priorOp.data.notes = (folded.notes ?? null) as string | null;
          priorOp.data.fieldValues =
            folded.fieldValues as Prisma.InputJsonValue;
          continue; // duplicate folded — not a separate create
        }

        // Create new place with importKey AND importBatchId.
        const createOp: CreateOp = {
          kind: "create",
          data: {
            ownerId: user.id,
            placeTypeId,
            name: data.name.trim(),
            altNames: data.altNames ?? [],
            latitude: data.latitude,
            longitude: data.longitude,
            notes: data.notes ?? null,
            fieldValues: asFieldValues(
              data.fieldValues,
            ) as Prisma.InputJsonValue,
            importKey,
            importBatchId: body.importBatchId,
          },
        };
        creates.push(createOp);
        createOpByKey.set(importKey, createOp);
        created++;
      }
    }

    // ---- Phase 3: Execute in chunked transactions (size 200) ----
    // Within-request duplicates are already folded above; a residual unique-
    // constraint clash can still happen if a concurrent import created the same
    // importKey between our idempotency lookup and this write (TOCTOU). Surface it
    // as a structured 409 instead of a raw 500. No place name/coords
    // in the message (privacy rule).
    try {
      // Creates via createMany in chunks.
      for (let i = 0; i < creates.length; i += CHUNK_SIZE) {
        const chunk = creates.slice(i, i + CHUNK_SIZE);
        await prisma.place.createMany({
          data: chunk.map((op) => op.data),
        });
      }

      // One update per place: the last row's `mergedData` holds every row's.
      const updateByPlace = new Map<
        string,
        { target: MergeOp["target"]; data: Record<string, unknown> }
      >();
      for (const op of merges) {
        updateByPlace.set(op.placeId, {
          target: op.target,
          data: {
            ...updateByPlace.get(op.placeId)?.data,
            ...op.mergedData,
            ...(op.setImportKey ? { importKey: op.setImportKey } : {}),
          },
        });
      }

      // Merges (updates) via batched $transaction, each with the snapshot Undo
      // restores it from. A place this batch created needs none: Undo deletes it.
      const updates = [...updateByPlace];
      for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
        const chunk = updates.slice(i, i + CHUNK_SIZE);
        const changes = new Map<string, Change>();
        for (const [placeId, { target, data }] of chunk) {
          if (target.importBatchId === body.importBatchId) continue;
          const stored = placeFields(target);
          const change = diffFields(stored, { ...stored, ...data });
          if (change) changes.set(placeId, change);
        }
        await prisma.$transaction([
          ...chunk.map(([placeId, { data }]) =>
            prisma.place.update({ where: { id: placeId }, data }),
          ),
          ...(await snapshotWrites(
            user.id,
            body.importBatchId,
            "placeId",
            changes,
          )),
        ]);
      }
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        throw new AppError(
          409,
          say`Some of these places already exist or were just added. Reload your places and try the import again.`,
        );
      }
      throw err;
    }

    // `merged` and `merges` are one derivation: every merge op is one merged row,
    // so the completion screen's count can never disagree with the list behind it.
    res.json({
      batchId: body.importBatchId,
      created,
      merged: merges.length,
      merges: merges.map((op) => ({
        sourceName: op.sourceName,
        targetName: op.targetName,
      })),
      skipped: 0,
      errors,
      warnings,
    });
  },
);

// POST /places/bulk/delete — bulk delete places by ID (owner only)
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
        say`You can delete up to ${BULK_DELETE_LIMIT} places at a time.`,
      );
    }

    const deletedIds = await deletePlacesCascade(user.id, ids as string[]);
    res.json({ deletedIds });
  },
);

export default router;
