import {
  Fragment,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useIsMobile } from "../../useIsMobile";
import {
  abandonConfirm,
  ADD_WAY,
  buildCustomFieldDef,
  contractSectionKeys,
  PLACE_FORM,
  TRIP_FORM,
  tripTitleHint,
  type SectionKeysOn,
  CANYONING_TRIP_TYPE,
  coerceFieldInput,
  fieldInputText,
  formatFieldValue,
  withFieldUnit,
  enforceCanyoningTag,
  linksCanyon,
  formatTripPlaceNames,
  MAX_PLACES_PER_TRIP,
  TRIP_PLACES_CAP_SENTENCE,
  MAX_TRIP_TYPES_PER_TRIP,
  primaryTripType,
  SYSTEM_PLACE_TYPE_IDS,
  todayDateKey,
  gpxEnds,
  tripPrefillFromTrack,
  tripEndDateToSave,
  TRIP_PLAN_PAGE,
  type ToastAction,
  TRIP_PAGE,
  TRIP_TYPE_SUGGESTIONS,
  TRIP_NEAR_TRACK_LABEL,
  type tripPlanTripLogPrefill,
  tripFieldDefs,
  type MediaItem,
  type ScopedCustomFieldDef,
  type TripLogCustomFieldDef,
  type TripLogCustomFieldType,
  positionMessage,
  positionText,
  readPosition,
  type LonLatBox,
  displayUnits,
  plural,
  t,
} from "@logjam/shared";
import { useToast } from "../feedback/ToastProvider";
import type { TPlace, TTripLog } from "../../placeUtils";
import {
  createTripLog,
  updateTripLog,
  deleteTripLog,
  getTripLog,
  createPlace,
  createCustomField,
} from "../../placeUtils";
import { messageFromError } from "../../errors/messageFromError";
import { discardUploads } from "./discardUploads";
import {
  clearTripDraft,
  readTripDraft,
  tripFormFingerprint,
  writeTripDraft,
  type TripDraft,
  type TripDraftForm,
} from "../../tripDraft";
import MediaUpload from "../media/MediaUpload";
import MediaGallery from "../media/MediaGallery";
import TripWayPicker, { type TripWay } from "./TripWayPicker";
import {
  fetchMediaFile,
  tripWayTitle,
  uploadTripTrack,
  type TripWayMode,
} from "./tripWayModel";
import { tripTypeOptions } from "../sidebar/panels/tripTypeIcon";
import {
  Button,
  DateRangeField,
  ChipPicker,
  Dialog,
  IconButton,
  IconTile,
  Row,
  SearchField,
  SectionHeader,
  TextArea,
  TextField,
  Icon,
  ErrorBanner,
  FieldError,
  FieldBeside,
  PositionField,
} from "../../ui";
import AddCustomFieldForm from "./AddCustomFieldForm";
import CustomFieldInput, { customFieldValueError } from "./CustomFieldInput";
import DeleteCustomFieldDialog from "./DeleteCustomFieldDialog";
import { CurrentUserIdContext } from "../../CurrentUserIdContext";
import classes from "./TripLogDialog.module.css";

// True when a date-only string (YYYY-MM-DD) is after today. Both sides are
// local-calendar YYYY-MM-DD strings (a native date input yields a local
// calendar date, and `todayDateKey` reads the local clock), so this is a plain
// lexicographic comparison with no timezone off-by-one.
function isFutureDate(dateString: string): boolean {
  return dateString > todayDateKey();
}

// The pending inline-create is part of the persisted draft, so its shape is
// declared once in tripDraft.ts and derived here rather than repeated.
type CreateForm = NonNullable<TripDraftForm["creating"]>;

// Autosave trails typing by this much: long enough that a sentence is one write
// rather than forty, short enough that a phone call mid-word still loses at
// most half a second of text.
const DRAFT_AUTOSAVE_DEBOUNCE_MS = 500;

