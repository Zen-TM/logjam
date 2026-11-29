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
  trimNumber,
  SOURCES_FIELD_KEY,
  SYSTEM_FIELD_DEFS,
  t,
} from "@logjam/shared";

import type { ParkedOp, ShelfEntry } from "../sync/syncIssues";
import { relativeTime } from "./syncHealth";

/**
 * The kinds, in the user's words. Lower case because every string here is a
 * SENTENCE about the user's thing ("Couldn't upload …", "Your notes on a
 * place") rather than a label — the capitalised `Attachment`/`Place` labels
 * this replaces only ever appeared in the old `Place “X” — update` row title.
 * Media is "photo or file" because that is what the user attached; "attachment"
 * is our word for the row that carries it.
 */
const ENTITY_NOUN: Record<string, string> = {
  place: "place",
  placeType: "place type",
  tripLog: "trip",
  // A LINK has no name of its own, so it is only ever the fallback subject
  // ("Couldn't delete a link between places") — which is exactly what it is.
  placeLink: "link between places",
  route: "route",
  customFieldDef: "attribute",
  notification: "notification",
  media: "photo or file",
};

/**
 * Field names in the user's words. The shelf stores the PROTOCOL field name,
 * which is a column to us and nothing at all to the reader — "Place · vGrade"
 * was the whole of a row's title. Anything not listed falls back to the raw
 * name rather than being hidden: an unlabelled field is a copy gap, not a
 * reason to withhold what the user typed.
 */
const FIELD_LABEL: Record<string, string> = {
  name: "name",
  altNames: "other names",
  notes: "notes",
  gaugeId: "river gauge",
  // Keyed by FIELD KEY now, because the seven grades are field values rather
  // than columns — same words, one level in.
  num_abseils: "abseil count",
  longest_abseil: "longest abseil",
  v_grade: "water grade",
  a_grade: "difficulty grade",
  commitment: "commitment grade",
  aca_technical: t`ACA technical grade`,
  aca_water: t`ACA water grade`,
  aca_time: t`ACA time grade`,
  aca_risk: t`ACA risk rating`,
  quality: "star rating",
  hours: "trip time",
  date: "date",
  displayName: "title",
  types: "trip type",
  customFields: "attributes",
  placeIds: "linked places",
  elevation: "elevation",
  symbol: "symbol",
  color: "colour",
  latitude: "position",
  longitude: "position",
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

export function fieldLabel(field: string): string {
  return FIELD_LABEL[field] ?? field;
}

function entityNoun(entity: string): string {
  return ENTITY_NOUN[entity] ?? entity;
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
  const subject = name ? `“${name}”` : `a ${entityNoun(op.entity)}`;
  if (op.entity === "media") {
    return op.op === "delete"
      ? `Couldn't remove ${subject}`
      : `Couldn't upload ${subject}`;
  }
  switch (op.op) {
    case "create":
      return name
        ? `Couldn't add ${entityNoun(op.entity)} ${subject}`
        : `Couldn't add a new ${entityNoun(op.entity)}`;
    case "update":
      return `Couldn't save your changes to ${subject}`;
    case "delete":
      return `Couldn't delete ${subject}`;
    case "markRead":
    case "markUnread":
      return "Couldn't update a notification";
    default:
      return `Couldn't sync ${subject}`;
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

export function opAdvice(op: ParkedOp): IssueAdvice {
  if (op.state === "deadRemote") {
    return {
      line: `This ${entityNoun(op.entity)} was deleted on another device while you were editing it.`,
      canRetry: false,
    };
  }
  const error = op.error;
  if (!error) {
    // No reason recorded. Retry is offered, because the alternative is telling
    // the user it is permanent on no evidence and inviting them to discard work.
    return { line: "This change couldn't be saved.", canRetry: true };
  }
  if (error.code === 0) {
    // An upload that threw on this phone five times with no status at all
    // (flush.ts): nothing refused it and no day went by, so neither sentence
    // below is true of it.
    return { line: "This keeps failing on this phone.", canRetry: true };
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
      line: "Your account kept turning this down for a day.",
      canRetry: true,
      hint:
        "Nothing is wrong with the change itself, and Logjam GPS has stopped " +
        "trying on its own. It stays here until you try again.",
    };
  }
  // The server wrote this sentence for the user (shared/DESIGN.md §11): it is
  // shown as it is, never reworded or guessed at from the op's fields. Ours is
  // only for an op parked with none.
  return { line: error.sentence ?? CANT_SAVE, canRetry: false };
}

const CANT_SAVE = "This change can't be saved as it is.";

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
      ? [{ label: "File", value: filename, rejected: false }]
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
        const innerLabel = fieldLabel(key);
        changes.push({
          label: innerLabel.charAt(0).toUpperCase() + innerLabel.slice(1),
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
          label: "Sources",
          value: sourcesText(now),
          rejected: rejected.has("fieldValues"),
        });
      continue;
    }
    const label = fieldLabel(field);
    changes.push({
      // Sentence case, because this is a line of its own rather than a phrase
      // inside one ("Trip time: 6 hours", not "trip time: 6").
      label: label.charAt(0).toUpperCase() + label.slice(1),
      value: fieldValueText(field, value),
      rejected: rejected.has(field),
    });
  }
  return changes;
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
    if (field === "hours") return `${value} ${value === 1 ? "hour" : "hours"}`;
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
    return "The waiting upload is deleted from this phone. The original file is untouched.";
  }
  return "What you typed is deleted from this phone. It can't be got back.";
}

