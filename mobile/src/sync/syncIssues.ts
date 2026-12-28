// Parked-ops + conflict-shelf surface. The
// fail-loudly rule applied to sync: ops the server rejected (blocked) or that
// lost an edit↔delete race (deadRemote), plus shelved conflict values, are
// never silently dropped — they surface here with explicit user actions.
//
// PRIVACY: parked ops and shelf entries carry place field values (names,
// coords). Rendered only behind the app lock; never logged.
import * as FileSystem from "expo-file-system/legacy";

import {
  asFieldValues,
  SYSTEM_PLACE_TYPE_IDS,
  collectDirtyFields,
  type SyncPushEntity,
  type SyncPushOp,
  type PlacePoint,
  t,
} from "@logjam/shared";

import { getMirrorPlace, getMirrorTrip } from "./mirrorStore";
import { parkedError, type ParkedError } from "./parkedError";
import {
  canKeepBothField,
  canRestoreField,
  createPlaceLocal,
  revertDiscardedUpdate,
  updateEntityFieldLocal,
} from "./outbox";
import { loadOutboxEntries } from "./deltaPull";
import {
  isOutboxEntity,
  outboxMirrorTable,
  type OutboxEntity,
} from "./outboxTables";
import {
  getSyncDb,
  getSyncStateValue,
  notifyMirrorChanged,
  wipeMirror,
  withSyncTransaction,
} from "./syncDb";
import { APPLY_FAILED_KEY, requestSync } from "./syncEngine";

export type ParkedOp = {
  seq: number;
  /** The OUTBOX's entity set, which includes `media` — see outboxTables.ts. */
  entity: OutboxEntity;
  op: SyncPushOp["op"];
  entityId: string;
  /** 'blocked' = server rejected (validation/quota); 'deadRemote' = the row
   * was deleted server-side under a pending edit (delete-wins). */
  state: "blocked" | "deadRemote";
  fields: Record<string, unknown> | null;
  /** The server-confirmed values the edit was made over, by dirtied field
   *  (`base_fields_json`): what an unchanged part of `fields` is told by. */
  baseFields?: Record<string, unknown> | null;
  error: ParkedError | null;
  attempts: number;
  createdAt: string;
  /**
   * The name of the row this op is about, from the op's own fields or the
   * mirror — null when the entity has no name or has been deleted since.
   *
   * An UPDATE carries only the fields it DIRTIED, so an edit to notes or a
   * grade holds no name at all and every such row read "Couldn't save your
   * changes to a place". Which of the user's things it is happens to be the
   * first question the list has to answer, and the op alone cannot answer it.
   */
  entityName: string | null;
  /**
   * Whether the row this op edits still exists in the local mirror.
   *
   * The deciding fact for "Recreate": a place deleted on another device can be
   * rebuilt from the phone's own copy plus the pending edit, but only while
   * that copy is still here — the next delta pull applies the tombstone and
   * takes it. Resolved on the LIST so the verb is absent rather than failing
   * at the tap (DESIGN.md).
   */
  hasLocalRow: boolean;
};

export type ShelfEntry = {
  id: number;
  entity: string;
  entityId: string;
  field: string;
  /** What the user wrote. The account took it: a conflict receipt exists only
   *  for an APPLIED push, and the API's rule is that the later arrival wins. */
  shelvedValue: unknown;
  /** What the field holds NOW, as this phone mirrors it — `shelvedValue` when
   *  the mirror can't say. Restore and Keep both overwrite THIS, so dialogs
   *  quote it: the user may have edited the field again, or another device
   *  written after the flush, and a snapshot would name text that isn't there. */
  currentValue: unknown;
  /** True when `currentValue` is no longer the text the user's push wrote. */
  changedSince: boolean;
  /** What the account held before the user's write replaced it — the only copy
   *  left of it. Null when the account had nothing there. */
  serverValue: unknown;
  at: string;
  /** Why "Restore" is unavailable, or null when it can be. */
  restoreBlock: RestoreBlock | null;
  /** True when the two values can be joined instead of one beating the other. */
  canKeepBoth: boolean;
  /** The row's own name, captured when the value was shelved (`entity_name`),
   *  so it survives the row being deleted afterwards. */
  entityName: string | null;
};

