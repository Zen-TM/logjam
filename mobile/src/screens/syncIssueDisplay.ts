// Copy for the Account sync issues screen. Pure, and separate from the screen,
// because most of what this file decides is a claim about the user's data:
// whether a change can still be saved, what discarding costs, and — in
// `previewValue` — which of an op's own field values may be drawn at all. A
// boundary with no test is a boundary that quietly stops holding.
//
// The screen's job is to answer five questions per row, in order: which of my
// things, what was I trying to do, why did it fail, can I fix it, and what
// happens if I ignore it. Everything below exists to answer one of them.
import {
  fieldValueLabel,
  invalidPlaceFields,
  isLengthField,
  isTransientSyncError,
  lengthToInput,
  lengthUnitLabel,
  plural,
  trimNumber,
  SOURCES_FIELD_KEY,
  SYSTEM_FIELD_DEFS,
  t,
} from "@logjam/shared";

import type { ParkedOp, ShelfEntry } from "../sync/syncIssues";
import type { OutboxEntity } from "../sync/outboxTables";
import { relativeTime } from "./syncHealth";

/**
 * Field names in the user's words. The shelf stores the PROTOCOL field name,
 * which is a column to us and nothing at all to the reader — "Place · vGrade"
 * was the whole of a row's title. Anything not listed falls back to the raw
 * name rather than being hidden: an unlabelled field is a copy gap, not a
 * reason to withhold what the user typed.
 */
const FIELD_LABEL: Record<string, { lower: string; capital: string }> = {
  name: { lower: t`name`, capital: t`Name` },
  altNames: { lower: t`other names`, capital: t`Other names` },
  notes: { lower: t`notes`, capital: t`Notes` },
  gaugeId: { lower: t`river gauge`, capital: t`River gauge` },
  points: { lower: t`points`, capital: t`Points` },
  // Keyed by FIELD KEY now, because the seven grades are field values rather
  // than columns — same words, one level in.
  num_abseils: { lower: t`abseil count`, capital: t`Abseil count` },
  longest_abseil: { lower: t`longest abseil`, capital: t`Longest abseil` },
  v_grade: { lower: t`water grade`, capital: t`Water grade` },
  a_grade: { lower: t`difficulty grade`, capital: t`Difficulty grade` },
  commitment: { lower: t`commitment grade`, capital: t`Commitment grade` },
  aca_technical: {
    lower: t`ACA technical grade`,
    capital: t`ACA technical grade`,
  },
  aca_water: { lower: t`ACA water grade`, capital: t`ACA water grade` },
  aca_time: { lower: t`ACA time grade`, capital: t`ACA time grade` },
  aca_risk: { lower: t`ACA risk rating`, capital: t`ACA risk rating` },
  quality: { lower: t`star rating`, capital: t`Star rating` },
  hours: { lower: t`trip time`, capital: t`Trip time` },
  date: { lower: t`date`, capital: t`Date` },
  endDate: { lower: t`end date`, capital: t`End date` },
  displayName: { lower: t`title`, capital: t`Title` },
  types: { lower: t`trip type`, capital: t`Trip type` },
  customFields: { lower: t`attributes`, capital: t`Attributes` },
  placeIds: { lower: t`linked places`, capital: t`Linked places` },
  elevation: { lower: t`elevation`, capital: t`Elevation` },
  symbol: { lower: t`symbol`, capital: t`Symbol` },
  color: { lower: t`colour`, capital: t`Colour` },
  latitude: { lower: t`position`, capital: t`Position` },
  longitude: { lower: t`position`, capital: t`Position` },
};

/**
 * Fields whose VALUE must never be rendered (guard:
 * mobile/src/screens/syncIssueDisplay.test.ts), whatever the op happens to
 * carry. A parked place create holds latitude/longitude, and this screen is
 * exactly the kind of page that ends up in a screenshot attached to a bug
 * report — which is the reason shared/DESIGN.md §13 keeps coordinates off lists
 * entirely.
 */
const UNRENDERABLE_FIELDS = new Set(["latitude", "longitude"]);

/** The listed field keys, for the guard in syncIssueDisplay.test.ts. */
export const FIELD_LABEL_KEYS = Object.keys(FIELD_LABEL);

export function fieldLabel(field: string): string {
  return FIELD_LABEL[field]?.lower ?? field;
}

