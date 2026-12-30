// Saved tab — on-device map asset MANAGEMENT: downloaded regions/LiDAR topo
// overlays, GeoPDF + vector-file imports, recorded tracks. Split out of the
// Map screen's "Map layers" sheet (which keeps only viewport-bound actions and
// per-asset visibility toggles) — see MapScreen.tsx's header comment for the
// full display/management split.
//
// LAYOUT (the reference implementation of mobile/DESIGN.md):
//   Hero — storage headline + a Meter breaking it down by asset
//     kind. One "Add" affordance opens the acquisition sheet, so the screen
//     body is purely what is already here.
//   Filter rail — categories with tallies; "All" is a flat size-descending
//     list of everything on device, which is what "reclaim space" wants. A
//     name search sits under it on every tab (hidden when the tab is empty),
//     plus a tag rail on the waypoint tab only.
//   Rows — one Row per asset with its kind's hue + glyph, and an overflow
//     sheet carrying the three things you can do to any asset: show it on the
//     map, rename it, delete it. Press and hold one to start a multi-select;
//     the contextual bar then takes ONLY the segmented control's slot — the
//     search field stays put, disabled — and offers the group verbs (select
//     all, delete).
// Not-yet-downloaded topo overlays are the one non-on-device list: they live
// under the LiDAR Topos filter below the saved ones, never in "All". Region
// downloads in flight or unfinished are partly on device, so they show under
// both Regions and All.
//
// This screen mounts the same registry/hooks MapScreen does
// (useMapArtifacts, useGeoPdfImports, useVectorImports, useTracks); each
// mutation here notifies through the shared listeners those hooks subscribe
// to, so a Map screen kept mounted in the background stays in sync (the one
// exception — topo-overlay "enabled" visibility — is a plain persisted flag
// with no change listener; MapScreen re-reads it on focus to cover the gap,
// see the comment on its `enabledOverlays` effect).
//
// PRIVACY: nothing here renders coordinates or bboxes — rows show generic
// labels ("Offline map"), user-supplied names (renames, GeoPDF/track
// titles, topo job names), and sizes/dates only. "Show on map" passes a bbox
// through navigation params to MapScreen's camera; in memory only, never
// logged, never persisted.
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import { useFocusEffect } from "@react-navigation/native";
import * as FileSystem from "expo-file-system/legacy";

import {
  abandonConfirm,
  BASEMAP_CATALOG,
  NSW_STYLE,
  SHARPENED_SOURCE_PREFIX,
  TOPO_LAYERS,
  formatDistanceM,
  recordedFileLabel,
  recordedLabel,
  mediaDisplayName,
  routeLengthM,
  messageFromError,
  removeShareConfirm,
  importFailureMessage,
  WAY_IMPORT,
  WAY_KIND_WORDS,
  wayVerbIcon,
  wayVerbLabel,
  type IconIdea,
  type SharableEntityType,
  type SharePromiseKind,
  lidarJobSharePromise,
  type TopoLayerFormat,
  type TopoLayerName,
  TRACK_COLORS,
  trackColorName,
  MAP_TERRAIN,
  type ToastAction,
  formatDayMonth,
  localDay,
  plural,
  t,
  routesAdded,
} from "@logjam/shared";

import { apiFetch } from "../api/apiFetch";
import {
  savedOverlayKey,
  CATEGORY_SYNCS,
  savedRegionKey,
  type SavedCategory,
} from "./savedKeys";
import { shareMark, sharedWithLabel } from "./shareMark";
import { formatBytes } from "../format";
import { useApiQuery } from "../api/queries";
import {
  useMirrorIncomingShareOwners,
  useMirrorLoggedTrackIds,
  useMirrorPlaces,
  useMirrorRoutes,
  usePendingCreateIds,
  usePendingSyncCount,
} from "../sync/useSyncQueries";
import {
  radius,
  spacing,
  makeStyles,
  useTheme,
  useHues,
  opacity,
  muted,
} from "../theme";
import {
  BottomSheet,
  Button,
  Meter,
  CollapsingHeader,
  CollapsingHero,
  ColourField,
  HeroScrollView,
  compactHeroTitle,
  Hero,
  IconButton,
  RenameForm,
  Row,
  SectionHeader,
  ChipRail,
  SelectionBar,
  SelectionMark,
  StatusPill,
  SyncStatusPills,
  SearchField,
  Toast,
  type MeterSegment,
  type ChipOption,
  type ToastMessage,
  Icon,
  EmptyState,
  confirm,
  useHeroCollapse,
} from "../ui";
import {
  GEOPDF_ERRORS,
  importGeoPdfFromPicker,
  resumeGeoPdfImport,
} from "../geopdf/importPipeline";
import {
  CANCELLABLE_PHASES,
  GEOPDF_PHASE_LABEL,
  cancelGeoPdfImportRun,
  runGeoPdfImport,
  useGeoPdfImportRun,
} from "../geopdf/importRunner";
import { useGeoPdfImports } from "../geopdf/useGeoPdfImports";
import { geoPdfRunSubtitle, showsGeoPdfRunCard } from "./geoPdfRunCard";
import { useImportFlow } from "../imports/useImportFlow";
import type { ImportResult } from "../imports/saveImport";
import type { VectorImport } from "../imports/importsDb";
import { useVectorImports } from "../imports/useVectorImports";
import { useAccountState } from "../auth/AccountStateContext";
import {
  capabilityRowProps,
  capabilityStatus,
  unavailableReasonText,
} from "../auth/capabilities";
import { useConnectivity } from "../map/connectivity";
import {
  outOfDateSave,
  type BasemapId,
  type MapArtifact,
} from "../map/sourceResolver";
import {
  mergeSavedOverlayJobs,
  type CompletedOverlaysResponse,
} from "../map/topoOverlays";
import { downloadTopoOverlay } from "../offline/overlayDownloads";
import {
  deleteDownloadedArtifact,
  dropKeptWeatherWithoutAreas,
} from "../offline/regionDownloads";
import { renameArtifact } from "../offline/registryDb";
import { canUpdateRegion, startRegionUpdate } from "../offline/regionUpdate";
import { dropRetiredSaves, needsBaseMap } from "../offline/retiredSaves";
import { archiveLabel } from "../offline/regionTilePlanning";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import {
  cardDates,
  groupArtifacts,
  isBundledRegionMember,
  isRegionArtifact,
  overlayJobId,
  regionGroupKey,
  savedAreaGroups,
} from "../offline/artifactGroups";
import {
  groupRegionJobs,
  isGroupBusy,
  regionGroupStatusLine,
  retryableJobs,
  updateProgressLine,
  type RegionDownloadGroup,
} from "../offline/regionDownloadGroups";
import {
  groupUnfinishedRegions,
  type UnfinishedRegionGroup,
} from "../offline/unfinishedRegionGroups";
import {
  deleteRegionFile,
  listUnfinishedRegions,
  type UnfinishedRegion,
} from "../offline/regionMbtiles";
import {
  resumeRegionDownload,
  enqueueRegionDownloads,
  renameRegionGroup,
  stopRegionGroup,
  useRegionDownloads,
} from "../offline/regionDownloadQueue";
import { RegionDownloadRow } from "../offline/RegionDownloadRow";
import { TrackOptionsSheet } from "../tracks/TrackOptionsSheet";
import { LogTripFromTrackSheet } from "../tracks/LogTripFromTrackSheet";
import { ImportOptionsSheet } from "../imports/ImportOptionsSheet";
import {
  deleteLabel,
  geoPdfActions,
  remoteTrackActions,
  trackActions,
  routeActions,
  vectorImportActions,
  type AssetActions,
} from "./assetActions";
import { removeSharedEntity } from "../sharing/removeShare";
import { useSharePanel, useShareRowProps } from "../sharing/SharePanel";
import { useStandaloneTrackMedia } from "../tracks/useRemoteTracks";
import { RecordingFileStats } from "../tracks/RecordingFileStats";
import { ExportUnsupportedError, savedMessage } from "../fileExport";
import { usePlacePicker } from "../places/usePlacePicker";
import { addRoutesToPlace } from "../places/placeRoutes";
import { BulkShareButton, BulkShareSheet } from "../sharing/BulkShareSheet";
import { useTracks } from "../tracks/useTracks";
import type { TripTrackSource } from "../tracks/tripTrackSource";
import { bboxOfFootprint, type Bbox } from "./bboxOfPoints";
import { bulkDeleteConfirmBody, bulkDeleteCounts } from "./bulkDeleteConfirm";
import { RouteOptionsSheet } from "../routes/RouteOptionsSheet";

function getCompletedOverlays(): Promise<CompletedOverlaysResponse> {
  return apiFetch<CompletedOverlaysResponse>("/topo-jobs/completed-overlays");
}

function formatDay(iso: string): string {
  return formatDayMonth(localDay(new Date(iso)));
}

/** A basemap-region artifact's logicalKey IS the basemap it holds tiles for. */
function basemapName(logicalKey: string): string {
  return (
    BASEMAP_CATALOG.find((entry) => entry.id === logicalKey)?.name ?? t`Map`
  );
}

/** What one row of a region card is, listed under the ⋯ sheet. */
function regionMemberName(artifact: MapArtifact): string {
  // A sharpened area's clip, labelled when saved (offline/sharpenedClips.ts).
  if (artifact.logicalKey.startsWith(SHARPENED_SOURCE_PREFIX))
    return artifact.label ?? t`Sharpened area`;
  if (artifact.kind === "surveys-region")
    return artifact.label ?? t`LiDAR survey outlines`;
  if (artifact.kind === "contours-region") return t`Contours`;
  if (artifact.kind === "slope-region") return t`Slope`;
  if (artifact.kind === "land-region") return MAP_TERRAIN.copy.land;
  if (artifact.kind === "fire-region") return MAP_TERRAIN.copy.fire;
  if (artifact.kind === "coverage-region") return MAP_TERRAIN.copy.coverage;
  if (artifact.kind !== "dem-region") return basemapName(artifact.logicalKey);
  return archiveLabel(artifact.logicalKey) ?? t`Elevation data`;
}

/** A topo-overlay artifact's logicalKey is `<jobId>/<layer>`. */
function topoLayerLabel(logicalKey: string): string {
  const layer = logicalKey.slice(logicalKey.indexOf("/") + 1);
  return TOPO_LAYERS.find((meta) => meta.name === layer)?.label ?? layer;
}

// --- Category model -------------------------------------------------------
// One entry per asset kind: the filter rail, the capacity meter and every
// row's glyph/hue all read from here, so a new asset kind is one addition.
/** Re-exported so the many uses below (and this file's importers) read the same
 *  as they always did; the SET itself lives in `savedKeys.ts`, which the inbox
 *  and the navigator also need and neither may import a screen. */
export type Category = SavedCategory;

/** Enough to turn a saved item's layer on when it is shown on the map. */
export type SavedItemReveal = {
  category: Category;
  /** The item's key: its id, or `region:<id>` / `overlay:<id>` for registry rows. */
  key: string;
};

// Whether a kind syncs is NOT declared here — it is `CATEGORY_SYNCS` in
// `savedKeys.ts`, which is RN-free and has a test pinning the split. This
// screen is where it is SAID (the hero line below, and the per-row pill); the
// rule itself is a fact about the product rather than about this screen.
const CATEGORY_META: Record<
  Category,
  {
    label: string;
    plural: string;
    icon: IconIdea;
  }
> = {
  region: { label: t`Offline map`, plural: t`Offline maps`, icon: "map" },
  overlay: {
    label: t`Sharpened area`,
    plural: t`Sharpened areas`,
    icon: "lidar",
  },
  geoPdf: { label: t`GeoPDF`, plural: t`GeoPDFs`, icon: "geoPdf" },
  // The three kinds of line are `WAY_KIND_WORDS`, shared with Logjam Web's Ways
  // page. Route stays a category of its own beside import: a route is editable
  // in place and an import is an opaque file, and a list that mixed them would
  // need to explain which rows can be edited.
  route: WAY_KIND_WORDS.route,
  import: WAY_KIND_WORDS.import,
  track: WAY_KIND_WORDS.track,
};

// Reading order for the filter rail, the capacity meter and the "add to this
// device" sheet, which all derive from it: the maps you stand on first
// (basemap, topo, paper sheet), then the things you place on them, then the
// files you bring in from elsewhere.
const CATEGORY_ORDER: Category[] = [
  "region",
  "overlay",
  "geoPdf",
  "track",
  "route",
  "import",
];

/** The name search's field label and its "nothing matches" copy. */
function searchCopy(filter: Category | "all"): {
  label: string;
  noMatch: string;
} {
  switch (filter) {
    case "all":
      return {
        label: t`Search everything`,
        noMatch: t`Nothing matches that`,
      };
    case "region":
      return {
        label: t`Search offline maps`,
        noMatch: t`No offline maps match that`,
      };
    case "overlay":
      return {
        label: t`Search sharpened areas`,
        noMatch: t`No sharpened areas match that`,
      };
    case "geoPdf":
      return {
        label: t`Search GeoPDFs`,
        noMatch: t`No GeoPDFs match that`,
      };
    case "track":
      return {
        label: t`Search tracks`,
        noMatch: t`No tracks match that`,
      };
    case "route":
      return {
        label: t`Search routes`,
        noMatch: t`No routes match that`,
      };
    case "import":
      return {
        label: t`Search imports`,
        noMatch: t`No imports match that`,
      };
  }
}

