// What the attribute form opens with, and when it starts over. Apart from the
// form so it can be tested: the form is a hook that is never unmounted between
// opens, so "which draft is this" is a decision, not a side effect of mounting.
import type {
  CustomFieldEntity,
  ScopedCustomFieldDef,
  TripLogCustomFieldType,
} from "@logjam/shared";

/** Everything the form holds while it is being filled in. */
export type FieldDraft = {
  label: string;
  type: TripLogCustomFieldType;
  bounded: boolean;
  min: string;
  max: string;
  appliesToAll: boolean;
  /** Place type ids for a place field, trip types (tags) for a trip field. */
  typeIds: string[];
};

/**
 * The identity of what the form is editing: a change in it re-seeds the draft.
 *
 * A NEW attribute's identity includes the place type it was opened from. With
 * one constant key for every "new", the draft seeded on first render would
 * persist after the user switched types, attaching the attribute to the wrong
 * type (Guard: fieldDraft.test.ts).
 *
 * Being CLOSED is an identity of its own, as for the place type form
 * (`placeTypeFormKey`): a label typed and abandoned with Cancel would otherwise
 * linger in the box on the next open (Guard: fieldDraft.test.ts).
 */
export function fieldFormKey(
  open: boolean,
  editing: ScopedCustomFieldDef | null,
  initialTypeId: string | undefined,
): string {
  if (!open) return "closed";
  return editing ? `edit:${editing.key}` : `new:${initialTypeId ?? ""}`;
}

/** The draft a given definition opens with. A NEW field opened from a place's
 *  own form starts scoped to that type — the user asked for it while filling in
 *  a canyon — and from Settings starts on all of them, where the answer is
 *  genuinely theirs to make. */
export function seedDraft(
  entity: CustomFieldEntity,
  editing: ScopedCustomFieldDef | null,
  initialTypeId: string | undefined,
): FieldDraft {
  return {
    label: editing?.label ?? "",
    type: editing?.type ?? "string",
    bounded: editing?.min != null,
    min: editing?.min != null ? String(editing.min) : "",
    max: editing?.max != null ? String(editing.max) : "",
    appliesToAll: editing ? editing.appliesToAllTypes : initialTypeId == null,
    typeIds: editing
      ? entity === "place"
        ? editing.placeTypeIds
        : editing.tripTypes
      : initialTypeId != null
        ? [initialTypeId]
        : [],
  };
}

/** What a save would keep of a draft: a range only on a bounded number, the
 *  types only when not every type, in any order. */
function savedShape(draft: FieldDraft): string {
  const bounded =
    (draft.type === "integer" || draft.type === "float") && draft.bounded;
  return JSON.stringify([
    draft.label,
    draft.type,
    bounded && [draft.min, draft.max],
    draft.appliesToAll || [...draft.typeIds].sort(),
  ]);
}

/** Whether the form holds anything the user changed: what a close would lose. */
export function fieldDraftDirty(draft: FieldDraft, seed: FieldDraft): boolean {
  return savedShape(draft) !== savedShape(seed);
}