/** The label opening a line or a sentence: a message of its own, not the lower-case one with its first letter changed by code. */
export function capitalFieldLabel(field: string): string {
  return (
    FIELD_LABEL[field]?.capital ??
    field.charAt(0).toUpperCase() + field.slice(1)
  );
}

function addNamedTitle(entity: OutboxEntity, name: string): string {
  switch (entity) {
    case "place":
      return t`Couldn't add place “${name}”`;
    case "placeType":
      return t`Couldn't add place type “${name}”`;
    case "tripLog":
      return t`Couldn't add trip “${name}”`;
    case "placeLink":
      return t`Couldn't add link between places “${name}”`;
    case "route":
      return t`Couldn't add route “${name}”`;
    case "customFieldDef":
      return t`Couldn't add attribute “${name}”`;
    case "notification":
      return t`Couldn't add notification “${name}”`;
    case "media":
      return t`Couldn't add photo or file “${name}”`;
    default:
      return t`Couldn't add ${entity} “${name}”`;
  }
}

function addUnnamedTitle(entity: OutboxEntity): string {
  switch (entity) {
    case "place":
      return t`Couldn't add a new place`;
    case "placeType":
      return t`Couldn't add a new place type`;
    case "tripLog":
      return t`Couldn't add a new trip`;
    case "placeLink":
      return t`Couldn't add a new link between places`;
    case "route":
      return t`Couldn't add a new route`;
    case "customFieldDef":
      return t`Couldn't add a new attribute`;
    case "notification":
      return t`Couldn't add a new notification`;
    case "media":
      return t`Couldn't add a new photo or file`;
    default:
      return t`Couldn't add a new ${entity}`;
  }
}

function updateUnnamedTitle(entity: OutboxEntity): string {
  switch (entity) {
    case "place":
      return t`Couldn't save your changes to a place`;
    case "placeType":
      return t`Couldn't save your changes to a place type`;
    case "tripLog":
      return t`Couldn't save your changes to a trip`;
    case "placeLink":
      return t`Couldn't save your changes to a link between places`;
    case "route":
      return t`Couldn't save your changes to a route`;
    case "customFieldDef":
      return t`Couldn't save your changes to an attribute`;
    case "notification":
      return t`Couldn't save your changes to a notification`;
    case "media":
      return t`Couldn't save your changes to a photo or file`;
    default:
      return t`Couldn't save your changes to a ${entity}`;
  }
}

function deleteUnnamedTitle(entity: OutboxEntity): string {
  switch (entity) {
    case "place":
      return t`Couldn't delete a place`;
    case "placeType":
      return t`Couldn't delete a place type`;
    case "tripLog":
      return t`Couldn't delete a trip`;
    case "placeLink":
      return t`Couldn't delete a link between places`;
    case "route":
      return t`Couldn't delete a route`;
    case "customFieldDef":
      return t`Couldn't delete an attribute`;
    case "notification":
      return t`Couldn't delete a notification`;
    case "media":
      return t`Couldn't delete a photo or file`;
    default:
      return t`Couldn't delete a ${entity}`;
  }
}

function syncUnnamedTitle(entity: OutboxEntity): string {
  switch (entity) {
    case "place":
      return t`Couldn't sync a place`;
    case "placeType":
      return t`Couldn't sync a place type`;
    case "tripLog":
      return t`Couldn't sync a trip`;
    case "placeLink":
      return t`Couldn't sync a link between places`;
    case "route":
      return t`Couldn't sync a route`;
    case "customFieldDef":
      return t`Couldn't sync an attribute`;
    case "notification":
      return t`Couldn't sync a notification`;
    case "media":
      return t`Couldn't sync a photo or file`;
    default:
      return t`Couldn't sync a ${entity}`;
  }
}

/** What to call the thing this op is about. Resolved when the op is loaded —
 *  an update carries no name of its own (`entityName` in syncIssues.ts). */
function opName(op: ParkedOp): string | null {
  return op.entityName && op.entityName.length > 0 ? op.entityName : null;
}

/**
 * The row's headline: what the user tried to do, as a sentence about their
 * thing rather than a log line about database columns.
 */