function savedFilterTitle(filter: Category | "all"): string {
  return filter === "all"
    ? t`Saved`
    : t`Saved · ${CATEGORY_META[filter].plural}`;
}

function renameTitle(category: Category): string {
  switch (category) {
    case "region":
      return t`Rename offline map`;
    case "overlay":
      return t`Rename sharpened area`;
    case "geoPdf":
      return t`Rename GeoPDF`;
    case "route":
      return t`Rename route`;
    case "import":
      return t`Rename import`;
    case "track":
      return t`Rename track`;
  }
}

/** A single on-device asset, flattened so one renderer covers every kind. */
type SavedItem = {
  key: string;
  category: Category;
  title: string;
  /** Absent where a subtitle would only restate the filter or the pill. */
  subtitle?: string;
  sizeBytes: number;
  pill?: { label: string; tone: "accent" | "outline" | "warning" | "muted" };
  /** The row's glyph in the warning colour: something is missing from it. */
  warn?: boolean;
  /**
   * People this OWNED row is shared with — rendered as a glyph beside the
   * backed-up cloud, never as a pill. See `shareMark.ts` for why the two share
   * facts are marked in two different registers.
   */
  sharedWithCount?: number;
  /**
   * This row has a copy in the user's account. Set centrally, never by a
   * builder — see the note where it is applied.
   */
  backedUp?: boolean;
  /** This row syncs, and its create has not reached the account yet. */
  waitingToSync?: boolean;
  /**
   * The id the OUTBOX would name for this row, when that is not `key`.
   *
   * Only a recorded track needs it: the row is keyed by the track, and its
   * account copy is a media row with an id of its own. `null` means the row has
   * no account copy at all (a recording whose backup has not been made yet), as
   * opposed to `undefined`, which means "the key is the id".
   */
  syncEntityId?: string | null;
  recorded?: AssetActions["recorded"];
  setColor?: AssetActions["setColor"];
  exports?: AssetActions["exports"];
  /** Recovery/primary inline action shown left of the overflow button. */
  inlineAction?: { icon: "refresh"; label: string; onPress: () => void };
  /** False when the asset has no geographic extent to fly to. */
  locatable: boolean;
  /**
   * Basemap to switch the map to when showing this asset. Set on a downloaded
   * REGION: a region is tiles for one basemap, and flying to it while a
   * different basemap is selected — the common case offline, since the map
   * keeps whatever the user last chose — lands them on a blank rectangle that
   * looks like the download failed.
   */
  focusBasemapId?: BasemapId;
  /** Resolved on tap — a track's extent needs its points read back. */
  resolveBbox: () => Promise<Bbox | null>;
  /** A saved area downloaded again over itself. `busy` while a run of this
   *  card is in the queue; `savedOn` is when its files were saved. */
  update?: {
    savedLabel: string;
    busy: boolean;
    run: () => Promise<string | null>;
    /** The card's run, while one is going or has stopped short. */
    running?: RegionDownloadGroup;
  };
  /** Persist a new display name. Absent on a shared route or waypoint, which
   *  is read-only — see `AssetActions.rename`. */
  rename?: (name: string) => Promise<unknown>;
  /**
   * The files behind ONE card. A region download writes one artifact per
   * basemap and a LiDAR topo job one per layer; the card is the thing the user
   * asked for, and this is what it is made of — listed in the ⋯ sheet with a
   * size each and a delete each, so a single basemap can go without losing the
   * area.
   */
  members?: {
    id: string;
    title: string;
    sizeBytes: number;
    /** Absent on a file the area brings itself (`isBundledRegionMember`). */
    delete?: () => Promise<unknown>;
  }[];
  /** Someone else owns it — see `AssetActions.sharedWithYou`. Drives the
   *  read-only hint, and is why the write verbs below are missing. */
  sharedWithYou?: true;
  /** Hand a DIRECT share back — see `AssetActions.removeShare`. The one verb a
   *  row someone else owns does get, and not a delete. */
  removeShare?: {
    confirmTitle: string;
    confirmBody: string;
    run: () => Promise<unknown>;
  };
  /** Absent on an asset this user may not delete — see `AssetActions.delete`.
   *  Such a row offers no Delete in its sheet and cannot be multi-selected,
   *  because deleting is the only thing a selection does. */
  delete?: {
    confirmTitle: string;
    confirmBody: string;
    synced: boolean;
    routeOf?: string;
    run: () => Promise<unknown>;
  };
  /** Present on an editable route — the map's draw tool reopens this id. */
  editableRouteId?: string;
  /** Present on an editable route: flip vertex order (direction is semantic). */
  reverse?: () => Promise<unknown>;
  /** Present on an OWNED, server-backed asset — see `AssetActions.share`. */
  share?: {
    entityType: SharableEntityType;
    entityId: string;
    /** What the share promises a friend, when the entity type alone can't say. */
    promise?: SharePromiseKind;
  };
  /**
   * Present on an asset that exists as a FILE this device can hand over — an
   * import with its original bytes, a recording that serialises to GPX, a
   * GeoPDF. Deliberately not the same field as `share`: that one grants a
   * revocable view of a row, this one gives away a copy for good.
   */
  sendCopy?: NonNullable<AssetActions["sendCopy"]>;
  /** A track that can go into a new trip — see `AssetActions.logTrip`. */
  logTrip?: AssetActions["logTrip"];
  /** See `AssetActions.placeRoutes`. Only a recording made on another device
   *  shows it here: the other kinds that have it open their own sheets. */
  placeRoutes?: AssetActions["placeRoutes"];
  /** What the row's search matches against — lowercased, and wider than the
   *  visible title. */
  search?: { haystack: string };
};

