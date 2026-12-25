import {
  useState,
  useEffect,
  useEffectEvent,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { useIsMobile } from "../../useIsMobile";
import {
  Button,
  ChipRail,
  Dialog,
  ProgressBar,
  Row,
  SectionHeader,
  Select,
  SwitchRow,
  TextField,
  Icon,
  ErrorBanner,
  FieldBeside,
  PositionField,
} from "../../ui";
import {
  abandonConfirm,
  matchCandidatesOfType,
  matchPlace,
  matchTripPlace,
  defaultPlaceMergePolicy,
  mergeableFieldsForDefs,
  defsForType,
  listedAttributeDefs,
  SYSTEM_PLACE_TYPE_IDS,
  type MatchCandidate,
  type PlannedPlace,
  type PlaceMergePolicy,
  type MergeableField,
  type TripLogCustomFieldDef,
  type TripLogCustomFieldType,
  type ScopedCustomFieldDef,
  plural,
  t,
  WAY_IMPORT,
} from "@logjam/shared";
import {
  positionText,
  readPosition,
  type LonLatBox,
  CUSTOM_FIELD_TYPES,
  makeCustomFieldKey,
  PLACES_ADD,
} from "@logjam/shared";
import type {
  TPlace,
  TUser,
  PlaceMergePair,
  TPlaceType,
} from "../../placeUtils";
import {
  apiFetch,
  bulkPlaceImport,
  bulkCreateTripLogs,
  undoImport,
  createCustomField,
  updateUserPreferences,
} from "../../placeUtils";
import { parseCsv } from "../../csvImport/parseCsv";
import { detectFileKind, type FileKind } from "../../csvImport/detectFileKind";
import {
  detectPlaceColumns,
  ROLE_LABELS,
  assignableRolesForType,
  type PlaceFieldRole,
} from "../../csvImport/placeColumns";
import {
  placeImportTemplateCsv,
  placeImportTemplateFilename,
} from "../../csvImport/placeTemplate";
import { placeTypeOfFile } from "../../csvImport/placeTypeColumn";
import { detectColumns, type ColumnRole } from "../../csvImport/detectColumns";
import {
  detectDateFormat,
  parseWithFormat,
  DATE_FORMAT_LABELS,
  type DateFormat,
} from "../../csvImport/detectDateFormat";
import {
  matchPlaceRows,
  placeRowKey,
  resolvePlaceRows,
  waypointRows,
  type PlaceRowMatches,
} from "../../csvImport/matchPlaceRows";
import {
  dateSamples,
  formatPlaceRowErrors,
  NO_PLACE_ROWS_ERROR,
  NO_TRIP_ROWS_ERROR,
  preparePlaceRows,
  prepareTripRows,
  skippedRowLine,
  skippedRowsNote,
  tripRowDecision,
  type PreparedPlaceRow,
  type PreparedTripRow,
  type SkippedRow,
} from "../../csvImport/prepareRows";
import { messageFromError } from "../../errors/messageFromError";
import { useToast } from "../feedback/ToastProvider";
import ConfirmDialog from "./ConfirmDialog";
import MatchReview, {
  type ReviewItem,
  type ReviewDecision,
} from "./MatchReview";
import ImportResultSummary, {
  type HeadlineCount,
  type DetailSection,
} from "./ImportResultSummary";
import { isWayFile, WAY_IMPORT_ACCEPT } from "../sidebar/panels/wayImport";
import classes from "./UnifiedImportDialog.module.css";
import { discardUploads } from "./discardUploads";
import { undoToastMessage } from "./undoToastMessage";

// ── Types ────────────────────────────────────────────────────────────────────

type Step = "map" | "review" | "confirm";

// A parsed-and-classified dropped file. `kind` may be overridden by the user.
type LoadedFile = {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
  /** The file line each row starts on, for "Row 4" in what was skipped. */
  lines: number[];
  kind: FileKind;
};

// A unique unmatched/ambiguous place name surfaced for review, plus the inline
// create-place coords the user fills in when they pick "Create".
type CreateForm = { name: string; position: string };

// What the user decided for each surfaced trip-place name. Mirrors ReviewItem
// decision kinds; `create` additionally requires a filled CreateForm.
type ReviewState = {
  // keyed by lowercased source place name
  decisions: Record<string, ReviewDecision>;
  createForms: Record<string, CreateForm>;
  options: Record<string, MatchCandidate[]>; // ranked candidates for the name
  // distance (m) from the incoming row to each option, aligned with options[key].
  // null when the import carries no coords (trip logs) or the candidate is unscored.
  distances: Record<string, (number | null)[]>;
  bestGuessId: Record<string, string | null>;
  // Original-cased source name (first occurrence) for each lowercased key, shown
  // in the review UI instead of the lowercased match key.
  displayName: Record<string, string>;
  // Auto-resolved place merges (confidence "auto") that are never surfaced for
  // review but still need to map a source name → an existing place id.
  autoMergeId: Record<string, string>;
};

type ImportOutcome =
  // `skipped` is the server's merge-policy skip count (from bulkPlaceImport);
  // `droppedRows` is unrelated — source CSV rows this client never sent at all
  // because a required field couldn't be read. Both are real counts kept under
  // separate names so neither silently hides the other.
  | {
      kind: "place";
      batchId: string;
      created: number;
      merged: number;
      merges: PlaceMergePair[];
      skipped: number;
      droppedRows: number;
      errors: string[];
      warnings: string[];
      skippedRows: SkippedRow[];
    }
  | {
      kind: "triplog";
      batchId: string;
      imported: number;
      updated: number;
      createdPlaces: number;
      noPlace: number;
      linked: number;
      discarded: number;
      droppedRows: number;
      errors: string[];
      warnings: string[];
      skippedRows: SkippedRow[];
    };

// ── Helpers ──────────────────────────────────────────────────────────────────

function genBatchId(): string {
  return crypto.randomUUID();
}

// PapaParse parses the whole file into memory synchronously; a place/trip
// CSV is a few hundred KB at most, so this is generous headroom, not a tight
// budget.
const MAX_CSV_FILE_BYTES = 20 * 1024 * 1024;

function toMatchCandidate(c: TPlace): MatchCandidate {
  return {
    id: c.id,
    name: c.name,
    altNames: c.altNames,
    latitude: c.latitude,
    longitude: c.longitude,
  };
}

// Switch labels for the merge-settings accordion.
//
// The mergeable fields are the keys of the definitions the target type carries,
// an open set that differs per user. The label for a field is the definition's
// own label — what the user called the field — and only the structural entry
// needs spelling here.
const STRUCTURAL_MERGE_LABELS: Record<string, string> = {
  notes: t`Notes`,
};

function mergeFieldLabel(
  field: MergeableField,
  defs: TripLogCustomFieldDef[],
): string {
  return (
    STRUCTURAL_MERGE_LABELS[field] ??
    defs.find((def) => def.key === field)?.label ??
    field
  );
}

// ── Component ────────────────────────────────────────────────────────────────

function UnifiedImportDialog({
  open,
  onClose,
  onBack,
  onWayFile,
  places,
  customFieldDefs,
  onCustomFieldDefsChange,
  placeCustomFieldDefs,
  placeTypes,
  currentUser,
  onRefetchPlaces,
  onRefetchTripLogs,
  onPickCoords,
  mapView = null,
  waypoints = null,
  onWaysRemoved,
}: {
  open: boolean;
  onClose: () => void;
  // When set (the dialog was opened from the onboarding wizard), the map-step
  // Back button and the title-bar close return to the welcome hub instead of
  // dropping the user into an empty app.
  onBack?: () => void;
  /** A GPX, KML, KMZ or GeoJSON file was given: not for this dialog to read.
   *  False when it was not taken, because another one is still importing. */
  onWayFile: (file: File) => boolean;
  places: TPlace[];
  customFieldDefs: ScopedCustomFieldDef[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  /** PLACE definitions, scoped — the column map is built from the chosen
   *  type's own fields. */
  placeCustomFieldDefs: ScopedCustomFieldDef[];
  placeTypes: TPlaceType[];
  currentUser: TUser | null;
  onRefetchPlaces: () => void;
  onRefetchTripLogs: () => void;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  /** What the map shows now, where a grid reference with no zone is read in a
   *  new place's coordinates. */
  mapView?: LonLatBox | null;
  /** A file's waypoints, sent here from the import preview: there is no file to
   *  map, so it opens at the review (or imports at once when nothing needs one). */
  waypoints?: {
    places: PlannedPlace[];
    placeTypeId: string;
    /** The Ways the same import saved: Undo takes them away with the places. */
    wayIds: string[];
  } | null;
  /** Called once Undo has deleted those Ways. */
  onWaysRemoved?: () => void;
}) {
  const isMobile = useIsMobile();
  const toast = useToast();

  const [step, setStep] = useState<Step>("map");
  // Merge settings are a SUB-VIEW of the confirm step, not a block that grows
  // inside it (DESIGN.md): they are a long errand done once, and the accordion they
  // replace opened closed, which is how the confirm step came to talk about
  // settings before it said what it was about to import.
  const [showingMergeSettings, setShowingMergeSettings] = useState(false);
  // Undo destroys what the import just made, and nothing brings it back (DESIGN.md).
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const [importing, setImporting] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [undoing, setUndoing] = useState(false);
  // The Ways a waypoint import saved and Undo has yet to delete, and whether its
  // places are already undone, so a retry does only what is left.
  const [remainingWayIds, setRemainingWayIds] = useState<string[]>([]);
  const placesUndone = useRef<Awaited<ReturnType<typeof undoImport>> | null>(
    null,
  );
  const waysUndone = useRef(0);
  const [error, setError] = useState<string | null>(null);
  // A combined import saves its places before the trips are reviewed.
  const [placesSaved, setPlacesSaved] = useState(false);

  // Step 1 (map) state
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [placeFile, setPlaceFile] = useState<LoadedFile | null>(null);
  const [tripFile, setTripFile] = useState<LoadedFile | null>(null);
  const [placeAssignments, setPlaceAssignments] = useState<
    Record<string, PlaceFieldRole>
  >({});
  // THE TYPE EVERY IMPORTED PLACE LANDS IN, chosen before the columns are
  // mapped — the mapping is only meaningful against a type's fields, and a
  // campsite list mapped onto canyon grades produces seven columns of nulls.
  // Defaults to Canyon, which is what most imports are here.
  const [importPlaceTypeId, setImportPlaceTypeId] = useState<string>(
    SYSTEM_PLACE_TYPE_IDS.canyon,
  );
  /** A type's definitions as the import offers them: the grade fields of the
   *  account's home region's system, and any a place of the user's holds a
   *  value on (`listedAttributeDefs`). */
  const importDefsFor = useCallback(
    (placeTypeId: string) =>
      listedAttributeDefs(
        defsForType(placeCustomFieldDefs, placeTypeId),
        currentUser?.uiPreferences,
        places,
      ),
    [placeCustomFieldDefs, currentUser?.uiPreferences, places],
  );
  /** The PLACE definitions in force for the chosen type — what the columns map
   *  onto. `defsForType` is the shared rule, so a header matches the same field
   *  here as it would in the place form. */
  const placeDefsForImportType = useMemo(
    () => importDefsFor(importPlaceTypeId),
    [importDefsFor, importPlaceTypeId],
  );
  // Changing the type re-detects the columns, because the mapping is against
  // THAT type's fields — leaving the old assignments would keep a canyon's
  // grade columns selected on a campsite import, where they cannot be saved.
  // (Loading a file detects them itself.)
  function changeImportPlaceType(placeTypeId: string) {
    setImportPlaceTypeId(placeTypeId);
    if (!placeFile) return;
    setPlaceAssignments(
      detectPlaceColumns(placeFile.headers, importDefsFor(placeTypeId)),
    );
  }

  const placeRoleOptions = useMemo(
    () =>
      assignableRolesForType(
        importPlaceTypeId === SYSTEM_PLACE_TYPE_IDS.canyon,
        placeDefsForImportType,
      ),
    [importPlaceTypeId, placeDefsForImportType],
  );
  const [tripAssignments, setTripAssignments] = useState<
    Record<string, ColumnRole>
  >({});
  const [tripNewCfForms, setTripNewCfForms] = useState<
    Record<string, { label: string; type: TripLogCustomFieldType }>
  >({});
  const [dateFormat, setDateFormat] = useState<DateFormat>("DD/MM/YYYY");

  // Step 2 (review) state — only one kind of file is active per import run.
  const [activeKind, setActiveKind] = useState<"place" | "triplog" | null>(
    null,
  );
  const [preparedPlaceRows, setPreparedPlaceRows] = useState<
    PreparedPlaceRow[]
  >([]);
  // Per-field coercion warnings collected while preparing place rows, and the
  // rows that couldn't be read, kept apart.
  const [placeWarnings, setPlaceWarnings] = useState<string[]>([]);
  const [placeSkipped, setPlaceSkipped] = useState<SkippedRow[]>([]);
  // Source rows dropped entirely (missing name / unreadable lat-lon) before
  // reaching the server — reported in the outcome summary alongside
  // `created`/`merged`, distinct from the server's merge-skip count.
  const [placeDroppedRows, setPlaceDroppedRows] = useState<number>(0);
  const [preparedTripRows, setPreparedTripRows] = useState<PreparedTripRow[]>(
    [],
  );
  // Per-row coercion warnings collected while preparing trip rows, and the
  // rows that couldn't be read, kept apart.
  const [tripWarnings, setTripWarnings] = useState<string[]>([]);
  const [tripSkipped, setTripSkipped] = useState<SkippedRow[]>([]);
  // Source rows dropped entirely (unreadable date) before reaching the server
  // — reported in the outcome summary alongside `imported`.
  const [tripDroppedRows, setTripDroppedRows] = useState<number>(0);
  const [reviewState, setReviewState] = useState<ReviewState>({
    decisions: {},
    createForms: {},
    options: {},
    distances: {},
    bestGuessId: {},
    displayName: {},
    autoMergeId: {},
  });

  // Step 3 (confirm) state
  // The fields a policy can govern depend on the definitions in force, so the
  // default is built from them rather than being a constant.
  // The merge policy governs PLACE fields — what happens to a value when an
  // imported row folds into an existing place — so it is built from the
  // definitions of the type being imported into, not from the trip-log ones.
  // Reading `customFieldDefs` here listed a trip's fields against a place
  // merge, and a policy keyed by a field the place cannot hold is a switch
  // that does nothing.
  const mergeableFields = useMemo(
    () => mergeableFieldsForDefs(placeDefsForImportType),
    [placeDefsForImportType],
  );
  const [mergePolicy, setMergePolicy] = useState<PlaceMergePolicy>(() =>
    defaultPlaceMergePolicy(mergeableFieldsForDefs([])),
  );
  // Layer the stored policy over the defaults rather than replacing them: a
  // policy saved before a field joined MERGEABLE_FIELDS has no entry for it,
  // and an incomplete policy is rejected wholesale by the server's
  // re-validation — which would silently drop every OTHER choice the user had
  // saved. Missing entry -> that field's default; stored entries still win.
  function storedMergePolicy(user: TUser | null): PlaceMergePolicy {
    return {
      ...defaultPlaceMergePolicy(mergeableFields),
      ...(user?.uiPreferences?.importMergePolicy ?? {}),
    };
  }
  const startWaypoints = useEffectEvent(() => {
    if (!waypoints) return;
    setImportPlaceTypeId(waypoints.placeTypeId);
    setRemainingWayIds(waypoints.wayIds);
    const rows = waypointRows(
      waypoints.places,
      defsForType(placeCustomFieldDefs, waypoints.placeTypeId),
    );
    const matches = startPlaceStage(
      { rows, warnings: [], skippedRows: [], droppedRows: 0 },
      waypoints.placeTypeId,
    );
    if (Object.keys(matches.options).length > 0) {
      setStep("review");
      return;
    }
    // The preview already asked; nothing needs a decision, so none is asked.
    setStep("confirm");
    // Nothing from an earlier import carries over: this one is only its points.
    void importPlaces(rows, matches, waypoints.placeTypeId, undefined, {
      chainTrips: false,
      droppedRows: 0,
      warnings: [],
      skippedRows: [],
    });
  });
  // Opening reads the user as it is then; the user is not a trigger.
  const seedMergePolicy = useEffectEvent(() =>
    setMergePolicy(storedMergePolicy(currentUser)),
  );
  // The user can land after the dialog has opened (a slow first load): seed
  // the policy then. A refetched copy of the same user leaves the form alone.
  const [userLoaded, setUserLoaded] = useState(currentUser !== null);
  if ((currentUser !== null) !== userLoaded) {
    setUserLoaded(currentUser !== null);
    if (currentUser) setMergePolicy(storedMergePolicy(currentUser));
  }

  // Map-pick bookkeeping: which surfaced trip name is awaiting a picked coord.
  const pickingRef = useRef(false);
  const pickingForRef = useRef<string | null>(null);
  // Scrollable DialogContent + saved scroll position, so picking coords (which
  // hides the dialog) doesn't reset the review scroll on reopen.
  const contentRef = useRef<HTMLDivElement>(null);
  const pickScrollRef = useRef(0);
  // One batch id per import session, shared across the place + logbook stages so
  // a single Undo reverts both. Lazily created, cleared on reset.
  const batchIdRef = useRef<string | null>(null);
  function sessionBatchId(): string {
    if (!batchIdRef.current) batchIdRef.current = genBatchId();
    return batchIdRef.current;
  }

  // Reset everything whenever the dialog (re)opens — unless we are returning
  // from a map-pick (the dialog is hidden during picking, then reopens). Only
  // on opening: a new currentUser object while open (a refetch) must not land
  // here, which would throw away the file, the column map and the review
  // (UnifiedImportDialog.render.test.tsx).
  useEffect(() => {
    if (!open) return;
    if (pickingRef.current) {
      pickingRef.current = false;
      // Restore the review scroll position lost when the dialog closed to pick.
      requestAnimationFrame(() => {
        if (contentRef.current)
          contentRef.current.scrollTop = pickScrollRef.current;
      });
      return;
    }
    batchIdRef.current = null;
    placesUndone.current = null;
    waysUndone.current = 0;
    setRemainingWayIds([]);
    setStep("map");
    setPlacesSaved(false);
    setShowingMergeSettings(false);
    setConfirmingUndo(false);
    setImporting(false);
    setOutcome(null);
    setUndoing(false);
    setError(null);
    setPlaceFile(null);
    setTripFile(null);
    setPlaceAssignments({});
    setTripAssignments({});
    setTripNewCfForms({});
    setDateFormat("DD/MM/YYYY");
    setActiveKind(null);
    setPreparedPlaceRows([]);
    setPlaceWarnings([]);
    setPlaceSkipped([]);
    setPlaceDroppedRows(0);
    setPreparedTripRows([]);
    setTripWarnings([]);
    setTripSkipped([]);
    setTripDroppedRows(0);
    setReviewState({
      decisions: {},
      createForms: {},
      options: {},
      distances: {},
      bestGuessId: {},
      displayName: {},
      autoMergeId: {},
    });
    seedMergePolicy();
    startWaypoints();
  }, [open]);

  const noPlacesYet = places.length === 0;

  // ── File loading ────────────────────────────────────────────────────────────

  const importTypeName =
    placeTypes.find((type) => type.id === importPlaceTypeId)?.name ?? t`Place`;

  /** The template for the chosen type, built and handed over in the browser —
   *  there is no server round trip because the definitions are already here. */
  function downloadPlaceTemplate() {
    const csv = placeImportTemplateCsv(
      importTypeName,
      importPlaceTypeId,
      placeDefsForImportType,
    );
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = placeImportTemplateFilename(importTypeName);
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleDragOver(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragging(true);
  }
  function handleDragLeave(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragging(false);
  }
  function handleDrop(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragging(false);
    void takeFiles(Array.from(e.dataTransfer.files));
  }
  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    await takeFiles(files);
  }

  /** A CSV is read here; a file of lines and points goes to the Ways import,
   *  which takes one at a time. */
  async function takeFiles(files: File[]) {
    const wayFile = files.find(isWayFile);
    if (!wayFile) {
      for (const file of files) await loadFile(file);
    } else if (files.length > 1 || placeFile || tripFile) {
      setError(
        t`Import a GPX, KML, KMZ or GeoJSON file on its own, apart from any CSV or other file.`,
      );
    } else if (!onWayFile(wayFile)) {
      setError(WAY_IMPORT.running);
    }
  }

  async function loadFile(file: File) {
    setError(null);
    // PapaParse reads the whole file into memory with no streaming — an
    // accidentally-picked huge file (a photo mis-selected as CSV, an export of
    // something else entirely) would otherwise freeze the tab before any of
    // the row/column checks below even run.
    if (file.size > MAX_CSV_FILE_BYTES) {
      setError(
        t`"${file.name}" is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB) — CSV imports are capped at ${MAX_CSV_FILE_BYTES / (1024 * 1024)} MB.`,
      );
      return;
    }
    let parsed;
    try {
      parsed = await parseCsv(file);
    } catch (err) {
      console.error(err);
      setError(
        messageFromError(
          err,
          t`We couldn't read that file. Make sure it's a valid CSV and try again.`,
        ),
      );
      return;
    }

    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      setError(
        t`That file has no data rows we could read. Make sure the first row is a header and there's at least one row of data.`,
      );
      return;
    }

    // Non-fatal PapaParse row/header problems (unbalanced quotes, a renamed
    // duplicate column) — the file still loaded, but fields may be misaligned
    // from here on, so flag it rather than staying silent.
    if (parsed.parseErrors.length > 0) {
      toast.done(
        plural(
          parsed.parseErrors.length,
          `"{0}" had # parsing issue — some fields may be misaligned. Check the column mapping before importing.`,
          `"{0}" had # parsing issues — some fields may be misaligned. Check the column mapping before importing.`,
          file.name,
        ),
      );
      console.error("CSV parse issues in", file.name, parsed.parseErrors);
    }

    const kind = detectFileKind(parsed.headers);
    if (kind === "unknown") {
      setError(
        t`This file doesn't look like a CSV place list or trip list. We couldn't find a coordinates column (for places) or a date column (for trips). Places need name, latitude, longitude; trip lists need a place name and date.`,
      );
      return;
    }

    // One file of each kind at a time. Picking a second file of a kind that's
    // already loaded REPLACES it (with its column mapping reset below) — the user
    // is almost always correcting a wrong-file pick, so silently keeping the old
    // one (and ignoring the new) is the surprising behaviour. The filename chip
    // updates to the new name, which is the visible confirmation.
    const loaded: LoadedFile = {
      fileName: file.name,
      headers: parsed.headers,
      rows: parsed.rows,
      lines: parsed.lines,
      kind,
    };

    if (kind === "place") {
      // A file that names its type (our own CSV export does) lands in it.
      const { typeId, several, unknown } = placeTypeOfFile(
        parsed.headers,
        parsed.rows,
        placeTypes,
      );
      const landsIn = typeId ?? importPlaceTypeId;
      if (unknown) {
        toast.done(
          t`"${unknown}" isn't one of your place types, so the picker keeps the type you chose.`,
        );
      }
      if (several) {
        toast.done(
          t`This file has more than one place type, and they all import as the type you picked. Import one type per file to keep them apart.`,
        );
      }
      setImportPlaceTypeId(landsIn);
      setPlaceFile(loaded);
      setPlaceAssignments(
        detectPlaceColumns(parsed.headers, importDefsFor(landsIn)),
      );
    } else {
      setTripFile(loaded);
      const detected = detectColumns(parsed.headers, customFieldDefs);
      setTripAssignments(detected);
      const forms: Record<
        string,
        { label: string; type: TripLogCustomFieldType }
      > = {};
      for (const h of parsed.headers) forms[h] = { label: h, type: "string" };
      setTripNewCfForms(forms);
      const dateCol = parsed.headers.find((h) => detected[h] === "date");
      setDateFormat(detectDateFormat(dateSamples(parsed.rows, dateCol)).format);
    }
  }

  function overrideKind(
    loaded: LoadedFile,
    which: "place" | "triplog",
    newKind: FileKind,
  ) {
    if (newKind === loaded.kind) return;
    // Reclassify: move the file to the other bucket and re-detect columns.
    if (which === "place") setPlaceFile(null);
    else setTripFile(null);
    const moved: LoadedFile = { ...loaded, kind: newKind };
    if (newKind === "place") {
      setPlaceFile(moved);
      setPlaceAssignments(
        detectPlaceColumns(moved.headers, placeDefsForImportType),
      );
    } else if (newKind === "triplog") {
      setTripFile(moved);
      const detected = detectColumns(moved.headers, customFieldDefs);
      setTripAssignments(detected);
      const forms: Record<
        string,
        { label: string; type: TripLogCustomFieldType }
      > = {};
      for (const h of moved.headers) forms[h] = { label: h, type: "string" };
      setTripNewCfForms(forms);
      const dateCol = moved.headers.find((h) => detected[h] === "date");
      setDateFormat(detectDateFormat(dateSamples(moved.rows, dateCol)).format);
    }
  }

  // ── Map → Review ─────────────────────────────────────────────────────────────

  // Which mapped fields are present, for live feedback + validation.
  const placeMapValid = useMemo(() => {
    if (!placeFile) return false;
    const roles = new Set(Object.values(placeAssignments));
    return roles.has("name") && roles.has("latitude") && roles.has("longitude");
  }, [placeFile, placeAssignments]);

  const tripMapValid = useMemo(() => {
    if (!tripFile) return false;
    const roles = new Set(Object.values(tripAssignments));
    if (!roles.has("name") || !roles.has("date")) return false;
    // Every "new custom field" column needs a non-empty label.
    return tripFile.headers.every(
      (h) =>
        tripAssignments[h] !== "new-cf" || !!tripNewCfForms[h]?.label.trim(),
    );
  }, [tripFile, tripAssignments, tripNewCfForms]);

  const dateAmbiguous = useMemo(() => {
    const dateCol = tripFile?.headers.find(
      (h) => tripAssignments[h] === "date",
    );
    if (!tripFile) return false;
    const samples = dateSamples(tripFile.rows, dateCol);
    const { format, ambiguous } = detectDateFormat(samples);
    // Nothing readable is a different problem: the zero-row error covers it.
    return (
      ambiguous &&
      format === "DD/MM/YYYY" &&
      samples.some((s) => parseWithFormat(s, format))
    );
  }, [tripFile, tripAssignments]);

  const canProceedFromMap =
    (placeFile ? placeMapValid : false) || (tripFile ? tripMapValid : false);

  // Columns the importer will ignore (mapped to discard).
  const ignoredPlaceCols = useMemo(
    () =>
      placeFile
        ? placeFile.headers.filter((h) => placeAssignments[h] === "discard")
        : [],
    [placeFile, placeAssignments],
  );
  const ignoredTripCols = useMemo(
    () =>
      tripFile
        ? tripFile.headers.filter((h) => tripAssignments[h] === "discard")
        : [],
    [tripFile, tripAssignments],
  );

  function buildPlaceRows() {
    if (!placeFile)
      return { rows: [], warnings: [], skippedRows: [], droppedRows: 0 };
    return preparePlaceRows(placeFile.rows, placeAssignments, placeFile.lines);
  }

  function buildTripRows() {
    if (!tripFile)
      return { rows: [], warnings: [], skippedRows: [], droppedRows: 0 };
    return prepareTripRows({
      headers: tripFile.headers,
      rows: tripFile.rows,
      lines: tripFile.lines,
      tripAssignments,
      tripNewCfForms,
      customFieldDefs,
      dateFormat,
    });
  }

  // Build the trip-stage review state and advance the dialog. Runs both from the
  // initial map step (logbook-only or logbook-first) and after the place stage
  // of a combined import, where `candidates` are the freshly imported places.
  function startTripStage(candidates: MatchCandidate[]): boolean {
    const {
      rows,
      warnings: tripRowWarnings,
      skippedRows,
      droppedRows,
    } = buildTripRows();
    setTripDroppedRows(droppedRows);
    if (rows.length === 0) {
      setError(NO_TRIP_ROWS_ERROR);
      return false;
    }
    const decisions: Record<string, ReviewDecision> = {};
    const options: Record<string, MatchCandidate[]> = {};
    const distances: Record<string, (number | null)[]> = {};
    const bestGuessId: Record<string, string | null> = {};
    const displayName: Record<string, string> = {};
    const createForms: Record<string, CreateForm> = {};
    const surfaced = new Set<string>();
    for (const row of rows) {
      const key = row.sourcePlaceName.toLowerCase();
      if (key in decisions) continue;
      if (!row.sourcePlaceName) {
        // No name on the row → always place-less, never surfaced.
        decisions[key] = { kind: "noPlace" };
        continue;
      }
      displayName[key] = row.sourcePlaceName;
      const result = matchTripPlace(row.sourcePlaceName, candidates);
      if (tripRowDecision(result) === "link" && result.best) {
        decisions[key] = { kind: "link", id: result.best.candidate.id };
      } else {
        // review OR none → surfaced; none defaults to No place.
        surfaced.add(key);
        options[key] = result.candidates.map((c) => c.candidate);
        distances[key] = result.candidates.map((c) => c.distanceMeters);
        bestGuessId[key] = result.best?.candidate.id ?? null;
        decisions[key] = result.best
          ? { kind: "link", id: result.best.candidate.id }
          : { kind: "noPlace" };
        createForms[key] = { name: row.sourcePlaceName, position: "" };
      }
    }
    setActiveKind("triplog");
    setPreparedTripRows(rows);
    setTripWarnings(tripRowWarnings);
    setTripSkipped(skippedRows);
    setReviewState({
      decisions,
      createForms,
      options,
      distances,
      bestGuessId,
      displayName,
      autoMergeId: {},
    });
    setStep(surfaced.size > 0 ? "review" : "confirm");
    return true;
  }

  // Match place rows against the user's places of the type they land in, and
  // keep what the review and the import read. Returns what matched, so a caller
  // that skips the review can import it.
  function startPlaceStage(
    prepared: {
      rows: PreparedPlaceRow[];
      warnings: string[];
      skippedRows: SkippedRow[];
      droppedRows: number;
    },
    placeTypeId: string,
  ): PlaceRowMatches {
    setPlaceWarnings(prepared.warnings);
    setPlaceSkipped(prepared.skippedRows);
    setPlaceDroppedRows(prepared.droppedRows);
    const matches = matchPlaceRows(
      prepared.rows,
      matchCandidatesOfType(places, placeTypeId).map(toMatchCandidate),
    );
    setActiveKind("place");
    setPreparedPlaceRows(prepared.rows);
    setReviewState({ ...matches, createForms: {} });
    return matches;
  }

  function handleMapNext() {
    if (!canProceedFromMap) {
      setError(
        placeFile && !placeMapValid
          ? t`Name, latitude and longitude are required for a place list.`
          : t`A place name column and a date column are required for a trip list, and each new attribute needs a name.`,
      );
      return;
    }
    setError(null);

    // Process the place file first so trips can match the just-imported places.
    if (placeFile && placeMapValid) {
      const prepared = buildPlaceRows();
      if (prepared.rows.length === 0) {
        setError(NO_PLACE_ROWS_ERROR);
        return;
      }
      const matches = startPlaceStage(prepared, importPlaceTypeId);
      setStep(Object.keys(matches.options).length > 0 ? "review" : "confirm");
      return;
    }

    if (tripFile && tripMapValid) {
      startTripStage(places.map(toMatchCandidate));
      return;
    }
  }

  // ── Review interactions ──────────────────────────────────────────────────────

  // The list of surfaced names (keys) for the active kind, in stable order.
  const surfacedKeys = useMemo(() => {
    return Object.keys(reviewState.options);
  }, [reviewState.options]);

  // Rows whose place matched confidently (or is clearly new / place-less) and
  // therefore never appear in the review list — they'll be imported automatically
  // on Apply. Surfaced here for transparency so the review step can say how many
  // (the auto-import is intended; silence about it would be confusing).
  const autoResolvedCount = useMemo(() => {
    const surfaced = new Set(surfacedKeys);
    if (activeKind === "place") {
      return preparedPlaceRows.filter((r) => !surfaced.has(placeRowKey(r)))
        .length;
    }
    if (activeKind === "triplog") {
      return preparedTripRows.filter(
        (r) => !surfaced.has(r.sourcePlaceName.toLowerCase()),
      ).length;
    }
    return 0;
  }, [activeKind, surfacedKeys, preparedPlaceRows, preparedTripRows]);

  const reviewItems = useMemo<ReviewItem[]>(() => {
    return surfacedKeys.map((key) => {
      const opts = reviewState.options[key] ?? [];
      const dists = reviewState.distances[key] ?? [];
      const bestId = reviewState.bestGuessId[key];
      const decision = reviewState.decisions[key] ?? {
        kind: "create" as const,
      };
      return {
        incomingLabel: reviewState.displayName[key] ?? key,
        options: opts.map((c, i) => ({
          id: c.id,
          label: c.name,
          distanceMeters: Number.isFinite(dists[i])
            ? (dists[i] as number)
            : undefined,
          isGuess: c.id === bestId,
        })),
        allowCreate: true,
        allowSkip: activeKind === "triplog",
        allowNoPlace: activeKind === "triplog",
        decision,
      };
    });
  }, [surfacedKeys, reviewState, activeKind]);

  const handleReviewChange = useCallback(
    (index: number, decision: ReviewDecision) => {
      const key = surfacedKeys[index];
      if (!key) return;
      setReviewState((prev) => ({
        ...prev,
        decisions: { ...prev.decisions, [key]: decision },
      }));
    },
    [surfacedKeys],
  );

  // Trip "Create place" needs an inline coord-required form before the row is
  // resolved. Surface the create form for any surfaced trip name whose decision
  // is "create".
  const tripCreateKeys = useMemo(() => {
    if (activeKind !== "triplog") return [];
    return surfacedKeys.filter(
      (key) => reviewState.decisions[key]?.kind === "create",
    );
  }, [activeKind, surfacedKeys, reviewState.decisions]);

  function updateCreateForm(key: string, patch: Partial<CreateForm>) {
    setReviewState((prev) => ({
      ...prev,
      createForms: {
        ...prev.createForms,
        [key]: {
          ...(prev.createForms[key] ?? { name: key, position: "" }),
          ...patch,
        },
      },
    }));
  }

  function handlePickCoordsFor(key: string) {
    pickingRef.current = true;
    pickingForRef.current = key;
    pickScrollRef.current = contentRef.current?.scrollTop ?? 0;
    onPickCoords((lat, lng) => {
      updateCreateForm(key, { position: positionText(lat, lng) });
      pickingForRef.current = null;
    });
  }

  // The point a new place's Position text reads as, or null.
  const createPoint = (f: CreateForm) => {
    const read = readPosition(f.position, mapView);
    return "error" in read ? null : read;
  };

  // All surfaced trip "create" decisions must have valid coords before confirm.
  const reviewValid = useMemo(() => {
    if (activeKind !== "triplog") return true;
    return tripCreateKeys.every((key) => {
      const f = reviewState.createForms[key];
      return f && f.name.trim() && createPoint(f);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `createPoint` reads `mapView`
  }, [activeKind, tripCreateKeys, reviewState.createForms, mapView]);

  // ── Confirm → Import ─────────────────────────────────────────────────────────

  async function importPlaces(
    rows: PreparedPlaceRow[],
    matches: PlaceRowMatches,
    placeTypeId: string,
    policy: PlaceMergePolicy | undefined,
    /** Passed, not read from state: a waypoint import starts before the state
     *  it resets has committed. */
    run: {
      chainTrips: boolean;
      droppedRows: number;
      warnings: string[];
      skippedRows: SkippedRow[];
      /** The file line each row starts on, when it came from a CSV. */
      lines?: number[];
    },
  ) {
    const batchId = sessionBatchId();
    setImporting(true);
    setError(null);
    try {
      const result = await bulkPlaceImport({
        importBatchId: batchId,
        placeTypeId,
        rows: resolvePlaceRows(rows, matches),
        mergePolicy: policy,
      });

      const errors = formatPlaceRowErrors(rows, result.errors, run.lines);
      if (result.unsent) {
        const reason = messageFromError(
          result.unsent.error,
          t`Couldn't import places. Try again.`,
        );
        errors.push(
          plural(
            result.unsent.count,
            "# row wasn't imported: {0}",
            "# rows weren't imported: {0}",
            reason,
          ),
        );
        if (run.chainTrips) errors.push(t`Your trips weren't imported.`);
      }

      // Staged combined import: if a logbook was also dropped, don't finish here.
      // Refetch the place list (now including the just-imported places) and move
      // into the logbook stage, matching trips against the fresh places.
      if (run.chainTrips && !result.unsent) {
        // Before the refetch, which can fail with the places already saved.
        setPlacesSaved(true);
        const all = await apiFetch<TPlace[]>("/places");
        onRefetchPlaces();
        setImporting(false);
        const started = startTripStage(all.map(toMatchCandidate));
        if (!started) {
          // No usable trip rows — fall back to reporting the place result.
          setOutcome({
            kind: "place",
            batchId,
            created: result.created,
            merged: result.merged,
            merges: result.merges,
            skipped: result.skipped,
            droppedRows: run.droppedRows,
            errors,
            warnings: [
              ...run.warnings,
              ...formatPlaceRowErrors(rows, result.warnings, run.lines),
            ],
            skippedRows: run.skippedRows,
          });
        }
        return;
      }

      onRefetchPlaces();
      setOutcome({
        kind: "place",
        batchId,
        created: result.created,
        merged: result.merged,
        merges: result.merges,
        skipped: result.skipped,
        droppedRows: run.droppedRows,
        errors,
        warnings: [
          ...run.warnings,
          ...formatPlaceRowErrors(rows, result.warnings, run.lines),
        ],
        skippedRows: run.skippedRows,
      });
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't import places. Try again.`));
    } finally {
      setImporting(false);
    }
  }

  async function handleImportTrips() {
    const batchId = sessionBatchId();
    setImporting(true);
    setError(null);
    try {
      const errors: string[] = [];

      // Persist any new custom-field definitions named during mapping.
      const newFieldDefs: TripLogCustomFieldDef[] = [];
      if (tripFile) {
        for (const [header, form] of Object.entries(tripNewCfForms)) {
          if (tripAssignments[header] !== "new-cf") continue;
          if (!form.label.trim()) continue;
          const key = makeCustomFieldKey(form.label);
          if (
            !customFieldDefs.some((d) => d.key === key) &&
            !newFieldDefs.some((d) => d.key === key)
          ) {
            newFieldDefs.push({
              key,
              label: form.label.trim(),
              type: form.type,
            });
          }
        }
      }
      if (newFieldDefs.length > 0) {
        // One create per definition — the whole-list PATCH is gone, and per-row
        // writes are also what lets a failure on the third field leave the
        // first two standing. The last response is the surviving list.
        let merged = customFieldDefs;
        for (const def of newFieldDefs) {
          merged = await createCustomField("trip-log", def, {
            appliesToAllTypes: true,
          });
        }
        onCustomFieldDefsChange(merged);
      }

      // Create the places the user resolved via "Create place" inline. The
      // bulk endpoint stamps them with importBatchId (so undo removes them) but
      // doesn't return ids — so after creating, refetch the place list and
      // resolve each created place's id by exact name+coords match.
      const createdPlaceIdByKey: Record<string, string> = {};
      let createdPlaces = 0;
      if (tripCreateKeys.length > 0) {
        const createRows = tripCreateKeys
          .map((key) => ({ key, form: reviewState.createForms[key] }))
          .flatMap((e) => {
            const at = e.form && createPoint(e.form);
            return e.form && at ? [{ key: e.key, form: e.form, at }] : [];
          });
        try {
          const result = await bulkPlaceImport({
            importBatchId: batchId,
            placeTypeId: importPlaceTypeId,
            rows: createRows.map((e) => ({
              data: {
                name: e.form.name.trim(),
                latitude: e.at.latitude,
                longitude: e.at.longitude,
              },
              resolution: { kind: "create" as const },
            })),
            mergePolicy,
          });
          createdPlaces = result.created;
          // Linking a row that wasn't sent could pick some other place.
          if (result.unsent) throw result.unsent.error;
          // Surface server-rejected create rows with their REAL per-row message
          // (the meaningful label here is the place name, not a CSV line) and
          // skip the pointless id-match for them — a rejected row created no
          // place to link. result.errors[].rowIndex indexes the POST body,
          // which is createRows.map(...) in order.
          const rejectedRowIndexes = new Set<number>();
          for (const e of result.errors) {
            rejectedRowIndexes.add(e.rowIndex);
            const rejected = createRows[e.rowIndex];
            const label = rejected?.form.name.trim() || rejected?.key;
            errors.push(
              label
                ? t`Couldn't create place "${label}": ${e.message}`
                : t`Couldn't create place "row ${e.rowIndex + 1}": ${e.message}`,
            );
          }
          // Resolve ids from the freshly-fetched place list.
          const all = await apiFetch<TPlace[]>("/places");
          const candidates = all.map(toMatchCandidate);
          createRows.forEach((e, rowIndex) => {
            if (rejectedRowIndexes.has(rowIndex)) return;
            const m = matchPlace(
              {
                name: e.form.name.trim(),
                latitude: e.at.latitude,
                longitude: e.at.longitude,
              },
              candidates,
            );
            if (m.best) createdPlaceIdByKey[e.key] = m.best.candidate.id;
            else
              errors.push(t`Couldn't link the created place for "${e.key}".`);
          });
        } catch (err) {
          console.error(err);
          errors.push(t`Couldn't create one or more new places.`);
        }
      }

      // Rows the user chose to discard are dropped entirely (not imported).
      // sentRowCsvLines[i] = original CSV line of trips[i] (header = line 1), so
      // server per-row errors can be labelled with the line in the user's file
      // rather than the post-filter body index.
      let discarded = 0;
      const sentRowCsvLines: number[] = [];
      const trips = preparedTripRows.flatMap((row) => {
        const key = row.sourcePlaceName.toLowerCase();
        const decision = reviewState.decisions[key];
        if (decision?.kind === "skip") {
          discarded += 1;
          return [];
        }
        sentRowCsvLines.push(row.rowIndex + 2);
        let placeId: string | null = null;
        let displayName: string | null | undefined = undefined;
        if (decision?.kind === "link") {
          placeId = decision.id;
        } else if (decision?.kind === "create") {
          placeId = createdPlaceIdByKey[key] ?? null;
          if (placeId == null) {
            displayName = row.sourcePlaceName || null;
          }
        } else {
          // noPlace (or unset) → place-less; name the trip after the raw string.
          placeId = null;
          displayName = row.sourcePlaceName || null;
        }
        return [
          {
            placeId,
            sourcePlaceName: row.sourcePlaceName,
            displayName,
            types: row.types,
            date: row.date,
            notes: row.notes,
            customFields: row.customFields,
          },
        ];
      });

      const result = await bulkCreateTripLogs({
        importBatchId: batchId,
        trips,
      });
      onRefetchPlaces();
      onRefetchTripLogs();

      const linked = trips.filter((t) => t.placeId != null).length;
      const noPlace = trips.filter((t) => t.placeId == null).length;
      setOutcome({
        kind: "triplog",
        batchId,
        imported: result.imported,
        updated: result.updated,
        createdPlaces,
        noPlace,
        linked,
        discarded,
        droppedRows: tripDroppedRows,
        errors: [
          ...errors,
          ...result.errors.map(
            (e) =>
              t`Row ${sentRowCsvLines[e.index] ?? e.index + 1}: ${e.error}`,
          ),
        ],
        warnings: tripWarnings,
        skippedRows: tripSkipped,
      });
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't import trips. Try again.`));
    } finally {
      setImporting(false);
    }
  }

  async function handleUndo() {
    if (!outcome) return;
    setConfirmingUndo(false);
    setUndoing(true);
    setError(null);
    let placesChanged = false;
    let waysChanged = false;
    try {
      if (!placesUndone.current) {
        placesUndone.current = await undoImport(outcome.batchId);
        placesChanged = true;
      }
      await discardUploads(remainingWayIds, (id) => {
        waysChanged = true;
        waysUndone.current += 1;
        setRemainingWayIds((left) => left.filter((other) => other !== id));
      });
      toast.done(undoToastMessage(placesUndone.current, waysUndone.current));
      onClose();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't undo this import. Try again.`));
    } finally {
      setUndoing(false);
      // Whatever step did go through is already gone from the lists.
      if (placesChanged) {
        onRefetchPlaces();
        onRefetchTripLogs();
      }
      if (waysChanged) onWaysRemoved?.();
    }
  }

  // ── Persist merge policy edits to user prefs ─────────────────────────────────

  function updateMergeField(field: MergeableField, useIncoming: boolean) {
    const next: PlaceMergePolicy = {
      ...mergePolicy,
      [field]: useIncoming ? "useIncoming" : "keepExisting",
    };
    setMergePolicy(next);
    // Best-effort: persist the preference so it seeds future imports.
    updateUserPreferences({ importMergePolicy: next }).catch(console.error);
  }

  // ── Render ───────────────────────────────────────────────────────────────────

  // When both a place list and a logbook are queued, label which stage we're in.
  const bothFiles = !!placeFile && !!tripFile;
  const stepTitle =
    step === "map"
      ? PLACES_ADD.copy.importFile
      : step === "review"
        ? t`Review matches`
        : t`Confirm import`;
  // One whole message per (step, kind): a translated title is not a hole.
  const tripsTitle =
    step === "map"
      ? t`Import from CSV — trips (2 of 2)`
      : step === "review"
        ? t`Review matches — trips (2 of 2)`
        : t`Confirm import — trips (2 of 2)`;
  const placesTitle =
    step === "map"
      ? t`Import from CSV — places (1 of 2)`
      : step === "review"
        ? t`Review matches — places (1 of 2)`
        : t`Confirm import — places (1 of 2)`;
  const title = showingMergeSettings
    ? t`Merge settings`
    : outcome
      ? t`Import complete`
      : importing
        ? t`Importing…`
        : bothFiles
          ? activeKind === "triplog"
            ? tripsTitle
            : placesTitle
          : stepTitle;

  /** The file, and which kind the importer is treating it as. The kind is a
   *  two-option rail rather than a pair of toggle buttons: it is one value
   *  chosen from a closed set, which is what a chip rail is for (DESIGN.md). */
  function renderFileChip(loaded: LoadedFile, which: "place" | "triplog") {
    return (
      <div className={classes.fileChip}>
        <span className={classes.fileName}>{loaded.fileName}</span>
        <ChipRail
          label={t`What ${loaded.fileName} is`}
          value={loaded.kind}
          options={[
            { value: "place", label: t`Places` },
            { value: "triplog", label: t`Trips` },
          ]}
          onChange={(next) => overrideKind(loaded, which, next as FileKind)}
        />
      </div>
    );
  }

  // Header row clarifying the left column = your CSV, right column = Logjam field.
  function renderColumnMapHeader() {
    return (
      <div className={classes.mapHeader} aria-hidden>
        <span className={classes.mapHeaderCell}>{t`Your file`}</span>
        <span
          className={`${classes.mapHeaderCell} ${classes.mapHeaderRole}`}
        >{t`Logjam field`}</span>
      </div>
    );
  }

  function renderMapStep() {
    return (
      <div className={classes.step}>
        {isMobile && (
          <p
            className={classes.note}
          >{t`This tool is best used on a larger screen.`}</p>
        )}
        {noPlacesYet && (
          <ErrorBanner
            message={t`You have no places yet. Importing a trip list works best after you load the RopeWiki place database — your trips can then match against it. You can still import now and link trips later.`}
          />
        )}
        {/* A real button, so the drop zone is reachable from the keyboard —
            it was a div with an onClick, which no key could ever press. The
            drag handlers ride on the same element; a drop is a pointer
            gesture and needs no keyboard equivalent of its own. */}
        <button
          type="button"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={classes.dropZone}
          data-dragging={dragging || undefined}
        >
          <Icon
            idea="upload"
            size={28}
            aria-hidden
            className={classes.dropGlyph}
          />
          <span>{t`Drop a CSV, GPX, KML, KMZ or GeoJSON file here, or click to browse. You can add a CSV place list and trip list together. Every place in a CSV gets the one place type you choose.`}</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={`.csv,${WAY_IMPORT_ACCEPT}`}
          hidden
          multiple
          onChange={handleFileChange}
        />

        {error && (
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        )}
        <p className={classes.note}>
          {t`A place list needs a name, latitude and longitude (grades and notes are optional). A trip list needs a place name and a date (notes optional). Need a starting point?`}{" "}
          {/* GENERATED from the chosen type's own definitions, not a static
              file: a static template promises what a place has, and that
              promise stopped being true the moment a place could be a
              campsite. The logbook one below stays a file — a trip's columns
              do not depend on a place type. */}
          {/* A BUTTON, not an anchor: this one is generated in the browser and
              handed to the user, so there is no href to navigate to — and an
              anchor with `href="#"` is a link that lies to a screen reader and
              to a middle-click. Styled as a link because it sits inline in a
              sentence beside a real one. */}
          <button
            type="button"
            onClick={downloadPlaceTemplate}
            className={classes.inlineLink}
          >{t`${importTypeName} template`}</button>{" "}
          ·{" "}
          <a
            href="/templates/logbook-import-template.csv"
            download
            className={classes.inlineLink}
          >{t`Trips template`}</a>
        </p>

        {placeFile && (
          <div className={classes.fileSection}>
            {renderFileChip(placeFile, "place")}
            {/* TYPE FIRST, then the columns — the mapping below is built from
                this type's fields, so choosing it afterwards would re-map
                everything the user had just set. */}
            <Select
              label={t`Place type`}
              hint={t`A file with a placeType column starts on that type; otherwise every place gets the type you choose.`}
              value={importPlaceTypeId}
              onChange={(event) => changeImportPlaceType(event.target.value)}
            >
              {placeTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </Select>
            <SectionHeader
              title={t`Place columns`}
              count={placeFile.headers.length}
            />
            {renderColumnMapHeader()}
            {placeFile.headers.map((header) => {
              const role = placeAssignments[header] ?? "discard";
              // An auto-detected `attr:<key>` role (from an `attr:<key>` export
              // header) isn't one of ALL_ASSIGNABLE_ROLES, so render a matching
              // option for it — otherwise the Select value is out of range.
              const isCustomAttr =
                typeof role === "string" && role.startsWith("attr:");
              return (
                <div key={header} className={classes.mapRow}>
                  <span className={classes.sourceHeader} title={header}>
                    {header}
                  </span>
                  <Select
                    label={t`What "${header}" is`}
                    hideLabel
                    className={classes.roleSelect}
                    value={role}
                    onChange={(event) =>
                      setPlaceAssignments((prev) => ({
                        ...prev,
                        [header]: event.target.value as PlaceFieldRole,
                      }))
                    }
                  >
                    {isCustomAttr && (
                      <option
                        value={role}
                      >{t`Attribute: ${role.slice(5)}`}</option>
                    )}
                    {placeRoleOptions.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r] ??
                          (r.startsWith("attr:")
                            ? (placeDefsForImportType.find(
                                (d) => `attr:${d.key}` === r,
                              )?.label ?? r.slice(5))
                            : r)}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
            <p className={classes.note} role="status">
              {placeMapValid
                ? t`Name, latitude and longitude found — places will be matched by name and coordinates.`
                : t`Name, latitude and longitude are required for a place list.`}
            </p>
            {ignoredPlaceCols.length > 0 && (
              <p
                className={classes.note}
              >{t`Ignored columns: ${ignoredPlaceCols.join(", ")}`}</p>
            )}
          </div>
        )}

        {tripFile && (
          <div className={classes.fileSection}>
            {renderFileChip(tripFile, "triplog")}
            <SectionHeader
              title={t`Trip columns`}
              count={tripFile.headers.length}
            />
            {renderColumnMapHeader()}
            {tripFile.headers.map((header) => {
              const role = tripAssignments[header] ?? "discard";
              const form = tripNewCfForms[header] ?? {
                label: header,
                type: "string" as TripLogCustomFieldType,
              };
              return (
                <div key={header} className={classes.mapGroup}>
                  <div className={classes.mapRow}>
                    <span className={classes.sourceHeader} title={header}>
                      {header}
                    </span>
                    <Select
                      label={t`What "${header}" is`}
                      hideLabel
                      className={classes.roleSelect}
                      value={role}
                      onChange={(event) =>
                        setTripAssignments((prev) => ({
                          ...prev,
                          [header]: event.target.value as ColumnRole,
                        }))
                      }
                    >
                      <option value="name">{t`Place name`}</option>
                      <option value="date">{t`Date`}</option>
                      <option value="notes">{t`Notes`}</option>
                      <option value="appendNotes">{t`Add to notes`}</option>
                      <option value="type">{t`Type`}</option>
                      {customFieldDefs.map((d) => (
                        <option
                          key={d.key}
                          value={`cf:${d.key}`}
                        >{t`Field: ${d.label}`}</option>
                      ))}
                      <option value="new-cf">{t`Import as a new attribute…`}</option>
                      <option value="discard">{t`Ignore`}</option>
                    </Select>
                  </div>
                  {role === "new-cf" && (
                    <div className={classes.subForm}>
                      <TextField
                        label={t`Attribute name`}
                        value={form.label}
                        error={
                          form.label.trim()
                            ? null
                            : t`Name this attribute, or ignore the column.`
                        }
                        onChange={(event) =>
                          setTripNewCfForms((prev) => ({
                            ...prev,
                            [header]: { ...form, label: event.target.value },
                          }))
                        }
                      />
                      <Select
                        label={t`Type`}
                        value={form.type}
                        onChange={(event) =>
                          setTripNewCfForms((prev) => ({
                            ...prev,
                            [header]: {
                              ...form,
                              type: event.target
                                .value as TripLogCustomFieldType,
                            },
                          }))
                        }
                      >
                        {CUSTOM_FIELD_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                  )}
                </div>
              );
            })}
            <p className={classes.note} role="status">
              {tripMapValid
                ? t`Place name and date found — trips will match places by name.`
                : t`A place name column and a date column are required for a trip list.`}
            </p>
            {ignoredTripCols.length > 0 && (
              <p
                className={classes.note}
              >{t`Ignored columns: ${ignoredTripCols.join(", ")}`}</p>
            )}
            {tripMapValid && dateAmbiguous && (
              <p
                className={classes.note}
                role="status"
              >{t`Dates like 02/03/2020 can be read day-first or month-first. Logjam Web is reading them as ${DATE_FORMAT_LABELS[dateFormat]}; change the Date format below if that's wrong.`}</p>
            )}
            {tripMapValid && (
              <Select
                label={t`Date format`}
                hint={t`How the dates in your file are written. Check this against a row you know.`}
                value={dateFormat}
                onChange={(event) =>
                  setDateFormat(event.target.value as DateFormat)
                }
              >
                {(Object.keys(DATE_FORMAT_LABELS) as DateFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {DATE_FORMAT_LABELS[f]}
                  </option>
                ))}
              </Select>
            )}
          </div>
        )}
      </div>
    );
  }

  // Inline create-place coord form, rendered directly under the match whose
  // decision is "create" (trip imports only).
  function renderCreateForm(key: string) {
    const f = reviewState.createForms[key] ?? { name: key, position: "" };
    return (
      <div className={classes.createForm}>
        <TextField
          label={t`Place name`}
          value={f.name}
          error={f.name.trim() ? null : t`A new place needs a name.`}
          onChange={(event) =>
            updateCreateForm(key, { name: event.target.value })
          }
        />
        <div className={classes.coordRow}>
          <PositionField
            className={classes.coordField}
            value={f.position}
            onChange={(position) => updateCreateForm(key, { position })}
            reference={mapView}
          />
          <FieldBeside>
            <Button
              variant="outline"
              icon="place"
              onClick={() => handlePickCoordsFor(key)}
            >{t`Pick on map`}</Button>
          </FieldBeside>
        </div>
      </div>
    );
  }

  function renderReviewStep() {
    return (
      <div className={classes.step}>
        <p className={classes.lede}>
          {activeKind === "place"
            ? t`These place names matched more than one option, or matched something far away. Choose what to do with each.`
            : t`These place names couldn't be matched confidently. Link them, create a new place, import the trip without a place, or discard it.`}
        </p>
        {autoResolvedCount > 0 && (
          <p className={classes.note}>
            {activeKind === "place"
              ? plural(
                  autoResolvedCount,
                  "Plus # more place matched confidently (new or existing) and will be imported automatically when you apply — only the {0} above need a decision.",
                  "Plus # more places matched confidently (new or existing) and will be imported automatically when you apply — only the {0} above need a decision.",
                  surfacedKeys.length,
                )
              : plural(
                  autoResolvedCount,
                  "Plus # more trip matched a place confidently (or have no place) and will be imported automatically when you apply — only the {0} above need a decision.",
                  "Plus # more trips matched a place confidently (or have no place) and will be imported automatically when you apply — only the {0} above need a decision.",
                  surfacedKeys.length,
                )}
          </p>
        )}
        <MatchReview
          items={reviewItems}
          onChange={handleReviewChange}
          renderItemExtra={(index) => {
            if (activeKind !== "triplog") return null;
            const key = surfacedKeys[index];
            if (!key || reviewState.decisions[key]?.kind !== "create")
              return null;
            return renderCreateForm(key);
          }}
        />
        {error && (
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        )}
      </div>
    );
  }

  /** Merge settings, as a sub-view of the confirm step. */
  function renderMergeSettings() {
    return (
      <div className={classes.step}>
        <p
          className={classes.lede}
        >{t`When a row matches an existing place, keep the existing value or use the value from your file.`}</p>
        <p
          className={classes.note}
        >{t`These only apply where BOTH sides have a value: an empty field always fills in from your file, and an empty cell in your file never clears what's already there. Names and coordinates never change.`}</p>
        {mergeableFields.map((field) => (
          <SwitchRow
            key={field}
            title={mergeFieldLabel(field, placeDefsForImportType)}
            description={
              mergePolicy[field] === "useIncoming"
                ? t`Use the value from your file`
                : t`Keep what's already there`
            }
            checked={mergePolicy[field] === "useIncoming"}
            onChange={(next) => updateMergeField(field, next)}
          />
        ))}
      </div>
    );
  }

  function renderConfirmStep() {
    if (outcome) {
      const headline: HeadlineCount[] =
        outcome.kind === "place"
          ? [
              { count: outcome.created, label: t`Created` },
              { count: outcome.merged, label: t`Merged` },
              // Rows that couldn't be read are the "Skipped rows" section under
              // the tiles, counted there once. `skipped` is the server's
              // merge-policy count, a different thing.
              { count: outcome.skipped, label: t`Kept as they were` },
              { count: remainingWayIds.length, label: t`Ways saved` },
            ]
          : [
              { count: outcome.imported, label: t`Imported` },
              { count: outcome.updated, label: t`Updated` },
              { count: outcome.linked, label: t`Linked to a place` },
              { count: outcome.noPlace, label: t`Without a place` },
              { count: outcome.discarded, label: t`Discarded` },
            ];
      // A merge folds an imported row into a place that already existed, which
      // is the one outcome the headline count alone can't be checked against
      // ("26 merged" — into what?). List them under their own heading.
      const details: DetailSection[] = [];
      let detailsLabel: string | undefined;
      if (outcome.kind === "place" && outcome.merges.length > 0) {
        details.push({
          items: outcome.merges.map((m) => `${m.sourceName} → ${m.targetName}`),
        });
        detailsLabel = plural(
          outcome.merges.length,
          "# place merged into existing entries",
          "# places merged into existing entries",
        );
      }
      const warnings =
        outcome.warnings.length > 0 ? outcome.warnings : undefined;
      // ImportResultSummary hides the Undo button when every headline count is
      // zero, so only what the import changed decides it.
      const hasUndoableChange =
        outcome.kind === "place"
          ? outcome.created > 0 ||
            outcome.merged > 0 ||
            remainingWayIds.length > 0
          : outcome.imported > 0 ||
            outcome.updated > 0 ||
            outcome.createdPlaces > 0;
      return (
        <>
          {error && (
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          )}
          <ImportResultSummary
            headline={headline}
            details={details.length > 0 ? details : undefined}
            detailsLabel={detailsLabel}
            warnings={warnings}
            skippedRows={outcome.skippedRows.map(skippedRowLine)}
            errors={outcome.errors.length > 0 ? outcome.errors : undefined}
            onUndo={
              hasUndoableChange ? () => setConfirmingUndo(true) : undefined
            }
            undoing={undoing}
          />
        </>
      );
    }

    // Pre-import preview
    const ready =
      activeKind === "place"
        ? plural(
            preparedPlaceRows.length,
            "# place row ready to import.",
            "# place rows ready to import.",
          )
        : plural(
            preparedTripRows.length,
            "# trip ready to import.",
            "# trips ready to import.",
          );
    const skippedNote = skippedRowsNote(
      activeKind === "place" ? placeSkipped : tripSkipped,
    );
    const preview = [ready, skippedNote].filter(Boolean).join(" ");

    // Merge settings only mean something when a row folds into a place.
    const willMerge =
      Object.keys(reviewState.autoMergeId).length +
        Object.values(reviewState.decisions).filter((d) => d.kind === "link")
          .length >
      0;

    // How many fields take the file's value rather than keeping the existing
    // one — the answer the settings row is asked for, on the row itself.
    const usingIncoming = mergeableFields.filter(
      (f) => mergePolicy[f] === "useIncoming",
    ).length;

    return (
      <div className={classes.step}>
        <p className={classes.lede}>{preview}</p>

        {activeKind === "place" && willMerge && (
          <Row
            title={t`Merge settings`}
            subtitle={
              usingIncoming === 0
                ? t`A row that matches an existing place keeps every value it already has`
                : plural(
                    mergeableFields.length,
                    "Uses the value from your file for {0} of # field",
                    "Uses the value from your file for {0} of # fields",
                    usingIncoming,
                  )
            }
            onOpen={() => setShowingMergeSettings(true)}
            trailing={
              <Icon
                idea="disclosure"
                size={18}
                aria-hidden
                className={classes.chevron}
              />
            }
          />
        )}

        {error && (
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        )}
      </div>
    );
  }

  // Leaving the importer before it finishes: from onboarding this returns to the
  // welcome hub (so the user must explicitly "Start empty" to enter the app);
  // once an import has completed, or outside onboarding, it just closes.
  const handleDismiss = outcome ? onClose : (onBack ?? onClose);

  // Dirty once a file has been dropped and the import hasn't finished — losing
  // a loaded file/mapping/review is real, non-trivial work. Once an outcome
  // exists there's nothing left to lose, so handleDismiss (= onClose) runs
  // unguarded.
  const isDirty =
    !outcome && (placeFile != null || tripFile != null || waypoints != null);

  function renderContent() {
    if (showingMergeSettings) return renderMergeSettings();
    if (importing) {
      return (
        <div className={classes.step}>
          <p className={classes.lede} role="status">{t`Importing…`}</p>
          {/* No total to count against — a sweep, not a value (DESIGN.md). */}
          <ProgressBar label={t`Importing`} />
        </div>
      );
    }
    if (outcome) return renderConfirmStep();
    if (step === "map") return renderMapStep();
    if (step === "review") return renderReviewStep();
    return renderConfirmStep();
  }

  function renderActions(requestClose: () => void) {
    // Inside the sub-view every way out means "back to the confirm step".
    if (showingMergeSettings) {
      return (
        <Button
          variant="filled"
          icon="done"
          onClick={() => setShowingMergeSettings(false)}
        >{t`Done`}</Button>
      );
    }
    if (importing) return null;
    if (outcome) {
      return <Button variant="filled" onClick={onClose}>{t`Done`}</Button>;
    }
    if (step === "map") {
      return (
        <>
          <Button onClick={requestClose}>{onBack ? t`Back` : t`Cancel`}</Button>
          <Button variant="filled" onClick={handleMapNext}>{t`Next`}</Button>
        </>
      );
    }
    if (step === "review") {
      return (
        <>
          {waypoints ? (
            <Button onClick={requestClose}>{t`Cancel`}</Button>
          ) : (
            <Button onClick={() => setStep("map")}>{t`Back`}</Button>
          )}
          <Button
            variant="filled"
            onClick={() => {
              if (!reviewValid) {
                setError(t`A new place below needs a name and coordinates.`);
                return;
              }
              setError(null);
              setStep("confirm");
            }}
          >{t`Next`}</Button>
        </>
      );
    }
    // confirm
    return (
      <>
        {waypoints && surfacedKeys.length === 0 ? (
          <Button onClick={requestClose}>{t`Cancel`}</Button>
        ) : (
          <Button
            onClick={() => setStep(surfacedKeys.length > 0 ? "review" : "map")}
          >{t`Back`}</Button>
        )}
        <Button
          variant="filled"
          onClick={
            activeKind === "place"
              ? () =>
                  void importPlaces(
                    preparedPlaceRows,
                    reviewState,
                    importPlaceTypeId,
                    mergePolicy,
                    {
                      chainTrips: !!tripFile && tripMapValid,
                      droppedRows: placeDroppedRows,
                      warnings: placeWarnings,
                      skippedRows: placeSkipped,
                      lines: placeFile?.lines,
                    },
                  )
              : handleImportTrips
          }
        >{t`Import`}</Button>
      </>
    );
  }

  return (
    <>
      <Dialog
        open={open}
        title={title}
        size="large"
        // A stray press must not discard an in-progress mapping or review, and
        // nothing dismisses while the import is in flight.
        dismissible={!importing}
        onClose={
          showingMergeSettings
            ? () => setShowingMergeSettings(false)
            : handleDismiss
        }
        discard={
          isDirty && !showingMergeSettings
            ? {
                ...abandonConfirm("import", true),
                ...(placesSaved && {
                  confirmBody: t`The places are already saved. The trips won't be imported.`,
                }),
              }
            : null
        }
        footer={renderActions}
      >
        {renderContent()}
      </Dialog>

      <ConfirmDialog
        open={confirmingUndo}
        copy={{
          confirmTitle: t`Undo this import?`,
          confirmBody:
            remainingWayIds.length > 0
              ? t`Every place this import created is deleted, and so are the Ways it saved. For a day after the import, places it changed also go back to the values they had before it, except fields you've changed since, which stay as you left them. This can't be undone.`
              : t`Every place and trip this import created is deleted. For a day after the import, places and trips it changed also go back to the values they had before it, except fields you've changed since, which stay as you left them. This can't be undone.`,
          confirmLabel: t`Undo this import`,
          tone: "destructive",
          icon: "undo",
        }}
        busy={undoing}
        onConfirm={() => void handleUndo()}
        onClose={() => setConfirmingUndo(false)}
      />
    </>
  );
}

export default UnifiedImportDialog;
