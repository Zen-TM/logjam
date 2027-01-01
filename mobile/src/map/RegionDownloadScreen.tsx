// "Save an offline map" — frame an area, pick which maps and how much detail, see
// what it costs, download it.
//
// The screen answers ONE question and answers it in the hero: what is this going
// to cost me? Two stats, size and time, of equal weight and on a fixed-height
// line; everything below is the controls that change them, and they update as
// the user drags an edge or changes the detail level, because the tradeoff
// (bigger area / deeper zoom / more maps) is the entire decision.
//
// The preview draws what the map draws, as the map's switches have it: the
// Terrain group and the sharpened areas a save carries, and the user's own
// pins, routes, tracks, imports and GeoPDFs to aim the frame by. Not the
// weather or the river gauges: neither is saved, and drawing them here would
// say they were. It has no switches of its own, because every save carries
// the whole Terrain group whatever is drawn.
//
// Saving enqueues the jobs FIRST and asks for a name second, over the top of a
// download already running — the tiles do not wait on the keyboard. Progress is
// reported by the Saved tab's Regions filter, not here.
//
// Rotation and pitch are disabled here on purpose: the frame→bbox conversion
// reads the map's axis-aligned visible bounds, which a rotated view invalidates
// (see regionFrame.ts).
//
// PRIVACY: the framed bbox exists in component state and goes to the provider as
// tile coordinates only, as byte ranges of public archives to our CDN, and as
// byte ranges of a sharpened area's private archive to the bucket, through the
// presigned URL the account's list gave (offline/regionDownloads.ts). The one
// Logjam API request is for that list, and it carries no bbox: the bbox never
// reaches the API (docs/decisions/0036, update of 2026-10-24). Guards:
// offline/regionDownloads.test.ts ("cuts the clip from the CDN, asking for
// nothing but byte ranges", "cuts a sharpened area's clip through its
// presigned URL, filed under the area").
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutChangeEvent,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type TextInputInstance,
} from "react-native";
import {
  Camera,
  Images,
  Layer,
  Map,
  type LngLatBounds,
  type MapRef,
} from "@maplibre/maplibre-react-native";
import {
  BASEMAP_CATALOG,
  checkRegionCaps,
  DEM_SOURCE_ID,
  downloadableBasemaps,
  planRegionForBasemaps,
  regionInView,
  REGIONS,
  type RegionBbox,
  formatGroundStep,
  t,
  terrainBeforeIds,
  NSW_STYLE,
  pointBox,
} from "@logjam/shared";

import { config } from "../config";
import { formatBytes, formatMinutes } from "../format";
import { spacing, makeStyles, muted } from "../theme";
import {
  BottomSheet,
  Button,
  Chip,
  Field,
  Hero,
  Notice,
  ChipRail,
  TextField,
  Toast,
  type ToastMessage,
} from "../ui";
import {
  enqueueRegionDownloads,
  setRegionGroupLabel,
  useRegionDownloads,
} from "../offline/regionDownloadQueue";
import { placeRegistryWithRegion } from "../offline/placeRegistry";
import { askAllowCellular } from "../offline/askMobileData";
import { NotEnoughSpaceError, assertSpaceFor } from "../offline/freeSpace";
import { archiveLabel, regionClipSpecs } from "../offline/regionTilePlanning";
import {
  areaClipBytes,
  areaClipSpecs,
  areasForSave,
  listsForSave,
  blockClipSpecs,
  blockOverlays,
  saveGate,
} from "../offline/sharpenedClips";
import { rememberSharpenedAreas } from "../offline/sharpenedAreaStore";
import { useApiQuery } from "../api/queries";
import { useAccountState } from "../auth/AccountStateContext";
import { capabilityStatus } from "../auth/capabilities";
import { getCompletedOverlays } from "./completedOverlays";
import { useConnectivity } from "./connectivity";
import { serveSharpenedArchives, sharpenedAreasOf } from "./sharpenedArchives";
import { useLidarForSave } from "./useLidarBlocks";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import { useBasemapAssets } from "./basemap/basemapAssets";
import { ProtomapsLayers } from "./basemap/ProtomapsLayers";
import {
  BAND_MARKERS,
  chainBeforeIds,
  ROUTES_FLOOR,
  terrainBandMarker,
} from "./layerOrder";
import {
  readCoverageCarrier,
  readMgaGridLayer,
  readTerrainLayers,
  readEffectiveBasemap,
} from "./basemapPreference";
import { readShownLayers } from "./shownLayers";
import {
  TerrainGroupLayers,
  terrainGroupLayerIds,
  useTerrainGroup,
} from "./TerrainGroup";
import { GroundBandLayers, groundBandIds, groundMounts } from "./GroundBand";
import { composeTopoOverlayRefs, mergeSavedOverlayJobs } from "./topoOverlays";
import { ROUTE_ARROW_IMAGES } from "./routeArrowStyle";
import { RoutesLayer } from "./RoutesLayer";
import { TripRoutesLayer } from "./TripRoutesLayer";
import { PlacePinsLayer } from "./PlacePinsLayer";
import { toPlaceFeatureCollection } from "./placeFeatures";
import { GridLayer } from "./GridLayer";
import { TrackMapLayers } from "../tracks/TrackMapLayers";
import { useTracks } from "../tracks/useTracks";
import { PROTOMAPS_FLAVOR } from "./basemap/protomapsLayersUtils";
import { drawnNsw, useShellStyle } from "./basemap/shellStyle";
import { readLastMapCamera } from "./lastCamera";
import { readRegions } from "../regionsPreference";
import { homeView } from "./mapChrome";
import { nextRegionName } from "./regionName";
import { ResolvedSource, sourceIdFor } from "./ResolvedSource";
import {
  bboxToFrame,
  defaultFrameInsets,
  defaultPreviewFor,
  savesAMap,
  startingArea,
  startBox,
  startPicks,
  frameToBbox,
  detailLabel,
  metresPerPixel,
  type FrameInsets,
  type FrameViewport,
} from "./regionFrame";
import { SelectionFrame } from "./SelectionFrame";
import {
  resolveMapSource,
  type BasemapId,
  type ResolveContext,
} from "./sourceResolver";