/**
 * Why the earlier version cannot be put back, or null when it can.
 *
 * Checked BEFORE the verb is offered, because every one of these ends the same
 * way if it isn't: the write parks as a fresh `blocked` op, and a row the user
 * tapped in Lost reappears in Stuck. A recovery action that manufactures a new
 * sync issue is worse than no recovery action. `nothing` is the account having
 * held nothing: "restoring" it would clear the user's field.
 */
export type RestoreBlock = "gone" | "unsupported" | "nothing";

type ParkedRow = {
  seq: number;
  entity: string;
  op: string;
  entity_id: string;
  state: string;
  fields_json: string | null;
  /** Pre-edit values, for reverting the mirror when an update is discarded. */
  base_fields_json: string | null;
  error_json: string | null;
  attempts: number;
  created_at: string;
};

export async function listParkedOps(): Promise<ParkedOp[]> {
  const db = await getSyncDb();
  const rows = await db.getAllAsync<ParkedRow>(
    `SELECT seq, entity, op, entity_id, state, fields_json, base_fields_json,
            error_json, attempts, created_at
     FROM outbox WHERE state IN ('blocked', 'deadRemote') ORDER BY seq ASC`,
  );
  const ops: ParkedOp[] = [];
  for (const row of rows) {
    const entity = row.entity as OutboxEntity;
    const fields = row.fields_json
      ? (JSON.parse(row.fields_json) as Record<string, unknown>)
      : null;
    const named = fields?.name ?? fields?.filename;
    ops.push({
      seq: row.seq,
      entity,
      op: row.op as SyncPushOp["op"],
      entityId: row.entity_id,
      state: row.state as "blocked" | "deadRemote",
      fields,
      baseFields: row.base_fields_json
        ? (JSON.parse(row.base_fields_json) as Record<string, unknown>)
        : null,
      error: row.error_json ? parkedError(row.error_json) : null,
      attempts: row.attempts,
      createdAt: row.created_at,
      entityName:
        typeof named === "string" && named.length > 0
          ? named
          : await mirrorRowName(db, entity, row.entity_id),
      hasLocalRow: await mirrorRowExists(db, entity, row.entity_id),
    });
  }
  return ops;
}

/**
 * A mirror row's display name, for saying WHICH thing an op is about.
 *
 * `SELECT *` because the column differs per table — a trip's is `display_name`
 * — and a table with neither simply yields nothing, which is also the honest
 * answer for a row that has been deleted since.
 */
async function mirrorRowName(
  db: Awaited<ReturnType<typeof getSyncDb>>,
  entity: OutboxEntity,
  entityId: string,
): Promise<string | null> {
  const table = outboxMirrorTable(entity);
  if (!table) return null;
  const row = await db.getFirstAsync<{
    name?: string | null;
    display_name?: string | null;
  }>(`SELECT * FROM ${table} WHERE id = ?`, entityId);
  return row?.name ?? row?.display_name ?? null;
}