// The draft's savedAt is a true timestamp, so it formats in local time — the
// date-only rule (`utcDay` and `dayOfKey`, frontend/AGENTS.md) covers trip dates, not this. Inside
// the 7-day expiry window a weekday + time is unambiguous and reads the way the
// user remembers the trip ("Tuesday evening").
function formatDraftSavedAt(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * A recorded track to log a trip FROM: the form opens on the track's day, with
 * its place linked and the track already in the Tracks section.
 */
export type TripLogTrack = {
  mediaId: string;
  /** The file's own name, extension included: the API pins the format on it. */
  filename: string;
  startedAt: string | null;
  endedAt: string | null;
  /** The track's place, if it is on one the user owns. */
  placeId: string | null;
};

/** What a shortcut fills the trip form with ("Start a trip log from this
 *  plan"); a missing date is today. `placeIds` are the user's own places,
 *  linked even before the place list has refetched them. */
export type TripLogPrefill = ReturnType<typeof tripPlanTripLogPrefill> & {
  placeIds: string[];
  /** Their types, which a canyon's tag needs before the list has them. */
  placeTypeIds: string[];
};

/** A trip just logged, for what a shortcut offers next. */
export type LoggedTrip = {
  date: string;
  endDate: string | null;
  types: string[];
  placeIds: string[];
};

/**
 * Log or edit a trip — one form for both, because the fields are identical and
 * a second form would drift (Logjam GPS's `TripEditSheet`).
 *
 * Choosing places is a MODE of this dialog, not a dialog of its own
 * (shared/DESIGN.md §10, "One modal at a time"): the body swaps to a searchable
 * list, the title says which step this is, and Escape, the close button and
 * Done all back out to the form rather than out of the dialog.
 */
function TripLogDialog({
  open,
  onClose,
  onSaved,
  places,
  defaultPlaceId = null,
  fromTrack = null,
  prefill = null,
  loggedAction,
  tripLog,
  customFieldDefs,
  onCustomFieldDefsChange,
  existingTripTypes,
  onPickCoords,
  onPlaceCreated,
  mapView = null,
}: {
  open: boolean;
  onClose: () => void;
  /** `saved` is the row an edit answered with. */
  onSaved: (saved?: TTripLog) => void;
  places: TPlace[];
  // Create-mode default selection (e.g. the place whose detail panel opened the
  // dialog) — seeds the initial multi-selection. Edit mode always uses the
  // trip's own places. Defaults to none.
  defaultPlaceId?: string | null;
  // Create-mode only: log the trip from this track (`TripLogTrack`).
  fromTrack?: TripLogTrack | null;
  // Create-mode only: a shortcut's values, as "Start a trip log from this
  // plan" hands them over (shared/DESIGN.md §10: it opens the real form).
  prefill?: TripLogPrefill | null;
  /** What the "Trip logged." toast offers. Create-mode only. */
  loggedAction?: (trip: LoggedTrip) => ToastAction | undefined;
  tripLog?: TTripLog;
  customFieldDefs: ScopedCustomFieldDef[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  // Raw (non-deduped) trip.types values flattened from whichever trip list the
  // caller has on hand — unioned with TRIP_TYPE_SUGGESTIONS for the type chips.
  existingTripTypes: string[];
  onPickCoords?: (onPicked: (lat: number, lng: number) => void) => void;
  // Fired when an inline "Create new place" makes a real place, so the parent
  // can refetch the place list/map (otherwise the new marker only shows after a
  // manual refresh).
  onPlaceCreated?: () => void;
  /** What the map shows now, where a short grid reference in the new place's
   *  Position reads. Null before the map's bounds settle, or where a caller
   *  leaves it out. */
  mapView?: LonLatBox | null;
}) {
  const isMobile = useIsMobile();
  const toast = useToast();
  const formId = useId();
  const [date, setDate] = useState(todayDateKey());
  // "" for a one-day trip. `showEnd` is the range calendar standing in for the
  // one date box, which may hold no end yet.
  const [endDate, setEndDate] = useState("");
  const [showEnd, setShowEnd] = useState(false);
  const [notes, setNotes] = useState("");
  // Ordered ids of selected existing places — order is meaningful (drives the
  // derived title).
  const [selectedPlaceIds, setSelectedPlaceIds] = useState<string[]>([]);
  // User's trip-name override. "" means unset (falls back to the derived
  // title); independent of place selection.
  const [displayNameInput, setDisplayNameInput] = useState("");
  // Ordered selected trip types (user vocab, case preserved as typed) —
  // capped at MAX_TRIP_TYPES_PER_TRIP, deduped case-insensitively on add.
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  // Types added through the chip picker this session, so one deselected again
  // keeps its chip rather than vanishing under the pointer.
  const [addedTypes, setAddedTypes] = useState<string[]>([]);
  // At most one pending inline "create new place" at a time.
  const [creating, setCreating] = useState<CreateForm | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  // The attribute keys this form keeps whatever the tags say: the ones stored
  // when it opened and the ones typed into (or restored from a draft) since.
  // See `visibleFieldDefs`.
  const [keptFieldKeys, setKeptFieldKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set on a Save attempt so every invalid custom field shows its inline error
  // at once (before that, errors only show after a field is blurred).
  const [showFieldErrors, setShowFieldErrors] = useState(false);
  const [mode, setMode] = useState<"form" | "places" | "way">("form");
  const [wayMode, setWayMode] = useState<TripWayMode>("sources");
  const [placeSearch, setPlaceSearch] = useState("");
  // A choice a picker refuses (the place or type cap) is that picker's own
  // error, under it, not a toast.
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [typesError, setTypesError] = useState<string | null>(null);

  // Linking a canyon means "I did that canyon on this trip", so the API
  // force-tags `canyoning` on save. Mirror that in the selection itself (rather
  // than only in the rendered chips) so the tag is visible before the user hits
  // Save instead of appearing afterwards, and so the cap checks below count it
  // exactly as storage does. Applied during render when `linkedCanyon` flips,
  // as an effect would, but without painting the untagged selection first.
  //
  // A CANYON, not any place: a campsite or a marker tags nothing
  // (`linksCanyon`). An inline pending create is a canyon (see `creating`).
  function placeTypeIdsFor(ids: string[]): string[] {
    return ids
      .map((id) => places.find((place) => place.id === id)?.placeTypeId)
      .filter((typeId): typeId is string => !!typeId);
  }
  const linkedCanyon = linksCanyon([
    ...placeTypeIdsFor(selectedPlaceIds),
    ...(creating ? [SYSTEM_PLACE_TYPE_IDS.canyon] : []),
  ]);
  const [prevLinkedCanyon, setPrevLinkedCanyon] = useState(linkedCanyon);
  if (linkedCanyon !== prevLinkedCanyon) {
    setPrevLinkedCanyon(linkedCanyon);
    setSelectedTypes((prev) => enforceCanyoningTag(prev, linkedCanyon));
  }

  // Media. In edit mode the trip already exists; in create mode we lazily
  // materialise a draft trip on first upload so files have something to link to.
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [draftTripId, setDraftTripId] = useState<string | null>(null);
  // Files this open of the dialog has uploaded. They are saved the moment they
  // land, so they count as an unsaved change and Discard takes them back out.
  const [uploadedIds, setUploadedIds] = useState<string[]>([]);
  // Uploads in flight, across the dialog's drop zones.
  const [uploading, setUploading] = useState(0);
  const handleUploadBusy = (busy: boolean) =>
    setUploading((n) => n + (busy ? 1 : -1));
  // Set once the trip has been saved/committed, so closing won't delete it.
  const committedRef = useRef(false);
  // De-dupes concurrent draft creation when several files upload at once.
  const draftPromiseRef = useRef<Promise<string> | null>(null);
  // Tracks pick-on-map cycle so the reset useEffect skips when returning.
  // State, not a ref: the render that reopens the dialog reads it too
  // (`focusDateOnOpen`).
  const [picking, setPicking] = useState(false);
  // The places field, which takes focus back when the picker closes.
  const placesFieldRef = useRef<HTMLDivElement>(null);

  // Add custom field form state
  const [showAddField, setShowAddField] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldType, setNewFieldType] =
    useState<TripLogCustomFieldType>("string");
  const [newFieldBounded, setNewFieldBounded] = useState(false);
  const [newFieldMin, setNewFieldMin] = useState("");
  const [newFieldMax, setNewFieldMax] = useState("");
  const [addingField, setAddingField] = useState(false);
  const [addFieldError, setAddFieldError] = useState<string | null>(null);
  // Field pending deletion via the shared impact-aware confirm (also used by
  // Settings' attribute lists).
  const [fieldToDelete, setFieldToDelete] =
    useState<TripLogCustomFieldDef | null>(null);

  /**
   * THE FIELDS THIS TRIP IS ASKED FOR — the ones scoped to the trip's own TYPES
   * (the selected tags) — and, after them, the ones it only KEEPS: stored when
   * the dialog opened, or typed into since (`tripFieldDefs`).
   *
   * The save writes exactly the fields shown, so a kept field must stay on the
   * form when its tag comes off or the save drops it. Kept-only fields sit in
   * their own "Leftover attributes" section with a remove button, as on Logjam
   * GPS: removing drops the key from the kept set, so the save leaves it out;
   * closing without saving brings it back, which is why there is no confirm.
   */
  const visibleFieldDefs = useMemo(
    () => tripFieldDefs(customFieldDefs, selectedTypes, null, keptFieldKeys),
    [customFieldDefs, keptFieldKeys, selectedTypes],
  );
  const askedFieldDefs = useMemo(
    () => tripFieldDefs(customFieldDefs, selectedTypes, null),
    [customFieldDefs, selectedTypes],
  );
  const leftoverFieldDefs = visibleFieldDefs.filter(
    (def) => !askedFieldDefs.includes(def),
  );

  // Names of the currently selected places (incl. a pending create, for a live
  // preview), in selection order — feeds the derived title.
  const selectedPlaceNames = useMemo(() => {
    const names = selectedPlaceIds
      .map((id) => places.find((c) => c.id === id)?.name)
      .filter((n): n is string => !!n);
    if (creating?.name) names.push(creating.name);
    return names;
  }, [selectedPlaceIds, places, creating]);

  // Snapshot of the form fields as populated below, taken in the same effect
  // that sets them — used by the unsaved-changes guard to tell a real edit
  // apart from "the dialog is open". Moves when the form is
  // re-populated, which includes restoring a draft.
  const [initialFormSnapshot, setInitialFormSnapshot] = useState<string | null>(
    null,
  );
  // Snapshot of a *fresh* form, taken only on open and never re-taken. The two
  // baselines answer different questions and must not be merged:
  //   initialFormSnapshot → "would closing lose work done since the form was
  //     populated?" (the guard's question — a just-restored draft answers no)
  //   pristineFormSnapshot → "is there anything here worth persisting?"
  //     (the draft's question — a just-restored draft answers yes)
  const [pristineFormSnapshot, setPristineFormSnapshot] = useState<
    string | null
  >(null);
  // A restorable draft found on open, awaiting the user's restore/discard
  // answer. Non-null suppresses autosave, so ignoring the offer and typing
  // can't overwrite the very draft being offered. Create mode only.
  const [restorableDraft, setRestorableDraft] = useState<TripDraft | null>(
    null,
  );
  // Who a draft is written for and offered to; null until Logjam Web has
  // loaded the signed-in user, when no draft is read or written.
  const currentUserId = useContext(CurrentUserIdContext);
  // The user the draft slot was last checked for in this open. When the user
  // loads late, changes or goes, the slot is checked again in the same render,
  // so autosave never clears or overwrites a draft that was not yet offered.
  const [draftCheckedFor, setDraftCheckedFor] = useState<string | null>(null);
  // One autosave-failure toast per open, not one per keystroke.
  const draftWarnedRef = useRef(false);
  // Whether the Dialog moves focus into the date field as it opens; settled by
  // the populate below, which knows whether a draft is offered (see
  // `focusDateOnOpen`).
  const [focusDateWhenOpened, setFocusDateWhenOpened] = useState(false);
  // Bumped by each populate, so the refs that track one open of the form start
  // over with it (the effect after this block).
  const [formSession, setFormSession] = useState(0);

  // Populate form when opening for edit (or reset on create). During render,
  // not in an effect, so the render that opens the Dialog already holds the
  // fresh form and the draft offer: the autosave effect never sees last
  // session's values, and the Dialog's focus-on-open sees the offer.
  // customFieldDefs is deliberately not part of the key — field defs shouldn't
  // reset the form values just because a new field was added mid-session.
  //
  // The units `populateForm` wrote the form's text in: the length text and its
  // conversion are always in one unit, so a change of units while the form is
  // open, or closed for a pick on the map, writes the fields again (dropping
  // what was typed) rather than saving feet as metres, and leaves the files, the
  // uploads and the draft trip as the session has them (`unitsOnly`). Guard:
  // `lengthFieldClients.test.ts` ("every form of a length field converts it"),
  // and `TripLogDialog.render.test.tsx` ("a trip log being edited, when the
  // units change under it").
  const openKey = open ? (tripLog?.id ?? "") : null;
  const [populatedFor, setPopulatedFor] = useState<string | null>(null);
  const [seededUnits, setSeededUnits] = useState(displayUnits());
  if (openKey !== populatedFor) {
    setPopulatedFor(openKey);
    if (openKey !== null) {
      // Each open (re)loads an existing trip's media, the return from picking
      // too; see the media effect below.
      setMediaLoading(!!tripLog);
      if (picking) {
        // Returning from a pick-on-map cycle — don't reset form state, unless
        // the units changed meanwhile: the typed length is in the old ones.
        setPicking(false);
        if (seededUnits === displayUnits()) setFocusDateWhenOpened(false);
        else populateForm({ unitsOnly: true });
      } else {
        populateForm();
      }
    }
  } else if (open && seededUnits !== displayUnits()) {
    populateForm({ unitsOnly: true });
  }

  // The user arrived, changed or went (an expiry) while the form was open:
  // check the slot for them now, and drop an offer made to someone else.
  if (
    open &&
    !tripLog &&
    openKey === populatedFor &&
    draftCheckedFor !== currentUserId
  ) {
    setDraftCheckedFor(currentUserId);
    setRestorableDraft(
      currentUserId ? readTripDraft(currentUserId, new Date()) : null,
    );
  }

  function populateForm({ unitsOnly = false } = {}) {
    setSeededUnits(displayUnits());
    let initialDate: string;
    let initialEndDate: string;
    let initialNotes: string;
    let initialSelectedPlaceIds: string[];
    let initialDisplayNameInput: string;
    let initialSelectedTypes: string[];
    let initialFieldValues: Record<string, string>;
    if (tripLog) {
      initialDate = tripLog.date.split("T")[0];
      initialEndDate = tripLog.endDate?.split("T")[0] ?? "";
      initialNotes = tripLog.notes ?? "";
      initialSelectedPlaceIds = tripLog.places.map((c) => c.id);
      initialDisplayNameInput = tripLog.displayName ?? "";
      // Enforce here rather than letting the effect below do it, so the
      // unsaved-changes snapshot taken next already includes the tag — a trip
      // that predates enforcement would otherwise read as dirty the instant it
      // opened, and prompt on close without the user touching anything.
      initialSelectedTypes = enforceCanyoningTag(
        tripLog.types,
        linksCanyon(placeTypeIdsFor(initialSelectedPlaceIds)),
      );
      // Populate existing custom field values as strings
      const vals: Record<string, string> = {};
      for (const def of customFieldDefs) {
        const raw = tripLog.customFields[def.key];
        vals[def.key] = fieldInputText(def.key, raw);
      }
      initialFieldValues = vals;
    } else {
      // A track's own day and place, or the place the dialog was opened on and
      // today. A place the user no longer has is left out rather than linked.
      const fromTrackPrefill = fromTrack
        ? tripPrefillFromTrack(fromTrack)
        : null;
      initialDate = prefill?.date ?? fromTrackPrefill?.date ?? todayDateKey();
      initialEndDate = fromTrackPrefill?.endDate ?? "";
      initialNotes = prefill?.notes ?? "";
      initialSelectedPlaceIds = prefill
        ? prefill.placeIds
        : fromTrackPrefill
          ? fromTrackPrefill.placeIds.filter((id) =>
              places.some((place) => place.id === id),
            )
          : defaultPlaceId
            ? [defaultPlaceId]
            : [];
      initialDisplayNameInput = prefill?.displayName ?? "";
      initialSelectedTypes = enforceCanyoningTag(
        prefill?.types ?? [],
        linksCanyon(
          prefill
            ? prefill.placeTypeIds
            : placeTypeIdsFor(initialSelectedPlaceIds),
        ),
      );
      initialFieldValues = {};
    }
    setDate(initialDate);
    setEndDate(initialEndDate);
    setShowEnd(initialEndDate !== "");
    setNotes(initialNotes);
    setSelectedPlaceIds(initialSelectedPlaceIds);
    setDisplayNameInput(initialDisplayNameInput);
    setSelectedTypes(initialSelectedTypes);
    setAddedTypes([]);
    setCreating(null);
    setFieldValues(initialFieldValues);
    setKeptFieldKeys(
      new Set(
        Object.entries(tripLog?.customFields ?? {})
          .filter(([, value]) => value != null)
          .map(([key]) => key),
      ),
    );
    setMode("form");
    setPlaceSearch("");
    setPlacesError(null);
    setTypesError(null);
    const initialFingerprint = tripFormFingerprint({
      date: initialDate,
      endDate: initialEndDate,
      notes: initialNotes,
      selectedPlaceIds: initialSelectedPlaceIds,
      displayNameInput: initialDisplayNameInput,
      selectedTypes: initialSelectedTypes,
      fieldValues: initialFieldValues,
      creating: null,
    });
    setInitialFormSnapshot(initialFingerprint);
    setPristineFormSnapshot(initialFingerprint);
    // Offer any autosaved draft rather than restoring it silently: someone who
    // opened this to log today's trip would otherwise find last Tuesday's text
    // already typed and have to work out where it came from. Edit mode never
    // reads the draft — it holds a create form, and pouring it into an existing
    // trip would overwrite a saved one (tripDraft.ts re-checks `mode` too).
    const foundDraft =
      tripLog || !currentUserId
        ? null
        : readTripDraft(currentUserId, new Date());
    setRestorableDraft(foundDraft);
    setDraftCheckedFor(currentUserId);
    setFocusDateWhenOpened(foundDraft === null);
    setError(null);
    setShowFieldErrors(false);
    setShowAddField(false);
    setNewFieldLabel("");
    setNewFieldType("string");
    if (unitsOnly) return;
    // Reset media/draft tracking each time the dialog opens.
    setMedia([]);
    setDraftTripId(null);
    setUploadedIds([]);
    setFormSession((session) => session + 1);
  }

  useEffect(() => {
    committedRef.current = false;
    draftPromiseRef.current = null;
    draftWarnedRef.current = false;
  }, [formSession]);

  // Open ready to type: the Dialog focuses the date field (`data-autofocus`).
  // Three deliberate opt-outs, which leave focus on the title:
  //  - a draft is being offered: the banner asks a question, and pulling focus
  //    into the form invites typing into fields that Restore is about to
  //    overwrite.
  //  - narrow web: focusing pops the on-screen keyboard over the form before
  //    the user has decided to type, hiding the fields they came to fill in.
  //  - the return from picking a point on the map: the date is not what the
  //    user was doing.
  const focusDateOnOpen = !isMobile && focusDateWhenOpened;

  // The form as the draft stores it — one object feeding both the dirty-check
  // and the autosave, so the two can't disagree about what "the form" is.
  const currentForm: TripDraftForm = useMemo(
    () => ({
      date,
      endDate,
      notes,
      selectedPlaceIds,
      displayNameInput,
      selectedTypes,
      fieldValues,
      creating,
    }),
    [
      date,
      endDate,
      notes,
      selectedPlaceIds,
      displayNameInput,
      selectedTypes,
      fieldValues,
      creating,
    ],
  );
  const currentFingerprint = useMemo(
    () => tripFormFingerprint(currentForm),
    [currentForm],
  );

  // Real dirty-check: current form fields vs. the snapshot taken when the
  // dialog was (re)populated — not just "the dialog is open". Uploads persist
  // at once, but only Discard can undo them, so they count too.
  const isDirty =
    open &&
    initialFormSnapshot !== null &&
    (uploadedIds.length > 0 || currentFingerprint !== initialFormSnapshot);

  // Whether there's anything in the form worth keeping. Measured against the
  // pristine baseline, so a restored draft still counts as worth keeping even
  // though the guard considers it clean.
  const draftWorthKeeping =
    open &&
    !tripLog &&
    pristineFormSnapshot !== null &&
    currentFingerprint !== pristineFormSnapshot;

  // Autosave the create form so a phone call, a tab eviction or a flat battery
  // doesn't take it — the exits `Dialog`'s `discard` structurally cannot
  // cover, because nobody is there to answer its prompt.
  useEffect(() => {
    if (!open || tripLog || !currentUserId) return;
    // Don't overwrite the draft we're currently offering to restore.
    if (restorableDraft) return;
    const timer = setTimeout(() => {
      // Checked at fire time, not effect time: a save that resolves while this
      // timer is pending would otherwise be followed by the timer re-writing a
      // draft for the trip that was just saved.
      if (committedRef.current) return;
      if (!draftWorthKeeping) {
        // Back to a fresh form — the user emptied it, so the draft goes too.
        clearTripDraft();
        return;
      }
      const result = writeTripDraft(currentUserId, currentForm, new Date());
      if (result.status === "saved") return;
      // A draft the user assumes exists but doesn't is the exact failure this
      // feature exists to prevent, so say so instead of failing quietly. Once
      // per open — this runs on every keystroke.
      if (draftWarnedRef.current) return;
      draftWarnedRef.current = true;
      if (result.status === "too-large") {
        toast.error(
          t`These notes are too long to save a local draft. Save the trip so it isn't lost.`,
        );
      } else {
        console.error(result.error);
        toast.error(
          t`Couldn't save a local draft of this trip. Save it so it isn't lost.`,
        );
      }
    }, DRAFT_AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    open,
    tripLog,
    currentUserId,
    restorableDraft,
    draftWorthKeeping,
    currentForm,
    toast,
  ]);

  function handleRestoreDraft() {
    if (!restorableDraft) return;
    const { form } = restorableDraft;
    setDate(form.date);
    setEndDate(form.endDate);
    setShowEnd(form.endDate !== "");
    setNotes(form.notes);
    setSelectedPlaceIds(form.selectedPlaceIds);
    setDisplayNameInput(form.displayNameInput);
    setSelectedTypes(form.selectedTypes);
    setFieldValues(form.fieldValues);
    // A restored answer is the user's typing too: keep it on the form whatever
    // the restored tags say, or the save would drop it.
    setKeptFieldKeys(
      (prev) =>
        new Set([
          ...prev,
          ...Object.keys(form.fieldValues).filter(
            (key) => form.fieldValues[key] !== "",
          ),
        ]),
    );
    setCreating(form.creating);
    // The guard's baseline moves with the restore: the form was just populated
    // from the draft, so "dirty" means changed *since* the restore. Closing
    // straight after restoring shouldn't prompt to discard changes the user
    // just asked to keep — and the draft stays on disk regardless.
    setInitialFormSnapshot(tripFormFingerprint(form));
    // pristineFormSnapshot deliberately does NOT move — the restored form is
    // still worth autosaving, so it survives a second eviction.
    setRestorableDraft(null);
  }

  function handleDiscardDraft() {
    clearTripDraft();
    setRestorableDraft(null);
  }

  // In edit mode, fetch the trip's existing media (with fresh presigned URLs).
  useEffect(() => {
    if (!open || !tripLog) return;
    const { id } = tripLog;
    getTripLog(id)
      .then((full) => setMedia(full.media ?? []))
      .catch((err) => {
        console.error(err);
        setError(messageFromError(err, t`Couldn't load trip files.`));
      })
      .finally(() => setMediaLoading(false));
  }, [open, tripLog?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resolve the ordered placeIds for the trip payload, creating the pending
  // inline place (if any) first and appending it last.
  async function resolvePlaceIds(): Promise<string[]> {
    if (!creating) return selectedPlaceIds;
    if (!creating.name.trim()) throw new Error(t`Place name is required.`);
    const read = readPosition(creating.position, mapView);
    if ("error" in read) throw new Error(positionMessage(read.error));
    const c = await createPlace({
      name: creating.name.trim(),
      latitude: read.latitude,
      longitude: read.longitude,
      // Creating a place INLINE from a trip log, by typing a name that matches
      // nothing. Canyon deliberately, and not a picker: the user is logging a
      // trip, not filing a place, and interrupting that with a type question
      // to answer a name they already typed is the wrong moment. The type is
      // one tap to change on the place itself afterwards.
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
    });
    onPlaceCreated?.();
    return [...selectedPlaceIds, c.id];
  }

  // The trip id media should link to: a real trip in edit mode, otherwise a
  // draft created on first upload. Guarded so concurrent uploads create one trip.
  function ensureLinkedTripId(): Promise<string> {
    if (tripLog) return Promise.resolve(tripLog.id);
    if (draftTripId) return Promise.resolve(draftTripId);
    if (draftPromiseRef.current) return draftPromiseRef.current;

    const customFields: Record<string, unknown> = {};
    for (const def of visibleFieldDefs) {
      customFields[def.key] = coerceFieldInput(
        def.key,
        getFieldValue(def.key),
        def.type,
      );
    }
    // placeIds and displayName are independent — an empty/unnamed draft is
    // valid (derives "Untitled trip" until the user fills in either).
    const promise = createTripLog({
      date,
      endDate: tripEndDateToSave(date, endDate),
      notes: notes || null,
      customFields,
      placeIds: selectedPlaceIds,
      displayName: displayNameInput.trim() || null,
      types: selectedTypes,
    })
      .then((trip) => {
        setDraftTripId(trip.id);
        return trip.id;
      })
      .catch((err) => {
        draftPromiseRef.current = null;
        throw err;
      });
    draftPromiseRef.current = promise;
    return promise;
  }

  function handleMediaUploaded(item: MediaItem) {
    setMedia((prev) => [...prev, item]);
    setUploadedIds((prev) => [...prev, item.id]);
  }

  function handleMediaDeleted(id: string) {
    setMedia((prev) => prev.filter((m) => m.id !== id));
    setUploadedIds((prev) => prev.filter((u) => u !== id));
  }

  // A track file onto the draft trip (made on the first one), so it can be
  // taken out again and a Cancel deletes it with the draft.
  async function addTrackFile(file: File, sourceMediaId?: string) {
    const tripId = await ensureLinkedTripId();
    const item = await uploadTripTrack(tripId, file, sourceMediaId);
    setMedia((prev) => [...prev, item]);
  }

  // Add a way: the picker's choice, fetched or written out as a file, then
  // copied onto the trip like any track.
  const [wayBusy, setWayBusy] = useState(false);
  const [wayError, setWayError] = useState<string | null>(null);
  async function addWay(way: TripWay) {
    setWayBusy(true);
    setWayError(null);
    // Counts as an upload, so Save and closing wait for the copy.
    handleUploadBusy(true);
    try {
      await addTrackFile(await way.load(), way.sourceMediaId);
      setMode("form");
    } catch (err) {
      console.error(err);
      setWayError(messageFromError(err, ADD_WAY.copy.tripFailed));
    } finally {
      setWayBusy(false);
      handleUploadBusy(false);
    }
  }

  // "Log a trip" on a track: the track goes into the form as a copy of its file
  // on the draft trip, the same way a file the user drops here does, so it can
  // be taken out again and a Cancel deletes it with the draft. Once per open.
  // The form state it reads is the populate's, which was set during render.
  const [attachingTrack, setAttachingTrack] = useState(false);
  // Places near where the track began and ended, offered as chips.
  const [nearPlaceIds, setNearPlaceIds] = useState<string[]>([]);
  const attachedSessionRef = useRef(-1);
  useEffect(() => {
    if (!open || tripLog || !fromTrack) return;
    if (attachedSessionRef.current === formSession) return;
    attachedSessionRef.current = formSession;
    setAttachingTrack(true);
    void (async () => {
      try {
        const file = await fetchMediaFile(
          fromTrack.mediaId,
          fromTrack.filename,
        );
        setNearPlaceIds(
          tripPrefillFromTrack(
            { startedAt: null, ends: gpxEnds(await file.text()) },
            undefined,
            places,
          ).nearPlaceIds,
        );
        // The copy names its recording, so the recording stops offering
        // "Log a trip".
        await addTrackFile(file, fromTrack.mediaId);
      } catch (err) {
        console.error(err);
        setError(
          messageFromError(
            err,
            t`Couldn't add the route to this trip. You can add it below.`,
          ),
        );
      } finally {
        setAttachingTrack(false);
      }
    })();
    // The attach runs once per open (formSession); the form's own state is read
    // as it is at that moment, not re-run when it changes.
  }, [open, tripLog, fromTrack, formSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cancel/close. If a draft trip was materialised but never saved, delete it
  // (cascades its media from S3 + DB + quota) before closing.
  async function handleRequestClose() {
    if (saving) return;
    if (draftTripId && !committedRef.current) {
      try {
        await deleteTripLog(draftTripId);
      } catch (err) {
        console.error(err);
        setError(
          messageFromError(err, t`Couldn't discard uploaded files. Try again.`),
        );
        return;
      }
    }
    if (tripLog && !committedRef.current && uploadedIds.length > 0) {
      try {
        await discardUploads(uploadedIds, handleMediaDeleted);
      } catch (err) {
        console.error(err);
        setError(
          messageFromError(err, t`Couldn't discard uploaded files. Try again.`),
        );
        return;
      }
    }
    onClose();
  }

  // Reached only when clean, or once the dialog's discard confirm is answered
  // with its verb. "Discard" is the deliberate answer the autosaved draft can't
  // second-guess; create mode only, so discarding *edits* to a saved trip
  // doesn't take an unrelated create draft with it.
  function closeAndForget() {
    if (isDirty && !tripLog) clearTripDraft();
    void handleRequestClose();
  }

  function getFieldValue(key: string): string {
    return fieldValues[key] ?? "";
  }

  /** A leftover value as its row reads it: a length with its unit. */
  function leftoverText(def: { key: string; type: TripLogCustomFieldType }) {
    const value = coerceFieldInput(
      def.key,
      getFieldValue(def.key),
      def.type,
      tripLog?.customFields[def.key],
    );
    const text = formatFieldValue(value, def.type);
    return typeof value === "number" ? withFieldUnit(def.key, text) : text;
  }

  function setFieldValue(key: string, value: string) {
    setKeptFieldKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    setFieldValues((prev) => ({ ...prev, [key]: value }));
  }

  function removeLeftoverField(key: string) {
    setKeptFieldKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setFieldValues((prev) => ({ ...prev, [key]: "" }));
  }

  function handlePickCoords() {
    if (!onPickCoords) return;
    setPicking(true);
    onPickCoords((lat, lng) => {
      setCreating((prev) =>
        prev
          ? { ...prev, position: positionText(lat, lng) }
          : { name: "", position: positionText(lat, lng) },
      );
    });
  }

  // ── Places, a mode of this dialog ──────────────────────────────────────
  const selectedCount = selectedPlaceIds.length + (creating ? 1 : 0);
  const needle = placeSearch.trim().toLowerCase();
  const pinnedPlaces = selectedPlaceIds
    .map((id) => places.find((place) => place.id === id))
    .filter((place): place is TPlace => !!place);
  const matches = places.filter(
    (place) =>
      !selectedPlaceIds.includes(place.id) &&
      place.name.toLowerCase().includes(needle),
  );

  function openPlacesPicker() {
    setPlaceSearch("");
    setPlacesError(null);
    setMode("places");
  }

  const backFromWay = () =>
    wayMode === "sources" ? setMode("form") : setWayMode("sources");

  function backToForm() {
    setMode("form");
    setPlacesError(null);
    // After the form is shown again: focus goes back to the field that opened
    // the picker rather than to the top of the dialog.
    requestAnimationFrame(() =>
      placesFieldRef.current?.querySelector("button")?.focus(),
    );
  }

  // Order is kept: a trip's place order is what its derived title reads, so
  // "Claustral and Ranon" is a different title from "Ranon and Claustral".
  function togglePlace(id: string) {
    setPlacesError(null);
    if (selectedPlaceIds.includes(id)) {
      setSelectedPlaceIds(selectedPlaceIds.filter((other) => other !== id));
      return;
    }
    if (selectedCount >= MAX_PLACES_PER_TRIP) {
      setPlacesError(TRIP_PLACES_CAP_SENTENCE);
      return;
    }
    setSelectedPlaceIds([...selectedPlaceIds, id]);
  }

  function startCreate(name: string) {
    if (selectedCount >= MAX_PLACES_PER_TRIP) {
      setPlacesError(TRIP_PLACES_CAP_SENTENCE);
      return;
    }
    setCreating({
      name,
      position: creating?.position ?? "",
    });
    setPlaceSearch("");
  }

  // ── Types ──────────────────────────────────────────────────────────────
  // The vocabulary in a stable order — seeds, then the user's history, then
  // types added here — each shown in the casing the SELECTION uses, so a picked
  // "Canyoning" lights the seeded "canyoning" chip instead of adding a second.
  const typeOptions = useMemo(
    () =>
      tripTypeOptions(
        [...TRIP_TYPE_SUGGESTIONS, ...existingTripTypes, ...addedTypes],
        selectedTypes,
      ),
    [existingTripTypes, addedTypes, selectedTypes],
  );

  // The canyoning tag is locked (shown, not removable) while a place is linked
  // — the API re-adds it on save, so offering to remove it would be a lie.
  // Unlink the places and it becomes an ordinary tag.
  const lockedTypes = useMemo(
    () =>
      new Set(
        linkedCanyon
          ? typeOptions
              .filter(
                (option) => option.value.toLowerCase() === CANYONING_TRIP_TYPE,
              )
              .map((option) => option.value)
          : [],
      ),
    [linkedCanyon, typeOptions],
  );

  function toggleType(value: string) {
    setTypesError(null);
    if (selectedTypes.includes(value)) {
      setSelectedTypes(
        enforceCanyoningTag(
          selectedTypes.filter((type) => type !== value),
          linkedCanyon,
        ),
      );
      return;
    }
    if (selectedTypes.length >= MAX_TRIP_TYPES_PER_TRIP) {
      setTypesError(
        t`A trip can have at most ${MAX_TRIP_TYPES_PER_TRIP} types.`,
      );
      return;
    }
    setSelectedTypes([...selectedTypes, value]);
  }

  // Case-insensitive: adding "Canyoning" over "canyoning" picks the existing
  // chip, because the API rejects case-variant duplicates.
  function addType(label: string) {
    const existing = typeOptions.find(
      (option) => option.value.toLowerCase() === label.toLowerCase(),
    );
    const value = existing?.value ?? label;
    setAddedTypes((current) =>
      current.some((type) => type.toLowerCase() === value.toLowerCase())
        ? current
        : [...current, value],
    );
    if (!selectedTypes.includes(value)) toggleType(value);
  }

  const typesHint =
    [
      linkedCanyon ? TRIP_FORM.copy.typeCanyoningHint : null,
      selectedTypes.length > 1 ? TRIP_FORM.copy.typeStarHint : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  // Enter-to-submit. This repeats the Save button's `disabled` condition on
  // purpose: a form still submits on Enter while its submit button is disabled,
  // so the precondition has to be enforced here too or Enter becomes a way
  // around it (notably a second save while one is already in flight). The Save
  // button is `type="submit"` with no onClick, so pointer and keyboard share
  // this single path and cannot both fire for one interaction.
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A track being attached is part of what the save would carry.
    if (saving || attachingTrack) return;
    void handleSave();
  }

  async function handleSave() {
    // Every check runs, so one press lights every bad field. Blocks save if any
    // custom numeric field is invalid (e.g. "5.5" in an integer field) so it
    // can't be silently mangled on save.
    setShowFieldErrors(true);
    const customFieldInvalid = visibleFieldDefs.some(
      (def) => customFieldValueError(def, getFieldValue(def.key)) != null,
    );
    const positionInvalid =
      creating !== null && "error" in readPosition(creating.position, mapView);
    if (!date || customFieldInvalid || positionInvalid) {
      setError(TRIP_FORM.copy.fixFields);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Resolve place selection (may create a place inline)
      const placeIds = await resolvePlaceIds();
      const displayName = displayNameInput.trim() || null;
      const types = selectedTypes;

      // Only the fields the form actually showed. A definition scoped to a
      // type this trip does not visit is not "empty" here — it was never asked,
      // and writing a null for it would be this form inventing an answer.
      const customFields: Record<string, unknown> = {};
      for (const def of visibleFieldDefs) {
        const raw = getFieldValue(def.key);
        customFields[def.key] = coerceFieldInput(
          def.key,
          raw,
          def.type,
          tripLog?.customFields[def.key],
        );
      }

      let saved: TTripLog | undefined;
      if (tripLog) {
        saved = await updateTripLog(tripLog.id, {
          date,
          endDate: tripEndDateToSave(date, endDate),
          notes: notes || null,
          customFields,
          placeIds,
          displayName,
          types,
        });
      } else if (draftTripId) {
        // A draft was already created to hold uploaded files — persist the form.
        saved = await updateTripLog(draftTripId, {
          date,
          endDate: tripEndDateToSave(date, endDate),
          notes: notes || null,
          customFields,
          placeIds,
          displayName,
          types,
        });
      } else {
        await createTripLog({
          date,
          endDate: tripEndDateToSave(date, endDate),
          notes: notes || null,
          customFields,
          placeIds,
          displayName,
          types,
        });
      }
      committedRef.current = true;
      // The trip is persisted server-side; the local draft has done its job.
      // Only in create mode — in edit mode the slot holds an unrelated create
      // draft that this save says nothing about.
      if (!tripLog) clearTripDraft();
      onSaved(saved);
      if (tripLog) toast.done(TRIP_FORM.copy.saved);
      else
        toast.done(
          TRIP_FORM.copy.logged,
          loggedAction?.({
            date,
            endDate: tripEndDateToSave(date, endDate),
            types,
            placeIds,
          }),
        );
      onClose();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, TRIP_FORM.copy.saveFailed));
    } finally {
      setSaving(false);
    }
  }

  async function handleAddField() {
    const result = buildCustomFieldDef(
      {
        label: newFieldLabel,
        type: newFieldType,
        bounded: newFieldBounded,
        min: newFieldMin,
        max: newFieldMax,
      },
      customFieldDefs,
    );
    if ("error" in result) {
      setAddFieldError(result.error);
      return;
    }
    setAddingField(true);
    setAddFieldError(null);
    try {
      // ROW-GRAIN, not a whole-list PATCH: definitions are rows, and the list
      // write would have wiped the scoping off every one of them. The server
      // returns the surviving list, so this uses the server's answer rather
      // than a locally-appended guess.
      //
      // `appliesToAllTypes` because Logjam Web has no trip-type picker for a
      // new field yet — a field named for no trip type would otherwise appear
      // on no trip at all. Logjam GPS offers the picker.
      const updatedDefs = await createCustomField("trip-log", result.def, {
        appliesToAllTypes: true,
      });
      onCustomFieldDefsChange(updatedDefs);
      setShowAddField(false);
      setNewFieldLabel("");
      setNewFieldType("string");
      setNewFieldBounded(false);
      setNewFieldMin("");
      setNewFieldMax("");
    } catch (err) {
      console.error(err);
      setAddFieldError(
        messageFromError(err, t`Couldn't save the attribute. Try again.`),
      );
    } finally {
      setAddingField(false);
    }
  }

  const derivedTitle = formatTripPlaceNames(selectedPlaceNames);

  const sections: Record<SectionKeysOn<typeof TRIP_FORM, "web">, ReactNode> = {
    date: (
      <>
        {showEnd ? (
          <DateRangeField
            label={TRIP_FORM.copy.dates}
            start={date || null}
            end={endDate || null}
            onChange={(start, end) => {
              // Its clear button is "Remove end date": the trip keeps its day.
              if (start) setDate(start);
              else setShowEnd(false);
              setEndDate(end ?? "");
            }}
            hint={
              isFutureDate(endDate || date)
                ? TRIP_FORM.copy.futureDate
                : undefined
            }
            labels={{
              none: TRIP_FORM.copy.dateMissing,
              clear: TRIP_FORM.copy.removeEndDate,
              prevMonth: TRIP_PLAN_PAGE.copy.datesPrevMonth,
              nextMonth: TRIP_PLAN_PAGE.copy.datesNextMonth,
            }}
          />
        ) : (
          <>
            <TextField
              data-autofocus={focusDateOnOpen || undefined}
              label={TRIP_FORM.copy.date}
              type="date"
              required
              requiredMark
              reserveError
              value={date}
              onChange={(event) => setDate(event.target.value)}
              error={
                showFieldErrors && !date ? TRIP_FORM.copy.dateMissing : null
              }
              // Non-blocking — a future date is allowed (trip planning), it is
              // only flagged so an accidental typo doesn't pass unnoticed.
              hint={isFutureDate(date) ? TRIP_FORM.copy.futureDate : undefined}
            />
            <Button
              compact
              icon="add"
              className={classes.endDate}
              onClick={() => setShowEnd(true)}
            >
              {TRIP_FORM.copy.addEndDate}
            </Button>
          </>
        )}
        {!tripLog && (
          <p className={classes.muted}>{TRIP_FORM.copy.outingHint}</p>
        )}
      </>
    ),
    places: (
      <>
        <div ref={placesFieldRef} className={classes.field}>
          <span className={classes.fieldLabel} aria-hidden>
            {TRIP_FORM.copy.places}
          </span>
          <Row
            className={classes.row}
            title={derivedTitle ?? TRIP_FORM.copy.noPlaces}
            subtitle={plural(selectedCount, "# place", "# places")}
            description={t`Places on this trip. Press to choose.`}
            leading={<IconTile icon="place" hue="var(--color-accent)" />}
            trailing={
              <Icon
                idea="disclosure"
                size={18}
                aria-hidden
                className={classes.chevron}
              />
            }
            onOpen={openPlacesPicker}
          />
          {nearPlaceIds.length > 0 && (
            <ChipPicker
              label={TRIP_NEAR_TRACK_LABEL}
              options={nearPlaceIds.flatMap((id) => {
                const place = places.find((p) => p.id === id);
                return place ? [{ value: id, label: place.name }] : [];
              })}
              selected={selectedPlaceIds}
              onToggle={togglePlace}
            />
          )}
          {/* The new place's position: typed, or picked on the map. The name
                is what was typed in the picker. */}
          {creating && (
            <div className={classes.createPlace}>
              <p className={classes.muted}>
                {creating.name
                  ? t`Where is “${creating.name}”?`
                  : t`Where is the new place?`}
              </p>
              <div className={classes.coordinates}>
                <PositionField
                  className={classes.grow}
                  value={creating.position}
                  onChange={(position) =>
                    setCreating((prev) => (prev ? { ...prev, position } : prev))
                  }
                  reference={mapView}
                  showError={showFieldErrors}
                  required
                />
                {onPickCoords && (
                  <FieldBeside>
                    <Button
                      variant="outline"
                      icon="addPlace"
                      onClick={handlePickCoords}
                    >
                      {PLACE_FORM.copy.selectOnMap}
                    </Button>
                  </FieldBeside>
                )}
              </div>
            </div>
          )}
        </div>
      </>
    ),
    title: (
      <>
        {/* Overrides the derived title (the joined place names). */}
        <TextField
          label={TRIP_FORM.copy.title}
          value={displayNameInput}
          onChange={(event) => setDisplayNameInput(event.target.value)}
          hint={
            displayNameInput.trim() ? undefined : tripTitleHint(derivedTitle)
          }
        />
      </>
    ),
    type: (
      <>
        <ChipPicker
          label={TRIP_FORM.copy.type}
          options={typeOptions}
          selected={selectedTypes}
          onToggle={toggleType}
          onAdd={addType}
          addLabel={t`Add a type`}
          lockedValues={lockedTypes}
          primaryValue={
            selectedTypes.length > 1
              ? (primaryTripType(selectedTypes) ?? undefined)
              : undefined
          }
          hint={typesHint}
          error={typesError}
        />
      </>
    ),
    notes: (
      <>
        <TextArea
          label={TRIP_FORM.copy.notes}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={TRIP_FORM.copy.notesPlaceholder}
        />
      </>
    ),
    attributes: (
      <>
        <section className={classes.section}>
          <SectionHeader title={TRIP_FORM.copy.attributes} />
          {askedFieldDefs.map((def) => (
            <div key={def.key} className={classes.attribute}>
              <div className={classes.grow}>
                <CustomFieldInput
                  def={def}
                  value={getFieldValue(def.key)}
                  onChange={(value) => setFieldValue(def.key, value)}
                  showError={showFieldErrors}
                />
              </div>
              <FieldBeside>
                <IconButton
                  icon="delete"
                  label={t`Delete the attribute ${def.label}`}
                  tone="danger"
                  onClick={() => setFieldToDelete(def)}
                />
              </FieldBeside>
            </div>
          ))}
          {showAddField ? (
            <AddCustomFieldForm
              label={newFieldLabel}
              onLabelChange={setNewFieldLabel}
              type={newFieldType}
              onTypeChange={setNewFieldType}
              onAdd={handleAddField}
              onCancel={() => {
                setShowAddField(false);
                setNewFieldLabel("");
                setNewFieldBounded(false);
                setNewFieldMin("");
                setNewFieldMax("");
                setAddFieldError(null);
              }}
              adding={addingField}
              error={addFieldError}
              bounds={{
                bounded: newFieldBounded,
                onBoundedChange: setNewFieldBounded,
                min: newFieldMin,
                onMinChange: setNewFieldMin,
                max: newFieldMax,
                onMaxChange: setNewFieldMax,
              }}
            />
          ) : (
            <Button
              compact
              icon="add"
              className={classes.addAttribute}
              onClick={() => setShowAddField(true)}
            >{t`Add an attribute`}</Button>
          )}
        </section>
      </>
    ),
    leftover: (
      <>
        {/* Not a place's "Doesn't fit this type" and its three actions:
              these are the user's own definitions, so there is nothing to
              adopt — only keep or remove. The same card row, though, so the
              two read as the same kind of thing. */}
        {leftoverFieldDefs.length > 0 && (
          <section className={classes.section}>
            <SectionHeader
              title={TRIP_FORM.copy.leftover}
              count={leftoverFieldDefs.length}
            />
            <p className={classes.muted}>{TRIP_FORM.copy.leftoverNote}</p>
            {leftoverFieldDefs.map((def) => (
              <Row
                key={def.key}
                leading={<IconTile icon="help" hue="var(--color-accent)" />}
                title={def.label}
                subtitle={leftoverText(def)}
                trailing={
                  <IconButton
                    icon="close"
                    label={t`Remove ${def.label} from this trip`}
                    onClick={() => removeLeftoverField(def.key)}
                  />
                }
              />
            ))}
          </section>
        )}
      </>
    ),
    photos: (
      <>
        {/* Media. In create mode the first upload lazily creates a draft trip
              to link files to; discarding deletes it (and its files). */}
        <section className={classes.section}>
          <SectionHeader title={TRIP_FORM.copy.photos} />
          {mediaLoading ? (
            <p className={classes.muted} role="status">{t`Loading files…`}</p>
          ) : (
            <MediaGallery
              media={media}
              variant="visual"
              canDelete
              onDeleted={handleMediaDeleted}
              emptyText={t`No photos or videos yet.`}
            />
          )}
          <MediaUpload
            category="visual"
            linkedType="tripLog"
            linkedId={tripLog ? tripLog.id : ""}
            resolveLinkedId={tripLog ? undefined : ensureLinkedTripId}
            onUploaded={handleMediaUploaded}
            onBusyChange={handleUploadBusy}
            disabled={saving}
          />
        </section>
      </>
    ),
    routes: (
      <>
        <section className={classes.section}>
          <SectionHeader title={TRIP_FORM.copy.routes} />
          {attachingTrack && (
            <p
              className={classes.muted}
              role="status"
            >{t`Adding the route…`}</p>
          )}
          {!mediaLoading && (
            <MediaGallery
              media={media}
              variant="tracks"
              canDelete
              onDeleted={handleMediaDeleted}
              emptyText={TRIP_PAGE.copy.routesEmpty}
            />
          )}
          <Button
            icon="add"
            variant="outline"
            onClick={() => {
              setWayError(null);
              setWayMode("sources");
              setMode("way");
            }}
            disabled={saving}
            disabledReason={t`Saving…`}
          >
            {ADD_WAY.copy.title}
          </Button>
        </section>
      </>
    ),
  };

  return (
    <>
      <Dialog
        open={open}
        title={
          mode === "places"
            ? t`Places on this trip`
            : mode === "way"
              ? tripWayTitle(wayMode)
              : tripLog
                ? TRIP_FORM.copy.editTitle
                : TRIP_FORM.copy.addTitle
        }
        size="large"
        // A file still landing would miss the delete Discard does.
        dismissible={!saving && uploading === 0 && !wayBusy}
        // Inside the picker, every way out means "back to the form" — not
        // "throw away everything I just typed".
        onClose={
          mode === "places"
            ? backToForm
            : mode === "way"
              ? backFromWay
              : closeAndForget
        }
        discard={
          isDirty && mode === "form" ? abandonConfirm("trip", !tripLog) : null
        }
        footer={(requestClose) =>
          mode === "places" ? (
            <Button
              variant="filled"
              icon="done"
              onClick={backToForm}
            >{t`Done`}</Button>
          ) : mode === "way" ? (
            <Button
              icon="back"
              onClick={backFromWay}
              disabled={wayBusy}
              disabledReason={t`Adding…`}
            >
              {wayMode === "sources" ? t`Back to the trip` : t`Back`}
            </Button>
          ) : (
            <>
              <Button
                onClick={requestClose}
                disabled={saving || uploading > 0}
                disabledReason={saving ? t`Saving…` : t`Uploading…`}
              >{t`Cancel`}</Button>
              {/* type="submit" with no onClick — handleSubmit is the only save
                  path, so a click can't fire alongside the form's submit. */}
              <Button
                type="submit"
                form={formId}
                variant="filled"
                busy={saving || attachingTrack}
              >
                {tripLog ? TRIP_FORM.copy.saveSubmit : TRIP_FORM.copy.addSubmit}
              </Button>
            </>
          )
        }
      >
        {mode === "way" && (
          <TripWayPicker
            mode={wayMode}
            onMode={setWayMode}
            // Nothing is pickable while the trip's files load. Guard:
            // TripLogDialog.way.test.tsx.
            busy={wayBusy || mediaLoading || attachingTrack}
            error={wayError}
            onTrip={media}
            onPick={addWay}
          />
        )}

        {mode === "places" && (
          <div className={classes.picker}>
            <SearchField
              label={t`Search your places`}
              value={placeSearch}
              // eslint-disable-next-line no-restricted-syntax -- mounts after the dialog is open, where autoFocus works
              autoFocus
              onChange={(event) => {
                setPlaceSearch(event.target.value);
                setPlacesError(null);
              }}
              onKeyDown={(event) => {
                // Enter takes the obvious one: the first match, or the new place
                // when nothing matches. Never the dialog's submit.
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (matches[0]) togglePlace(matches[0].id);
                else if (needle && !creating) startCreate(placeSearch.trim());
              }}
            />
            <FieldError message={placesError} />
            {selectedCount > 0 && (
              <section className={classes.section}>
                <SectionHeader title={t`On this trip`} count={selectedCount} />
                {pinnedPlaces.map((place, index) => (
                  <Row
                    key={place.id}
                    className={classes.row}
                    title={place.name}
                    subtitle={t`${index + 1} of ${selectedCount}`}
                    description={t`On this trip. Press to take it off.`}
                    leading={<IconTile icon="done" hue="var(--color-accent)" />}
                    onOpen={() => togglePlace(place.id)}
                  />
                ))}
                {creating && (
                  <Row
                    className={classes.row}
                    title={creating.name || t`New place`}
                    subtitle={t`${selectedCount} of ${selectedCount} · made when the trip is saved`}
                    description={t`A new place. Press to take it off.`}
                    leading={
                      <IconTile icon="addPlace" hue="var(--color-accent)" />
                    }
                    onOpen={() => setCreating(null)}
                  />
                )}
              </section>
            )}
            <section className={classes.section}>
              <SectionHeader
                title={needle ? t`Matches` : t`Your places`}
                count={matches.length}
              />
              {needle && !creating && (
                <Row
                  className={classes.row}
                  title={t`Create “${placeSearch.trim()}”`}
                  subtitle={t`A new canyon, made when the trip is saved`}
                  leading={
                    <IconTile icon="addPlace" hue="var(--color-neutral)" />
                  }
                  onOpen={() => startCreate(placeSearch.trim())}
                />
              )}
              {matches.length === 0 ? (
                <p className={classes.muted}>
                  {places.length === 0
                    ? t`No places yet. You can log the trip now and link a place later.`
                    : t`Nothing matches that name.`}
                </p>
              ) : (
                matches.map((place) => (
                  <Row
                    key={place.id}
                    className={classes.row}
                    title={place.name}
                    description={t`Press to add it to this trip.`}
                    leading={<IconTile icon="add" hue="var(--color-neutral)" />}
                    onOpen={() => togglePlace(place.id)}
                  />
                ))
              )}
            </section>
          </div>
        )}

        {/* Hidden rather than unmounted while the picker is up, so an upload in
            flight and a half-typed attribute survive the trip there and back.
            The form spans the whole body; its Save lives in the footer and is
            tied to it by id, so Enter in any field saves. */}
        <form
          id={formId}
          noValidate
          onSubmit={handleSubmit}
          className={classes.form}
          hidden={mode !== "form"}
        >
          {/* Autosaved-draft offer. An offer rather than a silent repopulate:
              the form stays fresh until the user asks for the draft back, so
              nobody has to work out why last Tuesday's text is in today's
              trip. Carries only a timestamp — no place names, no notes — so
              the prompt itself can't leak the payload. */}
          {restorableDraft && (
            <div role="status" className={classes.draft}>
              <p className={classes.draftText}>
                {t`You have an unsaved trip from ${formatDraftSavedAt(restorableDraft.savedAt)}.`}
              </p>
              <div className={classes.draftActions}>
                <Button
                  compact
                  onClick={handleDiscardDraft}
                >{t`Discard`}</Button>
                <Button
                  compact
                  variant="outline"
                  onClick={handleRestoreDraft}
                >{t`Restore`}</Button>
              </div>
            </div>
          )}

          {contractSectionKeys(TRIP_FORM, "web").map((key) => (
            <Fragment key={key}>{sections[key]}</Fragment>
          ))}
          {error && <ErrorBanner message={error} />}
        </form>
      </Dialog>

      {/* Impact-aware delete confirm (shared with Settings). On delete the
          server strips the field's values from all trips; mirror that locally
          by dropping the form value. */}
      <DeleteCustomFieldDialog
        entity="trip-log"
        def={fieldToDelete}
        onClose={() => setFieldToDelete(null)}
        onDeleted={(remaining) => {
          onCustomFieldDefsChange(remaining);
          if (fieldToDelete) {
            const { key } = fieldToDelete;
            setFieldValues((prev) => {
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }
        }}
      />
    </>
  );
}

export default TripLogDialog;
