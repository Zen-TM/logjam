// Map core — full-bleed map with raster + Protomaps vector
// basemaps, place overlay (owned vs shared theming), raster + vector topo
// overlays (user vectorStyle), tap → detail, locate-me. Every tile source
// flows through the resolver so offline downloads change data, not
// this screen.
//
// NOTE (Android): MapLibre runs the Vulkan backend (app.json MLRN plugin
// `nativeVariant: "vulkan"`). The OpenGL backend never draws ANY symbol layer
// (text or icons) on modern emulators — silent, no glyph errors — because its
// emulator detection (maplibre-native #3617) misses current AVD fingerprints.
// Vulkan renders symbols correctly; don't revert to opengl without retesting
// labels on the emulator AND a physical device.
import {
  Fragment,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AppState,
  BackHandler,
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type NativeSyntheticEvent,
  type TextInputInstance,
} from "react-native";
import {
  Camera,
  GeoJSONSource,
  Images,
  Layer,
  Map,
  Marker,
  type CameraStop,
  type MapRef,
  type PressEvent,
  type PressEventWithFeatures,
  type ViewStateChangeEvent,
  type ColorReliefLayerSpecification,
  type LineLayerSpecification,
} from "@maplibre/maplibre-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import * as FileSystem from "expo-file-system/legacy";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Location from "expo-location";
import {
  DeviceMotion,
  Magnetometer,
  type DeviceMotionMeasurement,
} from "expo-sensors";
import {
  coverageCarrierHere,
  abandonConfirm,
  SYSTEM_PLACE_TYPE_IDS,
  demCredits,
  TRACK_MIME_TYPES,
  distinctTripTypes,
  draftAnchorIndices,
  draftPoints,
  emptyDraft,
  haversineMeters,
  initialBearingDegrees,
  MAP_OVERLAY_REFINEMENTS,
  GAUGES,
  GAUGE_UNITS_DEFAULT,
  boxCentre,
  gridOverlayTitle,
  MAP_OVERLAYS,
  MAP_TERRAIN,
  MAP_OVERLAY_DEFAULTS,
  messageFromError,
  pickNextTrackColor,
  ROUTE_NAME_MAX_LENGTH,
  nearestSegment,
  snapSegment,
  type IconIdea,
  type SnapMode,
  type TrackPass,
  drawsNswContours,
  drawsNswHillshade,
  LAND_EDGE_LINES,
  LAND_EDGE_MINZOOM,
  landColor,
  landEdgeOpacity,
  landNameOf,
  drawsCoverage,
  WEATHER_MAP,
  weatherPointSource,
  weatherLayer,
  weatherTotalsNow,
  type OverlayTerrainKey,
  type WeatherLayerKey,
  fireNameOf,
  layerIn,
  slopeReliefColor,
  SLOPE_MIN_ZOOM,
  zoomFadeIn,
  terrainBeforeIds,
  type TerrainLayerKey,
  type CarrierId,
  type TerrainSwitchKey,
  contourSpecOf,
  nswContourStyle,
  MAP_INK,
  TRIP_PLAN_PAGE,
  type SharpenedArea,
  type SearchPin,
  searchPinAfter,
  t,
} from "@logjam/shared";
import {
  isPlanPin,
  mutedFeatures,
  PLAN_DIM,
  planModeReducer,
  planModeStart,
} from "../plans/planMap";
import {
  drawnRouteTarget,
  saveDrawnRouteForPlan,
} from "../plans/addDrawnRoute";
import { readCachedPlan } from "../plans/plansCache";
import { PlanPlaceSheet } from "../plans/PlanPlaceSheet";

import { bboxOfPoints, type Bbox } from "../saved/bboxOfPoints";
import type { SavedItemReveal } from "../saved/SavedScreen";
import { gpsSignalMessage } from "./gpsSignalMessage";
import { samePoints } from "./samePoints";
import { setRouteEditing } from "./routeEditLock";
import { collectSnapLines } from "./snapLines";
import {
  clearRouteDraft,
  readRouteDraft,
  saveRouteDraft,
} from "./routeDraftStore";
import { useRouteDraft, type RouteDraftHandle } from "./useRouteDraft";
import { readSnapMode, writeSnapMode } from "./snapPreference";
import { useApiQuery } from "../api/queries";
import { useAccountState } from "../auth/AccountStateContext";
import { isOutsideToolsTouch } from "./toolsTouch";
import {
  useMirrorPlaces,
  useMirrorPlaceTypes,
  useMirrorTrips,
  useMirrorPlaceTracks,
  useMirrorRoutes,
  usePendingSyncCount,
} from "../sync/useSyncQueries";
import { config } from "../config";
import {
  opacity,
  slopTo,
  spacing,
  makeStyles,
  touchTargetMin,
  useTheme,
  useHues,
  muted,
} from "../theme";
import { MapSearchBar, type SavedSearchItem } from "./MapSearchBar";
import {
  PlacePinsLayer,
  OWNED_PLACE_COLOR,
  SHARED_PLACE_COLOR,
  toPlaceFeatureCollection,
} from "./PlacePinsLayer";
import { SpeedElevationChip, readoutChipHeight } from "./SpeedElevationChip";
import { sampleElevations } from "../offline/demLookup";
import { setOfflineOnly as setOfflineOnlyMode } from "../offline/offlineOnlyMode";
import {
  deriveSpeedMps,
  publishLiveReadout,
  publishTerrainElevation,
  refreshLiveReadout,
  type ReadoutFix,
} from "./liveReadout";
import {
  routeActions,
  trackActions,
  vectorImportActions,
} from "../saved/assetActions";
import { ScaleBar, SCALE_BAR_HEIGHT, type ScaleBarHandle } from "./ScaleBar";
import {
  CHROME_BOTTOM,
  CHROME_GAP,
  homeView,
  FAB_ICON,
  FAB_SIZE,
  MINI_FAB_ICON,
  MINI_FAB_SIZE,
  SEARCH_SIZE,
  mapBannerInsets,
} from "./mapChrome";
import {
  HEADING_SENSOR_MS,
  HEADING_TICK_MS,
  POV_DEADBAND_DEG,
  EMPTY_FIELD_WINDOW,
  NO_COMPASS_CALIBRATION,
  NO_FIELD_INTERFERENCE,
  addFieldSample,
  compassProbeDelayMs,
  compassProbeIsUrgent,
  createHeadingFilter,
  declinationNeedsRefresh,
  deviceSampleTimeMs,
  fieldProbeIsUrgent,
  fieldStrengthUt,
  foldCompassProbe,
  foldFieldProbe,
  headingFromDeviceRotation,
  publishCompassProbe,
  headingSettled,
  learnDeclination,
  noteDeclinationFix,
  useHasLiveHeading,
  useQuantisedLiveHeading,
  noteHeadingSample,
  normalizeBearing,
  povCameraCenter,
  povStopDurationMs,
  publishHeading,
  resolveTrueHeading,
  shortestAngleDelta,
  stepHeadingFilter,
  useLiveHeading,
} from "./heading";
import {
  CompassStrip,
  stripHeight as compassStripHeight,
  stripWidth as compassStripWidth,
} from "./CompassStrip";
import { isCompassEnabled } from "./compassPreference";
import {
  dismissCompassWarning,
  dismissedCompassWarnings,
  compassProbesUrgent,
  visibleCompassWarning,
  type CompassWarning,
} from "./compassWarnings";
import {
  MARKER_COLORS,
  isCompassWarningsEnabled,
  isNorthUpLocked,
  isScaleBarEnabled,
  isSpeedElevationEnabled,
  readKeepAwakeMode,
  readLongPressAction,
  readMapControlSide,
  readMarkerColorId,
  readNorthReference,
  type KeepAwakeMode,
  type LongPressAction,
  type MapControlSide,
  type MarkerColorId,
  type NorthReference,
} from "./mapPreferences";
import {
  arrivedFix,
  FIX_MOVE_MIN_M,
  fixQuality,
  nextFix,
  type FixLiveness,
  type FixQuality,
} from "./gpsSignal";
import {
  readBasemapPreference,
  readCoverageCarrier,
  readWeatherLayer,
  readTerrainLayers,
  setBasemapPreference,
  setCoverageCarrier,
  setWeatherLayer,
  setTerrainLayers,
  readGaugesLayer,
  readMgaGridLayer,
  setMgaGridLayer,
  setGaugesLayer,
} from "./basemapPreference";
import { useSlopeBands } from "./slopeBandsPreference";
import { useRegions } from "../regionsPreference";
import { effectiveBasemap, mobileBasemaps } from "./basemapMeta";
import { offlineCoverageMask, offlineMaskBoxes } from "./offlineMask";
import { regionShown } from "./terrainRegion";
import { hillshadeShading } from "./terrainRoutes";
import { DraftToolPanel } from "./DraftToolPanel";
import { FocusPulse } from "./FocusPulse";
import { MapToolGroup, MapToolTray, type MapTool } from "./MapToolGroup";
import { RouteDraftLayer } from "./RouteDraftLayer";
import { RoutesLayer } from "./RoutesLayer";
import {
  BASEMAP_CATALOG,
  basemapFallbackNotice,
  basemapToShow,
  pointBox,
  ROUTE_ARROW_SDF_URI,
  placeStatus,
  gaugeFeedOf,
} from "@logjam/shared";
import { basemapFallbackFor, useDownBasemaps } from "./basemapReachability";
import { ROUTE_ARROW_IMAGE } from "./routeArrowStyle";
import type { MirrorPlace, MirrorRoute } from "../sync/mirrorStore";
import { onMirrorChanged } from "../sync/syncDb";
import { RouteOptionsSheet } from "../routes/RouteOptionsSheet";
import {
  BottomSheet,
  Button,
  confirm,
  Icon,
  MapBanner,
  NavReadout,
  IconButton,
  Notice,
  holdTick,
  TextField,
  Toast,
  type ToastMessage,
} from "../ui";
import { BASEMAP_THUMB_CREDIT } from "./BasemapThumb";
import { PlaceRoutesLayer, type PlaceRoutesStatus } from "./PlaceRoutesLayer";
import { MapLayersSheetHost, type LayerToggleEntry } from "./MapLayersSheet";
import { createLayersOpen } from "./layersOpen";
import { MapHoldSheet, type MapHoldRun } from "./MapHoldSheet";
import { MapPointSheet, type MapPoint, type OwnFix } from "./MapPointSheet";
import { GaugeSheet } from "../gauges/GaugeSheet";
import { GaugesLayer } from "../gauges/GaugesLayer";
import { GridLayer } from "./GridLayer";
import { useGauges } from "../gauges/useGauges";
import { PlaceEditSheet } from "../places/PlaceEditSheet";
import { fillRouteSlot } from "../places/fillRouteSlot";
import { routeSlotOccupant } from "../places/routeSlot";
import { PlaceOptionsSheet } from "../places/PlaceOptionsSheet";
import { TripEditSheet } from "../logs/TripEditSheet";
import {
  isWithholdingPlaces,
  setPlaceMapFilterEnabled,
  usePlaceMapFilter,
} from "../places/placeMapFilter";
import { updateGeoPdfImport } from "../geopdf/geoPdfImportsDb";
import { GEOPDF_ERRORS, importGeoPdfFile } from "../geopdf/importPipeline";
import { runGeoPdfImport } from "../geopdf/importRunner";
import { useGeoPdfImports } from "../geopdf/useGeoPdfImports";
import { misalignedGeoPdfNotice } from "../geopdf/geoPdfMisalignment";
import { setVectorImportVisible } from "../imports/importsDb";
import { ImportOptionsSheet } from "../imports/ImportOptionsSheet";
import {
  classifyIncomingBytes,
  isFileIntentUrl,
  syntheticNameFor,
} from "../imports/incomingIntent";
import { useVectorImports } from "../imports/useVectorImports";
import { importVectorSource } from "../imports/vectorImports";
import { updateTrack, type Track, type Waypoint } from "../tracks/tracksDb";
import {
  createPlaceLocal,
  createRouteLocal,
  updateRouteLocal,
} from "../sync/outbox";
import {
  reconcileTrackRecording,
  refreshActiveTrackStats,
  continueTrackRecording,
  setRecordingMapFocusBoost,
  startTrackRecording,
} from "../tracks/trackRecorder";
import {
  TrackMapLayers,
  type TrackPressHandler,
} from "../tracks/TrackMapLayers";
import { TrackOptionsSheet } from "../tracks/TrackOptionsSheet";
import { LogTripFromTrackSheet } from "../tracks/LogTripFromTrackSheet";
import type { TripTrackSource } from "../tracks/tripTrackSource";
import { confirmFinishRecording } from "../tracks/finishRecordingPrompt";
import { RecordButton } from "../tracks/RecordButton";
import { RecordingSheet } from "../tracks/RecordingSheet";
import { SensorMarkButton } from "../tracks/SensorMarkButton";
import {
  isRecordingWriteFailing,
  onTrackWriteHealthChanged,
} from "../tracks/trackWriteQueue";
import { useTracks } from "../tracks/useTracks";
import { ensureForegroundLocationPermission } from "./locationPermission";
import { useRegionDownloads } from "../offline/regionDownloadQueue";
import { groupRegionJobs } from "../offline/regionDownloadGroups";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import { useBasemapAssets } from "./basemap/basemapAssets";
import { ProtomapsLayers } from "./basemap/ProtomapsLayers";
import { PROTOMAPS_FLAVOR } from "./basemap/protomapsLayers";
import { useShellStyle } from "./basemap/shellStyle";
import { withDefaultEasing } from "./cameraStop";
import {
  ANCHOR_DROP_SELECT_MS,
  anchorIndexAtPress,
  pressIsOnFix,
  pressIsOnAnchor,
} from "./anchorHit";
import { degreesPerDp } from "./scaleBar";
import { stopSourcePress } from "./sourcePress";
import { useConnectivity } from "./connectivity";
import { rememberMapCamera } from "./lastCamera";
import { ResolvedSource, sourceIdFor } from "./ResolvedSource";
import { getCompletedOverlays } from "./completedOverlays";
import { serveSharpenedArchives, sharpenedAreasOf } from "./sharpenedArchives";
import {
  rememberSharpenedAreas,
  savedSharpenedAreas,
  subscribeSharpenedAreas,
} from "../offline/sharpenedAreaStore";
import { writeTileJsons } from "./tileJsonFile";
import {
  basemapsCoveringViewport,
  resolveMapSource,
  type BasemapId,
  type ResolveContext,
} from "./sourceResolver";
import {
  topoOverlayCredits,
  composeTopoOverlayRefs,
  mergeSavedOverlayJobs,
} from "./topoOverlays";
import {
  MAX_PINCH_ZOOM,
  useMapPinchGesture,
  type FollowMode,
} from "./useMapPinchGesture";
import {
  isDoubleTap,
  ZOOM_RAMP_MS,
  zoomRampValue,
  type TapSample,
} from "./doubleTap";
import {
  BAND_MARKERS,
  chainBeforeIds,
  PIN_FLOOR,
  ROUTES_FLOOR,
  terrainBandMarker,
} from "./layerOrder";
import {
  COVERAGE_IMAGES,
  coverageAtTap,
  coverageLayerFilter,
  coverageLayerId,
  coverageLayerPaint,
  coverageMinZoom,
} from "./coverageLayers";
import { fireLayerIds, fireLayerPaints, fireMinZoom } from "./fireLayers";
import { WeatherBar } from "./WeatherBar";
import { WeatherLayers } from "./WeatherLayers";
import {
  WEATHER_ARROWS_ID,
  weatherFieldLayerId,
  weatherSource,
} from "./weatherLayers";
import { useSettled } from "./useSettled";
import { useKeptWeather, useWeatherMap } from "../weatherMap/useWeatherMap";
import { weatherBarModel, weatherDrawnStep } from "../weatherMap/weatherBar";
import { mapDataAttribution } from "./mapDataCredits";
import { TopoVectorOverlay, topoVectorLayerIds } from "./TopoVectorOverlay";

/** The shared expression builder's untyped result, as MLRN types the paint. */
type LineColor = NonNullable<
  NonNullable<LineLayerSpecification["paint"]>["line-color"]
>;
type LineOpacity = NonNullable<
  NonNullable<LineLayerSpecification["paint"]>["line-opacity"]
>;
type ColorReliefColor = NonNullable<
  NonNullable<ColorReliefLayerSpecification["paint"]>["color-relief-color"]
>;

// Shell style (glyphs/sprite) lives in basemap/shellStyle.ts — bundled
// file:// assets once installed, remote host as the
// install-failure fallback. Fonts: the Noto Sans stacks the generated basemap
// layers reference — place labels use the same stack so one glyph source
// serves everything.

// Module-level: <Camera> is memo'd and takes no dynamic props, so a stable
// object lets the memo hold and keeps every re-render of this screen from
// re-committing props to the native camera.
/** Below this span an extent is a point, not an area (~1 m). */
/** Room needed on the left of a point before its delete button fits there:
 *  the 44 dp button, its 26 dp gap and a margin off the screen edge. */
const ANCHOR_DELETE_FLIP_DP = 78;

/** Gap between the selected anchor and its delete button, in dp. Wide enough
 *  that the button never covers the dot it belongs to, and that a thumb aiming
 *  at one cannot easily hit the other. */
const ANCHOR_DELETE_GAP_DP = 26;

/** The top padding a plan's fit leaves for the search row and an offline
 *  notice under it (dp). */
const PLAN_BANNER_CLEARANCE = 190;
const DEGENERATE_BBOX_DEGREES = 1e-5;
const SINGLE_POINT_ZOOM = 14;

/**
 * Frame-rate ceiling for the map.
 *
 * 60, not the display's own 120: the second 60 frames buy nothing on a map of
 * contour lines and cost the GPU the same as the first. 30 was tried and read
 * as laggy under a fast pan, which is the one moment the map has to feel
 * attached to the finger.
 *
 * This is a smoothness knob, not really a battery one. MapLibre draws only when
 * something invalidates it, so the cap does nothing at all while the map sits
 * still, and only halves the cost of the seconds in which the user is actually
 * moving it — a rounding error next to the screen being lit at all.
 */
const MAP_MAX_FPS = 60;

/**
 * The scale "where am I" always lands on: opening Logjam GPS, and entering either
 * follow mode. Around 300 m across on a phone — the next few minutes of
 * walking, with the creek and the contours either side of it still legible.
 *
 * Applied absolutely, in both directions. Asking to be put back on yourself is
 * asking for a known scale, so it zooms out from a close reading just as it
 * zooms in from a whole-of-NSW view; the alternative (clamp one way) makes the
 * same button do two different things depending on where the map happened to be.
 */
const FOLLOW_ZOOM = 15;

/**
 * MapLibre's deepest zoom, the `maxzoom` of a Terrain layer that draws at
 * every zoom. Set rather than left out, so a layer whose limit is lifted
 * (routing falling back to statewide) gets this one and not a stale value.
 */
const MAX_LAYER_ZOOM = 24;

/** How near the drawn line a press-and-hold must land to insert a point, in DP. */
const LINE_GRAB_DP = 24;

// A remount (tab switch) re-fires Linking.getInitialURL with the same intent
// URI — imports must not run twice for one "Open in Logjam".
const handledIntentUrls = new Set<string>();

/**
 * One-shot compass read, for the moment a mode is ENTERED — as opposed to the
 * watcher, which keeps it fed afterwards. Returns null when the device has no
 * usable reading; a mode that can't rotate yet is not an error worth an alert.
 */
async function currentHeading(): Promise<number | null> {
  try {
    return resolveTrueHeading(await Location.getHeadingAsync());
  } catch (err) {
    console.error(err);
    return null;
  }
}

/** Gap between the stacked instruments, and the same value their container uses. */
const INSTRUMENT_GAP = spacing(1);

/**
 * How long to wait for a `rotation` reading before deciding the device has no
 * rotation vector. Generous next to the ~133 ms the sensor actually reports at:
 * a false positive here costs a phone the good sensor for the rest of the
 * session, and a false negative costs a second of no compass on the handful of
 * phones without a gyroscope.
 */
const ROTATION_VECTOR_GRACE_MS = 1500;

/**
 * The compass-calibration probe: how long each one listens, and how often it
 * runs while the compass is in use.
 *
 * A PROBE RATHER THAN A WATCH, because the accuracy is only reachable through
 * `expo-location`'s heading watcher (see heading.ts) and leaving that running
 * would re-register the magnetometer for the whole session — the cost the
 * DeviceMotion swap was partly meant to avoid. Two seconds every two minutes is
 * nothing, and calibration does not degrade faster than that.
 *
 * The window takes the BEST accuracy it sees rather than the first: expo's
 * `mAccuracy` starts at 0 (`unreliable`) and is only corrected when Android
 * fires `onAccuracyChanged`, which can land after the first heading event. The
 * first sample would therefore report a false fault on a healthy compass.
 */
const COMPASS_PROBE_WINDOW_MS = 2000;

/**
 * How often the location arrow re-asks whether its fix is still current.
 *
 * Coarse on purpose, like the readout chip's ticker: it only has to land a
 * `FIX_STALE_MS` cliff promptly, and it re-renders nothing on a tick that
 * changes no answer.
 */
const GPS_QUALITY_TICK_MS = 2000;

/**
 * How long the arrow has to stay grey before the map says so out loud.
 *
 * The colour is instant; the SENTENCE waits, because the first fix of a session
 * is the OS's cached one and it is routinely a couple of minutes old — the
 * watcher replaces it within seconds, and a map that announced a lost signal on
 * every cold open would be crying wolf about the one state it most needs to be
 * believed about. Fifteen seconds is long enough to cover that handover and
 * short enough that someone who has actually walked under rock hears about it
 * while it still matters.
 */
const GPS_TOAST_DELAY_MS = 15_000;

/**
 * The floor between two "no GPS" toasts.
 *
 * The colour is the permanent signal; the sentence exists because grey means
 * nothing to someone seeing it for the first time. Under a flapping canopy the
 * verdict can cross back and forth all afternoon, and a toast per crossing is
 * how a user learns to ignore the one that matters.
 */
const GPS_TOAST_MIN_GAP_MS = 300_000;

/** Tag for this screen's wake lock, so releasing it can't release anyone else's. */
const KEEP_AWAKE_TAG = "logjam-map";

const LOCATE_ICON: Record<FollowMode, IconIdea> = {
  off: "locate",
  follow: "following",
  "course-up": "compass",
};

const LOCATE_LABEL: Record<FollowMode, string> = {
  off: t`Show where I am`,
  follow: t`Following — tap to face your direction`,
  "course-up": t`Facing your direction — tap to stop`,
};

const OFFLINE_MASK_LAYER = "offline-mask-fill";

/**
 * The user's own position marker.
 *
 * Its own memoised component, subscribed to the live heading (heading.ts)
 * rather than taking it as a prop, because it is one of exactly two things that
 * redraw at compass rate. Inside MapScreen's body a sample re-rendered the
 * whole map — see the note on `publishHeading`.
 *
 * Unpinned ⇒ renders above everything, like the place layers. No accuracy
 * halo: it was a translucent disc the size of a suburb that told the user
 * nothing actionable and hid the map under itself. What the halo was reaching
 * for is answered by `quality` instead — a single colour change, drawn only
 * when the position has actually stopped being worth trusting.
 */
const UserLocationMarker = memo(function UserLocationMarker({
  coord,
  markerColorId,
  quality,
  lockUpright,
}: {
  coord: [number, number];
  markerColorId: MarkerColorId;
  /**
   * How much the position under the arrow is worth (`gpsSignal.ts`). Anything
   * but "live" draws the grey arrow: the marker is the one thing on this map a
   * person acts on directly, and cannot look identical whether the fix
   * behind it is three seconds or three hours old.
   */
  quality: FixQuality;
  /**
   * Course-up: draw the arrow straight up the SCREEN instead of at its bearing
   * on the map.
   *
   * In this mode the two are the same thing — the map is turned to the heading,
   * so a map-aligned arrow at that heading points up anyway — except that they
   * are driven by two different animators. The camera's rotation is a native
   * linear ramp between ticks; the icon's `iconRotate` is a discrete prop that
   * lands once per tick. The arrow therefore twitches against a map that is
   * gliding under it, which is exactly the mode in which the arrow is being
   * stared at. Pinning it to the viewport removes the disagreement rather than
   * trying to synchronise two clocks.
   */
  lockUpright: boolean;
}) {
  // Course-up draws a constant, so it must not subscribe to the VALUE — the
  // ticker publishes ~30 times a second and this component commits a
  // GeoJSONSource plus two symbol layers to MLRN on every render. Same split as
  // LiveCompassStrip below, for the same reason.
  return lockUpright ? (
    <UprightUserMarker
      coord={coord}
      markerColorId={markerColorId}
      quality={quality}
    />
  ) : (
    <BearingUserMarker
      coord={coord}
      markerColorId={markerColorId}
      quality={quality}
    />
  );
});

const UprightUserMarker = memo(function UprightUserMarker(
  props: UserMarkerProps,
) {
  // Only "is there a heading at all" can change here, which is twice a session.
  return (
    <UserMarkerLayers
      {...props}
      heading={useHasLiveHeading() ? 0 : null}
      upright
    />
  );
});

const BearingUserMarker = memo(function BearingUserMarker(
  props: UserMarkerProps,
) {
  return (
    <UserMarkerLayers {...props} heading={useLiveHeading()} upright={false} />
  );
});

type UserMarkerProps = {
  coord: [number, number];
  markerColorId: MarkerColorId;
  quality: FixQuality;
};

function UserMarkerLayers({
  coord,
  markerColorId,
  quality,
  heading,
  upright,
}: UserMarkerProps & { heading: number | null; upright: boolean }) {
  const rotationAlignment = upright ? ("viewport" as const) : ("map" as const);
  // MLRN's GeoJSONSource JSON.stringifies `data` on every render it lets
  // through, so this must not be an object literal in the JSX.
  const shape = useMemo(
    () =>
      ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: coord },
        properties: {},
      }) as GeoJSON.Feature<GeoJSON.Point>,
    [coord],
  );
  return (
    <GeoJSONSource id="user-location" data={shape}>
      {/* An arrow, not a dot: a dot says where you are and a compass says which
          way north is, and the user is left to combine them while standing on a
          ledge. The arrow answers both at once — which is why the heading
          watcher runs for as long as the marker is on screen, not only in
          course-up. */}
      <Layer
        key="user-location-dot"
        type="symbol"
        id="user-location-dot"
        style={{
          // One baked PNG per colour (USER_MARKER_IMAGES) rather than a
          // single SDF sprite recoloured via iconColor — see that constant
          // for why.
          // GREY WHEN THE FIX IS NOT WORTH ITS COLOUR. The arrow still points
          // where the compass says (that sensor is fine, and needs no sky) —
          // only the claim about WHERE it is standing is withdrawn.
          iconImage:
            quality === "live"
              ? `user-arrow-${markerColorId}`
              : "user-arrow-stale",
          iconSize: 0.42,
          iconRotate: heading ?? 0,
          iconRotationAlignment: rotationAlignment,
          iconAllowOverlap: true,
          iconIgnorePlacement: true,
        }}
      />
    </GeoJSONSource>
  );
}

/**
 * Locate-me sprite: one baked PNG per Settings → Map colour (MARKER_COLORS),
 * picked by `iconImage` — not a single image recoloured at runtime via SDF.
 *
 * Runtime SDF recolouring (one image, `sdf: true`, `iconColor`/
 * `iconHaloColor` at the layer) renders poorly here: MapLibre's SDF path
 * expects the source alpha channel to encode a genuine distance field with a
 * broad gradient, and a standard icon with an ordinary ~1px anti-aliased edge
 * fed through the SDF renderer produces a ragged, semi-transparent fringe
 * rather than a clean halo (worse at the larger 0.42 iconSize than at 0.28).
 * The colour set is small and fixed (six entries, `mapPreferences.ts`), so
 * baking each one — fill plus a properly anti-aliased outline, generated once
 * and committed as a PNG — is both simpler and correct, at the cost of one
 * extra registered image per colour instead of one.
 *
 * Module constant + memo: an inline object literal would re-register
 * every image with the native map on every render of the screen.
 *
 * The `require` calls have to stay static string literals — Metro resolves
 * assets at bundle time and can't follow a templated path — so this can't be
 * built by mapping over MARKER_COLOR_ORDER; a new colour needs a line here
 * too. The `Record<...MarkerColorId>` annotation is the check that catches a
 * forgotten one: a colour missing its `user-arrow-<id>` entry fails
 * typecheck rather than falling back to nothing at runtime.
 */
const USER_MARKER_IMAGES: Record<
  `user-arrow-${MarkerColorId}` | "user-arrow-stale",
  { source: number }
> = {
  "user-arrow-blue": { source: require("../../assets/user-arrow-blue.png") },
  "user-arrow-amber": { source: require("../../assets/user-arrow-amber.png") },
  "user-arrow-red": { source: require("../../assets/user-arrow-red.png") },
  "user-arrow-green": { source: require("../../assets/user-arrow-green.png") },
  "user-arrow-violet": {
    source: require("../../assets/user-arrow-violet.png"),
  },
  "user-arrow-white": { source: require("../../assets/user-arrow-white.png") },
  /** Not a colour choice — the state the arrow falls back to when the fix
   *  behind it goes stale or coarse. Same artwork as the others (white halo
   *  included), fill desaturated to #8A8F94, so nothing but the hue changes and
   *  the user is not asked to notice a shape. */
  "user-arrow-stale": { source: require("../../assets/user-arrow-stale.png") },
};

const UserMarkerImages = memo(function UserMarkerImages() {
  return <Images images={USER_MARKER_IMAGES} />;
});

/**
 * The route direction arrowhead, registered ONCE for every layer that draws
 * one (saved routes and the draft alike) — a style image is global to the map,
 * so two components defining `route-arrow` would race over the same name.
 *
 * `sdf: true`, unlike the marker images above, and the distinction is the
 * reason that one is baked per colour and this one is not: the fringe problem
 * described there came from feeding a RASTERISED shape — anti-aliased edge and
 * all — through the SDF renderer, which treats that soft edge as distance data.
 * `scripts/generate-route-arrow-sdf.mjs` computes the exact distance to the
 * arrowhead's edges instead, so the field is a real one and the halo comes back
 * clean. A route's colour is per-feature (`routeColor`), so baking one image
 * per colour is not available here anyway.
 *
 * Inlined as a data URI rather than `require`d, unlike those: a locally-built
 * debuggable release resolves every `require`d asset to an empty uri and draws
 * nothing, silently. At 389 bytes the base64 is cheaper than the asset entry
 * would be.
 */
const ROUTE_ARROW_IMAGES = {
  [ROUTE_ARROW_IMAGE]: { source: { uri: ROUTE_ARROW_SDF_URI }, sdf: true },
};

const RouteArrowImage = memo(function RouteArrowImage() {
  return <Images images={ROUTE_ARROW_IMAGES} />;
});

/** The compass tape, on the same subscription and for the same reason. */
const SubscribedCompassStrip = memo(function SubscribedCompassStrip({
  width,
  reference,
}: {
  width: number;
  reference: NorthReference;
}) {
  const heading = useQuantisedLiveHeading();
  return <CompassStrip heading={heading} width={width} reference={reference} />;
});

/**
 * The switch sits OUTSIDE the subscription, so a tape that is turned off (the
 * default) is not re-rendered by every sample just to throw the value away.
 */
const LiveCompassStrip = memo(function LiveCompassStrip({
  enabled,
  width,
  reference,
}: {
  enabled: boolean;
  width: number;
  reference: NorthReference;
}) {
  if (!enabled)
    return <CompassStrip heading={null} width={width} reference={reference} />;
  return <SubscribedCompassStrip width={width} reference={reference} />;
});

