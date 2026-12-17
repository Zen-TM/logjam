import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import {
  buildCustomFieldDef,
  attributeDeleteConfirm,
  attributesHint,
  CUSTOM_FIELD_TYPES,
  distinctTripTypes,
  drawsYoursHeading,
  isSystemFieldDef,
  plural,
  SETTINGS_LIST,
  TRIP_TYPE_SUGGESTIONS,
  type ScopedCustomFieldDef,
  type TripLogCustomFieldType,
  t,
} from "@logjam/shared";

import { spacing, makeStyles, useTheme, muted } from "../theme";
import type { CustomFieldEntity } from "../api/queries";
import {
  countFieldValues,
  removeFieldDef,
  saveFieldDefs,
} from "./fieldDefsStore";
import { useMirrorPlaceTypes, useMirrorTrips } from "../sync/useSyncQueries";
import { tripTypeLabel } from "../logs/tripTypeMeta";
import {
  Button,
  ChipPicker,
  ErrorBanner,
  confirm,
  Field,
  FieldError,
  FormStack,
  Row,
  SectionHeader,
  ChipRail,
  TextField,
  SwitchRow,
} from "../ui";
import {
  fieldDraftDirty,
  fieldFormKey,
  seedDraft,
  type FieldDraft,
} from "./fieldDraft";

const listCopy = SETTINGS_LIST.copy;

/**
 * Manage the user's own custom field definitions — the mobile counterpart of the
 * web's account-level custom fields. One component for BOTH entities a field can
 * hang off (trip logs and places); they differ only in the nouns below and in
 * the route the API layer picks.
 *
 * Rendered as MODES of a sheet, never as its own sheet — either the entity's
 * edit form (you reached it from the form you were filling in) or the Settings
 * screen's fields sheet. Two bodies:
 *
 * - `CustomFieldList`: what exists, plus a way in to add or change one.
 * - `CustomFieldForm`: add/rename/retype one, and delete it.
 *
 * Nothing here is gated. Definitions are rows in the local mirror written
 * through the outbox (`fieldDefsStore.ts`), so adding, renaming and deleting a
 * field works with no account and with no signal, for everyone. Values and
 * definitions are both offline-first.
 *
 * A rename keeps the field's `key`, so stored values stay attached (that is why
 * renaming goes through the same whole-list save as adding). Deleting has its
 * own path because it also strips the orphaned values off every row that
 * carried one — counted up front, before the user confirms.
 */

/** The only per-entity difference in this file: what to call the rows. */
const ENTITY_NOUN: Record<CustomFieldEntity, { one: string; many: string }> = {
  tripLog: { one: t`trip`, many: t`trips` },
  place: { one: t`place`, many: t`places` },
};

export function CustomFieldList({
  entity,
  defs,
  onEdit,
  emptyHint,
}: {
  entity: CustomFieldEntity;
  defs: ScopedCustomFieldDef[];
  onEdit: (def: ScopedCustomFieldDef) => void;
  /** Said while the user has none of their own here, for a host showing less
   *  than the whole list (one type's attributes). */
  emptyHint?: string;
}) {
  const styles = useStyles();

  const noun = ENTITY_NOUN[entity];
  // BUILT-INS LAST. The list is two things stacked: what the user made, and
  // what the app ships. Theirs is the half they came here to change, so it
  // reads first — and the built-ins, which carry no verbs at all, stop
  // interrupting it. `position` (the order they arranged) still decides within
  // each half, which is why this is a stable partition and not a sort key.
  const own = defs.filter((def) => !isSystemFieldDef(def));
  const builtIn = defs.filter(isSystemFieldDef);
  return (
    <View style={styles.list}>
      {own.length === 0 && emptyHint ? (
        <Text style={styles.hint}>{emptyHint}</Text>
      ) : (
        <Text style={styles.hint}>{attributesHint(noun.one)}</Text>
      )}
      {drawsYoursHeading(own.length, builtIn.length) ? (
        <SectionHeader title={listCopy.yours} count={own.length} />
      ) : null}
      {own.map((def) => (
        <Row
          key={defRowKey(def)}
          icon="tag"
          title={def.label}
          subtitle={fieldSummary(def)}
          onPress={() => onEdit(def)}
        />
      ))}
      {builtIn.length > 0 ? (
        <>
          <SectionHeader title={listCopy.builtIn} count={builtIn.length} />
          <Text style={styles.hint}>{listCopy.builtInAttributesWhy}</Text>
        </>
      ) : null}
      {builtIn.map((def) => (
        // A BUILT-IN gets no verbs, the same way a system place type does:
        // it belongs to no account, the server refuses a rename and a
        // delete, and the phone's half of a delete (strip the value off
        // every place carrying the key) would run first and for real.
        // A row with no action reads as a fact; a row that fails reads as
        // a bug.
        <Row
          key={defRowKey(def)}
          icon="private"
          // The BARE label, not `customFieldDisplayLabel`: that appends
          // the range, and the subtitle one line down already says
          // "Integer · 1–7". Printing the bounds twice on one row would
          // make the list read as a form rather than an inventory.
          title={def.label}
          subtitle={fieldSummary(def)}
        />
      ))}
    </View>
  );
}