/** Whether the mirror still holds the row an op is about. */
async function mirrorRowExists(
  db: Awaited<ReturnType<typeof getSyncDb>>,
  entity: OutboxEntity,
  entityId: string,
): Promise<boolean> {
  const table = outboxMirrorTable(entity);
  if (!table) return false;
  const row = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM ${table} WHERE id = ?`,
    entityId,
  );
  return row != null;
}

export async function listShelfEntries(): Promise<ShelfEntry[]> {
  const db = await getSyncDb();
  const rows = await db.getAllAsync<{
    id: number;
    entity: string;
    entity_id: string;
    field: string;
    shelved_json: string | null;
    server_json: string | null;
    at: string;
    entity_name: string | null;
  }>("SELECT * FROM conflict_shelf ORDER BY at DESC");
  const entries: ShelfEntry[] = [];
  for (const row of rows) {
    const entity = row.entity;
    const field = row.field;
    // Resolved on the LIST, not at the tap: a verb that cannot act has to be
    // ABSENT (DESIGN.md), and the bulk bar's "N restore" tally has to be true before
    // anyone presses anything. Shelf tables are tens of rows, not thousands.
    const target = await shelfTarget(entity, row.entity_id, field);
    const shelvedValue = row.shelved_json ? JSON.parse(row.shelved_json) : null;
    const serverValue = row.server_json ? JSON.parse(row.server_json) : null;
    const live = await liveFieldValue(entity, row.entity_id, field);
    const currentValue = live === undefined ? shelvedValue : live;
    entries.push({
      id: row.id,
      entity,
      entityId: row.entity_id,
      field,
      shelvedValue,
      currentValue,
      changedSince: !sameValue(currentValue, shelvedValue),
      serverValue,
      at: row.at,
      restoreBlock: target.block ?? (serverValue === null ? "nothing" : null),
      canKeepBoth:
        target.block === null &&
        canKeepBothField(entity, field) &&
        isMergeablePair(currentValue, serverValue),
      // The stored name first: it was captured while the row still existed, and
      // the mirror lookup is only the fallback for entries shelved before the
      // column did (`ensureLocalColumns` backfills nothing).
      entityName:
        row.entity_name ??
        (isOutboxEntity(entity)
          ? await mirrorRowName(db, entity, row.entity_id)
          : null),
    });
  }
  return entries;
}

/**
 * The field's value in the phone's mirror, or `undefined` when the mirror
 * can't say (an entity with no mirror reader, a row since deleted). Places and
 * trips are the entities that conflict in practice.
 */
async function liveFieldValue(
  entity: string,
  entityId: string,
  field: string,
): Promise<unknown> {
  const row =
    entity === "place"
      ? await getMirrorPlace(entityId)
      : entity === "tripLog"
        ? await getMirrorTrip(entityId)
        : null;
  return row && field in row
    ? (row as unknown as Record<string, unknown>)[field]
    : undefined;
}

function sameValue(a: unknown, b: unknown): boolean {
  const flat = (value: unknown) =>
    JSON.stringify(typeof value === "string" ? value.trim() : (value ?? null));
  return flat(a) === flat(b);
}

/** Two values worth joining: both real text, and not already the same text. */
function isMergeablePair(shelved: unknown, server: unknown): boolean {
  return (
    typeof shelved === "string" &&
    typeof server === "string" &&
    shelved.trim().length > 0 &&
    server.trim().length > 0 &&
    shelved.trim() !== server.trim()
  );
}

/**
 * Whether one shelved value can be written back, and why not when it cannot.
 *
 * `unsupported` covers a field no local update op can carry (a trip's place
 * links, whose column is built from resolved link names); `gone`, a row deleted
 * since — there is nothing left to restore it into.
 *
 * There is deliberately no `readOnly`: a shelf entry only exists because a push
 * was applied (flush.ts), and the sync endpoint 404s an update to an unowned
 * place. A conflict receipt can only ever be about a row of the user's own.
 */
async function shelfTarget(
  entity: string,
  entityId: string,
  field: string,
): Promise<{ block: RestoreBlock | null }> {
  if (!canRestoreField(entity, field)) return { block: "unsupported" };
  const table = isOutboxEntity(entity) ? outboxMirrorTable(entity) : null;
  if (!table) return { block: "unsupported" };
  const db = await getSyncDb();
  const row = await db.getFirstAsync<{ id?: string }>(
    `SELECT id FROM ${table} WHERE id = ?`,
    entityId,
  );
  return { block: row ? null : "gone" };
}

/**
 * Put the account's earlier version back: write it locally, queue the update,
 * and DELETE the shelf row — the issue has been dealt with, and a row that
 * stayed behind in a "restored" state asked the user to decide the same thing
 * twice.
 *
 * This is a clobber, not a merge: the value it displaces is the user's own
 * (live on every device now), and after this write nothing records what that
 * was. The confirm dialog is where that is said, and it quotes the value being
 * replaced, because this function is the point of no return for it.
 * `keepBothShelfValue` is the way out that costs nothing.
 *
 * The write wins on arrival because it is a NEW edit with a current timestamp,
 * not a replay of the one that lost. It loses only to an edit made after it,
 * which is ordinary LWW and correct.
 */
export async function restoreShelfValue(id: number): Promise<void> {
  await writeShelfValue(id, (entry) => entry.serverValue);
}

/**
 * Keep both: write `{earlier}\n\n{yours}` and delete the shelf row.
 *
 * The earlier text goes FIRST because the sentence describing it has to be
 * unambiguous — "the earlier text is added above yours" — and chronology
 * cannot supply an order here: an offline edit can be typed after the value
 * it replaced.
 */
export async function keepBothShelfValue(id: number): Promise<void> {
  await writeShelfValue(id, (entry) => {
    if (!entry.canKeepBoth) {
      throw new Error(`Cannot keep both for shelf entry ${id}`);
    }
    return `${String(entry.serverValue).trim()}\n\n${String(entry.currentValue).trim()}`;
  });
}

async function writeShelfValue(
  id: number,
  pick: (entry: ShelfEntry) => unknown,
): Promise<void> {
  const entry = (await listShelfEntries()).find(
    (candidate) => candidate.id === id,
  );
  if (!entry) return;
  if (entry.restoreBlock) {
    throw new Error(`Cannot write shelf entry ${id}: ${entry.restoreBlock}`);
  }
  await updateEntityFieldLocal(
    entry.entity,
    entry.entityId,
    entry.field,
    pick(entry),
  );
  const db = await getSyncDb();
  await db.runAsync("DELETE FROM conflict_shelf WHERE id = ?", id);
  notifyMirrorChanged();
}

/**
 * Badge count for the More hub's row: parked ops + an unapplicable delta page.
 *
 * A page this Logjam GPS version cannot apply stops the mirror; a permanent
 * failure belongs on the screen for permanent failures rather than retrying
 * silently in the background.
 *
 * Conflict receipts are counted: a shelved value is a change the user made that
 * the account does not have, which is the same sentence as a parked op and the
 * same thing the badge exists to say. It is also the only warning they will ever
 * get: the value was dropped in favour of another device's, silently, and if
 * nobody looks it stays dropped. That is exactly the fail-loudly case.
 */
export async function countSyncIssues(): Promise<number> {
  const db = await getSyncDb();
  const parked = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM outbox WHERE state IN ('blocked', 'deadRemote')",
  );
  const shelf = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM conflict_shelf",
  );
  const applyFailed = await getApplyFailureAt();
  return (parked?.n ?? 0) + (shelf?.n ?? 0) + (applyFailed ? 1 : 0);
}

/** When the last delta page failed to apply locally, or null. */
export async function getApplyFailureAt(): Promise<string | null> {
  return getSyncStateValue(APPLY_FAILED_KEY);
}

/**
 * The recovery for an unapplicable page: throw the mirror away and pull it
 * again from cursor zero. The mirror is a cache of the server, so this costs
 * bandwidth and nothing else — the outbox, which holds work the server has
 * never seen, is deliberately untouched.
 */
export async function resyncFromScratch(): Promise<void> {
  await wipeMirror();
  await requestSync();
}

/** Retry a parked op: requeue it and kick a sync. A blocker that was fixed
 * server-side (quota freed) now succeeds; a still-invalid op re-parks. */
export async function retryParkedOp(seq: number): Promise<void> {
  const db = await getSyncDb();
  await db.runAsync(
    "UPDATE outbox SET state = 'queued', error_json = NULL WHERE seq = ?",
    seq,
  );
  void requestSync();
}

/**
 * Discard a parked op: the op is deleted and the optimistic mirror row it
 * created (a never-synced create) is removed. The user has already confirmed
 * the discard in the UI.
 */
export async function discardParkedOp(seq: number): Promise<void> {
  const db = await getSyncDb();
  // Cache files whose owning row this discard removes; unlinked after the commit.
  const orphanedFiles: string[] = [];
  await withSyncTransaction(db, async () => {
    const row = await db.getFirstAsync<ParkedRow>(
      "SELECT * FROM outbox WHERE seq = ?",
      seq,
    );
    if (!row) return;
    const entity = row.entity as OutboxEntity;
    // Discarding does not shelve what the user typed: the user already read
    // the change, read what it would cost, and pressed a destructive confirm.
    // The confirm is where the cost is stated; see `discardExplanation`.
    // A create that never synced leaves an orphan optimistic mirror row — the
    // pendingUpload tile in a media strip, the ghost place in a list. Guard on
    // null: an entity with no id-keyed mirror row must skip this, not build
    // `DELETE FROM null` and roll the transaction back.
    if (row.op === "create") {
      const table = outboxMirrorTable(entity);
      if (table) {
        // Read the media row's cache paths BEFORE deleting it — dropping the row
        // is what makes the files unreachable, so this is the only chance to
        // learn where they are. (Same shape as the blocked-media path in
        // mediaUpload.ts.)
        if (entity === "media") {
          const media = await db.getFirstAsync<{
            local_display_path: string | null;
            local_thumb_path: string | null;
          }>(
            "SELECT local_display_path, local_thumb_path FROM media WHERE id = ?",
            row.entity_id,
          );
          if (media?.local_display_path)
            orphanedFiles.push(media.local_display_path);
          if (media?.local_thumb_path)
            orphanedFiles.push(media.local_thumb_path);
        }
        await db.runAsync(`DELETE FROM ${table} WHERE id = ?`, row.entity_id);
      }
    }

    if (row.op === "update") {
      // Undo the optimistic write this op made. Fields a LATER pending op
      // owns are left alone — that op's value is what the column holds now.
      const base = row.base_fields_json
        ? (JSON.parse(row.base_fields_json) as Record<string, unknown>)
        : {};
      const others = (await loadOutboxEntries()).filter(
        (candidate) => candidate.seq !== seq,
      );
      const remainingDirty = new Set(
        Object.keys(
          collectDirtyFields(others, entity as SyncPushEntity, row.entity_id),
        ),
      );
      await revertDiscardedUpdate(
        db,
        entity as SyncPushEntity,
        row.entity_id,
        base,
        remainingDirty,
      );
    }

    if (row.op === "create") {
      // Discarding a create discards its lineage. The row will never exist
      // server-side, so a queued update or delete still pointing at it is no
      // longer merely deferred (nothing is `blocked` any more) — it flushes,
      // 404s, and parks as a FRESH sync issue. One discard became a cascade
      // (syncIssues.test.ts).
      await db.runAsync(
        "DELETE FROM outbox WHERE entity_id = ? AND seq != ?",
        row.entity_id,
        seq,
      );
      // The photos and the way queued behind a place or trip that will never
      // exist (or a trip's copies of a recording that will never upload) name it in their payload, not in `entity_id`, so the delete above
      // misses them: each would presign, 404 and park as its own issue. Their
      // pending rows and cached bytes go with it; a file linked onto the row
      // is unlinked and stays standalone.
      const queued = await db.getAllAsync<{
        seq: number;
        entity_id: string;
        op: string;
        fields_json: string | null;
      }>(
        "SELECT seq, entity_id, op, fields_json FROM outbox WHERE entity = 'media' AND op IN ('create', 'link')",
      );
      for (const media of queued) {
        const fields = JSON.parse(media.fields_json ?? "{}") as {
          linkedId?: string;
          placeId?: string | null;
          sourceMediaId?: string;
        };
        // A trip's copy of a recording names it too: the copy's name can never
        // resolve once the recording's upload is discarded, so it would park as
        // a second issue.
        const namesDiscarded =
          media.op === "create" && fields.sourceMediaId === row.entity_id;
        if (
          !namesDiscarded &&
          (media.op === "create" ? fields.linkedId : fields.placeId) !==
            row.entity_id
        )
          continue;
        if (media.op === "create") {
          const cached = await db.getFirstAsync<{
            local_display_path: string | null;
            local_thumb_path: string | null;
          }>(
            "SELECT local_display_path, local_thumb_path FROM media WHERE id = ?",
            media.entity_id,
          );
          if (cached?.local_display_path)
            orphanedFiles.push(cached.local_display_path);
          if (cached?.local_thumb_path)
            orphanedFiles.push(cached.local_thumb_path);
          await db.runAsync("DELETE FROM media WHERE id = ?", media.entity_id);
        } else {
          await db.runAsync(
            "UPDATE media SET linked_type = 'none', linked_id = NULL WHERE id = ? AND linked_id = ?",
            media.entity_id,
            row.entity_id,
          );
        }
        await db.runAsync("DELETE FROM outbox WHERE seq = ?", media.seq);
      }
    }
    await db.runAsync("DELETE FROM outbox WHERE seq = ?", seq);
  });
  // File IO is not transactional, so it happens after the commit: a failed
  // unlink must not resurrect the op the user just discarded.
  for (const path of orphanedFiles) {
    await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => {});
  }
  notifyMirrorChanged();
}

/**
 * Send the rest of a rejected edit, without the field the server objected to.
 *
 * An outbox op carries every field one edit dirtied, and the API validates the
 * whole payload — so one bad number takes a paragraph of notes down with it,
 * and the screen then showed a rejection about a grade above a change the user
 * had mostly got right. The good fields are re-queued as an ordinary edit; the
 * dropped ones are gone, which the confirm says, because the user is reading
 * them in the sheet as they decide.
 *
 * Not a shelve: a value the SERVER refuses is not a value we can offer to put
 * back later (see `shelfTarget`), so keeping a receipt for it would be a row
 * whose only verb manufactures this same rejection again.
 */
export async function retryWithoutFields(
  seq: number,
  drop: string[],
): Promise<void> {
  const db = await getSyncDb();
  const row = await db.getFirstAsync<ParkedRow>(
    "SELECT * FROM outbox WHERE seq = ?",
    seq,
  );
  if (!row?.fields_json) return;
  const fields = JSON.parse(row.fields_json) as Record<string, unknown>;
  for (const field of drop) delete fields[field];
  // Nothing left to send: this is a discard, and going through that path takes
  // the optimistic mirror row and the op lineage with it.
  if (Object.keys(fields).length === 0) {
    await discardParkedOp(seq);
    return;
  }
  await db.runAsync(
    "UPDATE outbox SET fields_json = ?, state = 'queued', error_json = NULL WHERE seq = ?",
    JSON.stringify(fields),
    seq,
  );
  notifyMirrorChanged();
  void requestSync();
}

/**
 * Recreate from a deadRemote op (DESIGN.md): the server deleted the row, but the
 * user's edits are still here — one tap re-creates the entity with a FRESH id
 * and then discards the dead op.
 *
 * TWO SOURCES, and the second is why an UPDATE works at all. A CREATE op
 * carries its whole payload, so the op alone rebuilds it. An UPDATE carries
 * only what it dirtied — never coordinates, and a place without those is not a
 * place — so the rebuild reads the phone's own mirror row and lays the pending
 * edit over it. That copy is only here until the next delta pull applies the
 * tombstone, which is exactly what `hasLocalRow` reports and what the screen
 * gates the verb on.
 *
 * A LINK is not recreatable and deliberately so: it has no payload of its own,
 * and both its endpoints may since have been deleted. It falls through to the
 * discard below.
 */
export async function recreateFromDeadRemote(
  seq: number,
): Promise<string | null> {
  const parked = await listParkedOps();
  const op = parked.find((entry) => entry.seq === seq);
  const fields = op?.fields ?? {};
  if (!op) return null;

  if (op.entity === "place") {
    const existing = await getMirrorPlace(op.entityId);
    if (existing) {
      const merged = { ...existing, ...fields } as Record<string, unknown>;
      const pick = <T>(key: string): T | null =>
        (merged[key] ?? null) as T | null;
      // `Number(undefined)` would put NaN in a NOT NULL REAL column: the
      // insert throws, the op stays parked, and Recreate is permanently broken
      // for it until Discard. The mirror row supplies the coordinates, so this
      // only bites if that row went too — in which case there is nothing to
      // rebuild and the discard below is the honest answer.
      const latitude = Number(merged.latitude);
      const longitude = Number(merged.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        await discardParkedOp(seq);
        return null;
      }
      const newId = await createPlaceLocal({
        name:
          typeof merged.name === "string" ? merged.name : t`Recovered place`,
        latitude,
        longitude,
        altNames: Array.isArray(merged.altNames)
          ? merged.altNames.filter(
              (alt): alt is string => typeof alt === "string",
            )
          : [],
        notes: pick<string>("notes"),
        gaugeId: pick<string>("gaugeId"),
        elevation:
          typeof merged.elevation === "number" ? merged.elevation : null,
        points: Array.isArray(merged.points)
          ? (merged.points as PlacePoint[])
          : [],
        // The recovered copy keeps the type it had. Falling back to Canyon
        // would file a recovered campsite under canyons — a recovery that
        // quietly changes what the thing IS is worse than one that fails.
        placeTypeId:
          typeof merged.placeTypeId === "string" && merged.placeTypeId
            ? merged.placeTypeId
            : SYSTEM_PLACE_TYPE_IDS.canyon,
        // Every field value in one go.
        fieldValues: asFieldValues(merged.fieldValues),
      });
      await dropOp(seq);
      return newId;
    }
  }

  // Nothing to rebuild from. The screen does not offer Recreate in this case
  // (`hasLocalRow`), so reaching here means the row went between the list and
  // the tap — discard rather than pretend.
  await discardParkedOp(seq);
  return null;
}

/** Remove a parked op once its work has been carried somewhere else. */
async function dropOp(seq: number): Promise<void> {
  const db = await getSyncDb();
  await db.runAsync("DELETE FROM outbox WHERE seq = ?", seq);
  notifyMirrorChanged();
}

/**
 * "Keep my version": the user's text is already the account's, so this only
 * deletes the earlier text — the only copy. Conflict entries never expire (a
 * countdown to silent deletion would violate fail-loudly), so the table shrinks
 * only when the user says so.
 */
export async function dismissShelfEntry(id: number): Promise<void> {
  const db = await getSyncDb();
  await db.runAsync("DELETE FROM conflict_shelf WHERE id = ?", id);
}