export function opTitle(op: ParkedOp): string {
  const name = opName(op);
  if (op.entity === "media") {
    if (op.op === "delete") {
      return name
        ? t`Couldn't remove “${name}”`
        : t`Couldn't remove a photo or file`;
    }
    return name
      ? t`Couldn't upload “${name}”`
      : t`Couldn't upload a photo or file`;
  }
  switch (op.op) {
    case "create":
      return name ? addNamedTitle(op.entity, name) : addUnnamedTitle(op.entity);
    case "update":
      return name
        ? t`Couldn't save your changes to “${name}”`
        : updateUnnamedTitle(op.entity);
    case "delete":
      return name
        ? t`Couldn't delete “${name}”`
        : deleteUnnamedTitle(op.entity);
    case "markRead":
    case "markUnread":
      return t`Couldn't update a notification`;
    default:
      return name ? t`Couldn't sync “${name}”` : syncUnnamedTitle(op.entity);
  }
}

export type IssueAdvice = {
  /** One sentence: why it failed, in terms the reader can act on. */
  line: string;
  /** False when trying again can only park it a second time (shared/DESIGN.md §7 — a verb that
   *  can only refuse is ABSENT, not disabled). */
  canRetry: boolean;
  /** What to do about it, for the sheet, where there is room for a second
   *  sentence. Absent when the cause line already says it. */
  hint?: string;
};

function deadRemoteLine(entity: OutboxEntity): string {
  switch (entity) {
    case "place":
      return t`This place was deleted on another device while you were editing it.`;
    case "placeType":
      return t`This place type was deleted on another device while you were editing it.`;
    case "tripLog":
      return t`This trip was deleted on another device while you were editing it.`;
    case "placeLink":
      return t`This link between places was deleted on another device while you were editing it.`;
    case "route":
      return t`This route was deleted on another device while you were editing it.`;
    case "customFieldDef":
      return t`This attribute was deleted on another device while you were editing it.`;
    case "notification":
      return t`This notification was deleted on another device while you were editing it.`;
    case "media":
      return t`This photo or file was deleted on another device while you were editing it.`;
    default:
      return t`This ${entity} was deleted on another device while you were editing it.`;
  }
}

export function opAdvice(op: ParkedOp): IssueAdvice {
  if (op.state === "deadRemote") {
    return {
      line: deadRemoteLine(op.entity),
      canRetry: false,
    };
  }
  const error = op.error;
  if (!error) {
    // No reason recorded. Retry is offered, because the alternative is telling
    // the user it is permanent on no evidence and inviting them to discard work.
    return { line: t`This change couldn't be saved.`, canRetry: true };
  }
  if (error.code === 0) {
    // An upload that threw on this phone five times with no status at all
    // (flush.ts): nothing refused it and no day went by, so neither sentence
    // below is true of it.
    return { line: t`This keeps failing on this phone.`, canRetry: true };
  }
  if (isTransientSyncError(error.code)) {
    // ONE line for every temporary refusal: a 503 and a 429 are different
    // faults to us and the same fact to the reader.
    //
    // It only reaches this screen after the account has answered no for a day
    // (`shouldGiveUpOnSyncOp`, applied in flush.ts), and the copy says exactly
    // that. Blaming signal would be misleading, as an unanswered send does not
    // park here.
    return {
      line: t`Your account kept turning this down for a day.`,
      canRetry: true,
      hint: t`Nothing is wrong with the change itself, and Logjam GPS has stopped trying on its own. It stays here until you try again.`,
    };
  }
  // The server wrote this sentence for the user (shared/DESIGN.md §11): it is
  // shown as it is, never reworded or guessed at from the op's fields. Ours is
  // only for an op parked with none.
  return { line: error.sentence ?? CANT_SAVE, canRetry: false };
}

const CANT_SAVE = t`This change can't be saved as it is.`;

/**
 * Whether "Recreate" will actually recreate something, rather than quietly
 * discarding (`recreateFromDeadRemote` falls back to a discard for anything it
 * cannot rebuild). Recreating an entity without payload or mirror row would
 * delete the change instead.
 *
 * Places only. A CREATE op carries its whole payload; an UPDATE carries only
 * what it dirtied, so that rebuild needs the phone's own copy of the row.
 * (A link is not recreatable at all — it has no payload of its own and its
 * endpoints may be gone.)
 */
export function canRecreate(op: ParkedOp): boolean {
  if (op.state !== "deadRemote") return false;
  // A place UPDATE carries only what it dirtied — never coordinates — so the
  // rebuild needs the phone's own copy of the row, which survives only until
  // the next delta pull applies the tombstone. A create op carries everything,
  // and either way the mirror row is what `recreateFromDeadRemote` reads.
  if (op.entity === "place") return op.hasLocalRow;
  return false;
}