/**
 * A conflict's headline: another device changed the same thing the user did.
 * Short on purpose: the row shows two lines, and the thing's name, which says
 * which one, must survive at the largest text size. Neutral on who "won"; the
 * sheet says it (`shelfExplanation`). The verb is past tense, so it needs no
 * agreement with a plural field label.
 */
export function shelfTitle(entry: ShelfEntry): string {
  const label = fieldLabel(entry.field);
  const subject = entry.entityName
    ? `for “${entry.entityName}”`
    : `on a ${entityNoun(entry.entity)}`;
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${subject} changed on two devices`;
}

/** The supporting line: what the user's text replaced, and how long ago. */
export function shelfSubtitle(entry: ShelfEntry, now: number): string {
  const when = relativeTime(entry.at, now);
  if (entry.serverValue === null) return `Yours was saved · ${when}`;
  return `Replaced: ${readableValue(entry.field, entry.serverValue)} · ${when}`;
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
    return "This was changed again after your version was saved. The earlier text is still here.";
  }
  if (entry.serverValue === null) {
    return "Your version was saved. Another device had changed this item in the meantime.";
  }
  return "Your version was saved. It replaced a different one that another device wrote.";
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
      return `The ${entityNoun(entry.entity)} this belonged to has been deleted, so there's nothing to restore it into.`;
    case "unsupported":
      return "This one can't be restored automatically — make the change again yourself.";
    case "nothing":
      return "There was nothing there before, so there's no earlier version to restore.";
    default:
      return "";
  }
}

/** What restoring the earlier version does, for the row's subtitle. */
export function restoreSubtitle(): string {
  return "Replaces yours, on every device.";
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
    const quoted = replacing
      ? ` It replaces “${truncate(replacing)}”, which is then gone.`
      : "";
    return `The earlier version goes back into your account, on every device you're signed in on.${quoted}`;
  }
  return (
    `Those ${count} earlier versions go back into your account, on every device ` +
    "you're signed in on. What each one replaces is gone."
  );
}

/**
 * What "Keep my version" costs: the earlier text is deleted, and it is the only
 * copy. Quoted for the same reason as `restoreConfirmBody`.
 */
export function keepMineConfirmBody(replaced: string): string {
  return `Your version stays. The earlier one, “${truncate(replaced)}”, is deleted.`;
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
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !key.startsWith("_"))
      .map(([key, inner]) => {
        const label = fieldLabel(key);
        return `${label.charAt(0).toUpperCase()}${label.slice(1)}: ${fieldValueText(key, inner)}`;
      })
      .join("; ");
  }
  return previewValue(field, value);
}

/** A shelved or parked field value, rendered for reading — never a coordinate. */
export function previewValue(field: string, value: unknown): string {
  if (UNRENDERABLE_FIELDS.has(field)) return "(hidden)";
  if (value === null || value === undefined) return "(empty)";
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
      editCount === 1
        ? "One change is dropped and what you typed is deleted"
        : `${editCount} changes are dropped and what you typed is deleted`,
    );
  }
  if (uploadCount > 0) {
    clauses.push(
      uploadCount === 1
        ? "One waiting upload is deleted from this phone, original untouched"
        : `${uploadCount} waiting uploads are deleted from this phone, originals untouched`,
    );
  }
  if (lostCount > 0) {
    clauses.push(
      lostCount === 1
        ? "One earlier version is deleted — it is the only copy left. Yours stays"
        : `${lostCount} earlier versions are deleted — they are the only copies left. Yours stay`,
    );
  }
  if (clauses.length === 0) return "Nothing is selected.";
  return `${clauses.join(". ")}.`;
}

/**
 * The bulk bar's count line. It carries the TALLIES the group verbs act on, the
 * way the inbox's carries the unread count: each button in the bar acts on a
 * SUBSET of the selection, and the only honest way to show which is to say how
 * many before it is pressed.
 *
 * The line SHEDS the total when both verbs are live, and that is measured, not
 * stylistic: with two extras the bar holds five controls, and
 * "2 selected · 1 retry · 1 restore" truncated to "2 selected · 1 retry · …" on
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
  if (retryCount > 0) verbs.push(`${retryCount} retry`);
  if (restoreCount > 0) verbs.push(`${restoreCount} restore`);
  if (verbs.length === 2) return verbs.join(" · ");
  return [`${selected} selected`, ...verbs].join(" · ");
}