export function SavedScreen({
  onOpenMap,
  onDownloadRegion,
  onEditRoute,
  onPickPoint,
  onContinueRecording,
  onRecordTrack,
  onDrawRoute,
  onOpenPlace,
  initialFilter,
  initialHighlight,
  initialImport,
}: {
  /**
   * One row to point at on arrival, from a notification's "View in Saved". The
   * key is a `SavedItem.key` — see `savedKeys.ts` for how the prefixed ones are
   * spelled — and `nonce` is what makes following the same pointer twice pulse
   * twice, since this tab stays mounted.
   *
   * A key that matches nothing (an item deleted since) simply does not pulse: the filter beside it is
   * still the right place to be looking.
   */
  initialHighlight?: { key: string; nonce: number };
  /** The nonce of a request to open the file picker on arrival (the map's "Import a file"). */
  initialImport?: number;
  onOpenMap: (
    bbox?: Bbox,
    basemapId?: BasemapId,
    reveal?: SavedItemReveal,
  ) => void;
  onDownloadRegion: () => void;
  /** Open the map's draw tool on an existing route. Editing is a map gesture,
   *  so this screen hands it over rather than growing an editor of its own. */
  onEditRoute: (routeId: string) => void;
  /**
   * Open the full-screen point picker for the coordinate form, starting on
   * `from` when it already holds one. The answer comes back through
   * `map/pickedPoint.ts`, collected when this screen regains focus.
   */
  onPickPoint: (
    from: { latitude: number; longitude: number } | null,
    /** The waypoint being moved, so the picker can leave its pin off. */
    hideWaypointId?: string,
  ) => void;
  /**
   * Pick a finished recording back up. Handed to the MAP rather than done here:
   * arming the recorder needs the location prompt, which cannot be raised from
   * an open sheet (DESIGN.md), and the map is what has to end up in
   * recording mode.
   */
  onContinueRecording: (trackId: string) => void;
  /** Start a new recording. Handed to the map for the same two reasons
   *  `onContinueRecording` is. */
  onRecordTrack: () => void;
  /** Arm the pen on the map with nothing linked — a route drawn from here
   *  belongs to no place until the user says otherwise. */
  onDrawRoute: () => void;
  /**
   * Open a place's detail screen. Used by the route sheet for
   * ONE case: a row that is on this phone because it is linked to a place
   * shared with the user has no share of its own to hand back, so the sheet
   * sends them to the place, which is where that share ends.
   */
  onOpenPlace: (placeId: string, name: string) => void;
  /**
   * Land on one category rather than "All". The map's layer sheet points at
   * this screen for region management ("3 saved areas ›"), and dropping the
   * user in an everything-list to find them again is a dead-ended handoff.
   *
   * `nonce` makes a REPEAT request work: navigating a second time with the same
   * category leaves the params identical, so nothing downstream changes and the
   * user stays on whatever filter they picked in between.
   */
  initialFilter?: { category: Category; nonce: number };
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  const connectivity = useConnectivity();
  const online = connectivity === "online";
  // Both of these come off the user's web account, so a guest has neither.
  // Local imports (a GeoPDF or a GPX off this phone's storage) are unaffected
  // and stay in the same sheet — the point being that "Add to this device"
  // still does something useful without an account.
  const { accountState } = useAccountState();
  const lidarStatus = capabilityStatus("lidarOverlays", accountState, online);
  const lidarReady = lidarStatus.status === "available";
  const lidarWhyNot =
    lidarStatus.status === "available"
      ? t`Another download is running`
      : unavailableReasonText(lidarStatus.reason);
  const pendingCount = usePendingSyncCount();
  const pendingCreates = usePendingCreateIds();

  // One toast channel for every async outcome on the screen (import, save,
  // rename, account list). Transient and out of the layout — a banner in the
  // list reflows content under the user's thumb and then lingers unowned.
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // The recording whose "Log a trip" was pressed: the trip form opens over the
  // sheet that closed to hand it over.
  const [loggingTrack, setLoggingTrack] = useState<TripTrackSource | null>(
    null,
  );
  const toastNonce = useRef(0);
  const info = useCallback((text: string, action?: ToastAction) => {
    toastNonce.current += 1;
    setToast({ text, tone: "done", action, nonce: toastNonce.current });
  }, []);
  const fail = useCallback((text: string) => {
    toastNonce.current += 1;
    setToast({ text, tone: "error", nonce: toastNonce.current });
  }, []);

  // Free device space is a point-in-time read; refresh whenever this tab
  // regains focus (a delete/save on this same screen updates it directly).
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const refreshFreeSpace = useCallback(() => {
    FileSystem.getFreeDiskStorageAsync()
      .then(setFreeBytes)
      .catch(console.error);
  }, []);
  const [filter, setFilter] = useState<Category | "all">(
    initialFilter?.category ?? "all",
  );
  // One search field for every tab.
  const [searchQuery, setSearchQuery] = useState("");
  // A later arrival re-selects, even for the same category — this tab stays
  // mounted, so the pointer has to work every time it is followed.
  const [arrivedWith, setArrivedWith] = useState(initialFilter);
  if (initialFilter !== arrivedWith) {
    setArrivedWith(initialFilter);
    if (initialFilter) setFilter(initialFilter.category);
  }
  // --- Arrival highlight, part 1: the state the rows read --------------------
  // The rest of it (when to blink, and what to load first) is below the lists
  // it has to wait for — see "Arrival highlight, part 2".
  //
  // Scalars rather than the object itself: the parent builds `initialHighlight`
  // inline from route params, so a re-render would restart the animation on an
  // identity change that means nothing happened.
  const highlightKey = initialHighlight?.key ?? null;
  const highlightNonce = initialHighlight?.nonce ?? 0;
  const [pulsingKey, setPulsingKey] = useState<string | null>(null);
  const [pulse] = useState(() => new Animated.Value(1));
  const heroCollapse = useHeroCollapse();
  const { scrollToRow } = heroCollapse;
  /** One scroll per arrival — `onLayout` fires again on every relayout. */
  const scrolledForNonce = useRef<number | null>(null);
  const scrollToPulse = useCallback(
    (y: number) => {
      if (scrolledForNonce.current === highlightNonce) return;
      // Not until the list is padded for the header: the row lays out again
      // after that, and this is called again with the offset that counts.
      if (scrollToRow(y, spacing(2))) scrolledForNonce.current = highlightNonce;
    },
    [highlightNonce, scrollToRow],
  );

  const [addSheetOpen, setAddSheetOpen] = useState(false);
  /** The selection bar's share verb — its own sheet, over the whole selection. */
  const [bulkShareOpen, setBulkShareOpen] = useState(false);
  // The per-item sheet has two faces: its action list, and the rename form the
  // "Rename" action swaps in. ONE sheet, not two — a second Modal opening while
  // the first closes never gets window focus, so the field's keyboard silently
  // fails to rise, and the user sees the sheet settle then jump.
  const [menuItemKey, setMenuItemKey] = useState<string | null>(null);
  const [renameDirty, setRenameDirty] = useState(false);
  const [menuMode, setMenuMode] = useState<
    "actions" | "rename" | "share" | "sendCopy" | "link" | "stats"
  >("actions");
  const closeItemSheet = useCallback(() => {
    setMenuItemKey(null);
    setMenuMode("actions");
  }, []);
  const openItemSheet = useCallback((key: string) => {
    setMenuMode("actions");
    setMenuItemKey(key);
  }, []);

  // --- Multi-select ---------------------------------------------------------
  // Press and hold any row to start picking; a tap then toggles. Held as KEYS,
  // not items: the list is rebuilt on every registry/mirror notification, and a
  // key whose row has since been deleted simply stops matching (below), so a
  // bulk delete can't leave the bar counting things that are gone.
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const clearSelection = useCallback(() => setSelectedKeys([]), []);
  const toggleSelected = useCallback((key: string) => {
    setSelectedKeys((keys) =>
      keys.includes(key)
        ? keys.filter((other) => other !== key)
        : [...keys, key],
    );
  }, []);
  /**
   * Deleting is the only thing a selection does, so an asset the user may not
   * delete — a route or waypoint shared with them — has nothing to be picked
   * for. The row is greyed out while selecting instead of toasting: a dead row
   * says "not pickable" at a glance, which a toast only said after the tap.
   */
  const selectItem = useCallback(
    (item: SavedItem) => {
      if (!item.delete) return;
      toggleSelected(item.key);
    },
    [toggleSelected],
  );

  // Leaving the tab drops any open per-item sheet: coming back to a rename form
  // for a row you have since navigated away from is a stale prompt, not a
  // resumed task.
  useFocusEffect(
    useCallback(() => {
      refreshFreeSpace();
      return () => {
        closeItemSheet();
        // A selection is a transient mode over rows you can see. Coming back to
        // the tab holding a pending "delete these five" you no longer remember
        // making is the same stale prompt an abandoned rename would be.
        clearSelection();
      };
    }, [clearSelection, closeItemSheet, refreshFreeSpace]),
  );

  // Changing category is changing subject — abandon an in-progress rename with
  // it rather than leaving a form floating over a list it no longer belongs to.
  // Same for a selection: its bar replaces the rail, so this only fires from a
  // navigation handoff, and carrying invisible rows into a bulk delete is how
  // someone deletes a region they cannot see.
  const selectFilter = useCallback(
    (next: Category | "all") => {
      closeItemSheet();
      clearSelection();
      // A query is scoped to the tab it was typed on — carrying it into a
      // different category would silently hide rows the user never searched
      // for. Same reasoning as the selection clear just above.
      setSearchQuery("");
      setFilter(next);
    },
    [clearSelection, closeItemSheet],
  );

  // Single in-flight operation banner: the pipelines here are exclusive (one
  // import / one overlay download at a time), so one row above the list
  // carries label and progress for whichever is running.
  //
  // GeoPDF imports are not included here — they take the whole screen (see
  // geoPdfOp below), because their opening phases block the JS thread and a
  // progress row on a frozen list is a worse lie than no row.
  const [activeOp, setActiveOp] = useState<{
    label: string;
    category: Category;
    fraction: number | null;
  } | null>(null);

  // --- Downloaded regions + topo overlays (registry-backed) ---
  const { artifacts, nswStore } = useMapArtifacts();
  // The DEM saved with a run belongs to that run's card: its bytes are part of
  // what the area cost, and deleting the area has to take it with it. It is not
  // one of the "maps", though — see `basemapMembers`.
  const regionArtifacts = artifacts.filter(isRegionArtifact);

  // A region download in flight, as one card per run at the top of the Regions
  // filter. It is background work — the queue keeps running while the user is
  // anywhere in the app — so this screen watches it rather than owning it, the
  // same shape as the GeoPDF import card below. A run whose every job is saved
  // drops off: its artifacts are in the list underneath by then.
  const regionJobs = useRegionDownloads();
  const liveGroups = groupRegionJobs(regionJobs).filter((group) => !group.done);
  // An update runs on the saved card itself, which stays in the list as the
  // map it is; only a run with no card of its own gets a card of its own.
  const cardKeys = new Set(regionArtifacts.map(regionGroupKey));
  const updatingCards = new Map(
    liveGroups
      .filter((group) => group.update && cardKeys.has(group.groupId))
      .map((group) => [group.groupId, group]),
  );
  const downloadGroups = liveGroups.filter(
    (group) => !updatingCards.has(group.groupId),
  );

  // Half-written regions with NO job in the queue — a download the app was
  // killed during. The queue is memory only, so after a relaunch the file on
  // disk is the sole evidence it ever started (regionMbtiles.ts).
  //
  // Recovery lives beside the runs it recovers rather than in the map's layers
  // sheet, avoiding lock contention with the active queue.
  const [orphans, setOrphans] = useState<UnfinishedRegion[]>([]);
  const queuedIds = regionJobs.map((job) => job.spec.id).join(",");
  const refreshOrphans = useCallback(() => {
    // The live ids go IN, rather than filtering the result: opening a file the
    // queue is writing is what cost a download its finalize.
    const live = new Set(queuedIds ? queuedIds.split(",") : []);
    // After the drop, so a deleted map is not offered for resuming.
    dropRetiredSaves()
      .then(() => listUnfinishedRegions(live))
      .then(setOrphans)
      .catch(console.error);
  }, [queuedIds]);
  useEffect(refreshOrphans, [refreshOrphans]);

  const orphanGroups = groupUnfinishedRegions(orphans);

  const resumeOrphan = useCallback((group: UnfinishedRegionGroup) => {
    enqueueRegionDownloads(
      group.regions.map((region) => ({
        taskKind: "tile-pyramid",
        id: region.id,
        basemapId: region.basemapId,
        label: region.label,
        // The file remembers the run it belonged to, so a resume keeps the
        // name the user gave the area. Files written before that row existed
        // fall back to standing alone under their own label.
        groupId: region.groupId ?? region.id,
        groupLabel: region.groupLabel ?? region.label,
        bbox: region.bbox,
        // Both ends of the zoom range come off the file, so a resumed DEM
        // (one flat level) is re-planned as one flat level rather than as a
        // basemap pyramid — which would hash to a different plan and throw
        // the checkpoint's gap list away.
        zMin: region.zMin,
        zMax: region.zMax,
        allowCellular: false,
      })),
    );
    const resumed = new Set(group.regions.map((region) => region.id));
    setOrphans((current) => current.filter((row) => !resumed.has(row.id)));
  }, []);

  const discardOrphan = useCallback(async (group: UnfinishedRegionGroup) => {
    const ok = await confirm({
      confirmTitle: t`Discard ${group.label}?`,
      confirmBody: t`The download so far will be deleted from this phone.`,
      confirmLabel: t`Discard`,
      tone: "destructive",
    });
    if (!ok) return;
    const gone = new Set(group.regions.map((region) => region.id));
    Promise.all([...gone].map(deleteRegionFile))
      .then(dropKeptWeatherWithoutAreas)
      .catch(console.error);
    setOrphans((current) => current.filter((row) => !gone.has(row.id)));
  }, []);
  // Per-job detail (which basemap, pause/resume/stop, failure copy) lives in
  // the card's ⋯ sheet rather than expanded under it: four states' worth of
  // copy and up to three buttons per job is a panel, and unfolding it would
  // push the saved regions off the screen while the user watches.
  // Unfinished areas are on the device (their bytes count against it), so All
  // lists them with Regions rather than hiding them from the inventory.
  const showsDownloads = filter === "region" || filter === "all";
  const [downloadSheetId, setDownloadSheetId] = useState<string | null>(null);
  const downloadSheetGroup =
    downloadGroups.find((group) => group.groupId === downloadSheetId) ?? null;
  const confirmStopGroup = useCallback(async (group: RegionDownloadGroup) => {
    const ok = await confirm({
      confirmTitle: group.update
        ? t`Stop updating?`
        : group.label
          ? t`Stop saving ${group.label}?`
          : t`Stop saving these maps?`,
      confirmBody: group.update
        ? t`Maps already updated stay. The rest keep the version you have.`
        : t`The download so far will be deleted from this phone.`,
      confirmLabel: t`Stop`,
      tone: "destructive",
    });
    if (ok) stopRegionGroup(group);
  }, []);

  const overlaysQuery = useApiQuery(
    getCompletedOverlays,
    t`Couldn't load your sharpened areas.`,
    accountState !== "guest",
  );
  const mergedOverlays = mergeSavedOverlayJobs(overlaysQuery.data, artifacts);
  const savedOverlayArtifacts = artifacts.filter(
    (a) => a.kind === "topo-overlay",
  );
  // "Available to download" is one row per JOB, not per layer: a job's five
  // layers are one thing the user generated, and five near-identical rows with
  // five download buttons is a chore, not a choice. The per-layer
  // `downloadTopoOverlay` calls run underneath, in sequence.
  const downloadableJobs = mergedOverlays.jobs
    .map((job) => ({
      jobId: job.jobId,
      label: job.name ?? t`LiDAR map ${job.jobId.slice(0, 8)}`,
      bbox: bboxOfFootprint(job.footprint),
      // A synthetic job (built from what is on disk when the account list is
      // unreachable) carries no URL, so there is nothing to offer.
      missing: job.layers.filter(
        (layer) =>
          layer.pmtilesUrl !== "" &&
          !savedOverlayArtifacts.some(
            (a) => a.logicalKey === `${job.jobId}/${layer.name}`,
          ),
      ),
    }))
    .filter((job) => job.missing.length > 0);

  // Wi-Fi-only download default — same confirm as the
  // map's "download current area", recreated here since overlay saves are
  // viewport-independent asset management, not a map-viewport action.
  const confirmCellularOk = useCallback(async (): Promise<boolean> => {
    const netState = await NetInfo.fetch();
    if (netState.type !== "cellular") return true;
    return confirm({
      confirmTitle: t`Use mobile data?`,
      confirmBody: t`You're not on Wi-Fi. Download over mobile data?`,
      confirmLabel: t`Download`,
      tone: "filled",
    });
  }, []);

  const [overlayBusyKey, setOverlayBusyKey] = useState<string | null>(null);
  /** Save a whole topo job: its missing layers, one after another (the pipeline
   *  is exclusive), reported through the single activeOp row. */
  const handleSaveOverlayJob = useCallback(
    async (item: {
      jobId: string;
      label: string;
      missing: {
        name: TopoLayerName;
        format: TopoLayerFormat;
        pmtilesUrl: string;
      }[];
    }) => {
      try {
        if (!(await confirmCellularOk())) return;
        setOverlayBusyKey(item.jobId);
        for (const [index, layer] of item.missing.entries()) {
          setActiveOp({
            label: t`Saving ${item.label} — ${index + 1} of ${item.missing.length} layers`,
            category: "overlay",
            fraction: null,
          });
          await downloadTopoOverlay(
            {
              jobId: item.jobId,
              layer: layer.name,
              format: layer.format,
              pmtilesUrl: layer.pmtilesUrl,
            },
            (p) =>
              setActiveOp((current) =>
                current
                  ? {
                      ...current,
                      fraction:
                        p.bytesTotal > 0 ? p.bytesDone / p.bytesTotal : null,
                    }
                  : current,
              ),
          );
        }
        info(t`LiDAR map saved for offline use.`);
        refreshFreeSpace();
      } catch (err) {
        console.error(err);
        fail(messageFromError(err, t`Couldn't save this overlay.`));
      } finally {
        setOverlayBusyKey(null);
        setActiveOp(null);
      }
    },
    [confirmCellularOk, fail, info, refreshFreeSpace],
  );

  // --- Drawn routes (synced records, not device files) ---
  const routes = useMirrorRoutes();
  const places = useMirrorPlaces().data ?? undefined;
  // Who shared each incoming place with this user — the name on a received
  // row's pill. Mirror-backed, so it reads the same with no signal.
  const shareOwners = useMirrorIncomingShareOwners();

  // --- Vector imports (GPX/KML/GeoJSON) ---
  const { imports } = useVectorImports();
  const [importBusy, setImportBusy] = useState(false);
  const reportImport = useCallback(
    (text: string, tone: "done" | "error", action?: ToastAction) =>
      tone === "error" ? fail(text) : info(text, action),
    [fail, info],
  );
  const openImport = useCallback(
    (record: VectorImport) =>
      onOpenMap(record.bbox, undefined, {
        category: "import",
        key: record.id,
      }),
    [onOpenMap],
  );
  const importSaved = useCallback(
    (result: ImportResult) => {
      // Land on the tab holding what was just added, so the new row is
      // visible instead of buried in a size-sorted "All".
      if (result.ways.length > 0) setFilter("import");
      refreshFreeSpace();
    },
    [refreshFreeSpace],
  );
  const importFlow = useImportFlow({
    report: reportImport,
    open: openImport,
    onSaved: importSaved,
  });
  const pickImport = importFlow.pick;
  const handleImportFile = useCallback(async () => {
    try {
      setImportBusy(true);
      setActiveOp({
        label: t`Importing file`,
        category: "import",
        fraction: null,
      });
      // A GeoPDF's row and progress card are on their own tab.
      if ((await pickImport()) === "geoPdf") setFilter("geoPdf");
    } catch (err) {
      console.error(err);
      fail(importFailureMessage(err, WAY_IMPORT.failed));
    } finally {
      setImportBusy(false);
      setActiveOp(null);
    }
  }, [fail, pickImport]);

  // --- GeoPDF imports ---
  const { geoPdfImports } = useGeoPdfImports();

  // A GeoPDF import runs in the BACKGROUND (geopdf/importRunner.ts): this
  // screen starts it and shows a progress card, but does not own it. The user
  // can leave, use the map, and get a toast when it lands. What this screen
  // owns is the card and the "one at a time" affordance — `geoPdfBusy` greys
  // the import buttons out while a run is up, wherever it was started from.
  const importRun = useGeoPdfImportRun();
  const geoPdfBusy = importRun !== null;

  // The map's "Import a file" row lands here and opens the picker once per
  // request (its nonce), the same entry the tab's own Import button runs.
  const handledImportRequest = useRef<number | null>(null);
  useEffect(() => {
    if (initialImport === undefined) return;
    if (handledImportRequest.current === initialImport) return;
    handledImportRequest.current = initialImport;
    void handleImportFile();
  }, [handleImportFile, initialImport]);

  // The list is only refreshed by registry notifications, which fire before the
  // artifact's size is known; a finished import changes what the capacity meter
  // should read, so recompute when a run ends.
  const runEnded = importRun === null;
  useEffect(() => {
    if (runEnded) refreshFreeSpace();
  }, [runEnded, refreshFreeSpace]);

  const handleImportGeoPdf = useCallback(() => {
    void runGeoPdfImport("GeoPDF", (onProgress, token) =>
      importGeoPdfFromPicker(onProgress, token),
    );
    // Land on the tab the new row will appear in, rather than making the user
    // find it once the toast has been and gone.
    setFilter("geoPdf");
  }, []);

  const handleResumeGeoPdf = useCallback((id: string, label: string) => {
    void runGeoPdfImport(label, (onProgress, token) =>
      resumeGeoPdfImport(id, onProgress, token),
    );
  }, []);

  // --- Tracks ---
  const { tracks } = useTracks();
  const savedTracks = tracks.filter((track) => track.state === "done");
  const remoteTracks = useStandaloneTrackMedia();
  const loggedTrackIds = useMirrorLoggedTrackIds().data ?? undefined;

  // --- Unified on-device item list ---
  // Not memoised, nor is anything derived from it below: most of its inputs
  // (the artifact filters, the merged overlay jobs, the done tracks) are
  // rebuilt every render, so a memo here never hit.
  const items = ((): SavedItem[] => {
    const rows: SavedItem[] = [];

    // ONE card per saved AREA, not per basemap: a "Save an offline map" run
    // downloads a file per selected map; grouping by area prevents separate
    // unrelated rows so the whole region can be deleted together. Legacy rows
    // (no groupId) group under their own id and stand alone, unchanged.
    // A card sits where it was first saved (the oldest of its files), so an
    // update, which writes newer files, does not move it.
    const regionCards = savedAreaGroups(artifacts)
      .map((group) => ({ group, dates: cardDates(group.members) }))
      .sort((a, b) => b.dates.savedAt.localeCompare(a.dates.savedAt));
    for (const { group, dates } of regionCards) {
      // A run still on screen as its card is one row, not two: its saved
      // layers appear under the card's ⋯ and become this row when it is done.
      if (downloadGroups.some((run) => run.groupId === group.key)) continue;
      const first = group.members[0];
      const title = group.label ?? t`Offline map`;
      const savedDay = formatDay(dates.savedAt);
      const updatedDay = dates.updatedAt ? formatDay(dates.updatedAt) : null;
      const savedLabel = updatedDay
        ? t`Saved ${savedDay} · updated ${updatedDay}`
        : t`Saved ${savedDay}`;
      // The DEM saved with the run is a member (its bytes and its deletion
      // belong to this card) but it is not a MAP: it is never drawn, never
      // switched to, and counting it would tell the user they saved three maps
      // when they picked two. Nor are the contours or the slope, drawn over
      // one of them.
      const basemapMembers = group.members.filter(
        (a) => a.kind === "basemap-region",
      );
      const lostBaseMap = needsBaseMap(group, artifacts);
      rows.push({
        key: savedRegionKey(group.key),
        category: "region",
        title,
        subtitle: updatingCards.has(group.key)
          ? updateProgressLine(
              updatingCards.get(group.key) as RegionDownloadGroup,
            )
          : lostBaseMap
            ? t`Update to save the ${basemapName(NSW_STYLE.sourceId)}`
            : updatedDay
              ? plural(
                  group.members.length,
                  "# layer · saved {0} · updated {1}",
                  "# layers · saved {0} · updated {1}",
                  savedDay,
                  updatedDay,
                )
              : plural(
                  group.members.length,
                  "# layer · saved {0}",
                  "# layers · saved {0}",
                  savedDay,
                ),
        sizeBytes: group.sizeBytes,
        ...(group.members.some(outOfDateSave) && {
          pill: { label: t`Needs update`, tone: "warning" as const },
        }),
        // An icon colour, not a pill: beside a pill the sentence wraps to a
        // word a line.
        warn: lostBaseMap,
        locatable: group.bbox != null,
        // Which basemap to switch the map to on "Show on map" — the first of
        // the area's maps; the others cover the same ground.
        focusBasemapId: basemapMembers[0]?.logicalKey as BasemapId | undefined,
        resolveBbox: async () => group.bbox,
        // A rename is the name of the AREA, so it reaches every row of the run.
        rename: (name) =>
          first.groupId
            ? renameRegionGroup(first.groupId, name)
            : renameArtifact(first.id, name),
        update: canUpdateRegion(group.members, lostBaseMap)
          ? {
              savedLabel,
              busy: isGroupBusy(regionJobs, group.key),
              running: updatingCards.get(group.key),
              run: () =>
                startRegionUpdate(
                  group.members,
                  group.label ?? t`Offline map`,
                  lostBaseMap,
                ),
            }
          : undefined,
        members: group.members.map((artifact) => ({
          id: artifact.id,
          title: regionMemberName(artifact),
          sizeBytes: artifact.sizeBytes,
          ...(isBundledRegionMember(artifact)
            ? {}
            : { delete: () => deleteDownloadedArtifact(artifact.id) }),
        })),
        delete: {
          confirmTitle: t`Delete ${title}?`,
          synced: false,
          confirmBody: plural(
            group.members.length,
            "The map data for this area (# layer) is removed from the device.",
            "The map data for this area (# layers) is removed from the device.",
          ),
          run: async () => {
            for (const artifact of group.members) {
              await deleteDownloadedArtifact(artifact.id);
            }
          },
        },
      });
    }

    // Same treatment for a generated topo job: five layers, one job, one card.
    for (const group of groupArtifacts(savedOverlayArtifacts, overlayJobId)) {
      const job = mergedOverlays.jobs.find(
        (candidate) => candidate.jobId === group.key,
      );
      const title =
        group.label ?? job?.name ?? t`LiDAR map ${group.key.slice(0, 8)}`;
      const removeConfirm = removeShareConfirm({
        kindLabel: t`LiDAR map`,
        itemName: group.label ?? job?.name ?? t`This LiDAR map`,
      });
      rows.push({
        key: savedOverlayKey(group.key),
        category: "overlay",
        title,
        subtitle: plural(group.members.length, "# layer", "# layers"),
        sizeBytes: group.sizeBytes,
        pill: { label: t`Offline`, tone: "accent" },
        // Withheld only when we KNOW it is not ours (`syncRole === "shared"` —
        // the API answers a non-owner's share with 403). Absent ownership is
        // not a no: a synthetic job rebuilt from a downloaded artifact carries
        // no `syncRole`, which is the normal state on a cold offline launch,
        // and hiding the verb there made sharing the one thing that vanished
        // when the signal did. It is present and DIMMED instead, with the
        // reason in its subtitle (DESIGN.md).
        ...(job?.syncRole === "shared"
          ? {
              sharedWithYou: true as const,
              // A topo has no place above it, so a shared one is always a
              // DIRECT share the recipient can hand back. The downloaded layers
              // go with it: keeping tiles for an overlay this account can no
              // longer be granted leaves a card that cannot be re-downloaded
              // and cannot say why.
              removeShare: {
                confirmTitle: removeConfirm.title,
                confirmBody: `${removeConfirm.body} ${plural(
                  group.members.length,
                  "The # layer downloaded here is deleted too.",
                  "The # layers downloaded here are deleted too.",
                )}`,
                run: async () => {
                  await removeSharedEntity("topoJob", group.key);
                  for (const artifact of group.members) {
                    await deleteDownloadedArtifact(artifact.id);
                  }
                },
              },
            }
          : {
              share: {
                entityType: "topoJob" as const,
                entityId: group.key,
                promise: lidarJobSharePromise(job),
              },
            }),
        // The saved layers' own extent, else the job's footprint from the account.
        locatable: (group.bbox ?? bboxOfFootprint(job?.footprint)) != null,
        resolveBbox: async () => group.bbox ?? bboxOfFootprint(job?.footprint),
        // Topo artifacts carry no groupId (they are written a layer at a time
        // by the overlay downloader), so the group rename writes each row's
        // own display label. Display only, as everywhere else.
        rename: (name) =>
          Promise.all(
            group.members.map((artifact) => renameArtifact(artifact.id, name)),
          ),
        members: group.members.map((artifact) => ({
          id: artifact.id,
          title: topoLayerLabel(artifact.logicalKey),
          sizeBytes: artifact.sizeBytes,
          delete: () => deleteDownloadedArtifact(artifact.id),
        })),
        delete: {
          confirmTitle: t`Delete ${title}?`,
          synced: false,
          confirmBody: plural(
            group.members.length,
            "Its # layer is removed from the device. You can download it again later.",
            "Its # layers are removed from the device. You can download them again later.",
          ),
          run: async () => {
            for (const artifact of group.members) {
              await deleteDownloadedArtifact(artifact.id);
            }
          },
        },
      });
    }

    for (const geoPdf of geoPdfImports) {
      // The row for the import that is running right now is suppressed: the
      // progress card above the list is already showing it, and its registry
      // state ("rasterising") would otherwise render here as "Unfinished" with
      // a Resume button, i.e. an invitation to start a second run of the very
      // import in progress.
      if (importRun?.importId === geoPdf.id) continue;
      const failed = geoPdf.state === "failed";
      const incomplete = geoPdf.state !== "ready" && !failed;
      // An imported GeoPDF costs the source PDF *plus* the MBTiles rendered
      // from it, which is the far larger half and lives in the artifact
      // registry under this import's id. Counting only the source under-reports
      // storage by an order of magnitude.
      const tiles = artifacts.find(
        (a) => a.kind === "geopdf-import" && a.logicalKey === geoPdf.id,
      );
      rows.push({
        key: geoPdf.id,
        category: "geoPdf",
        title: geoPdf.label,
        // No "GeoPDF ·" prefix and nothing restating the pill: the row's glyph
        // and hue say the kind, and "Unfinished" is already a pill.
        subtitle: failed
          ? (geoPdf.errorCode && GEOPDF_ERRORS[geoPdf.errorCode]) ||
            t`Import failed.`
          : incomplete
            ? undefined
            : t`Imported ${formatDay(geoPdf.createdAt)}`,
        sizeBytes: geoPdf.sourceSizeBytes + (tiles?.sizeBytes ?? 0),
        ...(failed
          ? { pill: { label: t`Failed`, tone: "warning" as const } }
          : incomplete
            ? { pill: { label: t`Unfinished`, tone: "muted" as const } }
            : {}),
        ...(geoPdf.state !== "ready" && !geoPdfBusy
          ? {
              inlineAction: {
                icon: "refresh" as const,
                label: t`Resume this import`,
                onPress: () => handleResumeGeoPdf(geoPdf.id, geoPdf.label),
              },
            }
          : {}),
        ...geoPdfActions(geoPdf),
      });
    }

    for (const route of routes.data ?? []) {
      rows.push({
        key: route.id,
        category: "route",
        title: route.name,
        // Length is DERIVED, never stored — a saved length goes stale the
        // moment a vertex moves. Nothing about sharing here: the mark says it,
        // and a subtitle that repeats a pill costs the title its width.
        subtitle: t`${formatDistanceM(routeLengthM(route.points))} · drawn ${formatDay(route.createdAt)}`,
        // Routes live in the sync mirror as a row of coordinates, not as a file
        // on this device, so they take no meaningful storage. Same deliberate
        // treatment as recorded tracks.
        sizeBytes: 0,
        ...shareMark({
          syncRole: route.syncRole,
          sharedCount: route.sharedCount,
          placeIds: [route.placeId],
          ownersByPlace: shareOwners.data ?? {},
        }),
        ...routeActions(route, places),
      });
    }

    for (const imported of imports) {
      rows.push({
        key: imported.id,
        category: "import",
        title: imported.name,
        // Where it came from, in the row rather than behind a tap: who sent
        // you a file is a browsing-time fact, and burying it in the overflow
        // sheet means you only learn it while trying to do something else.
        subtitle: imported.sentBy
          ? plural(
              imported.featureCount,
              "# feature · from {0} · {1}",
              "# features · from {0} · {1}",
              imported.sentBy,
              formatDay(imported.createdAt),
            )
          : plural(
              imported.featureCount,
              "# feature · imported {0}",
              "# features · imported {0}",
              formatDay(imported.createdAt),
            ),
        sizeBytes: imported.sizeBytes,
        // NOT the "Shared" pill. On a route that word means live, revocable
        // and read-only; a received copy is this user's own file, editable and
        // permanent. Same word for opposite promises is the confusion the
        // Share / Send-a-copy split exists to prevent.
        ...(imported.sentBy
          ? { pill: { label: t`Copy`, tone: "muted" as const } }
          : {}),
        ...vectorImportActions(imported),
      });
    }

    for (const track of savedTracks) {
      rows.push({
        key: track.id,
        category: "track",
        title: track.name,
        subtitle: [
          formatDistanceM(track.distanceM),
          recordedLabel(track.startedAt),
        ]
          .filter(Boolean)
          .join(" · "),
        // Tracks are DB rows, not files — they carry no meaningful on-disk
        // size, so they stay out of the capacity meter.
        sizeBytes: 0,
        // The recording's account copy is the GPX it was backed up as; null
        // until that upload is registered.
        syncEntityId: track.mediaId,
        ...trackActions(track, loggedTrackIds),
      });
    }

    // Recordings made on ANOTHER device. They arrive as standalone media rows
    // with no local track and no points, so nothing above would list them —
    // which would make "your recordings are backed up" true and invisible at
    // the same time.
    //
    // Deduped against the local recordings by `track.mediaId`, which is exactly
    // what that column is for: this phone can hold both halves of one trip,
    // and it is listed once.
    const localTrackMediaIds = new Set(
      savedTracks
        .map((track) => track.mediaId)
        .filter((id): id is string => id !== null),
    );
    for (const file of remoteTracks) {
      if (localTrackMediaIds.has(file.id)) continue;
      rows.push({
        key: file.id,
        category: "track",
        title: mediaDisplayName(file),
        subtitle:
          [
            file.metadata.distanceM != null
              ? formatDistanceM(file.metadata.distanceM)
              : null,
            recordedFileLabel(file),
          ]
            .filter(Boolean)
            .join(" · ") || t`Recorded on another device`,
        sizeBytes: file.fileSizeBytes ?? 0,
        ...remoteTrackActions(file, loggedTrackIds),
      });
    }

    // Every row is searchable by name. A row that set a richer
    // haystack of its own keeps it; this fills the rest.
    for (const row of rows) {
      if (!row.search) row.search = { haystack: row.title.toLowerCase() };
    }

    // The sync boundary, marked on the row — as a small cloud on what IS in the
    // account, never as a label on what is not.
    //
    // Marking only what is in the account avoids spending a warning-styled
    // pill on low-risk local maps while leaving user imports and recordings
    // unmarked.
    //
    // The mark is per ITEM, not per category, because the category only says
    // what SHOULD be in the account. `pendingCreates` says what is.
    return rows.map((row) => {
      const entityId =
        row.syncEntityId === undefined ? row.key : row.syncEntityId;
      if (!CATEGORY_SYNCS[row.category] || entityId === null) return row;
      if (pendingCreates.has(entityId)) {
        // A guest has no account for it to be waiting on.
        return accountState === "guest" ? row : { ...row, waitingToSync: true };
      }
      return { ...row, backedUp: true };
    });
  })();

  const counts = {
    region: 0,
    overlay: 0,
    geoPdf: 0,
    route: 0,
    import: 0,
    track: 0,
  };
  for (const item of items) counts[item.category] += 1;

  const segments: MeterSegment[] = CATEGORY_ORDER.map((category) => {
    const bytes = items
      .filter((item) => item.category === category)
      // The merged NSW copy belongs to no card but takes the room.
      .reduce(
        (sum, item) => sum + item.sizeBytes,
        category === "region" ? nswStore.copyBytes : 0,
      );
    return {
      label: CATEGORY_META[category].plural,
      value: bytes,
      hue: assetHue[category],
      display: formatBytes(bytes),
    };
  });

  const usedBytes = segments.reduce((sum, segment) => sum + segment.value, 0);

  const filterOptions: ChipOption<Category | "all">[] = [
    { value: "all", label: t`All`, count: items.length },
    ...CATEGORY_ORDER.map((category) => ({
      value: category,
      label: CATEGORY_META[category].plural,
      count: counts[category],
      hue: assetHue[category],
    })),
  ];

  /**
   * What the empty state of the current tab offers to do about it.
   *
   * `null` where the tab IS the action: the LiDAR tab lists the account's
   * overlays to save right above this panel, so a button that re-opens the tab
   * you are standing on would be an affordance that only refuses (DESIGN.md
   * §7).
   */
  const emptyAction = ((): {
    label: string;
    onPress: () => void;
    /** Present when it could apply but not now: the button is dimmed and says why. */
    disabledReason?: string;
  } | null => {
    switch (filter) {
      case "all":
        return {
          label: t`Add to device`,
          onPress: () => setAddSheetOpen(true),
        };
      case "region":
        return {
          label: t`Save an offline map`,
          onPress: onDownloadRegion,
          ...(online ? {} : { disabledReason: t`Needs a connection` }),
        };
      case "overlay":
        return null;
      case "geoPdf":
        return { label: t`Import a GeoPDF`, onPress: handleImportGeoPdf };
      case "track":
        return { label: t`Record a track`, onPress: onRecordTrack };
      case "route":
        return { label: t`Draw a route`, onPress: onDrawRoute };
      case "import":
        return importBusy
          ? null
          : { label: WAY_IMPORT.file, onPress: () => void handleImportFile() };
    }
  })();

  // "All" is size-descending — the order that answers "what is filling the
  // device". Within a category, insertion order (newest registry rows last)
  // is more useful than size.
  const inCategory =
    filter === "all"
      ? [...items].sort((a, b) => b.sizeBytes - a.sizeBytes)
      : items.filter((item) => item.category === filter);

  // Every row carries a `search.haystack`, so the name search
  // applies inside every tab, "All" included.
  const needle = searchQuery.trim().toLowerCase();
  const visibleItems = inCategory.filter(
    (item) => !needle || (item.search?.haystack ?? "").includes(needle),
  );
  // Whether the current tab is empty because a search/tag narrowed it there,
  // as against genuinely holding nothing — the two need different copy below.
  const searching = needle !== "";

  // --- Arrival highlight, part 2: blink the row a notification pointed at ---
  //
  // A filter narrows the tab to the right KIND; in a list of forty routes it
  // does not say which one. So the row blinks three times and the list scrolls
  // to it, and then it is an ordinary row again — nothing persists, because a
  // highlight that outstays the glance becomes a second selection state to
  // reason about.
  //
  // IT WAITS FOR THE ROW. Blinking on arrival looked right until the GeoPDF
  // case, where the account's job list is fetched on a tap rather than on mount
  // and the target simply was not on screen yet — and the same is true of a
  // just-shared waypoint that has not finished syncing. So the trigger is the
  // row APPEARING, per arrival, which covers all three lists it could be in.
  const highlightPresent =
    highlightKey != null &&
    (visibleItems.some((item) => item.key === highlightKey) ||
      downloadableJobs.some(
        (job) => savedOverlayKey(job.jobId) === highlightKey,
      ));
  const pulsedForNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!highlightPresent || pulsedForNonce.current === highlightNonce) return;
    pulsedForNonce.current = highlightNonce;
    setPulsingKey(highlightKey);
    scrolledForNonce.current = null;
    pulse.setValue(0);
    // ONE WASH THAT DECAYS, not a blink: fading opacity reads as an alarm
    // rather than as a pointer. This lands the tint fast (the eye needs to catch
    // it), holds it long enough to be seen as a state, then takes a second to
    // let go: "this one", said once.
    Animated.sequence([
      Animated.timing(pulse, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }),
      Animated.delay(500),
      Animated.timing(pulse, {
        toValue: 0,
        duration: 900,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      // Interrupted means something else took the value over; leaving the wash
      // half-lit would strand a tint on the row.
      if (!finished) pulse.setValue(0);
      setPulsingKey(null);
    });
  }, [highlightKey, highlightNonce, highlightPresent, pulse]);

  // The search field itself follows the same "nothing to search" rule the tag
  // rail already did: hidden when the active tab holds no rows, so an empty
  // panel gets the whole screen body.
  const activeCategoryCount = filter === "all" ? items.length : counts[filter];

  // Everything picked that is still in the list, in list order.
  const selectedItems = visibleItems.filter((item) =>
    selectedKeys.includes(item.key),
  );
  const selecting = selectedItems.length > 0;
  const selectedBytes = selectedItems.reduce(
    (sum, item) => sum + item.sizeBytes,
    0,
  );
  const selectableItems = visibleItems.filter((item) => item.delete);

  /** One confirm for the whole batch; the sentence itself is
   *  `bulkDeleteConfirmBody`, which owns every count/kind combination. */
  const deleteSelected = async () => {
    const targets = selectedItems;
    const body = bulkDeleteConfirmBody({
      ...bulkDeleteCounts(targets),
      onDeviceBytes: selectedBytes,
    });
    const ok = await confirm({
      confirmTitle: plural(targets.length, "Delete # item?", "Delete # items?"),
      confirmBody: body,
      confirmLabel: t`Delete`,
      tone: "destructive",
    });
    if (!ok) return;
    // Sequential, and a failure does not abandon the rest: these are
    // independent deletes and stopping at the first one leaves the user
    // guessing which half happened.
    let failures = 0;
    // An item with no delete descriptor cannot be selected in the
    // first place; filtering rather than asserting keeps that true by
    // construction if the selection rule ever changes.
    const removals = targets.flatMap((item) => item.delete ?? []);
    for (const removal of removals) {
      try {
        await removal.run();
      } catch (err) {
        console.error(err);
        failures += 1;
      }
    }
    clearSelection();
    refreshFreeSpace();
    if (failures === 0) {
      info(plural(targets.length, "Deleted # item.", "Deleted # items."));
    } else {
      fail(t`${failures} of ${targets.length} couldn't be deleted.`);
    }
  };

  const deleteItem = useCallback(
    async (item: SavedItem) => {
      const removal = item.delete;
      if (!removal) return;
      const ok = await confirm({
        confirmTitle: removal.confirmTitle,
        confirmBody: removal.confirmBody,
        confirmLabel: t`Delete`,
        tone: "destructive",
      });
      if (!ok) return;
      removal
        .run()
        .then(refreshFreeSpace)
        .catch((err: unknown) => {
          console.error(err);
          fail(messageFromError(err, t`Couldn't delete that.`));
        });
    },
    [fail, refreshFreeSpace],
  );

  /**
   * Hand back something a friend shared with you. Not a delete: the owner keeps
   * theirs, so the button is plain rather than `destructive` and the copy comes
   * from the one source that words this (`removeShareConfirm`).
   */
  const removeSharedItem = useCallback(
    async (item: SavedItem) => {
      const removal = item.removeShare;
      if (!removal) return;
      const ok = await confirm({
        ...removal,
        confirmLabel: t`Remove`,
        tone: "filled",
      });
      if (!ok) return;
      removal
        .run()
        .then(refreshFreeSpace)
        .catch((err: unknown) => {
          console.error(err);
          fail(messageFromError(err, t`Couldn't remove that.`));
        });
    },
    [fail, refreshFreeSpace],
  );

  /** Delete ONE file out of a grouped card (a basemap, a topo layer). */
  const deleteMember = useCallback(
    async (member: { title: string; delete?: () => Promise<unknown> }) => {
      const remove = member.delete;
      if (!remove) return;
      const ok = await confirm({
        confirmTitle: t`Delete ${member.title}?`,
        confirmBody: t`This offline map is removed from the device. The rest of this area stays.`,
        confirmLabel: t`Delete`,
        tone: "destructive",
      });
      if (!ok) return;
      remove()
        .then(refreshFreeSpace)
        .catch((err: unknown) => {
          console.error(err);
          fail(messageFromError(err, t`Couldn't delete that.`));
        });
    },
    [fail, refreshFreeSpace],
  );

  const showOnMap = useCallback(
    (item: SavedItem) => {
      item
        .resolveBbox()
        .then((bbox) => {
          if (!bbox) {
            fail(t`This one has no saved location to show.`);
            return;
          }
          onOpenMap(bbox, item.focusBasemapId, {
            category: item.category,
            key: item.key,
          });
        })
        .catch((err: unknown) => {
          console.error(err);
          fail(t`Couldn't work out where this is.`);
        });
    },
    [fail, onOpenMap],
  );

  /**
   * A tap on a card: open the thing. Everything saved lives on the map, so that
   * is "Show on map"; one with no place to show falls back to its ⋯ sheet
   * rather than pressing to nothing.
   */
  const openItem = useCallback(
    (item: SavedItem) => {
      if (item.locatable) showOnMap(item);
      else openItemSheet(item.key);
    },
    [openItemSheet, showOnMap],
  );

  /** A topo that is on the account but not the phone: fit to its footprint, layers on. */
  const showJobOnMap = useCallback(
    (job: { jobId: string; bbox: Bbox | null }) => {
      if (!job.bbox) {
        fail(t`This one has no saved location to show.`);
        return;
      }
      onOpenMap(job.bbox, undefined, {
        category: "overlay",
        key: savedOverlayKey(job.jobId),
      });
    },
    [fail, onOpenMap],
  );

  const menuItem = items.find((item) => item.key === menuItemKey) ?? null;
  // A route's overflow is the SAME sheet the map shows, so the two surfaces
  // cannot offer different verbs for the same object (DESIGN.md) — rename,
  // sharing and the stats are all sub-modes of that sheet, so there is nothing
  // left for this screen to hand back to.
  const menuRoute =
    menuItem?.category === "route"
      ? ((routes.data ?? []).find((route) => route.id === menuItem.key) ?? null)
      : null;
  const showRouteSheet = menuRoute !== null;
  // A recorded track and an imported file each open the SAME sheet the map
  // opens when their line is tapped, so the two surfaces cannot offer different
  // verbs for one object (DESIGN.md). Only the kinds with no map tap surface
  // at all — regions, LiDAR overlays, GeoPDFs, waypoints — still go through the
  // generic sheet below.
  const menuTrack =
    menuItem?.category === "track"
      ? (savedTracks.find((track) => track.id === menuItem.key) ?? null)
      : null;
  const showTrackSheet = menuTrack !== null;
  const menuImport =
    menuItem?.category === "import"
      ? (imports.find((imported) => imported.id === menuItem.key) ?? null)
      : null;
  const showImportSheet = menuImport !== null;
  // THE sharing panel: one component for both verbs and every kind, the same
  // one the route sheet, the track sheet, the map's waypoint sheet and the
  // place screen render. Which verb it is showing follows the sub-mode, and
  // the wording follows from that — a copy cannot be taken back, a share can.
  const sharePanel = useSharePanel({
    target:
      menuMode === "sendCopy" && menuItem?.sendCopy
        ? { kind: "copy", sendCopy: menuItem.sendCopy }
        : menuItem?.share
          ? {
              kind: "entity",
              entityType: menuItem.share.entityType,
              entityId: menuItem.share.entityId,
              promise: menuItem.share.promise,
            }
          : null,
    itemLabel: menuItem?.title ?? "",
    online,
    enabled: menuItem != null,
    active: menuMode === "share" || menuMode === "sendCopy",
    onSent: (count: number) => {
      closeItemSheet();
      info(
        plural(count, "Sent a copy to # friend.", "Sent a copy to # friends."),
      );
    },
  });

  // A recording made on another device: the only synced file the inline sheet
  // opens for. Its stats and exports read the file, fetched once if need be.
  const menuRecording =
    remoteTracks.find((file) => file.id === menuItemKey) ?? null;
  const recordingFileRowProps =
    menuRecording?.localDisplayPath === null && !online
      ? { disabled: true, subtitle: t`Needs a connection` }
      : {};

  // The place picker for a recording made on another device, as a sub-mode of
  // the inline sheet: the same panel the track sheet renders for one made here.
  const placePicker = usePlacePicker({
    source: "file",
    active: menuMode === "link",
    attach: async (placeId) => {
      if (!menuItem?.placeRoutes)
        throw new Error("This recording has no line to link.");
      const drafts = await menuItem.placeRoutes();
      info(routesAdded(await addRoutesToPlace(placeId, drafts)));
    },
    onDone: closeItemSheet,
    onError: fail,
  });

  // Both verb rows below carry this: offline they dim and say why.
  //
  // The id is the LIVE share's server row, and only the Share row can have one
  // — no kind carries both verbs (a GeoPDF or an import can only be copied, a
  // LiDAR topo can only be shared), so the same props spread onto the Send a
  // copy row below never gate it on an upload it does not need.
  const shareRowProps = useShareRowProps(online, menuItem?.share?.entityId);

  // The selection, as the bulk panel's triage takes it. A Saved selection is
  // the one that genuinely MIXES: on the All tab it can hold a waypoint (a
  // live share), a recorded track (a copy, for keeps), a downloaded region
  // (neither) and a route shared WITH this user, all picked in one gesture —
  // which is why the mechanism is never the user's choice and why the panel
  // says which rows went which way before it runs.
  const shareCandidates = selectedItems.map((item) => ({
    key: item.key,
    ...(item.sharedWithYou ? { sharedWithYou: item.sharedWithYou } : {}),
    ...(item.share ? { share: item.share } : {}),
    ...(item.sendCopy ? { sendCopy: item.sendCopy } : {}),
  }));

  return (
    <View style={styles.screen}>
      {/* The storage summary is the hero; once the list scrolls it folds to
          the title row (and the bulk bar, which takes its slot while picking),
          and the chips and search stay pinned under it. */}
      <CollapsingHeader collapse={heroCollapse}>
        <CollapsingHero collapse={heroCollapse}>
          {(compact) => (
            <Hero
              compact={compact}
              value={formatBytes(usedBytes)}
              valueSuffix={
                freeBytes != null
                  ? t`used · ${formatBytes(freeBytes)} free`
                  : t`used`
              }
              // The pinned row names the filter even when it is compact (an Inbox
              // tap lands on Routes).
              title={(() => {
                const name = savedFilterTitle(filter);
                return compact
                  ? compactHeroTitle(name, activeCategoryCount)
                  : name;
              })()}
              titleNumberOfLines={2}
              actions={
                <Button
                  label={t`Add`}
                  icon="addSaved"
                  compact
                  onPress={() => setAddSheetOpen(true)}
                />
              }
            >
              {selecting ? (
                <SelectionBar
                  countLabel={
                    selectedBytes > 0
                      ? plural(
                          selectedItems.length,
                          "# item selected · {0}",
                          "# items selected · {0}",
                          formatBytes(selectedBytes),
                        )
                      : plural(
                          selectedItems.length,
                          "# item selected",
                          "# items selected",
                        )
                  }
                  // "Everything" means everything a selection can act on — a shared
                  // route or waypoint is skipped rather than picked and then refused.
                  showSelectAll={selectedItems.length < selectableItems.length}
                  extra={
                    <BulkShareButton
                      online={online}
                      onPress={() => setBulkShareOpen(true)}
                    />
                  }
                  onClear={clearSelection}
                  onSelectAll={() =>
                    setSelectedKeys(selectableItems.map((item) => item.key))
                  }
                  onDelete={deleteSelected}
                />
              ) : compact ? undefined : (
                <>
                  {/* One kind on the phone: its legend would say the line above again. */}
                  <Meter
                    segments={segments}
                    legend={segments.filter((s) => s.value > 0).length > 1}
                  />
                  {/* Offline is a normal state here — everything already on the device
                still works — so it sits beside what is still waiting to leave
                rather than reading as an error. */}
                  <SyncStatusPills
                    online={online}
                    pendingCount={pendingCount}
                  />
                </>
              )}
            </Hero>
          )}
        </CollapsingHero>

        {/* Pinned with the hero (shared/DESIGN.md: only the list scrolls). */}
        <View style={styles.pinnedRail}>
          <View style={styles.rail}>
            <ChipRail
              options={filterOptions}
              value={filter}
              onChange={selectFilter}
              scroll
            />
            {/* A name search on every tab — every category carries a
              `search.haystack`. Nothing to search: the field is hidden with
              nothing on the phone, and the empty panel gets the whole screen
              body. */}
            {activeCategoryCount > 0 ? (
              // The field carries its own right pad because the rail has none —
              // the category chips are meant to scroll off the edge, an input
              // running into it just looks clipped.
              <View style={styles.searchField}>
                <SearchField
                  label={searchCopy(filter).label}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  // Narrowing the list mid-selection could scroll a selected row
                  // out of view or drop it out of the visible set entirely — the
                  // same reason changing category clears the selection outright
                  // (selectFilter). The field stays visible but inert, rather
                  // than losing what was typed. It also GREYS OUT — a
                  // live-looking field that silently eats taps read as broken,
                  // not as "not now".
                  editable={!selecting}
                />
              </View>
            ) : null}
          </View>
        </View>
      </CollapsingHeader>

      <HeroScrollView
        style={heroCollapse.listStyle}
        {...heroCollapse.scrollProps}
        contentContainerStyle={[styles.body, heroCollapse.inset()]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {activeOp ? (
          <Row
            title={activeOp.label}
            subtitle={
              activeOp.fraction != null
                ? `${Math.round(activeOp.fraction * 100)}%`
                : t`Working…`
            }
            icon="saveOffline"
            hue={assetHue[activeOp.category]}
            progress={activeOp.fraction ?? 0}
          />
        ) : null}

        {/* A running GeoPDF import, as a card the user can walk away from.
            Separate from `activeOp` above rather than folded into it: this one
            is not owned by this screen, so it must survive the screen
            unmounting and be here again when the user comes back. */}
        {importRun && showsGeoPdfRunCard(filter) ? (
          <Row
            title={importRun.label}
            subtitle={geoPdfRunSubtitle(
              GEOPDF_PHASE_LABEL[importRun.phase],
              importRun,
            )}
            icon="geoPdf"
            hue={assetHue.geoPdf}
            progress={importRun.fraction ?? 0}
            right={
              <IconButton
                icon="close"
                // Honest about which half of the run this reaches: the token is
                // read between rasteriser batches, so during the front phases
                // there is nothing yet for it to interrupt.
                accessibilityLabel={t`Cancel this import`}
                onPress={cancelGeoPdfImportRun}
                disabled={!CANCELLABLE_PHASES.includes(importRun.phase)}
                disabledReason={t`Can't be cancelled at this step`}
              />
            }
          />
        ) : null}

        {/* Downloading regions, one card per run, at the top of the Regions
            and All filters. Same shape as the GeoPDF import card. */}
        {showsDownloads && downloadGroups.length > 0 ? (
          <>
            {downloadGroups.map((group) => (
              <Row
                key={group.groupId}
                title={group.label || t`Saving maps`}
                subtitle={regionGroupStatusLine(group)}
                icon="saveOffline"
                hue={group.settled ? theme.warning : assetHue.region}
                progress={group.fraction}
                right={
                  <View style={styles.rowActions}>
                    {group.settled && retryableJobs(group.jobs).length > 0 ? (
                      <Button
                        label={t`Try again`}
                        variant="outlineAccent"
                        compact
                        onPress={() => {
                          for (const job of retryableJobs(group.jobs))
                            resumeRegionDownload(job.spec.id);
                        }}
                      />
                    ) : null}
                    <IconButton
                      icon="close"
                      accessibilityLabel={t`Stop saving these maps`}
                      onPress={() => confirmStopGroup(group)}
                    />
                    <IconButton
                      icon="overflow"
                      accessibilityLabel={
                        group.label
                          ? t`Layers in ${group.label}`
                          : t`Layers in this download`
                      }
                      onPress={() => setDownloadSheetId(group.groupId)}
                    />
                  </View>
                }
              />
            ))}
            <Text
              style={styles.downloadNote}
            >{t`Downloads keep going after you leave Logjam GPS.`}</Text>
          </>
        ) : null}

        {showsDownloads && orphans.length > 0 ? (
          <>
            {orphanGroups.map((group) => (
              <Row
                key={group.groupId}
                title={group.label}
                subtitle={t`Didn't finish · some map data is already saved`}
                icon="saveOffline"
                hue={theme.warning}
                right={
                  <View style={styles.rowActions}>
                    <Button
                      label={t`Resume`}
                      variant="outlineAccent"
                      compact
                      onPress={() => resumeOrphan(group)}
                    />
                    <IconButton
                      icon="delete"
                      color={theme.warning}
                      accessibilityLabel={t`Discard the unfinished download ${group.label}`}
                      onPress={() => discardOrphan(group)}
                    />
                  </View>
                }
              />
            ))}
          </>
        ) : null}

        {visibleItems.length === 0 &&
        !activeOp &&
        !(importRun && showsGeoPdfRunCard(filter)) &&
        (!showsDownloads ||
          (downloadGroups.length === 0 && orphans.length === 0)) ? (
          <EmptyPanel
            filter={filter}
            online={online}
            // The action that fills THIS tab, not the menu of everything —
            // an empty GeoPDF tab knows exactly which flow it is missing, and
            // making the user pick it out of a list again is a step that
            // answers a question they already answered by being here.
            // Withheld while a search/tag narrowed the tab to nothing: the
            // fix there is to clear the search, not add another item.
            action={searching ? null : emptyAction}
            searching={searching}
          />
        ) : null}

        {visibleItems.map((item) => {
          const picked = selectedKeys.includes(item.key);
          return (
            <PulseSlot
              key={item.key}
              active={pulsingKey === item.key}
              opacity={pulse}
              onMeasure={scrollToPulse}
            >
              <Row
                title={item.title}
                subtitle={item.subtitle}
                icon={CATEGORY_META[item.category].icon}
                hue={
                  item.update?.running?.settled || item.warn
                    ? theme.warning
                    : assetHue[item.category]
                }
                progress={
                  item.update?.running && !item.update.running.settled
                    ? item.update.running.fraction
                    : undefined
                }
                selected={picked}
                // While selecting, an asset this user may not delete (a shared
                // route or waypoint) is greyed out — the same dead look an
                // account-gated row gets — rather than offered and then refused.
                disabled={selecting && !item.delete}
                // Press and hold starts a selection anywhere; once one is running a
                // plain tap toggles. Outside the mode a tap OPENS the thing: every
                // kind here lives on the map, so that is "Show on map" (the card
                // never presses to nothing). The rest of its verbs are in the ⋯.
                onLongPress={() => selectItem(item)}
                onPress={
                  selecting ? () => selectItem(item) : () => openItem(item)
                }
                rightBelow
                /* ONE trailing slot for both modes, and every child of it keeps its
                place when the mode changes. The circle takes the ⋯ button's 40pt box
                rather than replacing it, and the pill stays put while buttons stop
                responding; keeping slot width prevents row resizing and list jumps
                when entering selection mode. */
                right={
                  <View style={styles.rowActions}>
                    {item.sizeBytes > 0 ? (
                      <Text style={styles.size}>
                        {formatBytes(item.sizeBytes)}
                      </Text>
                    ) : null}
                    {item.pill ? (
                      <StatusPill
                        label={item.pill.label}
                        tone={item.pill.tone}
                      />
                    ) : null}
                    {/* Shared out, by the same argument as the cloud below: the
                    row's own fan-out is a fact the user is not asking about
                    while scanning, and "Shared with 3" spelled out down a list
                    eats the title's width to say it. The count survives in the
                    screen-reader label and on the sharing sheet behind ⋯.
                    Muted, not accent: this is information, not a state to fix. */}
                    {item.sharedWithCount ? (
                      <Icon
                        idea="friends"
                        size={15}
                        color={theme.textMuted}
                        label={sharedWithLabel(item.sharedWithCount)}
                      />
                    ) : null}
                    {/* Backed up. A glyph rather than a pill: it is on most rows
                    most of the time, and a word repeated down a list stops
                    being read. It marks the POSITIVE — a row with no cloud is
                    on this phone only, which is the ordinary state of a
                    downloaded map and needs no announcement. LAST of the
                    glyphs, so the column it sits in is the same on every row;
                    the share glyph appearing on some rows must not push it. */}
                    {/* Quiet when done, an up-arrow while it still has to go. */}
                    {item.backedUp ? (
                      <Icon
                        idea="sync"
                        size={15}
                        color={theme.textMuted}
                        label={t`Backed up to your account`}
                      />
                    ) : item.waitingToSync ? (
                      <Icon
                        idea="uploading"
                        size={15}
                        color={theme.text}
                        label={t`Waiting to sync`}
                      />
                    ) : null}
                    {item.update?.running?.settled &&
                    retryableJobs(item.update.running.jobs).length > 0 &&
                    !selecting ? (
                      <Button
                        label={t`Try again`}
                        variant="outlineAccent"
                        compact
                        onPress={() => {
                          for (const job of retryableJobs(
                            item.update?.running?.jobs ?? [],
                          ))
                            resumeRegionDownload(job.spec.id);
                        }}
                      />
                    ) : null}
                    {item.update?.running && !selecting ? (
                      <IconButton
                        icon="close"
                        accessibilityLabel={t`Stop updating ${item.title}`}
                        onPress={() => {
                          const run = item.update?.running;
                          if (run) confirmStopGroup(run);
                        }}
                      />
                    ) : null}
                    {item.inlineAction ? (
                      <IconButton
                        icon={item.inlineAction.icon}
                        accessibilityLabel={item.inlineAction.label}
                        color={theme.accent}
                        // Inert while picking — the row's own tap is the verb now —
                        // but still rendered, because its absence would resize the
                        // row (see the note above).
                        disabled={selecting}
                        disabledReason={t`Tap the row to pick it`}
                        onPress={item.inlineAction.onPress}
                      />
                    ) : null}
                    {selecting ? (
                      // The ⋯ button's box, holding the checkbox. No circle at all
                      // on a row that cannot be picked — an empty checkbox is a
                      // promise that tapping it does something — but the box stays,
                      // so an unpickable row is still the height it was.
                      <SelectionMark
                        selected={picked}
                        selectable={item.delete != null}
                      />
                    ) : (
                      <IconButton
                        icon="overflow"
                        accessibilityLabel={t`Actions for ${item.title}`}
                        onPress={() => openItemSheet(item.key)}
                      />
                    )}
                  </View>
                }
              />
            </PulseSlot>
          );
        })}

        {/* The account's overlay catalogue is a background fetch, so its
            failure is only worth reporting inside the filter that needs it. */}
        {filter === "overlay" && overlaysQuery.error ? (
          <Row
            title={t`Couldn't reach Logjam`}
            subtitle={t`Your saved overlays still work offline.`}
            icon="offline"
            hue={theme.warning}
            right={
              <IconButton
                icon="refresh"
                accessibilityLabel={t`Try loading your overlays again`}
                color={theme.accent}
                onPress={overlaysQuery.refetch}
              />
            }
          />
        ) : null}

        {/* The one list of things NOT on the device: server-side LiDAR topo
            overlays this account can pull down. Scoped to this filter so "All"
            stays an inventory of what is actually here. */}
        {filter === "overlay" && downloadableJobs.length > 0 ? (
          <>
            <SectionHeader title={t`Available to download`} />
            {downloadableJobs.map((job) => (
              // The same key a downloaded topo's row carries, so a "LiDAR map
              // ready" notification points at the job whichever side of the
              // download it is currently on.
              <PulseSlot
                key={job.jobId}
                active={pulsingKey === savedOverlayKey(job.jobId)}
                opacity={pulse}
                onMeasure={scrollToPulse}
              >
                <Row
                  title={job.label}
                  onPress={() => showJobOnMap(job)}
                  // "Not on this device" restated the section header it sits
                  // under; the layer count does not.
                  subtitle={
                    lidarReady
                      ? plural(job.missing.length, "# layer", "# layers")
                      : t`Connect to download`
                  }
                  icon="lidar"
                  hue={assetHue.overlay}
                  right={
                    <IconButton
                      icon="saveOffline"
                      accessibilityLabel={t`Save ${job.label} for offline use`}
                      color={theme.accent}
                      disabled={!lidarReady || overlayBusyKey != null}
                      disabledReason={lidarWhyNot}
                      onPress={() => handleSaveOverlayJob(job)}
                    />
                  }
                />
              </PulseSlot>
            ))}
          </>
        ) : null}
      </HeroScrollView>

      {importFlow.sheet}

      {/* Share the whole selection — the same sheet the Places screen opens,
          so the two cannot word a bulk share differently. */}
      <BulkShareSheet
        visible={bulkShareOpen}
        selection={shareCandidates}
        online={online}
        onClose={() => setBulkShareOpen(false)}
        onDone={(report) => {
          setBulkShareOpen(false);
          clearSelection();
          if (report.tone === "error") fail(report.text);
          else info(report.text);
        }}
      />

      <BottomSheet
        visible={addSheetOpen}
        // Choices only: nothing typed to lose.
        discard={null}
        onClose={() => setAddSheetOpen(false)}
        title={t`Add to this device`}
      >
        {/* NO SUBTITLES. Every row here names a verb and an object — "Import a
            file" — and a second line explaining that a file comes from
            this phone's storage is a sentence nobody needed twice. Order is
            the filter rail's (CATEGORY_ORDER), with each kind's own-device
            source above its account one. */}
        <View style={styles.sheetBody}>
          <Row
            title={t`Save an offline map`}
            icon="map"
            hue={assetHue.region}
            disabled={!online}
            onPress={() => {
              setAddSheetOpen(false);
              onDownloadRegion();
            }}
          />
          <Row
            title={WAY_IMPORT.file}
            icon="upload"
            onPress={
              importBusy
                ? undefined
                : () => {
                    setAddSheetOpen(false);
                    void handleImportFile();
                  }
            }
          />
          {/* Not up with the regions: this is something you made on the web and
              are pulling down, which is less like a basemap download. */}
          <Row
            title={t`Sharpened areas from my account`}
            icon="lidar"
            hue={assetHue.overlay}
            {...capabilityRowProps("lidarOverlays", accountState, online)}
            onPress={
              lidarReady
                ? () => {
                    setAddSheetOpen(false);
                    setFilter("overlay");
                  }
                : undefined
            }
          />
          {/* The two that are not "add a file" but "go and make one". They live
              here because this sheet is the answer to "how do I get something
              onto this device", and a user who has never drawn a route has no
              reason to know the pen lives on the map. Both hand over to the
              map: arming either needs the location prompt, which cannot be
              raised from an open sheet (DESIGN.md). */}
          <Row
            title={t`Record a track`}
            icon="track"
            hue={assetHue.track}
            onPress={() => {
              setAddSheetOpen(false);
              onRecordTrack();
            }}
          />
          <Row
            title={t`Draw a route`}
            icon="draw"
            hue={assetHue.route}
            onPress={() => {
              setAddSheetOpen(false);
              onDrawRoute();
            }}
          />
        </View>
      </BottomSheet>

      <BottomSheet
        visible={
          menuItem != null &&
          !showRouteSheet &&
          !showTrackSheet &&
          !showImportSheet
        }
        // A rename is the one typed thing here; the verbs are choices.
        discard={
          menuMode === "rename" && renameDirty
            ? abandonConfirm("name", false)
            : null
        }
        onClose={
          menuMode === "link" || menuMode === "stats"
            ? () => setMenuMode("actions")
            : closeItemSheet
        }
        title={
          menuItem == null
            ? ""
            : menuMode === "rename"
              ? renameTitle(menuItem.category)
              : menuMode === "sendCopy" || menuMode === "share"
                ? sharePanel.title
                : menuMode === "link"
                  ? t`Link to a place`
                  : menuItem.title
        }
        // The sharing sub-modes go BACK to the actions list; a plain rename
        // closes instead.
        onBack={
          menuMode === "share" ||
          menuMode === "sendCopy" ||
          menuMode === "link" ||
          menuMode === "stats"
            ? () => setMenuMode("actions")
            : undefined
        }
        // The send button is pinned rather than sitting under the friend list
        // (DESIGN.md): a confirm that scrolls away leaves the drag handle as
        // the only exit, and the handle means discard.
        footer={menuMode === "sendCopy" ? sharePanel.footer : undefined}
        header={menuMode === "link" ? placePicker.header : undefined}
      >
        <View style={styles.sheetBody}>
          {menuItem == null ? null : menuMode === "rename" ? (
            <RenameForm
              onDirtyChange={setRenameDirty}
              initialName={menuItem.title}
              onSubmit={(changed) => {
                const target = menuItem;
                if (changed.name && target.rename) {
                  target.rename(changed.name).catch((err: unknown) => {
                    console.error(err);
                    fail(messageFromError(err, t`Couldn't rename that.`));
                  });
                }
                closeItemSheet();
              }}
            />
          ) : (menuMode === "sendCopy" && menuItem.sendCopy) ||
            (menuMode === "share" && menuItem.share) ? (
            sharePanel.body
          ) : menuMode === "link" ? (
            placePicker.body
          ) : menuMode === "stats" && menuRecording ? (
            <>
              {menuItem.recorded ? (
                <Text style={styles.note}>{menuItem.recorded}</Text>
              ) : null}
              <RecordingFileStats
                file={menuRecording}
                color={menuRecording.color ?? TRACK_COLORS[0]}
              />
            </>
          ) : (
            <>
              {menuItem.recorded ? (
                <Text style={styles.note}>{menuItem.recorded}</Text>
              ) : null}
              {menuItem.locatable ? (
                <Row
                  title={wayVerbLabel("show", "gps")}
                  icon={wayVerbIcon("show")}
                  hue={assetHue[menuItem.category]}
                  onPress={() => {
                    const target = menuItem;
                    closeItemSheet();
                    showOnMap(target);
                  }}
                />
              ) : null}
              {/* A track in the account that was recorded elsewhere: the same
                  verb, word and glyph as a recording made here, first after
                  the one that goes to the line. Its file is fetched once if
                  it is not on this phone, so offline it says why it waits. */}
              {menuItem.logTrip ? (
                <Row
                  title={wayVerbLabel("logTrip", "gps")}
                  icon={wayVerbIcon("logTrip")}
                  hue={assetHue[menuItem.category]}
                  subtitle={
                    menuItem.logTrip.needsConnection && !online
                      ? t`Needs a connection`
                      : undefined
                  }
                  disabled={menuItem.logTrip.needsConnection && !online}
                  onPress={() => {
                    const source = menuItem.logTrip;
                    closeItemSheet();
                    if (source) setLoggingTrack(source);
                  }}
                />
              ) : null}
              {menuRecording ? (
                <>
                  <ColourField
                    icon="colour"
                    hue={assetHue.track}
                    label={t`Colour`}
                    palette={TRACK_COLORS}
                    value={menuRecording.color ?? TRACK_COLORS[0]}
                    nameOf={trackColorName}
                    onChange={(swatch) => {
                      menuItem.setColor?.(swatch).catch((err: unknown) => {
                        console.error(err);
                        fail(
                          messageFromError(
                            err,
                            t`Couldn't update track colour.`,
                          ),
                        );
                      });
                    }}
                  />
                  <Row
                    title={t`View stats`}
                    subtitle={t`Distance, climb, pace and profiles`}
                    icon="stats"
                    hue={assetHue.track}
                    {...recordingFileRowProps}
                    onPress={() => setMenuMode("stats")}
                  />
                </>
              ) : null}
              {menuItem.placeRoutes ? (
                <Row
                  title={t`Link to a place`}
                  subtitle={t`As a route on that place`}
                  icon="link"
                  hue={assetHue.route}
                  onPress={() => setMenuMode("link")}
                />
              ) : null}
              {menuRecording
                ? menuItem.exports?.map((option) => (
                    <Row
                      key={option.title}
                      title={option.title}
                      icon="export"
                      hue={theme.neutral}
                      {...recordingFileRowProps}
                      onPress={() => {
                        closeItemSheet();
                        option.run().then(
                          // Null: backed out of the folder picker.
                          (filename) => {
                            if (filename) info(savedMessage(filename));
                          },
                          (err: unknown) => {
                            if (err instanceof ExportUnsupportedError) {
                              fail(err.message);
                              return;
                            }
                            console.error(err);
                            fail(t`Couldn't save that file.`);
                          },
                        );
                      }}
                    />
                  ))
                : null}
              {/* "Share", not "Send a copy": this hands a friend a LIVE view of
                  the owner's record that the owner can revoke. The file kinds
                  get the other verb, and the two must not read alike. Absent on
                  anything shared WITH this user — the API refuses it. */}
              {menuItem.share ? (
                <Row
                  title={t`Share`}
                  icon="shareFriend"
                  hue={theme.neutral}
                  {...shareRowProps}
                  onPress={() => setMenuMode("share")}
                />
              ) : null}
              {/* The OTHER verb, and deliberately not a variant of the one
                  above: a copy leaves this device for good. Neither row
                  explains itself here — "Send" and "Share" are one word apart
                  and the difference is permanent, so it is stated in the
                  panel's promise banner, where the user is about to act on it,
                  rather than twice in two voices. */}
              {menuItem.sendCopy ? (
                <Row
                  title={t`Send a copy`}
                  icon="send"
                  hue={theme.neutral}
                  {...shareRowProps}
                  onPress={() => setMenuMode("sendCopy")}
                />
              ) : null}
              {/* Absent on a shared route: shared items are read-only and cannot be renamed. */}
              {menuItem.rename ? (
                <Row
                  title={t`Rename`}
                  icon="edit"
                  hue={theme.neutral}
                  onPress={() => setMenuMode("rename")}
                />
              ) : null}
              {menuItem.update ? (
                <Row
                  title={t`Update`}
                  icon="refresh"
                  hue={assetHue[menuItem.category]}
                  subtitle={
                    menuItem.update.busy
                      ? t`Updating…`
                      : menuItem.update.savedLabel
                  }
                  disabled={menuItem.update.busy}
                  onPress={() => {
                    const target = menuItem.update;
                    closeItemSheet();
                    target
                      ?.run()
                      .then((refused) => {
                        if (refused) fail(refused);
                      })
                      .catch((err: unknown) => {
                        console.error(err);
                        fail(
                          messageFromError(err, t`Couldn't start the update.`),
                        );
                      });
                  }}
                />
              ) : null}
              {/* The update's files, one row each, with pause/resume/stop and
                  the reason one failed: what the run card's sheet shows a first
                  save. */}
              {menuItem.update?.running ? (
                <>
                  <SectionHeader title={t`Updating`} />
                  {menuItem.update.running.jobs.map((job) => (
                    <RegionDownloadRow key={job.spec.id} job={job} />
                  ))}
                </>
              ) : null}
              {/* A recording made on another device also reaches this sheet and
                  is synced, so the label comes from the descriptor. */}
              {menuItem.delete ? (
                <Row
                  title={deleteLabel(menuItem.delete, menuItem.members?.length)}
                  icon="delete"
                  hue={theme.warning}
                  onPress={() => {
                    const target = menuItem;
                    closeItemSheet();
                    deleteItem(target);
                  }}
                />
              ) : null}
              {/* Two DIFFERENT verbs on a shared topo, and the row above is not
                  the one that ends the share: deleting the downloaded layers
                  frees the space and leaves the overlay still granted to this
                  account, ready to download again. This is the one that hands
                  it back — and because the layers on the handset would then be
                  a map nothing can grant, it takes them with it (the confirm
                  says so). */}
              {menuItem.removeShare ? (
                <Row
                  title={t`Remove from my account`}
                  icon="hide"
                  hue={theme.warning}
                  {...shareRowProps}
                  onPress={() => {
                    const target = menuItem;
                    closeItemSheet();
                    removeSharedItem(target);
                  }}
                />
              ) : null}
              {/* What this card is actually made of — the area's basemaps, the
                  topo job's layers — each with its own size and its own
                  delete, so one map can go without losing the rest. */}
              {menuItem.members && menuItem.members.length > 1 ? (
                <>
                  <SectionHeader title={t`Includes`} />
                  {menuItem.members.map((member) => (
                    <Row
                      key={member.id}
                      title={member.title}
                      icon={CATEGORY_META[menuItem.category].icon}
                      hue={assetHue[menuItem.category]}
                      right={
                        <View style={styles.rowActions}>
                          <Text style={styles.size}>
                            {formatBytes(member.sizeBytes)}
                          </Text>
                          {member.delete ? (
                            <IconButton
                              icon="delete"
                              accessibilityLabel={t`Delete ${member.title} from device`}
                              color={theme.warning}
                              onPress={() => {
                                closeItemSheet();
                                deleteMember(member);
                              }}
                            />
                          ) : null}
                        </View>
                      }
                    />
                  ))}
                </>
              ) : null}
            </>
          )}
        </View>
      </BottomSheet>

      {/* Tracks and imports open the SAME sheet the map opens on their line —
          one verb list per kind, and the only row this surface adds is "Show on
          map" (DESIGN.md). Both hand their bbox straight to `onOpenMap` with
          this row's reveal, rather than going back through `showOnMap`, which
          would resolve the same extent a second time. */}
      <TrackOptionsSheet
        track={menuTrack}
        visible={showTrackSheet}
        onClose={closeItemSheet}
        onShowOnMap={(bbox) => {
          if (menuTrack) {
            onOpenMap(bbox, undefined, {
              category: "track",
              key: menuTrack.id,
            });
          }
        }}
        onContinueRecording={(track) => onContinueRecording(track.id)}
        onLogTrip={setLoggingTrack}
        onInfo={info}
        onError={fail}
      />

      <LogTripFromTrackSheet
        track={loggingTrack}
        onClose={() => setLoggingTrack(null)}
        onSaved={info}
      />

      <ImportOptionsSheet
        imported={menuImport}
        visible={showImportSheet}
        onClose={closeItemSheet}
        onShowOnMap={(bbox) => {
          if (menuImport) {
            onOpenMap(bbox, undefined, {
              category: "import",
              key: menuImport.id,
            });
          }
        }}
        onInfo={info}
        onError={fail}
      />

      <RouteOptionsSheet
        route={menuRoute}
        visible={showRouteSheet}
        onClose={closeItemSheet}
        onShowOnMap={() => {
          const target = menuItem;
          closeItemSheet();
          if (target) showOnMap(target);
        }}
        onEdit={() => {
          const routeId = menuRoute?.id;
          closeItemSheet();
          if (routeId) onEditRoute(routeId);
        }}
        onOpenPlace={onOpenPlace}
        onInfo={info}
        onError={fail}
      />

      {/* The run's jobs, one row each: which basemap, how far in, and
          pause/resume/stop. Kept behind the card's ⋯ rather than expanded
          under it — see the comment on `downloadSheetId`. */}
      <BottomSheet
        visible={downloadSheetGroup != null}
        // Choices only: nothing typed to lose.
        discard={null}
        onClose={() => setDownloadSheetId(null)}
        title={downloadSheetGroup?.label || t`Saving maps`}
      >
        <View style={styles.sheetBody}>
          {downloadSheetGroup?.jobs.map((job) => (
            <RegionDownloadRow key={job.spec.id} job={job} />
          ))}
          <Text
            style={styles.downloadNote}
          >{t`Downloads keep going after you leave Logjam GPS.`}</Text>
        </View>
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

// Per-filter empty states: each one names the thing that is missing and offers
// the action that fixes it, rather than a shared grey "nothing here".
function EmptyPanel({
  filter,
  online,
  action,
  searching,
}: {
  filter: Category | "all";
  online: boolean;
  /** The one thing that fills this tab, or null where the tab is already it. */
  action: SavedAction | null;
  /** The tab has rows, but a search narrowed all of them out — a
   *  different message from the tab genuinely holding nothing, same
   *  pattern as `usePlacePicker`'s "No place of yours matches that." */
  searching: boolean;
}) {
  // An empty panel is where someone works out whether a feature is missing or
  // merely unused — so for the two account-backed categories it must say which.
  const isGuest = useAccountState().accountState === "guest";
  const copy: Record<Category | "all", { title: string; hint: string }> = {
    route: {
      title: t`No routes yet`,
      hint: t`Draw one with the draw tool, or on Logjam Web.`,
    },
    all: {
      title: t`Nothing saved yet`,
      hint: t`Places need maps that work with no signal. Save an offline map before you leave town.`,
    },
    region: {
      title: t`No offline map`,
      hint: t`Without an offline map the map is blank once you lose signal.`,
    },
    overlay: {
      title: t`No sharpened areas here`,
      hint: isGuest
        ? t`Logjam Web makes sharpened areas, and they need a Logjam account.`
        : online
          ? t`Save the sharpened areas you make on Logjam Web for offline use.`
          : t`Connect to see the sharpened areas on your account.`,
    },
    geoPdf: {
      title: t`No GeoPDF maps`,
      hint: t`Import a GeoPDF from this phone's storage.`,
    },
    import: {
      title: t`No imported files`,
      hint: t`Bring in GPX, KML or GeoJSON from another app to see it on the map.`,
    },
    track: {
      title: t`No recorded tracks`,
      hint: t`Tracks you record on the Map tab are saved here.`,
    },
  };
  const { title, hint } = searching
    ? {
        title: searchCopy(filter).noMatch,
        hint: t`Try a different search.`,
      }
    : copy[filter];
  return (
    <EmptyState
      title={title}
      hint={hint}
      action={
        action
          ? {
              label: action.label,
              icon: "addSaved",
              onPress: action.onPress,
              disabledReason: action.disabledReason,
            }
          : undefined
      }
    />
  );
}

type SavedAction = {
  label: string;
  onPress: () => void;
  disabledReason?: string;
};

/**
 * The Share sub-mode of the per-item sheet: who has this item, and who else
 * could. Sits beside the place detail screen's Shared-with section on the same
 * `useSharing` hook, so "what does unsharing mean" is worded once (DESIGN.md).
 *
 * Mounted only while the sub-mode is open, which is what makes the hook's load
 * fire on open rather than for every row in the list.
 */
/**
 * The row a notification pointed at, washed in accent for a moment on arrival.
 *
 * A TINT LAID OVER THE CARD, rather than the card's own opacity being animated.
 * Fading the row itself makes it the one thing on screen that is dimmer than
 * everything else, which reads as "disabled" for as long as it lasts; a wash in
 * the colour the app already uses for "this one" reads as selection, and it can
 * decay to nothing instead of having to come back.
 *
 * It renders its child UNTOUCHED when inactive, rather than always wrapping: an
 * extra pair of views per row, paid by every list, to serve the one row in
 * forty that is ever highlighted, is the wrong trade. Swapping the wrapper in
 * and out remounts the row, which costs nothing here — a `Row` holds no state.
 *
 * `onMeasure` is how the list finds the row to scroll to. These rows are direct
 * children of the scroll container's content view, so the `y` in their layout
 * is already the offset to scroll to; nothing has to measure against a ref.
 */
function PulseSlot({
  active,
  opacity,
  onMeasure,
  children,
}: {
  active: boolean;
  opacity: Animated.Value;
  onMeasure: (y: number) => void;
  children: React.ReactNode;
}) {
  const styles = useStyles();

  if (!active) return <>{children}</>;
  return (
    <View onLayout={(event) => onMeasure(event.nativeEvent.layout.y)}>
      {children}
      <Animated.View
        // Never in the way of a tap: the row underneath stays live throughout,
        // so a user who has already found the row can act on it mid-wash.
        pointerEvents="none"
        style={[
          styles.pulseWash,
          // `opacity` runs 0 → 1 and the peak alpha lives here, so the tint can
          // be tuned without touching the animation.
          {
            opacity: opacity.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 0.22],
            }),
          },
        ]}
      />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  // Matches `Row`'s own card radius, so the tint stops where the card does
  // rather than squaring off its corners.
  pulseWash: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.accent,
    borderRadius: radius.lg,
  },
  screen: { flex: 1, backgroundColor: theme.page },
  // Breathing room on both seams: category chips/selection bar → search
  // label, and search input → tag chips. Without it the controls read as one
  // dense block.
  searchField: { paddingTop: spacing(1.5), paddingRight: spacing(2) },
  // Dims the tag rail while selecting, same treatment as TextField's own
  // `disabled` state — a control that still looks pressable but silently
  // no-ops is worse than one that visibly can't be touched.
  railInert: { opacity: opacity.disabled },
  // The chips run off the right edge, so the rail bleeds past `pinnedRail`'s gutter.
  rail: {
    marginHorizontal: -spacing(2),
    paddingLeft: spacing(2),
  },
  // The bottom pad is the gap the list scrolls against, as on Places and Logs.
  pinnedRail: {
    paddingHorizontal: spacing(2),
    paddingTop: spacing(1.5),
    paddingBottom: spacing(1.5),
  },
  body: {
    paddingHorizontal: spacing(2),
    paddingBottom: spacing(4),
    gap: spacing(1),
  },
  rowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
  },
  // IconButton's own box, so the checkbox that stands in for the ⋯ button
  // occupies exactly what it replaced and the row cannot resize on selection.
  size: { ...textRole.caption, color: theme.textMuted },
  sheetBody: { gap: spacing(1) },
  note: { ...muted(theme, textRole.detail) },
  // Same treatment as the map's waypoint sheet hint: a footnote above the
  // verbs, not a warning.
  // Small and honest: the constraint is real, but it is a footnote to the
  // cards above it, not a warning banner.
  downloadNote: {
    ...muted(theme, textRole.meta),
    paddingHorizontal: spacing(0.5),
  },
}));