/**
 * The fields of a REJECTED edit that the server would refuse again, when we can
 * tell — the whole of "send the rest".
 *
 * We can tell because the range rules are in `shared/` and the client runs the
 * same ones (`invalidPlaceFields`). No message parsing: the server's sentence
 * is English for a person, shown as it is, and a client that read it would
 * break the day someone reworded it.
 *
 * Empty means "can't tell", not "nothing is wrong" — an unknown-field rejection
 * or a server-side rule looks exactly like this, and the caller must offer
 * nothing (guard: mobile/src/screens/syncIssueDisplay.test.ts) rather than
 * re-send an edit that will park again.
 */
export function rejectedFields(op: ParkedOp): string[] {
  if (op.state !== "blocked" || op.entity !== "place" || !op.fields) return [];
  if (op.error && isTransientSyncError(op.error.code)) return [];
  // The SYSTEM definitions only. A value under a user definition can be out of
  // range too, but its bounds live server-side — and answering "can't tell"
  // there is the honest outcome: this function's empty result already means
  // exactly that, and the caller offers nothing rather than re-sending an edit
  // that would park again.
  return invalidPlaceFields(op.fields, SYSTEM_FIELD_DEFS);
}

/**
 * The fields of a rejected edit that would still be accepted, and are worth
 * sending on their own. Empty when there is nothing to salvage or nothing to
 * drop — in both cases "send the rest" is not a thing to offer.
 */
export function salvageableFields(op: ParkedOp): string[] {
  const rejected = new Set(rejectedFields(op));
  if (rejected.size === 0 || !op.fields) return [];
  return Object.keys(op.fields).filter((field) => !rejected.has(field));
}

/**
 * The fields the op was carrying, for reading — "your changes" named.
 *
 * Shows the actual edit the user must decide the fate of (`fields` is the
 * dirty set for an update, the payload for a create) rather than only a
 * generic error sentence.
 *
 * PRIVACY: values go through `previewValue`, which refuses coordinates; a
 * create op carries them and this screen is the one that ends up in a
 * screenshot (shared/DESIGN.md §13). Media's fields are bookkeeping — filename only.
 */
export type OpChange = { label: string; value: string; rejected: boolean };

export function opChanges(op: ParkedOp): OpChange[] {
  const fields = op.fields;
  if (!fields) return [];
  if (op.entity === "media") {
    const filename = fields.filename;
    return typeof filename === "string"
      ? [{ label: t`File`, value: filename, rejected: false }]
      : [];
  }
  // Which line the rejection is ABOUT. Without it the sheet showed two changes
  // over one complaint and left the reader to guess which had caused it.
  const rejected = new Set(rejectedFields(op));
  const changes: OpChange[] = [];
  for (const [field, value] of Object.entries(fields)) {
    // A create's own id and its link ids are plumbing, not something the user
    // typed; a coordinate renders as "(hidden)" and says nothing either.
    if (field === "id" || field.endsWith("Id") || field.endsWith("Ids"))
      continue;
    if (UNRENDERABLE_FIELDS.has(field)) continue;
    // `fieldValues` is ONE field on the wire but several things to a reader, so
    // it is expanded into a line per value. They share the blob's rejected
    // state, because that is the truth: the server refused the whole column and
    // "send the rest" cannot resend half of it — but the reader still gets to
    // see WHICH value the complaint is about, which is the whole point of
    // marking a line at all.
    if (field === "fieldValues" && value && typeof value === "object") {
      const values = value as Record<string, unknown>;
      for (const [key, inner] of Object.entries(values)) {
        // Other internal `_`-prefixed entries are not something the user typed.
        // `_sources` is, but the blob carries it whole on every edit, so it is
        // a line only when this edit changed it (below).
        if (key.startsWith("_")) continue;
        changes.push({
          label: capitalFieldLabel(key),
          value: fieldValueText(key, inner),
          rejected: rejected.has("fieldValues"),
        });
      }
      // An update with no base to compare against cannot say what it changed.
      const base = op.baseFields?.fieldValues as
        | Record<string, unknown>
        | undefined;
      const was = base?.[SOURCES_FIELD_KEY];
      const now = values[SOURCES_FIELD_KEY];
      if (
        (op.op === "create" || base !== undefined) &&
        JSON.stringify(now ?? null) !== JSON.stringify(was ?? null)
      )
        changes.push({
          label: t`Sources`,
          value: sourcesText(now),
          rejected: rejected.has("fieldValues"),
        });
      continue;
    }
    changes.push({
      // Sentence case, because this is a line of its own rather than a phrase
      // inside one ("Trip time: 6 hours", not "trip time: 6").
      label: capitalFieldLabel(field),
      value: fieldValueText(field, value),
      rejected: rejected.has(field),
    });
  }
  return changes;
}

