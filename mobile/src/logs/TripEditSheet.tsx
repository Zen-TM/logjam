import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Text, TextInput, View } from "react-native";
import {
  abandonConfirm,
  ATTRIBUTE_NOUN,
  CANYONING_TRIP_TYPE,
  contractSectionKeys,
  tripTitleHint,
  ADD_WAY,
  TRIP_FORM,
  type SectionKeysOn,
  enforceCanyoningTag,
  formatTripPlaceNames,
  linksCanyon,
  MAX_PLACES_PER_TRIP,
  TRIP_PLACES_CAP_SENTENCE,
  TRIP_TYPE_SUGGESTIONS,
  TRIP_NEAR_TRACK_LABEL,
  tripFieldDefs,
  tripPrefillFromTrack,
  formatTripDates,
  pickDay,
  type ToastAction,
  tripEndDateToSave,
  type TripPlanTripLogPrefill,
  type ScopedCustomFieldDef,
  displayUnits,
  plural,
  t,
} from "@logjam/shared";

import {
  radius,
  spacing,
  makeStyles,
  useTheme,
  controlSize,
  muted,
} from "../theme";
import type { TripTrackSource } from "../tracks/tripTrackSource";
import { AddWaySheet } from "../places/AddWaySheet";
import {
  hasStagedMedia,
  NO_STAGED_MEDIA,
  queueStagedMedia,
} from "../places/stagedPlaceMedia";
import { MediaStrip } from "../media/MediaStrip";
import { useMirrorMedia } from "../sync/useSyncQueries";
import {
  PhotoSourceSheet,
  StagedPhotosSection,
  StagedWaySection,
  useStagedMedia,
} from "../places/useStagedMedia";
import { attachMediaLocal } from "../sync/mediaUpload";
import { trackSourceWay } from "./tripWays";
import type { MirrorPlace, MirrorTrip } from "../sync/mirrorStore";
import {
  createTripLocal,
  updateTripLocal,
  type TripPlaceLink,
} from "../sync/outbox";
import {
  BottomSheet,
  Button,
  ChipPicker,
  DatePicker,
  ErrorBanner,
  FieldError,
  FormStack,
  Row,
  SectionHeader,
  TextField,
  toDateKey,
  todayDateKey,
  type ChipOption,
  Icon,
} from "../ui";
import {
  CustomFieldList,
  useCustomFieldForm,
} from "../customFields/CustomFieldsEditor";
import { CustomFieldValueInputs } from "../customFields/CustomFieldValues";
import {
  coerceCustomFields,
  fieldValueStrings,
  sameFieldValues,
  withoutClearedFields,
} from "../customFields/fieldValueCoercion";
import { useFieldDefs } from "../customFields/useFieldDefs";
import { formatDateKey } from "@logjam/shared";
import { primaryTripType, tripTypeLabel, tripTypeMeta } from "./tripTypeMeta";

/**
 * Log or edit a trip — one sheet for both, because the fields are identical and
 * a second form would drift.
 *
 * The date picker and the place picker are MODES of this sheet, not sheets of
 * their own (DESIGN.md: never open a second sheet from the first). The
 * header title changes with the mode, so the user always knows which step they
 * are on, and there is exactly one animation per tap.
 *
 * PRIVACY: place names are the sensitive payload here. They stay in component
 * state and go out only through the outbox's authed push — nothing is logged,
 * and there is no autosaved draft (Logjam Web's localStorage draft has no Logjam GPS
 * equivalent: the OS doesn't evict this form mid-edit the way a browser tab
 * gets reclaimed).
 */
type Mode = "form" | "date" | "places" | "fields" | "fieldForm";

/** The `canyoning` tag is locked on while a canyon is linked — the server
 *  force-adds it, so the picker shows it selected and not toggleable. */
const CANYONING_LOCKED = new Set([CANYONING_TRIP_TYPE]);

/** Which date the picker mode is editing: the trip's, or a custom date field. */
type DateTarget = { kind: "trip" } | { kind: "field"; key: string };

/** The day, or days, a track's trip opens on. */
const trackDays = ({ startedAt, endedAt }: TripTrackSource) =>
  tripPrefillFromTrack({ startedAt, endedAt });

/** A trip just logged; the dates are "YYYY-MM-DD". */
export type LoggedTrip = {
  date: string;
  endDate: string | null;
  types: string[];
  placeIds: string[];
};