/**
 * Add, rename, retype or delete one definition — as a BODY and a FOOTER the
 * host places separately.
 *
 * A hook rather than a component because the two actions have to be PINNED:
 * DESIGN.md's rule is that a sheet's primary action never scrolls away, and
 * this form (name, type, bounds, and a chip per place type) comfortably
 * outgrows the 80% cap on a phone with a keyboard up. Returning two nodes lets
 * the host put one in `children` and one in `footer` without either of them
 * needing to know about the other.
 */
export function useCustomFieldForm({
  open,
  entity,
  defs,
  editing,
  initialTypeId,
  onSaved,
  onDone,
}: {
  /** Whether the host is showing the form: each open starts a fresh draft
   *  (`fieldFormKey`). */
  open: boolean;
  entity: CustomFieldEntity;
  defs: ScopedCustomFieldDef[];
  /** null = adding a new field. */
  editing: ScopedCustomFieldDef | null;
  /**
   * The place type whose form this was opened from — PRE-SELECTED in the scope
   * picker, not substituted for it. Omitting the picker would make the form
   * reached from a place a lesser one than the identical form in Settings,
   * leaving no way to say "and on campsites too" without editing it elsewhere.
   * The default answers the question; the picker keeps it changeable.
   */
  initialTypeId?: string;
  onSaved: (defs: ScopedCustomFieldDef[], message: string) => void;
  onDone: () => void;
}): { body: ReactNode; footer: ReactNode; dirty: boolean } {
  const theme = useTheme();
  const styles = useStyles();

  const noun = ENTITY_NOUN[entity];
  const placeTypes = useMirrorPlaceTypes();
  const trips = useMirrorTrips();

  // ONE draft object, because the whole of it has to be re-seeded when the host
  // switches which definition is being edited. This is a hook, so unlike the
  // component it replaced it is not unmounted between opens — nine separate
  // `useState` initialisers would each keep the PREVIOUS field's value, and the
  // user would open "Water level" and find "Gate code" in the box.
  const formKey = fieldFormKey(open, editing, initialTypeId);
  const [draft, setDraft] = useState<FieldDraft>(() =>
    seedDraft(entity, editing, initialTypeId),
  );
  const [seededFor, setSeededFor] = useState(formKey);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [boundsError, setBoundsError] = useState<string | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  // A save the local write refused, or a failed delete — this form stays open
  // either way, so it reports in its own banner above the footer's buttons
  // rather than a toast (shared/DESIGN.md §11).
  const [formError, setFormError] = useState<string | null>(null);
  if (seededFor !== formKey) {
    // React's documented way to adjust state when a prop changes: assign during
    // render, no effect, no flash of the old field's name.
    setSeededFor(formKey);
    setDraft(seedDraft(entity, editing, initialTypeId));
    // Nor of the last form's complaints, under fields nobody has touched yet.
    setError(null);
    setBoundsError(null);
    setScopeError(null);
    setFormError(null);
  }
  const { label, type, bounded, min, max, appliesToAll, typeIds } = draft;
  const patch = (change: Partial<FieldDraft>) =>
    setDraft((current) => ({ ...current, ...change }));

  // WHAT A SCOPE CHIP CAN NAME. A place field picks PLACE TYPES (rows, by id); a
  // trip field picks TRIP TYPES — the same tags the trip form offers: the seed
  // suggestions, every tag already on one of the user's trips, and whatever this
  // field is scoped to already. Tags are compared case-insensitively everywhere,
  // so the vocabulary is deduped that way, the field's own spelling winning.
  const scopeOptions =
    entity === "place"
      ? (placeTypes.data ?? []).map((placeType) => ({
          value: placeType.id,
          label: placeType.name,
        }))
      : dedupeCaseInsensitive([
          ...typeIds,
          ...TRIP_TYPE_SUGGESTIONS,
          ...distinctTripTypes(trips.data ?? []),
        ]).map((tripType) => ({
          value: tripType,
          label: tripTypeLabel(tripType),
        }));
  const allScopeValues = scopeOptions.map((option) => option.value);

  // Bounds are only meaningful on a number, and the API rejects them elsewhere.
  const numeric = type === "integer" || type === "float";

  const save = useCallback(async () => {
    setError(null);
    setBoundsError(null);
    setScopeError(null);
    setFormError(null);
    // Same builder the web uses, so the key slug and the validation rules can't
    // drift between clients.
    const built = buildCustomFieldDef(
      { label, type, bounded: numeric && bounded, min, max },
      defs.filter((def) => def.key !== editing?.key),
    );
    if ("error" in built) {
      // Under the control it is about: a bad range is not the name's problem.
      (built.field === "bounds" ? setBoundsError : setError)(built.error);
      return;
    }
    // A field that is on no type and not on all of them appears on NO form — it
    // exists in Settings and nowhere else, which reads as the save having
    // failed. Refused here rather than saved and puzzled over, and reported
    // UNDER THE CHIPS: as the name field's error it would sit beside the one control
    // that was not the problem.
    if (!appliesToAll && typeIds.length === 0) {
      setScopeError(
        entity === "place"
          ? t`Pick at least one place type, or “All”.`
          : t`Pick at least one trip type, or “All”.`,
      );
      return;
    }
    // Each entity fills ONE scoping list and leaves the other empty — the API
    // refuses a write that fills both.
    const chosen = appliesToAll ? [] : typeIds;
    const scope =
      entity === "place"
        ? {
            appliesToAllTypes: appliesToAll,
            placeTypeIds: chosen,
            tripTypes: [],
          }
        : {
            appliesToAllTypes: appliesToAll,
            placeTypeIds: [],
            tripTypes: chosen,
          };
    // A rename keeps the original key so the values already stored on trips stay
    // attached to it.
    const next: ScopedCustomFieldDef[] = editing
      ? defs.map((def) =>
          def.key === editing.key
            ? { ...built.def, key: editing.key, ...scope }
            : def,
        )
      : [...defs, { ...built.def, ...scope }];
    setSaving(true);
    try {
      await saveFieldDefs(entity, next);
      onSaved(next, editing ? t`Attribute updated.` : t`Attribute added.`);
      onDone();
    } catch (err) {
      console.error(err);
      // A local write, so a failure here is a broken database rather than a
      // missing connection — do not offer the user a network explanation for
      // something reconnecting cannot fix.
      setFormError(t`Couldn't save that attribute on this phone.`);
    } finally {
      setSaving(false);
    }
  }, [
    appliesToAll,
    bounded,
    defs,
    editing,
    entity,
    label,
    max,
    min,
    numeric,
    onDone,
    onSaved,
    setScopeError,
    type,
    typeIds,
  ]);

  const confirmDelete = useCallback(() => {
    if (!editing) return;
    const key = editing.key;
    setFormError(null);
    // Count the rows that carry a value BEFORE confirming: "this also clears it
    // from 12 trips" is the part of the consequence the user can't see.
    countFieldValues(entity, key)
      .then(async (affected) => {
        if (
          !(await confirm(
            attributeDeleteConfirm(editing.label, affected, noun),
          ))
        )
          return;
        removeFieldDef(entity, key)
          .then((removed) => {
            onSaved(
              defs.filter((def) => def.key !== key),
              removed === 0
                ? t`Attribute deleted.`
                : entity === "tripLog"
                  ? plural(
                      removed,
                      "Attribute deleted. Cleared from # trip.",
                      "Attribute deleted. Cleared from # trips.",
                    )
                  : plural(
                      removed,
                      "Attribute deleted. Cleared from # place.",
                      "Attribute deleted. Cleared from # places.",
                    ),
            );
            onDone();
          })
          .catch((err: unknown) => {
            console.error(err);
            setFormError(t`Couldn't delete that attribute.`);
          });
      })
      .catch((err: unknown) => {
        console.error(err);
        setFormError(
          entity === "tripLog"
            ? t`Couldn't check which trips use this attribute.`
            : t`Couldn't check which places use this attribute.`,
        );
      });
  }, [defs, editing, entity, noun, onDone, onSaved]);

  const body = (
    <FormStack>
      <TextField
        label={t`Attribute name`}
        value={label}
        onChangeText={(next) => {
          patch({ label: next });
          setError(null);
        }}
        error={error}
        autoCapitalize="sentences"
      />

      {/* WHAT IT HOLDS. The range belongs to this section and not to its own:
          a min and a max are properties of a NUMBER, and standing them apart
          under a heading of their own put them next to the place-type picker,
          which is the other thing on this screen called a "type". */}
      <Field
        label={t`What it holds`}
        hint={editing ? t`Existing values are kept.` : undefined}
      >
        <ChipRail
          options={CUSTOM_FIELD_TYPES.map((entry) => ({
            value: entry.value,
            label: entry.label,
          }))}
          value={type}
          onChange={(next) => patch({ type: next })}
        />
        {/* Range is offered only for numbers, because that is the only place it
            means anything — and it is what makes the web's range slider work,
            and the phone's stop rail. */}
      </Field>
      {numeric ? (
        <FormStack>
          <SwitchRow
            icon="filter"
            title={t`Limit to a range`}
            description={bounded ? t`Between your min and max` : t`Any number`}
            checked={bounded}
            onChange={(next) => patch({ bounded: next })}
          />
          {bounded ? (
            <View style={styles.boundsRow}>
              <View style={styles.bound}>
                <TextField
                  label={t`Min`}
                  value={min}
                  onChangeText={(next) => {
                    patch({ min: next });
                    setBoundsError(null);
                  }}
                  keyboardType={
                    type === "integer" ? "number-pad" : "decimal-pad"
                  }
                />
              </View>
              <View style={styles.bound}>
                <TextField
                  label={t`Max`}
                  value={max}
                  onChangeText={(next) => {
                    patch({ max: next });
                    setBoundsError(null);
                  }}
                  keyboardType={
                    type === "integer" ? "number-pad" : "decimal-pad"
                  }
                />
              </View>
            </View>
          ) : null}
          {bounded ? <FieldError message={boundsError} /> : null}
        </FormStack>
      ) : null}

      {/* WHERE IT APPEARS. "All" is a chip in the same row rather than a toggle
          above it: it is one more answer to the one question this control asks,
          and a toggle that hid the chips made "all of them" look like a
          different kind of decision from "these three".

          It stays a FLAG on the way out, never every box ticked — a field
          scoped by ticking each type that exists today would silently fail to
          apply to one created tomorrow, and the user who meant "all" would
          never find out. Which is exactly why the other chips go LOCKED rather
          than merely selected while it is on: they are not a list this field
          carries, they are what "all" currently happens to mean. */}
      {/* A TRIP field is asked by the trip's own tags, so its chips are trip
          types and "Other" adds one — a field can be set up for an activity
          before its first trip. */}
      <ChipPicker
        label={entity === "place" ? t`Place types` : t`Trip types`}
        options={[{ value: ALL_TYPES_CHIP, label: t`All` }, ...scopeOptions]}
        selected={appliesToAll ? [ALL_TYPES_CHIP, ...allScopeValues] : typeIds}
        disabledValues={appliesToAll ? new Set(allScopeValues) : undefined}
        error={scopeError}
        onToggle={(value) => {
          setScopeError(null);
          if (value === ALL_TYPES_CHIP) {
            patch({ appliesToAll: !appliesToAll });
            return;
          }
          patch({
            typeIds: typeIds.includes(value)
              ? typeIds.filter((existing) => existing !== value)
              : [...typeIds, value],
          });
        }}
        onAdd={
          entity === "place"
            ? undefined
            : (added) => {
                // An existing spelling wins, as it does on the trip form: the
                // API refuses case-variant duplicates.
                const value =
                  allScopeValues.find(
                    (existing) =>
                      existing.toLowerCase() === added.toLowerCase(),
                  ) ?? added;
                setScopeError(null);
                patch({
                  appliesToAll: false,
                  typeIds: typeIds.includes(value)
                    ? typeIds
                    : [...typeIds, value],
                });
              }
        }
        addPlaceholder={t`Other`}
      />

      {editing ? (
        <Row
          icon="delete"
          hue={theme.warning}
          title={listCopy.deleteAttribute}
          onPress={confirmDelete}
        />
      ) : null}
    </FormStack>
  );

  // The sheet's × (and the back arrow) leave the form; the footer holds only
  // the commit (shared/DESIGN.md §3). The banner sits above it, never at the
  // top of the form (§11).
  const footer = (
    <FormStack>
      {formError ? <ErrorBanner message={formError} /> : null}
      <Button
        label={editing ? t`Save` : t`Add attribute`}
        icon="done"
        loading={saving}
        onPress={() => void save()}
      />
    </FormStack>
  );

  return {
    body,
    footer,
    dirty: fieldDraftDirty(draft, seedDraft(entity, editing, initialTypeId)),
  };
}