export function MapScreen({
  onOpenPlace,
  onOpenSaved,
  onImportFile,
  onSaveMapsOffline,
  onPickPoint,
  focus,
  editRoute,
  drawRouteFor,
  continueTrack,
  startRecording,
  navigatePlace,
  planMode,
  onOpenPlan,
}: {
  onOpenPlace: (placeId: string, name: string) => void;
  /**
   * Opens the offline-download screen on the ground the user is looking at, so
   * framing an area starts from what they already framed by panning here.
   */
  onSaveMapsOffline?: (context: {
    basemapId: BasemapId;
    center: [number, number];
    zoom: number;
  }) => void;
  // Opens the Saved tab on one category, from the layer sheet's regions row.
  onOpenSaved?: (category: "region") => void;
  /** The layers sheet's "Import a file": Saved, with the file picker open. */
  onImportFile?: () => void;
  /**
   * Open the full-screen point picker for the place form, starting on
   * `from` when the form already holds a coordinate. The answer comes back
   * through `map/pickedPoint.ts`, collected when this screen regains focus —
   * the same round trip the Saved tab's form makes.
   */
  onPickPoint: (
    from: { latitude: number; longitude: number } | null,
    /** The place being moved, so the picker can leave its pin off. */
    hidePlaceId?: string,
  ) => void;
  // "Show on map" from the Saved tab: fit this bbox once on arrival. `nonce`
  // makes a repeat request for the same asset refocus instead of no-op.
  // Coordinates stay in navigation params + component state — never logged.
  focus?: {
    bbox: [number, number, number, number];
    nonce: number;
    /**
     * Switch to this basemap on arrival. Set when the asset being shown IS a
     * basemap's tiles (a downloaded region) — flying to one while a different
     * basemap is selected shows a blank rectangle, which reads as a failed
     * download rather than as the wrong layer.
     */
    basemapId?: BasemapId;
    /** Which saved item this is, to toggle its layer on before flying. */
    reveal?: SavedItemReveal;
  } | null;
  // "Edit points" from the Saved tab: arm the draw tool on a saved route. An
  // id only — the geometry comes from the mirror.
  editRoute?: { routeId: string; nonce: number } | null;
  // "Draw one on the map": arm the tool. From a place it carries that
  // place's id and saves into its route slot; from the Saved tab's add sheet
  // `placeId` is null and the route belongs to nothing until the user links
  // it.
  drawRouteFor?: {
    placeId: string | null;
    /** Drawn from this plan's page: the finished route is made in it, in a
     *  colour from `planRouteColors` that the plan's ways lack. */
    planId?: string;
    planRouteColors?: string[];
    nonce: number;
  } | null;
  /** Back to a plan's page: its banner was tapped, or a route drawn for it
   *  was saved. */
  onOpenPlan?: (planId: string, notice?: string) => void;
  // "Continue recording" from the Saved tab: pick a finished track back up. An
  // id only; the row comes from this screen's own list. It lands here rather
  // than being done on Saved because arming the recorder needs the location
  // prompt (which cannot be raised from a sheet) and because the map is what
  // has to end up in recording mode.
  continueTrack?: { trackId: string; nonce: number } | null;
  // "Record a track" from the Saved tab's add sheet. Same reasoning as
  // `continueTrack`: the prompt and the recording mode both belong here.
  startRecording?: { nonce: number } | null;
  // "Navigate to this place". An id only — the point comes from the mirror
  // this screen already reads, so no coordinate travels in navigation params.
  navigatePlace?: { placeId: string; nonce: number } | null;
  // "Show on map" from a plan: the plan's items only, from the phone's cached
  // copy, until "Back to my map". An id only.
  planMode?: { planId: string; nonce: number } | null;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  // "Use only saved maps" forces the resolver to local artifacts even with
  // signal — battery saver + predictability in the field.
  const [offlineOnly, setOfflineOnly] = useState(false);
  const connectivity = useConnectivity(offlineOnly);
  /** Mirror for `noteReadoutFix`, memoised once — see `dotWantedRef`. */
  const offlineOnlyRef = useRef(offlineOnly);
  useLayoutEffect(() => {
    offlineOnlyRef.current = offlineOnly;
    setOfflineOnlyMode(offlineOnly);
  });
  const { artifacts } = useMapArtifacts();
  // Bundled glyph/sprite install. Map render is gated below until it
  // resolves — swapping the style's glyphs URL after mount rebuilds the whole
  // style. Post-install launches resolve in ~ms; install failure falls back
  // to the remote asset host (online-only labels).
  const basemapAssets = useBasemapAssets();
  const shellStyle = useShellStyle(
    basemapAssets.localBaseUrl,
    PROTOMAPS_FLAVOR,
  );
  // Whether the Map (and therefore the camera) is mounted at all — the same
  // condition as the render gate at the bottom of this component. Anything that
  // drives the camera from an effect has to wait for this.
  const mapReady = basemapAssets.localBaseUrl != null || basemapAssets.failed;
  // Seeded from (and written back to) the device preference: a map that reset
  // to the default on every launch made the choice worth nothing.
  const [pickedBasemapId, setBasemapId] = useState<BasemapId>(
    readBasemapPreference,
  );
  const chooseBasemap = useCallback((next: BasemapId) => {
    setBasemapId(next);
    setBasemapPreference(next);
  }, []);
  const [terrainLayers, setTerrainLayersState] = useState(readTerrainLayers);
  const chooseTerrainLayer = useCallback(
    (key: TerrainSwitchKey, on: boolean) => {
      setTerrainLayersState((prev) => {
        const next = { ...prev, [key]: on };
        setTerrainLayers(next);
        return next;
      });
    },
    [],
  );
  const [coverageCarrier, setCoverageCarrierState] =
    useState(readCoverageCarrier);
  const chooseCoverageCarrier = useCallback((next: CarrierId) => {
    setCoverageCarrierState(next);
    setCoverageCarrier(next);
  }, []);
  const [weatherLayerKey, setWeatherLayerKey] =
    useState<WeatherLayerKey>(readWeatherLayer);
  const chooseOverlayChoice = useCallback(
    (key: OverlayTerrainKey, value: string) => {
      // The sheet offers only the carriers of the region it shows.
      if (key === "coverage") chooseCoverageCarrier(value);
      if (key === "weather") {
        const next = weatherLayer(value).key;
        setWeatherLayerKey(next);
        setWeatherLayer(next);
      }
    },
    [chooseCoverageCarrier],
  );
  const slopeBands = useSlopeBands();
  const [layersOpen] = useState(createLayersOpen);
  const [attributionOpen, setAttributionOpen] = useState(false);
  // Press-and-hold target, and the point handed to the place form once that
  // sheet has actually closed (never two sheets at once — DESIGN.md).
  const [longPressPoint, setLongPressPoint] = useState<MapPoint | null>(null);
  /** Set with `tappedPoint` when the press landed on the location arrow: the
   *  sheet is then about the fix itself. */
  const [tappedFix, setTappedFix] = useState<OwnFix | null>(null);
  /** Where the user last tapped — the point panel's subject, and its dot. */
  const [tappedPoint, setTappedPoint] = useState<MapPoint | null>(null);
  /** The pin for a searched location: gone at the next map press (searchPinAfter). */
  const [searchPin, setSearchPin] = useState<SearchPin | null>(null);
  const [tappedLand, setTappedLand] = useState<string | null>(null);
  const [tappedFire, setTappedFire] = useState<string | null>(null);
  const [tappedCoverage, setTappedCoverage] = useState<string | null>(null);
  /** The tap `tappedLand`, `tappedFire` and `tappedCoverage` are being read for: a later tap's answer alone counts. */
  const landAskedFor = useRef<MapPoint | null>(null);
  const [addPlaceAt, setAddPlaceAt] = useState<MapPoint | null>(null);
  const pendingPlacePoint = useRef<MapPoint | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastNonce = useRef(0);
  const notify = useCallback(
    (
      text: string,
      tone: "done" | "error",
      action?: ToastMessage["action"],
      informs?: boolean,
    ) => {
      toastNonce.current += 1;
      setToast({ text, tone, nonce: toastNonce.current, action, informs });
    },
    [],
  );
  /**
   * The ground actually on screen, read back from the map when a move settles.
   *
   * Asked of MapLibre rather than derived from centre + zoom + window size,
   * because the map ROTATES: a course-up view's axis-aligned extent is up to
   * √2 wider than the same camera facing north, and the offline notice would be
   * wrong at exactly the moment (walking, map turning) it matters. Null until
   * the first settle. Coordinates stay in component state — never logged.
   */
  const [viewportBbox, setViewportBbox] = useState<{
    west: number;
    south: number;
    east: number;
    north: number;
  } | null>(null);
  // A basemap whose tile server is down is not drawn; the fallback is, and the
  // pick stays, so the map returns to it when the server answers again.
  const regionIds = useRegions();
  // Read once: the camera's `initialViewState` is only honoured on the first render.
  const [home] = useState(() => homeView(regionIds));
  // The ground the map shows decides the basemaps on offer, not the account's
  // regions (ADR 0051): the settled view, or the opening point before the first.
  const basemapView = useMemo(
    () => viewportBbox ?? pointBox(...home.center),
    [viewportBbox, home],
  );
  // The pick can outlive its ground: the map panned somewhere that does not
  // offer it.
  const basemapId = effectiveBasemap(pickedBasemapId, basemapView);
  const { down: downBasemaps, probe: probeBasemaps } = useDownBasemaps(
    connectivity === "online",
    basemapView,
  );
  const shownBasemapId = basemapToShow(
    basemapId,
    downBasemaps,
    basemapFallbackFor(basemapId, downBasemaps, basemapView),
  );
  // Both point tools run the SAME draft model — same anchors, same drag,
  // delete and snapping. What differs is the exit (measure discards silently,
  // route draw confirms and saves) and the ink (shared/DESIGN.md §11).
  const measureDraft = useRouteDraft();
  const routeDraft = useRouteDraft();
  const measuring = measureDraft.active;
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [savingRoute, setSavingRoute] = useState(false);
  /** A drag ends with a tap that also fires onSelected; this tells the two
   *  apart so dropping a handle doesn't select it. */
  /** When the last real anchor DROP happened, so the select it fires can be
   *  told from a fresh tap. See `ANCHOR_DROP_SELECT_MS`. */
  const anchorDropAt = useRef(0);
  /** The anchor the user has tapped, in the ARMED tool's draft.
   *
   *  A tap on a handle picks it out and the panel grows a "Remove point"
   *  button; a tap anywhere else lets it go. One piece of state for both tools,
   *  because only one of them is ever armed. This replaced a modal confirm
   *  raised from the annotation's `onSelect`, which the user never found —
   *  selecting first is what makes the delete deliberate, so the dialog had
   *  nothing left to add. */
  const [selectedAnchor, setSelectedAnchor] = useState<number | null>(null);
  /**
   * Which side of the picked anchor its delete button sits on. Decided from
   * where the finger landed: the button goes to the LEFT of the point, except
   * near the left edge of the screen, where a left-hand button would be drawn
   * half off it. Screen x arrives in dp — MLRN divides the native press point
   * by the display density before emitting it (MLRNMapView.kt).
   */
  const [selectedAnchorSide, setSelectedAnchorSide] = useState<
    "left" | "right"
  >("left");
  /** A handle is being dragged. Only the delete button reads it, to get out of
   *  the way for the length of the gesture — it is pinned to the point being
   *  moved, so it would otherwise chase the finger across the map, sitting
   *  exactly where the finger is going. One render at each end of the drag,
   *  never per frame: the drag itself stays inside RouteDraftLayer. */
  const [anchorDragging, setAnchorDragging] = useState(false);
  /** Below this much room on the left, the button flips to the other side:
   *  the button itself plus its gap plus a margin off the edge. */
  const anchorDeleteSideFor = useCallback(
    (screenXDp: number | null): "left" | "right" =>
      screenXDp != null && screenXDp < ANCHOR_DELETE_FLIP_DP ? "right" : "left",
    [],
  );
  const [toolsOpen, setToolsOpen] = useState(false);
  // Set by a touch that starts on the + or the tray (bubbling, so before the
  // root sees it). A touch that starts anywhere else with the tray open closes
  // it at once, and the tap or long-press it may become is ignored by the map's
  // press handlers: a pan, pinch or drag carries on. Guard: toolsTouch.test.ts.
  const touchedTools = useRef(false);
  const markToolsTouch = useCallback(() => {
    touchedTools.current = true;
  }, []);
  const ignoreMapPress = useRef(false);
  const handleRootTouchStart = useCallback(() => {
    const outside = isOutsideToolsTouch(toolsOpen, touchedTools.current);
    touchedTools.current = false;
    ignoreMapPress.current = outside;
    if (outside) setToolsOpen(false);
  }, [toolsOpen]);
  // The speed/elevation chip's drawn height, once it has one: the ornament
  // margin below prefers it to the estimate.
  const [chipMeasured, setChipMeasured] = useState<number | null>(null);
  const [namingRoute, setNamingRoute] = useState(false);
  const drawingRoute = routeDraft.active;
  /** The draft the map's taps belong to, or null when no tool is armed. */
  const activeDraft: RouteDraftHandle | null = drawingRoute
    ? routeDraft
    : measuring
      ? measureDraft
      : null;
  /** Either point-collecting tool is armed — the flag every tap surface reads. */
  const collectingPoints = activeDraft !== null;
  /** A selection is an INDEX, so anything that changes how many anchors there
   *  are can slide it onto a different point — undo, clear, delete, a new tap,
   *  an insert, switching tools. Dropping it on any count change is one rule
   *  instead of six, and a drag (which never changes the count) keeps it. */
  const anchorCount = activeDraft?.anchors.length ?? 0;
  const [selectionAnchorCount, setSelectionAnchorCount] = useState(anchorCount);
  if (selectionAnchorCount !== anchorCount) {
    setSelectionAnchorCount(anchorCount);
    setSelectedAnchor(null);
  }
  const routes = useMirrorRoutes();
  // The user's own drawn routes, on by default: they are few, they are theirs,
  // and the map is where they are for. The switch lives in the layers sheet.
  const [showRoutes, setShowRoutes] = useState(true);
  // Tracks master switch, on by default. A boolean (not derived from the track
  // rows' `visible`) so it toggles smoothly and stays toggleable with zero
  // tracks — the layer sheet's Tracks switch drives this directly.
  const [showTracks, setShowTracks] = useState(true);
  // PLAN MODE: the plan's places and ways over the user's own, which draw
  // faint beside them. Read from the plans cache, so it works in a canyon for
  // any plan opened before.
  // Which plan is shown, and when it goes: `planModeReducer`.
  const [planState, planDispatch] = useReducer(
    planModeReducer,
    planMode,
    planModeStart,
  );
  if (planMode !== planState.arrivedFor)
    planDispatch({ type: "arrive", planMode });
  const { shownPlanId, plan: planOnMap } = planState;
  const [planPlaceId, setPlanPlaceId] = useState<string | null>(null);
  const leavePlan = () => planDispatch({ type: "leave" });
  // Re-read whenever the cache changes: a plan the user lost leaves the map,
  // one that gained items draws them.
  useEffect(() => {
    if (!shownPlanId) return;
    let cancelled = false;
    const read = () =>
      void readCachedPlan(shownPlanId)
        .then((cached) => {
          if (!cancelled)
            planDispatch({ type: "read", plan: cached?.plan ?? null });
        })
        .catch(console.error);
    read();
    const unsubscribe = onMirrorChanged(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [shownPlanId]);
  // Tapping a route opens its OPTIONS — the same panel Saved's ⋯ opens, with
  // the stats a sub-mode one row in (DESIGN.md: the same object offers the
  // same panel wherever it is tapped). Two sheets, one at a time, each holding
  // the id rather than the row — the row comes from the mirror so it stays
  // current if a sync lands while a sheet is open.
  const [optionsRouteId, setOptionsRouteId] = useState<string | null>(null);
  // Set when the draw was started from a place page; consumed by the save.
  const [draftPlaceId, setDraftPlaceId] = useState<string | null>(null);
  const [draftPlanId, setDraftPlanId] = useState<string | null>(null);
  /** The colour the draft will SAVE with, picked in the tool panel.
   *
   *  Null means "not chosen in this session", which is why the save writes the
   *  field only when it is set: a draft restored after the app was killed comes
   *  back with an `editingRouteId` and no colour, and writing null there would
   *  quietly strip the colour off the route being edited. The palette can only
   *  set a colour, never clear one, so nothing is lost by the gate. */
  const [draftColor, setDraftColor] = useState<string | null>(null);
  // "Place routes" layer (web parity), off by default: it is a lot of ink to
  // add to a map unasked, and the layers sheet is where it belongs.
  const [showPlaceRoutes, setShowPlaceRoutes] = useState(false);
  // The rest of the layer masters. Every kind drawn over the basemap now has
  // one, INCLUDING the three that never had a switch at all (own places,
  // shared places, waypoints) — a map you cannot take the pins off is a map
  // that cannot be read at a place's entrance, where they all overlap.
  //
  // Booleans in this screen's state, deliberately, and not derived from the
  // items' own `visible` columns: a master has to toggle with zero items behind
  // it (the layers tab lists every kind whether or not the phone holds any),
  // and a switch whose value comes back from an async DB write lags the thumb.
  // The per-item columns still exist and are still ANDed in below — they are
  // written from Saved now rather than from the map.
  const [showPlaces, setShowPlaces] = useState(MAP_OVERLAY_DEFAULTS.places);
  const [showSharedPlaces, setShowSharedPlaces] = useState(true);
  // Types whose pins are OFF, held as the exceptions rather than as the
  // allowed set: types arrive from the server and one created on another
  // device would otherwise be invisible here until this screen learned about
  // it. An empty set is "draw everything", which is also the cold-start state.
  const [hiddenPlaceTypeIds, setHiddenPlaceTypeIds] = useState<
    ReadonlySet<string>
  >(() => new Set<string>());
  const [showGeoPdfs, setShowGeoPdfs] = useState(true);
  const [showGauges, setShowGaugesState] = useState(readGaugesLayer);
  const setShowGauges = useCallback((on: boolean) => {
    setShowGaugesState(on);
    setGaugesLayer(on);
  }, []);
  const [showMgaGrid, setShowMgaGridState] = useState(readMgaGridLayer);
  const setShowMgaGrid = useCallback((on: boolean) => {
    setShowMgaGridState(on);
    setMgaGridLayer(on);
  }, []);
  const [gaugeId, setGaugeId] = useState<string | null>(null);
  const [gaugeNow, setGaugeNow] = useState(0);
  const [showVectorImports, setShowVectorImports] = useState(true);
  const [routesStatus, setRoutesStatus] = useState<PlaceRoutesStatus | null>(
    null,
  );
  // Settled camera readout, used only to hand the offline-download screen the
  // ground the user is looking at. The scale bar does NOT read this: it follows
  // the camera continuously through its own ref (see scaleBarRef), because
  // re-rendering this screen at gesture rate would re-reconcile every layer.
  const [camera, setCamera] = useState({
    zoom: home.zoom,
    latitude: home.center[1],
    longitude: home.center[0],
  });
  // Hand the settled camera to the module store the offline-download screen
  // reads, so it opens on this ground whether it was reached from here or from
  // the Saved tab (which has no camera of its own). Memory only — see
  // lastCamera.ts.
  useEffect(() => {
    rememberMapCamera({
      center: [camera.longitude, camera.latitude],
      zoom: camera.zoom,
      basemapId,
    });
  }, [camera, basemapId]);
  const scaleBarRef = useRef<ScaleBarHandle>(null);
  /** Set once the user has panned/zoomed themselves — see the open-on-location effect. */
  const userMovedCamera = useRef(false);
  const insets = useSafeAreaInsets();
  const {
    width: windowWidth,
    height: windowHeight,
    fontScale,
  } = useWindowDimensions();
  /**
   * How tall the map is, for course-up's forward camera offset. The window,
   * not a measured view: the Map is the whole screen behind the chrome, and
   * a ref rather than a dep so `setCameraStop` stays stable.
   */
  const mapHeight = useRef(windowHeight);
  useLayoutEffect(() => {
    mapHeight.current = windowHeight;
  });
  // What new segments follow. Device-scoped and persisted, read once so the
  // tool is armed correctly on its first frame.
  const [snapMode, setSnapMode] = useState<SnapMode>(readSnapMode);
  const handleSnapModeChange = useCallback((mode: SnapMode) => {
    setSnapMode(mode);
    // Best-effort: a device that refuses to store the preference still gets
    // the behaviour for this session.
    writeSnapMode(mode);
  }, []);
  const mapRef = useRef<MapRef>(null);
  // The compass switch lives in Settings, on another tab, so its value is
  // re-read on focus rather than only at mount.
  const [compassEnabled, setCompassEnabled] = useState(isCompassEnabled);
  // The Map settings page writes these five and lives on another tab, so they
  // are re-read on focus alongside the compass rather than only at mount. All
  // five reads are synchronous (`prefsDb`), so the first frame after a change is
  // already correct — a chrome column that slides across a beat later would be
  // its own bug.
  const [controlSide, setControlSide] =
    useState<MapControlSide>(readMapControlSide);
  const [markerColorId, setMarkerColorId] =
    useState<MarkerColorId>(readMarkerColorId);
  const [keepAwakeMode, setKeepAwakeMode] =
    useState<KeepAwakeMode>(readKeepAwakeMode);
  const [northUpLocked, setNorthUpLocked] = useState(isNorthUpLocked);
  // Mirror, for the gesture callbacks: they are memoised once and would
  // otherwise close over the value this screen had when it mounted.
  const northUpLockedRef = useRef(northUpLocked);
  useLayoutEffect(() => {
    northUpLockedRef.current = northUpLocked;
  });
  const [longPressAction, setLongPressAction] =
    useState<LongPressAction>(readLongPressAction);
  const [northReference, setNorthReference] =
    useState<NorthReference>(readNorthReference);
  const [scaleBarEnabled, setScaleBarEnabled] = useState(isScaleBarEnabled);
  const [speedElevationEnabled, setSpeedElevationEnabled] = useState(
    isSpeedElevationEnabled,
  );
  const [compassWarningsEnabled, setCompassWarningsEnabled] = useState(
    isCompassWarningsEnabled,
  );
  /** Mirror for `noteReadoutFix`, memoised once — see `dotWantedRef`. */
  const speedElevationEnabledRef = useRef(speedElevationEnabled);
  useLayoutEffect(() => {
    speedElevationEnabledRef.current = speedElevationEnabled;
  });
  useFocusEffect(
    useCallback(() => {
      setCompassEnabled(isCompassEnabled());
      setControlSide(readMapControlSide());
      setMarkerColorId(readMarkerColorId());
      setKeepAwakeMode(readKeepAwakeMode());
      setNorthUpLocked(isNorthUpLocked());
      setLongPressAction(readLongPressAction());
      setNorthReference(readNorthReference());
      setScaleBarEnabled(isScaleBarEnabled());
      setSpeedElevationEnabled(isSpeedElevationEnabled());
      setCompassWarningsEnabled(isCompassWarningsEnabled());
    }, []),
  );
  // Follow modes: follow recenters on each fix (north-up); course-up
  // additionally rotates the map to the direction of travel. The locate
  // button cycles off → follow → course-up → off.
  const [followMode, setFollowMode] = useState<FollowMode>("off");
  const followModeRef = useRef(followMode);
  useLayoutEffect(() => {
    followModeRef.current = followMode;
  });
  /** Live zoom and heading, so a pinch starts from what is actually on screen. */
  const zoomRef = useRef(home.zoom);
  const headingRef = useRef(0);
  const cameraRef = useRef<React.ComponentRef<typeof Camera>>(null);
  // MLRN's native camera KEEPS the last stop handed to it imperatively, and
  // under the new architecture the legacy-interop layer re-sends that view's
  // props on later commits — so any re-render of this screen replays the last
  // camera move. Left alone, that makes the map unpannable after a programmatic
  // move (each region change writes the readout state below ⇒ re-render ⇒
  // replay ⇒ region change…) and it outlives whatever asked for the move: a
  // route fit still yanked the camera back after the route was dismissed.
  // Fix: once a move has settled, overwrite the stop with an empty one
  // (no target, no animation ⇒ "stay where you are"), so a later replay is a
  // no-op. Every camera write goes through the two helpers below so nothing
  // can leave a stale stop behind.
  const stopNeedsReset = useRef(false);
  const setCameraStop = useCallback((stop: CameraStop) => {
    if (!cameraRef.current) return;
    stopNeedsReset.current = true;
    // A stop that names a zoom or a heading IS the new truth for the running
    // camera — recorded here rather than waiting for MapLibre to report it back,
    // because the report comes late and can arrive out of order (see
    // `handleRegionDidChange`).
    if (typeof stop.zoom === "number") zoomRef.current = stop.zoom;
    if (typeof stop.bearing === "number") headingRef.current = stop.bearing;
    // Restores MLRN 10's implicit ease, which MLRN 11 turned into a jump —
    // applied here rather than at ~15 call sites. See `cameraStop.ts`.
    const eased = withDefaultEasing(stop);
    // Nothing on this screen writes a bounds stop (`fitCameraToBbox` calls
    // fitBounds directly), but CameraStop covers both shapes, so the centre
    // has to be narrowed out of the union before it can be read.
    // Course-up puts the user three quarters of the way down the screen, by
    // looking at a point AHEAD of them rather than at them (heading.ts,
    // POV_USER_SCREEN_FRACTION). Applied here so it covers every stop that
    // carries a target — the rotation ticker's, the fix recentre, a pinch frame
    // — and, more to the point, so leaving the mode un-does it everywhere at
    // once. MapLibre's camera padding would have been the obvious tool and is
    // not usable: Android only applies it on a stop that has a target, so it
    // survives the ones that don't and the map stays offset after course-up.
    const target = "center" in eased ? eased.center : undefined;
    void cameraRef.current.setStop(
      followModeRef.current === "course-up" && target
        ? ({
            ...eased,
            center: povCameraCenter(
              target as [number, number],
              eased.bearing ?? headingRef.current,
              eased.zoom ?? zoomRef.current,
              mapHeight.current,
            ),
          } as CameraStop)
        : eased,
    );
  }, []);
  /**
   * Let the next settled region report set the running camera even though this
   * screen is driving.
   *
   * `fitCameraToBbox` is the one camera move whose zoom we cannot know in
   * advance — MapLibre picks it from the bounds — so it is the one case where
   * the report back is the only source of truth.
   */
  const acceptSettleCamera = useRef(false);
  const fitCameraToBbox = useCallback(
    (bbox: [number, number, number, number], padding = 40, top = padding) => {
      if (!cameraRef.current) return;
      const [west, south, east, north] = bbox;
      stopNeedsReset.current = true;
      // MapLibre chooses the zoom here, so the settle is the only place we can
      // learn it — even if this screen is otherwise driving the camera.
      acceptSettleCamera.current = true;
      // A route with a single point (a lone waypoint file) has a zero-area
      // bbox; fitting to it asks the camera for infinite zoom. Centre on the
      // point at a fixed close zoom instead.
      if (
        east - west < DEGENERATE_BBOX_DEGREES &&
        north - south < DEGENERATE_BBOX_DEGREES
      ) {
        void cameraRef.current.setStop({
          center: [(west + east) / 2, (south + north) / 2],
          zoom: SINGLE_POINT_ZOOM,
          duration: 600,
          // Explicit for the same reason as `setCameraStop`'s default: this
          // call bypasses that helper, and an omitted easing is a jump.
          easing: "ease",
        });
        return;
      }
      // Bounds are west, south, east, north (GeoJSON order) in MLRN 11 — the
      // same numbers this function already takes as its bbox.
      cameraRef.current.fitBounds(bbox, {
        padding: {
          top,
          right: padding,
          bottom: padding,
          left: padding,
        },
        duration: 600,
      });
    },
    [],
  );
  const [userCoord, setUserCoord] = useState<[number, number] | null>(null);
  // The heading itself is NOT state here: it is published to heading.ts and
  // read by the two components that draw it (see `publishHeading`). Keeping it
  // in this screen's state re-rendered the whole map on every compass sample.
  // Latest fix, in a ref as well as in state: entering a follow mode has to
  // recentre NOW, from the sensor callback's own value, not on the next render.
  const latestFix = useRef<[number, number] | null>(null);
  /** The freshest delivery as the platform gave it: what a press on the arrow
   *  reads, because the arrow itself only moves every 5 m. */
  const lastPosition = useRef<Location.LocationObject | null>(null);
  // The heading chase (heading.ts). Samples go in from the sensor callback, the
  // display comes out of a fixed-rate ticker; both live in refs because both
  // run outside React's render cycle.
  const headingFilter = useRef(createHeadingFilter());
  const headingTicker = useRef<ReturnType<typeof setInterval> | null>(null);
  /** The double-tap-to-zoom ramp (see `zoomRampValue`) — a short-lived
   *  requestAnimationFrame loop, one-shot per double tap. A FRAME loop rather
   *  than an interval because the ramp jumps the camera per frame instead of
   *  animating it (see `startZoomRamp`), so the display's clock is the one that
   *  matters. */
  const zoomRampFrame = useRef<number | null>(null);
  const lastPovBearing = useRef<number | null>(null);
  /** When the last course-up camera stop was written, for its duration. */
  const lastPovWriteAt = useRef(0);
  // False, now that the marker is on from the start: a true here would fly the
  // camera to FOLLOW_ZOOM on the first fix of every launch, yanking a map the
  // user never asked to be moved. Nothing is lost — the locate button reaches
  // `recentre`, which already carries FOLLOW_ZOOM, so asking to be taken to
  // yourself still zooms.
  //
  // ponytail: with `dotWanted` never false, this ref and the tail of
  // `handleLocateMe` that sets it are unreachable, as is `applyFix`'s
  // `!dotWantedRef.current` guard and the `dotWanted &&` in the marker's JSX.
  // Left in place deliberately rather than unpicked in the same commit that
  // changed the behaviour; collapse them once this has been in the field.
  const firstFix = useRef(false);

  // Unmount teardown for the sensors is the effects' own cleanup below. Both
  // subscriptions are assigned from an `await` and one resolving after
  // teardown would leak a sensor for the life of the process. Each effect
  // carries that guard for its own teardown — which is a blur or a background
  // as well as an unmount.

  // Place overlay reads the offline mirror: instant, and the map
  // keeps its pins in airplane mode.
  const places = useMirrorPlaces();
  // Every place route ATTACHMENT on the account. Read here rather than beside
  // its tally below, because the route tool's save consults it to see what it
  // would displace (routeSlot.ts) and that runs earlier in this component.
  const { data: placeTrackMedia } = useMirrorPlaceTracks(TRACK_MIME_TYPES);
  // Only for the trip form a place pin can open — the type vocabulary is the
  // user's own history, and a form that offered fewer types here than on the
  // Logs tab would be the same drift this sheet exists to remove.
  const trips = useMirrorTrips();
  const tripTypes = useMemo(
    () => distinctTripTypes(trips.data ?? []),
    [trips.data],
  );
  // Both of these are account-backed. A guest gets no LiDAR overlays at all,
  // and the default vector style — which is what every user sees offline
  // anyway, so the map itself is unaffected.
  const isGuest = useAccountState().accountState === "guest";
  // "Saved, and synced" is a promise only a connected, empty outbox keeps.
  const pendingSyncCount = usePendingSyncCount();
  const savedHereOnly =
    connectivity !== "online" || isGuest || pendingSyncCount > 0;
  const overlays = useApiQuery(
    getCompletedOverlays,
    t`Couldn't load your sharpened areas.`,
    !isGuest,
  );
  // The sharpened areas the user can see: the Terrain group reads each one's
  // own archive inside it (sourceResolver.ts `routeTerrain`), with the epoch
  // the list was asked in, so a sign-out wipe running while the map is still
  // mounted stops it (sharpenedArchives.ts `sharpenedAreasOf`).
  const { sharpenedAreas, areasEpoch } = useMemo(
    () => sharpenedAreasOf(overlays.data, !isGuest),
    [isGuest, overlays.data],
  );
  // Before the sources that read them mount (sharpenedArchives.ts).
  useMemo(
    () => serveSharpenedArchives(sharpenedAreas, areasEpoch),
    [sharpenedAreas, areasEpoch],
  );
  // Each list that loads is kept, without its URLs, for the offline sampler,
  // the climb upgrade and the offline map (offline/sharpenedAreaStore.ts).
  useEffect(() => {
    if (overlays.data && !isGuest)
      void rememberSharpenedAreas(sharpenedAreas, areasEpoch);
  }, [overlays.data, isGuest, sharpenedAreas, areasEpoch]);
  // The map draws its saved area clips from the kept list, read again
  // whenever it changes: the save screen keeps the list it cut from, which
  // can be newer than this one.
  const [keptAreas, setKeptAreas] = useState<readonly SharpenedArea[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void savedSharpenedAreas().then((kept) => {
        if (live) setKeptAreas(kept);
      });
    read();
    const stop = subscribeSharpenedAreas(read);
    return () => {
      live = false;
      stop();
    };
  }, []);
  const ctx: ResolveContext = useMemo(
    () => ({
      connectivity,
      artifacts,
      cdnBaseUrl: config.topoCdnBaseUrl,
      sharpenedAreas,
      keptSharpenedAreas: isGuest ? [] : keptAreas,
    }),
    [connectivity, artifacts, sharpenedAreas, isGuest, keptAreas],
  );

  /**
   * What is actually DRAWN, as against what the user has picked.
   *
   * Mounting the vector basemap is ~70 MLRN layer components in one commit,
   * and React cannot split a commit — so tapping "OSM Vector" in the
   * layers sheet froze everything for about a second before the row even
   * showed a tick, which reads as the tap having missed. Deferring the value
   * the MAP renders from lets the urgent half (the sheet's selection, its
   * press feedback, its close animation) commit first at full priority, and
   * the layer mount follow as a low-priority render. The freeze is not gone —
   * the commit is still one lump of work — but it lands after the app has
   * acknowledged the tap rather than in place of acknowledging it.
   *
   * Everything downstream of "what is on screen" reads THIS: the resolver, the
   * layer-count arithmetic, the offline mask, the attribution and the offline
   * notice. `basemapId` itself stays the user's choice, and is what the picker
   * ticks and what the preference stores.
   */
  const renderedBasemapId = useDeferredValue(shownBasemapId);

  // The one region the map draws from (terrainRegion.ts): the vector basemap
  // and the Terrain group (shared terrain.ts) read its archives, and a layer
  // that region lacks draws nothing. The contours only where this basemap takes
  // them; offline, each is whatever clips were saved of it.
  const terrainRegion = useMemo(
    () => regionShown(viewportBbox, camera),
    [viewportBbox, camera],
  );
  const basemapResolved = useMemo(
    () =>
      resolveMapSource(
        {
          kind: "basemap",
          basemapId: renderedBasemapId,
          region: terrainRegion,
        },
        ctx,
      ),
    [renderedBasemapId, terrainRegion, ctx],
  );
  // The Gauges row reads OFF where the region has no feed, and the map's gauge
  // layer draws nothing there. The map reads the feed of the region it shows.
  const gaugeFeed = gaugeFeedOf(terrainRegion);
  const gaugesHere = gaugeFeed !== null;
  const gaugesShown = showGauges && gaugesHere;
  const {
    file: gaugeFile,
    settled: gaugesSettled,
    now: gaugesNow,
  } = useGauges(showGauges ? gaugeFeed : null);
  const landArchive = layerIn(terrainRegion, "land");
  const fireArchive = layerIn(terrainRegion, "fire");
  const hillshadeMinZoom = layerIn(terrainRegion, "hillshade")?.minzoom ?? 0;
  // Lit from the map, not the default viewport: MapLibre Native uploads a
  // viewport light once (hillshade_layer_tweaker.cpp), so the shading would
  // depend on the bearing the layer mounted at. One paint for every source.
  // Guard: `terrainRoutes.test.ts` ("hillshadeShading": "is the one fade from
  // the region's first zoom, for every hillshade source").
  const hillshadePaint = {
    "hillshade-illumination-anchor": "map",
    "hillshade-exaggeration": hillshadeShading(hillshadeMinZoom),
  } as const;
  const coverageArchive = layerIn(terrainRegion, "coverage");
  const contoursResolved = useMemo(
    () =>
      drawsNswContours(renderedBasemapId, terrainLayers.contours)
        ? writeTileJsons(
            resolveMapSource(
              { kind: "terrain", layer: "contours", region: terrainRegion },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [renderedBasemapId, terrainLayers.contours, terrainRegion, ctx, areasEpoch],
  );
  const landResolved = useMemo(
    () =>
      terrainLayers.land
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "land",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [terrainLayers.land, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  const landLayerIds = useMemo(
    () => landResolved.map((r) => `terrain-land-${r.key}`),
    [landResolved],
  );
  const fireResolved = useMemo(
    () =>
      terrainLayers.fire
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "fire",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [terrainLayers.fire, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  const fireLayerIdList = useMemo(
    () => fireResolved.flatMap((r) => fireLayerIds(r.key)),
    [fireResolved],
  );
  // Once per mount, so the tint ages with the map's own session, no timer.
  const [fireNow] = useState(() => new Date());
  const firePaints = useMemo(
    () => (fireArchive ? fireLayerPaints(fireArchive, fireNow) : null),
    [fireArchive, fireNow],
  );
  // The carrier that counts here: the stored pick only where the region lists
  // it, as the layers sheet reads it, so nothing is fetched or tapped for one
  // the row says is not chosen.
  const carrierHere = coverageCarrierHere(terrainRegion, coverageCarrier);
  const coverageOn = drawsCoverage(terrainLayers.coverage, carrierHere);
  const coverageResolved = useMemo(
    () =>
      coverageOn
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "coverage",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [coverageOn, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  const coverageLayerIdList = useMemo(
    () => coverageResolved.map((r) => coverageLayerId(r.key)),
    [coverageResolved],
  );
  const coveragePaint = useMemo(
    () => (coverageArchive ? coverageLayerPaint(coverageArchive) : null),
    [coverageArchive],
  );
  const coverageFilterExpr = useMemo(
    () =>
      coverageArchive && carrierHere
        ? coverageLayerFilter(coverageArchive, carrierHere)
        : undefined,
    [coverageArchive, carrierHere],
  );
  // Only a region with a forecast has a Weather overlay to draw.
  const weatherOn =
    terrainLayers.weather && layerIn(terrainRegion, "weather") !== null;
  const weatherArrows = weatherLayer(weatherLayerKey).arrows === true;
  const keptWeather = useKeptWeather();
  const weather = useWeatherMap(
    weatherOn,
    connectivity === "online",
    keptWeather,
    weatherArrows,
  );
  const [weatherPick, setWeatherPick] = useState<{
    path: string;
    step: number;
  } | null>(null);
  const weatherBar = weatherBarModel({
    status: weather.status,
    file: weather.file,
    layer: weatherLayerKey,
    picked: weatherPick,
    now: weather.now,
    online: connectivity === "online",
  });
  // The scrubber and the picker move at once; the map follows when they
  // rest, layer and step together, so a drag doesn't open an archive per step
  // passed and a new layer never draws for a moment at the old one's step.
  const weatherNowStep = weatherDrawnStep(weatherBar);
  const weatherSettled = useSettled(
    weatherNowStep === null ? null : `${weatherLayerKey}|${weatherNowStep}`,
    WEATHER_MAP.settleMs,
  );
  // The arrows follow the settled region, never a frame of a move; no view
  // while they are not drawn, so a pan does not re-render the layer for nothing.
  const weatherView = useMemo(
    () =>
      weatherOn && weatherArrows && viewportBbox
        ? { bounds: viewportBbox, zoom: camera.zoom }
        : null,
    [weatherOn, weatherArrows, viewportBbox, camera.zoom],
  );
  const weatherDrawn = useMemo(() => {
    if (!weatherOn || !weather.file || weatherSettled === null) return null;
    const [key, at] = weatherSettled.split("|");
    const layer = key as WeatherLayerKey;
    const step = Number(at);
    const source = weatherSource(weather.base, weather.file, layer, step);
    return source ? { source, layer, step } : null;
  }, [weatherOn, weather.file, weather.base, weatherSettled]);
  const weatherResolved = useMemo(
    () => (weatherDrawn ? [weatherDrawn.source] : []),
    [weatherDrawn],
  );
  // What the point sheet reads its weather figure from: what is drawn.
  const weatherPoint = useMemo(
    () =>
      weatherDrawn && weather.file
        ? weatherPointSource({
            base: weather.base,
            file: weather.file,
            layer: weatherDrawn.layer,
            step: weatherDrawn.step,
            wind: weather.wind,
            now: weather.now,
          })
        : null,
    [weatherDrawn, weather.file, weather.base, weather.wind, weather.now],
  );
  // The view picks which saved clip draws offline and nothing online, where
  // each pan would otherwise route the hillshade and slope over the world tier
  // again and rewrite their TileJSONs. Guard: `sharpenedWiring.test.ts` ("the
  // map": "re-resolves the hillshade and slope on a pan only offline").
  const terrainViewport = connectivity === "online" ? null : viewportBbox;
  const slopeResolved = useMemo(
    () =>
      terrainLayers.slope
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "slope",
                region: terrainRegion,
                viewport: terrainViewport,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [terrainLayers.slope, terrainRegion, terrainViewport, ctx, areasEpoch],
  );
  const hillshadeResolved = useMemo(
    () =>
      drawsNswHillshade(renderedBasemapId, terrainLayers.hillshade)
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "hillshade",
                region: terrainRegion,
                viewport: terrainViewport,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [
      renderedBasemapId,
      terrainLayers.hillshade,
      terrainRegion,
      terrainViewport,
      ctx,
      areasEpoch,
    ],
  );

  /**
   * Basemaps OTHER than the current one that have downloaded tiles covering
   * where the camera is looking.
   *
   * Offline, the basemap preference is whatever the user last chose, and it is
   * very often not one of the ones they saved for this gorge — so the map goes
   * blank and the only thing on screen said "no downloaded basemap for this
   * area", which is false and sends them away thinking the download failed.
   * The centre of the view is the honest test: it is the ground they are
   * actually looking at, not the corners of a bbox they may only be clipping.
   */
  /**
   * What the offline notice knows: whether the basemap being drawn has saved
   * tiles on screen, and whether any OTHER basemap does.
   *
   * Both answers come from the VIEWPORT rather than the resolver, because the
   * resolver reports a basemap as available the moment any region exists for it
   * anywhere — a phone with one saved region elsewhere must still warn when
   * looking at blank ground.
   */
  const coverageHere = useMemo(() => {
    if (connectivity === "online" || viewportBbox == null) {
      return { current: true, others: [] as BasemapId[] };
    }
    const covering = basemapsCoveringViewport(
      artifacts,
      viewportBbox,
      mobileBasemaps(viewportBbox),
      terrainRegion,
    );
    return {
      current: covering.includes(renderedBasemapId),
      others: covering.filter((id) => id !== renderedBasemapId),
    };
  }, [artifacts, renderedBasemapId, viewportBbox, connectivity, terrainRegion]);

  // Everywhere the phone has no saved tiles, blanked out — but only when the
  // basemap is actually being drawn FROM those saved tiles. Online there is
  // nothing to hide behind (see offlineMask.ts).
  const offlineMask = useMemo(() => {
    const boxes = offlineMaskBoxes(basemapResolved, artifacts);
    return boxes && offlineCoverageMask(boxes);
  }, [basemapResolved, artifacts]);

  // Union the online overlay list with downloaded artifacts, so saved overlays
  // list + render even on a cold offline launch (the online fetch has no
  // persistence and returns nothing then).
  const mergedOverlays = useMemo(
    () => mergeSavedOverlayJobs(overlays.data, artifacts),
    [overlays.data, artifacts],
  );

  const overlayRefs = useMemo(
    () =>
      // Only the vegetation layer is an overlay now; the rest of a sharpened
      // area draws through the Terrain group.
      terrainLayers.vegetation ? composeTopoOverlayRefs(mergedOverlays) : [],
    [mergedOverlays, terrainLayers.vegetation],
  );

  // "Show only these on the map" — the Places screen's filter, opt-in, handed
  // over as a set of ids (never a bbox; nothing persisted). Until that screen
  // has published, or with the option off, every place draws.
  //
  // NOT BUILT YET: the web also has a layer toggle that draws every place's
  // ROUTE (`showPlaceTracks` + GET /places/tracks). There is no mobile
  // equivalent — a route is drawn one at a time, transiently, from a place's
  // detail screen. It belongs in the map-page redesign, alongside the layer
  // sheet; the mirror already holds the files, so it can work offline.
  const mapFilter = usePlaceMapFilter();
  const allowedPlaceIds = useMemo(
    () =>
      mapFilter.enabled && mapFilter.visibleIds !== null
        ? new Set(mapFilter.visibleIds)
        : null,
    [mapFilter.enabled, mapFilter.visibleIds],
  );
  const withholdingPlaces = isWithholdingPlaces(mapFilter);

  // The type vocabulary: what colour each pin is drawn in, and what the layer
  // sheet lists under Places. Mirror-backed like everything else here, so it
  // works with no signal.
  const placeTypes = useMirrorPlaceTypes();
  // A plain record, not a `Map`: MapLibre's own `Map` is what that name means
  // in this file.
  const placeTypeColors = useMemo(() => {
    const colors: Record<string, string> = {};
    for (const type of placeTypes.data ?? []) colors[type.id] = type.color;
    return colors;
  }, [placeTypes.data]);

  const ownedPlaces = useMemo(
    () => (places.data ?? []).filter((c) => c.syncRole === "owner"),
    [places.data],
  );
  /** How many places of each type this phone holds — owned AND shared, because
   *  the per-type switch governs both and a count that ignored half of what it
   *  hides would be wrong on the row that hides it. */
  const placesByType = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const place of places.data ?? []) {
      counts[place.placeTypeId] = (counts[place.placeTypeId] ?? 0) + 1;
    }
    return counts;
  }, [places.data]);
  const sharedPlaces = useMemo(
    () => (places.data ?? []).filter((c) => c.syncRole === "shared"),
    [places.data],
  );
  // The layer master and the Places screen's filter are separate gates and
  // stay separate: the filter is "these particular places", the switch is
  // "places at all", and folding one into the other would have turning the
  // pins back on silently discard a filter the user set on another screen.
  // The viewer's own trip tally per place, as the Places screen derives it.
  const visitedIds = useMemo(() => {
    const counts = new globalThis.Map<string, number>();
    for (const trip of trips.data ?? []) {
      for (const link of trip.places) {
        counts.set(link.id, (counts.get(link.id) ?? 0) + 1);
      }
    }
    const ids = new Set<string>();
    for (const [id, n] of counts) {
      if (placeStatus({ syncRole: "owner" }, n) === "done") ids.add(id);
    }
    return ids;
  }, [trips.data]);
  const ownedFc = useMemo(
    () =>
      toPlaceFeatureCollection(
        showPlaces
          ? ownedPlaces.filter(
              (c) =>
                (allowedPlaceIds === null || allowedPlaceIds.has(c.id)) &&
                !hiddenPlaceTypeIds.has(c.placeTypeId),
            )
          : [],
        placeTypeColors,
        visitedIds,
      ),
    [
      allowedPlaceIds,
      hiddenPlaceTypeIds,
      ownedPlaces,
      placeTypeColors,
      showPlaces,
      visitedIds,
    ],
  );
  // A shared place obeys the per-type switches too: "stop drawing campsites"
  // means campsites, not "my campsites". The global Shared switch is the other
  // axis and stays separate — it answers "whose", not "what kind".
  const sharedFc = useMemo(
    () =>
      toPlaceFeatureCollection(
        showPlaces && showSharedPlaces
          ? sharedPlaces.filter(
              (c) =>
                (allowedPlaceIds === null || allowedPlaceIds.has(c.id)) &&
                !hiddenPlaceTypeIds.has(c.placeTypeId),
            )
          : [],
        placeTypeColors,
      ),
    [
      allowedPlaceIds,
      hiddenPlaceTypeIds,
      placeTypeColors,
      sharedPlaces,
      showPlaces,
      showSharedPlaces,
    ],
  );

  // A plan's places draw on the owned pins' source; their ids are the
  // plan's, so a tap finds no place of the user's. Beside them, the user's own
  // are faint (`muted`), so the two can be told apart.
  const pinsOwned = useMemo(() => {
    if (!planOnMap) return ownedFc;
    const plan = toPlaceFeatureCollection(planOnMap.places, placeTypeColors);
    return {
      ...plan,
      features: [...plan.features, ...mutedFeatures(ownedFc).features],
    };
  }, [ownedFc, placeTypeColors, planOnMap]);
  // Shared places are never the plan's, so under a plan they are as faint as
  // the user's own.
  const pinsShared = useMemo(
    () => (planOnMap ? mutedFeatures(sharedFc) : sharedFc),
    [planOnMap, sharedFc],
  );
  const planRoutes = planOnMap?.routes;

  /** Follow a track between two anchors, if snapping is on and finds one.
   *
   *  Async by nature (a cold tile is a range request), and the draft may have
   *  moved on by the time it answers — `applySnap` is guarded by the anchors it
   *  was computed for, so a late run lands only on a segment that still
   *  exists. */
  const snapBetween = useCallback(
    async (
      handle: RouteDraftHandle,
      from: [number, number],
      to: [number, number],
    ) => {
      if (snapMode === "off") return;
      const lines = await collectSnapLines(snapMode, from, to, artifacts);
      const snapped = snapSegment(lines, from, to);
      // The path includes the graph nodes nearest both ends; drop them, or the
      // line jumps sideways onto the track at every tap.
      if (!snapped || snapped.length <= 2) return;
      handle.applySnap(from, to, snapped.slice(1, -1));
    },
    [artifacts, snapMode],
  );

  /** Re-snap after a handle is dropped. An anchor in the middle of a line has a
   *  segment on EITHER side of it, and both followed the track to the anchor's
   *  previous position — re-running only one leaves the other straight. */
  const snapAroundAnchor = useCallback(
    (handle: RouteDraftHandle, index: number, moved: [number, number]) => {
      const anchors = handle.anchors.map((anchor, i) =>
        i === index ? moved : anchor,
      );
      const before = anchors[index - 1];
      const after = anchors[index + 1];
      if (before) void snapBetween(handle, before, moved).catch(console.error);
      if (after) void snapBetween(handle, moved, after).catch(console.error);
    },
    [snapBetween],
  );

  /** Drag and tap wiring for one draft's handles.
   *
   *  The drag PREVIEWS on every frame (so the line follows the finger) and
   *  COMMITS once on the drop — one undo step per gesture, one persisted write,
   *  and one round of snapping rather than one per frame. */
  const anchorHandlers = useCallback(
    (handle: RouteDraftHandle) => ({
      onAnchorDrag: (index: number, point: [number, number]) => {
        handle.previewAnchorAt(index, point);
      },
      onAnchorDragEnd: (index: number, point: [number, number]) => {
        handle.moveAnchorAt(index, point);
        snapAroundAnchor(handle, index, point);
        // The drop also fires a press; this keeps it from picking the handle
        // straight back up. A WINDOW, not a flag: the flag this replaces was
        // only ever cleared by the next press, so a drop that produced none
        // left it armed and swallowed the user's next real tap.
        anchorDropAt.current = Date.now();
      },
      // The main way an anchor gets selected — a tap INSIDE the 34 dp handle
      // never reaches the map at all (the annotation consumes it), so the map's
      // own hit test only covers the ring outside it. Whichever fires, the same
      // index ends up selected.
      onAnchorPress: (index: number, screenXDp: number | null) => {
        if (Date.now() - anchorDropAt.current < ANCHOR_DROP_SELECT_MS) return;
        setSelectedAnchor(index);
        setSelectedAnchorSide(anchorDeleteSideFor(screenXDp));
      },
    }),
    [anchorDeleteSideFor, snapAroundAnchor],
  );

  /** Delete the picked point, from the panel's "Remove point". No confirm: the
   *  selection is the deliberate step the old modal stood in for, and Undo
   *  takes it back. */
  /** Where the delete button pins itself: the picked anchor's own position, or
   *  null when nothing is picked. Read from the ARMED draft, so it follows the
   *  point as edits move it. */
  const selectedAnchorCoord =
    selectedAnchor === null
      ? null
      : ((activeDraft?.draft?.anchors[selectedAnchor] as
          | [number, number]
          | undefined) ?? null);

  const removeSelectedAnchor = useCallback(() => {
    if (selectedAnchor === null || !activeDraft) return;
    activeDraft.deleteAnchorAt(selectedAnchor);
    setSelectedAnchor(null);
  }, [activeDraft, selectedAnchor]);

  /** Leaving route draw is NOT free the way leaving measure is — these points
   *  were meant to become something. Confirm before binning real work. */
  /** `then` runs only if the draft is actually discarded, so a caller can arm
   *  another tool without racing the confirm.
   *
   *  Guarded with a typeof check because this is also wired to a button, and a
   *  press handler is handed the gesture EVENT as its first argument — which
   *  crashed the screen with "then is not a function (it is Object)" the moment
   *  Cancel was pressed. Call sites that are event handlers wrap it. */
  const handleCancelRouteDraw = useCallback(
    (then?: () => void) => {
      const discard = () => {
        routeDraft.close();
        setEditingRouteId(null);
        setDraftPlaceId(null);
        setDraftPlanId(null);
        setDraftColor(null);
        if (typeof then === "function") then();
      };
      // Editing a saved route and leaving its points and colour as they were
      // loses nothing, so it never asks.
      const stored = editingRouteId
        ? routes.data?.find((route) => route.id === editingRouteId)
        : undefined;
      if (
        routeDraft.points.length === 0 ||
        (stored &&
          samePoints(routeDraft.points, stored.points) &&
          (draftColor ?? null) === (stored.color ?? null))
      ) {
        discard();
        return;
      }
      // Drawing a new route, the points ARE what is lost; editing a saved one,
      // the stored route is untouched until Save, so the copy says it stays as
      // it was (`abandonConfirm`).
      void confirm(abandonConfirm("route", !editingRouteId)).then(
        (discarded) => discarded && discard(),
      );
    },
    [draftColor, editingRouteId, routeDraft, routes.data],
  );

  /** Restore a draft the app was killed in the middle of.
   *
   *  Runs once, before anything is persisted (`draftRestored` gates the writer
   *  below), or the empty first render would overwrite what we are about to
   *  read back. Failure is silent: an unreadable draft means the tool opens
   *  closed, which is where it would have been anyway. */
  const draftRestored = useRef(false);
  // Also state, because the "edit this route" request below must wait for it:
  // the restore is async and would otherwise land on top of the route the user
  // asked to edit.
  const [draftRestoreDone, setDraftRestoreDone] = useState(false);
  const [pendingDraftFit, setPendingDraftFit] = useState<Bbox | null>(null);
  useEffect(() => {
    let cancelled = false;
    readRouteDraft()
      .then((stored) => {
        if (cancelled) return;
        if (stored) {
          routeDraft.open({ points: stored.points, anchors: stored.anchors });
          setEditingRouteId(stored.editingRouteId);
          setDraftPlaceId(stored.placeId);
          setDraftPlanId(stored.planId);
          // Frame it too. A HUD announcing 22 points over an empty map reads
          // as "Logjam GPS lost my route" — the camera is the confirmation that
          // it came back. Handed to an effect below because fitCameraToBbox is
          // declared after this one.
          setPendingDraftFit(
            bboxOfPoints(stored.points.map(([lon, lat]) => ({ lon, lat }))),
          );
        }
      })
      .catch(console.error)
      .finally(() => {
        if (cancelled) return;
        draftRestored.current = true;
        setDraftRestoreDone(true);
      });
    return () => {
      cancelled = true;
    };
    // Mount only: re-running this would resurrect a draft the user just binned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Persist every change to the draft. Cheap — a route is a handful of
   *  coordinate pairs — and it is the only thing standing between a killed app
   *  and twenty minutes of drawing. */
  // Tell the tab bar there is unsaved work here (see routeEditLock). Cleared
  // on unmount too: a screen that goes away with the flag still set would lock
  // navigation with nothing on screen to explain it.
  useEffect(() => {
    setRouteEditing(routeDraft.active);
    return () => setRouteEditing(false);
  }, [routeDraft.active]);

  // Android back while drawing = the same question the bin asks, rather than
  // silently leaving the map with a draft armed.
  useEffect(() => {
    if (!routeDraft.active) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        handleCancelRouteDraw();
        return true;
      },
    );
    return () => subscription.remove();
  }, [handleCancelRouteDraw, routeDraft.active]);

  //  Keyed on the draft VALUE, not the hook handle: the handle is a fresh
  //  object every render, which would turn this into a write per frame.
  const draft = routeDraft.draft;
  useEffect(() => {
    if (!draftRestored.current) return;
    if (!draft || draft.anchors.length === 0) {
      clearRouteDraft().catch(console.error);
      return;
    }
    saveRouteDraft({
      points: draftPoints(draft),
      anchors: draftAnchorIndices(draft),
      editingRouteId,
      planId: draftPlanId,
      placeId: draftPlaceId,
    }).catch(console.error);
  }, [draft, editingRouteId, draftPlanId, draftPlaceId]);

  /** Save the drawn points as a route. Offline is the expected case, not a
   *  degraded one: createRouteLocal writes the mirror and queues the op, so the
   *  route is on the map immediately and reaches the server whenever there is
   *  signal. */
  const handleSaveRoute = useCallback(
    async (name: string) => {
      const points = routeDraft.points;
      if (points.length < 2) return;
      // Anchors ride along so a snapped route reopens with the user's own
      // handful of vertices rather than every snapped one.
      const anchors = routeDraft.anchorIndices();
      const target = drawnRouteTarget({
        editingRouteId,
        placeId: draftPlaceId,
        planId: draftPlanId,
      });
      setSavingRoute(true);
      try {
        if (target === "plan" && draftPlanId) {
          // Made in the plan alone: nothing is saved on this phone. A plan
          // that refuses for good offers to keep the route in Saved; any other
          // failure (offline, say) leaves the draft armed.
          const planId = draftPlanId;
          const route = {
            name,
            points,
            anchors,
            ...(draftColor ? { color: draftColor } : {}),
          };
          let saved: Awaited<ReturnType<typeof saveDrawnRouteForPlan>>;
          try {
            saved = await saveDrawnRouteForPlan(planId, route, {
              ask: confirm,
              keep: async () => {
                await createRouteLocal(route);
              },
            });
          } catch (err) {
            console.error(err);
            notify(
              messageFromError(err, TRIP_PLAN_PAGE.copy.addCopyFailed),
              "error",
            );
            return;
          }
          if (saved === "declined") return;
          setNamingRoute(false);
          routeDraft.close();
          setDraftPlanId(null);
          setDraftColor(null);
          if (saved === "added")
            onOpenPlan?.(planId, TRIP_PLAN_PAGE.copy.routeAdded);
          return;
        }
        if (editingRouteId) {
          await updateRouteLocal(editingRouteId, {
            name,
            points,
            anchors,
            ...(draftColor ? { color: draftColor } : {}),
          });
        } else if (draftPlaceId) {
          // Drawn INTO a place's route slot, which may have filled since the
          // pen was armed (from another device, or from the place screen).
          // The confirm and the swap order are routeSlot.ts's, exactly as they
          // are for the four sources that write immediately — this one just
          // asks at the moment it finally writes.
          const filled = await fillRouteSlot({
            placeName:
              places.data?.find((place) => place.id === draftPlaceId)?.name ??
              t`This place`,
            source: "draw",
            occupant: routeSlotOccupant(
              draftPlaceId,
              routes.data ?? [],
              placeTrackMedia ?? [],
            ),
            write: () =>
              createRouteLocal({
                name,
                points,
                anchors,
                ...(draftColor ? { color: draftColor } : {}),
                placeId: draftPlaceId,
              }),
          });
          // Cancelled the displacement confirm: the draft stays exactly as it
          // was, so the user can pick a different name or back out themselves.
          if (!filled) return;
        } else {
          await createRouteLocal({
            name,
            points,
            anchors,
            ...(draftColor ? { color: draftColor } : {}),
          });
        }
        setNamingRoute(false);
        routeDraft.close();
        setEditingRouteId(null);
        setDraftPlaceId(null);
        setDraftPlanId(null);
        setDraftColor(null);
      } catch (err) {
        console.error(err);
        notify(t`Couldn't save that route.`, "error");
      } finally {
        setSavingRoute(false);
      }
    },
    [
      notify,
      placeTrackMedia,
      places.data,
      draftPlaceId,
      draftPlanId,
      onOpenPlan,
      draftColor,
      editingRouteId,
      routeDraft,
      routes.data,
    ],
  );

  /** Arming a tool closes the tray: the HUD then says what mode you are in,
   *  and an open tray behind it would be a second answer to that question.
   *  Tapping the armed tool again turns it off. */
  const handlePickTool = useCallback(
    (tool: MapTool) => {
      setToolsOpen(false);
      // Measure and route both want the map's taps, so arming one must disarm
      // the other — in BOTH directions, to avoid two HUDs stacking and competing
      // for map taps.
      if (tool === "measure") {
        // Leaving measure bins its points without asking — a measurement is a
        // question you asked once, not an asset (shared/DESIGN.md §11).
        if (measureDraft.active) {
          measureDraft.close();
          return;
        }
        // Route draft holds work worth confirming before it is binned; the
        // confirm handler clears it, and measure arms once it has.
        if (routeDraft.active) {
          handleCancelRouteDraw(() => measureDraft.open());
          return;
        }
        measureDraft.open();
        return;
      }
      if (tool === "place") {
        // Logjam GPS has no empty "Add a place" form from the map, so the form
        // opens seeded on the middle of the map in view.
        setAddPlaceAt({
          latitude: camera.latitude,
          longitude: camera.longitude,
        });
        return;
      }
      if (routeDraft.active) {
        handleCancelRouteDraw();
        return;
      }
      measureDraft.close();
      setEditingRouteId(null);
      setDraftColor(pickNextTrackColor(routes.data?.map((r) => r.color) ?? []));
      routeDraft.open();
    },
    // handleCancelRouteDraw is declared below and is stable; see its useCallback.
    [
      measureDraft,
      routeDraft,
      handleCancelRouteDraw,
      routes.data,
      camera.latitude,
      camera.longitude,
    ],
  );

  /** One entry point for both point-collecting tools, so every tap surface
   *  (map, place pin, waypoint pin) only has to know "a tool wants this".
   *
   *  Snapping happens here rather than in each tool, so both behave the same.
   *  It only ever ADDS points between the previous vertex and this one — the
   *  tapped point itself always lands where the finger did, so a snap the user
   *  dislikes costs one Undo rather than a guess at what they meant. */
  const addToolPoint = useCallback(
    async (longitude: number, latitude: number) => {
      if (!activeDraft) return;
      const tapped: [number, number] = [longitude, latitude];
      const previousPoint = activeDraft.anchors.at(-1) ?? null;

      // The tapped point lands FIRST and always: reading the archive is a
      // network round trip on a cold tile, and making every tap wait on it
      // would feel broken. The snapped run fills in behind.
      activeDraft.addAnchor(tapped);

      if (!previousPoint) return;
      await snapBetween(activeDraft, previousPoint, tapped);
    },
    [activeDraft, snapBetween],
  );

  /** Long-press near the drawn line adds a point there.
   *
   *  Web does this by dragging the line itself; a touch map cannot spare that
   *  gesture (it is pan), so the press-and-hold is the mobile equivalent. It
   *  only fires while a point tool is armed and only near the line, so it
   *  never competes with anything else. */
  const insertAnchorNear = useCallback(
    (lon: number, lat: number): boolean => {
      if (!activeDraft?.draft) return false;
      // Tolerance in degrees, derived from the current zoom so the reach feels
      // the same however far in you are. `degreesPerDp` owns the conversion
      // (see scaleBar.ts).
      const perDp = degreesPerDp(camera.zoom);
      // A press-and-hold ON an anchor is the start of a DRAG, and MLRN 11
      // delivers it here as well as to the annotation (see anchorHit.ts).
      // Consume it: returning true stops the long-press falling through to the
      // waypoint/navigate/route actions as well as skipping the insert.
      if (pressIsOnAnchor(activeDraft.draft.anchors, [lon, lat], perDp)) {
        return true;
      }
      const near = nearestSegment(activeDraft.draft, [lon, lat]);
      if (!near) return false;
      if (near.distanceDegrees > perDp * LINE_GRAB_DP) return false;
      activeDraft.insertAnchorAt(near.index, [lon, lat]);
      return true;
    },
    [activeDraft, camera.zoom],
  );

  /** Which anchor of the armed draft a press landed on, if any. Shares the
   *  zoom-derived tolerance with `insertAnchorNear` — the reach has to feel the
   *  same whichever gesture is asking. */
  const pressedAnchorIndex = useCallback(
    (lon: number, lat: number): number | null => {
      if (!activeDraft?.draft) return null;
      return anchorIndexAtPress(
        activeDraft.draft.anchors,
        [lon, lat],
        degreesPerDp(camera.zoom),
      );
    },
    [activeDraft, camera.zoom],
  );

  const lastTap = useRef<TapSample | null>(null);
  /** Set when the SECOND tap of a double tap is still to arrive at
   *  `handleMapPress` — see the retroactive dismissal below. */
  const swallowNextPress = useRef(false);

  /**
   * Opens the point sheet at `tapped` and asks the overlays what is drawn under
   * `screenPoint` (a promise where the point must first be found: a fix is
   * projected, since a press near the arrow is not on it). One path for a tap
   * on the map and a press on your own arrow, so the sheet has the same rows
   * for both. An answer for a point the sheet has since left is dropped.
   */
  const askAbout = useCallback(
    (
      tapped: MapPoint,
      screenPoint: PressEvent["point"] | Promise<PressEvent["point"]>,
      lngLat: [number, number],
    ) => {
      setTappedPoint(tapped);
      setTappedLand(null);
      setTappedFire(null);
      setTappedCoverage(null);
      landAskedFor.current = tapped;
      void Promise.resolve(screenPoint).then((point) => {
        if (landAskedFor.current !== tapped) return;
        // From the tiles on the phone, so this works offline and asks no one.
        if (landArchive && landLayerIds.length > 0) {
          mapRef.current
            ?.queryRenderedFeatures(point, { layers: landLayerIds })
            .then((features) => {
              if (landAskedFor.current === tapped)
                setTappedLand(landNameOf(landArchive, features));
            })
            // Never a failure to show: the sheet just has no land figure.
            .catch(() => undefined);
        }
        if (fireArchive && fireLayerIdList.length > 0) {
          mapRef.current
            ?.queryRenderedFeatures(point, { layers: fireLayerIdList })
            .then((features) => {
              if (landAskedFor.current === tapped)
                setTappedFire(fireNameOf(fireArchive, features));
            })
            .catch(() => undefined);
        }
        if (coverageArchive)
          coverageAtTap(
            mapRef.current,
            point,
            lngLat,
            coverageLayerIdList,
            carrierHere,
            coverageArchive,
          )
            .then((name) => {
              if (landAskedFor.current === tapped) setTappedCoverage(name);
            })
            .catch(() => undefined);
      });
    },
    [
      carrierHere,
      coverageArchive,
      coverageLayerIdList,
      fireArchive,
      fireLayerIdList,
      landArchive,
      landLayerIds,
    ],
  );

  const handleMapPress = useCallback(
    (event: NativeSyntheticEvent<PressEvent>) => {
      if (ignoreMapPress.current) return;
      const [lon, lat] = event.nativeEvent.lngLat;
      setSearchPin(searchPinAfter("tap"));
      // The second tap of a double tap already did its work (it zoomed); it
      // must not also ask what is under the finger. Cleared here rather than on
      // a timer, so exactly one press is swallowed however long MapLibre takes
      // to deliver it.
      if (swallowNextPress.current) {
        swallowNextPress.current = false;
        return;
      }
      // A tool armed owns every tap; nothing else on this handler runs.
      if (collectingPoints) {
        // A tap that lands ON an existing anchor SELECTS it rather than
        // appending, avoiding stacking a duplicate vertex straight on top of
        // the handle the user was aiming at. The hit test is the map's own,
        // not the annotation's `onSelect`, so the selection does not depend on
        // that callback firing (see anchorHit.ts).
        const hit = pressedAnchorIndex(lon, lat);
        if (hit !== null) {
          setSelectedAnchor(hit);
          setSelectedAnchorSide(
            anchorDeleteSideFor(event.nativeEvent.point?.[0] ?? null),
          );
          return;
        }
        setSelectedAnchor(null);
        void addToolPoint(lon, lat);
        return;
      }
      setTappedFix(null);
      // A tap is not a pan, so it does not stop follow mode — looking at a
      // spot on the map or opening the point panel should not drop follow mode.
      askAbout({ latitude: lat, longitude: lon }, event.nativeEvent.point, [
        lon,
        lat,
      ]);
    },
    [
      addToolPoint,
      anchorDeleteSideFor,
      askAbout,
      collectingPoints,
      pressedAnchorIndex,
    ],
  );

  /** One place's verbs, from its pin. */
  const [optionsPlaceId, setOptionsPlaceId] = useState<string | null>(null);
  /** When a place pin last took a press: a gauge under it yields. */
  const pinPressedAt = useRef(0);
  const handleGaugePress = useCallback(
    (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
      stopSourcePress(event);
      if (ignoreMapPress.current) return;
      const [lon, lat] = event.nativeEvent.lngLat;
      const id = event.nativeEvent.features[0]?.properties?.id;
      // Both sources hear one press, in either order: after the pin has had
      // its turn, a gauge acts only if no pin took the press.
      setTimeout(() => {
        if (Date.now() - pinPressedAt.current < 250) return;
        if (collectingPoints) void addToolPoint(lon, lat);
        else if (typeof id === "string") {
          // Whichever press lands last wins: the gauge replaces what a
          // pin or a point press had open.
          setTappedPoint(null);
          setOptionsPlaceId(null);
          setGaugeNow(Date.now());
          setGaugeId(id);
        }
      }, 0);
    },
    [addToolPoint, collectingPoints],
  );
  const openGauge = showGauges
    ? gaugeFile?.gauges.find((g) => g.id === gaugeId)
    : undefined;

  const handlePlacePress = useCallback(
    (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
      stopSourcePress(event);
      if (ignoreMapPress.current) return;
      pinPressedAt.current = Date.now();
      setGaugeId(null);
      // The pin no longer swallows the press for us (MLRN 11 bubbles it), so
      // while a point-collecting tool is armed this has to place the point
      // itself — otherwise tapping near a place does nothing and reads as
      // broken.
      if (collectingPoints) {
        const [lon, lat] = event.nativeEvent.lngLat;
        void addToolPoint(lon, lat);
        return;
      }
      // Two pins on one spot (a copy beside its original): the plan's wins
      // while a plan is shown, so it can be opened from the map at all.
      const features = event.nativeEvent.features;
      const props = (
        features.find((feature) => {
          const id = feature.properties?.id;
          return typeof id === "string" && isPlanPin(planOnMap, id);
        }) ?? features[0]
      )?.properties;
      // The OPTIONS sheet, not the detail screen: the same verbs the
      // Places list offers, with "Open place" first (DESIGN.md). Held as an id
      // so an edit made from inside the sheet re-renders it rather than showing
      // a stale copy.
      const id = props?.id;
      if (typeof id !== "string") return;
      if (isPlanPin(planOnMap, id)) setPlanPlaceId(id);
      else setOptionsPlaceId(id);
    },
    [addToolPoint, collectingPoints, planOnMap],
  );

  const optionsPlace =
    (places.data ?? []).find((row) => row.id === optionsPlaceId) ?? null;
  /** The two verbs that need a FORM. Each is a sheet of its own, so the
   *  options sheet closes before one opens (DESIGN.md). */
  const [editingPlace, setEditingPlace] = useState<MirrorPlace | null>(null);
  /** A just-dropped marker the toast's "Name it" opens in the edit form. */
  const [namingPlaceId, setNamingPlaceId] = useState<string | null>(null);
  const namingPlace =
    (places.data ?? []).find((row) => row.id === namingPlaceId) ?? null;
  const [loggingPlace, setLoggingPlace] = useState<MirrorPlace | null>(null);
  // The recording whose "Log a trip" was pressed.
  const [loggingTrack, setLoggingTrack] = useState<TripTrackSource | null>(
    null,
  );

  /** A recorded line's own verbs, from the map (DESIGN.md: the same object
   *  wherever it is listed) — what a TAP on the line opens, with the stats a
   *  sub-mode one row in. Held as an id, so an edit made inside the sheet
   *  re-renders it rather than showing the copy the line was tapped with. */
  const [optionsTrackId, setOptionsTrackId] = useState<string | null>(null);
  const [recordingSheetOpen, setRecordingSheetOpen] = useState(false);
  /**
   * An imported file's own verbs, from the map. Held as an id for the same
   * reason a track's is: the row comes from `useVectorImports`, so a rename or
   * a visibility flip made inside the sheet re-renders it.
   */
  const [optionsImportId, setOptionsImportId] = useState<string | null>(null);
  /** When the track in the options sheet was at the spot tapped to open it. */
  const [optionsTrackPasses, setOptionsTrackPasses] = useState<TrackPass[]>([]);
  const handleTrackPress = useCallback<TrackPressHandler>(
    (track, coordinates, passes) => {
      // Same rule as a place pin: the line swallows the press before the map
      // sees it, so while a tool is collecting points it has to place the point
      // itself — otherwise tapping near a track does nothing and reads as
      // broken.
      if (collectingPoints) {
        if (coordinates) {
          void addToolPoint(coordinates.longitude, coordinates.latitude);
        }
        return;
      }
      setOptionsTrackPasses(passes ?? []);
      setOptionsTrackId(track.id);
    },
    [addToolPoint, collectingPoints],
  );

  /**
   * Stop the double-tap zoom ramp, if one is running. Idempotent — called on
   * every new double tap (supersede) as well as from the cleanup effect below
   * (mode change / focus loss), so it must be safe to call with nothing to
   * cancel.
   */
  const cancelZoomRamp = useCallback(() => {
    if (zoomRampFrame.current == null) return;
    cancelAnimationFrame(zoomRampFrame.current);
    zoomRampFrame.current = null;
  }, []);

  /**
   * Drive the zoom from `zoomRef.current` to `targetZoom` in short linear
   * ticks instead of one animated `setCameraStop` — see `zoomRampValue` in
   * doubleTap.ts for why one stop visibly slides the marker in course-up.
   * Every tick re-reads `latestFix.current`, so a fix landing mid-ramp is
   * folded in rather than fought.
   */
  const startZoomRamp = useCallback(
    (targetZoom: number) => {
      cancelZoomRamp();
      const startZoom = zoomRef.current;
      const startedAt = Date.now();
      const writeFrame = () => {
        const now = Date.now();
        const elapsed = now - startedAt;
        const zoom = zoomRampValue(
          startZoom,
          targetZoom,
          elapsed,
          ZOOM_RAMP_MS,
        );
        if (latestFix.current) {
          // ONE CAMERA WRITER AT A TIME. `tickHeading` stands down for the
          // length of the ramp (see there), so this stop carries the BEARING as
          // well as the centre and the zoom.
          const bearing =
            followModeRef.current === "course-up"
              ? headingFilter.current.value
              : null;
          // DURATION 0 — A JUMP PER FRAME, exactly like the pinch
          // (`useMapPinchGesture`), and for the same reason. An animated stop
          // per tick causes jitter: a stop does not blend into the
          // one in flight, it calls `cancelTransitions()` and starts a fresh
          // ease from wherever the last one had reached, so a stream of them is
          // a restart every tick — the map alternately eases and is yanked.
          // With no animation there is nothing to cancel: each frame simply IS
          // the camera, the pinch's proven-smooth shape for the same job.
          setCameraStop({
            center: latestFix.current,
            zoom,
            ...(bearing != null ? { bearing: normalizeBearing(bearing) } : {}),
            duration: 0,
          });
          if (bearing != null) {
            lastPovBearing.current = bearing;
            lastPovWriteAt.current = now;
          }
        }
        if (elapsed >= ZOOM_RAMP_MS) {
          cancelZoomRamp();
          return;
        }
        // Driven by the display's own clock rather than a timer: with a jump
        // per frame the frame RATE is the smoothness, and a setInterval slower
        // than the display quantises the zoom into visible steps.
        zoomRampFrame.current = requestAnimationFrame(writeFrame);
      };
      writeFrame();
    },
    [cancelZoomRamp, latestFix, setCameraStop, zoomRef],
  );

  /**
   * DOUBLE-TAP TO ZOOM, WHILE FOLLOWING — the gesture MapLibre lost when this
   * screen took its zoom away.
   *
   * `touchZoom` is false for the whole of follow mode (the pinch is ours; two
   * drivers on the same two fingers would shake follow loose), and
   * double-tap is one of MapLibre's zoom gestures rather than a separate press
   * handler — so without custom handling, the only way to zoom in without a second
   * finger would be to leave the mode. Recognised here instead, from the same
   * capture-phase touch stream the pan detector uses: this claims nothing (the
   * capture handler still returns `observeTouches`' answer, so MapLibre's own
   * gestures are untouched) and it drops no follow mode — a double tap is not
   * a pan, exactly as a single tap is not.
   *
   * Off while a point-collecting tool is armed: two taps there are two points,
   * and the tool owns every tap on the map (see `handleMapPress`).
   */
  const observeDoubleTap = useCallback(
    (event: GestureResponderEvent) => {
      const { touches } = event.nativeEvent;
      // A pinch is not two taps, and the tail of one must not become the first
      // half of the next: only a lone finger landing starts or completes this.
      if (touches.length !== 1) {
        lastTap.current = null;
        return;
      }
      const [only] = touches;
      const tap: TapSample = {
        x: only.pageX,
        y: only.pageY,
        timeMs: Date.now(),
      };
      if (
        followModeRef.current === "off" ||
        collectingPoints ||
        !latestFix.current
      ) {
        lastTap.current = tap;
        return;
      }
      if (!isDoubleTap(lastTap.current, tap)) {
        lastTap.current = tap;
        return;
      }
      // A third tap must start a fresh pair, not extend this one.
      lastTap.current = null;
      // The first tap already opened the point sheet (a tap-up fires
      // `onPress` well inside the 300 ms window), so the double tap has to
      // take it back — the alternative, holding every single tap for 300 ms to
      // see whether a second arrives, puts a visible lag on the commonest
      // gesture on the screen to pay for the rarer one. The sheet closes with
      // its own animation, which is what the user reads as "no, the other
      // thing".
      setTappedPoint(null);
      swallowNextPress.current = true;
      // One level, about the followed position — ramped rather than a single
      // animated stop (see `startZoomRamp`), which is what keeps the marker
      // still in course-up while the zoom changes.
      startZoomRamp(Math.min(MAX_PINCH_ZOOM, zoomRef.current + 1));
    },
    [collectingPoints, followModeRef, latestFix, startZoomRamp, zoomRef],
  );

  // Topo overlays and vector-import file management (save offline / import file /
  // delete) live in SavedScreen — viewport-independent asset management. This
  // screen keeps only the per-asset visibility toggles (registry/hooks below
  // feed both screens).
  const { imports } = useVectorImports();
  // `path` null means the file synced as a row but its bytes are not on this
  // phone yet — there is nothing to draw. Filtered here rather than guarded at
  // the source below, so the layer indices stay contiguous.
  const visibleImports = showVectorImports
    ? imports.filter((imported) => imported.visible && imported.path !== null)
    : [];

  // GeoPDF imports: file management lives in SavedScreen (viewport-independent
  // management); this screen keeps only the ready layers it renders.
  const { geoPdfImports } = useGeoPdfImports();
  const readyGeoPdfs = geoPdfImports.filter((gp) => gp.state === "ready");
  const readyGeoPdfImports = showGeoPdfs
    ? readyGeoPdfs.filter((gp) => gp.visible)
    : [];

  // Track recording, markers and navigate-to-point. The recorder
  // itself lives in tracks/trackRecorder (background task); this screen only
  // starts it and renders state. (The start/navigate callbacks live below
  // handleLocateMe — they depend on it.)
  const { tracks } = useTracks();
  // Live region downloads, so the map can report one that is still running.
  // The whole queue, not just the active job: what the user wants to know is
  // how much of the RUN they asked for is left (see the banner below).
  const regionJobs = useRegionDownloads();
  const downloadProgress = useMemo(() => {
    const live = groupRegionJobs(regionJobs).filter((group) => !group.settled);
    if (live.length === 0) return null;
    const total = live.reduce((sum, group) => sum + group.jobs.length, 0);
    const ready = live.reduce((sum, group) => sum + group.ready, 0);
    return t`Downloading maps · ${Math.min(ready + 1, total)} of ${total}`;
  }, [regionJobs]);
  const activeTrack =
    tracks.find(
      (track) => track.state === "recording" || track.state === "paused",
    ) ?? null;
  /** Finished recordings — what the Tracks layer draws, and its tally. */
  const savedTracks = tracks.filter((track) => track.state === "done");
  // How many places have a route file on this phone. Counted here rather than
  // taken from `routesStatus`, which only exists while the layer is MOUNTED —
  // the row has to state its tally with the switch off, which is exactly when
  // someone is deciding whether to turn it on.
  const placeRouteCount = placeTrackMedia?.length ?? 0;

  /**
   * The two route toggles split by WHAT THE ROUTE BELONGS TO, not by how it
   * was made.
   *
   * "Place routes" is every route attached to a place — the GPX and KML
   * files counted above, and drawn routes carrying a `placeId`. "My routes"
   * is what is attached to nothing. Splitting it the other way (drawn vs
   * imported) put a place's own line under a switch labelled for loose
   * routes, so turning place routes off still drew half of them.
   */
  const standaloneRoutes = useMemo(
    () => (routes.data ?? []).filter((route) => route.placeId == null),
    [routes.data],
  );
  const placeLinkedRoutes = useMemo(
    () => (routes.data ?? []).filter((route) => route.placeId != null),
    [routes.data],
  );
  // One list for one layer: RoutesLayer draws whatever it is handed, and which
  // switch put a route in here is not its business.
  const visibleRoutes = useMemo(
    () => [
      ...(showRoutes ? standaloneRoutes : []),
      ...(showPlaceRoutes ? placeLinkedRoutes : []),
    ],
    [placeLinkedRoutes, showPlaceRoutes, showRoutes, standaloneRoutes],
  );
  const routesOnMap = useMemo(
    () =>
      planRoutes
        ? [
            ...planRoutes,
            ...visibleRoutes.map((route) => ({ ...route, muted: true })),
          ]
        : visibleRoutes,
    [planRoutes, visibleRoutes],
  );
  // A plan's way has no options sheet of the user's.
  const pressRoute = useCallback(
    (routeId: string) => {
      if (ignoreMapPress.current) return;
      if (!planRoutes?.some((route) => route.id === routeId))
        setOptionsRouteId(routeId);
    },
    [planRoutes],
  );

  // Locking north-up straightens a map that is already turned. Without this the
  // setting reads as broken for as long as the user leaves the screen rotated:
  // the gesture stops working, but the map stays askew with no way back to north
  // except the compass ornament they may have turned off.
  useEffect(() => {
    if (!northUpLocked) return;
    setCameraStop({ bearing: 0, duration: 300 });
  }, [northUpLocked, setCameraStop]);

  // KEEP AWAKE (Settings → Map). A wake lock is the most expensive preference in
  // the app, so it is held for exactly as long as its reason is true and no
  // longer: `map` while this screen is the focused one, `recording` while a
  // track is actually running (a PAUSED track is a phone in a pack). Recording
  // itself needs none of this — the foreground service keeps it alive with the
  // screen off — which is why the default is `off`.
  const mapFocused = useIsFocused();
  // The tab bar is outside this screen's touches: leaving the map shuts the tray.
  useFocusEffect(useCallback(() => () => setToolsOpen(false), []));
  const keepAwakeReason =
    keepAwakeMode === "map"
      ? mapFocused
      : keepAwakeMode === "recording" && activeTrack?.state === "recording";
  useEffect(() => {
    if (!keepAwakeReason) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(console.error);
    return () => {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(console.error);
    };
  }, [keepAwakeReason]);

  // The double-tap zoom ramp is a few loose interval ticks (see
  // `startZoomRamp`); a follow-mode change, the screen losing focus, or
  // unmount mid-ramp must not leave it writing camera stops nobody asked for
  // any more. A fresh double tap already supersedes it (`startZoomRamp`
  // cancels first) — this is the "the user left" half.
  useEffect(() => cancelZoomRamp, [followMode, mapFocused, cancelZoomRamp]);
  const [navTarget, setNavTarget] = useState<Waypoint | null>(null);
  const stopNavigating = useCallback(() => setNavTarget(null), []);
  const navDistanceM =
    navTarget && userCoord
      ? haversineMeters(
          userCoord[1],
          userCoord[0],
          navTarget.lat,
          navTarget.lon,
        )
      : null;
  const navBearingDeg =
    navTarget && userCoord
      ? initialBearingDegrees(
          userCoord[1],
          userCoord[0],
          navTarget.lat,
          navTarget.lon,
        )
      : null;

  // MLRN's GeoJSONSource JSON.stringifies `data` on every render it lets
  // through, and an object literal in the JSX defeats its memo outright — so
  // both of these small sources were re-serialised and re-committed to the
  // native map on every render of this screen. They change when their inputs
  // do, and not otherwise.
  const navLineShape = useMemo(
    () =>
      navTarget && userCoord
        ? ({
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: [userCoord, [navTarget.lon, navTarget.lat]],
            },
            properties: {},
          } as GeoJSON.Feature<GeoJSON.LineString>)
        : null,
    [navTarget, userCoord],
  );
  const tappedPointShape = useMemo(
    () =>
      tappedPoint
        ? ({
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [tappedPoint.longitude, tappedPoint.latitude],
            },
            properties: {},
          } as GeoJSON.Feature<GeoJSON.Point>)
        : null,
    [tappedPoint],
  );

  // Reconcile a recording that outlived the app (kill/reboot) — marks it
  // paused when the platform task died, stops an orphaned task.
  //
  // On every return to the foreground, not only on mount: this screen mounts
  // once per process (bottom-tab navigator), so a service killed by an OEM
  // battery manager or by Doze while the app stays mounted would leave the HUD
  // claiming to record until the next cold launch.
  //
  // It also settles the stats the backgrounded recorder deliberately did not
  // compute (see refreshTrackStats): the HUD's distance and ascent are right by
  // the time the user has finished looking at the screen unlock.
  useEffect(() => {
    const reconcile = () => {
      reconcileTrackRecording()
        .then(() => refreshActiveTrackStats())
        .catch(console.error);
    };
    reconcile();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") reconcile();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (shownBasemapId === basemapId) return;
    const name = (id: string) =>
      BASEMAP_CATALOG.find((e) => e.id === id)?.name ?? id;
    notify(
      basemapFallbackNotice(name(basemapId), name(shownBasemapId)),
      "done",
      undefined,
      true,
    );
  }, [shownBasemapId, basemapId, notify]);

  // Dropping a MARKER: a place of the system Marker type. The drop never
  // waits on a form — the place is written first, so leaving it alone keeps a
  // saved, auto-named marker rather than losing the mark. The toast offers the
  // one thing a quick drop left out.
  //
  // ponytail: the auto-name is a count of marker places, not of every place —
  // "Marker 4" beside three canyons reads right: it is a place of the system
  // Marker type, made without a form.
  const dropMarkerAt = useCallback(
    (point: { latitude: number; longitude: number }) => {
      const markerCount = (places.data ?? []).filter(
        (row) => row.placeTypeId === SYSTEM_PLACE_TYPE_IDS.marker,
      ).length;
      createPlaceLocal({
        name: t`Marker ${markerCount + 1}`,
        latitude: point.latitude,
        longitude: point.longitude,
        placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
      })
        .then((id) => {
          // A marker dropped with Places switched off would be drawn nowhere,
          // and the toast would be its only handle.
          setShowPlaces(true);
          notify(t`Marker ${markerCount + 1} dropped.`, "done", {
            label: t`Name it`,
            onPress: () => setNamingPlaceId(id),
          });
        })
        .catch((err: unknown) => {
          // A drop that fails silently leaves no marker and no reason.
          console.error(err);
          notify(t`Couldn't drop a marker here.`, "error");
        });
    },
    [places.data, notify],
  );

  // "Open in Logjam": ACTION_VIEW / share-sheet delivers a content:// URI.
  // Kind is sniffed from leading bytes (content URIs carry no reliable name).
  // A GeoPDF goes through the same background runner as every other import
  // surface, so it gets the same progress card in Saved and the same toast; a
  // successful one also re-centres the map, which the other surfaces can't do.
  const handleIncomingUrl = useCallback(
    async (url: string | null | undefined) => {
      if (!url || !isFileIntentUrl(url) || handledIntentUrls.has(url)) return;
      handledIntentUrls.add(url);
      try {
        const headB64 = await FileSystem.readAsStringAsync(url, {
          encoding: FileSystem.EncodingType.Base64,
          position: 0,
          length: 4096,
        });
        const head = Uint8Array.from(atob(headB64), (c) => c.charCodeAt(0));
        const kind = classifyIncomingBytes(head);
        if (kind === null) {
          notify(
            t`Can't open this file. Logjam GPS can import GeoPDF, GPX, KML/KMZ and GeoJSON files.`,
            "error",
          );
          return;
        }
        if (kind === "pdf") {
          // Through the shared background runner, exactly like the Saved tab's
          // import: a progress card, a toast on the outcome, and Logjam GPS
          // usable throughout with progress reporting.
          const outcome = await runGeoPdfImport(
            t`Shared map`,
            (onProgress, token) =>
              importGeoPdfFile(t`Shared map`, url, onProgress, token),
          );
          if (outcome?.status === "imported" && outcome.record.bbox) {
            fitCameraToBbox(outcome.record.bbox);
          }
        } else {
          const record = await importVectorSource(url, syntheticNameFor(kind));
          fitCameraToBbox(record.bbox);
        }
      } catch (err) {
        console.error(err);
        const code = (err as { code?: string }).code;
        notify(
          (code && GEOPDF_ERRORS[code]) ??
            messageFromError(err, t`Couldn't import that file.`),
          "error",
        );
      }
    },
    [fitCameraToBbox, notify],
  );
  const onIncomingUrl = useEffectEvent(handleIncomingUrl);
  useEffect(() => {
    Linking.getInitialURL().then((url) => onIncomingUrl(url));
    const sub = Linking.addEventListener("url", (event) =>
      onIncomingUrl(event.url),
    );
    return () => sub.remove();
  }, []);

  // Open on the ground the user is standing on, at the standard scale — a map
  // that opens over the middle of NSW every time makes finding yourself the
  // first chore of every session.
  //
  // Permission is CHECKED, never requested (same rule as the compass tape): a
  // map that prompts the moment it opens is the prompt everyone learns to deny.
  // Without it, this quietly does nothing and the locate button still works.
  //
  // The OS's cached fix first, because it is instant and free. It is NOT always
  // there though — a phone that has just rebooted, or has had nothing ask for
  // location yet, has no last-known position at all, and that is exactly a
  // trailhead morning. So fall back to one Balanced fix (fused wifi/cell, not a
  // GPS spin-up) rather than leaving the user over the middle of NSW. One shot,
  // never a watcher: the live dot stays the locate button's job.
  //
  // Mount-only, and yields to an explicit destination: arriving with a
  // "Show on map" bbox means the user asked for somewhere specific, and that
  // beats where they happen to be standing.
  const openedWithDestination = useRef(focus != null);
  const centredOnOpen = useRef(false);
  useEffect(() => {
    // WAIT FOR THE MAP. There is no <Camera> until the bundled glyph/sprite
    // install settles (the gate at the end of this component returns an empty
    // View until then), and `setCameraStop` against a null ref is silently
    // dropped — so an effect that ran plainly on mount did nothing at all, on
    // every launch. `mapReady` is the same condition that gate uses.
    if (!mapReady || centredOnOpen.current || openedWithDestination.current)
      return;
    centredOnOpen.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status !== "granted" || cancelled) return;
        const position =
          (await Location.getLastKnownPositionAsync()) ??
          (await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          }));
        // The fallback can take seconds. Whatever the user has done with the
        // map in the meantime wins — yanking the camera out from under a pan
        // is worse than opening in the wrong place.
        if (!position || cancelled || userMovedCamera.current) return;
        setCameraStop({
          center: [position.coords.longitude, position.coords.latitude],
          zoom: FOLLOW_ZOOM,
          // Instant when it came from the cache; a fetched fix animates in so
          // the jump reads as the map answering, not as a glitch.
          duration: 0,
        });
      } catch (err) {
        // Never blocks the map: an unavailable provider just leaves the
        // default view (coordinates are never logged — privacy rule).
        console.error(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mapReady, setCameraStop]);

  /** The extent to outline on arrival, and the request it came from. Component
   *  state, never logged (privacy rule). */
  const [focusPulse, setFocusPulse] = useState<{
    bbox: [number, number, number, number];
    nonce: number;
  } | null>(null);

  // "Show on map" arrival: fit the requested asset's bbox. Keyed on the nonce
  // so tapping the same asset again refocuses, and so a re-render with the
  // same params doesn't fight the user's own panning — the nonce is checked
  // INSIDE the effect (like the sibling draw/edit/continue/navigate/start
  // arrival effects below), not just listed as a dep: `mergedOverlays` is a
  // useMemo that gets a new identity on every overlay/artifact registry
  // change (e.g. a background region download finishing), which would re-run
  // this whole body — including `setFollowMode("off")` and a fresh
  // `fitCameraToBbox` — and yank the camera away from the user's own panning.
  const handledFocusNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!focus) return;
    if (handledFocusNonce.current === focus.nonce) return;
    handledFocusNonce.current = focus.nonce;
    // Basemap first, camera second: they commit in the same render either way,
    // and the ordering says which one is the correction.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a navigation param consumed once by nonce; the same pass writes the DB and flies the camera, which need the committed map
    if (focus.basemapId) chooseBasemap(focus.basemapId);
    // Make the asset's layer visible before flying to it, or the camera lands
    // on an empty patch. A region's "layer" IS the basemap (handled above);
    // everything else toggles its own kind on.
    if (focus.reveal) {
      switch (focus.reveal.category) {
        case "track":
          // The item's own visible flag is necessary but not sufficient — a
          // saved track also needs the Tracks master switch on (`showTracks`),
          // or it stays hidden regardless.
          setShowTracks(true);
          updateTrack(focus.reveal.key, { visible: true }).catch(console.error);
          break;
        case "route":
          setShowRoutes(true);
          break;
        case "geoPdf":
          updateGeoPdfImport(focus.reveal.key, { visible: true }).catch(
            console.error,
          );
          break;
        case "import":
          setVectorImportVisible(focus.reveal.key, true).catch(console.error);
          break;
        case "overlay": {
          // The only overlay is the Terrain tab's vegetation switch.
          chooseTerrainLayer("vegetation", true);
          break;
        }
        case "region":
          // A region's layer is the basemap, handled above.
          break;
      }
    }
    // Being asked to look at something else ENDS follow mode, exactly as a
    // place search does (handleSelectPlace). While following, the fix watcher
    // writes a camera stop per sample, which would overwrite the camera fit
    // within a frame.
    setFollowMode("off");
    // Plan mode's banner covers the top of the map: its pins go below it.
    // ponytail: the banner's measured height, if this misses on a small screen.
    fitCameraToBbox(
      focus.bbox,
      undefined,
      planMode ? PLAN_BANNER_CLEARANCE : undefined,
    );
    // …and say WHICH rectangle — but only for a saved REGION, the one asset
    // whose extent is a meaningful box. A pulsing rectangle around a pin, a
    // line or a place point is noise (the asset itself is already the shape).
    // `basemapId` is the region signal: Saved only sets it on a downloaded
    // region (SavedItem.focusBasemapId).
    if (focus.basemapId) {
      setFocusPulse({ bbox: focus.bbox, nonce: focus.nonce });
    }
  }, [
    focus?.nonce,
    focus,
    planMode,
    chooseBasemap,
    fitCameraToBbox,
    chooseTerrainLayer,
  ]);

  // Frame a draft restored from a killed session, once the map can take a
  // camera stop. Once per restored draft — the user's own panning owns the
  // camera from then on.
  const fittedDraft = useRef<Bbox | null>(null);
  useEffect(() => {
    if (!pendingDraftFit || !mapReady) return;
    if (fittedDraft.current === pendingDraftFit) return;
    fittedDraft.current = pendingDraftFit;
    fitCameraToBbox(pendingDraftFit);
  }, [fitCameraToBbox, mapReady, pendingDraftFit]);

  /** "Edit points" arrival from Saved: arm the draw tool on a saved route and
   *  frame it.
   *
   *  Waits for the draft restore, which is async — landing on top of it would
   *  either resurrect a discarded draft or bin the route the user asked for.
   *  An unsaved draft already in the tool goes through the same confirm as any
   *  other way of leaving it. Keyed on the nonce so asking twice re-arms. */
  const openRouteForEditing = useCallback(
    (target: MirrorRoute) => {
      const arm = () => {
        measureDraft.close();
        routeDraft.open({ points: target.points, anchors: target.anchors });
        setEditingRouteId(target.id);
        setDraftColor(target.color ?? null);
        const bbox = bboxOfPoints(
          target.points.map(([lon, lat]) => ({ lon, lat })),
        );
        if (bbox) fitCameraToBbox(bbox);
      };
      // An unsaved draft already in the tool goes through the same confirm as
      // any other way of leaving it.
      if (routeDraft.active && routeDraft.points.length > 0) {
        handleCancelRouteDraw(arm);
      } else {
        arm();
      }
    },
    [fitCameraToBbox, handleCancelRouteDraw, measureDraft, routeDraft],
  );

  /** "Draw one on the map" arriving from a place page. */
  const drawRouteNonce = drawRouteFor?.nonce ?? null;
  const handledDrawNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!drawRouteFor || !draftRestoreDone) return;
    if (handledDrawNonce.current === drawRouteFor.nonce) return;
    handledDrawNonce.current = drawRouteFor.nonce;
    const arm = () => {
      measureDraft.close();
      routeDraft.open();
      setEditingRouteId(null);
      setDraftPlaceId(drawRouteFor.placeId);
      setDraftPlanId(drawRouteFor.planId ?? null);
      setDraftColor(
        pickNextTrackColor(
          drawRouteFor.planId
            ? (drawRouteFor.planRouteColors ?? [])
            : (routes.data?.map((r) => r.color) ?? []),
        ),
      );
    };
    if (routeDraft.active && routeDraft.points.length > 0) {
      handleCancelRouteDraw(arm);
    } else {
      arm();
    }
  }, [
    draftRestoreDone,
    drawRouteFor,
    drawRouteNonce,
    handleCancelRouteDraw,
    measureDraft,
    routeDraft,
    routes.data,
  ]);

  const editRouteNonce = editRoute?.nonce ?? null;
  const handledEditNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!editRoute || !draftRestoreDone) return;
    if (handledEditNonce.current === editRoute.nonce) return;
    const target = routes.data?.find((r) => r.id === editRoute.routeId);
    // The mirror may not have loaded yet; leave the request unhandled so the
    // next render with rows tries again.
    if (!target) return;
    handledEditNonce.current = editRoute.nonce;
    openRouteForEditing(target);
  }, [
    draftRestoreDone,
    editRoute,
    editRouteNonce,
    openRouteForEditing,
    routes.data,
  ]);

  const findRoute = (id: string | null) =>
    (id && routes.data?.find((route) => route.id === id)) || null;
  const optionsRoute = findRoute(optionsRouteId);

  // The two-finger gesture and the drag that ends a follow mode — the whole of
  // the touch-responder contract, in its own file (see useMapPinchGesture).
  const {
    twoFingerLock,
    pinchStart,
    observeTouches,
    handlePinchMove,
    endPinch,
  } = useMapPinchGesture({
    followModeRef,
    setFollowMode,
    latestFix,
    zoomRef,
    headingRef,
    northUpLockedRef,
    userMovedCamera,
    setCameraStop,
  });

  // Live camera → the scale bar only, at gesture rate. Coordinates stay in
  // component state only — never logged (privacy rule).
  //
  // This is also where a follow mode ends. Panning while the camera is being
  // driven is a fight the user cannot win: every fix (and, in course-up, every
  // compass sample) writes a camera stop that snaps the map back
  // mid-gesture, so the map reads as broken rather than as locked. The gesture
  // wins — `isUserInteraction` is false for our own stops, so the recentres
  // and rotations this screen asks for can't cancel themselves.
  //
  // Course-up's rotation is left applied: yanking the map back to north under
  // a thumb that is mid-pan is a second unrequested camera move. The native
  // compass ornament resets north on tap.
  const handleRegionIsChanging = useCallback(
    (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
      const { center, zoom, userInteraction } = event.nativeEvent;
      scaleBarRef.current?.update(center[1], zoom);
      if (userInteraction) {
        // Also the open-on-your-location effect's stop signal: once the user
        // has moved the map themselves, a fix that arrives late must not take
        // the camera back off them.
        userMovedCamera.current = true;
        // Only a ONE-FINGER drag means "take me somewhere else". A two-finger
        // gesture is scale and rotation, both of which this screen is driving
        // itself, so it must not be read as a request to be let go of.
        //
        // The test is "am I driving a pinch right now", not a finger tally:
        // the tally was reset by `onRegionDidChange`, and the pinch handler's
        // own camera writes fire that on every move — so mid-pinch the counter
        // was 0 and any interaction event MapLibre still emitted (an
        // incidental rotation, most often) dropped follow.
        if (followModeRef.current !== "off" && pinchStart.current === null) {
          // The ref too, not just the state: this fires many times per gesture
          // and state only lands on the next render.
          followModeRef.current = "off";
          setFollowMode("off");
        }
      }
    },
    [pinchStart],
  );

  // Settled camera readout. Coordinates stay in component state only — never
  // logged (privacy rule).
  const handleRegionDidChange = useCallback(
    (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
      const { center, zoom, bearing, bounds } = event.nativeEvent;
      const [longitude, latitude] = center;
      if (!Number.isFinite(latitude) || !Number.isFinite(zoom)) return;
      scaleBarRef.current?.update(latitude, zoom);
      // The move that just settled is done with; drop its stop so a re-render
      // can't replay it (see stopNeedsReset).
      if (stopNeedsReset.current) {
        stopNeedsReset.current = false;
        void cameraRef.current?.setStop({ duration: 0 });
      }
      // MID-PINCH, STOP HERE. Every move this screen drives writes a camera
      // stop, and every stop settles into this handler — so carrying on would
      // re-render a 2700-line component on every frame of the gesture, which
      // is the jitter that made a pinch feel like two things fighting. The
      // scale bar is already fed from `onRegionIsChanging` through its ref;
      // the readout and the viewport catch up on the settle after release.
      if (pinchStart.current !== null) return;
      // Running camera, for the NEXT pinch to start its scale and rotation from
      // whatever is actually on screen — but ONLY when this screen is not the
      // thing driving the camera.
      //
      // This is what made a second pinch jump back a couple of zoom levels
      // before it started. Every frame of a gesture writes a camera stop, every
      // stop settles into this handler, and those settles arrive late, coalesced
      // and occasionally out of order — so one carrying a zoom from early in the
      // last gesture could land here afterwards and overwrite the value the next
      // `observeTouches` reads as its starting point. The first frame of that
      // pinch then snapped the map back to it.
      //
      // While following, MapLibre's own zoom and rotate gestures are disabled,
      // so nothing but this screen can change either — which makes our own
      // record (kept by `setCameraStop`) authoritative and every report back
      // redundant. Skipping them here is not an optimisation: a stale report is
      // strictly worse than no report.
      if (followModeRef.current === "off" || acceptSettleCamera.current) {
        acceptSettleCamera.current = false;
        zoomRef.current = zoom;
        if (Number.isFinite(bearing)) headingRef.current = bearing;
      }
      // What is actually on screen, for the offline notice. Carried on the
      // settle event itself rather than derived, because a rotated view's
      // extent is not its centre plus its zoom.
      const [west, south, east, north] = bounds;
      setViewportBbox((prev) =>
        prev &&
        prev.north === north &&
        prev.east === east &&
        prev.south === south &&
        prev.west === west
          ? prev
          : { north, east, south, west },
      );
      setCamera((prev) =>
        prev.zoom === zoom &&
        prev.latitude === latitude &&
        prev.longitude === longitude
          ? // Same readout ⇒ same render output. Bailing keeps a stop replay
            // (which reports the unchanged region again) from re-rendering and
            // replaying forever.
            prev
          : {
              zoom,
              latitude: latitude as number,
              longitude: longitude as number,
            },
      );
    },
    [pinchStart],
  );

  // Place search result: recentre without changing zoom intent drastically.
  const handleSelectPlace = useCallback(
    (latitude: number, longitude: number) => {
      setFollowMode("off");
      setCameraStop({
        center: [longitude, latitude],
        zoom: 13,
        duration: 800,
      });
    },
    [setCameraStop],
  );

  /**
   * Put the latest fix back under the crosshair, at the standard scale
   * (FOLLOW_ZOOM — set there, in both directions, never relative to where the
   * camera happened to be).
   *
   * `heading` rotates in the same stop rather than a second one; a stop
   * REPLACES its predecessor, so two writes would cancel each other.
   */
  const recentre = useCallback(
    (heading?: number) => {
      if (!latestFix.current) return;
      setCameraStop({
        center: latestFix.current,
        zoom: FOLLOW_ZOOM,
        ...(heading != null ? { bearing: normalizeBearing(heading) } : {}),
        duration: 600,
      });
    },
    [setCameraStop],
  );

  /**
   * Enter course-up's opening rotation, but not until React has committed.
   *
   * The rotation and the disappearance of the native compass ornament are
   * driven by two different mechanisms — an imperative camera stop and a
   * `compassEnabled` prop — and calling the first from the tap handler ran it
   * against the second. From north the ornament is faded out, so it FADED IN
   * as the map turned and then blinked away when the prop landed; from an
   * already-rotated map it hung around, needle swinging, until the same commit.
   * Either way the user sees a control appear or persist for a moment in the
   * one mode where it must not exist.
   *
   * A layout effect is the ordering guarantee: React runs it after the commit
   * that carries `compassEnabled={false}` to the native view, and before the
   * frame is painted. The nonce (rather than keying on `followMode`) is what
   * makes the slow path work too — a heading fetched from the sensor arrives
   * after that commit has already happened, and needs its own trigger.
   */
  const pendingPovHeading = useRef<number | undefined>(undefined);
  const [povRecentreNonce, setPovRecentreNonce] = useState(0);
  const requestPovRecentre = useCallback((heading: number | undefined) => {
    pendingPovHeading.current = heading;
    setPovRecentreNonce((nonce) => nonce + 1);
  }, []);
  useLayoutEffect(() => {
    if (povRecentreNonce === 0) return;
    recentre(pendingPovHeading.current);
  }, [povRecentreNonce, recentre]);

  /**
   * Derive the real magnetic declination for where the user actually is.
   *
   * `DeviceMotion` reports against MAGNETIC north and knows nothing about
   * location, so without this the heading is corrected by a single constant
   * good only inside NSW. One `getHeadingAsync` gives both norths and their
   * difference is Android's own `GeomagneticField` value — see
   * `learnDeclination`.
   *
   * Triggered by TRAVEL, not by a clock: declination is a function of position,
   * and its drift over time is ~0.1°/year, so there is no staleness a TTL would
   * catch and no reason to refresh a phone sitting in one valley all week.
   * `noteDeclinationFix` records the position first so a failed or
   * permission-denied read does not retry on every one of the 3 s fixes.
   */
  const declinationInFlight = useRef(false);
  const refreshDeclination = useCallback((coord: [number, number]) => {
    const [longitude, latitude] = coord;
    if (!declinationNeedsRefresh(latitude, longitude)) return;
    // ONE OUTSTANDING READ, AND THE POSITION IS RECORDED ONLY ON SUCCESS.
    // `getHeadingAsync` does not resolve until a sample arrives with better
    // than low accuracy or six have been seen (expo-location's Location.js),
    // and samples need 2° of movement — so on a phone sitting still it can
    // simply never return, holding an accelerometer + magnetometer
    // registration open while it waits. Recording the position up front
    // would pin Logjam GPS to the NSW constant on such a stall until travelling
    // 55 km. Recording on success instead could retry on every 3 s fix and stack
    // up those registrations, so the in-flight guard keeps retrying safe: at
    // most one ever exists, and the first one to resolve wins.
    if (declinationInFlight.current) return;
    declinationInFlight.current = true;
    void Location.getHeadingAsync()
      .then((sample) => {
        if (learnDeclination(sample)) noteDeclinationFix(latitude, longitude);
      })
      .catch((err: unknown) => console.error(err))
      .finally(() => {
        declinationInFlight.current = false;
      });
  }, []);

  /**
   * Whether the marker is shown. ALWAYS TRUE once the map exists.
   *
   * Keeping this true ensures the marker is visible immediately and consistent
   * across app restarts (where a recording survives in the database). "Where am
   * I" is not a mode a map should make you ask for.
   *
   * The cost is the position watcher running whenever the map tab is focused
   * AND foregrounded — never with the screen off, and never on another tab.
   * Measured against the same field session: the watcher bills ~7.9 mAh/hour
   * while the map is open, and the SCREEN that has to be on for the map to be
   * looked at bills ~49 mAh/hour. Six times more, for the privilege of seeing
   * the map at all. This is not where a field day is lost.
   *
   * Kept as state rather than deleted outright because `handleLocateMe` and
   * `applyFix` still branch on it, and the follow-mode cycle needs the
   * distinction between "showing you" and "chasing you".
   */
  const [dotWanted, setDotWanted] = useState(true);
  /** Mirror for `applyFix`, which is memoised once and must not be rebuilt on
   *  every change of this — every rebuild tears the GPS watcher down and
   *  starts a new one. */
  const dotWantedRef = useRef(dotWanted);
  useLayoutEffect(() => {
    dotWantedRef.current = dotWanted;
  });

  /**
   * A press on your own arrow opens the sheet for the fix itself, not for a
   * cursor beside it; anything else is `handleMapPress`. The same DP reach as
   * an anchor (ADR 0015), and only while the arrow is drawn. Declared here
   * because `dotWanted` is.
   */
  const handleMapOrArrowPress = useCallback(
    (event: NativeSyntheticEvent<PressEvent>) => {
      const here = lastPosition.current;
      const [lon, lat] = event.nativeEvent.lngLat;
      if (
        here &&
        pressIsOnFix(
          dotWanted ? userCoord : null,
          [lon, lat],
          degreesPerDp(camera.zoom),
          collectingPoints || swallowNextPress.current,
        )
      ) {
        setSearchPin(searchPinAfter("tap"));
        setTappedFix({
          atMs: here.timestamp,
          accuracyM: here.coords.accuracy,
          altitudeM: here.coords.altitude,
        });
        const fixLngLat: [number, number] = [
          here.coords.longitude,
          here.coords.latitude,
        ];
        // The overlays are asked about the fix itself, not the finger: a press
        // up to 22 dp from the arrow is hundreds of metres away at low zoom.
        // The press point is the fallback when the map cannot project it.
        const fixPoint = (
          mapRef.current?.project(fixLngLat) ?? Promise.reject(new Error())
        ).catch(() => event.nativeEvent.point);
        askAbout(
          { latitude: here.coords.latitude, longitude: here.coords.longitude },
          fixPoint,
          fixLngLat,
        );
        return;
      }
      handleMapPress(event);
    },
    [
      askAbout,
      camera.zoom,
      collectingPoints,
      dotWanted,
      handleMapPress,
      userCoord,
    ],
  );

  /**
   * Fold one fix into the marker and, in a follow mode, into the camera.
   */
  const applyFix = useCallback(
    (coord: [number, number]) => {
      setUserCoord(coord);
      latestFix.current = coord;
      refreshDeclination(coord);
      // The readout's switch can be the ONLY reason this watcher is running
      // (see the effect below), and in that case none of what follows applies:
      // there is no marker to move and no camera to recentre, and flying to the
      // first fix would yank a map the user never asked to be moved.
      if (!dotWantedRef.current) return;
      const mode = followModeRef.current;
      if (firstFix.current) {
        firstFix.current = false;
        setCameraStop({
          center: coord,
          zoom: FOLLOW_ZOOM,
          duration: 1200,
        });
      } else if (mode !== "off") {
        // NOT WHILE A PINCH IS DRIVING THE CAMERA. This is a 600 ms ANIMATED
        // stop, and `handlePinchMove` writes 0 ms stops at gesture rate from the
        // same latest fix — so a fix landing mid-gesture starts a half-second
        // animation that the next finger frame overrides, then the one after,
        // and the map stutters for as long as the animation had left to run.
        // It is the same two-drivers-on-one-camera fault that took rotation off
        // MapLibre (see handlePinchMove), one axis over.
        //
        // Nothing is lost by skipping it: every pinch frame carries
        // `center: latestFix.current`, which this callback has already
        // updated, so the map is pinned to the new fix within a frame anyway.
        if (pinchStart.current) return;
        // Course-up rotation is driven by the COMPASS, not by the fix's course
        // over ground: the user wants the map to face where they are looking,
        // which on a scramble is often not where they last moved (and course
        // is reported as -1 whenever they stand still). The heading sample
        // handler owns that rotation; this only recentres.
        setCameraStop({ center: coord, duration: 600 });
      }
    },
    [setCameraStop, pinchStart, refreshDeclination],
  );

  /**
   * One frame of the compass: advance the chase, publish it, and in course-up
   * turn the map.
   *
   * THE DISPLAY RUNS ON THIS CLOCK, NOT THE SENSOR'S. Sensor samples are
   * irregular (see heading.ts), and driving the camera off them made the
   * rotation speed up and slow down inside a single turn — every segment was a
   * different length, so every segment ran at a different angular velocity. A
   * fixed tick makes every camera segment identical, which is what a constant
   * rotation actually requires, and it drives the tape off the same value in
   * the same frame so the two agree.
   */
  const stopHeadingTicker = useCallback(() => {
    if (headingTicker.current == null) return;
    clearInterval(headingTicker.current);
    headingTicker.current = null;
  }, []);
  const tickHeading = useCallback(() => {
    const now = Date.now();
    const next = stepHeadingFilter(headingFilter.current, now);
    if (next == null) return;
    publishHeading(next);

    // Course-up: turn the map with them, LINEARLY and over exactly one tick.
    // See the camera note in heading.ts for why the curve is the whole problem.
    // The deadband is what lets a phone held still write nothing at all, and
    // the ticker stopping below is what keeps the renderer idle in this mode.
    // ONE CAMERA WRITER AT A TIME. While the double-tap zoom ramp is running it
    // owns the camera and carries this bearing itself (`startZoomRamp`); a stop
    // written from here would cancel the ramp's transition mid-flight, and vice
    // versa, which is what made a double tap in course-up read as two
    // mechanisms fighting. The heading still ticks and is still PUBLISHED above
    // — the arrow and the compass tape must not freeze.
    if (
      followModeRef.current === "course-up" &&
      zoomRampFrame.current == null
    ) {
      const previous = lastPovBearing.current;
      if (
        previous == null ||
        Math.abs(shortestAngleDelta(previous, next)) >= POV_DEADBAND_DEG
      ) {
        const sinceLastWrite =
          lastPovWriteAt.current === 0
            ? HEADING_TICK_MS
            : now - lastPovWriteAt.current;
        lastPovWriteAt.current = now;
        lastPovBearing.current = next;
        setCameraStop({
          bearing: normalizeBearing(next),
          // Carry the position too: this stop REPLACES whatever the last one
          // was, and it would otherwise cancel every recentre a fix asked for.
          ...(latestFix.current ? { center: latestFix.current } : {}),
          duration: povStopDurationMs(sinceLastWrite),
          easing: "linear",
        });
      }
    }

    // Arrived. Stop the timer rather than keep waking to move nothing — the
    // next sample that moves the target starts it again.
    if (headingSettled(headingFilter.current)) stopHeadingTicker();
  }, [setCameraStop, stopHeadingTicker]);
  const startHeadingTicker = useCallback(() => {
    if (headingTicker.current != null) return;
    // Run one immediately: the first sample of a session should reach the arrow
    // now, not a tick from now.
    tickHeading();
    if (headingSettled(headingFilter.current)) return;
    headingTicker.current = setInterval(tickHeading, HEADING_TICK_MS);
  }, [tickHeading]);

  /**
   * One compass sample. It moves the TARGET only — see `tickHeading` for the
   * display.
   *
   * The rotation vector is referenced to MAGNETIC north, so the reading is
   * declination-corrected on the way in (`headingFromDeviceRotation`) —
   * everything else on this screen, including the navigate-to chip and the
   * tape's labels, is true north.
   */
  const handleHeadingSample = useCallback(
    (rotation: DeviceMotionMeasurement["rotation"] | null) => {
      const raw = headingFromDeviceRotation(rotation);
      if (raw == null) return;
      // Timed by the SENSOR, not by arrival — see `deviceSampleTimeMs`. The
      // dispatch interval is a throttle we chose and would otherwise quantise
      // every gap the rate estimate is built from.
      const at = deviceSampleTimeMs(
        headingFilter.current,
        rotation?.timestamp,
        Date.now(),
      );
      if (!noteHeadingSample(headingFilter.current, raw, at)) return;
      startHeadingTicker();
    },
    [startHeadingTicker],
  );

  /**
   * The same thing off `expo-location`'s heading watcher, for a phone with no
   * gyroscope (see the sensor effect). Everything downstream is identical; only
   * the source and its timing differ, and that watcher has no sample timestamp
   * to offer, so arrival time is all there is.
   */
  const handleLegacyHeadingSample = useCallback(
    (sample: Location.LocationHeadingObject) => {
      // This source DOES know true north when it has a fix, so take the real
      // declination from it while we are here (see `learnDeclination`).
      learnDeclination(sample);
      const raw = resolveTrueHeading(sample);
      if (raw == null) return;
      if (!noteHeadingSample(headingFilter.current, raw, Date.now())) return;
      startHeadingTicker();
    },
    [startHeadingTicker],
  );

  // ── sensor lifecycle ───────────────────────────────────────────────────────
  //
  // THE SENSORS RUN ONLY WHILE THIS TAB IS FOCUSED AND THE APP IS IN THE
  // FOREGROUND. This screen mounts once per process (bottom tabs) and in
  // practice never unmounts. Stopping both watchers when blurred or backgrounded
  // avoids running a GPS fix every 3 s, and the magnetometer and accelerometer
  // behind it, for the rest of the process — on every other tab, and with the
  // phone asleep in a pack all day. That would be idle drain, and neither sensor
  // can draw anything the user can see while it is happening.
  //
  // Both are owned by effects rather than by imperative start/stop helpers with
  // their own "already starting" flags. That is not a style choice: the
  // subscriptions are awaited, so hand-rolled versions have to invent guards
  // for a watcher that resolves after the reason for it went away, risking
  // disagreement about whether "the marker is on" means a subscription object
  // or a user's intention.
  // `!== "background"`, not `=== "active"`: Android reports `"unknown"` until
  // the first AppState event, and the bundle can evaluate before the activity
  // resumes. Reading that as inactive would leave `sensorsActive` false for the
  // whole launch if the resume event had already fired before this mounted — no
  // marker, no compass, no course-up, self-healing only after a real background
  // cycle. Fail open, the same direction syncEngine's retry gate chose.
  const [appActive, setAppActive] = useState(
    () => AppState.currentState !== "background",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setAppActive(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  const sensorsActive = mapFocused && appActive;

  // A recording follows the same lifecycle: while someone is looking at the map
  // it records at the finest rate, and it drops back to their "Track detail"
  // rate the moment the tab loses focus or the app backgrounds.
  // `setRecordingMapFocusBoost` says why the marker watcher below cannot do this
  // on its own. Keyed on `sensorsActive` so the two cannot disagree about
  // whether anyone is looking.
  useEffect(() => {
    setRecordingMapFocusBoost(sensorsActive).catch(console.error);
    return () => {
      setRecordingMapFocusBoost(false).catch(console.error);
    };
  }, [sensorsActive]);

  /**
   * Whether the arrow is still telling the truth (`gpsSignal.ts` owns the rule).
   *
   * The last fix's age and accuracy live in a REF and the verdict in state: the
   * inputs change on every delivery and the verdict changes twice a trip, so
   * the map re-renders on the transition and on nothing else.
   *
   * The ticker is not decoration — losing a signal is the ABSENCE of a
   * callback, so only a clock can notice it. Same shape and the same reason as
   * `SpeedElevationChip`'s, and gated on `sensorsActive` for the same reason
   * everything here is: a timer behind a dark screen is a wakeup nobody sees.
   */
  const lastFix = useRef<FixLiveness | null>(null);
  const [gpsQuality, setGpsQuality] = useState<FixQuality>("stale");
  /**
   * The verdict, mirrored, so the common case costs no render at all.
   *
   * This runs on every delivery — a dozen times a minute — and re-rendering
   * MapScreen re-commits props per layer per MLRN layer (the Protomaps band
   * alone is ~71). React's own same-value bail-out may still render the
   * component once before it takes effect, and this is not the screen to
   * spend that on: the comparison happens here, and `setGpsQuality` is only
   * ever called on an actual transition.
   */
  const gpsQualityRef = useRef<FixQuality>(gpsQuality);
  /** When the fix behind the arrow arrived, while it is stale and null
   *  otherwise: the age the figures show. A stale fix does not change, and
   *  keeping it null for a live one means this renders on a transition only. */
  const [staleFixAtMs, setStaleFixAtMs] = useState<number | null>(null);
  const staleFixAtRef = useRef<number | null>(null);
  const noteGpsQuality = useCallback(() => {
    const fix = lastFix.current;
    const next = fixQuality(fix, Date.now());
    const staleAt = next === "stale" ? (fix?.atMs ?? null) : null;
    if (next !== gpsQualityRef.current) {
      gpsQualityRef.current = next;
      setGpsQuality(next);
    }
    if (staleAt !== staleFixAtRef.current) {
      staleFixAtRef.current = staleAt;
      setStaleFixAtMs(staleAt);
    }
  }, []);
  useEffect(() => {
    if (!sensorsActive || !dotWanted) return;
    noteGpsQuality();
    const timer = setInterval(noteGpsQuality, GPS_QUALITY_TICK_MS);
    return () => clearInterval(timer);
  }, [sensorsActive, dotWanted, noteGpsQuality]);

  /**
   * Say it in words the first time, then let the colour carry it.
   *
   * A grey arrow is only self-explanatory to someone who has seen it before,
   * and this is the one state on the map where saying nothing is what the bug
   * was. Two limiters, for two different noises: the timer below swallows a
   * loss that resolves itself (the cold-open handover, a moment under an
   * overhang), and `GPS_TOAST_MIN_GAP_MS` swallows the rest of an afternoon
   * under a flapping canopy — a toast per crossing is how a user learns to
   * dismiss the one that matters.
   */
  const lastGpsToastAt = useRef(0);
  // WHETHER there is a marker, never WHERE it is. The position itself would put
  // this effect's timer back to zero on every fix it accepted, so a walker on
  // coarse tower fixes — the case the "weak signal" wording exists for — would
  // never once reach the delay.
  const markerDrawn = userCoord != null;
  useEffect(() => {
    // `markerDrawn`, because this sentence explains a MARKER. Before the first
    // fix there is nothing drawn and nothing to disown — and the quality starts
    // out "stale" precisely because nothing has arrived yet.
    // `sensorsActive`, because a message about a map nobody is looking at would
    // be read on the way back in, about a signal from before.
    if (!sensorsActive || !dotWanted || !markerDrawn || gpsQuality === "live") {
      return;
    }
    // Cleared by this effect's own teardown the moment the signal comes back,
    // which is what makes "it went and stayed gone" the thing being reported.
    const timer = setTimeout(() => {
      const now = Date.now();
      if (now - lastGpsToastAt.current < GPS_TOAST_MIN_GAP_MS) return;
      lastGpsToastAt.current = now;
      notify(
        gpsSignalMessage(gpsQuality === "coarse"),
        "done",
        undefined,
        true,
      );
    }, GPS_TOAST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [gpsQuality, sensorsActive, dotWanted, markerDrawn, notify]);

  /**
   * Why a position watcher is running at all.
   *
   * TWO reasons now, not one: the user marker, and the speed + elevation chip
   * (Settings → Map), which needs a fix and has no other source for one. The
   * chip's switch is off by default and its settings row says it keeps GPS
   * running, because this is the one preference in Logjam GPS that turns a sensor
   * on for as long as the map is open without anything appearing on the map to
   * account for it.
   */
  const fixWanted = dotWanted || speedElevationEnabled;

  /**
   * Fold one position into the speed/elevation chip.
   *
   * The heights come from the DEM FIRST and the handset second, for the reason
   * `TrackStatsBody` gives at length: a DEM is deterministic where GPS altitude
   * re-reads the same spot with metres of independent error. Saved regions
   * answer with no request at all; the public tiles fill in elsewhere unless
   * the user is simulating offline. The chip says which surface answered.
   *
   * The GPS altitude is published IMMEDIATELY and the terrain reading replaces
   * it when it arrives — a number that is a little wrong now beats a dash that
   * becomes a number in 200 ms, and outside DEM coverage the dash would be
   * permanent.
   *
   * PRIVACY: `sampleElevations` sends TILE INDICES (a ~4.9 km cell) to the
   * public terrarium bucket and nothing else, on the same client-direct path
   * the region download already uses. Never logged. Nothing about the fix
   * reaches our API from here.
   */
  const previousReadoutFix = useRef<ReadoutFix | null>(null);
  const readoutSeq = useRef(0);
  const noteReadoutFix = useCallback(
    (position: Location.LocationObject, cached = false) => {
      if (!speedElevationEnabledRef.current) return;
      const fix: ReadoutFix = {
        lon: position.coords.longitude,
        lat: position.coords.latitude,
        speedMps: position.coords.speed,
        // The platform's own time, for differencing two fixes: a skewed clock
        // cancels out in a difference, and our arrival time would not.
        timeMs: position.timestamp,
      };
      const { atMs } = arrivedFix(
        position.coords.accuracy,
        position.timestamp,
        Date.now(),
        cached,
      );
      const speedMps = deriveSpeedMps(fix, previousReadoutFix.current);
      previousReadoutFix.current = fix;
      publishLiveReadout({
        speedMps,
        elevationM: position.coords.altitude,
        fromTerrain: false,
        atMs,
        accuracyM: position.coords.accuracy,
      });

      // Guarded by a sequence number: tile reads resolve out of order, and a
      // late answer for a fix two positions ago would overwrite the current
      // one with the height of somewhere the user has left.
      const seq = (readoutSeq.current += 1);
      // `distanceM` describes a position's place along a LINE; a lone point is
      // at zero of one.
      sampleElevations([{ lon: fix.lon, lat: fix.lat, distanceM: 0 }], {
        allowNetwork: !offlineOnlyRef.current,
      })
        .then(({ heights: [elevationM] }) => {
          if (seq !== readoutSeq.current || elevationM == null) return;
          publishTerrainElevation(elevationM);
        })
        // No detail: the error could carry a tile index, which is a position.
        .catch(() => undefined);
    },
    [],
  );

  // The marker's own position watcher.
  //
  // It stays at 3 s whether or not a track is recording, deliberately. The
  // recording fix rate does NOT govern it: this is the marker a person reads to
  // answer "where am I", and a marker that is two minutes stale is answering a
  // different question. The cost is bounded by the lifecycle above — the
  // watcher only exists while the map tab is focused AND the app is in the
  // foreground, which is the phone out of the pack with the screen on, and the
  // screen dominates the power bill in that state anyway.
  //
  // It does NOT speed a recording up. expo-location pins each request's minimum
  // update interval to its own interval, so the fused provider delivers to the
  // recorder at the recorder's rate while this watcher moves the marker every
  // 3 s. The recorder is sped up explicitly instead, by the boost effect above.
  useEffect(() => {
    if (!sensorsActive || !fixWanted) return;
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;
    // Every delivery, applied or not, is what says the sky is still there.
    const noteFixArrived = (
      position: Location.LocationObject,
      cached = false,
    ) => {
      lastPosition.current = position;
      lastFix.current = nextFix(
        lastFix.current,
        arrivedFix(
          position.coords.accuracy,
          position.timestamp,
          Date.now(),
          cached,
        ),
        cached,
      );
      noteGpsQuality();
    };
    // Displacement filter measured from the last fix we ACTED on — 5 m
    // threshold so the marker, camera, and readout do not jitter on GPS noise.
    const movedFarEnough = (position: Location.LocationObject) => {
      const previous = latestFix.current;
      if (!previous) return true;
      return (
        haversineMeters(
          previous[1],
          previous[0],
          position.coords.latitude,
          position.coords.longitude,
        ) >= FIX_MOVE_MIN_M
      );
    };
    void (async () => {
      // Instant feedback from the OS's cached fix (the fused provider keeps a
      // recent network/wifi position even indoors) — the watcher then refines.
      const lastKnown = await Location.getLastKnownPositionAsync().catch(
        () => null,
      );
      if (cancelled) return;
      // Only before any fix: a watcher restart (resume, tab change) must not
      // drag the arrow back to the OS's cache (gpsSignal.test.ts, nextFix).
      if (lastKnown && lastFix.current == null) {
        // Cached MEANS old, and how old is the whole question the arrow's
        // colour answers: this fix can be last week's drive to the trailhead,
        // and drawing it in the user's colour would be misleading. It goes
        // through the same rule as a live one, so an hours-old one arrives
        // already grey.
        noteFixArrived(lastKnown, true);
        // The readout gets it too, and for the same reason the marker does: a
        // chip showing two dashes until the first watch callback lands reads
        // as broken, and indoors that callback can be minutes away. A cached
        // fix is stale by definition, which is exactly what `atMs` and the
        // staleness rule are for — the height still stands, the speed does not.
        noteReadoutFix(lastKnown, true);
        applyFix([lastKnown.coords.longitude, lastKnown.coords.latitude]);
      }
      // Balanced = fused wifi/cell + GPS. High (GPS-priority) starves indoors
      // and the callback never fires — the original silent-failure mode.
      const started = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 3000,
          // NO `distanceInterval` — matching the recorder presets
          // (recordingPreferences.ts). Android ANDs it with the interval, so
          // it does not save a wakeup: it only discards fixes the GNSS engine
          // has already been woken to produce. A standing phone crosses no 5 m
          // threshold, receiving no deliveries, which is indistinguishable from
          // losing the sky. Running the filter in `movedFarEnough` above
          // preserves signal freshness reporting while filtering camera moves.
          distanceInterval: 0,
        },
        (position) => {
          noteFixArrived(position);
          if (!movedFarEnough(position)) {
            if (speedElevationEnabledRef.current) {
              const { speed, accuracy } = position.coords;
              refreshLiveReadout(
                Date.now(),
                accuracy,
                speed != null && speed >= 0 ? speed : null,
              );
            }
            return;
          }
          noteReadoutFix(position);
          applyFix([position.coords.longitude, position.coords.latitude]);
        },
      ).catch((err: unknown) => {
        console.error(err);
        return null;
      });
      // Resolved after the effect was torn down: nothing else will ever remove
      // it, so the GPS request would outlive the screen.
      if (!started) return;
      if (cancelled) started.remove();
      else subscription = started;
    })();
    return () => {
      cancelled = true;
      subscription?.remove();
      subscription = null;
      // A stopped watcher has no readout: leaving the tab must not leave the
      // chip reporting the speed it saw on the way out.
      publishLiveReadout(null);
      previousReadoutFix.current = null;
      // `lastFix` is deliberately NOT cleared. It is a timestamp, and it keeps
      // ageing correctly with nobody watching: a user who steps to another tab
      // and back inside a few seconds returns to the arrow they left, while one
      // who comes back an hour later finds it grey — which is true. Clearing it
      // would turn "old" into "unknown", which renders the same but announces a
      // lost signal on every visit to the tab.
    };
  }, [sensorsActive, fixWanted, applyFix, noteReadoutFix, noteGpsQuality]);

  // The compass. Wanted by the tape (which runs with no fix at all) and by the
  // location arrow.
  //
  // DEVICE MOTION, NOT LOCATION. `rotation.alpha` is Android's gyro-fused
  // TYPE_ROTATION_VECTOR (see heading.ts) — six times the sample rate of
  // `expo-location`'s heading watcher and immune to the hand acceleration that
  // makes raw accelerometer+magnetometer fusion report a backwards turn at the
  // start of a real one.
  //
  // It needs no location permission: the tape and the arrow's bearing work even
  // when location is denied — only the marker position requires a fix.
  //
  // `userCoord`, not `dotWanted`: the arrow does not mount until there is a
  // position (see the marker in the JSX), so between the locate-me tap and the
  // first fix — which indoors can be never — the sensors, the bridge traffic
  // and the ticker would all run with nothing on screen consuming any of it.
  const headingWanted = compassEnabled || (dotWanted && userCoord != null);
  useEffect(() => {
    if (!sensorsActive || !headingWanted) return;
    DeviceMotion.setUpdateInterval(HEADING_SENSOR_MS);
    let live = true;
    // NO ROTATION VECTOR MEANS NO GYROSCOPE, and there are Android phones
    // without one. `DeviceMotion` still dispatches (the accelerometer is
    // universal) but never carries `rotation`, so the compass would not
    // appear without a fallback to the expo-location watcher (which uses
    // accelerometer+magnetometer alone). Falling back on the ABSENCE OF DATA
    // rather than on `isAvailableAsync` is deliberate: that probe demands all
    // five of DeviceMotion's sensors, four of which the framework synthesises,
    // so it can answer false on hardware that would work. Waiting for the data
    // we actually need avoids false negatives, costing only a one-second delay
    // on devices requiring the fallback.
    let sawRotation = false;
    let fallback: Location.LocationSubscription | null = null;
    const subscription = DeviceMotion.addListener((motion) => {
      if (motion.rotation) sawRotation = true;
      handleHeadingSample(motion.rotation);
    });
    const probe = setTimeout(() => {
      if (!live || sawRotation) return;
      void Location.getForegroundPermissionsAsync()
        .then(async ({ status }) => {
          if (!live || status !== "granted") return;
          const started = await Location.watchHeadingAsync((sample) => {
            handleLegacyHeadingSample(sample);
          }).catch((err: unknown) => {
            console.error(err);
            return null;
          });
          if (!started) return;
          if (live) fallback = started;
          else started.remove();
        })
        .catch((err: unknown) => console.error(err));
    }, ROTATION_VECTOR_GRACE_MS);
    return () => {
      live = false;
      clearTimeout(probe);
      fallback?.remove();
      fallback = null;
      subscription.remove();
      // Drop the reading with the sensor. A heading is a claim about which way
      // the phone is pointing RIGHT NOW; kept across a suspend it draws the
      // arrow and the tape at the bearing the user was facing when they put the
      // phone away, and `handleLocateMe` would rotate the map into course-up
      // from that stale value rather than reading the sensor afresh.
      //
      // The ticker goes with it — it is a 31 Hz timer, and one left running
      // behind a blurred tab is the same fault as a live sensor.
      stopHeadingTicker();
      headingFilter.current = createHeadingFilter();
      lastPovBearing.current = null;
      lastPovWriteAt.current = 0;
      publishHeading(null);
    };
  }, [
    sensorsActive,
    headingWanted,
    handleHeadingSample,
    handleLegacyHeadingSample,
    stopHeadingTicker,
  ]);

  /**
   * Is the phone's compass calibrated? Sampled, not watched — see
   * COMPASS_PROBE_WINDOW_MS for why, and heading.ts for why this is the only
   * place the answer exists.
   *
   * State rather than the heading store: it changes a few times an hour, so a
   * screen re-render is the right cost, unlike the bearing itself.
   *
   * Needs location permission, which the compass otherwise does not. Without it
   * there is simply no reading and no banner — the map is no worse off than it
   * was, it just cannot warn.
   */
  const [compassCalibration, setCompassCalibration] = useState(
    NO_COMPASS_CALIBRATION,
  );
  // The verdict, not the window: `foldFieldProbe` hands back the same object
  // while it has not changed, where a fresh window object re-rendered the map
  // every probe.
  const [fieldInterference, setFieldInterference] = useState(
    NO_FIELD_INTERFERENCE,
  );
  // Module state behind it, so a dismissal outlives this screen remounting.
  const [dismissedWarnings, setDismissedWarnings] = useState(
    dismissedCompassWarnings,
  );
  const dismissWarning = useCallback((warning: CompassWarning) => {
    setDismissedWarnings(dismissCompassWarning(warning));
  }, []);
  // The verdicts the probe folds into, and the switch it reads, as refs: the
  // cadence follows the verdict from inside the effect, so a verdict change
  // never restarts it (a restart probes at once, and a reading that flips either
  // side of a threshold would then probe back to back).
  const compassCalibrationRef = useRef(NO_COMPASS_CALIBRATION);
  const fieldInterferenceRef = useRef(NO_FIELD_INTERFERENCE);
  const compassWarningsEnabledRef = useRef(compassWarningsEnabled);
  useLayoutEffect(() => {
    compassWarningsEnabledRef.current = compassWarningsEnabled;
  });
  useEffect(() => {
    if (!sensorsActive || !headingWanted) return;
    let live = true;
    let subscription: Location.LocationSubscription | null = null;
    let fieldProbe: { remove: () => void } | null = null;
    let closeAt: ReturnType<typeof setTimeout> | undefined;
    let repeat: ReturnType<typeof setTimeout> | undefined;
    let urgentProbes = 0;

    const probe = () => {
      // Never two at once, and never one left open: each probe closes its own
      // watcher on a timer rather than waiting for a sample that a still phone
      // will never send.
      if (fieldProbe) return;
      let best: number | null = null;
      // The magnetic environment, over the same window. Needs no permission and
      // no heading events, so unlike the accuracy flag it still reports on a
      // phone sitting perfectly still.
      let field = EMPTY_FIELD_WINDOW;
      const magnetometer = Magnetometer.addListener((sample) => {
        field = addFieldSample(field, fieldStrengthUt(sample));
      });
      fieldProbe = magnetometer;
      // Closes on the clock whatever the heading watcher managed, because the
      // magnetometer half does not depend on it: location permission can be
      // denied and `watchHeadingAsync` can report nothing, and the field
      // reading is still worth having.
      closeAt = setTimeout(() => {
        subscription?.remove();
        subscription = null;
        magnetometer.remove();
        fieldProbe = null;
        if (!live) return;
        // Heard nothing at all? Say nothing. A phone lying still emits no
        // heading events, and silence is not a fault.
        compassCalibrationRef.current = foldCompassProbe(
          compassCalibrationRef.current,
          best,
        );
        fieldInterferenceRef.current = foldFieldProbe(
          fieldInterferenceRef.current,
          field,
        );
        setCompassCalibration(compassCalibrationRef.current);
        setFieldInterference(fieldInterferenceRef.current);
        // ...and where Settings can read it, so "is my compass all right" has
        // an answer somewhere on the device.
        publishCompassProbe(best, field);
        // The next probe waits as long as the verdict just reached says.
        const urgent = compassProbesUrgent({
          enabled: compassWarningsEnabledRef.current,
          interferenceUrgent: fieldProbeIsUrgent(fieldInterferenceRef.current),
          calibrationUrgent: compassProbeIsUrgent(
            compassCalibrationRef.current,
          ),
          dismissed: dismissedCompassWarnings(),
        });
        urgentProbes = urgent ? urgentProbes + 1 : 0;
        repeat = setTimeout(probe, compassProbeDelayMs(urgent, urgentProbes));
      }, COMPASS_PROBE_WINDOW_MS);
      void (async () => {
        const { status } = await Location.getForegroundPermissionsAsync().catch(
          () => ({ status: "denied" as const }),
        );
        if (!live || status !== "granted") return;
        const started = await Location.watchHeadingAsync((sample) => {
          best = Math.max(best ?? sample.accuracy, sample.accuracy);
        }).catch((err: unknown) => {
          console.error(err);
          return null;
        });
        if (!started) return;
        if (!live) {
          started.remove();
          return;
        }
        subscription = started;
      })();
    };

    probe();
    return () => {
      live = false;
      clearTimeout(repeat);
      clearTimeout(closeAt);
      subscription?.remove();
      subscription = null;
      fieldProbe?.remove();
      fieldProbe = null;
    };
  }, [sensorsActive, headingWanted]);

  const handleLocateMe = useCallback(async () => {
    if (!(await ensureForegroundLocationPermission())) return;
    // Drive the marker from expo-location directly — MLRN's built-in
    // UserLocation engine produces no updates on-device (silent), and
    // expo-location's watcher is needed for track recording anyway.
    //
    // The test is the user's INTENTION, not whether a subscription object
    // happens to exist: the watcher is torn down and rebuilt whenever the tab
    // blurs, the app backgrounds or a recording starts, and a tap landing in
    // one of those windows should not reset to cold-start zoom (FOLLOW_ZOOM)
    // and discard the user's zoom.
    if (dotWanted) {
      // Cycle the follow mode. Every mode change also RECENTRES: fixes arrive
      // seconds to minutes apart, so recentring immediately prevents the map
      // from staying panned until new movement arrives.
      if (followModeRef.current === "off") {
        setFollowMode("follow");
        recentre();
        return;
      }
      if (followModeRef.current === "follow") {
        // North-up locked means the map may not turn, and course-up is nothing
        // but turning the map — so the cycle skips it rather than offering a
        // mode that would have to ignore the lock to work.
        if (northUpLockedRef.current) {
          setFollowMode("off");
          return;
        }
        setFollowMode("course-up");
        // The ref too: the heading callback reads it, and state lands a render
        // later — a sample arriving in between would be dropped as "not
        // course-up" and the map would wait for the one after it.
        followModeRef.current = "course-up";
        lastPovBearing.current = null;
        // No gap to measure yet: without this the first stop of a new
        // course-up session would animate over however long ago the last one
        // was, which is the whole session for anyone re-entering the mode.
        lastPovWriteAt.current = 0;
        // Rotate from a heading we ALREADY have rather than waiting to be told
        // one. Android's heading watcher reports on change, so a phone lying
        // still on a rock emits nothing for seconds after the user asks to face
        // their direction — the map just sat north-up, which reads as the mode
        // not working. Last smoothed sample first, a one-shot sensor read if
        // there has never been one, and only then fall through to the watcher.
        let heading = headingFilter.current.value;
        if (heading == null) {
          heading = await currentHeading();
          if (heading != null) {
            noteHeadingSample(headingFilter.current, heading, Date.now());
            headingFilter.current.value = normalizeBearing(heading);
          }
        }
        if (heading != null) lastPovBearing.current = heading;
        // NOT recentre(heading) — see the layout effect below. Turning the map
        // from here races the render that takes the compass ornament off it.
        requestPovRecentre(heading ?? undefined);
        return;
      }
      // Third tap drops follow but KEEPS the marker and its watchers: "don't
      // chase me" is a different request from "stop showing me", and a
      // canyoner who wants to look at the next drop still wants to see where
      // they are. Stopping the watchers is what leaving the screen does.
      setFollowMode("off");
      // The ref too, and BEFORE recentre(): setCameraStop reads
      // followModeRef (not the state) to decide whether to re-apply the
      // course-up forward offset, and the ref only follows state on the next
      // render — recentre() runs synchronously against the stale "course-up"
      // value otherwise, re-offsetting the very stop meant to undo it.
      followModeRef.current = "off";
      // Leaving course-up also drops its forward camera offset: recentre on the
      // fix AND re-orient north, so the map isn't left pointing north at a spot
      // three quarters of the way past the user.
      recentre(0);
      return;
    }
    setFollowMode("follow");
    firstFix.current = true;
    // The effects above own the subscriptions; this is the request they answer.
    // The compass comes with it — the arrow is a heading as much as a position.
    setDotWanted(true);
  }, [dotWanted, recentre, requestPovRecentre]);

  /**
   * Navigate to a spot: distance + bearing from every new fix, in the chip at
   * the top of the map.
   *
   * A SYNTHETIC waypoint rather than a saved one — the chip only ever reads
   * name/lat/lon off its target, and pointing at a spot must not silently write
   * a row into the user's synced waypoints. Shared by the tap sheet, the
   * press-and-hold sheet and the press-and-hold shortcut, so all three produce
   * the same thing.
   */
  const navigateToPoint = useCallback(
    (point: { latitude: number; longitude: number }) => {
      setNavTarget({
        id: `map-point-${Date.now()}`,
        name: t`Tapped point`,
        lon: point.longitude,
        lat: point.latitude,
        createdAt: new Date().toISOString(),
      });
      // A bearing with nothing to measure it from is a dead chip.
      if (!dotWanted) handleLocateMe();
    },
    [dotWanted, handleLocateMe],
  );

  /**
   * Start drawing a route from a spot. An ALREADY-open draft is appended to
   * rather than replaced: the alternative is a press-and-hold that silently
   * bins a half-drawn route, which is the one thing the draft tool's own exit
   * confirm exists to prevent.
   */
  const startRouteDrawAt = useCallback(
    (point: { latitude: number; longitude: number }) => {
      // A FRESH draft is opened already holding the point, not opened and then
      // added to: `addToolPoint` reads `activeDraft`, which is derived state and
      // is still null in this render — the tool armed and the point vanished.
      // Seeding costs nothing else, because snapping only fills BETWEEN a
      // previous vertex and this one and there is no previous vertex.
      if (!routeDraft.active) {
        measureDraft.close();
        setEditingRouteId(null);
        setDraftColor(
          pickNextTrackColor(routes.data?.map((r) => r.color) ?? []),
        );
        routeDraft.open({ points: [[point.longitude, point.latitude]] });
        return;
      }
      void addToolPoint(point.longitude, point.latitude);
    },
    [addToolPoint, measureDraft, routeDraft, routes.data],
  );

  /**
   * Start measuring from a spot. Same shape as `startRouteDrawAt` — and the
   * same seeding reason — differing only in which of the two point tools opens,
   * because they are one implementation (DESIGN.md).
   */
  const startMeasureAt = useCallback(
    (point: { latitude: number; longitude: number }) => {
      if (!measureDraft.active) {
        // Route draft holds work worth confirming before it is binned; measure
        // arms once that confirm has resolved, exactly as the tool button does.
        if (routeDraft.active) {
          handleCancelRouteDraw(() =>
            measureDraft.open({ points: [[point.longitude, point.latitude]] }),
          );
          return;
        }
        measureDraft.open({ points: [[point.longitude, point.latitude]] });
        return;
      }
      void addToolPoint(point.longitude, point.latitude);
    },
    [addToolPoint, handleCancelRouteDraw, measureDraft, routeDraft],
  );

  const parkPlacePoint = useCallback((point: MapPoint) => {
    pendingPlacePoint.current = point;
  }, []);
  const openParkedPlaceForm = useCallback(() => {
    const point = pendingPlacePoint.current;
    if (!point) return;
    pendingPlacePoint.current = null;
    setAddPlaceAt(point);
  }, []);
  /**
   * What each place verb does at a point, for the press-and-hold sheet and the
   * tap sheet's Options alike: one list of flows, so a verb cannot do one thing
   * from one and another from the other. `dismiss` closes the sheet it was
   * chosen from. A `Record` over the hold's ids: `tsc` refuses a verb with no
   * flow.
   */
  const verbRun = (dismiss: () => void): MapHoldRun => ({
    navigate: (point) => {
      dismiss();
      navigateToPoint(point);
    },
    dropMarker: (point) => {
      dismiss();
      dropMarkerAt(point);
    },
    drawRoute: (point) => {
      dismiss();
      startRouteDrawAt(point);
    },
    measure: (point) => {
      dismiss();
      startMeasureAt(point);
    },
    addPlace: (point) => {
      parkPlacePoint(point);
      dismiss();
    },
  });

  /**
   * Press-and-hold. `ask` opens the sheet that has always been here; the rest
   * are the same four outcomes without it, for people who only ever pick one
   * (Settings → Map).
   *
   * Declared down here, after the actions it dispatches to: every branch is one
   * of them, and a dispatcher that has to be defined before its own targets ends
   * up being a ref full of late-bound callbacks.
   */
  const handleMapLongPress = useCallback(
    (event: NativeSyntheticEvent<PressEvent>) => {
      if (ignoreMapPress.current) return;
      const [lon, lat] = event.nativeEvent.lngLat;
      // While either point tool is armed, press-and-hold near the line means
      // "add a point here" — the mobile stand-in for dragging the line on web.
      // Only when it lands near the line; anywhere else follows the preference.
      if (insertAnchorNear(lon, lat)) {
        holdTick();
        return;
      }
      // Drawing or measuring: every other long-press outcome (waypoint, navigate,
      // start route/measure, add place, "This point" sheet) is a bug mid-draw —
      // press-and-hold off the line does nothing while a tool is armed.
      if (collectingPoints) return;
      holdTick();
      const point = { latitude: lat, longitude: lon };
      switch (longPressAction) {
        case "waypoint":
          dropMarkerAt(point);
          return;
        case "navigate":
          navigateToPoint(point);
          return;
        case "route":
          startRouteDrawAt(point);
          return;
        case "measure":
          startMeasureAt(point);
          return;
        case "place":
          // Straight to the form: with no sheet open there is no Modal to
          // collide with, so this is the one branch that skips the park-and-
          // reopen dance the sheet needs (DESIGN.md).
          setAddPlaceAt(point);
          return;
        default:
          setLongPressPoint(point);
      }
    },
    [
      collectingPoints,
      dropMarkerAt,
      insertAnchorNear,
      longPressAction,
      navigateToPoint,
      startMeasureAt,
      startRouteDrawAt,
    ],
  );

  const handleStartRecording = useCallback(async () => {
    if (!(await ensureForegroundLocationPermission())) return;
    try {
      await startTrackRecording();
      // Recording without seeing yourself is disorienting — start the marker +
      // follow if it isn't already running.
      if (!dotWanted) handleLocateMe();
      // A pulsing marker is not a discoverable button. Said once, at the only
      // moment it is useful, rather than left as chrome for the whole trip.
      notify(
        t`Recording — tap the record button for stats.`,
        "done",
        undefined,
        true,
      );
    } catch (err) {
      console.error(err);
      notify(t`Couldn't start recording.`, "error");
    }
  }, [dotWanted, handleLocateMe, notify]);

  /**
   * Pick a finished recording back up, from its own options sheet.
   *
   * Everything `handleStartRecording` does around the recorder itself applies
   * here too — the permission has to be asked for OUTSIDE the sheet, and
   * recording without seeing yourself is disorienting — so this is that flow
   * with a different verb in the middle rather than a second version of it.
   */
  const handleContinueRecording = useCallback(
    async (track: Track) => {
      if (!(await ensureForegroundLocationPermission())) return;
      try {
        await continueTrackRecording(track);
        if (!dotWanted) handleLocateMe();
        notify(t`Recording again — “${track.name}” continues.`, "done");
      } catch (err) {
        console.error(err);
        // The one failure worth naming: another recording is already running,
        // and the fix is the user's to make.
        notify(
          messageFromError(err, t`Couldn't continue that recording.`),
          "error",
        );
      }
    },
    [dotWanted, handleLocateMe, notify],
  );

  // The Saved tab's "Continue recording", arriving as a navigation param.
  // Below the handler it calls, and keyed on a nonce so asking twice for the
  // same track works while a re-render does not repeat it.
  const continueTrackNonce = continueTrack?.nonce ?? null;
  const handledContinueNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!continueTrack) return;
    if (handledContinueNonce.current === continueTrack.nonce) return;
    const target = tracks.find((track) => track.id === continueTrack.trackId);
    // The track list is read asynchronously; leave the request unhandled so the
    // next render with rows tries again (same rule as `editRoute` above).
    if (!target) return;
    handledContinueNonce.current = continueTrack.nonce;
    void handleContinueRecording(target);
  }, [continueTrack, continueTrackNonce, handleContinueRecording, tracks]);

  /**
   * Point the bearing line at one place — what "Navigate to this place" does.
   */
  const startNavigatingTo = useCallback(
    (place: MirrorPlace) => {
      setNavTarget({
        id: place.id,
        name: place.name,
        lon: place.longitude,
        lat: place.latitude,
        createdAt: place.createdAt,
      });
      // A bearing with no "you are here" is half a navigation aid.
      if (!dotWanted) handleLocateMe();
    },
    [dotWanted, handleLocateMe],
  );

  // "Navigate to this place", arriving as a navigation param. Same nonce shape
  // as `continueTrack` above, and the same rule: a request the mirror cannot
  // answer yet is left for the next render with rows.
  const navigatePlaceNonce = navigatePlace?.nonce ?? null;
  const handledNavigateNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!navigatePlace) return;
    if (handledNavigateNonce.current === navigatePlace.nonce) return;
    const target = (places.data ?? []).find(
      (row) => row.id === navigatePlace.placeId,
    );
    if (!target) return;
    handledNavigateNonce.current = navigatePlace.nonce;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a navigation param consumed once by nonce, and only once the mirror has the place; it may also raise the location prompt
    startNavigatingTo(target);
  }, [places.data, navigatePlace, navigatePlaceNonce, startNavigatingTo]);

  // The Saved tab's "Record a track", same shape as the one above with nothing
  // to look up first.
  const startRecordingNonce = startRecording?.nonce ?? null;
  const handledStartNonce = useRef<number | null>(null);
  useEffect(() => {
    if (startRecordingNonce == null) return;
    if (handledStartNonce.current === startRecordingNonce) return;
    handledStartNonce.current = startRecordingNonce;
    void handleStartRecording();
  }, [handleStartRecording, startRecordingNonce]);

  /** A tap on an imported file's line opens its verbs (`optionsImportId`). */
  const handleImportPress = useCallback(
    (importId: string, event: NativeSyntheticEvent<PressEvent>) => {
      // FIRST, before any early return — MLRN 11 bubbles a source press to the
      // map as well, so a handler that bails without this leaks the tap into
      // the map's own handler (map/sourcePress.ts).
      stopSourcePress(event);
      if (ignoreMapPress.current) return;
      // Same rule as a place pin and a track line: while a point-collecting
      // tool is armed the feature under the thumb has to place the point
      // itself, or tapping near an import does nothing and reads as broken.
      if (collectingPoints) {
        const [lon, lat] = event.nativeEvent.lngLat;
        void addToolPoint(lon, lat);
        return;
      }
      setOptionsImportId(importId);
    },
    [addToolPoint, collectingPoints],
  );

  /**
   * What the search box can find on this phone.
   *
   * Composed from the same lists the layers above are counted from, in the
   * order a tie is broken in (`localSearch.ts` keeps it): places, then
   * waypoints, then the recorded and drawn lines. Extents resolve lazily
   * through the SAME descriptors Saved uses (`assetActions.ts`) — one
   * definition of "where is this thing", not a second one for search.
   *
   * PRIVACY: names and coordinates stay in this array. Nothing here is sent
   * anywhere. What the geocoder is sent is in MapSearchBar.tsx's PRIVACY note.
   */
  const savedSearchItems: SavedSearchItem[] = useMemo(
    () => [
      ...ownedPlaces.map((place) => ({
        key: `place:${place.id}`,
        icon: "place" as const,
        hue: OWNED_PLACE_COLOR,
        title: place.name,
        kindLabel: t`Place`,
        alternates: place.altNames,
        resolveBbox: async () =>
          bboxOfPoints([{ lon: place.longitude, lat: place.latitude }]),
      })),
      ...sharedPlaces.map((place) => ({
        key: `place:${place.id}`,
        icon: "friends" as const,
        hue: SHARED_PLACE_COLOR,
        title: place.name,
        kindLabel: t`Shared place`,
        alternates: place.altNames,
        resolveBbox: async () =>
          bboxOfPoints([{ lon: place.longitude, lat: place.latitude }]),
      })),
      ...savedTracks.map((track) => ({
        key: `track:${track.id}`,
        icon: "track" as const,
        hue: assetHue.track,
        title: track.name,
        kindLabel: t`Track`,
        resolveBbox: trackActions(track).resolveBbox,
      })),
      ...(routes.data ?? []).map((route) => ({
        key: `route:${route.id}`,
        icon: "route" as const,
        hue: assetHue.route,
        title: route.name,
        kindLabel: t`Route`,
        resolveBbox: routeActions(route).resolveBbox,
      })),
      ...imports.map((imported) => ({
        key: `import:${imported.id}`,
        icon: "importedFile" as const,
        hue: assetHue.import,
        title: imported.name,
        kindLabel: t`Imported file`,
        resolveBbox: vectorImportActions(imported).resolveBbox,
      })),
    ],
    [ownedPlaces, sharedPlaces, savedTracks, routes.data, imports, assetHue],
  );

  /**
   * The Layers tab, composed here because this is where every count and every
   * switch already lives. Order is the reading order of the map: the things the
   * user made or saved first, the imported files after, and the topo band last
   * (it is the only row that opens — see MapLayersSheet's header).
   *
   * Hues match the ink the map actually draws with, so a row and its layer are
   * recognisably the same thing.
   */
  const layerToggles: LayerToggleEntry[] = [
    {
      key: "places",
      icon: "place",
      hue: OWNED_PLACE_COLOR,
      // "PLACES", not "My places", and the count is every place on the phone:
      // the children under it are TYPES, and a type governs a shared campsite
      // exactly as it governs one of yours ("stop drawing campsites" means
      // campsites). Hanging them under an ownership row said the opposite of
      // what the code does, and its count disagreed with the children's by the
      // number of shared places.
      title: MAP_OVERLAYS.copy.places,
      count: ownedPlaces.length + sharedPlaces.length,
      value: showPlaces,
      onChange: setShowPlaces,
      // ONE CHILD PER TYPE, and the only place a user can say "stop drawing
      // campsites". A type with no places is left out — the list has to stay
      // short enough to read at a trailhead, and a switch for nothing is a
      // switch that does nothing.
      children: [
        ...(placeTypes.data ?? [])
          .map((type) => ({
            type,
            count: placesByType[type.id] ?? 0,
          }))
          .filter(({ count }) => count > 0)
          .map(({ type, count }) => ({
            key: `place-type:${type.id}`,
            title: type.name,
            hue: type.color,
            count,
            value: !hiddenPlaceTypeIds.has(type.id),
            onChange: (next: boolean) =>
              setHiddenPlaceTypeIds((current) => {
                const hidden = new Set(current);
                if (next) hidden.delete(type.id);
                else hidden.add(type.id);
                return hidden;
              }),
          })),
        // The one axis that crosses every type: whose, not what kind.
        ...(sharedPlaces.length > 0
          ? [
              {
                key: "shared-places",
                title: MAP_OVERLAY_REFINEMENTS.places.sharedWithMe,
                hue: SHARED_PLACE_COLOR,
                count: sharedPlaces.length,
                value: showSharedPlaces && showPlaces,
                onChange: setShowSharedPlaces,
              },
            ]
          : []),
      ],
    },
    {
      // ONE row for every line there is, as on Logjam Web. Logjam GPS refines it
      // by what the line IS (`MAP_OVERLAY_REFINEMENTS.ways`): the lines this
      // phone holds are the ones a hiker wants to hide one kind of.
      key: "ways",
      icon: "route",
      hue: assetHue.route,
      title: MAP_OVERLAYS.copy.ways,
      count:
        standaloneRoutes.length +
        placeRouteCount +
        placeLinkedRoutes.length +
        imports.length +
        savedTracks.length,
      value: showRoutes || showPlaceRoutes || showVectorImports || showTracks,
      // All the kinds together: on draws every kind, off hides every kind.
      onChange: (next: boolean) => {
        setShowRoutes(next);
        setShowPlaceRoutes(next);
        setShowVectorImports(next);
        setShowTracks(next);
      },
      children: [
        {
          key: "routes",
          title: MAP_OVERLAY_REFINEMENTS.ways.routes,
          hue: assetHue.route,
          count: standaloneRoutes.length,
          value: showRoutes,
          onChange: setShowRoutes,
        },
        {
          key: "place-routes",
          title: MAP_OVERLAY_REFINEMENTS.ways.placeRoutes,
          hue: OWNED_PLACE_COLOR,
          count: placeRouteCount + placeLinkedRoutes.length,
          value: showPlaceRoutes,
          onChange: setShowPlaceRoutes,
        },
        {
          key: "vector-imports",
          title: MAP_OVERLAY_REFINEMENTS.ways.importedWays,
          hue: assetHue.import,
          count: imports.length,
          value: showVectorImports,
          onChange: setShowVectorImports,
        },
        {
          key: "tracks",
          title: MAP_OVERLAY_REFINEMENTS.ways.tracks,
          hue: assetHue.track,
          count: savedTracks.length,
          value: showTracks,
          onChange: setShowTracks,
        },
      ],
      // The layer's own report of what it could not draw. Present only while it
      // is on AND something is missing: a map drawing less than it says has to
      // say so (shared/DESIGN.md §11).
      note:
        showPlaceRoutes && routesStatus && routesStatus.unavailable > 0
          ? t`${routesStatus.unavailable} not downloaded yet`
          : undefined,
    },
    {
      key: "gauges",
      icon: "gauge",
      hue: MAP_INK.gauge,
      title: MAP_OVERLAYS.copy.gauges,
      // Live state only: a layer on with nothing to draw says so.
      note: !gaugesHere
        ? MAP_TERRAIN.copy.notHere
        : gaugesShown && gaugesSettled && !gaugeFile
          ? GAUGES.copy.failed
          : undefined,
      value: gaugesShown,
      disabled: !gaugesHere,
      onChange: setShowGauges,
    },
    {
      key: "mgaGrid",
      icon: "mgaGrid",
      hue: theme.neutral,
      title: gridOverlayTitle(viewportBbox && boxCentre(viewportBbox)),
      value: showMgaGrid,
      onChange: setShowMgaGrid,
    },
    {
      key: "geoPdfs",
      icon: "geoPdf",
      hue: assetHue.geoPdf,
      title: MAP_OVERLAYS.copy.geoPdfs,
      count: readyGeoPdfs.length,
      value: showGeoPdfs,
      onChange: setShowGeoPdfs,
    },
  ];

  // Chrome geometry. Notices clear the search row so an expanded search bar
  // never covers them; the scale bar runs from the left edge up to the floating
  // button column on the right.
  // Clears the top row of chrome: the search pill, in one corner. While a tool
  // is collecting points it is gone (it'd only be in the way mid-draw), so the
  // stack takes its place instead of leaving the draw/measure card floating
  // below an empty row.
  // A banner's label is one short line; the whole sentence is what a press
  // shows and a screen reader says (shared/DESIGN.md §15).
  const banners = [
    planOnMap && !collectingPoints ? (
      <MapBanner
        key="plan"
        icon="plan"
        label={planOnMap.name}
        dismissLabel={TRIP_PLAN_PAGE.copy.backToMap}
        onDismiss={leavePlan}
        onPress={() => onOpenPlan?.(planOnMap.id)}
      />
    ) : null,
    // A map that quietly hides pins is a map you can't trust. Says how many
    // are missing, and the dismiss IS the way out: it turns the Places
    // screen's "show only these" option back off.
    withholdingPlaces ? (
      <MapBanner
        key="filter"
        icon="filter"
        label={t`${mapFilter.visibleIds?.length ?? 0} of ${mapFilter.totalCount} places`}
        fullText={t`Showing ${mapFilter.visibleIds?.length ?? 0} of ${mapFilter.totalCount} places`}
        dismissLabel={t`Show all places again`}
        onDismiss={() => setPlaceMapFilterEnabled(false)}
        onPress={() =>
          notify(
            t`Showing ${mapFilter.visibleIds?.length ?? 0} of ${mapFilter.totalCount} places`,
            "done",
            undefined,
            true,
          )
        }
      />
    ) : null,
  ].filter((banner) => banner !== null);
  // The first banner takes the top row beside the search pill (which is gone
  // while a tool collects points, which is when it takes the whole row).
  const bannerRows = collectingPoints
    ? banners.length
    : Math.max(0, banners.length - 1);
  const noticeTop =
    (collectingPoints
      ? insets.top + CHROME_GAP
      : insets.top + CHROME_GAP + SEARCH_SIZE + spacing(1)) +
    bannerRows * (SEARCH_SIZE + spacing(1));
  // One button, in the action column under Locate: reachable by the thumb that
  // holds the phone, and on screen in every map mode, a running recording
  // included (mobile/DESIGN.md §3).
  const recordButton = (
    <RecordButton
      state={
        activeTrack?.state === "done" ? null : (activeTrack?.state ?? null)
      }
      // The same gate the sensors run behind: no frames for a screen
      // nobody is looking at (ADR 0010).
      animate={sensorsActive}
      onPress={() => {
        if (activeTrack) {
          setRecordingSheetOpen(true);
          return;
        }
        // Explicitly closed, not merely left alone: a recording discarded
        // from inside the sheet unmounts it while this flag is still true,
        // and the next one would then open onto a panel nobody asked for.
        setRecordingSheetOpen(false);
        void handleStartRecording();
      }}
      // Finishing must never require finding the panel first — cold hands,
      // wet phone, a party waiting. Same confirm as the sheet's button.
      onLongPress={
        activeTrack ? () => confirmFinishRecording(activeTrack.id) : undefined
      }
    />
  );
  const recordingWriteFailing = useSyncExternalStore(
    onTrackWriteHealthChanged,
    isRecordingWriteFailing,
  );
  const scaleBarMaxWidth = windowWidth - FAB_SIZE - CHROME_GAP * 3 - spacing(1);
  // The handedness swap, in three places that must agree: the JS action column,
  // the JS instruments, and MapLibre's own compass ornament (position 2 is
  // bottom-left, 3 is bottom-right). Absolute offsets rather than a flex
  // direction because all three are absolutely positioned against the map.
  const controlsOnLeft = controlSide === "left";
  const searchSide = controlsOnLeft ? "right" : "left";
  // Where the action column starts, measured: it grows with what is in it.
  const [columnTop, setColumnTop] = useState<number | null>(null);
  /**
   * How high MapLibre's compass ornament sits, clearing the instruments below
   * it in the same corner.
   *
   * MEASURED, NOT RESERVED: it counts only the instruments actually switched
   * on, so the ornament sits on top of the stack rather than floating a gap
   * above it whenever one of the three is off.
   *
   * It reserves a switched-on instrument even in the moments it draws nothing
   * (the tape renders null until the first heading sample, the chip is present
   * from the start), because the preference is the stable thing and a margin
   * that flickers with a sensor is worse than a margin that is briefly tall.
   */
  const instrumentsBottom = spacing(1);
  const ornamentMarginY =
    instrumentsBottom +
    (scaleBarEnabled ? SCALE_BAR_HEIGHT + INSTRUMENT_GAP : 0) +
    (compassEnabled ? compassStripHeight(fontScale) + INSTRUMENT_GAP : 0) +
    (speedElevationEnabled
      ? (chipMeasured ?? readoutChipHeight(fontScale, scaleBarMaxWidth)) +
        INSTRUMENT_GAP
      : 0);
  /**
   * When the location marker has to be re-inserted to stay on top.
   *
   * MLRN adds an unpinned layer at the TOP of the style, in mount order — so a
   * layer that mounts later than the marker draws over it, and several here
   * mount late by nature: a track line appears when a recording starts, a
   * layer switch turns a whole group on, the pen arms mid-session. Without this,
   * the marker can end up under the track being recorded.
   *
   * Changing this key unmounts and re-adds the two top layers, which puts them
   * back on top of whatever just arrived. It is a string of everything BELOW
   * them that can mount or unmount; the anchored layers (basemap, topo band,
   * GeoPDFs, imports) cannot climb, so they are deliberately not in it.
   * Anything unpinned added to this map later belongs here too.
   */
  const topStackKey = [
    showTracks ? tracks.map((track) => track.id).join(",") : "",
    showRoutes,
    showPlaceRoutes,
    drawingRoute,
    measuring,
    // The draft's LINE layer is added and removed as the point count crosses
    // two, and a re-added layer lands on top of the stack. Re-inserting the
    // top stack when it changes keeps the vertex button above the line.
    (activeDraft?.points.length ?? 0) >= 2,
    navLineShape != null,
    focusPulse?.nonce ?? "",
  ].join("|");
  const controlsEdge = controlsOnLeft
    ? { left: CHROME_GAP, right: undefined }
    : { right: CHROME_GAP, left: undefined };
  const instrumentsEdge = controlsOnLeft
    ? { right: CHROME_GAP, left: undefined, alignItems: "flex-end" as const }
    : { left: CHROME_GAP, right: undefined, alignItems: "flex-start" as const };
  // Fixed rather than run to the button column: the tape is a glance-at
  // reference, not a ruler, and a strip that changes width with the phone
  // changes how many degrees a thumb-width represents. Only narrow screens
  // shrink it, and none that matter: a 320 dp window leaves 212 px here, the
  // widest the strip gets is 206 (compassStripWidth at the combined ceiling).
  const compassWidth = Math.min(scaleBarMaxWidth, compassStripWidth(fontScale));
  /**
   * The one sentence the map says about its own basemap, or null for silence.
   *
   * Silence is the common case and has to stay cheap to reach: online with a
   * working source, or offline standing on tiles you saved.
   */
  const noticeText: string | null = (() => {
    if (connectivity === "online") {
      return basemapResolved.every((r) => r.status !== "ok")
        ? t`This map is unavailable.`
        : null;
    }
    if (coverageHere.current) return null;
    return coverageHere.others.length > 0
      ? t`No saved version of this map here — switch to one you saved.`
      : t`No saved map here.`;
  })();

  const compassWarning = visibleCompassWarning({
    enabled: compassWarningsEnabled && headingWanted,
    interference: fieldInterference.warning,
    calibration: compassCalibration.warning,
    dismissed: dismissedWarnings,
  });
  // A ×, not a tap on the notice or a swipe: a swipe would fight panning the map.
  const dismissCompassWarningButton = (warning: CompassWarning) => (
    <IconButton
      icon="close"
      accessibilityLabel={t`Hide this warning`}
      color={theme.text}
      size={16}
      compact
      onPress={() => dismissWarning(warning)}
    />
  );
  const geoPdfNoticeText = misalignedGeoPdfNotice(
    readyGeoPdfImports,
    viewportBbox,
  );

  const attributionText = mapDataAttribution(basemapResolved, {
    contours: contoursResolved,
    slope: slopeResolved,
    land: landResolved,
    fire: fireResolved,
    coverage: coverageResolved,
    weather: weatherResolved,
    hillshade: hillshadeResolved,
  });

  const nswContoursStyle = useMemo(
    () => nswContourStyle(renderedBasemapId),
    [renderedBasemapId],
  );
  // The lines of the region the map shows are cut to its own spec.
  const contourSpec = contourSpecOf(terrainRegion);

  // The ground band, bottom to top: topo overlays, GeoPDFs, vector imports.
  // Listed by id and anchored layer-to-layer under the saved routes, NOT by
  // index: a layer switched on after the place pins mounted must still land
  // under them (layerOrder.ts).
  const overlayMounts = overlayRefs.map((ref) => ({
    ref,
    resolved: resolveMapSource(ref, ctx).filter((r) => r.status === "ok"),
  }));
  const geoPdfMounts = readyGeoPdfImports.map((geoPdf) => ({
    geoPdf,
    resolved: resolveMapSource(
      { kind: "geopdf-import", importId: geoPdf.id },
      ctx,
    ).filter((r) => r.status === "ok"),
  }));
  const terrainLayerIds: Record<TerrainLayerKey, string[]> = {
    contours: contoursResolved.flatMap((r) =>
      topoVectorLayerIds(
        `terrain-contours-${r.key}`,
        nswContoursStyle,
        contourSpec,
      ),
    ),
    slope: slopeResolved.map((r) => `terrain-slope-${r.key}`),
    land: landResolved.flatMap((r) => [
      `terrain-land-${r.key}`,
      ...LAND_EDGE_LINES.map((_, i) => `terrain-land-edge-${i}-${r.key}`),
    ]),
    fire: fireResolved.flatMap((r) => fireLayerIds(r.key)),
    coverage: coverageLayerIdList,
    weather: weatherDrawn
      ? [
          weatherFieldLayerId(weatherDrawn.source.key),
          ...(weatherArrows ? [WEATHER_ARROWS_ID] : []),
        ]
      : [],
    hillshade: hillshadeResolved.map((r) => `terrain-hillshade-${r.key}`),
  };
  // The Terrain group goes in the basemap's bands: under the vector map's roads
  // and labels, and over a raster, which sits below them all.
  const terrainBefore = Object.fromEntries(
    terrainBeforeIds(terrainLayerIds, terrainBandMarker),
  );
  const groundIds = [
    // Above the statewide contours, which belong to the basemap: a saved
    // contour clip is whole tiles and runs past the edge of the saved area.
    ...(offlineMask ? [OFFLINE_MASK_LAYER] : []),
    ...overlayMounts.flatMap(({ ref, resolved }) =>
      resolved.flatMap((r) => [`topo-layer-${r.key}`]),
    ),
    ...geoPdfMounts.flatMap(({ geoPdf, resolved }) =>
      resolved.map(() => `geopdf-layer-${geoPdf.id}`),
    ),
    ...visibleImports.flatMap((i) => [
      `import-fill-${i.id}`,
      `import-line-${i.id}`,
      `import-point-${i.id}`,
    ]),
  ];
  const groundBefore = {
    ...chainBeforeIds(groundIds, ROUTES_FLOOR),
    ...terrainBefore,
  };

  // Hold the map until the bundled glyph/sprite install settles (first launch:
  // one-time extraction, a second or two; after that: a marker check). Mounting
  // earlier would bake the remote glyph URLs into the style and force a full
  // style rebuild when the local ones arrive.
  if (!mapReady) {
    return <View style={styles.root} />;
  }

  return (
    <View
      style={styles.root}
      // Capture phase, so a touch is seen on its way DOWN to the map. It
      // returns false — declining the responder and leaving MapLibre's
      // gestures untouched — in every case except a two-finger gesture while
      // following, which it claims and drives itself (see handlePinchMove).
      // The double-tap detector reads the same stream and claims nothing — the
      // answer handed back is still `observeTouches`', so MapLibre keeps every
      // gesture it would otherwise have had.
      onStartShouldSetResponderCapture={(event) => {
        observeDoubleTap(event);
        return observeTouches(event, true);
      }}
      onMoveShouldSetResponderCapture={(event) => observeTouches(event, false)}
      onResponderMove={handlePinchMove}
      onResponderRelease={endPinch}
      onResponderTerminate={endPinch}
      // Nothing takes a pinch off us halfway through.
      onResponderTerminationRequest={() => false}
      onTouchStart={handleRootTouchStart}
    >
      <Map
        ref={mapRef}
        style={styles.map}
        mapStyle={shellStyle}
        attribution={false}
        logo={false}
        // The compass is the NATIVE ornament: it tracks the camera frame by
        // frame, fades itself out at north, and resets north on tap.
        // Bottom-left (position 2), above the JS instruments — it answers a
        // different question from the compass tape (which way the MAP faces, vs
        // which way the USER does), so both are on screen at once. The margin is
        // clearance measured from the instruments actually switched on (see
        // `ornamentMarginY`), so the ornament tracks the top of the stack.
        // MLRN 11 does have a native scale bar, but Android only puts it
        // top-left, so ours stays drawn in JS.
        // HIDDEN IN COURSE-UP: tapping it would snap the map to north against
        // the active heading steering it. In that mode the map's heading is the
        // user's heading, which the compass tape along the bottom already
        // reports, so the ornament is redundant.
        compass={followMode !== "course-up"}
        // Follows the instruments to whichever edge they are on (see
        // `instrumentsEdge`) — the position IS the margin in MLRN 11, which
        // takes corner insets rather than a corner index plus an x/y pair.
        compassPosition={
          controlsOnLeft
            ? { bottom: ornamentMarginY, right: CHROME_GAP }
            : { bottom: ornamentMarginY, left: CHROME_GAP }
        }
        // BOTH two-finger gestures are MapLibre's only when nothing is being
        // followed. While following, this screen drives scale and rotation
        // together from one start reference (see handlePinchMove), and leaving
        // either with MapLibre would put two drivers on the same two fingers —
        // where an incidental twist during a pinch could shake follow mode
        // loose. Pan stays MapLibre's throughout: a one-finger drag still pans
        // and stops follow mode.
        touchZoom={followMode === "off"}
        touchRotate={followMode === "off" && !northUpLocked}
        // PAN IS OFF FOR THE WHOLE OF FOLLOW MODE, not just during a pinch.
        //
        // MapLibre's move detector arms on the FIRST finger down and tracks the
        // focal point of whatever is touching; when a second finger lands, that
        // focal point jumps from the first finger to the midpoint of the two —
        // half the finger separation, in one frame — and MapLibre applies the
        // jump as a pan. `handlePinchMove` then writes the centre back to the
        // fix, and that pair IS the pan-then-snap a mistimed pinch showed.
        // Measured: 3-7 MapLibre camera reports per mistimed pinch against 0
        // for a clean one, which is the same split the eye sees.
        //
        // Taking the gesture away only for the pinch duration cannot work:
        // `twoFingerLock` is React state, so `dragPan` reaches the native view
        // 48-92 ms after the second finger lands, but the jump occurs in the
        // first frame. The detector must be disarmed before the gesture starts,
        // which means for as long as the map is following.
        //
        // The cost is that a one-finger drag no longer pans by itself while
        // following — `observeTouches` recognises it and drops follow, which
        // hands pan straight back. That costs a frame or two of deadband at the
        // start of a drag-to-stop-following, on the gesture least able to
        // notice it.
        dragPan={followMode === "off" && !twoFingerLock}
        touchPitch={!twoFingerLock}
        // The renderer's ceiling, not its target: MapLibre only draws when
        // something invalidates it, and this caps how often that may become a
        // frame. Uncapped it follows the display — 120 Hz on a modern phone —
        // so a pan costs twice what it needs to on a map of contour lines.
        preferredFramesPerSecond={MAP_MAX_FPS}
        onRegionIsChanging={handleRegionIsChanging}
        onRegionDidChange={handleRegionDidChange}
        onPress={handleMapOrArrowPress}
        onLongPress={handleMapLongPress}
      >
        <Camera ref={cameraRef} initialViewState={home} />
        {/* Locate-me sprite: one baked PNG per Settings → Map colour choice
            (see UserMarkerImages) — picked by iconImage, not recoloured at
            runtime. */}
        <UserMarkerImages />
        {/* Direction arrowhead for saved routes and the draft line. */}
        <RouteArrowImage />

        {/* Each basemap layer goes under its band's marker (BAND_MARKERS): a
            swapped basemap source would otherwise re-add its layers at the TOP
            of the stack, burying the place layers. */}
        {basemapResolved.map((resolved) =>
          resolved.status === "ok" ? (
            <ResolvedSource key={resolved.key} resolved={resolved}>
              {resolved.sourceType === "vector" ? (
                <ProtomapsLayers
                  flavor={PROTOMAPS_FLAVOR}
                  sourceID={sourceIdFor(resolved.key)}
                />
              ) : (
                <Layer
                  key={`basemap-layer-${resolved.key}`}
                  type="raster"
                  id={`basemap-layer-${resolved.key}`}
                  beforeId={BAND_MARKERS.land}
                />
              )}
            </ResolvedSource>
          ) : null,
        )}

        {/* The edge of what this phone actually holds. Above the basemap band
            and the statewide contours, and below everything else, so place pins, tracks and imports stay
            visible over the blanked ground. */}
        {offlineMask ? (
          <GeoJSONSource id="offline-mask" data={offlineMask}>
            <Layer
              key="offline-mask-fill"
              type="fill"
              id={OFFLINE_MASK_LAYER}
              beforeId={groundBefore[OFFLINE_MASK_LAYER]}
              style={{ fillColor: theme.page, fillOpacity: 1 }}
            />
          </GeoJSONSource>
        ) : null}

        {/* The Terrain group's shading and slope: MapLibre draws both from
            a terrarium DEM. The bands are a paint expression, so changing
            them on Logjam Web repaints this layer, no rebuild. */}
        {hillshadeResolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            <Layer
              key={`terrain-hillshade-${r.key}`}
              type="hillshade"
              id={`terrain-hillshade-${r.key}`}
              beforeId={groundBefore[`terrain-hillshade-${r.key}`]}
              minzoom={r.layerMinZoom ?? 0}
              maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
              paint={hillshadePaint}
            />
          </ResolvedSource>
        ))}
        {landArchive &&
          landResolved.map((r) => (
            <ResolvedSource key={r.key} resolved={r}>
              <Layer
                key={`terrain-land-${r.key}`}
                type="fill"
                id={`terrain-land-${r.key}`}
                source-layer={landArchive.sourceLayer}
                beforeId={groundBefore[`terrain-land-${r.key}`]}
                minzoom={Math.max(r.layerMinZoom ?? 0, LAND_EDGE_MINZOOM)}
                maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                // Unseen: it is what a tap reads, since a line has no inside.
                paint={{ "fill-opacity": 0 }}
              />
              {LAND_EDGE_LINES.map(({ width, offset, blur, opacity }, i) => (
                <Layer
                  key={`terrain-land-edge-${i}-${r.key}`}
                  type="line"
                  id={`terrain-land-edge-${i}-${r.key}`}
                  source-layer={landArchive.sourceLayer}
                  beforeId={groundBefore[`terrain-land-edge-${i}-${r.key}`]}
                  minzoom={Math.max(r.layerMinZoom ?? 0, LAND_EDGE_MINZOOM)}
                  maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                  paint={{
                    "line-color": landColor(landArchive) as LineColor,
                    "line-width": width,
                    "line-offset": offset,
                    "line-blur": blur,
                    "line-opacity": landEdgeOpacity(opacity) as LineOpacity,
                  }}
                />
              ))}
            </ResolvedSource>
          ))}
        {fireArchive &&
          firePaints &&
          fireResolved.map((r) => {
            const [fillId, edgeId] = fireLayerIds(r.key);
            return (
              <ResolvedSource key={r.key} resolved={r}>
                <Layer
                  key={fillId}
                  type="fill"
                  id={fillId}
                  source-layer={fireArchive.sourceLayer}
                  beforeId={groundBefore[fillId]}
                  minzoom={fireMinZoom(r.layerMinZoom)}
                  maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                  paint={firePaints.fill}
                />
                <Layer
                  key={edgeId}
                  type="line"
                  id={edgeId}
                  source-layer={fireArchive.sourceLayer}
                  beforeId={groundBefore[edgeId]}
                  minzoom={fireMinZoom(r.layerMinZoom)}
                  maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                  paint={firePaints.edge}
                />
              </ResolvedSource>
            );
          })}
        {coverageResolved.length > 0 ? (
          <Images images={COVERAGE_IMAGES} />
        ) : null}
        {coverageArchive &&
          coveragePaint &&
          coverageResolved.map((r) => {
            const id = coverageLayerId(r.key);
            return (
              <ResolvedSource key={r.key} resolved={r}>
                <Layer
                  key={id}
                  type="fill"
                  id={id}
                  source-layer={coverageArchive.sourceLayer}
                  filter={coverageFilterExpr}
                  beforeId={groundBefore[id]}
                  minzoom={coverageMinZoom(r.layerMinZoom)}
                  maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                  paint={coveragePaint}
                />
              </ResolvedSource>
            );
          })}
        {weatherDrawn ? (
          <WeatherLayers
            source={weatherDrawn.source}
            layer={weatherDrawn.layer}
            step={weatherDrawn.step}
            wind={weather.wind}
            arrows={weatherArrows}
            view={weatherView}
            beforeIds={groundBefore}
          />
        ) : null}
        {slopeResolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            <Layer
              key={`terrain-slope-${r.key}`}
              type="color-relief"
              id={`terrain-slope-${r.key}`}
              beforeId={groundBefore[`terrain-slope-${r.key}`]}
              minzoom={Math.max(r.layerMinZoom ?? 0, SLOPE_MIN_ZOOM)}
              maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
              paint={{
                "color-relief-opacity": zoomFadeIn(
                  SLOPE_MIN_ZOOM,
                ) as unknown as number,
                "color-relief-color": slopeReliefColor(
                  slopeBands,
                ) as ColorReliefColor,
              }}
            />
          </ResolvedSource>
        ))}

        {/* The statewide contours: a topo area's contour layers, on the
            statewide archive (or the clips saved from it). */}
        {contoursResolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            <TopoVectorOverlay
              idPrefix={`terrain-contours-${r.key}`}
              sourceID={sourceIdFor(r.key)}
              beforeIds={groundBefore}
              vectorStyle={nswContoursStyle}
              spec={contourSpec}
              minzoom={r.layerMinZoom ?? 0}
              maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
            />
          </ResolvedSource>
        ))}

        {/* Topo overlays: one translucent RasterLayer each. */}
        {overlayMounts.flatMap(({ ref, resolved }) =>
          resolved.map((r) => (
            <ResolvedSource key={r.key} resolved={r}>
              <Layer
                key={`topo-layer-${r.key}`}
                type="raster"
                id={`topo-layer-${r.key}`}
                beforeId={groundBefore[`topo-layer-${r.key}`]}
                style={{ rasterOpacity: 0.8 }}
              />
            </ResolvedSource>
          )),
        )}

        {/* GeoPDF imports: device-tiled MBTiles rendered through
            the resolver's local-artifact path — one translucent RasterLayer
            per ready import, above the overlay band. */}
        {geoPdfMounts.flatMap(({ geoPdf, resolved }) =>
          resolved.map((r) => (
            <ResolvedSource key={r.key} resolved={r}>
              <Layer
                key={`geopdf-layer-${geoPdf.id}`}
                type="raster"
                id={`geopdf-layer-${geoPdf.id}`}
                beforeId={groundBefore[`geopdf-layer-${geoPdf.id}`]}
                // Full opacity (1), not `geoPdf.opacity`: the layers sheet has
                // no opacity control, so reading the column would leave
                // imports with no way to adjust opacity. A future opacity
                // control re-wires this line and the default in
                // importPipeline together.
                style={{ rasterOpacity: 1 }}
              />
            </ResolvedSource>
          )),
        )}

        {/* Vector imports: device-local GeoJSON from user files,
            above the overlay band, below the place layers. Each
            import is one GeoJSONSource read straight off disk. */}
        {visibleImports.map((imported) => (
          <GeoJSONSource
            key={imported.id}
            id={`import-${imported.id}`}
            data={`file://${imported.path}`}
            onPress={(event) => handleImportPress(imported.id, event)}
          >
            <Layer
              key={`import-fill-${imported.id}`}
              type="fill"
              id={`import-fill-${imported.id}`}
              beforeId={groundBefore[`import-fill-${imported.id}`]}
              filter={["==", "$type", "Polygon"] as never}
              style={{
                fillColor: imported.color,
                fillOpacity: planOnMap ? PLAN_DIM * 0.2 : 0.2,
              }}
            />
            <Layer
              key={`import-line-${imported.id}`}
              type="line"
              id={`import-line-${imported.id}`}
              beforeId={groundBefore[`import-line-${imported.id}`]}
              filter={
                [
                  "any",
                  ["==", "$type", "LineString"],
                  ["==", "$type", "Polygon"],
                ] as never
              }
              style={{
                lineColor: imported.color,
                lineWidth: 3,
                lineOpacity: planOnMap ? PLAN_DIM : 0.9,
                lineJoin: "round",
                lineCap: "round",
              }}
            />
            <Layer
              key={`import-point-${imported.id}`}
              type="circle"
              id={`import-point-${imported.id}`}
              beforeId={groundBefore[`import-point-${imported.id}`]}
              filter={["==", "$type", "Point"] as never}
              style={{
                circleRadius: 5,
                circleColor: imported.color,
                circleStrokeColor: MAP_INK.ring,
                circleStrokeWidth: 1.5,
                circleOpacity: planOnMap ? PLAN_DIM : 1,
                circleStrokeOpacity: planOnMap ? PLAN_DIM : 1,
              }}
            />
          </GeoJSONSource>
        ))}

        {/* Every place route at once (layers sheet → Layers → Place routes).
            Mirror-backed, so it draws with no signal for any file this phone
            has fetched; mounted before the place pins so the pins stay on
            top of their own lines. */}
        {showPlaceRoutes ? (
          <PlaceRoutesLayer
            onStatus={setRoutesStatus}
            dim={planOnMap != null}
          />
        ) : null}

        {/* Saved routes, below the point markers — a route is ink on the map and
            a marker or place pin must stay above it (the draft layer below
            is exempt: while editing, the line you are working on is the thing
            that has to stay readable). Mounted before the tracks/markers and
            place pins for exactly that reason. Always mounted (RoutesLayer
            keeps an empty source rather than unmounting) so the 0↔1 route
            transition cannot re-add its layers to the top of the stack. */}
        <RoutesLayer
          routes={routesOnMap}
          hiddenRouteId={editingRouteId}
          // While a tool is collecting points every tap belongs to the tool —
          // opening an options sheet mid-draw would steal the point being
          // placed.
          onPressRoute={collectingPoints ? undefined : pressRoute}
        />

        {/* Recorded tracks: unpinned, mounted before the place
            sources so places draw on top. Markers are places now and draw with
            them — one pin layer, not two. */}
        <TrackMapLayers
          tracks={tracks}
          liveCoord={userCoord}
          showTracks={showTracks}
          dim={planOnMap != null}
          onTrackPress={handleTrackPress}
        />

        {/* Navigate-to-marker sight line: latest fix → target. */}
        {navLineShape ? (
          <GeoJSONSource id="nav-line" data={navLineShape}>
            <Layer
              key="nav-line-layer"
              type="line"
              id="nav-line-layer"
              beforeId={PIN_FLOOR}
              style={{
                lineColor: MARKER_COLORS[markerColorId],
                lineWidth: 2,
                lineOpacity: 0.8,
                lineDasharray: [2, 2],
              }}
            />
          </GeoJSONSource>
        ) : null}

        {showMgaGrid && viewportBbox ? (
          <GridLayer bbox={viewportBbox} zoom={camera.zoom} />
        ) : null}

        {gaugesShown && gaugeFile ? (
          <GaugesLayer
            file={gaugeFile}
            now={gaugesNow}
            onPress={handleGaugePress}
          />
        ) : null}

        {/* Place overlays: authed API GeoJSON — never baked into tiles
            (privacy rule). Shared under owned; one definition, also drawn by
            the place point-picker (PlacePinsLayer). */}
        <PlacePinsLayer
          ownedFc={pinsOwned}
          sharedFc={pinsShared}
          onPress={handlePlacePress}
        />

        {/* The route being drawn — solid. */}
        {drawingRoute ? (
          <RouteDraftLayer
            idPrefix="route-draft"
            color={draftColor ?? undefined}
            selectedIndex={selectedAnchor}
            onDragActiveChange={setAnchorDragging}
            draft={routeDraft.draft ?? emptyDraft}
            dotted={false}
            degreesPerDp={degreesPerDp(camera.zoom)}
            {...anchorHandlers(routeDraft)}
          />
        ) : null}

        {/* The measured line — dotted, and otherwise the same tool. */}
        {measuring ? (
          <RouteDraftLayer
            idPrefix="measure-draft"
            // `activeDraft` prefers the route draft, so a selection belongs to
            // measure only while route draw is off.
            selectedIndex={drawingRoute ? null : selectedAnchor}
            onDragActiveChange={setAnchorDragging}
            draft={measureDraft.draft ?? emptyDraft}
            dotted
            degreesPerDp={degreesPerDp(camera.zoom)}
            {...anchorHandlers(measureDraft)}
          />
        ) : null}

        {/* WHERE YOU ARE, AND WHERE YOU JUST POINTED — the two things that must
            never be drawn under anything else, re-inserted as a pair whenever
            the stack below them changes (see `topStackKey`). Order within the
            pair is the z-order: the marker, then the cursor over it. */}
        <Fragment key={topStackKey}>
          {/* Own location marker (expo-location watcher) — see
              UserLocationMarker above for why it is its own component. */}
          {dotWanted && userCoord ? (
            <UserLocationMarker
              coord={userCoord}
              markerColorId={markerColorId}
              quality={gpsQuality}
              lockUpright={followMode === "course-up"}
            />
          ) : null}

          {/* The spot the user tapped. Deliberately NOT a saved marker: a
              marker is a thing they created and kept, this is a cursor. A
              small ringed dot reads as "here is where you pointed" and
              disappears the moment the panel is dismissed. */}
          {tappedPointShape ? (
            <GeoJSONSource id="tapped-point" data={tappedPointShape}>
              <Layer
                key="tapped-point-dot"
                type="circle"
                id="tapped-point-dot"
                style={{
                  circleRadius: 5,
                  circleColor: theme.accent,
                  circleStrokeColor: MAP_INK.ring,
                  circleStrokeWidth: 2,
                }}
              />
            </GeoJSONSource>
          ) : null}

          {/* THE SELECTED POINT'S ONE VERB, beside the point rather than in the
              toolbar at the top of the screen — a button attached to the thing
              it acts on, where the thumb already is.

              A `Marker`, not a `ViewAnnotation`: on Android a ViewAnnotation is
              rasterised to a bitmap and drawn as a Symbol inside the GL layer
              stack, whose SymbolLayer is created ONCE at style-load at the
              bottom of the data layers — where route/track/import lines added
              afterwards would draw over the button. A Marker renders a real
              native view on the map projection, above the GL surface, staying
              above every line. It is not draggable, which is the one thing the
              anchor handles need and this button does not.

              `anchor` names the part of the BUTTON put on the coordinate, so
              sitting it to the LEFT of the point means anchoring its RIGHT edge
              there and pushing it back by the gap. */}
          {/* The searched location. A Marker is a native view over the GL
              surface, so over every pin layer; it takes no press (the map
              underneath gets the tap that clears it). Its tip is the point. */}
          {searchPin ? (
            <Marker
              key="search-pin"
              id="search-pin"
              lngLat={[searchPin.lon, searchPin.lat]}
              anchor="bottom"
            >
              {/* Logjam Web's drop (Map.tsx, `searchPin`): a filled teardrop
                  in the accent, white rim and centre. A square with one sharp
                  corner, turned to point down. */}
              <View pointerEvents="none" style={styles.searchPinBox}>
                <View style={styles.searchPin}>
                  <View style={styles.searchPinDot} />
                </View>
              </View>
            </Marker>
          ) : null}

          {selectedAnchorCoord && !anchorDragging ? (
            <Marker
              key="anchor-delete"
              id="anchor-delete"
              lngLat={selectedAnchorCoord}
              anchor={selectedAnchorSide === "left" ? "right" : "left"}
              offset={
                selectedAnchorSide === "left"
                  ? [-ANCHOR_DELETE_GAP_DP, 0]
                  : [ANCHOR_DELETE_GAP_DP, 0]
              }
              onPress={removeSelectedAnchor}
            >
              <View
                accessible
                accessibilityRole="button"
                accessibilityLabel={t`Remove this point`}
                style={styles.anchorDelete}
              >
                <Icon idea="delete" size={20} color={theme.onFill} />
              </View>
            </Marker>
          ) : null}
        </Fragment>

        {/* The extent a "show on map" sent us to, outlined for ~2.5 s. Mounted
            last so it is over the basemap band and everything above it; it owns
            its own animation clock, so nothing here re-renders with it. */}
        {focusPulse ? (
          <FocusPulse bbox={focusPulse.bbox} nonce={focusPulse.nonce} />
        ) : null}
      </Map>

      {/* Behind the status bar, whose clock and icons the system draws in the
          scheme's own ink: a veil in the page colour, so they read over any
          basemap. */}
      <View
        pointerEvents="none"
        style={[styles.statusScrim, { height: insets.top }]}
      />

      {/* Map banners: modes with a way out, in the top row beside the search
          pill (a search bar that expands covers the first). Any
          more stack under it, and the notice stack below moves down by them.
          Drawn before the search bar so it is underneath. */}
      {banners.length > 0 ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.bannerColumn,
            {
              top: insets.top + CHROME_GAP,
              ...mapBannerInsets(searchSide),
            },
          ]}
        >
          {banners}
        </View>
      ) : null}

      {/* Place search: collapsed button top-left, expands to a full-width bar.
          Hidden while a point-collecting tool is armed — search is not usable
          mid-draw, and its slot is where the tool's own toolbar goes, which is
          what keeps the HUD from eating a third of the map. */}
      {!collectingPoints ? (
        <MapSearchBar
          topInset={insets.top}
          // Opposite the action column, so it never sits over the buttons.
          side={searchSide}
          online={connectivity === "online"}
          savedItems={savedSearchItems}
          onSelectPlace={handleSelectPlace}
          onSearchPin={setSearchPin}
          view={viewportBbox}
          onSelectSaved={(item) => {
            if (item.gaugeId) {
              setShowGauges(true);
              setTappedPoint(null);
              setOptionsPlaceId(null);
              setGaugeNow(Date.now());
              setGaugeId(item.gaugeId);
            }
            item
              .resolveBbox()
              .then((bbox) => {
                // Nothing to fly to (a track whose points went with a wipe) is
                // not an error worth a toast — the row simply cannot answer.
                if (bbox) fitCameraToBbox(bbox);
              })
              .catch((err: unknown) => console.error(err));
          }}
        />
      ) : null}

      {/* Everything that talks to the user from the top of the map stacks in
          one column, so a second message can never land on top of the first. */}
      <ScrollView
        style={[
          styles.noticeStack,
          {
            top: noticeTop,
            // Ends where the action column starts, so a tall panel or a
            // second notice scrolls instead of running under its buttons.
            maxHeight:
              columnTop === null
                ? undefined
                : Math.max(0, columnTop - noticeTop - spacing(1)),
          },
        ]}
        contentContainerStyle={styles.noticeStackContent}
        keyboardShouldPersistTaps="handled"
        pointerEvents="box-none"
      >
        {/* The recording's numbers live behind the record button now, but this
            one line cannot: a recorder that is not saving points must say so
            without being asked. Everything else about a running recording is a
            tap away; this is the exception. */}
        {activeTrack && recordingWriteFailing ? (
          <Notice
            icon="warning"
            tone="critical"
          >{t`Points aren't being saved — finish the recording and check free space.`}</Notice>
        ) : null}

        {/* Where you are going, as a pair of figures. Second to the one notice
            that outranks it (data being lost), above every tool and status. */}
        {navTarget ? (
          <NavReadout
            name={navTarget.name}
            distanceM={navDistanceM}
            bearingDeg={navBearingDeg}
            quality={gpsQuality}
            fixAtMs={staleFixAtMs}
            active={sensorsActive}
            onStop={stopNavigating}
          />
        ) : null}

        {/* Developer builds only; draws nothing unless a sensor log is running. */}
        {activeTrack?.state === "recording" ? (
          <SensorMarkButton key={activeTrack.id} trackId={activeTrack.id} />
        ) : null}

        {/* Measure HUD — the same panel as route draw, minus Save. */}
        {measuring ? (
          <DraftToolPanel
            allowNetwork={!offlineOnly}
            tool="measure"
            points={measureDraft.points}
            anchorCount={measureDraft.anchors.length}
            canUndo={measureDraft.canUndo}
            atCap={measureDraft.atCap}
            editingName={null}
            saving={false}
            onUndo={measureDraft.undo}
            onClear={measureDraft.clear}
            snapMode={snapMode}
            onSnapModeChange={handleSnapModeChange}
            onDiscard={measureDraft.close}
          />
        ) : null}

        {/* Route draw HUD — only while the tool is armed. */}
        {drawingRoute ? (
          <DraftToolPanel
            allowNetwork={!offlineOnly}
            tool="route"
            points={routeDraft.points}
            anchorCount={routeDraft.anchors.length}
            canUndo={routeDraft.canUndo}
            atCap={routeDraft.atCap}
            editingName={
              editingRouteId
                ? (routes.data?.find((r) => r.id === editingRouteId)?.name ??
                  null)
                : null
            }
            saving={savingRoute}
            onUndo={routeDraft.undo}
            onClear={routeDraft.clear}
            snapMode={snapMode}
            onSnapModeChange={handleSnapModeChange}
            onSave={() => setNamingRoute(true)}
            onDiscard={() => handleCancelRouteDraw()}
            onReverse={routeDraft.reverse}
            color={draftColor}
            onColorChange={setDraftColor}
          />
        ) : null}

        {/* Offline/unavailable basemap notice (fail visibly, never silently).

            Three states, and which one shows is decided by what overlaps the
            VIEWPORT, not by what the resolver managed to resolve — see
            `coverageHere`. Online it can only mean the source itself is down.

            A plain banner, not a button: the layers sheet is one tap away, so a
            button shortcut on the banner would add clutter, risk wrapping onto
            a second line, and open unexpectedly when panning. */}
        {/* SAY THAT THE MODE IS ON, because everything it causes looks like a
            fault otherwise: the "No saved map here." notice below appears on a
            phone with full bars, and elevation stops answering outside saved areas.
            Sits above that notice so the cause is read before the consequence.

            Deliberately worded as SIMULATING: the phone is not offline, we are
            pretending, and the user is the one who asked us to. */}

        {offlineOnly ? (
          <Notice icon="offline">{t`Using only saved maps`}</Notice>
        ) : null}

        {connectivity === "offline" ? (
          <Notice icon="offline">{t`Offline`}</Notice>
        ) : null}

        {noticeText ? <Notice icon="offline">{noticeText}</Notice> : null}

        {/* A GeoPDF whose control points disagree is drawn off the ground it
            shows, so the dot over it is read wrong. Said while one is on
            screen, the same viewport test as the offline notice. */}
        {geoPdfNoticeText ? (
          <Notice icon="warning" tone="warning">
            {geoPdfNoticeText}
          </Notice>
        ) : null}

        {/* The compass is confidently wrong and nothing else on screen would
            say so — every app on the phone reads the same miscalibrated
            magnetometer, so "the other map app agrees" is not reassurance. The
            arrow, the tape and course-up are all as wrong as each other, which
            is why this sits with the map's own notices rather than next to any
            one of them. Clears itself on the next probe that reads clean; the ×
            hides it until Logjam GPS next starts. */}
        {compassWarning === "interference" ? (
          <Notice
            icon="warning"
            tone="warning"
            action={dismissCompassWarningButton("interference")}
          >{t`Magnetic interference — move the phone away from metal`}</Notice>
        ) : compassWarning === "calibration" ? (
          <Notice
            icon="warning"
            tone="warning"
            action={dismissCompassWarningButton("calibration")}
          >{t`Compass needs calibrating — wave the phone in a figure 8`}</Notice>
        ) : null}

        {/* Error surfaces: background failures, non-blocking. */}
        {places.error ? (
          <Notice icon="warning" tone="warning">
            {places.error}
          </Notice>
        ) : null}

        {/* A download keeps running while the user walks around the map, so it
            reports here rather than only from the Saved tab.

            Counts finished MAPS, not a percentage: the queue runs one job per
            basemap in sequence, so a percentage would cross 100 % and restart
            at zero per chosen map. "2 of 4" only ever goes up. Uses the same
            banner as other map notices. */}
        {downloadProgress ? (
          <Notice icon="saveOffline">{downloadProgress}</Notice>
        ) : null}

        {/* The forecast layer on the map: what it shows, how old it is, and
            for a stepped layer a scrubber over the hours. */}
        {weatherOn ? (
          <WeatherBar
            model={weatherBar}
            active={sensorsActive}
            onStep={(step) =>
              weather.file && setWeatherPick({ path: weather.file.path, step })
            }
            onRetry={weather.retry}
            onDismiss={() => chooseTerrainLayer("weather", false)}
            onChooseLayer={() => layersOpen.set(true, "weather")}
            onLayerChange={(layer) => chooseOverlayChoice("weather", layer)}
          />
        ) : null}
      </ScrollView>

      {/* One column of actions on one edge; the OTHER edge belongs to the map's
          own instruments (native compass + compass tape + scale bar). Which is
          which is the user's (Settings → Map): the two swap as a pair, because
          the point of the setting is which side the thumb reaches, and leaving
          the instruments put would only move the buttons on top of them. */}
      <View
        style={[styles.controls, controlsEdge]}
        onLayout={(e) => setColumnTop(e.nativeEvent.layout.y)}
      >
        {/* THE TOOL GROUP IS AT THE TOP OF THE COLUMN, and that is a layout
            constraint rather than a preference. Its tray opens SIDEWAYS, across
            the map towards the opposite edge — which is where the instruments
            live. Placed lower, the tray would collide with the speed/elevation
            chip; from the top it clears the whole stack. It is also the
            least-reached button of the five, so the three that are reached
            (layers, locate, record) keep the thumb end of the column. */}
        <View onTouchStart={markToolsTouch}>
          <MapToolGroup
            open={toolsOpen}
            activeTool={measuring ? "measure" : drawingRoute ? "route" : null}
            onToggleOpen={() => setToolsOpen((open) => !open)}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Choose layers`}
          style={styles.controlButton}
          onPress={() => layersOpen.set(true)}
        >
          <Icon idea="layers" size={FAB_ICON} color={theme.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={LOCATE_LABEL[followMode]}
          style={[
            styles.controlButton,
            followMode !== "off" && styles.controlActive,
          ]}
          onPress={handleLocateMe}
        >
          {/* Three states, three glyphs: a crosshair you are not following, a
              crosshair locked on you, a compass rose when the map itself turns
              to face where you are looking. Colour alone would not distinguish
              which active mode is on. */}
          <Icon
            idea={LOCATE_ICON[followMode]}
            size={FAB_ICON}
            color={followMode !== "off" ? theme.onFill : theme.text}
          />
        </Pressable>
        {/* An idle Record is out of the way while a tool collects points: a
            stray map tap must not start a recording. A running one stays. */}
        {collectingPoints && !(activeTrack && activeTrack.state !== "done")
          ? null
          : recordButton}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Map data attribution`}
          style={styles.miniButton}
          hitSlop={slopTo(MINI_FAB_SIZE)}
          onPress={() => setAttributionOpen(true)}
        >
          <Icon idea="info" size={MINI_FAB_ICON} color={theme.text} />
        </Pressable>
      </View>
      {columnTop !== null ? (
        <MapToolTray
          open={toolsOpen}
          activeTool={measuring ? "measure" : drawingRoute ? "route" : null}
          side={controlsOnLeft ? "left" : "right"}
          top={columnTop}
          onPickTool={handlePickTool}
          onTouchStart={markToolsTouch}
        />
      ) : null}

      {/* The map's own instruments, stacked along the bottom edge opposite the
          buttons: which way the user is facing, then how far things are. */}
      <View style={[styles.instruments, instrumentsEdge]} pointerEvents="none">
        {/* Above the compass and the scale bar: the stack reads bottom-up from
            "how far" through "which way" to "how fast and how high", and the
            two that were here first must not move when this one is switched
            on. It subscribes to its own value — a fix must not re-render this
            screen (ADR 0010). */}
        {speedElevationEnabled ? (
          <SpeedElevationChip
            active={sensorsActive}
            maxWidth={scaleBarMaxWidth}
            onHeight={setChipMeasured}
          />
        ) : null}
        <LiveCompassStrip
          enabled={compassEnabled}
          width={compassWidth}
          reference={northReference}
        />
        {scaleBarEnabled ? (
          <ScaleBar
            ref={scaleBarRef}
            latitude={camera.latitude}
            zoom={camera.zoom}
            maxWidth={scaleBarMaxWidth}
          />
        ) : null}
      </View>

      {/* Attribution is required by the providers and lives behind the (i)
          button to preserve map space. */}
      <BottomSheet
        visible={namingRoute}
        onClose={() => setNamingRoute(false)}
        title={t`Name this route`}
      >
        <RouteNameForm
          initialName={
            editingRouteId
              ? (routes.data?.find((r) => r.id === editingRouteId)?.name ?? "")
              : ""
          }
          saving={savingRoute}
          onSubmit={(name) => void handleSaveRoute(name)}
        />
      </BottomSheet>

      <BottomSheet
        visible={attributionOpen}
        onClose={() => setAttributionOpen(false)}
        title={t`Map data`}
      >
        <Text style={styles.attributionText}>
          {attributionText.length > 0
            ? attributionText
            : t`No attribution reported for the active map.`}
        </Text>
        {/* The layer picker ships a sample tile of every basemap, including the
            ones that aren't currently drawn — their licences permit that with
            credit, so the credit lives here rather than nowhere. */}
        <Text style={styles.attributionText}>{BASEMAP_THUMB_CREDIT}</Text>
        {/* The LiDAR-derived overlays on screen, credited with the same lines
            Logjam Web's attribution control shows (shared/geoPdfBaseLayers). */}
        {topoOverlayCredits(overlayRefs).map((line) => (
          <Text key={line} style={styles.attributionText}>
            {line}
          </Text>
        ))}
        {/* Elevation is derived from a DIFFERENT source than whatever basemap
            is drawn — every height in Logjam GPS (point readout, route profile,
            gain/loss) comes from it, online or off, so its credit is
            unconditional rather than tied to the active layer. */}
        {demCredits().map((line) => (
          <Text key={line} style={styles.attributionText}>
            {line}
          </Text>
        ))}
      </BottomSheet>

      <GaugeSheet
        gauge={openGauge ?? null}
        attribution={gaugeFile?.attribution ?? ""}
        generatedAt={gaugeFile?.generatedAt ?? ""}
        units={gaugeFile?.units ?? GAUGE_UNITS_DEFAULT}
        now={gaugeNow}
        onClose={() => setGaugeId(null)}
      />

      {/* Tap: "what's there?" — the question that comes before the long
          press's "something goes here". */}
      <MapPointSheet
        allowNetwork={!offlineOnly}
        point={tappedPoint}
        fix={tappedFix}
        land={tappedLand}
        fire={tappedFire}
        coverage={tappedCoverage}
        weatherPoint={weatherPoint}
        userCoord={userCoord}
        onClose={() => setTappedPoint(null)}
        onClosed={openParkedPlaceForm}
        run={verbRun(() => setTappedPoint(null))}
        onInfo={(text) => notify(text, "done")}
        savedHereOnly={savedHereOnly}
      />

      {/* Press-and-hold: a marker is a scratch mark, a canyon is a record —
          both are places, and the type is the difference.
          The place form can't open from here directly — a second Modal over the
          first doesn't hold focus — so the point is parked and picked up in
          `onClosed`. */}
      <MapHoldSheet
        point={longPressPoint}
        savedHereOnly={savedHereOnly}
        onClose={() => setLongPressPoint(null)}
        onClosed={openParkedPlaceForm}
        run={verbRun(() => setLongPressPoint(null))}
      />

      {/* ONE form for both modes (DESIGN.md): a long-press drops a new
          place here, and "Edit place" in the pin's options sheet reopens the
          same fields on an existing one. The two states are mutually exclusive
          — each entry point clears the other. */}
      <PlaceEditSheet
        visible={
          addPlaceAt !== null || editingPlace !== null || namingPlace !== null
        }
        place={editingPlace ?? namingPlace}
        focusName={namingPlace !== null && editingPlace === null}
        initialCoords={addPlaceAt}
        onClose={() => {
          setAddPlaceAt(null);
          setEditingPlace(null);
          setNamingPlaceId(null);
        }}
        onSaved={(text) => notify(text, "done")}
      />

      {/* One place's verbs, from the pin the user tapped — the same sheet the
          Places list opens, minus its "Show on map" row. */}
      <PlaceOptionsSheet
        place={optionsPlace}
        surface="pin"
        visible={optionsPlace !== null}
        onClose={() => setOptionsPlaceId(null)}
        onOpenPlace={(place) => onOpenPlace(place.id, place.name)}
        onLogTrip={(place) => {
          setAddPlaceAt(null);
          setLoggingPlace(place);
        }}
        onEdit={(place) => {
          setAddPlaceAt(null);
          setEditingPlace(place);
        }}
        onInfo={(text) => notify(text, "done")}
        onError={(text) => notify(text, "error")}
      />

      {/* Logging from a pin: the same trip form the Places list opens, with
          this place already linked. */}
      <TripEditSheet
        online={connectivity === "online"}
        visible={loggingPlace !== null}
        places={places.data ?? []}
        initialPlaces={
          loggingPlace
            ? [{ id: loggingPlace.id, name: loggingPlace.name }]
            : undefined
        }
        existingTypes={tripTypes}
        onClose={() => setLoggingPlace(null)}
        onSaved={(text) => notify(text, "done")}
      />

      <PlanPlaceSheet
        planId={planOnMap?.id ?? ""}
        place={
          planOnMap?.places.find((place) => place.id === planPlaceId) ?? null
        }
        online={connectivity === "online"}
        onClose={() => setPlanPlaceId(null)}
        onInfo={(text, tone) => notify(text, tone ?? "done")}
      />
      {/* Tapping a route line opens its VERBS; the stats are a sub-mode one tap
          in (DESIGN.md). No "Show on map" row here — the user is looking at
          the line they just tapped. */}
      <RouteOptionsSheet
        route={optionsRoute}
        visible={optionsRoute !== null}
        onClose={() => setOptionsRouteId(null)}
        allowNetwork={!offlineOnly}
        onEdit={() => {
          const target = optionsRoute;
          setOptionsRouteId(null);
          if (target) openRouteForEditing(target);
        }}
        onOpenPlace={onOpenPlace}
        onInfo={(text) => notify(text, "done")}
        onError={(text) => notify(text, "error")}
      />

      {/* One recorded track's verbs — the same list Saved offers, from the
          line the user actually tapped. */}
      {/* The live recording's numbers and verbs. It renders nothing at all
          without an active track, so finishing from inside it takes the sheet
          with it — the alert has already confirmed, and there is nothing left
          to slide away from. */}
      <RecordingSheet
        activeTrack={activeTrack ?? null}
        visible={recordingSheetOpen && activeTrack != null}
        onClose={() => setRecordingSheetOpen(false)}
        allowNetwork={!offlineOnly}
      />

      {/* A finished track's verbs, from the line the user tapped. Its stats are
          a sub-mode one tap in, and there is no "Show on map" row — the line is
          already on screen. */}
      <TrackOptionsSheet
        track={tracks.find((track) => track.id === optionsTrackId) ?? null}
        visible={optionsTrackId !== null}
        passes={optionsTrackPasses}
        onClose={() => setOptionsTrackId(null)}
        allowNetwork={!offlineOnly}
        onContinueRecording={(track) => void handleContinueRecording(track)}
        onLogTrip={setLoggingTrack}
        onInfo={(text) => notify(text, "done")}
        onError={(text) => notify(text, "error")}
      />

      <LogTripFromTrackSheet
        track={loggingTrack}
        onClose={() => setLoggingTrack(null)}
        onSaved={(text) => notify(text, "done")}
      />

      {/* An imported file's verbs, from the features the user tapped. Same
          sheet Saved's ⋯ opens, minus its "Show on map" row. */}
      <ImportOptionsSheet
        imported={imports.find((row) => row.id === optionsImportId) ?? null}
        visible={optionsImportId !== null}
        onClose={() => setOptionsImportId(null)}
        allowNetwork={!offlineOnly}
        onInfo={(text) => notify(text, "done")}
        onError={(text) => notify(text, "error")}
      />

      <Toast message={toast} onDismissed={() => setToast(null)} />

      <MapLayersSheetHost
        open={layersOpen}
        onOpened={probeBasemaps}
        connectivity={connectivity}
        region={terrainRegion}
        basemapId={basemapId}
        onBasemapChange={chooseBasemap}
        view={basemapView}
        downBasemaps={downBasemaps}
        terrainLayers={terrainLayers}
        onTerrainLayerChange={chooseTerrainLayer}
        choices={{ coverage: coverageCarrier, weather: weatherLayerKey }}
        onChoiceChange={chooseOverlayChoice}
        weatherKept={keptWeather !== null}
        weatherTotals={
          weather.file ? weatherTotalsNow(weather.file, weather.now) : null
        }
        artifacts={artifacts}
        hasVegetation={mergedOverlays.jobs.some((job) =>
          job.layers.some((layer) => layer.name === "vegetation"),
        )}
        layers={layerToggles}
        offlineOnly={offlineOnly}
        onOfflineOnlyChange={setOfflineOnly}
        onSaveArea={() => {
          layersOpen.set(false);
          onSaveMapsOffline?.({
            basemapId,
            center: [camera.longitude, camera.latitude],
            zoom: camera.zoom,
          });
        }}
        onOpenSaved={(category) => {
          layersOpen.set(false);
          onOpenSaved?.(category);
        }}
        onImportFile={() => {
          layersOpen.set(false);
          onImportFile?.();
        }}
      />
    </View>
  );
}

