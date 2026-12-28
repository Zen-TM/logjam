// One place: what it is, what this kind of place records, and what can be done
// with it.
//
// Every attribute is read from its definition: definitions are the list,
// and `SYSTEM_FIELD_DEFS` is where a built-in's unit lives, so built-in
// and custom attributes render through the same definition loop.
//
// Which verbs it offers is `placeVerbs` (placesModel.ts), not this file's
// judgement — the same rule `wayActions.ts` holds for ways, so a place's row
// and its page cannot drift into disagreeing about what can be done with it.
import {
  useState,
  useEffect,
  useMemo,
  useRef,
  Fragment,
  type ReactNode,
} from "react";
import {
  BLOCK,
  blockConfirm,
  blockedMessage,
  asForeignFields,
  copyAndRemoveConfirm,
  defsForType,
  fieldValue,
  formatDateKey,
  formatTripDates,
  formatFieldValue,
  isReservedFieldKey,
  mediaCategory,
  primaryTripType,
  placeDeleteConfirm,
  placeLinkedToast,
  placeDeleteDone,
  removeShareConfirm,
  contractSectionsFor,
  gradeRowsOf,
  isCanyonGradeKey,
  PLACE_PAGE,
  PLACE_PAGE_PRIMARY_VERBS,
  WEATHER,
  positionFacts,
  gaugeFeedAt,
  placeAttributesTitle,
  placeSectionTitle,
  placeSources,
  placeStatus,
  placeStatusLabel,
  placeVerbs,
  withFieldUnit,
  type SectionKeysOn,
  type MediaItem,
  type ScopedCustomFieldDef,
  sharpenUnavailable,
  type RegionBbox,
  type SharpenOffer,
  type TripLogCustomFieldDef,
  formatDayLongMonthYear,
  plural,
  rich,
  utcDay,
  t,
  withLivePlaceNames,
} from "@logjam/shared";
import type { LonLatBox } from "@logjam/shared";
import { placesBounds } from "./placesModel";
import classes from "./PlaceDetailPanel.module.css";
import { Rich } from "../../../ui/rich";
import { useToast } from "../../feedback/ToastProvider";
import { useFactStat } from "../../map/useFactStat";
import { messageFromError } from "../../../errors/messageFromError";
import { PlaceGauge } from "../../gauges/PlaceGauge";
import { PlaceWeather } from "../../weather/PlaceWeather";
import PlaceDialog, {
  type RouteSlot,
  type RouteSlotContext,
} from "../../dialogs/PlaceDialog";
import ShareDialog from "../../dialogs/ShareDialog";
import { NoteBody } from "../../plans/WriteUpBody";
import TripLogDialog from "../../dialogs/TripLogDialog";
import ConfirmDialog from "../../dialogs/ConfirmDialog";
import { deleteFileConfirm } from "../../media/mediaFiles";
import SourceRows from "./SourceRows";
import PlaceRouteSection from "./PlaceRouteSection";
import PlacePointsSection from "./PlacePointsSection";
import AddWayDialog from "../../dialogs/AddWayDialog";
import type {
  TPlace,
  TFriend,
  TTripLog,
  TPlaceShare,
  TPlaceType,
  TRoute,
} from "../../../placeUtils";
import {
  deletePlace,
  getCustomFields,
  resolveForeignField,
  deleteMedia,
  copyPlace,
  sharePlaceWith,
  unsharePlaceWith,
  getTripLogs,
  getPlaceDetail,
  getPlaceShares,
  ownerUsername,
  blockUser,
  updatePlace,
} from "../../../placeUtils";
import PlaceSlideshow from "../../media/PlaceSlideshow";
import MediaUpload from "../../media/MediaUpload";
import PlacePicker from "../../common/PlacePicker";
import { placeTypeLucideIcon } from "./placeTypeIcon";
import { tripTypeLook } from "./tripTypeIcon";
import { useRouteFile, useShowOnMap } from "../showOnMap";
import ReportDialog, { type ReportTarget } from "../../dialogs/ReportDialog";
import { placeVerbEntries, type WebPlaceVerbId } from "./placeVerbMenu";
import {
  Button,
  Dialog,
  EmptyState,
  Hero,
  Icon,
  IconButton,
  IconTile,
  Menu,
  Row,
  SectionHeader,
  StatGrid,
  StatusPill,
} from "../../../ui";
import { formatCanyonGrade } from "../../../placeUtils";

/**
 * Runs a verb pressed on the place's ROW that needs this page's forms and
 * confirms. Once per request: the ref outlives StrictMode's second effect
 * pass, which would otherwise save two copies of a shared place.
 */
function RunVerbRequest({
  request,
  run,
  onConsumed,
}: {
  request: { id: WebPlaceVerbId } | null;
  run: (id: WebPlaceVerbId) => void;
  onConsumed: () => void;
}) {
  const handled = useRef<object | null>(null);
  useEffect(() => {
    if (!request || handled.current === request) return;
    handled.current = request;
    run(request.id);
    onConsumed();
  });
  return null;
}

// Format a stored attribute value for display. Returns null when the value is
// empty so the caller can skip the row entirely.
function formatCustomFieldValue(
  value: unknown,
  type: TripLogCustomFieldDef["type"],
): string | null {
  if (value == null || value === "") return null;
  if (type === "boolean") return value ? t`Yes` : t`No`;
  if (type === "date" && typeof value === "string") {
    // Date-typed attributes are stored as UTC-midnight (date-only); format in
    // UTC so a zone behind UTC (the Americas) doesn't render the prior day.
    return formatDayLongMonthYear(utcDay(new Date(value)));
  }
  return String(value);
}

/** The value as it is READ: the stored answer plus its unit ("15 m"). */
function displayValue(def: TripLogCustomFieldDef, raw: unknown): string | null {
  const text = formatCustomFieldValue(raw, def.type);
  return text == null ? null : withFieldUnit(def.key, text);
}