function pointNames(points: unknown): string {
  const names = Array.isArray(points)
    ? points.flatMap((point: unknown) => {
        const name = (point as { name?: unknown } | null)?.name;
        return typeof name === "string" && name ? [name] : [];
      })
    : [];
  return names.length > 0 ? names.join(", ") : "None";
}

/** A place's sources for a line: their labels (the links are long and say
 *  nothing at a glance), or "none" once the last one is gone. */
function sourcesText(sources: unknown): string {
  const labels = Array.isArray(sources)
    ? sources.flatMap((pair) =>
        Array.isArray(pair) && typeof pair[0] === "string" && pair[0]
          ? [pair[0]]
          : [],
      )
    : [];
  return labels.length > 0 ? labels.join(", ") : "None";
}

/**
 * A field's value with its unit, where the number alone is a riddle.
 *
 * "Trip time: 6" is not a fact about anything, and the rest of the app never
 * shows these bare either (the place screen labels them HOURS and LONGEST
 * DROP). Only the fields whose unit is not in their own name are listed — an
 * abseil count is a count. A lettered grade reads as its letters.
 */
function fieldValueText(field: string, value: unknown): string {
  if (typeof value === "number") {
    // A lettered grade is stored as its rank: "C2" reads 5 to nobody.
    const word = fieldValueLabel(field, value);
    if (word !== undefined) return word;
    if (field === "hours") return plural(value, "# hour", "# hours");
    if (isLengthField(field))
      return `${trimNumber(lengthToInput(value))} ${lengthUnitLabel()}`;
    if (field === "quality") return `${value}/5`;
  }
  return previewValue(field, value);
}

/**
 * Which entity this op is about, when the app has a screen for it — the
 * "open it and fix it" the permanent-failure hint promises. Without this the
 * hint names an action the user then has to go and find; with it the sheet
 * offers it where they are reading.
 *
 * Waypoints, routes and media are absent deliberately: none has a screen that
 * can be pushed from here, and a row that navigates nowhere is worse than none.
 */
export function opTarget(
  op: ParkedOp,
): { kind: "place" | "trip"; id: string } | null {
  if (op.op === "delete") return null;
  if (op.entity === "place") return { kind: "place", id: op.entityId };
  if (op.entity === "tripLog") return { kind: "trip", id: op.entityId };
  return null;
}

/**
 * What discarding actually costs, per entity — because the two are different and
 * a confirm dialog that describes the wrong one is worse than a vague one.
 *
 * Neither promises a copy anywhere any more: discarding no longer shelves what
 * was typed (see `discardParkedOp`), so this dialog is the last place the cost
 * can be stated, and the sheet behind it has just shown the user the change.
 */
export function discardExplanation(op: ParkedOp): string {
  if (op.entity === "media") {
    return t`The waiting upload is deleted from this phone. The original file is untouched.`;
  }
  return t`What you typed is deleted from this phone. It can't be got back.`;
}

function shelfTitleWithoutName(capitalLabel: string, entity: string): string {
  switch (entity) {
    case "place":
      return t`${capitalLabel} on a place changed on two devices`;
    case "placeType":
      return t`${capitalLabel} on a place type changed on two devices`;
    case "tripLog":
      return t`${capitalLabel} on a trip changed on two devices`;
    case "placeLink":
      return t`${capitalLabel} on a link between places changed on two devices`;
    case "route":
      return t`${capitalLabel} on a route changed on two devices`;
    case "customFieldDef":
      return t`${capitalLabel} on an attribute changed on two devices`;
    case "notification":
      return t`${capitalLabel} on a notification changed on two devices`;
    case "media":
      return t`${capitalLabel} on a photo or file changed on two devices`;
    default:
      return t`${capitalLabel} on a ${entity} changed on two devices`;
  }
}

/**
 * A conflict's headline: another device changed the same thing the user did.
 * Short on purpose: the row shows two lines, and the thing's name, which says
 * which one, must survive at the largest text size. Neutral on who "won"; the
 * sheet says it (`shelfExplanation`). The verb is past tense, so it needs no
 * agreement with a plural field label.
 */
