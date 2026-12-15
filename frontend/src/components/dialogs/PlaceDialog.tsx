import {
  Fragment,
  useState,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from "react";
import type {
  ScopedCustomFieldDef,
  TripLogCustomFieldType,
  MediaItem,
} from "@logjam/shared";
import {
  abandonConfirm,
  fieldInputText,
  contractSectionKeys,
  placeAttributesTitle,
  PLACE_FORM,
  type SectionKeysOn,
  mediaCategory,
  buildCustomFieldDef,
  fieldValue,
  setFieldValues as withFieldValues,
  SYSTEM_PLACE_TYPE_IDS,
  placeFormDefs,
  LATITUDE_RANGE,
  LONGITUDE_RANGE,
  isSystemFieldDef,
  isValidLatitude,
  isValidLongitude,
  coordinateNumber,
  settleCoordinates,
  pointBox,
  PLACE_PAGE,
  displayUnits,
  t,
  deleteSourceLabel,
  placeEditChanges,
  touchedFieldValues,
  type PlaceFormValues,
  sourceRows,
  sourcesPatch,
  type SourceRow,
  type LonLatBox,
} from "@logjam/shared";
import type { NumericFieldConstraints } from "../../numberInput";
import type { TPlace, TPlaceType } from "../../placeUtils";
import {
  updatePlace,
  createPlace,
  deletePlace,
  getPlaceDetail,
  createCustomField,
} from "../../placeUtils";
import { messageFromError } from "../../errors/messageFromError";
import { useToast } from "../feedback/ToastProvider";
import { discardUploads } from "./discardUploads";
import AddCustomFieldForm from "./AddCustomFieldForm";
import CustomFieldInput, { customFieldValueError } from "./CustomFieldInput";
import DeleteCustomFieldDialog from "./DeleteCustomFieldDialog";
import MediaUpload from "../media/MediaUpload";
import MediaGallery from "../media/MediaGallery";
import { placeTypeLucideIcon } from "../sidebar/panels/placeTypeIcon";
import {
  Button,
  ChipRail,
  Dialog,
  IconButton,
  NumberField,
  SectionHeader,
  TextArea,
  TextField,
  ErrorBanner,
  FieldBeside,
} from "../../ui";
import classes from "./PlaceDialog.module.css";

/** A typed coordinate that parses, else null: the position is not known yet. */
const finiteOrNull = (value: number) => (Number.isFinite(value) ? value : null);

const LAT_CONSTRAINTS: NumericFieldConstraints = {
  min: LATITUDE_RANGE.min,
  max: LATITUDE_RANGE.max,
};
const LNG_CONSTRAINTS: NumericFieldConstraints = {
  min: LONGITUDE_RANGE.min,
  max: LONGITUDE_RANGE.max,
};

/**
 * A place: what it is, where it is, and what this type of place records.
 *
 * Every attribute is drawn from its definition. Canyon grades and custom
 * fields render generically through CustomFieldInput/railChoices matching Logjam GPS,
 * with descriptions drawn from hints on the definitions (SYSTEM_FIELD_DEFS).
 */
/** What the form tells the Route section it hosts. */
export type RouteSlotContext = {
  /** Why leaving for another page would lose this form, while it would. */
  leaveBlockedReason?: string;
  addingWay: boolean;
  setAddingWay: (adding: boolean) => void;
};
export type RouteSlot = { section: ReactNode; dialog: ReactNode };

function PlaceDialog({
  place,
  open,
  onClose,
  onSaved,
  onPickCoords,
  onCancelPickCoords,
  customFieldDefs,
  onCustomFieldDefsChange,
  placeTypes,
  onMediaChanged,
  routeSlot: routeSlotFor,
  initialCoords = null,
  mapView = null,
}: {
  place: TPlace | null;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  onCancelPickCoords: () => void;
  /** SCOPED definitions: which types each appears on decides which fields this
   *  form has at all. */
  customFieldDefs: ScopedCustomFieldDef[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  /** The types the user may file a place under — their own plus the system
   *  three. Always ALL of them here, including empty ones: a picker that hid
   *  a type with no places in it could never be used to make the first one. */
  placeTypes: TPlaceType[];
  // Called after a media/track upload or delete so the opener (place detail
  // panel) can refresh its slideshow/track without waiting for a Save.
  onMediaChanged?: () => void;
  /** Edit mode: the place page's own Route section and Add a way dialog, so a
   *  way is added the same way from here (nothing is shown there without it).
   *  The dialog is drawn beside this one, which steps aside while it is open
   *  and keeps its form. */
  routeSlot?: (ctx: RouteSlotContext) => RouteSlot;
  /** Create mode only: the spot the form opens on ("Add a place here"), so the
   *  coordinates are already in and the user names it. */
  initialCoords?: { latitude: number; longitude: number } | null;
  /** What the map shows now, where a grid reference with no zone is read when
   *  the fields hold no point yet. Null from the panels, which do not hold it. */
  mapView?: LonLatBox | null;
}) {
  const isEdit = place != null;
  // A typed short reference replaces the number it was typed over, so an edit
  // reads it against the point the form opened with, an add against the map.
  const pointOrMap = place
    ? pointBox(place.longitude, place.latitude)
    : mapView;

  const toast = useToast();
  const formId = useId();
  const [name, setName] = useState("");
  const [altNames, setAltNames] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [notes, setNotes] = useState("");
  const [sources, setSources] = useState<SourceRow[]>([]);
  // The one Link that refused the save, under its own field.
  const [sourceError, setSourceError] = useState<{
    index: number;
    message: string;
  } | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  // THE TYPE, chosen first. It decides which fields the form below has, so it
  // sits at the top of the dialog rather than among them.
  const [placeTypeId, setPlaceTypeId] = useState<string>(
    SYSTEM_PLACE_TYPE_IDS.canyon,
  );

  /**
   * The fields this type has here. `placeFormDefs` is the shared rule (a
   * definition appears on a type it is scoped to, or on every type when it is
   * flagged, and a canyon's grade fields are those of the system used where
   * it stands), ensuring Logjam GPS and Logjam Web agree on which fields each
   * place has. The values held count as a field's reason to stay: those
   * stored on the place, even once cleared in the form (the field stays under
   * the cursor), and those typed. Guard: `PlaceDialog.grades.render.test.tsx`.
   */
  const typeFieldDefs = placeFormDefs(
    customFieldDefs,
    placeTypeId,
    finiteOrNull(coordinateNumber(longitude)),
    finiteOrNull(coordinateNumber(latitude)),
    place?.fieldValues,
    fieldValues,
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set on a Save attempt so every bad or missing field shows its inline error
  // at once (before that, errors only show after a field is blurred).
  const [showFieldErrors, setShowFieldErrors] = useState(false);
  const nameError =
    showFieldErrors && !name.trim() ? PLACE_FORM.copy.nameMissing : null;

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

  // Custom-field deletion confirmation
  const [fieldToDelete, setFieldToDelete] =
    useState<ScopedCustomFieldDef | null>(null);

  // Media. In edit mode the place exists; in create mode a draft place is
  // lazily materialised on first upload so files have something to link to
  // (mirrors TripLogDialog). Cancel deletes an uncommitted draft.
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [draftPlaceId, setDraftPlaceId] = useState<string | null>(null);
  // Photos and videos this open of the dialog has uploaded (and, on a new place,
  // its route file). They are saved the moment they land, so they count as an unsaved change and Discard takes
  // them back out.
  const [uploadedIds, setUploadedIds] = useState<string[]>([]);
  // Uploads in flight, across the dialog's drop zones.
  const [uploading, setUploading] = useState(0);
  const handleUploadBusy = (busy: boolean) =>
    setUploading((n) => n + (busy ? 1 : -1));
  const committedRef = useRef(false);
  const draftPromiseRef = useRef<Promise<string> | null>(null);

  // The Add a way dialog is open over the Route section: this form steps aside
  // for it, as for a pick, and is still here, as it was, when it closes.
  const [addingWay, setAddingWay] = useState(false);

  // Tracks a pick-on-map cycle, so returning from it doesn't reset the form.
  const [picking, setPicking] = useState(false);

  // The form fields as populated below, taken in the same step that sets them.
  // The unsaved-changes guard compares with it to tell a real edit apart from
  // "the dialog is open" (Sources/fieldValues by JSON value, not identity), and
  // a save sends only what differs, so a field the user never touched keeps
  // whatever a refetch brought in while the dialog was open.
  const [seeded, setSeeded] = useState<PlaceFormValues | null>(null);
  const initialFormSnapshot = seeded ? JSON.stringify(seeded) : null;
  // Bumped by each populate, so the refs that track one open of the form start
  // over with it (the effect after this block).
  const [formSession, setFormSession] = useState(0);

  // Populate the form when the dialog opens or is handed another place, during
  // render rather than in an effect so the opening render already holds it.
  // Keyed on the place's id, not the object: a refetch hands over a new object
  // for the same place and must not replace what the user has typed.
  const placeId = place?.id ?? null;
  const [populatedFor, setPopulatedFor] = useState({ open: false, placeId });
  // The units the form's text was written in, set by `populateForm` alone: the
  // length text and its conversion are always in one unit. A change of units
  // while the form is open, or closed for a pick on the map, writes the text
  // again from the stored values (dropping what was typed) rather than saving
  // feet as metres. Guards: `PlaceDialog.units.render.test.tsx` and
  // `lengthFieldClients.test.ts` ("every form of a length field converts it").
  const units = displayUnits();
  const [seededUnits, setSeededUnits] = useState(units);
  if (open !== populatedFor.open || placeId !== populatedFor.placeId) {
    setPopulatedFor({ open, placeId });
    if (open) {
      if (picking) setPicking(false);
      else populateForm();
    }
  } else if (open && seededUnits !== units) {
    populateForm({ unitsOnly: true });
  }

  // An existing place's media is refetched on each open (fresh presigned
  // URLs); the media effect below does the fetch.
  const mediaFor = open && place ? place.id : null;
  const [mediaLoadingFor, setMediaLoadingFor] = useState<string | null>(null);
  if (mediaFor !== mediaLoadingFor) {
    setMediaLoadingFor(mediaFor);
    if (mediaFor !== null) setMediaLoading(true);
  }

  // `unitsOnly` writes the fields again in the new units and leaves the rest of
  // the session as it is: the media shown, the draft place and the uploads made
  // so far, which Cancel and Save still have to account for.
  function populateForm({ unitsOnly = false } = {}) {
    setSeededUnits(displayUnits());
    let initialName: string;
    let initialAltNames: string;
    let initialLatitude: string;
    let initialLongitude: string;
    let initialNotes: string;
    let initialSources: SourceRow[];
    let initialFieldValues: Record<string, string>;
    // Editing keeps the place's own type; creating defaults to Canyon, which
    // is what Logjam is for. Retyping IS allowed on an edit: miscategorising
    // is inevitable, and the server parks any value the new type has no
    // definition for rather than dropping it.
    const initialPlaceTypeId =
      place?.placeTypeId ?? SYSTEM_PLACE_TYPE_IDS.canyon;
    if (place) {
      initialName = place.name;
      initialAltNames = place.altNames.join(", ");
      initialLatitude = String(place.latitude);
      initialLongitude = String(place.longitude);
      initialNotes = place.notes ?? "";
      initialSources = sourceRows(place.fieldValues);
      // Existing field values as strings — the grades among them, which is
      // what makes them ordinary. Reads the top level of fieldValues.
      const vals: Record<string, string> = {};
      for (const def of customFieldDefs) {
        const raw = fieldValue(place.fieldValues, def.key);
        vals[def.key] = fieldInputText(def.key, raw);
      }
      initialFieldValues = vals;
    } else {
      initialName = "";
      initialAltNames = "";
      initialLatitude = initialCoords ? initialCoords.latitude.toFixed(6) : "";
      initialLongitude = initialCoords
        ? initialCoords.longitude.toFixed(6)
        : "";
      initialNotes = "";
      initialSources = [];
      initialFieldValues = {};
    }
    setName(initialName);
    setAltNames(initialAltNames);
    setLatitude(initialLatitude);
    setLongitude(initialLongitude);
    setNotes(initialNotes);
    setSources(initialSources);
    setFieldValues(initialFieldValues);
    setPlaceTypeId(initialPlaceTypeId);
    setSeeded({
      name: initialName,
      altNames: initialAltNames,
      latitude: initialLatitude,
      longitude: initialLongitude,
      notes: initialNotes,
      sources: initialSources,
      fieldValues: initialFieldValues,
      placeTypeId: initialPlaceTypeId,
    });
    setError(null);
    setSourceError(null);
    setShowFieldErrors(false);
    setShowAddField(false);
    setNewFieldLabel("");
    setNewFieldType("string");
    setNewFieldBounded(false);
    setNewFieldMin("");
    setNewFieldMax("");
    setAddFieldError(null);
    if (unitsOnly) return;
    // Reset media/draft tracking each time the dialog opens.
    setMedia([]);
    setDraftPlaceId(null);
    setUploadedIds([]);
    setAddingWay(false);
    setFormSession((session) => session + 1);
    // Focus is the kit Dialog's: it moves to `data-autofocus` (the name field)
    // when the dialog is shown, and back to the opener on close.
  }

  useEffect(() => {
    committedRef.current = false;
    draftPromiseRef.current = null;
  }, [formSession]);

  // Real dirty-check: current form fields vs. the snapshot taken when the
  // dialog was (re)populated — not just "the dialog is open".
  // Custom-field-def edits are excluded: they persist through their own
  // endpoint. Photo and video uploads persist too, but only Discard can undo
  // them; a way added from the Route section is saved at once, as on the page.
  const isDirty =
    open &&
    initialFormSnapshot !== null &&
    (uploadedIds.length > 0 ||
      JSON.stringify({
        name,
        altNames,
        latitude,
        longitude,
        notes,
        sources,
        fieldValues,
        placeTypeId,
      }) !== initialFormSnapshot);

  // In edit mode, fetch the place's existing media (fresh presigned URLs).
  useEffect(() => {
    if (!open || !place) return;
    const { id } = place;
    getPlaceDetail(id)
      .then((detail) => setMedia(detail.media))
      .catch((err) => {
        console.error(err);
        setError(messageFromError(err, t`Couldn't load place media.`));
      })
      .finally(() => setMediaLoading(false));
  }, [open, place?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The place id media should link to: the real place in edit mode, otherwise
  // a draft created on first upload. Guarded so concurrent uploads create one.
  function ensureLinkedPlaceId(): Promise<string> {
    if (place) return Promise.resolve(place.id);
    if (draftPlaceId) return Promise.resolve(draftPlaceId);
    if (draftPromiseRef.current) return draftPromiseRef.current;

    const parsedLat = coordinateNumber(latitude);
    const parsedLng = coordinateNumber(longitude);
    if (
      !name.trim() ||
      !latitude ||
      !longitude ||
      isNaN(parsedLat) ||
      isNaN(parsedLng)
    ) {
      return Promise.reject(
        new Error("Enter a name and location before adding media."),
      );
    }
    if (!isValidLatitude(parsedLat) || !isValidLongitude(parsedLng)) {
      return Promise.reject(
        new Error(
          "Enter a valid location (latitude -90 to 90, longitude -180 to 180) before adding media.",
        ),
      );
    }
    const promise = createPlace({
      name: name.trim(),
      latitude: parsedLat,
      longitude: parsedLng,
      // A media draft is always a new place, so it takes whatever type the
      // picker is showing.
      placeTypeId,
    })
      .then((created) => {
        setDraftPlaceId(created.id);
        return created.id;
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
    onMediaChanged?.();
  }

  function handleMediaDeleted(id: string) {
    setMedia((prev) => prev.filter((m) => m.id !== id));
    setUploadedIds((prev) => prev.filter((u) => u !== id));
    onMediaChanged?.();
  }

  // Cancel/close. If a draft place was materialised but never saved, delete it
  // (cascades its media from S3 + DB + quota) before closing.
  async function handleRequestClose() {
    if (saving) return;
    if (!isEdit && draftPlaceId && !committedRef.current) {
      try {
        await deletePlace(draftPlaceId);
        onSaved();
      } catch (err) {
        console.error(err);
        setError(
          messageFromError(err, t`Couldn't discard uploaded media. Try again.`),
        );
        return;
      }
    }
    if (isEdit && !committedRef.current && uploadedIds.length > 0) {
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
    onCancelPickCoords();
    onClose();
  }

  function handlePickCoords() {
    setPicking(true);
    onPickCoords((lat, lng) => {
      setLatitude(String(lat));
      setLongitude(String(lng));
    });
  }

  // Enter-to-submit. Mirrors the Save button's `disabled` condition, because a
  // form still submits on Enter while its submit button is disabled — without
  // this, Enter would be a route around it (a second save mid-flight).
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    void handleSave();
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSourceError(null);
    try {
      const settled = settleCoordinates({ latitude, longitude }, pointOrMap);
      if (settled) {
        setLatitude(settled.latitude);
        setLongitude(settled.longitude);
      }
      const { latitude: lat, longitude: lng } = settled ?? {
        latitude,
        longitude,
      };
      const parsedLat = coordinateNumber(lat);
      const parsedLng = coordinateNumber(lng);

      // Every check runs, so one press lights every bad field. Scoped to the
      // attributes this form showed: a field it did not render cannot have an
      // invalid value the user could go and fix.
      setShowFieldErrors(true);
      const invalid =
        !name.trim() ||
        !isValidLatitude(parsedLat) ||
        !isValidLongitude(parsedLng) ||
        typeFieldDefs.some(
          (def) => customFieldValueError(def, getFieldValue(def.key)) != null,
        );
      // Non-http(s) links are refused rather than stored to later render as a
      // clickable href, and only sources the user changed are checked
      // (shared/src/placeSources.test.ts).
      const sourcesResult = sourcesPatch(sources, seeded?.sources ?? []);
      if ("error" in sourcesResult) {
        setSourceError({
          index: sourcesResult.index,
          message: sourcesResult.error,
        });
      }
      if (invalid || "error" in sourcesResult) {
        setError(PLACE_FORM.copy.fixFields);
        setSaving(false);
        return;
      }

      // ONLY THE FIELDS THIS FORM SHOWED. Iterating every definition wrote a
      // null for the ones scoped to other types — and `setFieldValues` treats a
      // null as "remove this key", so saving a canyon deleted whatever was
      // recorded under a campsite-scoped field. A definition this type does not
      // carry was never asked here, and an unasked question has no answer to
      // store. `setFieldValues` drops the empty ones rather than storing nulls:
      // a stored null renders as a filled-in-but-blank field and satisfies a
      // "has a value" filter.
      // The attributes the user filled in: a new place has none seeded.
      const fieldPatch = {
        ...touchedFieldValues(
          seeded?.fieldValues ?? {},
          fieldValues,
          typeFieldDefs,
          place?.fieldValues,
        ),
        ...sourcesResult.patch,
      };

      const data = {
        name: name.trim(),
        altNames: altNames
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        latitude: parsedLat,
        longitude: parsedLng,
        placeTypeId,
        notes: notes || null,
        fieldValues: withFieldValues(place?.fieldValues ?? {}, fieldPatch),
      };

      const form: PlaceFormValues = {
        name,
        altNames,
        latitude: lat,
        longitude: lng,
        notes,
        placeTypeId,
        fieldValues,
        sources,
      };
      if (isEdit) {
        // Only what the user changed, so a pull that landed while the dialog
        // was open is not overwritten by what it opened with.
        const was = seeded ?? form;
        const edit = placeEditChanges({
          seeded: was,
          form,
          parsed: data,
          touched: {
            latitude: lat !== was.latitude,
            longitude: lng !== was.longitude,
          },
          current: place,
          typeFieldDefs,
          sourcesPatch: sourcesResult.patch,
        });
        if (Object.keys(edit).length > 0) await updatePlace(place.id, edit);
      } else if (draftPlaceId) {
        // A draft was already created to hold uploaded media — persist the form.
        await updatePlace(draftPlaceId, data);
      } else {
        await createPlace(data);
      }
      committedRef.current = true;
      onSaved();
      toast.done(isEdit ? PLACE_FORM.copy.saved : PLACE_FORM.copy.added);
      onClose();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, PLACE_FORM.copy.saveFailed));
    } finally {
      setSaving(false);
    }
  }

  function getFieldValue(key: string): string {
    return fieldValues[key] ?? "";
  }

  function setFieldValue(key: string, value: string) {
    setFieldValues((prev) => ({ ...prev, [key]: value }));
  }

  function resetAddField() {
    setShowAddField(false);
    setNewFieldLabel("");
    setNewFieldType("string");
    setNewFieldBounded(false);
    setNewFieldMin("");
    setNewFieldMax("");
    setAddFieldError(null);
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
      // Scoped to the type this place is, because that is the form the user
      // was looking at when they added the field (see note in placeUtils.ts).
      const updatedDefs = await createCustomField("place", result.def, {
        placeTypeIds: [placeTypeId],
      });
      onCustomFieldDefsChange(updatedDefs);
      resetAddField();
    } catch (err) {
      console.error(err);
      setAddFieldError(
        messageFromError(err, t`Couldn't save the attribute. Try again.`),
      );
    } finally {
      setAddingField(false);
    }
  }

  // The unified delete (server strips the field's values from every place +
  // updates the def list) is handled by DeleteCustomFieldDialog; here we only
  // mirror the removal in local state after it succeeds.
  function handleFieldDeleted(remainingDefs: ScopedCustomFieldDef[]) {
    const key = fieldToDelete?.key;
    onCustomFieldDefsChange(remainingDefs);
    if (key) {
      setFieldValues((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  const retyped = isEdit && place != null && placeTypeId !== place.placeTypeId;

  const typeName =
    placeTypes.find((type) => type.id === placeTypeId)?.name ?? null;

  const routeSlot =
    place && routeSlotFor
      ? routeSlotFor({
          // The reason a leave would lose something, said as the Cancel button
          // says it while the same thing is going on.
          leaveBlockedReason: saving
            ? t`Saving…`
            : uploading > 0
              ? t`Uploading…`
              : isDirty
                ? t`Save your changes first.`
                : undefined,
          addingWay,
          setAddingWay,
        })
      : null;

  const sections: Record<SectionKeysOn<typeof PLACE_FORM, "web">, ReactNode> = {
    type: (
      <>
        {/* TYPE FIRST. It decides what the rest of this form is, so it goes
              above the fields it governs rather than at the bottom with them —
              and it is the same rail, with the same glyphs and hues, that the
              Places page filters by. Offered on an EDIT too: miscategorising is
              inevitable, and the server parks any value the new type has no
              definition for rather than dropping it, so retyping is reversible,
              which is what makes it safe to offer. */}
        <div className={classes.field}>
          <span className={classes.fieldLabel}>{PLACE_FORM.copy.type}</span>
          <ChipRail
            label={PLACE_FORM.copy.type}
            options={placeTypes.map((type) => ({
              value: type.id,
              label: type.name,
              icon: placeTypeLucideIcon(type.iconKey),
              hue: type.color,
            }))}
            value={placeTypeId}
            onChange={setPlaceTypeId}
          />
          {retyped && (
            <p
              className={classes.hint}
            >{t`Values this type has no field for are kept on the place, and can be added to it later.`}</p>
          )}
        </div>
      </>
    ),
    name: (
      <>
        <TextField
          label={PLACE_FORM.copy.name}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          requiredMark
          reserveError
          error={nameError}
          data-autofocus
        />
      </>
    ),
    alsoKnownAs: (
      <>
        <TextField
          label={PLACE_FORM.copy.alsoKnownAs}
          hint={PLACE_FORM.copy.alsoKnownAsHint}
          value={altNames}
          onChange={(event) => setAltNames(event.target.value)}
        />
      </>
    ),
    position: (
      <>
        <div className={classes.field}>
          <div className={classes.coordinates}>
            <NumberField
              label={PLACE_FORM.copy.latitude}
              className={classes.grow}
              value={latitude}
              onChange={setLatitude}
              coordinate={{
                axis: "latitude",
                fields: { latitude, longitude },
                view: pointOrMap,
                onPair: (pair) => {
                  setLatitude(pair.latitude);
                  setLongitude(pair.longitude);
                },
              }}
              constraints={LAT_CONSTRAINTS}
              emptyError={PLACE_FORM.copy.latitudeMissing}
              invalidError={PLACE_FORM.copy.latitudeInvalid}
              showError={showFieldErrors}
              required
              requiredMark
              reserveError
            />
            <NumberField
              label={PLACE_FORM.copy.longitude}
              className={classes.grow}
              value={longitude}
              onChange={setLongitude}
              coordinate={{
                axis: "longitude",
                fields: { latitude, longitude },
                view: pointOrMap,
                onPair: (pair) => {
                  setLatitude(pair.latitude);
                  setLongitude(pair.longitude);
                },
              }}
              constraints={LNG_CONSTRAINTS}
              emptyError={PLACE_FORM.copy.longitudeMissing}
              invalidError={PLACE_FORM.copy.longitudeInvalid}
              showError={showFieldErrors}
              required
              requiredMark
              reserveError
            />
            <FieldBeside>
              <Button
                icon="place"
                onClick={handlePickCoords}
                disabled={saving}
                disabledReason={t`Saving…`}
              >
                {PLACE_FORM.copy.selectOnMap}
              </Button>
            </FieldBeside>
          </div>
          <p className={classes.hint}>{PLACE_FORM.copy.coordinatesHint}</p>
        </div>
      </>
    ),
    notes: (
      <>
        <TextArea
          label={PLACE_FORM.copy.notes}
          hint={PLACE_FORM.copy.notesHint}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={3}
        />
      </>
    ),
    attributes: (
      <>
        {/* The chosen type's own attributes — the canyon grades among them,
              each drawn by the shape of its definition. */}
        <section className={classes.section}>
          <SectionHeader title={placeAttributesTitle(typeName)} />
          {typeFieldDefs.length === 0 && !showAddField && (
            <p
              className={classes.muted}
            >{t`This type records nothing beyond a name and a place on the map.`}</p>
          )}
          {typeFieldDefs.map((def) => (
            <div key={def.key} className={classes.attribute}>
              <div className={classes.grow}>
                <CustomFieldInput
                  def={def}
                  value={getFieldValue(def.key)}
                  onChange={(value) => setFieldValue(def.key, value)}
                  showError={showFieldErrors}
                />
              </div>
              {/* Absent on a built-in, not disabled (DESIGN.md): the
                    server owns those definitions and refuses deletion, so
                    the action does not exist here rather than being disabled. */}
              {!isSystemFieldDef(def) && (
                <FieldBeside>
                  <IconButton
                    icon="delete"
                    label={t`Delete the attribute ${def.label}`}
                    tone="danger"
                    onClick={() => setFieldToDelete(def)}
                  />
                </FieldBeside>
              )}
            </div>
          ))}
          {showAddField ? (
            <AddCustomFieldForm
              label={newFieldLabel}
              onLabelChange={setNewFieldLabel}
              type={newFieldType}
              onTypeChange={setNewFieldType}
              onAdd={handleAddField}
              onCancel={resetAddField}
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
              onClick={() => {
                setAddFieldError(null);
                setShowAddField(true);
              }}
            >{t`Add an attribute`}</Button>
          )}
        </section>
      </>
    ),
    sources: (
      <>
        <section className={classes.section}>
          <SectionHeader title={PLACE_FORM.copy.sources} />
          {sources.map((source, index) => (
            <div key={index} className={classes.source}>
              <TextField
                label={PLACE_FORM.copy.sourceLabel}
                className={classes.grow}
                value={source.label}
                onChange={(event) => {
                  const next = [...sources];
                  next[index] = { ...next[index], label: event.target.value };
                  setSources(next);
                }}
              />
              <TextField
                label={PLACE_FORM.copy.sourceLink}
                className={classes.grow}
                value={source.url}
                placeholder={PLACE_FORM.copy.sourceLinkPlaceholder}
                error={
                  sourceError?.index === index ? sourceError.message : null
                }
                onChange={(event) => {
                  if (sourceError?.index === index) setSourceError(null);
                  const next = [...sources];
                  next[index] = { ...next[index], url: event.target.value };
                  setSources(next);
                }}
              />
              <IconButton
                icon="delete"
                label={deleteSourceLabel(source, index)}
                tone="danger"
                onClick={() => {
                  setSourceError(null);
                  setSources(sources.filter((_, other) => other !== index));
                }}
              />
            </div>
          ))}
          <Button
            compact
            icon="add"
            className={classes.addAttribute}
            onClick={() => setSources([...sources, { label: "", url: "" }])}
          >
            {PLACE_FORM.copy.addSource}
          </Button>
        </section>
      </>
    ),
    photos: (
      <>
        {/* Media — photos/videos and a single optional track. In create mode
              the first upload lazily materialises a draft place to link to. */}
        <section className={classes.section}>
          <SectionHeader title={PLACE_FORM.copy.photos} />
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
            linkedType="place"
            linkedId={place ? place.id : ""}
            resolveLinkedId={place ? undefined : ensureLinkedPlaceId}
            onUploaded={handleMediaUploaded}
            onBusyChange={handleUploadBusy}
            disabled={saving}
          />
        </section>
      </>
    ),
    // An existing place has the place page's own Route section. A place not
    // yet saved has no page to add a way on, so its route is a file uploaded
    // against the draft.
    route: place ? (
      routeSlot?.section
    ) : (
      <section className={classes.section}>
        <SectionHeader title={PLACE_FORM.copy.route} />
        <MediaGallery
          media={media}
          variant="tracks"
          canDelete
          onDeleted={handleMediaDeleted}
          emptyText={PLACE_PAGE.copy.routeEmpty}
        />
        <MediaUpload
          category="track"
          maxFiles={1}
          linkedType="place"
          linkedId=""
          resolveLinkedId={ensureLinkedPlaceId}
          onUploaded={handleMediaUploaded}
          onBusyChange={handleUploadBusy}
          disabled={saving}
          disabledReason={
            media.some((m) => mediaCategory(m.mediaType) === "track")
              ? t`This place already has a route. Delete it to add another.`
              : undefined
          }
        />
      </section>
    ),
  };

  return (
    <>
      <Dialog
        open={open && !addingWay}
        title={isEdit ? PLACE_FORM.copy.editTitle : PLACE_FORM.copy.addTitle}
        size="large"
        // A file still landing would miss the delete Discard does.
        dismissible={!saving && uploading === 0}
        onClose={() => void handleRequestClose()}
        discard={isDirty ? abandonConfirm("place", !isEdit) : null}
        footer={(requestClose) => (
          <>
            <Button
              onClick={requestClose}
              disabled={saving || uploading > 0}
              disabledReason={saving ? t`Saving…` : t`Uploading…`}
            >{t`Cancel`}</Button>
            {/* type="submit" with no onClick — handleSubmit is the only save
                path, so a click can't fire alongside the form's submit. */}
            <Button type="submit" form={formId} variant="filled" busy={saving}>
              {isEdit ? PLACE_FORM.copy.saveSubmit : PLACE_FORM.copy.addSubmit}
            </Button>
          </>
        )}
      >
        <form
          id={formId}
          className={classes.form}
          noValidate
          onSubmit={handleSubmit}
        >
          {contractSectionKeys(PLACE_FORM, "web").map((key) => (
            <Fragment key={key}>{sections[key]}</Fragment>
          ))}
          {error && <ErrorBanner message={error} />}
        </form>
      </Dialog>
      {routeSlot?.dialog}

      <DeleteCustomFieldDialog
        entity="place"
        def={fieldToDelete}
        onClose={() => setFieldToDelete(null)}
        onDeleted={handleFieldDeleted}
      />
    </>
  );
}

export default PlaceDialog;