/** A parked value as one line. Objects are stringified rather than dropped:
 *  the point of the section is that the user can SEE what arrived before
 *  deciding what to do with it. */
function foreignValueText(item: {
  key: string;
  value: unknown;
  type: string;
}): string {
  if (item.value !== null && typeof item.value === "object")
    return JSON.stringify(item.value);
  const text = formatFieldValue(item.value, item.type);
  // A built-in length parked here still reads in the display units.
  return typeof item.value === "number" ? withFieldUnit(item.key, text) : text;
}

// Grammatical list: "a", "a and b", "a, b, and c".
function joinWithAnd(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function PlaceDetailPanel({
  place,
  places,
  isOwnedPlace,
  friends,
  onRefetch,
  onRefetchShared,
  onRefetchFriends,
  onRefetchNotifications,
  setSelectedPlaceID,
  onPickCoords,
  pickingCoords,
  mapView,
  onCancelPickCoords,
  onBack,
  backLabel = t`Back to Places`,
  onOpenTrip,
  onMakeMap,
  sharpenFor,
  onExportPlace,
  verbRequest,
  onVerbRequestConsumed,
  customFieldDefs,
  placeTypes,
  onCustomFieldDefsChange,
  placeCustomFieldDefs,
  onPlaceCustomFieldDefsChange,
  onQuotaChanged,
  onWaysChanged,
  onRefetchTripLogs,
  onAfterDelete,
  routes,
  currentUserId,
  onFocusBounds,
  onOpenRoute,
  onRoutesChanged,
  onDrawRoute,
  onFocusPoint,
  pointFocus,
  onPointFocused,
}: {
  place: TPlace | undefined;
  places: TPlace[];
  isOwnedPlace: boolean;
  friends: TFriend[];
  onRefetch: () => void;
  onRefetchShared: () => void;
  onRefetchFriends: () => void;
  /** Blocking someone clears the invites and requests between you. */
  onRefetchNotifications: () => void;
  setSelectedPlaceID: (id: string | null) => void;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  pickingCoords: boolean;
  /** What the map shows now, where a short grid reference in the trip form's
   *  new place reads (`PositionField`). */
  mapView?: LonLatBox | null;
  onCancelPickCoords: () => void;
  /** Back to the list this place was opened from. */
  onBack: () => void;
  /** What the arrow says when the page was opened from elsewhere: "Back to <where>". */
  backLabel?: string;
  /** Centre the map on this place — the same verb its row and its pin offer. */
  /** A trip is READ on its own page (DESIGN.md), not in a dialog over this one. */
  onOpenTrip: (tripLogId: string) => void;
  /** Start a map over this place; the menu names the two kinds. */
  onMakeMap: (place: TPlace, kind: "topo" | "geopdf") => void;
  /** What sharpening offers for a box, else for the ground the map shows. */
  sharpenFor: (box: RegionBbox | null) => SharpenOffer;
  /** Open the share-or-export dialog on this place, the one the list uses. */
  onExportPlace: (placeId: string) => void;
  /** A verb pressed on this place's row in the list, for this page to run. */
  verbRequest: { id: WebPlaceVerbId } | null;
  onVerbRequestConsumed: () => void;
  customFieldDefs: ScopedCustomFieldDef[];
  /** The types a place may be filed under, passed to the edit dialog. */
  placeTypes: TPlaceType[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  placeCustomFieldDefs: ScopedCustomFieldDef[];
  onPlaceCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  onQuotaChanged: () => void;
  /** A file was attached or removed: the Ways list reads files from here too. */
  onWaysChanged: () => void;
  // Retrigger the global Trip Logs list/search after a trip is created or
  // deleted here — the place-scoped refetch below only updates this panel.
  onRefetchTripLogs: (saved?: TTripLog) => void;
  // Leave the (now-empty) place-detail panel after a delete so it doesn't
  // dead-end in "No place selected".
  onAfterDelete: () => void;
  /** Every drawn route the user can see; one may fill this place's route slot. */
  routes: TRoute[];
  /** Whose routes are the user's own: only those can be attached here. */
  currentUserId: string | null;
  /** Fit the map to a box, as the route row's tap does. */
  onFocusBounds: (bounds: [number, number, number, number]) => void;
  /** Open the route's own page (the Way). */
  onOpenRoute: (route: TRoute) => void;
  /** A route was changed here (unlinked); the Ways list must refetch. */
  onRoutesChanged: () => void;
  /** Arm the map's pen for this place's route slot. */
  onDrawRoute: (placeId: string) => void;
  /** Centre the map on a point, where it is beside the page. */
  onFocusPoint: (latitude: number, longitude: number) => void;
  /** A point pressed on the map, whose row this page goes to. */
  pointFocus: { placeId: string; pointId: string } | null;
  onPointFocused: () => void;
}) {
  const toast = useToast();
  const showOnMap = useShowOnMap();
  const routeFile = useRouteFile();
  const factStat = useFactStat();
  const [showEdit, setShowEdit] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // `copyAndRemoveConfirm` uses the same confirmation wording as Logjam GPS.
  const [confirmCopyAndRemove, setConfirmCopyAndRemove] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Report or block whoever shared this place, from the ⋯ menu of a place
  // that is not the user's own.
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [addingWay, setAddingWay] = useState(false);
  const [fileToDelete, setFileToDelete] = useState<MediaItem | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);

  const [fetchedTripLogs, setTripLogs] = useState<TTripLog[]>([]);
  const tripLogs = useMemo(
    () => withLivePlaceNames(fetchedTripLogs, places),
    [fetchedTripLogs, places],
  );
  const [placeMedia, setPlaceMedia] = useState<MediaItem[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(false);
  const [showTripLogDialog, setShowTripLogDialog] = useState(false);
  const [editingTripLog, setEditingTripLog] = useState<TTripLog | undefined>(
    undefined,
  );

  const [copying, setCopying] = useState(false);
  const [placeShares, setPlaceShares] = useState<TPlaceShare[]>([]);
  /** The parked value whose dialog is open, whether its action is running,
   *  and whether its Discard is being confirmed. */
  const [foreignKey, setForeignKey] = useState<string | null>(null);
  const [foreignFieldBusy, setForeignFieldBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // The other end of every link touching this place. The list arrives on the
  // OWNED place rows (`linkedPlaceIds`, owner-private), so the names come from
  // the places already loaded rather than another fetch.
  const linkedPlaces = useMemo(() => {
    const ids = new Set(place?.linkedPlaceIds ?? []);
    return places
      .filter((row) => ids.has(row.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [place?.linkedPlaceIds, places]);

  const foreignFields = useMemo(
    () => asForeignFields(place?.foreignFields),
    [place?.foreignFields],
  );
  const foreignItem =
    foreignFields.find((item) => item.key === foreignKey) ?? null;
  const placeType = placeTypes.find((type) => type.id === place?.placeTypeId);
  const TypeGlyph = placeTypeLucideIcon(placeType?.iconKey ?? "map-pin");

  /** What this KIND of place records, and what this one answered. Only the
   *  answered ones: a form asks every question, a page reports the answers.
   *  The grade inputs read as the one Grade row, first, as on the hero, and a
   *  canyon holding both systems has its ACA grade as a row after it. */
  const attributes = useMemo(() => {
    if (!place) return [];
    const answered = defsForType(placeCustomFieldDefs, place.placeTypeId)
      .filter((def) => !isCanyonGradeKey(def.key))
      .map((def) => ({
        key: def.key,
        label: def.label,
        text: displayValue(def, fieldValue(place.fieldValues, def.key)),
      }))
      .filter(
        (row): row is { key: string; label: string; text: string } =>
          row.text != null,
      );
    const grades = gradeRowsOf(place.fieldValues).map(([key, label, text]) => ({
      key,
      label,
      text: String(text),
    }));
    return [...grades, ...answered];
  }, [place, placeCustomFieldDefs]);

  /**
   * Adopt / discard / append one parked value.
   *
   * ONLINE-ONLY, like sharing: `foreignFields` is not client-writable by
   * design (it is absent from the push allowlist), so there is no offline
   * queue for this and the failure is reported rather than swallowed.
   */
  async function runForeignFieldAction(action: "adopt" | "discard" | "notes") {
    if (!place || !foreignItem) return;
    setForeignFieldBusy(true);
    try {
      await resolveForeignField(place.id, foreignItem.key, action);
      // Adopting creates a definition, so the field list has to move with it —
      // otherwise the value lands in a field the form does not yet know about
      // and reads as having vanished.
      if (action === "adopt") {
        onPlaceCustomFieldDefsChange(await getCustomFields("place"));
      }
      setConfirmDiscard(false);
      setForeignKey(null);
      onRefetch();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't update that attribute.`));
    } finally {
      setForeignFieldBusy(false);
    }
  }

  // Type suggestions for the trip dialog, flattened from this place's own
  // trips (the only trip list this panel loads).
  const existingTripTypes = useMemo(
    () => tripLogs.flatMap((t) => t.types),
    [tripLogs],
  );

  // Both fetch effects below guard on a request key held in a ref: StrictMode
  // (dev) runs each effect twice with identical deps, which would fire
  // GET /places/:id and GET /places/:id/shares twice per place selection.
  // The refs survive the double-invoke, so the second identical run skips.
  // Each key includes every dep that should trigger a refetch.
  const sharesFetchKeyRef = useRef<string | null>(null);
  const detailFetchKeyRef = useRef<string | null>(null);

  // Owner-only "shared with" list. Refetches when the share dialog closes so a
  // just-made share/unshare reflects immediately.
  // Not an owned place, no "shared with" line: emptied during render. (A late
  // response can't refill it: the fetch below drops one whose key moved on.)
  if ((!place || !isOwnedPlace) && placeShares.length > 0) setPlaceShares([]);
  useEffect(() => {
    if (!place || !isOwnedPlace) {
      sharesFetchKeyRef.current = null;
      return;
    }
    const fetchKey = `${place.id}:${showShareDialog}`;
    if (sharesFetchKeyRef.current === fetchKey) return;
    sharesFetchKeyRef.current = fetchKey;
    getPlaceShares(place.id)
      .then((shares) => {
        // Stale-response guard: a slower response for a place/dialog-state
        // the user has since navigated away from must not overwrite what's
        // now showing. The ref already moved on if this fetch is no longer current.
        if (sharesFetchKeyRef.current !== fetchKey) return;
        setPlaceShares(shares);
      })
      // Best-effort: this line is informational; on failure just omit it.
      .catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place?.id, isOwnedPlace, showShareDialog]);

  // Another place shows its trips loading, and no place empties them, during
  // render; the effect below fetches.
  const placeId = place?.id ?? null;
  const [detailFor, setDetailFor] = useState<string | null>(null);
  if (placeId !== detailFor) {
    setDetailFor(placeId);
    if (placeId === null) {
      setTripLogs([]);
      setPlaceMedia([]);
    } else {
      setLoadingTrips(true);
    }
  }
  useEffect(() => {
    if (!place) {
      detailFetchKeyRef.current = null;
      return;
    }
    if (detailFetchKeyRef.current === place.id) return;
    detailFetchKeyRef.current = place.id;
    const requestedId = place.id;
    // One fetch yields place-level media plus (for owners) the trip logs.
    getPlaceDetail(requestedId)
      .then((detail) => {
        // Stale-response guard: a slower place-A response landing after a
        // since-selected place-B's must not overwrite B's panel. The dedup
        // ref has already moved to B by the time this resolves if that happened.
        if (detailFetchKeyRef.current !== requestedId) return;
        setTripLogs(detail.tripLogs ?? []);
        setPlaceMedia(detail.media);
      })
      .catch((err) => {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't load place details.`));
      })
      .finally(() => {
        if (detailFetchKeyRef.current === requestedId) setLoadingTrips(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place?.id, toast]);

  // A route file that comes off the place leaves the map with it.
  useEffect(() => {
    if (placeId && !loadingTrips)
      routeFile?.keepOnly(
        placeId,
        placeMedia.map((m) => m.id),
      );
  }, [placeId, loadingTrips, placeMedia]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!place) {
    return (
      <div className={classes.root}>
        <Hero title={t`Place`} onBack={onBack} backLabel={backLabel} />
        <div className={classes.body}>
          <EmptyState
            icon="map"
            title={t`No place selected`}
            body={t`Pick one from Places, or press a pin on the map.`}
          />
        </div>
      </div>
    );
  }

  // The place is definitely there from here down; keep a narrowed binding so
  // the callbacks below don't each have to re-check it.
  const current = place;

  // NO `mediaLeftBehind`: whether photos come is the account's remembered
  // preference and this app has no switch for it, so the confirm promises
  // nothing about them and `handleCopyPlace` reports what actually happened.
  const copyAndRemoveCopy = copyAndRemoveConfirm({
    kindLabel: "place",
    itemName: current.name,
    ownerName: ownerUsername(friends, current.ownerId),
  });
  const deleteCopy = placeDeleteConfirm(
    { name: current.name },
    loadingTrips ? undefined : tripLogs.length,
  );
  const removeCopy = removeShareConfirm({
    kindLabel: "place",
    itemName: current.name,
    ownerName: ownerUsername(friends, current.ownerId),
  });

  // Owner-only "shared with" line: list up to 3 names, else 2 + "N more" link.
  const sharedNames = placeShares.map((s) => s.sharedWith.username);
  const sharedWithNode =
    isOwnedPlace && sharedNames.length > 0 ? (
      sharedNames.length <= 3 ? (
        joinWithAnd(sharedNames)
      ) : (
        <Rich
          parts={rich`${sharedNames[0]}, ${sharedNames[1]}, and <button>${t`${sharedNames.length - 2} more`}</button>`}
          tags={{
            button: (text) => (
              <button
                type="button"
                className={classes.sharedMoreLink}
                onClick={() => setShowShareDialog(true)}
              >
                {text}
              </button>
            ),
          }}
        />
      )
    ) : null;

  async function handleDelete() {
    setDeleting(true);
    try {
      await deletePlace(current.id);
      setShowDeleteConfirm(false);
      setDeleting(false);
      setSelectedPlaceID(null);
      onRefetch();
      onQuotaChanged();
      toast.done(placeDeleteDone(1));
      // Return to the places list — the detail panel has nothing to show now.
      onAfterDelete();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't delete place. Try again.`));
      setDeleting(false);
    }
  }

  /** The sharer, where the friends list still has them. */
  const sharerName = ownerUsername(friends, current.ownerId);

  async function handleBlockOwner() {
    setBlocking(true);
    try {
      await blockUser(current.ownerId);
      setConfirmBlock(false);
      // Everything they shared is gone, this place with it.
      onRefetchShared();
      onRefetchFriends();
      onRefetchNotifications();
      setSelectedPlaceID(null);
      onAfterDelete();
      toast.done(blockedMessage(sharerName));
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, BLOCK.failed));
    } finally {
      setBlocking(false);
    }
  }

  async function handleRemoveShare() {
    setRemoving(true);
    try {
      await unsharePlaceWith(current.id, "me");
      setConfirmRemove(false);
      onRefetchShared();
      setSelectedPlaceID(null);
      onAfterDelete();
      toast.done(t`Removed.`);
    } catch (err) {
      console.error(err);
      toast.error(
        messageFromError(err, t`Couldn't remove that place. Try again.`),
      );
    } finally {
      setRemoving(false);
    }
  }

  /**
   * Copy, and optionally drop the share once the copy has landed.
   *
   * THE ORDER IS THE DESIGN, and it is the same one Logjam GPS follows: a copy
   * that fails takes its remove with it, so nothing is given up that was not
   * saved first. Never the other way round, and never "remove anyway".
   *
   * The media report comes back on the response rather than being predicted in
   * the confirm. Whether photos come is the account's remembered
   * `copyPlaceMedia` (Settings › Privacy and security), so the honest thing is
   * to promise nothing beforehand and say what happened after.
   */
  async function handleCopyPlace(andRemove: boolean) {
    setCopying(true);
    try {
      const copied = await copyPlace(current.id);
      const skipped = copied.mediaSkipped ?? 0;
      if (andRemove) {
        await unsharePlaceWith(current.id, "me");
        onRefetchShared();
        setSelectedPlaceID(null);
      }
      if (skipped > 0) {
        toast.error(
          copied.mediaOutOfSpace
            ? plural(
                skipped,
                "Copied, but your storage is full — # photo or file weren't copied.",
                "Copied, but your storage is full — # photos and files weren't copied.",
              )
            : plural(
                skipped,
                "Copied, but # photo or file couldn't be copied.",
                "Copied, but # photos and files couldn't be copied.",
              ),
        );
      } else {
        toast.done(
          andRemove ? t`Copied, and the shared one removed.` : t`Copied.`,
        );
      }
      onRefetch();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't copy place. Try again.`));
    } finally {
      setCopying(false);
      setConfirmCopyAndRemove(false);
    }
  }

  // Re-pull place-level media after the edit dialog uploads/deletes, so the
  // slideshow + track row reflect changes without waiting for a Save.
  function reloadPlaceMedia() {
    const requestedId = current.id;
    getPlaceDetail(requestedId)
      .then((detail) => {
        // Stale-response guard: don't apply a response for a place the user has since left.
        if (detailFetchKeyRef.current !== requestedId) return;
        setPlaceMedia(detail.media);
      })
      .catch((err) => {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't refresh media.`));
      });
    onQuotaChanged();
    onWaysChanged();
  }

  function refreshTripLogs(saved?: TTripLog) {
    getTripLogs(current.id)
      .then(setTripLogs)
      .catch((err) => {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't refresh trips.`));
      });
    // Also refresh the global Trip Logs list/search (separate query).
    onRefetchTripLogs(saved);
  }

  async function handleDeleteFile() {
    if (!fileToDelete) return;
    setDeletingFile(true);
    try {
      await deleteMedia(fileToDelete.id);
      setPlaceMedia((prev) => prev.filter((m) => m.id !== fileToDelete.id));
      setFileToDelete(null);
      onQuotaChanged();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't delete file. Try again.`));
    } finally {
      setDeletingFile(false);
    }
  }

  const busy = copying || deleting || removing;

  // The API takes the WHOLE list of links on a place PATCH.
  async function writeLinks(ids: string[], done: string, failed: string) {
    try {
      await updatePlace(current.id, { linkedPlaceIds: ids });
      toast.done(done);
      onRefetch();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, failed));
    }
  }

  async function setGauge(gaugeId: string | null) {
    try {
      await updatePlace(current.id, { gaugeId });
      onRefetch();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, PLACE_PAGE.copy.gaugeSaveFailed));
    }
  }

  // Exhaustive by type: every verb the contract gives Logjam Web has a runner.
  const verbRunners: Record<WebPlaceVerbId, () => void> = {
    open: () => {}, // A row's verb; this page is what it opens.
    show: () =>
      showOnMap?.({
        kind: "place",
        latitude: current.latitude,
        longitude: current.longitude,
      }),
    edit: () => setShowEdit(true),
    logTrip: () => {
      setEditingTripLog(undefined);
      setShowTripLogDialog(true);
    },
    makeTopo: () => onMakeMap(current, "topo"),
    makeGeoPdf: () => onMakeMap(current, "geopdf"),
    exportPlace: () => onExportPlace(current.id),
    share: () => setShowShareDialog(true),
    copy: () => void handleCopyPlace(false),
    copyAndRemove: () => setConfirmCopyAndRemove(true),
    remove: () => setConfirmRemove(true),
    delete: () => setShowDeleteConfirm(true),
    report: () =>
      setReporting({
        userId: current.ownerId,
        username: sharerName,
        item: { type: "place", id: current.id },
      }),
    blockOwner: () => setConfirmBlock(true),
  };

  const sharpenOff = sharpenUnavailable(sharpenFor(placesBounds([current])));
  const entries = placeVerbEntries(
    "page",
    isOwnedPlace,
    (id) => verbRunners[id](),
    busy,
    sharpenOff ? { makeTopo: sharpenOff } : {},
    showOnMap != null,
  );

  const visualMedia = placeMedia.filter(
    (m) => mediaCategory(m.mediaType) !== "track",
  );

  const copy = PLACE_PAGE.copy;
  const sources = placeSources(current.fieldValues);
  const placeStatusKey = isOwnedPlace
    ? loadingTrips
      ? null
      : placeStatus({ syncRole: "owner" }, tripLogs.length)
    : placeStatus({ syncRole: "shared" }, 0);
  const grade = formatCanyonGrade(current.fieldValues);
  const isShared = placeShares.length > 0;
  const gaugeFeed = gaugeFeedAt(current.longitude, current.latitude);
  const primaryVerbs = placeVerbs(
    "web",
    "page",
    isOwnedPlace,
    showOnMap != null,
  ).filter((verb) =>
    (PLACE_PAGE_PRIMARY_VERBS as readonly string[]).includes(verb.id),
  );

  // Exhaustive by type: a section the contract names and this page does not
  // draw, or the reverse, fails `tsc` (`PLACE_PAGE`, shared/src/contracts).
  // The Route section and its Add a way dialog, for the page and for the edit
  // dialog alike. The dialog is drawn apart from the section so its owner can
  // step aside for it: one modal at a time.
  const routeSlot = (
    { leaveBlockedReason, addingWay, setAddingWay }: RouteSlotContext,
    draw: () => void,
    onShowFile?: (file: MediaItem) => void,
  ): RouteSlot => ({
    section: (
      <PlaceRouteSection
        place={current}
        owned={isOwnedPlace}
        shared={isShared}
        routes={routes}
        media={placeMedia}
        onFocusBounds={onFocusBounds}
        onShowFile={onShowFile}
        onOpenRoute={onOpenRoute}
        onRoutesChanged={onRoutesChanged}
        onReloadMedia={reloadPlaceMedia}
        onDeleteFile={setFileToDelete}
        onAddWay={() => setAddingWay(true)}
        leaveBlockedReason={leaveBlockedReason}
      />
    ),
    dialog: isOwnedPlace ? (
      <AddWayDialog
        open={addingWay}
        placeId={current.id}
        placeName={current.name}
        routes={routes}
        currentUserId={currentUserId}
        media={placeMedia}
        onClose={() => setAddingWay(false)}
        onDrawRoute={draw}
        drawBlockedReason={leaveBlockedReason}
        onFilled={() => {
          reloadPlaceMedia();
          onRoutesChanged();
          onQuotaChanged();
        }}
      />
    ) : null,
  });
  const pageRoute = routeSlot(
    { addingWay, setAddingWay },
    () => onDrawRoute(current.id),
    routeFile ? (file) => routeFile.draw(current.id, file) : undefined,
  );

  const sections: Record<
    SectionKeysOn<typeof PLACE_PAGE, "web">,
    () => ReactNode
  > = {
    hero: () => (
      <div className={classes.section}>
        {/* WHAT IT IS, in the type's own tile (its hue is a fill, never a
            glyph on the page: shared/DESIGN.md §7), then where it stands: a
            fact, not a field, so a line and pills rather than a row in a
            table. */}
        <p className={classes.identity}>
          <IconTile
            icon={TypeGlyph}
            hue={placeType?.color ?? "var(--color-accent)"}
          />
          {placeType?.name ?? t`Unknown type`}
        </p>
        <div className={classes.pills}>
          {grade ? <StatusPill label={grade} tone="outline" /> : null}
          {placeStatusKey ? (
            <StatusPill
              label={placeStatusLabel(
                placeStatusKey,
                tripLogs.length,
                ownerUsername(friends, current.ownerId),
              )}
              tone={placeStatusKey === "done" ? "accent" : "outline"}
            />
          ) : null}
        </div>
        {current.altNames.length > 0 && (
          <p className={classes.meta}>
            {copy.alsoKnownAs} {current.altNames.join(", ")}
          </p>
        )}
      </div>
    ),

    verbs: () =>
      primaryVerbs.length > 0 ? (
        <div className={classes.verbs}>
          {primaryVerbs.map((verb, index) => (
            <Button
              key={verb.id}
              variant={index === primaryVerbs.length - 1 ? "filled" : "outline"}
              icon={verb.icon}
              disabled={busy}
              disabledReason={t`Working…`}
              onClick={() => verbRunners[verb.id]()}
            >
              {verb.label}
            </Button>
          ))}
        </div>
      ) : null,

    // WHERE IT IS, as the thing people actually do with it: copy the
    // coordinates or the grid reference into whatever they navigate with.
    position: () => (
      <section className={classes.section}>
        <SectionHeader title={copy.position} />
        <StatGrid stats={positionFacts(current).map(factStat)} />
      </section>
    ),

    // Asks Open-Meteo for the 0.1° cell round the place and nothing more
    // (ADR 0038), and only on this press.
    weather: () => (
      <section className={classes.section}>
        <SectionHeader title={WEATHER.title} />
        <PlaceWeather
          key={`${current.id}:${current.latitude},${current.longitude},${current.elevation ?? ""}`}
          point={current}
          elevationM={current.elevation ?? null}
        />
      </section>
    ),

    // A sharee sees the owner's pick, read-only, and nothing when none is set.
    // Only where the place's region has a gauge feed.
    gauge: () =>
      gaugeFeed !== null && (current.gaugeId || isOwnedPlace) ? (
        <section className={classes.section}>
          <SectionHeader
            title={placeSectionTitle("gauge", copy.gauge, {
              owned: isOwnedPlace,
              shared: isShared,
              filled: Boolean(current.gaugeId),
            })}
          />
          <PlaceGauge
            feed={gaugeFeed}
            latitude={current.latitude}
            longitude={current.longitude}
            gaugeId={current.gaugeId}
            owned={isOwnedPlace}
            tripDates={tripLogs.map((t) => t.date)}
            onChange={(id) => void setGauge(id)}
          />
        </section>
      ) : null,

    attributes: () =>
      attributes.length > 0 ? (
        <section className={classes.section}>
          <SectionHeader
            title={placeSectionTitle(
              "attributes",
              placeAttributesTitle(placeType?.name ?? null),
              { owned: isOwnedPlace, shared: isShared, filled: true },
            )}
          />
          <dl className={classes.table}>
            {attributes.map(({ key, label, text }) => (
              <div key={key} className={classes.tableRow}>
                <dt>{label}</dt>
                <dd className={classes.figure}>{text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null,

    // PARKED VALUES (api/src/__tests__/placeCopy.test.ts). Named for the CONDITION: a type change strands
    // what the new type has no field for, and a copy carries values keyed by
    // the sender's fields. Owner-only, and structurally so: the server never
    // sends `foreignFields` on a row a sharee can reach.
    doesntFit: () =>
      foreignFields.length > 0 ? (
        <section className={classes.section}>
          <SectionHeader title={copy.doesntFit} count={foreignFields.length} />
          <p className={classes.muted}>
            {current.forkedFromId
              ? copy.doesntFitCopied
              : copy.doesntFitTypeChange}
          </p>
          {/* A CARD PER ROW: every row here is a decision, and the three verbs
              live in the dialog it opens. */}
          {foreignFields.map((item) => (
            <Row
              key={item.key}
              leading={<IconTile icon="help" hue="var(--color-accent)" />}
              title={item.label}
              subtitle={foreignValueText(item)}
              trailing={<Icon idea="disclosure" size={18} aria-hidden />}
              onOpen={() => setForeignKey(item.key)}
            />
          ))}
        </section>
      ) : null,

    notes: () => {
      const hasNotes = Boolean(current.notes && current.notes.trim());
      return (
        <section className={classes.section}>
          <SectionHeader
            title={placeSectionTitle("notes", copy.notes, {
              owned: isOwnedPlace,
              shared: isShared,
              filled: hasNotes,
            })}
          />
          {hasNotes ? (
            <NoteBody notes={current.notes ?? ""} />
          ) : (
            <p className={classes.muted}>{copy.notesEmpty}</p>
          )}
        </section>
      );
    },

    sources: () =>
      sources.length > 0 ? (
        <section className={classes.section}>
          <SectionHeader
            title={placeSectionTitle("sources", copy.sources, {
              owned: isOwnedPlace,
              shared: isShared,
              filled: true,
            })}
            count={sources.length}
          />
          <SourceRows sources={sources} />
        </section>
      ) : null,

    photos: () => (
      <section className={classes.section}>
        <SectionHeader
          title={placeSectionTitle("photos", copy.photos, {
            owned: isOwnedPlace,
            shared: isShared,
            filled: visualMedia.length > 0,
          })}
          count={visualMedia.length > 0 ? visualMedia.length : undefined}
        />
        {visualMedia.length > 0 ? (
          <PlaceSlideshow
            media={visualMedia}
            onDelete={isOwnedPlace ? setFileToDelete : undefined}
          />
        ) : (
          <p className={classes.muted}>{copy.photosEmpty}</p>
        )}
        {isOwnedPlace && (
          <MediaUpload
            category="visual"
            linkedType="place"
            linkedId={current.id}
            onUploaded={(item) => {
              setPlaceMedia((prev) => [...prev, item]);
              onQuotaChanged();
            }}
          />
        )}
      </section>
    ),

    // One route per place (the API enforces it).
    route: () => pageRoute.section,

    points: () =>
      isOwnedPlace || (current.points?.length ?? 0) > 0 ? (
        <PlacePointsSection
          key={current.id}
          place={current}
          title={placeSectionTitle("points", copy.points, {
            owned: isOwnedPlace,
            shared: isShared,
            filled: (current.points?.length ?? 0) > 0,
          })}
          hue={placeType?.color ?? "var(--color-accent)"}
          onShow={({ latitude, longitude }) =>
            showOnMap
              ? showOnMap({ kind: "place", latitude, longitude })
              : onFocusPoint(latitude, longitude)
          }
          focusId={
            pointFocus?.placeId === current.id ? pointFocus.pointId : null
          }
          onFocused={onPointFocused}
          editing={
            isOwnedPlace
              ? {
                  onSaved: onRefetch,
                  onPickCoords,
                  pickingCoords,
                  onCancelPickCoords,
                  mapView: mapView ?? null,
                }
              : undefined
          }
        />
      ) : null,

    // NAVIGATIONAL ONLY: a link grants no visibility (ADR 0019;
    // api/src/__tests__/placeLinks.test.ts), so this is the owner's own filing
    // and a recipient is sent no links at all.
    linkedPlaces: () => (
      <section className={classes.section}>
        <SectionHeader
          title={copy.linkedPlaces}
          count={linkedPlaces.length > 0 ? linkedPlaces.length : undefined}
        />
        {linkedPlaces.length === 0 ? (
          <p className={classes.muted}>{copy.linkedPlacesEmpty}</p>
        ) : (
          linkedPlaces.map((linked) => {
            const linkedType = placeTypes.find(
              (type) => type.id === linked.placeTypeId,
            );
            return (
              <Row
                key={linked.id}
                leading={
                  <IconTile
                    icon={placeTypeLucideIcon(linkedType?.iconKey ?? "map-pin")}
                    hue={linkedType?.color ?? "var(--color-accent)"}
                  />
                }
                title={linked.name}
                onOpen={() => setSelectedPlaceID(linked.id)}
                trailing={
                  <Menu
                    label={t`Options for ${linked.name}`}
                    title={linked.name}
                    placement="bottom-end"
                    entries={[
                      {
                        id: "unlink",
                        label: copy.unlinkFromPlace,
                        icon: "unlink",
                        onSelect: () =>
                          void writeLinks(
                            linkedPlaces
                              .filter((row) => row.id !== linked.id)
                              .map((row) => row.id),
                            copy.unlinked,
                            copy.unlinkFailed,
                          ),
                      },
                    ]}
                    trigger={(props) => (
                      <IconButton
                        {...props}
                        icon="overflow"
                        label={t`Options for ${linked.name}`}
                      />
                    )}
                  />
                }
              />
            );
          })
        )}
        <PlacePicker
          label={copy.linkAPlace}
          places={places.filter(
            (row) =>
              row.id !== current.id &&
              !linkedPlaces.some((l) => l.id === row.id),
          )}
          onSelect={(picked) =>
            void writeLinks(
              [...linkedPlaces.map((row) => row.id), picked.id],
              placeLinkedToast(picked.name),
              copy.linkFailed,
            )
          }
        />
        <p className={classes.muted}>{copy.linkAPlaceHint}</p>
      </section>
    ),

    trips: () => (
      <section className={classes.section}>
        <SectionHeader
          title={copy.trips}
          count={tripLogs.length > 0 ? tripLogs.length : undefined}
        />
        {loadingTrips ? (
          <p className={classes.muted} role="status">{t`Loading trips…`}</p>
        ) : tripLogs.length === 0 ? (
          <p className={classes.muted}>
            {isOwnedPlace ? copy.tripsEmpty : copy.tripsShared}
          </p>
        ) : (
          tripLogs.map((trip) => (
            <Row
              key={trip.id}
              leading={
                <IconTile
                  icon={tripTypeLook(primaryTripType(trip.types)).icon}
                  hue={tripTypeLook(primaryTripType(trip.types)).hue}
                />
              }
              title={formatTripDates(trip, formatDateKey)}
              subtitle={trip.notes ?? undefined}
              onOpen={() => onOpenTrip(trip.id)}
            />
          ))
        )}
      </section>
    ),

    sharedWith: () => (
      <section className={classes.section}>
        <SectionHeader
          title={copy.sharedWith}
          count={sharedNames.length > 0 ? sharedNames.length : undefined}
        />
        <p className={sharedNames.length > 0 ? classes.notes : classes.muted}>
          {sharedWithNode ?? copy.sharedWithEmpty}
        </p>
        <Row
          leading={<IconTile icon="shareFriend" hue="var(--color-accent)" />}
          title={copy.shareWithFriend}
          onOpen={() => setShowShareDialog(true)}
        />
      </section>
    ),
  };
  const sectionKeys = contractSectionsFor(PLACE_PAGE, "web", isOwnedPlace);

  return (
    <>
      <RunVerbRequest
        request={verbRequest}
        run={(id) => verbRunners[id]()}
        onConsumed={onVerbRequestConsumed}
      />
      <div className={classes.root}>
        <Hero
          title={current.name}
          onBack={onBack}
          backLabel={backLabel}
          actions={
            <>
              <Menu
                label={t`Actions for ${current.name}`}
                title={current.name}
                placement="bottom-end"
                entries={entries}
                trigger={(props) => (
                  <IconButton
                    {...props}
                    icon="overflow"
                    label={t`Actions for ${current.name}`}
                  />
                )}
              />
            </>
          }
        />

        <div className={classes.body}>
          {sectionKeys.map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
        </div>
      </div>

      {pageRoute.dialog}

      <PlaceDialog
        place={current}
        open={showEdit && !pickingCoords}
        onClose={() => setShowEdit(false)}
        onSaved={onRefetch}
        onPickCoords={onPickCoords}
        onCancelPickCoords={onCancelPickCoords}
        customFieldDefs={placeCustomFieldDefs}
        onCustomFieldDefsChange={onPlaceCustomFieldDefsChange}
        placeTypes={placeTypes}
        onMediaChanged={reloadPlaceMedia}
        // The pen and the way's own page take the panel, and the dialog with
        // it: the slot says so while the form holds anything to lose.
        routeSlot={(ctx) =>
          routeSlot(ctx, () => {
            setShowEdit(false);
            onDrawRoute(current.id);
          })
        }
      />

      {/* The three actions on one parked value, as Logjam GPS's sheet: the
          title says what the dialog is for, and the value is shown as the
          same label/value row it was clicked from. */}
      <Dialog
        open={foreignItem !== null && !confirmDiscard}
        title={t`What should this become?`}
        onClose={() => setForeignKey(null)}
        dismissible={!foreignFieldBusy}
      >
        {foreignItem && (
          <div className={classes.foreignActions}>
            <dl className={classes.table}>
              <div className={classes.tableRow}>
                <dt>{foreignItem.label}</dt>
                <dd className={classes.figure}>
                  {foreignValueText(foreignItem)}
                </dd>
              </div>
            </dl>
            {/* HIDDEN on a built-in key: the system definition already owns
                it and the API answers 409, so it is not an action that is
                unavailable, it is one that does not exist for this value. */}
            {!isReservedFieldKey(foreignItem.key) && (
              <Row
                leading={<IconTile icon="add" hue="var(--color-accent)" />}
                title={t`Create a new attribute for this place type`}
                onOpen={() => runForeignFieldAction("adopt")}
                disabled={foreignFieldBusy}
              />
            )}
            <Row
              leading={<IconTile icon="notes" hue="var(--color-accent)" />}
              title={t`Add to notes as text`}
              onOpen={() => runForeignFieldAction("notes")}
              disabled={foreignFieldBusy}
            />
            <Row
              leading={<IconTile icon="delete" hue="var(--color-accent)" />}
              title={t`Discard`}
              onOpen={() => setConfirmDiscard(true)}
              disabled={foreignFieldBusy}
            />
          </div>
        )}
      </Dialog>

      {/* The only one of the three that LOSES something, so it asks first. */}
      <ConfirmDialog
        open={foreignItem !== null && confirmDiscard}
        copy={
          foreignItem && {
            confirmTitle: t`Discard "${foreignItem.label}"?`,
            confirmBody: t`The value is removed from this place. This can't be undone.`,
            confirmLabel: t`Discard`,
            tone: "destructive",
          }
        }
        busy={foreignFieldBusy}
        onConfirm={() => runForeignFieldAction("discard")}
        onClose={() => setConfirmDiscard(false)}
      />

      <ConfirmDialog
        open={fileToDelete != null}
        copy={
          fileToDelete &&
          deleteFileConfirm(
            fileToDelete.filename,
            // Photos ask through here too; a track here is the route.
            mediaCategory(fileToDelete.mediaType) === "track"
              ? current.name
              : undefined,
          )
        }
        busy={deletingFile}
        onConfirm={handleDeleteFile}
        onClose={() => setFileToDelete(null)}
      />

      {isOwnedPlace && (
        <ShareDialog
          title={t`Share ${current.name}`}
          kind="place"
          friends={friends}
          open={showShareDialog}
          onClose={() => setShowShareDialog(false)}
          listShares={() => getPlaceShares(current.id)}
          share={(userId) => sharePlaceWith(current.id, userId)}
          unshare={(userId) => unsharePlaceWith(current.id, userId)}
        />
      )}

      <ConfirmDialog
        open={confirmCopyAndRemove}
        copy={{
          confirmTitle: copyAndRemoveCopy.title,
          confirmBody: copyAndRemoveCopy.body,
          confirmLabel: t`Save a copy and remove`,
          tone: "filled",
        }}
        busy={copying}
        onConfirm={() => handleCopyPlace(true)}
        onClose={() => setConfirmCopyAndRemove(false)}
      />

      {/* The one promise every surface makes about dropping a share —
          `removeShareConfirm`, not this page's own wording. */}
      <ConfirmDialog
        open={confirmRemove}
        copy={{
          confirmTitle: removeCopy.title,
          confirmBody: removeCopy.body,
          confirmLabel: t`Remove`,
          tone: "filled",
        }}
        busy={removing}
        onConfirm={handleRemoveShare}
        onClose={() => setConfirmRemove(false)}
      />

      <ReportDialog target={reporting} onClose={() => setReporting(null)} />
      <ConfirmDialog
        open={confirmBlock}
        copy={blockConfirm(sharerName)}
        busy={blocking}
        onConfirm={handleBlockOwner}
        onClose={() => setConfirmBlock(false)}
      />

      <ConfirmDialog
        open={showDeleteConfirm}
        copy={deleteCopy}
        busy={deleting}
        onConfirm={handleDelete}
        onClose={() => setShowDeleteConfirm(false)}
      />

      <TripLogDialog
        open={showTripLogDialog && !pickingCoords}
        onClose={() => {
          setShowTripLogDialog(false);
          setEditingTripLog(undefined);
        }}
        onSaved={(saved) => {
          setShowTripLogDialog(false);
          setEditingTripLog(undefined);
          refreshTripLogs(saved);
        }}
        places={places}
        defaultPlaceId={current.id}
        tripLog={editingTripLog}
        customFieldDefs={customFieldDefs}
        onCustomFieldDefsChange={onCustomFieldDefsChange}
        existingTripTypes={existingTripTypes}
        mapView={mapView}
      />
    </>
  );
}

export default PlaceDetailPanel;