export function shelfTitle(entry: ShelfEntry): string {
  const capitalLabel = capitalFieldLabel(entry.field);
  if (entry.entityName) {
    return t`${capitalLabel} for “${entry.entityName}” changed on two devices`;
  }
  return shelfTitleWithoutName(capitalLabel, entry.entity);
}

/** The supporting line: what the user's text replaced, and how long ago. */
export function shelfSubtitle(entry: ShelfEntry, now: number): string {
  const when = relativeTime(entry.at, now);
  if (entry.serverValue === null) return t`Yours was saved · ${when}`;
  return t`Replaced: ${readableValue(entry.field, entry.serverValue)} · ${when}`;
}

/**
 * What happened, in one sentence.
 *
 * The screen's hardest question, and the answer is the opposite of "where did
 * my text go": a shelf entry is a conflict receipt, so the push was APPLIED and
 * the user's text is the account's. What is gone is the other device's text,
 * and this entry holds the only copy. Nothing expires it, so nothing here
 * promises a deadline.
 */
export function shelfExplanation(entry: ShelfEntry): string {
  if (entry.changedSince) {
    return t`This was changed again after your version was saved. The earlier text is still here.`;
  }
  if (entry.serverValue === null) {
    return t`Your version was saved. Another device had changed this item in the meantime.`;
  }
  return t`Your version was saved. It replaced a different one that another device wrote.`;
}

function restoreGoneReason(entity: string): string {
  switch (entity) {
    case "place":
      return t`The place this belonged to has been deleted, so there's nothing to restore it into.`;
    case "placeType":
      return t`The place type this belonged to has been deleted, so there's nothing to restore it into.`;
    case "tripLog":
      return t`The trip this belonged to has been deleted, so there's nothing to restore it into.`;
    case "placeLink":
      return t`The link between places this belonged to has been deleted, so there's nothing to restore it into.`;
    case "route":
      return t`The route this belonged to has been deleted, so there's nothing to restore it into.`;
    case "customFieldDef":
      return t`The attribute this belonged to has been deleted, so there's nothing to restore it into.`;
    case "notification":
      return t`The notification this belonged to has been deleted, so there's nothing to restore it into.`;
    case "media":
      return t`The photo or file this belonged to has been deleted, so there's nothing to restore it into.`;
    default:
      return t`The ${entity} this belonged to has been deleted, so there's nothing to restore it into.`;
  }
}

/**
 * Why the earlier version can't be put back. Shown INSTEAD of the verb, never under a
 * dimmed one: both reasons mean the write would park as a fresh stuck op, and a
 * recovery action that manufactures a new sync issue is worse than none.
 */
export function restoreBlockReason(entry: ShelfEntry): string {
  switch (entry.restoreBlock) {
    case "gone":
      // Names the KIND, because the shelf row records it and "the thing this
      // belonged to" is the sentence you write when you have not looked.
      return restoreGoneReason(entry.entity);
    case "unsupported":
      return t`This one can't be restored automatically — make the change again yourself.`;
    case "nothing":
      return t`There was nothing there before, so there's no earlier version to restore.`;
    default:
      return "";
  }
}

/** What restoring the earlier version does, for the row's subtitle. */
export function restoreSubtitle(): string {
  return t`Replaces yours, on every device.`;
}

/**
 * What restoring costs, for the confirm — it is a clobber, not a merge, and
 * after it nothing anywhere records the value it replaced.
 *
 * So the dialog QUOTES that value (the user's own). This is the point of no
 * return for it, the sheet that was showing both has closed behind the dialog,
 * and "replaces what your account holds now" names no text the user can weigh.
 * Bulk can't quote (there are N of them), so it says how many instead — and
 * Keep both is the way out that costs nothing, which is why it sits next to
 * Restore in the sheet.
 */
export function restoreConfirmBody(count: number, replacing?: string): string {
  if (count === 1) {
    return replacing
      ? t`The earlier version goes back into your account, on every device you're signed in on. It replaces “${truncate(replacing)}”, which is then gone.`
      : t`The earlier version goes back into your account, on every device you're signed in on.`;
  }
  return t`Those ${count} earlier versions go back into your account, on every device you're signed in on. What each one replaces is gone.`;
}