/**
 * Name-the-route form, rendered INSIDE the sheet rather than as its own modal —
 * same reasoning as SavedScreen's RenameForm: the sheet is already open and
 * focused, so the keyboard rises with the form instead of shoving a settled
 * sheet upward a beat later.
 */
function RouteNameForm({
  initialName,
  saving,
  onSubmit,
}: {
  initialName: string;
  saving: boolean;
  onSubmit: (name: string) => void;
}) {
  const styles = useStyles();

  const [draft, setDraft] = useState(initialName);
  // Empty-name requirement shows on SUBMIT, not while typing (shared/DESIGN.md §11);
  // clears as soon as the field is edited.
  const [showEmptyError, setShowEmptyError] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    // autoFocus runs before the field is attached and is unreliable here.
    // The form lives inside a Modal that slides in, and a focus attempt landed
    // mid-animation is dropped silently before its window is attached. Retries
    // focus until the field reports focus, then stops.
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (inputRef.current?.isFocused() || attempts > 12) {
        clearInterval(timer);
        return;
      }
      inputRef.current?.focus();
    }, 120);
    return () => clearInterval(timer);
  }, []);

  const trimmed = draft.trim();
  const tooLong = trimmed.length > ROUTE_NAME_MAX_LENGTH;
  const commit = () => {
    if (saving) return;
    if (!trimmed || tooLong) {
      setShowEmptyError(true);
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <View style={styles.nameForm}>
      <TextField
        label={t`Route name`}
        value={draft}
        onChangeText={(text) => {
          setDraft(text);
          setShowEmptyError(false);
        }}
        inputRef={inputRef}
        returnKeyType="done"
        onSubmitEditing={commit}
        error={
          tooLong
            ? t`Names can be at most ${ROUTE_NAME_MAX_LENGTH} characters.`
            : showEmptyError && !trimmed
              ? t`A route needs a name.`
              : undefined
        }
      />
      <Button
        label={saving ? t`Saving…` : t`Save`}
        icon="done"
        disabled={saving}
        disabledReason={t`Saving…`}
        onPress={commit}
      />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  // The search pin's tip lands on the Marker's bottom anchor: a 24 px square
  // turned 45° reaches 12√2 ≈ 17 px below its centre, the box's half height.
  searchPinBox: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  searchPin: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderBottomRightRadius: 0,
    transform: [{ rotate: "45deg" }],
    backgroundColor: theme.accent,
    borderWidth: 2,
    borderColor: MAP_INK.ring,
    alignItems: "center",
    justifyContent: "center",
  },
  searchPinDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: MAP_INK.ring,
  },
  // The selected point's delete button: circular, warning-coloured, and the
  // full touch target (it is a Marker child, so it cannot take a hitSlop). Solid
  // rather than translucent — it sits over the map, which can be any colour
  // under it.
  anchorDelete: {
    width: touchTargetMin,
    height: touchTargetMin,
    borderRadius: touchTargetMin / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.warning,
    borderWidth: 2,
    borderColor: theme.page,
  },
  // Separates the field and its Save button so they do not read as one control.
  nameForm: { gap: spacing(2) },
  root: { flex: 1, backgroundColor: theme.page },
  map: { flex: 1 },
  noticeStack: {
    position: "absolute",
    left: spacing(2),
    right: spacing(2),
  },
  noticeStackContent: { gap: spacing(1) },
  controls: {
    position: "absolute",
    right: CHROME_GAP,
    bottom: CHROME_BOTTOM,
    gap: spacing(1),
    alignItems: "center",
  },
  statusScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: theme.page,
    opacity: opacity.pressed,
  },
  bannerColumn: { position: "absolute", gap: spacing(1) },
  controlButton: {
    width: FAB_SIZE,
    height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    alignItems: "center",
    justifyContent: "center",
  },
  miniButton: {
    width: MINI_FAB_SIZE,
    height: MINI_FAB_SIZE,
    borderRadius: MINI_FAB_SIZE / 2,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    alignItems: "center",
    justifyContent: "center",
  },
  controlActive: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  instruments: {
    position: "absolute",
    left: CHROME_GAP,
    bottom: spacing(1),
    alignItems: "flex-start",
    gap: INSTRUMENT_GAP,
  },
  attributionText: { ...muted(theme, textRole.detail) },
}));