/**
 * Detail levels offered. The ceiling is per-source (topo stops at z16), so the
 * rail shows every level any selected source can reach and each source clamps
 * itself — picking z18 with topo selected saves topo at 16 rather than failing.
 */
const DETAIL_ZOOMS = [12, 13, 14, 15, 16, 17, 18];
const DEFAULT_DETAIL_ZOOM = 16;

function catalogMaxZoom(basemapId: string): number {
  const entry = BASEMAP_CATALOG.find((candidate) => candidate.id === basemapId);
  // `displayMaxZoom`, not `maxNativeZoom`: fetching levels the map will never
  // request is pure cost. (Imagery advertises z20 and serves patchy z18 in the
  // bush — measured.)
  return entry?.displayMaxZoom ?? 16;
}

function uuid(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function regionLabelFor(basemapId: string): string {
  // The DEM is not a map in the catalog and is not one to the user either —
  // it is what keeps elevation profiles and point heights working out there.
  if (basemapId === DEM_SOURCE_ID) return t`Elevation data`;
  const name = BASEMAP_CATALOG.find((entry) => entry.id === basemapId)?.name;
  return archiveLabel(basemapId) ?? name ?? t`Map`;
}

const NO_PINS = toPlaceFeatureCollection([], {});
// The preview takes no taps (a press is the start of a pan) and reports nothing.
const ignore = () => {};

/**
 * Lowest the top edge may go: half a handle below the hero, or the handle's
 * upper half sits against the hero, which is still a handle you have to aim
 * under.
 */
const MIN_TOP_INSET = 22;
// Room for the frame's handles around a plan's area, which the camera fits
// and the frame then sits on (see applyBounds). The top clears the hero; the
// bottom clears the "Move the map" hint.
const BOUNDS_PADDING = { top: 56, bottom: 64, left: 32, right: 32 };

export function RegionDownloadScreen({
  onBack,
  backLabel,
  onStarted,
  initialBasemapId,
  initialCenter,
  initialZoom,
  initialBounds,
}: {
  onBack: () => void;
  backLabel: string;
  /**
   * The downloads are already enqueued and running by the time this fires: it
   * is called once the user has named the area (or dismissed the prompt), and
   * it leaves for the Saved tab's Regions filter, where the progress cards are.
   */
  onStarted: () => void;
  /**
   * What the map screen was showing, so this opens on the same ground. Absent
   * when the screen is reached from Saved, which has no camera of its own —
   * the last settled map camera answers for it (`lastCamera.ts`), and only a
   * session that has never opened the map falls back to the app default.
   */
  initialBasemapId?: BasemapId;
  initialCenter?: [number, number];
  initialZoom?: number;
  /** A plan's items: the frame starts on them, padded. */
  initialBounds?: LngLatBounds;
}) {
  const styles = useStyles();

  // Read once: `initialViewState` below is only honoured on the first render,
  // and re-reading a module store mid-session would move the frame the user is
  // already dragging.
  const [lastCamera] = useState(() => readLastMapCamera());
  const [home] = useState(() => homeView(readRegions()));
  const startCenter = initialCenter ?? lastCamera?.center ?? home.center;
  const startBasemapId: BasemapId =
    initialBasemapId ??
    lastCamera?.basemapId ??
    readEffectiveBasemap(pointBox(...startCenter));
  const startZoom = initialZoom ?? lastCamera?.zoom ?? home.zoom;
  const basemapAssets = useBasemapAssets();
  const mapRef = useRef<MapRef>(null);
  const framedRef = useRef(false);
  const startArea = useMemo(
    () => (initialBounds ? startingArea(initialBounds) : null),
    [initialBounds],
  );

  const [selected, setSelected] = useState<string[]>(() =>
    startPicks(startBox(startArea, startCenter), startBasemapId),
  );
  const [detailZoom, setDetailZoom] = useState(DEFAULT_DETAIL_ZOOM);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState<FrameInsets | null>(null);
  const [viewport, setViewport] = useState<FrameViewport | null>(null);
  // For the grid's spacing, from the same settle event as the viewport. Not
  // known before it when the camera fits a plan's area.
  const [zoom, setZoom] = useState<number | null>(startArea ? null : startZoom);
  // Set while the free-space check is in flight, so a second tap can't enqueue
  // the same area twice.
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notifyError = useCallback((text: string) => {
    setToast((prev) => ({
      text,
      tone: "error",
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, []);
  // The run being named. Non-null means the jobs are ALREADY enqueued and
  // running — this prompt is over the top of them, never in front of them.
  const [naming, setNaming] = useState<{
    groupId: string;
    name: string;
  } | null>(null);
  const nameInputRef = useRef<TextInputInstance>(null);

  // "Offline map 3", numbered off what this phone already holds plus what is still
  // downloading. Nothing in it needs the network or says where the area is
  // (see regionName.ts).
  const { artifacts } = useMapArtifacts();
  const runningJobs = useRegionDownloads();
  const defaultName = useMemo(
    () =>
      nextRegionName([
        ...artifacts
          .filter((artifact) => artifact.kind === "basemap-region")
          .map((artifact) => artifact.groupLabel),
        ...runningJobs.map((job) => job.spec.groupLabel),
      ]),
    [artifacts, runningJobs],
  );

  const bbox: RegionBbox | null =
    viewport && frame ? frameToBbox(viewport, frame) : null;

  // What may be kept on the device, of the ground the frame holds: the
  // `offlineCapable` provider basemaps offered there. Over NSW those are the
  // SIX rasters and the NSW vector map, whose CC licences permit redistribution
  // (operator-verified); the OSM-family sources are NOT, and are absent rather
  // than disabled. Over ground with none, the row is not shown. `protomaps`,
  // our own vector basemap, is not a choice: an area in a region that has a
  // vector archive saves it (`regionClipSpecs`), and the route and measure
  // tools snap to it. A pick the
  // frame has moved off stays picked, and comes back when the frame returns,
  // but is not saved from here.
  const framed = bbox ?? startBox(startArea, startCenter);
  const downloadable = useMemo(
    () =>
      downloadableBasemaps({
        west: framed.west,
        south: framed.south,
        east: framed.east,
        north: framed.north,
      }),
    [framed.west, framed.south, framed.east, framed.north],
  );
  const pyramidIds = selected.filter((id) =>
    downloadable.some((entry) => entry.id === id),
  );

  // Preview the map they are about to save — the LAST one they picked, which
  // is the one the tap was about. Deselecting the previewed map falls back to
  // the default rather than to whatever happens to be left in the list.
  //
  // The vector basemap is read from the archive of the region the map shows.
  const previewRegion = useMemo(
    () => regionInView(viewport ?? framed),
    [viewport, framed],
  );
  // The default is the vector basemap where the region shown has an archive of
  // it: it is the detailed one, it is what the map screen draws, and an area
  // there saves it. Elsewhere it would preview nothing, so it is the first map
  // the ground offers to save; with none of those either, a blank preview is
  // all there is to show.
  const defaultPreview: BasemapId = defaultPreviewFor(
    previewRegion,
    downloadable,
  );
  const [preview, setPreview] = useState<BasemapId>(() =>
    selected.includes(startBasemapId) ? startBasemapId : defaultPreview,
  );
  const previewBasemap: BasemapId = pyramidIds.includes(preview)
    ? preview
    : defaultPreview;
  const previewResolved = useMemo(
    () =>
      resolveMapSource(
        { kind: "basemap", basemapId: previewBasemap, region: previewRegion },
        // `artifacts: []` on purpose: the preview is the ONLINE map, not
        // whatever this phone already holds. `cdnBaseUrl` builds the vector
        // source's pmtiles:// URL — without it, it would resolve to an
        // unfetchable archive path.
        {
          connectivity: "online",
          artifacts: [],
          cdnBaseUrl: config.topoCdnBaseUrl,
        },
      ),
    [previewBasemap, previewRegion],
  );
  const shellStyle = useShellStyle(
    basemapAssets.localBaseUrl,
    PROTOMAPS_FLAVOR,
    drawnNsw(previewResolved),
  );

  // Stable identity: the frame's gesture handlers are rebuilt whenever this
  // changes, and rebuilding one mid-drag kills the drag (see SelectionFrame).
  const handleFrameChange = useCallback((next: FrameInsets) => {
    // Never let the top edge slide up behind the hero, which overlaps the map
    // — a handle under it can't be grabbed again.
    setFrame({ ...next, top: Math.max(MIN_TOP_INSET, next.top) });
  }, []);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize({ width, height });
    setFrame((current) => current ?? defaultFrameInsets({ width, height }));
  }, []);

  // The map's own bounds are the reference rectangle the frame is measured
  // against. The frame maths in between is synchronous, so the estimate keeps
  // up with a drag.
  const applyBounds = useCallback(
    (bounds: LngLatBounds) => {
      if (size.width === 0) return;
      const [west, south, east, north] = bounds;
      const next = {
        north,
        south,
        east,
        west,
        width: size.width,
        height: size.height,
      };
      setViewport(next);
      // A plan's area: the first settled reading puts the frame on the
      // plan's places and ways, not on the default inset.
      if (startArea && !framedRef.current) {
        framedRef.current = true;
        const [aw, as, ae, an] = startArea;
        const f = bboxToFrame(next, {
          west: aw,
          south: as,
          east: ae,
          north: an,
        });
        setFrame({ ...f, top: Math.max(MIN_TOP_INSET, f.top) });
      }
    },
    [size.width, size.height, startArea],
  );

  /**
   * THE FIRST READING HAS TO WAIT FOR THE MAP TO EXIST.
   *
   * MLRN 11's native getBounds is `mapLibreMap!!.projection.visibleRegion` — a
   * non-null assertion on a field that is null until the map is created. Asking
   * on mount therefore races the map: winning it gives a viewport, losing it
   * throws a Kotlin NPE that React Native promotes to a HOST exception, which
   * tears down the whole React instance. That is not a JS error, so the root
   * error boundary never sees it — the screen just goes blank and Logjam GPS has
   * to be killed and reopened.
   *
   * Gated on `onDidFinishLoadingMap` below, which cannot fire before the map
   * exists. Every later reading comes off the region event instead (see
   * `onRegionDidChange`), so this is the only native call left.
   */
  const [mapReady, setMapReady] = useState(false);
  const refreshViewport = useCallback(async () => {
    const bounds = await mapRef.current?.getBounds();
    if (bounds) applyBounds(bounds);
  }, [applyBounds]);

  useEffect(() => {
    // `size` arrives from onLayout, which can land either side of the map
    // finishing its load; both have to be in before the first reading.
    if (!mapReady || size.width === 0) return;
    void refreshViewport();
  }, [mapReady, size.width, refreshViewport]);

  // The account's sharpened areas the box reaches go into the save, cut
  // through the list's presigned URLs (offline/sharpenedClips.ts); a guest
  // has none. What Save does while the list loads or fails is `saveGate`'s.
  // Online passed as true, as `capabilityScreenBlock` does: a query disabled
  // offline would leave the list loading for good.
  const loadsAreas =
    capabilityStatus("lidarOverlays", useAccountState().accountState, true)
      .status === "available";
  const overlays = useApiQuery(
    getCompletedOverlays,
    t`Couldn't load your sharpened areas.`,
    loadsAreas,
  );
  const areasState = areasForSave(loadsAreas, overlays);
  // ONE connectivity reading for the Save button and its tap (`noConnection`
  // below): two readings disagree on Wi-Fi with no internet, where a save
  // would then queue with no area list and leave the areas out quietly.
  // Guard: map/sharpenedWiring.test.ts ("lets Save go ahead only as the gate
  // says, from the live connectivity", "asks for a connection at the tap by
  // the gate's reading").
  const online = useConnectivity() === "online";
  // The public LiDAR blocks the box reaches go in too, guests included: a
  // save waits for their index as for the area list, or says it could not be
  // read. Guard: map/sharpenedWiring.test.ts ("waits for the LiDAR index").
  const lidar = useLidarForSave(online);
  const lidarState = areasForSave(true, lidar);
  const lists = listsForSave(areasState, lidarState);
  const gate = saveGate(lists.state, online);
  const missing = lists.state === "failed" ? lists.missing : null;
  const { sharpenedAreas, areasEpoch } = useMemo(
    () => sharpenedAreasOf(overlays.data, loadsAreas),
    [loadsAreas, overlays.data],
  );
  // The list the clips are cut from is the one the offline map and sampler
  // must know, or an area new since the map loaded its list would be saved
  // but never drawn or read.
  useEffect(() => {
    if (overlays.data && loadsAreas)
      void rememberSharpenedAreas(sharpenedAreas, areasEpoch);
  }, [overlays.data, loadsAreas, sharpenedAreas, areasEpoch]);
  const areaBytes = bbox ? areaClipBytes(sharpenedAreas, bbox) : 0;
  const blockBytes = bbox
    ? areaClipBytes(blockOverlays(lidar.data ?? [], ""), bbox)
    : 0;

  // What the map shows, over the preview (see the top of this file). Read
  // once: the map's switches can't change while this screen is open.
  const [shown] = useState(() => ({
    terrainLayers: readTerrainLayers(),
    coverageCarrier: readCoverageCarrier(),
    mgaGrid: readMgaGridLayer(),
    mine: readShownLayers(),
  }));
  const { tracks } = useTracks();
  // Before the sources that read them mount (sharpenedArchives.ts). Only a
  // list that loaded: serving the empty one this screen starts with would drop
  // the map's, which the map does not serve again until its own list changes.
  useMemo(() => {
    if (overlays.data && loadsAreas)
      serveSharpenedArchives(sharpenedAreas, areasEpoch);
  }, [overlays.data, loadsAreas, sharpenedAreas, areasEpoch]);
  // Online, as the basemap preview is, and with this phone's files: a GeoPDF
  // is drawn from nowhere else.
  const overlayCtx: ResolveContext = useMemo(
    () => ({
      connectivity: "online",
      artifacts,
      cdnBaseUrl: config.topoCdnBaseUrl,
      sharpenedAreas,
    }),
    [artifacts, sharpenedAreas],
  );
  const terrain = useTerrainGroup({
    terrainLayers: shown.terrainLayers,
    basemapId: previewBasemap,
    terrainRegion: previewRegion,
    viewportBbox: viewport,
    ctx: overlayCtx,
    areasEpoch,
    coverageCarrier: shown.coverageCarrier,
    savedFirst: false,
  });
  const overlayRefs = useMemo(
    () =>
      shown.terrainLayers.vegetation
        ? composeTopoOverlayRefs(
            mergeSavedOverlayJobs(overlays.data, artifacts),
          )
        : [],
    [shown.terrainLayers.vegetation, overlays.data, artifacts],
  );
  const imports = shown.mine?.imports ?? [];
  const ground = groundMounts(
    overlayRefs,
    shown.mine?.geoPdfs ?? [],
    overlayCtx,
  );
  const overlayBefore = {
    ...chainBeforeIds(groundBandIds(ground, imports), ROUTES_FLOOR),
    ...Object.fromEntries(
      terrainBeforeIds(
        { ...terrainGroupLayerIds(terrain), weather: [] },
        terrainBandMarker,
      ),
    ),
  };

  // Not memoised: `bbox` is a fresh object every render, so no key could hold.
  const job = bbox
    ? planRegionForBasemaps(bbox, pyramidIds, detailZoom, catalogMaxZoom)
    : null;
  const caps = bbox && job ? checkRegionCaps(bbox, job.totalTiles) : null;
  // Refused, not only warned of: the card in Saved would read as a map that
  // is there, and the user finds out with no signal.
  const noMap = bbox != null && !savesAMap(bbox);
  const canDownload =
    bbox != null && !noMap && caps?.ok === true && gate.canSave;

  const centreLat = bbox ? (bbox.north + bbox.south) / 2 : 0;
  // BASEMAP pyramids only. The DEM is in `perSource` too but its zoom is a
  // fixed internal detail, and the caption is about what the user will see.
  // (This list is EMPTY for a vector-only selection — the clip is one file, not
  // a tile pyramid — and Math.max() of nothing is -Infinity, which reached the
  // caption as "z-Infinity · ≈ Infinity m per pixel".)
  const rasterZooms =
    job?.perSource
      .filter(
        (source) =>
          source.basemapId !== DEM_SOURCE_ID &&
          source.basemapId !== NSW_STYLE.sourceId,
      )
      .map((source) => source.zMax) ?? [];
  const deepestZoom =
    rasterZooms.length > 0 ? Math.max(...rasterZooms) : detailZoom;
  const vectorOnly = pyramidIds.length === 0;
  // Vector maps with no raster beside them: the detail rail prices nothing.
  const noRaster = pyramidIds.every((id) => id === NSW_STYLE.sourceId);

  // ONE warning, over the map (DESIGN.md). The three cap reasons
  // (edge-too-long, area-too-large, tile-cap) all mean the same thing to the
  // user and all have the same ways out, so they are one chip — three
  // sentences in a hero band cost more map than they ever bought.
  const overCap = caps != null && !caps.ok;
  // Why Save is off, for the press that asks: each cause as it reads on screen.
  const noArea = bbox == null || caps == null;
  const TOO_LARGE = t`Too large — reduce the area, detail or maps`;
  const NO_MAP = t`No map to save here. Offline maps cover ${REGIONS.map((region) => region.fullName).join(", ")}.`;
  const noSaveReason = busy
    ? t`Saving…`
    : noArea
      ? t`Waiting for the map`
      : noMap
        ? NO_MAP
        : overCap
          ? TOO_LARGE
          : gate.warning === "failed"
            ? missing === "areas"
              ? t`Couldn't check your sharpened areas`
              : missing === "heights"
                ? t`Couldn't check for more detailed heights`
                : t`Couldn't check your sharpened areas or more detailed heights`
            : areasState === "loading"
              ? t`Checking your sharpened areas…`
              : t`Checking for more detailed heights…`;

  const startDownloads = useCallback(
    (
      groupId: string,
      groupLabel: string,
      allowCellular: boolean,
      withAreas: boolean,
    ) => {
      if (!bbox || !job) return;
      enqueueRegionDownloads([
        // First, while the list's presigned URLs are freshest: the queue runs
        // one job at a time, and an expired URL fails its clip for good.
        ...areaClipSpecs(
          { bbox, groupId, groupLabel, allowCellular },
          withAreas ? sharpenedAreas : [],
          uuid,
        ),
        ...blockClipSpecs(
          { bbox, groupId, groupLabel, allowCellular },
          lidar.data ?? [],
          uuid,
          config.topoCdnBaseUrl,
        ),
        ...job.perSource.map((source) => ({
          taskKind: "tile-pyramid" as const,
          id: uuid(),
          basemapId: source.basemapId,
          label: regionLabelFor(source.basemapId),
          groupId,
          groupLabel,
          bbox,
          zMin: source.zMin,
          zMax: source.zMax,
          allowCellular,
        })),
        ...regionClipSpecs(
          { bbox, groupId, groupLabel, allowCellular },
          job.clips,
          job.vectors,
          (basemapId) => ({ id: uuid(), label: regionLabelFor(basemapId) }),
        ),
      ]);
      // The first region brings the place names for search (ADR 0034).
      placeRegistryWithRegion(allowCellular, bbox);
    },
    [bbox, job, sharpenedAreas, lidar.data],
  );

  // `withAreas` false only from the failed-list warning's "Save without
  // sharpened areas".
  const handleSave = useCallback(
    (withAreas: boolean) => {
      if (!bbox || !job) return;
      setBusy(true);
      void (async () => {
        try {
          // Offline by the same reading that enabled Save (`gate`).
          if (gate.noConnection) {
            notifyError(
              t`Saving maps needs a connection. Try again when you have one.`,
            );
            return;
          }
          const allowCellular = await askAllowCellular();
          if (allowCellular === null) return;
          // Check space before starting: on a full phone the SQLite insert would
          // fail mid-batch and report a generic failure with nothing reclaimed.
          // The p90 estimate is what actually lands, so that is what has to fit.
          //
          // `p90Bytes` has no entry for the vector clip, whose size is known
          // once its directories are read. That one is checked inside
          // `runRegionClip`, through the same helper.
          await assertSpaceFor(
            job.p90Bytes + (withAreas ? areaBytes : 0) + blockBytes,
          );
          // One id for the whole run: every map chosen here covers the SAME area,
          // so Saved shows them as one card (see MapArtifact.groupId).
          //
          // Enqueue FIRST, ask for a name after: the naming prompt opens over a
          // download that is already running, which is the point of it — the
          // tiles do not wait on the keyboard. The default name is written with
          // the jobs, so dismissing the prompt is a complete answer.
          const groupId = uuid();
          startDownloads(groupId, defaultName, allowCellular, withAreas);
          setNaming({ groupId, name: defaultName });
        } catch (err) {
          if (!(err instanceof NotEnoughSpaceError)) throw err;
          notifyError(
            [t`Not enough space.`, err.message, t`Or pick fewer maps.`].join(
              " ",
            ),
          );
        } finally {
          setBusy(false);
        }
      })();
    },
    [
      bbox,
      job,
      areaBytes,
      blockBytes,
      defaultName,
      startDownloads,
      gate.noConnection,
      notifyError,
    ],
  );

  // Confirm and dismiss do the same thing: the field starts on the default, so
  // an untouched dismissal rewrites the label the jobs already carry. Leaving
  // is deferred to `onClosed` — navigating out from under an open Modal leaves
  // its window animating over the screen it landed on.
  // `BottomSheet` fires `onClosed` once for the close animation it runs on
  // MOUNT (visible has always been false), so leaving is armed here rather
  // than taken from the callback alone.
  const leaving = useRef(false);
  const closeNaming = useCallback(() => {
    if (naming && naming.name.trim().length > 0) {
      setRegionGroupLabel(naming.groupId, naming.name.trim());
    }
    leaving.current = true;
    setNaming(null);
  }, [naming]);

  // Focused on the next frame, not with `autoFocus` — the field mounts inside
  // an animating Modal, whose window is not focusable yet (DESIGN.md).
  const isNaming = naming != null;
  useEffect(() => {
    if (!isNaming) return;
    const frame = requestAnimationFrame(() => nameInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isNaming]);

  return (
    <View style={styles.root}>
      <Hero
        onBack={onBack}
        backLabel={backLabel}
        title={t`Save an offline map`}
        wrapValue
        // TWO stats, equal weight, one line — the two things the decision is
        // actually made on. Showing additional stats would overflow the
        // line without changing what the user does next. The hero carries no
        // warning slot (warnings overlay the map), keeping its height fixed
        // so the map does not resize under a frame the user is actively
        // dragging.
        value={
          job && job.totalTiles > 0
            ? `≈ ${formatBytes(job.meanBytes + areaBytes + blockBytes)}`
            : "—"
        }
        secondaryValue={
          job && job.totalTiles > 0 ? formatMinutes(job.seconds) : "—"
        }
      />

      {/* The frame's top inset is clamped (MIN_TOP_INSET), or the top edge
          handle can be dragged against the hero and become ungrabbable. */}
      <View style={styles.mapWrap} onLayout={handleLayout}>
        <Map
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          mapStyle={shellStyle}
          attribution={false}
          logo={false}
          compass={false}
          // North-up only: the frame maths reads axis-aligned bounds.
          touchRotate={false}
          touchPitch={false}
          // The settled bounds ride the event, so no native call and no race.
          onRegionDidChange={(event) => {
            applyBounds(event.nativeEvent.bounds);
            setZoom(event.nativeEvent.zoom);
          }}
          onDidFinishLoadingMap={() => setMapReady(true)}
        >
          <Camera
            initialViewState={
              startArea
                ? { bounds: startArea, padding: BOUNDS_PADDING }
                : { center: startCenter, zoom: startZoom }
            }
          />
          {previewResolved.map((resolved) =>
            resolved.status === "ok" ? (
              <ResolvedSource key={resolved.key} resolved={resolved}>
                {resolved.sourceType === "vector" ? (
                  // The vector basemap is ~70 generated layers, not one raster
                  // layer — same stack MapScreen mounts, from the same defs.
                  <ProtomapsLayers
                    flavor={PROTOMAPS_FLAVOR}
                    sourceID={sourceIdFor(resolved.key)}
                  />
                ) : (
                  <Layer
                    key={`region-preview-${resolved.key}`}
                    type="raster"
                    id={`region-preview-${resolved.key}`}
                    beforeId={BAND_MARKERS.land}
                    style={{ rasterOpacity: 1 }}
                  />
                )}
              </ResolvedSource>
            ) : null,
          )}
          <TerrainGroupLayers group={terrain} beforeIds={overlayBefore} />
          <GroundBandLayers
            mounts={ground}
            imports={imports}
            beforeIds={overlayBefore}
          />
          {shown.mine?.tripRoutes ? (
            <TripRoutesLayer onStatus={ignore} />
          ) : null}
          {/* Always mounted, as on the map: the pins and the ground band are
              anchored to these layers (layerOrder.ts). */}
          <Images images={ROUTE_ARROW_IMAGES} />
          <RoutesLayer routes={shown.mine?.routes ?? []} hiddenRouteId={null} />
          <TrackMapLayers
            tracks={tracks}
            liveCoord={null}
            showTracks={shown.mine?.tracks ?? false}
            onTrackPress={ignore}
          />
          {shown.mgaGrid && viewport && zoom != null ? (
            <GridLayer bbox={viewport} zoom={zoom} />
          ) : null}
          <PlacePinsLayer
            ownedFc={shown.mine?.ownedPins ?? NO_PINS}
            sharedFc={shown.mine?.sharedPins ?? NO_PINS}
          />
        </Map>
        {frame && size.width > 0 ? (
          <SelectionFrame
            insets={frame}
            size={size}
            onChange={handleFrameChange}
          />
        ) : null}
        {/* The screen's ONLY warning, over the map rather than in the hero:
            a hero band would take vertical space the map needs, and the three
            cap reasons represent one message wearing three hats. One at a
            time: ground with no map first, then the cap, then the account's area list, which a save
            waits for (`areasForSave`). */}
        {noMap ? (
          <View style={styles.mapWarning} pointerEvents="none">
            <Notice icon="warning" tone="warning">
              {NO_MAP}
            </Notice>
          </View>
        ) : overCap ? (
          <View style={styles.mapWarning} pointerEvents="none">
            <Notice
              icon="warning"
              tone="warning"
            >{t`Too large — reduce the area or detail, or pick fewer maps.`}</Notice>
          </View>
        ) : gate.warning === "failed" ? (
          // `box-none`: "Try again" takes a press, and the strip around it
          // still lets the frame's top handle and a pan through.
          <View style={styles.mapWarning} pointerEvents="box-none">
            <Notice
              icon="warning"
              tone="warning"
              action={
                <View style={styles.warningActions}>
                  <Button
                    label={t`Try again`}
                    variant="outlineAccent"
                    onPress={() => {
                      if (areasState === "failed") overlays.refetch();
                      if (lidarState === "failed") lidar.refetch();
                    }}
                  />
                  <Button
                    label={
                      missing === "areas"
                        ? t`Save without sharpened areas`
                        : t`Save without them`
                    }
                    variant="outlineAccent"
                    onPress={() => handleSave(areasState !== "failed")}
                    disabled={bbox == null || caps?.ok !== true || busy}
                    disabledReason={
                      busy
                        ? t`Saving…`
                        : noArea
                          ? t`Waiting for the map`
                          : TOO_LARGE
                    }
                  />
                </View>
              }
            >
              {missing === "both"
                ? t`Couldn't load your sharpened areas or check for more detailed heights.`
                : ((missing === "areas" ? overlays.error : lidar.error) ?? "")}
            </Notice>
          </View>
        ) : gate.warning === "loading" ? (
          <View style={styles.mapWarning} pointerEvents="none">
            <Notice>
              {areasState === "loading"
                ? t`Checking for your sharpened areas…`
                : t`Checking for more detailed heights…`}
            </Notice>
          </View>
        ) : null}
        <View style={styles.mapHint} pointerEvents="none">
          <Notice>{t`Move the map · drag edges to resize`}</Notice>
        </View>
      </View>

      <View style={styles.panel}>
        {downloadable.length > 0 && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            style={styles.chipScroll}
            contentContainerStyle={styles.chipRow}
          >
            {downloadable.map(({ id, name, chipName }) => {
              const active = selected.includes(id);
              return (
                <Chip
                  key={id}
                  label={chipName ?? name}
                  icon="map"
                  active={active}
                  onPress={() => {
                    setSelected((current) =>
                      active
                        ? current.filter((value) => value !== id)
                        : [...current, id],
                    );
                    // Selecting a map previews it; deselecting leaves `preview`
                    // pointing at something no longer in `selected`, which is
                    // read as "back to the default".
                    if (!active) setPreview(id);
                  }}
                />
              );
            })}
          </ScrollView>
        )}

        <View style={styles.panelBody}>
          <Field
            label={t`Detail`}
            aside={
              noMap ? undefined : (
                <Text style={styles.detailCaption}>
                  {/* Metres-per-pixel describes a RASTER pyramid: fixed images at
                  fixed scales. A vector clip has no pixels — it redraws sharp
                  at any zoom, and the detail level only caps how much of the
                  archive comes with you. */}
                  {vectorOnly
                    ? t`Detailed map only · sharp at any zoom`
                    : noRaster
                      ? t`Sharp at any zoom`
                      : t`Sharp to about ${formatGroundStep(metresPerPixel(centreLat, deepestZoom))} on the ground`}
                </Text>
              )
            }
          >
            <ChipRail
              scroll
              options={DETAIL_ZOOMS.map((zoom) => ({
                value: String(zoom),
                label: detailLabel(zoom, centreLat),
              }))}
              value={String(detailZoom)}
              onChange={(next) => setDetailZoom(Number(next))}
            />
          </Field>

          {/* Progress lives as cards in the Saved tab's Regions filter from
            here: the download outlives this screen, and a screen whose whole
            job is to be left is the wrong place to report from. */}
          <Button
            label={t`Save this area`}
            icon="saveOffline"
            onPress={() => handleSave(true)}
            disabled={!canDownload || busy}
            disabledReason={noSaveReason}
          />
        </View>
      </View>

      {/* Opens AFTER the jobs are enqueued — the tiles are landing behind it.
          Dismissing is a complete answer: the default is already the label the
          jobs carry. */}
      <BottomSheet
        visible={naming != null}
        // Dismissing keeps the name typed so far (`closeNaming`): nothing to lose.
        discard={null}
        onClose={closeNaming}
        onClosed={() => {
          if (!leaving.current) return;
          leaving.current = false;
          onStarted();
        }}
        title={t`Name this area`}
        footer={<Button label={t`Done`} icon="done" onPress={closeNaming} />}
      >
        <View style={styles.namingBody}>
          <TextField
            label={t`Name`}
            inputRef={nameInputRef}
            value={naming?.name ?? ""}
            onChangeText={(text) =>
              setNaming((current) =>
                current ? { ...current, name: text } : current,
              )
            }
            placeholder={defaultName}
            returnKeyType="done"
            onSubmitEditing={closeNaming}
          />
          <Text
            style={styles.namingNote}
          >{t`Downloads keep going after you leave Logjam GPS. Watch them in Saved.`}</Text>
        </View>
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  // The hero paints over the map's top strip, so it has to win the z-order.
  mapWrap: { flex: 1, overflow: "hidden" },
  mapHint: {
    position: "absolute",
    left: spacing(2),
    right: spacing(2),
    bottom: spacing(1),
    alignItems: "center",
  },
  // The one warning, at the TOP of the map — same overlay treatment as the
  // hint along the bottom, in the warning colour. Over the map rather than in
  // the hero so that it costs no layout: the hero and the panel are what the
  // map is measured against, and a band appearing or clearing there would resize
  // the map mid-gesture and move the frame the user is dragging.
  mapWarning: {
    position: "absolute",
    left: spacing(2),
    right: spacing(2),
    top: spacing(1),
    alignItems: "center",
  },
  warningActions: { gap: spacing(1) },
  namingBody: { gap: spacing(1.5) },
  namingNote: { ...muted(theme, textRole.detail) },
  // Sized to its contents, which have a fixed shape (the connection
  // confirmation is a dialog and warnings overlay the map), so the map takes
  // every spare pixel and still never resizes under a frame mid-drag.
  panel: {
    backgroundColor: theme.page,
    paddingTop: spacing(1),
    paddingBottom: spacing(1.5),
    gap: spacing(1),
    borderTopWidth: 1,
    borderTopColor: theme.line,
  },
  panelBody: {
    paddingHorizontal: spacing(2),
    paddingBottom: spacing(1),
    gap: spacing(1),
  },
  // Horizontally scrolling, like the detail rail: wrapping chips onto a
  // second line would take the height straight out of the map.
  // `flexGrow: 0` and a centred cross-axis: a horizontal ScrollView otherwise
  // grows to fill the panel and stretches its chips into tall ovals.
  chipScroll: { flexGrow: 0 },
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
    paddingHorizontal: spacing(2),
  },
  detailCaption: {
    ...muted(theme, textRole.meta),
    flexShrink: 1,
    textAlign: "right",
  },
}));