/**
 * What "Keep my version" costs: the earlier text is deleted, and it is the only
 * copy. Quoted for the same reason as `restoreConfirmBody`.
 */
export function keepMineConfirmBody(replaced: string): string {
  return t`Your version stays. The earlier one, “${truncate(replaced)}”, is deleted.`;
}

/** Long values are quoted in a system dialog, which has no room for an essay. */
function truncate(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Whether there is an earlier version to keep, quote or restore. */
export function hasEarlierVersion(entry: ShelfEntry): boolean {
  return entry.serverValue !== null;
}

/**
 * Any field value as a person reads it: text as it is, a list joined, an
 * attributes blob as "Label: value" lines. Used where a dialog quotes the text
 * it is about to delete, whatever type the field is.
 */
export function readableValue(field: string, value: unknown): string {
  if (UNRENDERABLE_FIELDS.has(field)) return "(hidden)";
  if (field === "points") return previewValue(field, value);
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !key.startsWith("_"))
      .map(([key, inner]) => {
        return `${capitalFieldLabel(key)}: ${fieldValueText(key, inner)}`;
      })
      .join("; ");
  }
  return previewValue(field, value);
}

/** A shelved or parked field value, rendered for reading — never a coordinate. */
export function previewValue(field: string, value: unknown): string {
  if (UNRENDERABLE_FIELDS.has(field)) return "(hidden)";
  if (value === null || value === undefined) return "(empty)";
  // Their names alone: each point holds a coordinate.
  if (field === "points") return pointNames(value);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/**
 * The confirm body for discarding a SELECTION, as ONE function over the counts.
 *
 * Three different things wear one button here: a stuck edit (its text deleted),
 * a stuck upload (its cached copy deleted from the phone) and an earlier version (the
 * last record of it, gone). A sentence true of one of them is false about the
 * other two, and counts that vary independently make copy assembled from
 * clauses read like a filled-in template — same rule, and same shape, as
 * `saved/bulkDeleteConfirm.ts`.
 */
export function bulkDiscardBody({
  editCount,
  uploadCount,
  lostCount,
}: {
  /** Stuck ops carrying text the user typed. */
  editCount: number;
  /** Stuck media ops — a cached file, deleted. */
  uploadCount: number;
  /** Conflicts kept as the user's version: the earlier text, deleted. */
  lostCount: number;
}): string {
  const clauses: string[] = [];
  if (editCount > 0) {
    clauses.push(
      plural(
        editCount,
        "One change is dropped and what you typed is deleted.",
        "# changes are dropped and what you typed is deleted.",
      ),
    );
  }
  if (uploadCount > 0) {
    clauses.push(
      plural(
        uploadCount,
        "One waiting upload is deleted from this phone, original untouched.",
        "# waiting uploads are deleted from this phone, originals untouched.",
      ),
    );
  }
  if (lostCount > 0) {
    clauses.push(
      plural(
        lostCount,
        "One earlier version is deleted — it is the only copy left. Yours stays.",
        "# earlier versions are deleted — they are the only copies left. Yours stay.",
      ),
    );
  }
  if (clauses.length === 0) return t`Nothing is selected.`;
  return clauses.join(" ");
}

/**
 * The bulk bar's count line. It carries the TALLIES the group verbs act on, the
 * way the inbox's carries the unread count: each button in the bar acts on a
 * SUBSET of the selection, and the only honest way to show which is to say how
 * many before it is pressed.
 *
 * The line SHEDS the total when both verbs are live, and that is measured, not
 * stylistic: with two extras the bar holds five controls, and
 * "2 selected · 1 to try again · 1 restore" truncated to "2 selected · 1 to try again · …" on
 * small screens — losing the one tally the user could not otherwise work out. The
 * total is legible from the ticks; what each button will touch is not.
 */
export function selectionCountLabel({
  selected,
  retryCount,
  restoreCount,
}: {
  selected: number;
  /** Stuck ops a retry could still land. */
  retryCount: number;
  /** Earlier versions that can be put back. */
  restoreCount: number;
}): string {
  const verbs: string[] = [];
  if (retryCount > 0)
    verbs.push(plural(retryCount, "# to try again", "# to try again"));
  if (restoreCount > 0)
    verbs.push(plural(restoreCount, "# restore", "# restore"));
  if (verbs.length === 2) return verbs.join(" · ");
  return [t`${selected} selected`, ...verbs].join(" · ");
}