/** The "all types" chip's value. Not a place type id — every real id is a
 *  UUID — and not a plausible trip tag. */
const ALL_TYPES_CHIP = "__all__";

/** First spelling of each tag wins; later case variants are dropped. */
function dedupeCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const folded = value.toLowerCase();
    if (seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
}

/**
 * A list key that cannot collide.
 *
 * The obvious `def.key` is unique per OWNER, not per list, and this list holds
 * the user's own definitions beside the built-ins. Nothing normally lets those
 * two spaces meet — `assertKeyNotReserved` refuses a reserved key on create and
 * rename — but adding a system definition makes a key reserved AFTER the fact,
 * so anyone who already had that key holds a legal duplicate until the
 * migration renames theirs. Colliding keys cause React to render one row and
 * drop the other, which is a worse failure than showing both.
 */
function defRowKey(def: ScopedCustomFieldDef): string {
  return `${def.ownerId ?? "system"}:${def.key}`;
}

function fieldSummary(def: ScopedCustomFieldDef): string {
  const base = typeLabel(def.type);
  const { min, max } = def;
  // ONE-SIDED BOUNDS COUNT. Requiring both would print a bare "Integer" for a
  // min-only field whose own title says "(0+)".
  if (min != null && max != null) {
    switch (def.type) {
      case "string":
        return t`Text · ${min}–${max}`;
      case "integer":
        return t`Integer · ${min}–${max}`;
      case "float":
        return t`Decimal · ${min}–${max}`;
      case "date":
        return t`Date · ${min}–${max}`;
      case "boolean":
        return t`Yes / No · ${min}–${max}`;
    }
  }
  if (min != null) {
    switch (def.type) {
      case "string":
        return t`Text · ${min}+`;
      case "integer":
        return t`Integer · ${min}+`;
      case "float":
        return t`Decimal · ${min}+`;
      case "date":
        return t`Date · ${min}+`;
      case "boolean":
        return t`Yes / No · ${min}+`;
    }
  }
  if (max != null) {
    switch (def.type) {
      case "string":
        return t`Text · up to ${max}`;
      case "integer":
        return t`Integer · up to ${max}`;
      case "float":
        return t`Decimal · up to ${max}`;
      case "date":
        return t`Date · up to ${max}`;
      case "boolean":
        return t`Yes / No · up to ${max}`;
    }
  }
  return base;
}

function typeLabel(type: TripLogCustomFieldType): string {
  return (
    CUSTOM_FIELD_TYPES.find((entry) => entry.value === type)?.label ?? type
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  list: { gap: spacing(1) },
  hint: { ...muted(theme, textRole.detail) },
  boundsRow: { flexDirection: "row", gap: spacing(1) },
  bound: { flex: 1 },
}));