export function TripEditSheet({
  visible,
  onClose,
  trip,
  places,
  initialPlaces,
  fromTrack,
  prefill,
  existingTypes,
  onSaved,
  loggedAction,
  online,
}: {
  visible: boolean;
  onClose: () => void;
  /** null/undefined = log a new trip. */
  trip?: MirrorTrip | null;
  places: MirrorPlace[];
  /**
   * Pre-linked places for a NEW trip, so "log a trip here" arrives with the
   * place already attached. Ignored when editing — an existing trip's links
   * are its own.
   */
  initialPlaces?: TripPlaceLink[];
  /**
   * "Log a trip" on a track: a NEW trip opens on the track's own local day, and
   * the track is attached to it when it is saved (a local write; a track whose
   * file is not on the phone is fetched once, so that one needs a connection).
   * Ignored when editing. Like `initialPlaces` it is read
   * when the sheet opens, not when it changes.
   */
  fromTrack?: TripTrackSource | null;
  /**
   * "Start a trip log from this plan": a NEW trip opens on the plan's first
   * day, named after it, with its types and its write-up as notes
   * (`tripPlanTripLogPrefill`). Ignored when editing; read when the sheet
   * opens, like `initialPlaces`.
   */
  prefill?: TripPlanTripLogPrefill | null;
  /** Types across the user's own history, unioned with the seed vocabulary. */
  existingTypes: string[];
  onSaved: (message: string, action?: ToastAction) => void;
  /** What a create's outcome offers next. */
  loggedAction?: (trip: LoggedTrip) => ToastAction | undefined;
  /**
   * Trip edits queue offline, but field DEFINITIONS are an account-level
   * preference that needs the network — so that one door is closed with a
   * reason rather than opened onto a failure.
   */
  online: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const editing = trip != null;
  const [mode, setMode] = useState<Mode>("form");
  const [dateKey, setDateKey] = useState(todayDateKey);
  // Null for a one-day trip. `ranged` makes the date mode pick a range, which
  // may have no end yet.
  const [endKey, setEndKey] = useState<string | null>(null);
  const [ranged, setRanged] = useState(false);
  const [selected, setSelected] = useState<TripPlaceLink[]>([]);
  const [displayName, setDisplayName] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [customTypes, setCustomTypes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [placeSearch, setPlaceSearch] = useState("");
  // Places near where the track began and ended, offered as chips.
  const [nearIds, setNearIds] = useState<string[]>([]);
  const [dateTarget, setDateTarget] = useState<DateTarget>({ kind: "trip" });
  // Place-cap refusal (the picker's FieldError) and a failed save (the banner
  // above Save): each error in its one place, neither a toast while the form is
  // open (shared/DESIGN.md §11).
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // New trip only: the photos and the way picked so far, and the sheets that
  // pick them. A track logged from its options arrives as the way.
  const media = useStagedMedia(() => setSaveError(TRIP_FORM.copy.pickFailed), {
    manyWays: true,
  });
  const { staged, setStaged } = media;
  const attachments = useMirrorMedia("tripLog", trip?.id ?? "").data ?? [];
  const existing = (kind: "media" | "track") =>
    trip ? (
      <MediaStrip
        kind={kind}
        online={online}
        noAdd
        linkedType="tripLog"
        linkedId={trip.id}
        media={attachments}
        onFailed={setSaveError}
        onAdded={onSaved}
      />
    ) : null;
  // Custom-field VALUES are held as strings while editing (like the web form)
  // and coerced to their declared type on save.
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const { defs: customFieldDefs, setDefs: setCustomFieldDefs } =
    useFieldDefs("tripLog");
  const [editingField, setEditingField] = useState<ScopedCustomFieldDef | null>(
    null,
  );
  // The attribute keys this form keeps whatever the tags say. See
  // `visibleFieldDefs`.
  const [keptKeys, setKeptKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepField = useCallback((key: string) => {
    setKeptKeys((current) =>
      current.has(key) ? current : new Set(current).add(key),
    );
  }, []);
  // The trip as it was when the sheet OPENED. Save diffs against this, not the
  // live row: a sync landing mid-edit must neither reset the form nor make a
  // field the user never touched look changed (and so get pushed over the
  // newer value).
  const [openedWith, setOpenedWith] = useState<MirrorTrip | null>(null);

  /**
   * THE FIELDS THIS TRIP IS ASKED FOR — the ones scoped to the trip's own TYPES
   * (the chips below) — and, after them, the ones it only KEEPS.
   *
   * A packrafting trip is asked the packrafting questions; an untagged one only
   * the always-on ones. The save below writes exactly the fields the form
   * shows, so anything that already holds a value must stay on screen when a
   * tag comes off, or the save drops it: the keys stored when the sheet opened,
   * and the keys typed into since (tick a tag, fill in its attribute, untick
   * it). Keyed on EDITED, not on "has a value now", or backspacing to empty
   * would unmount the field under the cursor.
   *
   * Kept-only fields sit in their own section with a remove button, because
   * clearing is not a way out for every kind — a date has no empty state
   * without "Clear date", and leftover fields need clear labeling. Removing drops
   * the key from `keptKeys`, so the field leaves the form and the save leaves it
   * out; closing without saving brings it back, which is why there is no
   * confirm.
   */
  const visibleFieldDefs = useMemo(
    () => tripFieldDefs(customFieldDefs, types, null, keptKeys),
    [customFieldDefs, keptKeys, types],
  );
  const askedFieldDefs = useMemo(
    () => tripFieldDefs(customFieldDefs, types, null),
    [customFieldDefs, types],
  );
  const keptOnlyFieldDefs = visibleFieldDefs.filter(
    (def) => !askedFieldDefs.includes(def),
  );
  const removeField = useCallback((key: string) => {
    setKeptKeys((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    setFieldValues((current) => ({ ...current, [key]: "" }));
  }, []);

  // Seed from the trip being edited (or today's blank form) each time the sheet
  // opens, so a cancelled edit never leaks into the next one. Done during
  // render, so the opening frame is already the seeded form.
  //
  // Deliberately keyed on the sheet OPENING — the trip's ID, not the object.
  // A detail screen hands this a fresh object on every mirror change (a sync
  // pull, an upload tick, an inbox refresh), and re-seeding on that would wipe
  // whatever the user was halfway through typing. `initialPlaces` is left out
  // for the same reason: callers build that array inline.
  //
  // The units are in the key: the form's length text and its conversion are in
  // one unit, so a change of units reseeds it (dropping what was typed) rather
  // than saving feet as metres. Only the fields: the photos and way staged so
  // far stay, and still count as unsaved. Guard: `lengthFieldClients.test.ts`
  // ("every form of a length field converts it").
  const openKey = visible ? `${trip?.id ?? "new"}|${displayUnits()}` : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (openKey !== seededFor) setSeededFor(openKey);
  if (openKey !== null && openKey !== seededFor) {
    setOpenedWith(trip ?? null);
    setMode("form");
    setPlaceSearch("");
    // A plan's own type (a leader's "lilo") stays a chip when unticked.
    setCustomTypes(trip ? [] : (prefill?.types ?? []));
    setSaving(false);
    setDateKey(
      trip
        ? toDateKey(new Date(trip.date))
        : fromTrack
          ? trackDays(fromTrack).date
          : (prefill?.date ?? todayDateKey()),
    );
    setEndKey(
      trip
        ? trip.endDate
          ? toDateKey(new Date(trip.endDate))
          : null
        : fromTrack
          ? trackDays(fromTrack).endDate
          : null,
    );
    setSelected(
      trip ? trip.places.map((link) => ({ ...link })) : (initialPlaces ?? []),
    );
    setDisplayName(
      trip ? (trip.displayName ?? "") : (prefill?.displayName ?? ""),
    );
    setTypes(trip ? trip.types : (prefill?.types ?? []));
    setNotes(trip ? (trip.notes ?? "") : (prefill?.notes ?? ""));
    setDateTarget({ kind: "trip" });
    setEditingField(null);
    setFieldValues(fieldValueStrings(trip?.customFields));
    setKeptKeys(
      new Set(
        Object.entries(trip?.customFields ?? {})
          .filter(([, value]) => value != null)
          .map(([key]) => key),
      ),
    );
    setPlacesError(null);
    setSaveError(null);
    // `seededFor` is null while the sheet is closed: a key that changes under
    // an open sheet is the units.
    if (seededFor === null) {
      media.reset();
      if (!trip && fromTrack)
        media.setStaged({ files: [], ways: [trackSourceWay(fromTrack)] });
    }
  }

  // Linking a CANYON means "I did that canyon", so the API force-tags
  // `canyoning` on save. Mirror that into the selection so the chip reads
  // SELECTED the moment a canyon is linked — and it is LOCKED (see
  // CANYONING_LOCKED) rather than toggleable, because the server re-adds it on
  // save anyway, so a chip the user could "deselect" would be a lie.
  // enforceCanyoningTag only ever force-ADDS (guard:
  // shared/src/tripName.test.ts), so unlinking the canyon leaves an
  // existing `canyoning` alone (a canyon-less trip can still be canyoning) —
  // and with no canyon linked the chip is a normal toggle. A campsite or a
  // marker is not a canyon: linking one tags nothing.
  const linkedCanyon = linksCanyon(
    selected
      .map((link) => places.find((place) => place.id === link.id)?.placeTypeId)
      .filter((typeId): typeId is string => !!typeId),
  );
  const [taggedFor, setTaggedFor] = useState<boolean | null>(null);
  if (linkedCanyon !== taggedFor) {
    setTaggedFor(linkedCanyon);
    setTypes((prev) => enforceCanyoningTag(prev, linkedCanyon));
  }

  // The form once it has settled after opening (the canyoning tag above lands
  // in the opening render), to tell an edit from an untouched sheet (§10). An
  // emptied field is the same as one never filled. The staged media is
  // compared apart: a flip of units re-seeds the fields and takes a new
  // baseline for them, but the photos staged by then stay unsaved.
  const fieldsPrint = JSON.stringify({
    dateKey,
    endKey,
    selected,
    displayName,
    types,
    notes,
    fieldValues: Object.entries(fieldValues)
      .filter(([, value]) => value !== "")
      .sort(([a], [b]) => a.localeCompare(b)),
  });
  const mediaPrint = JSON.stringify({
    photos: staged.files.map((file) => file.uri),
    ways: staged.ways.map((way) => way.label),
  });
  const [pristine, setPristine] = useState<{
    for: string;
    fields: string;
    media: string;
  } | null>(null);
  if (openKey === null && pristine !== null) setPristine(null);
  if (
    openKey !== null &&
    seededFor === openKey &&
    taggedFor === linkedCanyon &&
    pristine?.for !== openKey
  )
    setPristine({
      for: openKey,
      fields: fieldsPrint,
      // `pristine` outlives a flip of units and not the sheet closing.
      media: pristine?.media ?? mediaPrint,
    });
  const dirty =
    mode === "form" &&
    pristine?.for === openKey &&
    (fieldsPrint !== pristine?.fields || mediaPrint !== pristine?.media);

  // The place-cap error belongs to the picker mode; leaving it clears it, same
  // as any other field's error clearing when the user moves on.
  if (mode !== "places" && placesError !== null) setPlacesError(null);

  const typeOptions: ChipOption[] = useMemo(() => {
    const vocabulary = [
      ...new Set([
        ...TRIP_TYPE_SUGGESTIONS,
        ...existingTypes,
        ...customTypes,
        ...types,
      ]),
    ];
    return vocabulary.map((type) => ({
      value: type,
      label: tripTypeLabel(type),
      hue: tripTypeMeta(type, theme).hue,
      icon: tripTypeMeta(type, theme).icon,
    }));
  }, [customTypes, existingTypes, types, theme]);

  const toggleType = useCallback((type: string) => {
    setTypes((current) =>
      current.includes(type)
        ? current.filter((entry) => entry !== type)
        : [...current, type],
    );
  }, []);

  const addType = useCallback(
    (label: string) => {
      // Case-insensitive: the API rejects case-variant duplicates.
      const existing = typeOptions.find(
        (option) => option.value.toLowerCase() === label.toLowerCase(),
      );
      const value = existing?.value ?? label;
      setCustomTypes((current) =>
        current.includes(value) ? current : [...current, value],
      );
      setTypes((current) =>
        current.includes(value) ? current : [...current, value],
      );
    },
    [typeOptions],
  );

  useEffect(() => {
    if (!visible || !fromTrack?.ends) return;
    let live = true;
    fromTrack
      .ends()
      .then((ends) => {
        if (live)
          setNearIds(
            tripPrefillFromTrack({ startedAt: null, ends }, undefined, places)
              .nearPlaceIds,
          );
      })
      .catch(() => {});
    return () => {
      live = false;
      setNearIds([]);
    };
  }, [visible, fromTrack, places]);

  const togglePlace = useCallback(
    (place: MirrorPlace) => {
      if (selected.some((link) => link.id === place.id)) {
        // Deselecting makes room again, so the error clears as a field's does
        // when it is edited (shared/DESIGN.md §11).
        setPlacesError(null);
        setSelected(selected.filter((link) => link.id !== place.id));
        return;
      }
      if (selected.length >= MAX_PLACES_PER_TRIP) {
        setPlacesError(TRIP_PLACES_CAP_SENTENCE);
        return;
      }
      setSelected([...selected, { id: place.id, name: place.name }]);
    },
    [selected],
  );

  const setFieldValue = useCallback(
    (key: string, next: string) => {
      keepField(key);
      setFieldValues((current) => ({ ...current, [key]: next }));
    },
    [keepField],
  );

  const save = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    const trimmedName = displayName.trim();
    const trimmedNotes = notes.trim();
    // The canyoning tag a linked canyon implies — applied here so the chips the
    // user just saw are exactly what the server will store (shared derivation).
    const effectiveTypes = enforceCanyoningTag(types, linkedCanyon);
    const isoDate = `${dateKey}T00:00:00.000Z`;
    const end = tripEndDateToSave(dateKey, endKey);
    const isoEndDate = end && `${end}T00:00:00.000Z`;
    // Only the fields the form actually showed. A definition scoped to a type
    // this trip does not visit was never asked, and writing a null for it
    // would be the form inventing an answer.
    // A trip's `customFields` is REPLACED wholesale rather than merged, so a
    // cleared field is absent here rather than null — there is nothing on the
    // other side to clear.
    const effectiveCustomFields = withoutClearedFields(
      coerceCustomFields(fieldValues, visibleFieldDefs, trip?.customFields),
    );
    const base = openedWith ?? trip;
    // After the trip's own write, so each waits behind it in the outbox. The
    // trip is saved either way, so a photo or a way that will not queue is said
    // in the outcome rather than failing the save and losing the form.
    const queue = async (
      tripId: string,
      ok: string,
      notAll: string,
      action?: ToastAction,
    ) => {
      const { failed } = await queueStagedMedia(tripId, staged, (file) =>
        attachMediaLocal("tripLog", tripId, file),
      );
      setStaged(NO_STAGED_MEDIA);
      // A second argument only where there is something to offer: other
      // callers' `onSaved` reads one as their own.
      if (action) onSaved(failed ? notAll : ok, action);
      else onSaved(failed ? notAll : ok);
    };
    try {
      if (trip && base) {
        // Field-scoped: push only what the user changed since the sheet opened,
        // so a concurrent edit to another field on another device isn't
        // clobbered (field-scoped LWW).
        const changes: Parameters<typeof updateTripLocal>[1] = {};
        if (isoDate !== new Date(base.date).toISOString())
          changes.date = isoDate;
        if (
          isoEndDate !==
          (base.endDate ? new Date(base.endDate).toISOString() : null)
        )
          changes.endDate = isoEndDate;
        if ((trimmedName || null) !== base.displayName) {
          changes.displayName = trimmedName || null;
        }
        if ((trimmedNotes || null) !== base.notes)
          changes.notes = trimmedNotes || null;
        if (!sameOrder(effectiveTypes, base.types))
          changes.types = effectiveTypes;
        if (!sameFieldValues(effectiveCustomFields, base.customFields ?? {})) {
          changes.customFields = effectiveCustomFields;
        }
        if (
          !sameOrder(
            selected.map((link) => link.id),
            base.places.map((link) => link.id),
          )
        ) {
          changes.places = selected;
        }
        const changed = Object.keys(changes).length > 0;
        if (!changed && !hasStagedMedia(staged)) {
          onClose();
          return;
        }
        if (changed) await updateTripLocal(trip.id, changes);
        await queue(trip.id, TRIP_FORM.copy.saved, TRIP_FORM.copy.savedNotAll);
      } else {
        const tripId = await createTripLocal({
          date: isoDate,
          endDate: isoEndDate,
          displayName: trimmedName || null,
          notes: trimmedNotes || null,
          types: effectiveTypes,
          customFields: effectiveCustomFields,
          places: selected,
        });
        await queue(
          tripId,
          TRIP_FORM.copy.logged,
          TRIP_FORM.copy.loggedNotAll,
          loggedAction?.({
            date: dateKey,
            endDate: end,
            types: effectiveTypes,
            placeIds: selected.map((link) => link.id),
          }),
        );
      }
      onClose();
    } catch (err) {
      // The message is ours, not the error's: an error string could carry a
      // place name into a banner (and from there a screenshot). The sheet
      // stays open on a failed save, so this reports in its own banner above
      // Save rather than a toast, which is drawn under the sheet.
      console.error(err);
      setSaveError(TRIP_FORM.copy.saveFailed);
    } finally {
      setSaving(false);
    }
  }, [
    visibleFieldDefs,
    dateKey,
    endKey,
    displayName,
    fieldValues,
    linkedCanyon,
    notes,
    loggedAction,
    onClose,
    openedWith,
    onSaved,
    selected,
    trip,
    types,
    staged,
    setStaged,
  ]);

  const fieldForm = useCustomFieldForm({
    open: mode === "fieldForm",
    entity: "tripLog",
    defs: customFieldDefs,
    editing: editingField,
    onSaved: (next, message) => {
      setCustomFieldDefs(next);
      onSaved(message);
    },
    onDone: () => setMode("fields"),
  });

  const derivedTitle = formatTripPlaceNames(selected.map((link) => link.name));
  const title =
    mode === "date"
      ? dateTarget.kind === "trip"
        ? ranged
          ? TRIP_FORM.copy.dates
          : t`Trip date`
        : (visibleFieldDefs.find((def) => def.key === dateTarget.key)?.label ??
          TRIP_FORM.copy.date)
      : mode === "places"
        ? t`Places on this trip`
        : mode === "fields"
          ? t`Your trip attributes`
          : mode === "fieldForm"
            ? editingField
              ? editingField.label
              : t`New trip attribute`
            : editing
              ? TRIP_FORM.copy.editTitle
              : TRIP_FORM.copy.addTitle;

  const pickFieldDate = (key: string) => {
    setDateTarget({ kind: "field", key });
    setMode("date");
  };

  const openTripDates = (range: boolean) => {
    setRanged(range);
    setDateTarget({ kind: "trip" });
    setMode("date");
  };
  const pickingRange = ranged && dateTarget.kind === "trip";
  const isoDay = `${dateKey}T00:00:00.000Z`;

  const sections: Record<SectionKeysOn<typeof TRIP_FORM, "gps">, ReactNode> = {
    date: (
      <>
        <Row
          icon="date"
          title={formatTripDates(
            { date: isoDay, endDate: endKey && `${endKey}T00:00:00.000Z` },
            formatDateKey,
          )}
          subtitle={endKey ? TRIP_FORM.copy.dates : TRIP_FORM.copy.date}
          chevron
          onPress={() => openTripDates(endKey !== null)}
        />
        <Button
          label={
            endKey ? TRIP_FORM.copy.removeEndDate : TRIP_FORM.copy.addEndDate
          }
          icon={endKey ? "close" : "add"}
          variant="ghost"
          onPress={() => (endKey ? setEndKey(null) : openTripDates(true))}
        />
        {!editing && (
          <Text style={styles.hint}>{TRIP_FORM.copy.outingHint}</Text>
        )}
      </>
    ),
    places: (
      <>
        <Row
          icon="place"
          title={derivedTitle ?? TRIP_FORM.copy.noPlaces}
          subtitle={plural(selected.length, "# place", "# places")}
          titleNumberOfLines={2}
          chevron
          onPress={() => setMode("places")}
        />

        {!editing && nearIds.length > 0 ? (
          <ChipPicker
            label={TRIP_NEAR_TRACK_LABEL}
            options={nearIds.flatMap((id) => {
              const place = places.find((p) => p.id === id);
              return place ? [{ value: id, label: place.name }] : [];
            })}
            selected={selected.map((link) => link.id)}
            onToggle={(id) => {
              const place = places.find((p) => p.id === id);
              if (place) togglePlace(place);
            }}
          />
        ) : null}
      </>
    ),
    title: (
      <>
        <TextField
          label={TRIP_FORM.copy.title}
          value={displayName}
          onChangeText={setDisplayName}
          autoCapitalize="sentences"
          hint={displayName.trim() ? undefined : tripTitleHint(derivedTitle)}
        />
      </>
    ),
    type: (
      <>
        <ChipPicker
          label={TRIP_FORM.copy.type}
          options={typeOptions}
          selected={types}
          onToggle={toggleType}
          onAdd={addType}
          addPlaceholder={t`Other`}
          disabledValues={linkedCanyon ? CANYONING_LOCKED : undefined}
          // Chips stay in stable order rather than moving to show which type
          // leads, so the one that picks the trip's glyph and hue is starred —
          // only once there is a choice between two, when it stops being
          // obvious.
          primaryValue={
            types.length > 1 ? (primaryTripType(types) ?? undefined) : undefined
          }
          hint={
            [
              linkedCanyon ? TRIP_FORM.copy.typeCanyoningHint : null,
              types.length > 1 ? TRIP_FORM.copy.typeStarHint : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
      </>
    ),
    notes: (
      <>
        <TextField
          label={TRIP_FORM.copy.notes}
          placeholder={TRIP_FORM.copy.notesPlaceholder}
          value={notes}
          onChangeText={setNotes}
          multiline
          autoCapitalize="sentences"
        />
      </>
    ),
    attributes: (
      <>
        {askedFieldDefs.length > 0 ? (
          <SectionHeader title={TRIP_FORM.copy.attributes} />
        ) : null}
        <CustomFieldValueInputs
          defs={askedFieldDefs}
          values={fieldValues}
          onChange={setFieldValue}
          onPickDate={pickFieldDate}
        />

        {/* Definitions are local rows written through the outbox, so this
              door is open with no account and no signal, for everyone. */}
        <Row
          icon="tag"
          title={t`Your trip attributes`}
          subtitle={
            customFieldDefs.length === 0
              ? t`Add your own — water level, party size, anything`
              : plural(customFieldDefs.length, "# attribute", "# attributes")
          }
          chevron
          onPress={() => setMode("fields")}
        />
      </>
    ),
    leftover: (
      <>
        {/* Not a place's "Doesn't fit this type" and its three actions:
              these are the user's own definitions, so there is nothing to
              adopt — only keep or remove. */}
        {keptOnlyFieldDefs.length > 0 ? (
          <>
            <SectionHeader
              title={`${TRIP_FORM.copy.leftover} · ${keptOnlyFieldDefs.length}`}
            />
            <Text style={styles.hint}>{TRIP_FORM.copy.leftoverNote}</Text>
            <CustomFieldValueInputs
              defs={keptOnlyFieldDefs}
              values={fieldValues}
              onChange={setFieldValue}
              onPickDate={pickFieldDate}
              onRemove={removeField}
            />
          </>
        ) : null}
      </>
    ),
    // What the trip has, then what Save adds to it.
    photos: (
      <StagedPhotosSection
        media={media}
        title={TRIP_FORM.copy.photos}
        hint={TRIP_FORM.copy.stagedHint}
      >
        {existing("media")}
      </StagedPhotosSection>
    ),
    routes: (
      <StagedWaySection
        media={media}
        title={TRIP_FORM.copy.routes}
        hint={TRIP_FORM.copy.stagedHint}
        addLabel={ADD_WAY.copy.title}
      >
        {existing("track")}
      </StagedWaySection>
    ),
  };

  return (
    <>
      <BottomSheet
        visible={visible && !media.away}
        // The attribute form inside this one is a form of its own: leaving it
        // for the list loses what was typed there, not this form's draft.
        discard={
          dirty
            ? abandonConfirm("trip", !editing)
            : mode === "fieldForm" && fieldForm.dirty
              ? abandonConfirm("attribute", editingField === null)
              : null
        }
        onClosed={media.formClosed}
        // Inside a sub-mode, a drag or a backdrop tap means "back to the form" —
        // not "throw away everything I just typed".
        onClose={
          mode === "form"
            ? () => {
                media.cancel();
                onClose();
              }
            : () => setMode(mode === "fieldForm" ? "fields" : "form")
        }
        title={title}
        // A sub-mode gets an arrow back to the mode it came from.
        onBack={
          mode === "form"
            ? undefined
            : () => setMode(mode === "fieldForm" ? "fields" : "form")
        }
        // Pinned, because the place list is longer than the sheet: a Done button
        // that scrolls out of reach leaves the handle as the only exit.
        footer={
          mode === "form" ? (
            <FormStack>
              {/* Server refusal / failure while the sheet is still open — the
                banner sits directly above Save, never a toast (shared/DESIGN.md §11). */}
              {saveError ? <ErrorBanner message={saveError} /> : null}
              <Button
                label={
                  editing ? TRIP_FORM.copy.saveSubmit : TRIP_FORM.copy.addSubmit
                }
                icon="done"
                loading={saving}
                onPress={() => void save()}
              />
            </FormStack>
          ) : mode === "fieldForm" ? (
            fieldForm.footer
          ) : mode === "fields" ? (
            // PINNED, for the same reason the Done button is: the one action this
            // mode exists for must not sit below however many rows are already
            // in the list.
            <Button
              label={ATTRIBUTE_NOUN.add}
              icon="add"
              onPress={() => {
                setEditingField(null);
                setMode("fieldForm");
              }}
            />
          ) : (
            <Button
              label={t`Done`}
              icon="done"
              onPress={() => setMode("form")}
            />
          )
        }
      >
        {mode === "date" ? (
          <FormStack>
            <DatePicker
              value={
                dateTarget.kind === "trip"
                  ? dateKey
                  : fieldValues[dateTarget.key] || null
              }
              range={pickingRange ? { start: dateKey, end: endKey } : undefined}
              onChange={(key) => {
                if (pickingRange) {
                  const next = pickDay({ start: dateKey, end: endKey }, key);
                  setDateKey(next.start ?? key);
                  setEndKey(next.end);
                  return;
                }
                if (dateTarget.kind === "trip") {
                  setDateKey(key);
                  return;
                }
                setFieldValue(dateTarget.key, key);
              }}
            />
            {/* A trip always has a date; an attribute date may be unknown, and
              a picker with no way back to blank turns that into a wrong
              answer — the same reason a rail starts with "—". */}
            {dateTarget.kind === "field" && fieldValues[dateTarget.key] ? (
              <Button
                label={t`Clear date`}
                icon="close"
                variant="ghost"
                onPress={() => {
                  setFieldValue(dateTarget.key, "");
                  setMode("form");
                }}
              />
            ) : null}
          </FormStack>
        ) : null}

        {mode === "fields" ? (
          <CustomFieldList
            entity="tripLog"
            defs={customFieldDefs}
            onEdit={(def) => {
              setEditingField(def);
              setMode("fieldForm");
            }}
          />
        ) : null}

        {mode === "fieldForm" ? fieldForm.body : null}

        {mode === "places" ? (
          <>
            <PlacePicker
              places={places}
              selected={selected}
              search={placeSearch}
              onSearch={setPlaceSearch}
              onToggle={togglePlace}
            />
            <FieldError message={placesError} />
          </>
        ) : null}

        {mode === "form" ? (
          <FormStack>
            {contractSectionKeys(TRIP_FORM, "gps").map((key) => (
              <Fragment key={key}>{sections[key]}</Fragment>
            ))}
          </FormStack>
        ) : null}
      </BottomSheet>

      {/* The pickers of the form's photos and ways, each shown alone while the
        form above is out of the way (DESIGN.md §4: never a second sheet). */}
      <PhotoSourceSheet media={media} />
      <AddWaySheet
        placeId={null}
        placeName=""
        media={attachments}
        staged={staged.ways}
        forTrip
        visible={media.pickSheet === "way"}
        onClose={() => media.setPickSheet(null)}
        onClosed={() => media.setAway(false)}
        onStage={media.stageWay}
        onInfo={() => {}}
        onError={setSaveError}
      />
    </>
  );
}

/** Order-sensitive comparison — a trip's place order drives its derived title. */
function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Searchable multi-select over the place library. Selected places pin to the
 * top in selection order, because that order is what the derived trip title
 * reads — "Claustral and Ranon" is a different title from "Ranon and Claustral".
 */
function PlacePicker({
  places,
  selected,
  search,
  onSearch,
  onToggle,
}: {
  places: MirrorPlace[];
  selected: TripPlaceLink[];
  search: string;
  onSearch: (next: string) => void;
  onToggle: (place: MirrorPlace) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const selectedIds = new Set(selected.map((link) => link.id));
  const query = search.trim().toLowerCase();
  const matches = places.filter(
    (place) =>
      !selectedIds.has(place.id) && place.name.toLowerCase().includes(query),
  );
  const pinned = selected
    .map((link) => places.find((place) => place.id === link.id))
    .filter((place): place is MirrorPlace => place != null);

  return (
    <View style={styles.pickerBody}>
      <View style={styles.searchWrap}>
        <Icon idea="search" size={16} color={theme.textMuted} />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={onSearch}
          placeholder={t`Search your places`}
          placeholderTextColor={theme.textMuted}
          accessibilityLabel={t`Search your places`}
          autoCapitalize="none"
        />
      </View>

      {pinned.length > 0 ? (
        <>
          <SectionHeader title={t`On this trip · ${pinned.length}`} />
          {pinned.map((place, index) => (
            <Row
              key={place.id}
              icon="done"
              hue={theme.accent}
              title={place.name}
              subtitle={t`${index + 1} of ${pinned.length}`}
              onPress={() => onToggle(place)}
              accessibilityLabel={t`Remove ${place.name} from this trip`}
            />
          ))}
        </>
      ) : null}

      <SectionHeader title={query ? t`Matches` : t`Your places`} />
      {matches.length === 0 ? (
        <Text style={styles.hint}>
          {places.length === 0
            ? t`No places saved on this device yet. You can log the trip now and link a place later.`
            : t`Nothing matches that name.`}
        </Text>
      ) : (
        matches.map((place) => (
          <Row
            key={place.id}
            icon="add"
            hue={theme.neutral}
            title={place.name}
            onPress={() => onToggle(place)}
            accessibilityLabel={t`Add ${place.name} to this trip`}
          />
        ))
      )}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  pickerBody: { gap: spacing(1) },
  hint: { ...muted(theme, textRole.detail) },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: theme.lineStrong,
    backgroundColor: theme.card,
    paddingHorizontal: spacing(1.5),
    minHeight: controlSize.lg,
  },
  searchInput: { ...textRole.body, flex: 1, color: theme.text },
}));
