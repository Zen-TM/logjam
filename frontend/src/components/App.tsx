import {
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { CurrentUserIdContext } from "../CurrentUserIdContext";
import { useIsMobile } from "../useIsMobile";
import { useBackLayer } from "../ui/backLayers";
import { useLeaveGuard } from "../ui/leaveGuard";
import NavRail from "./sidebar/NavRail";
import MorePanel from "./sidebar/panels/MorePanel";
import { plansForMore } from "./sidebar/navItems";
import SidebarPanel from "./sidebar/SidebarPanel";
import {
  ShowOnMapContext,
  RouteFileContext,
  type ShowOnMapTarget,
} from "./sidebar/showOnMap";
import { useRouteFileOnMap } from "./media/useRouteFileOnMap";
import {
  backLabelOf,
  stackAfterOpen,
  litTab,
  isDetailPanel,
  isPlanUnder,
  unstackForDesk,
  type PageSnapshot,
  type PageStack,
} from "./sidebar/pageStack";
import Map, { type SnapMode } from "./map/Map";
import {
  baseLayersFor,
  basemapPicked,
  viewForBasemaps,
} from "./map/baseLayers";
import { useRouteDraft } from "./routes/useRouteDraft";
import SignIn from "./SignIn";
import BrandMark from "./brand/BrandMark";
import TopoDialog from "./dialogs/TopoDialog";
import type {
  TopoJob,
  GeoJsonPolygonal,
  DownloadUrl,
} from "./dialogs/TopoDialog";
import { routeMadeTopoJob } from "./dialogs/topoUpload";
import GeoPdfDialog from "./dialogs/GeoPdfDialog";
import PlaceDialog from "./dialogs/PlaceDialog";
import UnifiedImportDialog from "./dialogs/UnifiedImportDialog";
import { useWayImport } from "./sidebar/panels/useWayImport";
import OnboardingChoiceDialog from "./dialogs/OnboardingChoiceDialog";
import SelectedPlacesDialog from "./dialogs/SelectedPlacesDialog";
import classes from "./App.module.css";
import type { TBbox } from "./map/Map";
import { pressClosedGauge, terrainKeyOf } from "./map/layerOrder";
import { terrainDrawn } from "./map/terrainDrawn";
import { terrainEntries } from "./map/terrainEntries";
import { useLidarBlocks } from "../useLidarBlocks";
import { nextViewRegion, startingView } from "./map/viewRegion";
import { setRoutedAreas } from "./map/terrainRouter";
import { useBootDefinitions } from "../useBootDefinitions";
import { useCompletedTopoJobs } from "../useCompletedTopoJobs";
import { createPlaceHighlight } from "./map/placeHighlight";
import type { TFilters, TPlace, TPlaceType, TTripLog } from "../placeUtils";
import type { Region, ScopedCustomFieldDef } from "@logjam/shared";
import {
  isDraftPanel,
  PANEL_TITLES,
  type LogsView,
  type PanelId,
} from "./sidebar/panels";
import {
  usePlaces,
  usePlaceTracks,
  useStandaloneFiles,
  useStandaloneTracks,
  useRoutes,
  type TRoute,
  createRoute,
  updateRoute,
  useSharedPlaces,
  useFriends,
  useNotifications,
  useTripLogs,
  useCurrentUser,
  useTopoExports,
  fetchCurrentUser,
  passesFilters,
  hasActiveFilters,
  emptyFilters,
  reconcileCustomFilters,
  apiFetch,
  getRoutes,
  getTopoExport,
  getPlaceDetail,
} from "../placeUtils";
import {
  drawExitPanel,
  drawTarget,
  fillWaySlot,
  placeIsGone,
  planDrawnSave,
  type SlotIncumbent,
} from "./dialogs/addWayModel";
import { useConfirm } from "./sidebar/panels/useConfirm";
import LayersPopover, { type LayersStart } from "./map/LayersPopover";
import WeatherBar from "./map/WeatherBar";
import { useWeatherMap } from "./map/useWeatherMap";
import { useOnline } from "./weather/useWeather";
import { findRouteById } from "./sidebar/panels/inboxModel";
import type { MapToolActions } from "./map/mapToolList";
import type { MapKind } from "./sidebar/panels/PlacesPanel";
import {
  Button,
  IconButton,
  isDismissingPress,
  MapButton,
  Notice,
} from "../ui";
import { KEYS_OF_ITS_OWN } from "../ui/useEscape";
import {
  accountWriteSettled,
  consentGate,
  currentConsentVersionOf,
  shellState,
} from "../consent";
import ConsentGate from "./ConsentGate";
import RegionStep from "./RegionStep";
import { RouteDrawPanel } from "./routes/RouteDrawPanel";
import { MeasurePanel } from "./map/MeasurePanel";
import RouteNameDialog from "./dialogs/RouteNameDialog";
import WayDetailPanel from "./sidebar/panels/WayDetailPanel";
import TripLogDialog, {
  type TripLogPrefill,
  type TripLogTrack,
} from "./dialogs/TripLogDialog";
import { seedBaseLayer } from "./dialogs/geoPdfBaseLayer";
import { mapLayerFor } from "./dialogs/geoPdfFraming";
import { footprintBounds } from "./map/topoFootprint";
import {
  armBox,
  boxFor,
  boxPickDimsUI,
  endBox,
  isPicking,
  NO_BOX_PICK,
  type BoxPick,
} from "./map/boxPick";
import {
  boundsOfPoints,
  buildWays,
  wayFromRoute,
  liveWay,
  type WayItem,
} from "./sidebar/panels/waysModel";
import { createRouteHoverChannel } from "./map/routeHover";
import { placesBounds } from "./sidebar/panels/placesModel";
import { wayVerbEntries, type WayVerbId } from "./sidebar/panels/wayActions";
import {
  placeVerbEntries,
  type WebPlaceVerbId,
} from "./sidebar/panels/placeVerbMenu";
import FriendInviteDialog from "./dialogs/FriendInviteDialog";
import PlansPanel from "./plans/PlansPanel";
import PlanDetailPanel from "./plans/PlanDetailPanel";
import PlanTripLogPlacesDialog from "./plans/PlanTripLogPlacesDialog";
import PlanInvitedPage from "./plans/PlanInvitedPage";
import PlanInviteLinkDialog from "./plans/PlanInviteLinkDialog";
import { planBounds, planPressed, type PlanViewed } from "./plans/plansModel";
import { addPlanItem, usePlan, usePlans } from "../plansApi";
import ConfirmDialog from "./dialogs/ConfirmDialog";
import {
  abandonConfirm,
  TOPO_OVERLAY_SOURCE,
  GEOPDF_OVERLAY_ATTRIBUTION,
  pickNextTrackColor,
  ADD_WAY,
  wayFailureMessage,
  WayRemovalError,
  TERRAIN_LAYER_DEFAULTS,
  withLidarBlocks,
  TERRAIN_LAYER_KEYS,
  normalizeTerrainLayers,
  normalizeCarrier,
  carriersOf,
  layerIn,
  WEATHER_LAYER_DEFAULT,
  weatherLayer,
  weatherTotalsNow,
  type TerrainSwitchKey,
  MAP_OVERLAY_DEFAULTS,
  canyonOffersFor,
  opensPreview,
  TRIP_PLAN_PAGE,
  tripPlansBadgeCount,
  tripPlanTripLogPrefill,
  tripPlanNextOuting,
  tripPlanUnloggedPlaces,
  type TripPlanTripLogPrefill,
  type TripPlanView,
  type TripPlanPageView,
  accountRegion,
  sharpenOfferFor,
  sharpenOfferForJob,
  sharpenUnavailable,
  type SharpenOffer,
  gaugeFeedOf,
  type LonLatBox,
  t,
  withLivePlaceNames,
} from "@logjam/shared";
import type {
  MapPointCoord,
  OverlaySource,
  PlannedPlace,
} from "@logjam/shared";
import { useAuth, signOut } from "../useAuth";
import { useStoredState } from "../useStoredState";
import { applyDisplayUnits } from "../displayUnits";
import { useSlopeBands } from "../slopeBandsPreference";
import { useRecordLanguage } from "../languageSetting";
import { useThemePreferences } from "../themePreferences";
import { useToast } from "./feedback/ToastProvider";
import { useWayFileVerbs } from "./sidebar/panels/downloadWayFile";
import { useToastOnce } from "./feedback/useToastOnce";
import { useBasemapFallback } from "./map/useBasemapFallback";
import { messageFromError } from "../errors/messageFromError";
import { triggerDownload } from "../download";
import {
  TERRAIN_UNAVAILABLE_MESSAGE,
  VEGETATION_UNAVAILABLE_MESSAGE,
} from "./terrainUnavailable";

/** What a phone's press on the map opened (`PinSheet`) and where on the map it
 *  was: the pin, or the spot on the line. */
type Press =
  | { kind: "place"; id: string; at: [number, number] }
  | { kind: "way"; way: WayItem; at: [number, number] };

const pressKey = (press: Press) =>
  press.kind === "place" ? `place:${press.id}` : `way:${press.way.key}`;

function App() {
  const toast = useToast();
  // Session-scoped, like the search box beside it: every member of TFilters
  // hides places, and a filter the user set last month greets them as "my
  // places are missing" rather than as a favour. Sort order is the
  // counter-example and stays in localStorage: it reorders, it never hides.
  // Survives the panel's unmount-on-close without surviving the week.
  const [storedFilters, setFilters] = useStoredState<TFilters>(
    "logjam.filters",
    emptyFilters,
    sessionStorage,
  );
  // Declared here (not with the other field-def state below) because the filters
  // memo needs it to prune custom filters whose definition no longer exists.
  // SCOPED: each definition carries the place types it appears on, because a
  // form built without that renders a canyon's grades on a campsite. Read from
  // the row-grain endpoint rather than the /users/me projection, which is the
  // plain shape kept for legacy readers.
  const [placeCustomFieldDefs, setPlaceCustomFieldDefs] = useState<
    ScopedCustomFieldDef[]
  >([]);
  // Backfill defaults for any filter keys missing from older persisted state, so
  // new fields (ownership, ropewiki, date ranges, custom) never read as undefined,
  // then drop custom-field filters orphaned by a since-deleted definition.
  const filters = useMemo<TFilters>(
    () =>
      reconcileCustomFilters(
        { ...emptyFilters, ...storedFilters },
        placeCustomFieldDefs,
      ),
    [storedFilters, placeCustomFieldDefs],
  );
  // A point pressed on the map, until its place's page has gone to it.
  const [pointFocus, setPointFocus] = useState<{
    placeId: string;
    pointId: string;
  } | null>(null);
  const clearPointFocus = useCallback(() => setPointFocus(null), []);
  const [openFiltersRequested, setOpenFiltersRequested] = useState(false);
  const consumeOpenFilters = useCallback(
    () => setOpenFiltersRequested(false),
    [],
  );
  const [selectedPlaceID, setSelectedPlaceIDRaw] = useState<string | null>(
    null,
  );
  // The trip whose page is open. A trip is READ on a page like a place and a
  // way (DESIGN.md), so it needs the same one piece of state.
  const [selectedTripLogId, setSelectedTripLogIdRaw] = useState<string | null>(
    null,
  );
  const [activePanel, setActivePanelRaw] = useState<PanelId | null>(null);
  // The panel is a landmark to skip to only beside the map: a phone's page
  // fills the screen, and is left by the tab bar.
  const isNarrow = useIsMobile();
  // A flow that needs the map (a pick, a frame, a box) clears the page beside
  // the map on a desk. On a phone the page stays mounted and hides for the
  // flow (`hiddenForMap`), so it is there, as it was, when the flow ends. A
  // drawing tool's sheet is not a page: starting a flow still closes it.
  const leavePageForMap = useCallback(
    () =>
      setActivePanelRaw((panel) =>
        isNarrow && !isDraftPanel(panel) ? panel : null,
      ),
    [isNarrow],
  );
  // The plan whose page is open.
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  // "Start a trip log from this plan": the trip form, pre-filled.
  // `picked` null is the places step of "Log another outing"; `logged` is the
  // places the sequence's trips so far link. Nothing here is stored.
  const [planTripLog, setPlanTripLog] = useState<{
    plan: TripPlanView;
    prefill: TripPlanTripLogPrefill;
    logged: string[];
    picked: Pick<TripLogPrefill, "placeIds" | "placeTypeIds"> | null;
  } | null>(null);
  // Which view the two-view pages open on — remembered for the session, so a
  // return to Logs lands where the user left it.
  const [logsView, setLogsView] = useStoredState<LogsView>(
    "logjam.logsView",
    "logs",
    sessionStorage,
  );
  // What is on the map is a popover over the map, not a page.
  const [layersOpen, setLayersOpen] = useState(false);
  // A request to open it on a view (the Inbox's "Show" asks for the sharpened
  // areas; the Weather bar asks for the Weather tab).
  const [layersStartView, setLayersStartView] = useState<LayersStart | null>(
    null,
  );
  const openLayers = (view: LayersStart["view"]) => {
    setLayersStartView({ view });
    setLayersOpen(true);
  };
  const layersButtonRef = useRef<HTMLButtonElement>(null);
  // Vector by default: same OSM cartography as the old raster default, drawn
  // locally rather than fetched as pictures, and it carries the labels at every
  // zoom instead of stopping where the raster cache does.
  const [storedLayerId, setActiveLayerId] = useStoredState(
    "logjam.activeLayerId",
    "protomaps",
  );

  // On the device, like the basemap choice; the slope bands are the account's.
  const [storedTerrainLayers, setStoredTerrainLayers] = useStoredState<unknown>(
    "logjam.terrainLayers",
    TERRAIN_LAYER_DEFAULTS,
  );
  const terrainLayers = normalizeTerrainLayers(storedTerrainLayers);
  const [storedCarrier, setCoverageCarrier] = useStoredState<unknown>(
    "logjam.coverageCarrier",
    null,
  );
  const coverageCarrier = normalizeCarrier(storedCarrier, carriersOf());
  const [storedWeatherLayer, setWeatherLayer] = useStoredState<unknown>(
    "logjam.weatherLayer",
    WEATHER_LAYER_DEFAULT,
  );
  const weatherLayerKey = weatherLayer(
    typeof storedWeatherLayer === "string" ? storedWeatherLayer : undefined,
  ).key;
  const setTerrainLayer = (key: TerrainSwitchKey, on: boolean) =>
    setStoredTerrainLayers((prev: unknown) => ({
      ...normalizeTerrainLayers(prev),
      [key]: on,
    }));

  const [showAdd, setShowAdd] = useState(false);
  // "Add a place here" from the map: the form opens on this spot.
  const [addPlaceAt, setAddPlaceAt] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [showUnifiedImport, setShowUnifiedImport] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  // True when the unified importer was opened from the onboarding wizard, so its
  // Back/close returns to the welcome hub instead of dropping onto an empty map.
  const [importedFromOnboarding, setImportedFromOnboarding] = useState(false);
  // Whether the first-login onboarding check has run (once, below).
  const [importChecked, setImportChecked] = useState(false);

  // What is drawn on the map. TWO overlays over the user's own data, divided by
  // what a thing IS — a pin is a place, a line is a way — so nothing belongs to
  // both and no toggle overlaps another (LayersPopover carries the reasoning).
  //
  // NEW KEYS, not the old four reused: those answered different questions, and
  // a stored `false` for "shared ways" arriving as "hide every line I have"
  // would silently empty the map of someone who had only ever hidden a friend's.
  const [showPlaces, setShowPlaces] = useStoredState(
    "logjam.showPlaces",
    MAP_OVERLAY_DEFAULTS.places,
  );
  const [showWays, setShowWays] = useStoredState("logjam.showWays", true);
  // Off until asked for: the layer fetches a public file only while it is on.
  const [showGauges, setShowGauges] = useStoredState(
    "logjam.showGauges",
    MAP_OVERLAY_DEFAULTS.gauges,
  );

  const [showMgaGrid, setShowMgaGrid] = useStoredState(
    "logjam.showMgaGrid",
    MAP_OVERLAY_DEFAULTS.mgaGrid,
  );

  // Route draw/edit mode. The vertex list lives here (not in Map) so the HUD
  // can show the running distance and drive undo. `editingRouteId` is null
  // while drawing a new route.
  const [drawingRoute, setDrawingRoute] = useState(false);
  const [drawColor, setDrawColor] = useState<string | null>(null);
  const routeDraft = useRouteDraft();
  // The measure tool is armed exactly while its page is open, and borrows the
  // route tool's draft: only one of the two holds the map's clicks at a time.
  const measuring = activePanel === "measure";
  // What to do once the route tool has been left, if its discard confirm is
  // what stands in the way (arming the measure tool over a draft with points).
  const afterRouteCancel = useRef<(() => void) | null>(null);
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  // The place a new drawing is added to, when "Add a way" asked for
  // the pen; the save links it and the way out comes back to that place.
  const [drawPlaceId, setDrawPlaceId] = useState<string | null>(null);
  // The plan a new drawing is for, when its page asked for the pen: the save
  // adds the way to that plan alone, and the way out comes back to its page.
  const [drawPlanId, setDrawPlanId] = useState<string | null>(null);
  const displaceConfirm = useConfirm();
  const [savingRoute, setSavingRoute] = useState(false);
  const [namingRoute, setNamingRoute] = useState(false);
  // Persisted: a canyoner who wants creek-following wants it every session.
  const [snapMode, setSnapMode] = useStoredState<SnapMode>(
    "logjam.snapMode",
    "off",
  );
  // The way whose page is open. The WAY rather than a route id: every kind has
  // a page now, and a recorded track or an imported file is not a route.
  const [selectedWay, setSelectedWay] = useState<WayItem | null>(null);
  // The view a plan opens on (a join request opens on People, where it is
  // answered), and whether it opens as an invite's preview: said by whoever
  // opens it, since the plans list may not know of an invite yet.
  const [planView, setPlanView] = useState<TripPlanPageView>("writeUp");
  const [planInvited, setPlanInvited] = useState(false);
  // The plan's place or way page that is open, to come back to it.
  const [planViewing, setPlanViewing] = useState<PlanViewed | null>(null);

  // What a phone's Back returns to (`pageStack.ts`). Every way to open a page
  // goes through `setActivePanel` below, so the stack is kept in one place;
  // the raw setter is for putting a page back as it was.
  const [pageStack, setPageStack] = useState<PageStack>([]);
  // The Map is up because a page's Show on map asked for it: the page is on
  // the stack, Back returns to it, and the map keeps what that page was
  // showing (a plan's items).
  const [shownOnMap, setShownOnMap] = useState(false);
  // A window widened past a phone has no Map under a page: the page opens
  // beside the map, as one simply open there does. The raw setters, as
  // `popPage` applies a snapshot, but not `popPage` itself: it sets the stored
  // `logsView` during render, and a snapshot's own `shownOnMap` could re-arm
  // this.
  if (!isNarrow && shownOnMap) {
    setShownOnMap(false);
    const { page: pageUnderMap, under } = unstackForDesk(pageStack);
    if (pageUnderMap) {
      setPageStack(under);
      setActivePanelRaw(pageUnderMap.panel);
      setSelectedPlaceIDRaw(pageUnderMap.placeId);
      setSelectedTripLogIdRaw(pageUnderMap.tripId);
      setSelectedWay(pageUnderMap.way);
      setSelectedPlanId(pageUnderMap.planId);
      setPlanView(pageUnderMap.planView);
      setPlanInvited(pageUnderMap.planInvited);
      setPlanViewing(pageUnderMap.planViewing);
    }
  }
  // A stack under no page (the Map, after a flow or a tool closed one) is
  // stale: Back would restore it and the tab bar would light its tab.
  // A desk keeps one too while a page is open over a plan, so the plan stays
  // drawn and Back returns to it.
  const overPlan = pageStack.some((page) => page.panel === "plan-detail");
  if (
    ((!isNarrow && !overPlan) || (activePanel === null && !shownOnMap)) &&
    pageStack.length > 0
  )
    setPageStack([]);
  const snapshot: PageSnapshot = {
    shownOnMap,
    panel: activePanel,
    placeId: selectedPlaceID,
    tripId: selectedTripLogId,
    way: selectedWay,
    planId: selectedPlanId,
    planView,
    planInvited,
    planViewing,
    logsView,
  };
  // The page as it was when the caller started, not as it will be: a caller
  // sets the id it opens and then the panel, in one handler.
  const snapshotRef = useRef(snapshot);
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
  });
  const setActivePanel = useCallback(
    (panel: PanelId | null) => {
      const from = snapshotRef.current;
      setPageStack((stack) =>
        isNarrow ||
        stack.length > 0 ||
        (from.panel === "plan-detail" && isDetailPanel(panel))
          ? stackAfterOpen(stack, from, panel)
          : stack,
      );
      setShownOnMap(false);
      setActivePanelRaw(panel);
    },
    [isNarrow],
  );
  // Back out of a pushed page: whatever it was opened from, as it was. False
  // with nothing to go back to, and the caller goes to its list.
  const popPage = (to = pageStack.length - 1) => {
    const page = pageStack[to];
    if (!page) return false;
    setPageStack(pageStack.slice(0, to));
    setShownOnMap(page.shownOnMap);
    setActivePanelRaw(page.panel);
    setSelectedPlaceIDRaw(page.placeId);
    setSelectedTripLogIdRaw(page.tripId);
    setSelectedWay(page.way);
    setSelectedPlanId(page.planId);
    setPlanView(page.planView);
    setPlanInvited(page.planInvited);
    setPlanViewing(page.planViewing);
    setLogsView(page.logsView);
    return true;
  };

  // A verb a ROW asked for, run once the way's page mounts — how a row offers
  // Share, Rename and Delete without hosting a second copy of each form.
  const [pendingWayVerb, setPendingWayVerb] = useState<WayVerbId | null>(null);
  // The same for a place, from its row or from its pin's sheet on a phone.
  const [placeVerbRequest, setPlaceVerbRequest] = useState<{
    id: WebPlaceVerbId;
  } | null>(null);
  const [pressed, setPressed] = useState<Press | null>(null);
  // The press that closes the panel (it closes on pointerdown) is not also
  // read as a press that opens it again: the map's click comes after, as a
  // gauge's does (`pressClosedGauge`). A press on another pin still opens it,
  // and so does any press after a close by Back, Escape or ×.
  const pressedRef = useRef(pressed);
  useEffect(() => {
    pressedRef.current = pressed;
  });
  const closedPressRef = useRef<{ id: string; at: number } | null>(null);
  const closePressed = useCallback(() => {
    const was = pressedRef.current;
    closedPressRef.current =
      was && isDismissingPress()
        ? { id: pressKey(was), at: performance.now() }
        : null;
    setPressed(null);
  }, []);
  const openPress = (press: Press) => {
    if (
      !pressClosedGauge(
        pressKey(press),
        closedPressRef.current,
        performance.now(),
      )
    )
      setPressed(press);
  };
  // "Log a trip" on a track: the form opens over the map, from here, so the
  // row's ⋯, the page's ⋯ and a line on the map all reach the same one.
  const [logTripFromTrack, setLogTripFromTrack] = useState<TripLogTrack | null>(
    null,
  );
  // A way's extent, for the map to fit. Consumed, not counted (DESIGN.md).
  // A tuple, as `WayItem.bounds` and MapLibre's `fitBounds` both are — not the
  // `RegionBbox` object the topo flows pass around.
  const [flyToBounds, setFlyToBounds] = useState<
    [number, number, number, number] | null
  >(null);
  // Where along a line the elevation-profile cursor sits, so the chart and the
  // map point at the same place. NOT state: it changes many times a second, and
  // as state every move re-rendered App, the map and the panel before the dot
  // could move (DESIGN.md — `map/routeHover.ts` carries the full reasoning).
  const routeHover = useMemo(() => createRouteHoverChannel(), []);

  // Coordinate picking mode for PlaceDialog
  const [pickingCoords, setPickingCoords] = useState(false);
  // The pick is the Add a place tool's own, so the other tools may take over
  // from it; a form's pick (false) is not theirs to end.
  const [toolPick, setToolPick] = useState(false);
  const coordsCallbackRef = useRef<((lat: number, lng: number) => void) | null>(
    null,
  );

  /**
   * The Places filter's "area on map" mode: the panel closes, the user draws a
   * box, and it lands in the filter.
   */
  const [selectingFilterArea, setSelectingFilterArea] = useState(false);
  // The places handed to the bulk share or export dialog, and which it is.
  const [selectedAreaPlaceIds, setSelectedAreaPlaceIds] = useState<string[]>(
    [],
  );
  const [selectionMode, setSelectionMode] = useState<"share" | "export">(
    "share",
  );
  const openSelection = (ids: string[], mode: "share" | "export") => {
    setSelectionMode(mode);
    setSelectedAreaPlaceIds(ids);
  };
  // Page ↔ map: a sheet beside the list pushes the map's chrome over and the
  // row under the pointer lights its pin. Any page's sheet, not just
  // Places': a page is unmounted when it closes and `usePanelSheet` clears this
  // on the way out, so the panel it belongs to never needs naming here.
  const [sidebarSheetOpen, setSidebarSheetOpen] = useState(false);
  const [placeHighlight] = useState(createPlaceHighlight);

  // Topo dialog
  const [showTopo, setShowTopo] = useState(false);
  // What a link to a failed job (the failure email's) opened the dialog with:
  // judged by that job (`sharpenOfferForJob`), not by what the map shows.
  // Cleared when the dialog closes or the user goes off to draw.
  const [topoJobOffer, setTopoJobOffer] = useState<SharpenOffer | null>(null);
  // The box tool, drawing a topo's area or a print or GIS map's (`boxPick.ts`).
  const [boxPick, setBoxPick] = useState<BoxPick>(NO_BOX_PICK);
  const selectingTopoBbox = isPicking(boxPick, "topo");
  const selectingExportBox = isPicking(boxPick, "export");
  const [pendingTopoBbox, setPendingTopoBbox] = useState<TBbox | null>(null);
  const [pendingExportBox, setPendingExportBox] = useState<TBbox | null>(null);
  // The box an opening was given (a selection's, a topo's).
  const [exportAreaSeed, setExportAreaSeed] = useState<TBbox | null>(null);
  // A new key for every opening that is not a pick coming back
  // (`freshExportDialog`), so an opening never starts on another's form. While a
  // pick is out, Tools is off and the pages are dimmed, so the pick comes back
  // or is cancelled back (e2e/export-area.spec.ts).
  const [exportDialogKey, setExportDialogKey] = useState(0);
  // Topo job tracking (lifted from TopoDialog so polling survives dialog close)
  const [activeTopoJobs, setActiveTopoJobs] = useState<TopoJob[]>([]);
  const [topoFlyTarget, setTopoFlyTarget] = useState<GeoJsonPolygonal | null>(
    null,
  );
  const auth = useAuth();
  const authenticated = auth.state === "authenticated";
  const { hydrateFromUser } = useThemePreferences();
  const {
    currentUser,
    error: currentUserError,
    refetchCurrentUser,
    applyCurrentUser,
  } = useCurrentUser(authenticated);
  const slopeBands = useSlopeBands(currentUser, applyCurrentUser);
  // Set while rendering, so every formatter below reads the account's units on
  // this render; a choice in Settings replaces `currentUser` and re-renders from here.
  applyDisplayUnits(currentUser?.uiPreferences);
  // Map view state — persisted for session restore and used for GeoPDF initialisation
  const [mapCenter, setMapCenter] = useStoredState<{
    lat: number;
    lng: number;
    zoom: number;
    bearing: number;
    pitch: number;
  } | null>("logjam.mapView", null);

  // The ground the map shows decides the gallery, not the regions the account
  // chose (ADR 0051). The state keeps its old value for a pan that offers the
  // same basemaps (`viewForBasemaps`), so the list below is stable.
  const [start] = useState(() =>
    startingView(mapCenter, currentUser?.uiPreferences),
  );
  const [basemapView, setBasemapView] = useState<LonLatBox>(start.box);
  const baseLayers = useMemo(() => baseLayersFor(basemapView), [basemapView]);
  // A pick the map's ground does not offer shows `basemapPicked`'s, with no way
  // to switch off it otherwise; the pick stays and returns with the ground.
  const pickedLayerId = basemapPicked(storedLayerId, basemapView);
  const {
    shownLayerId: activeLayerId,
    down: downBasemaps,
    setHealth: setBasemapHealth,
  } = useBasemapFallback(pickedLayerId, baseLayers);
  // `authenticated` is NOT enough to start fetching the user's data: a user
  // whose recorded consent is stale gets ConsentGate rendered instead of
  // Logjam Web, and user data must not load behind the gate (frontend/AGENTS.md).
  // `loadsUserData` is what they wait on.
  //
  // `useCurrentUser` above and `useAuth` are the two that cannot: they are how
  // the answer arrives. Everything downstream of them gates on this instead.
  const { blocked: consentBlocked, settled: consentSettled } =
    consentGate(currentUser);
  const loadsUserData = authenticated && consentSettled;
  useRecordLanguage(
    currentUser,
    applyCurrentUser,
    accountWriteSettled({
      settled: loadsUserData,
      signedUpNow: auth.newAccount,
    }),
  );
  // The public LiDAR blocks: drawn like areas, listed for everyone.
  const lidar = useLidarBlocks(loadsUserData);
  // All of the user's completed LiDAR jobs (with presigned URLs), forgotten
  // on signing out (useCompletedTopoJobs.ts).
  const {
    jobs: completedTopoJobs,
    loaded: completedTopoJobsLoaded,
    refetch: refetchCompletedTopoJobs,
  } = useCompletedTopoJobs(loadsUserData, authenticated, lidar.built);
  // One toast for the whole session, however many vegetation sources fail.
  const topoUnavailableToastShownRef = useRef(false);

  // GeoPDF dialog
  const [showGeoPdf, setShowGeoPdf] = useState(false);
  const [selectingGeoPdfExtent, setSelectingGeoPdfExtent] = useState(false);
  // The base layer the GeoPDF will be printed from, handed over when the area is
  // framed: the map shows it for as long as the framing lasts, and the user's
  // own stored layer (`activeLayerId`) is never written (`mapLayerFor`).
  const [geoPdfFramingLayer, setGeoPdfFramingLayer] = useState<string | null>(
    null,
  );
  // What the map actually draws: the user's layer, except while a GeoPDF's area
  // is framed on the base layer it will be printed from.
  const mapLayerId = mapLayerFor(activeLayerId, {
    active: selectingGeoPdfExtent,
    layerId: geoPdfFramingLayer,
    view: basemapView,
  });

  const [geoPdfPaperAspect, setGeoPdfPaperAspect] = useState(210 / 297);
  const [geoPdfPaperDimensions, setGeoPdfPaperDimensions] = useState<{
    w: number;
    h: number;
  }>({ w: 210, h: 297 });
  const [geoPdfInitialExtent, setGeoPdfInitialExtent] = useState<
    TBbox | undefined
  >(undefined);
  const [geoPdfInitialScale, setGeoPdfInitialScale] = useState<
    number | undefined
  >(undefined);
  const [pendingGeoPdfExtent, setPendingGeoPdfExtent] = useState<TBbox | null>(
    null,
  );
  const [pendingGeoPdfScale, setPendingGeoPdfScale] = useState<number | null>(
    null,
  );

  // Place fly-to target
  const [flyToPlace, setFlyToPlace] = useState<{
    lat: number;
    lng: number;
  } | null>(null);

  // OPENING A PLACE SHOWS IT ON THE MAP (UX §3). Every way to open a place's
  // page ends in this setter (a row, a pin, a search hit, an inbox item, a
  // linked place), so the fly-to lives here once rather than beside each
  // caller. It runs on a repeat open of the same place too, which an effect
  // keyed on the id would miss after the user had panned away. Closing (null)
  // leaves the camera alone.
  const allPlacesRef = useRef<TPlace[]>([]);
  const setSelectedPlaceID = useCallback((id: string | null) => {
    setSelectedPlaceIDRaw(id);
    const target = id && allPlacesRef.current.find((p) => p.id === id);
    if (target) setFlyToPlace({ lat: target.latitude, lng: target.longitude });
  }, []);

  // Opening a trip fits the map to its places, in the one setter every way to
  // open a trip ends in (UX §3). A trip with no place on the map leaves the
  // camera alone.
  const tripLogsRef = useRef<{ id: string; places: { id: string }[] }[]>([]);
  const setSelectedTripLogId = useCallback((id: string | null) => {
    setSelectedTripLogIdRaw(id);
    const trip = id && tripLogsRef.current.find((t) => t.id === id);
    if (!trip) return;
    const points = trip.places.flatMap(({ id: placeId }) => {
      const place = allPlacesRef.current.find((p) => p.id === placeId);
      return place
        ? [[place.longitude, place.latitude] as [number, number]]
        : [];
    });
    const bounds = boundsOfPoints(points);
    if (bounds) setFlyToBounds(bounds);
  }, []);

  // A sharpened area's optional vegetation layer: every area's, newest first
  // so a newer survey draws over an older one, while the Terrain switch is on.
  const vegetationLayers = useMemo(() => {
    if (!terrainLayers.vegetation) return [];
    // Credit the layer's open-data sources (ELVIS / SVTM) so MapLibre's
    // AttributionControl surfaces the required CC BY / ODbL attribution.
    const attribution = (
      TOPO_OVERLAY_SOURCE as Record<string, OverlaySource[] | undefined>
    ).vegetation
      ?.map((s) => GEOPDF_OVERLAY_ATTRIBUTION[s])
      .join(" · ");
    return completedTopoJobs.flatMap((job) => {
      const match = job.layers.find((l) => l.name === "vegetation");
      return match
        ? [
            {
              id: `${job.jobId}-vegetation`,
              pmtilesUrl: match.pmtilesUrl,
              format: match.format,
              attribution,
            },
          ]
        : [];
    });
  }, [terrainLayers.vegetation, completedTopoJobs]);

  // The Terrain group rides the same list, bottom first and underneath every
  // topo area's own layers, so the Map draws and styles it with the code it has.
  const { contours, weather, coverage, fire, slope, land, hillshade } =
    terrainLayers;
  // The one region the map draws its Terrain group from: the one in view,
  // changed only when the map moves into another (ADR 0051; `viewRegion.test.ts`
  // holds that a pan inside one keeps the same object). It starts as the
  // region of the starting view (`startingView`), not unknown, so the first
  // render already offers what that ground does.
  const [viewRegion, setViewRegion] = useState<Region | null>(start.region);
  // Only a region with a forecast has a Weather overlay to draw.
  const weatherOn = weather && layerIn(viewRegion, "weather") !== null;
  const weatherMap = useWeatherMap(weatherOn, weatherLayerKey);
  const weatherUrl = weatherMap.drawnUrl;
  const { archiveGone: weatherArchiveGone } = weatherMap;
  const mapWeather = useMemo(
    () => ({
      layer: weatherLayerKey,
      arrows: weatherMap.arrows,
      point: weatherMap.point,
    }),
    [weatherLayerKey, weatherMap.arrows, weatherMap.point],
  );
  const online = useOnline();
  const sharpenedAreas = useMemo(
    () => completedTopoJobs.flatMap((job) => job.sharpened ?? []),
    [completedTopoJobs],
  );
  // What the Terrain layers, 3D and a GeoPDF read: the user's areas and the
  // public blocks, in the order they answer (`withLidarBlocks`).
  const routedAreas = useMemo(
    () => withLidarBlocks(sharpenedAreas, lidar.blocks),
    [sharpenedAreas, lidar.blocks],
  );
  // What sharpening offers for an action about `box`, else about the ground the
  // map shows (`sharpenOfferFor`).
  const sharpenFor = (box: LonLatBox | null) =>
    sharpenOfferFor(box, viewRegion);
  // Only a region with a gauge feed has river gauges to draw: the question the
  // map and Logjam GPS ask through `gaugeFeedOf` (guard: `gauges.test.tsx`,
  // "asks whether the region in view has a feed the way the map does").
  const gaugesHere = gaugeFeedOf(viewRegion) !== null;
  // The layers drawn over the region in view, and the stored carrier where
  // that region lists it (the Layers popover asks the same).
  const { shown, carrier: carrierHere } = useMemo(
    () =>
      terrainDrawn(
        {
          contours,
          weather: weatherUrl !== null,
          coverage,
          fire,
          slope,
          land,
          hillshade,
        },
        activeLayerId,
        viewRegion,
        coverageCarrier,
      ),
    [
      contours,
      weatherUrl,
      coverage,
      fire,
      slope,
      land,
      hillshade,
      activeLayerId,
      viewRegion,
      coverageCarrier,
    ],
  );
  const mapTopoLayers = useMemo(() => {
    // Here, not in an effect: the Map's effects run before this component's,
    // and its routed sources ask for tiles as soon as it adds them.
    setRoutedAreas(routedAreas);
    const entries = terrainEntries(viewRegion, routedAreas);
    return [
      ...[...TERRAIN_LAYER_KEYS]
        .reverse()
        .filter((key) => shown[key])
        .flatMap((key) =>
          key === "weather" && weatherUrl
            ? entries.weather
              ? [{ ...entries.weather, pmtilesUrl: weatherUrl }]
              : []
            : (entries[key] ?? []),
        ),
      ...vegetationLayers,
    ];
  }, [shown, vegetationLayers, routedAreas, viewRegion, weatherUrl]);

  // A PMTiles source failed to load (Map already tore it down to stop the
  // retry spam). Tell the user once.
  const handleTopoSourceUnavailable = useCallback(
    (entryId: string) => {
      // A Terrain layer's switch is on, so say which one draws nothing. Only
      // a reload retries it: the pmtiles protocol keeps the failed header for
      // the page's life.
      const terrainKey = terrainKeyOf(entryId);
      if (terrainKey === "weather") {
        weatherArchiveGone();
        return;
      }
      if (terrainKey) {
        toast.error(TERRAIN_UNAVAILABLE_MESSAGE[terrainKey]);
        return;
      }
      if (!topoUnavailableToastShownRef.current) {
        topoUnavailableToastShownRef.current = true;
        toast.error(VEGETATION_UNAVAILABLE_MESSAGE);
      }
    },
    [toast, weatherArchiveGone],
  );

  const startPickingCoords = useCallback(
    (onPicked: (lat: number, lng: number) => void) => {
      coordsCallbackRef.current = onPicked;
      setPickingCoords(true);
    },
    [],
  );

  const handleCoordsPicked = useCallback((lat: number, lng: number) => {
    coordsCallbackRef.current?.(lat, lng);
    coordsCallbackRef.current = null;
    setPickingCoords(false);
    setToolPick(false);
  }, []);

  const cancelPickingCoords = useCallback(() => {
    coordsCallbackRef.current = null;
    setPickingCoords(false);
    setToolPick(false);
  }, []);

  /**
   * The map's visible bounds, in a ref as well as in state: "Filter to the
   * current view" reads them once, when the button is pressed, from a callback
   * that must not see a stale render.
   */
  const mapBoundsRef = useRef<TBbox | null>(null);
  // The Layers popover names the grid row for these bounds, which the grid
  // lines are drawn from. `mapCenter` already re-renders App after every pan,
  // so this costs no extra render.
  const [mapBounds, setMapBounds] = useState<TBbox | null>(null);

  const startFilterAreaSelection = useCallback(() => {
    leavePageForMap();
    setSelectingFilterArea(true);
  }, [leavePageForMap]);

  const cancelFilterAreaSelection = useCallback(() => {
    setSelectingFilterArea(false);
  }, []);

  // Reflect the active panel in the document title (WCAG 2.4.2 Page Titled).
  useEffect(() => {
    document.title = activePanel
      ? t`${PANEL_TITLES[activePanel]} — Logjam Web`
      : t`Logjam Web`;
  }, [activePanel]);

  // Leaving a detail page via the NavRail drops what it was showing.
  const handlePanelChange = useCallback(
    (panel: PanelId | null) => {
      if (panel !== "place-detail") {
        setSelectedPlaceID(null);
      }
      if (panel !== "trip-detail") {
        setSelectedTripLogId(null);
      }
      if (panel !== "plan-detail") {
        setSelectedPlanId(null);
      }
      // A tab opens at its root, not the view the user was last on: a phone
      // returns Trips from Stats. Desktop keeps the view it remembers.
      if (panel === "logs" && isNarrow) setLogsView("logs");
      setActivePanel(panel);
    },
    [isNarrow, setLogsView, setActivePanel],
  );

  // When closing the panel
  const handlePanelClose = useCallback(() => {
    if (activePanel === "place-detail") {
      setSelectedPlaceID(null);
    }
    if (activePanel === "trip-detail") {
      setSelectedTripLogId(null);
    }
    if (activePanel === "plan-detail") {
      setSelectedPlanId(null);
    }
    setActivePanel(null);
  }, [activePanel, setActivePanel]);

  // A plan place or way pressed on the map, until the plan's page has taken it.
  const [planViewRequest, setPlanViewRequest] = useState<PlanViewed | null>(
    null,
  );
  const consumePlanViewRequest = useCallback(
    () => setPlanViewRequest(null),
    [],
  );
  const openPlan = useCallback(
    (planId: string, view: TripPlanPageView = "writeUp", invited = false) => {
      setSelectedPlanId(planId);
      setPlanView(view);
      setPlanInvited(invited);
      setPlanViewing(null);
      setActivePanel("plan-detail");
    },
    [setActivePanel],
  );
  const {
    places,
    total: placesTotal,
    loaded: placesLoaded,
    state: placesState,
    error: placesError,
    refetch,
  } = usePlaces(loadsUserData);
  const {
    plans,
    loaded: plansLoaded,
    error: plansError,
    refetch: refetchPlans,
  } = usePlans(loadsUserData);
  const planPreviewed =
    selectedPlanId != null &&
    opensPreview(
      planInvited,
      plans.find((plan) => plan.id === selectedPlanId)?.status,
    );
  // The open plan's full fetch: its page renders from it, and while it is
  // open the map draws its places and ways instead of the user's own.
  const planUnder = isPlanUnder(pageStack, activePanel, shownOnMap);
  const planFetch = usePlan(
    loadsUserData &&
      (activePanel === "plan-detail" || planUnder) &&
      !planPreviewed
      ? selectedPlanId
      : null,
    toast.error,
  );
  const planOnMap = planFetch.view;
  // Fit once per plan opened, not per refetch: the user may have panned since.
  // Adjusted during render, as the lint rule against setState in an effect asks.
  const [fittedPlanId, setFittedPlanId] = useState<string | null>(null);
  if ((planOnMap?.id ?? null) !== fittedPlanId) {
    setFittedPlanId(planOnMap?.id ?? null);
    const bounds = planOnMap && planBounds(planOnMap);
    if (bounds) setFlyToBounds(bounds);
  }
  // Show on map, at phone width: the page goes under the Map (pushed, so Back
  // returns to it) and the map fits the thing. A place's page already fitted it
  // on opening; this fits again, as the user may have panned since. A plan stays
  // drawn: `planUnder` keeps its fetch and its notice up.
  const showOnMap = (target: ShowOnMapTarget) => {
    if (target.kind === "place")
      setFlyToPlace({ lat: target.latitude, lng: target.longitude });
    else if (target.kind === "bounds") setFlyToBounds(target.bounds);
    else {
      const bounds = planOnMap && planBounds(planOnMap);
      if (bounds) setFlyToBounds(bounds);
    }
    const from = snapshotRef.current;
    setPageStack((stack) => [
      ...stack,
      target.kind === "plan" ? { ...from, planView: target.view } : from,
    ]);
    setShownOnMap(true);
    setActivePanelRaw(null);
  };
  // Under the Map at phone width, the page is the top of the stack.
  const routePage = shownOnMap ? pageStack[pageStack.length - 1] : snapshot;
  const routeFile = useRouteFileOnMap({
    pageId:
      routePage?.panel === "trip-detail"
        ? routePage.tripId
        : routePage?.panel === "place-detail"
          ? routePage.placeId
          : null,
    // A phone's page covers the map, so it goes under it, as Show on map does.
    // Not when the user got to the Map first, nor from under a form they opened
    // during the wait, on show or away picking a point on the map. Guard: e2e/place-verbs.spec.ts.
    fit: (bounds) =>
      isNarrow &&
      !snapshotRef.current.shownOnMap &&
      !document.querySelector("dialog[open], [data-hidden-for-map]")
        ? showOnMap({ kind: "bounds", bounds })
        : setFlyToBounds(bounds),
    busy: toast.busy,
    onError: toast.error,
  });
  const planMapPlaces = useMemo<TPlace[]>(
    () => planOnMap?.places.map((place) => ({ ...place, ownerId: "" })) ?? [],
    [planOnMap],
  );
  const planMapRoutes = useMemo<TRoute[]>(
    () => planOnMap?.routes.map((route) => ({ ...route, ownerId: "" })) ?? [],
    [planOnMap],
  );
  const {
    places: sharedPlaces,
    error: sharedError,
    refetch: refetchShared,
  } = useSharedPlaces(loadsUserData);
  // Also fetched for the Routes panel, which lists the same track files.
  const {
    tracks: placeTracks,
    loaded: placeTracksLoaded,
    refetch: refetchPlaceTracks,
    rename: renamePlaceTrack,
  } = usePlaceTracks(
    // Every line is drawn by "Ways", wherever it came from — a friend's place's
    // tracks included.
    loadsUserData &&
      (showWays || activePanel === "ways" || activePanel === "way-detail"),
  );
  // Standalone files: the user's own imports and Logjam GPS recordings. They
  // hang off no place, so Ways is the only page they surface on.
  //
  // The "Ways" overlay draws them. Presigned URLs are minted only for what is
  // actually drawn, so the egress gate on POST /media/download-urls is
  // unchanged.
  const {
    files: standaloneFiles,
    loaded: standaloneFilesLoaded,
    error: standaloneFilesError,
    refetch: refetchStandaloneFiles,
    rename: renameStandaloneFile,
  } = useStandaloneFiles(
    // A plan's page offers them to Add a place or way, whatever the Ways layer says.
    loadsUserData &&
      (activePanel === "ways" ||
        activePanel === "way-detail" ||
        activePanel === "plan-detail" ||
        showWays),
  );
  const shownStandaloneIds = useMemo(
    () => (showWays ? standaloneFiles.map((file) => file.id) : []),
    [showWays, standaloneFiles],
  );
  const { tracks: standaloneTracks } = useStandaloneTracks(
    standaloneFiles,
    shownStandaloneIds,
  );

  // Routes load whenever the layer is on OR a draw/edit session is live (the
  // editor needs the row it is editing even with the layer toggled off).
  const {
    routes,
    loaded: routesLoaded,
    refetch: refetchRoutes,
    rename: renameRoute,
  } = useRoutes(
    loadsUserData &&
      (showWays ||
        drawingRoute ||
        activePanel === "ways" ||
        activePanel === "way-detail" ||
        activePanel === "plan-detail"),
  );
  const runFileVerb = useWayFileVerbs(routes);
  // Beside a plan the user's own are drawn as the layer switches allow, all
  // dimmed beside the plan's.
  const mineShown = {
    places: !planOnMap || showPlaces,
    ways: !planOnMap || showWays,
  };
  const mutedIds = useMemo<ReadonlySet<string>>(
    () =>
      planOnMap
        ? new Set([
            ...places.map((place) => place.id),
            ...sharedPlaces.map((place) => place.id),
            ...routes.map((route) => route.id),
            ...standaloneFiles.map((file) => file.id),
          ])
        : new Set(),
    [planOnMap, places, sharedPlaces, routes, standaloneFiles],
  );
  // The plan's own place or way pressed on the map: its page inside the plan,
  // whichever page is over the plan. The user's own open as with no plan.
  const openPlanItem = (item: PlanViewed) => {
    setPlanViewRequest(item);
    if (activePanel !== "plan-detail")
      popPage(pageStack.findIndex((page) => page.panel === "plan-detail"));
  };

  // Ways is built from three fetches, so it has nothing to say until all three
  // have settled — one still in flight would show a short list as if it were
  // the whole list (shared/DESIGN.md §11).
  const waysLoaded = routesLoaded && standaloneFilesLoaded && placeTracksLoaded;

  /** The places shared WITH the user. What tells a route shared on its own from
   *  one seen through somebody's place, which decides the verbs it offers. */
  const sharedPlaceIds = useMemo(
    () => new Set(sharedPlaces.map((place) => place.id)),
    [sharedPlaces],
  );

  const ownPlaceIds = useMemo(
    () => new Set(places.map((place) => place.id)),
    [places],
  );

  // The overlay's count is the SAME list the Ways page builds — including its
  // de-duplication of a file that both endpoints return — so the number on the
  // layer row and the number in the page's heading cannot drift. A line pressed
  // on the map is looked up in it too, so a line opens the page its row does.
  const allWays = useMemo(
    () =>
      buildWays({
        routes,
        standaloneFiles,
        placeTracks,
        currentUserId: currentUser?.id ?? null,
        sharedPlaceIds,
        ownPlaceIds,
      }),
    [
      routes,
      standaloneFiles,
      placeTracks,
      currentUser?.id,
      sharedPlaceIds,
      ownPlaceIds,
    ],
  );
  const wayCount = allWays.length;

  // A place list change (e.g. after a track upload) should refresh the layer.
  useEffect(() => {
    if (showWays) refetchPlaceTracks();
  }, [places, sharedPlaces, showWays, refetchPlaceTracks]);
  const {
    friends,
    requests: friendRequests,
    error: friendsError,
    refetch: refetchFriends,
  } = useFriends(loadsUserData);
  const {
    notifications,
    total: notificationsTotal,
    loaded: notificationsLoaded,
    unreadCount,
    error: notificationsError,
    refetch: refetchNotifications,
    overrideRead: overrideNotificationRead,
  } = useNotifications(loadsUserData);
  // A block ends the friendship, its requests and every share between the two.
  const refetchAfterBlock = () => {
    refetchShared();
    refetchFriends();
    refetchNotifications();
  };
  const {
    tripLogs: fetchedTripLogs,
    total: tripLogsTotal,
    state: tripLogsState,
    error: tripLogsError,
    refetch: refetchTripLogs,
  } = useTripLogs(loadsUserData);
  const tripLogs = useMemo(
    () => withLivePlaceNames(fetchedTripLogs, [...places, ...sharedPlaces]),
    [fetchedTripLogs, places, sharedPlaces],
  );
  useEffect(() => {
    tripLogsRef.current = tripLogs;
  });
  // Every trip write also moves place state, not just trip state: a place's
  // map marker is green iff `_count.tripLogLinks > 0` (isPlaceDoneByViewer),
  // and that tally is computed server-side on the OWNED place list. Nothing in
  // the client can maintain it locally without duplicating the server's join —
  // a trip links many places, an edit can add and remove links in one save, and
  // a delete drops all of them — so the honest refresh is to re-pull the list
  // the count came from. Every trip create/edit/delete/import already funnels
  // through onRefetchTripLogs, so pairing the two here covers all of them at
  // once (and any site added later) instead of at each call site.
  const refetchAfterTripWrite = useCallback(
    (saved?: TTripLog) => {
      refetchTripLogs(saved);
      refetch();
      // A trip logged from a recording (or deleted) changes whether the
      // recording still offers "Log a trip".
      refetchStandaloneFiles();
    },
    [refetchTripLogs, refetch, refetchStandaloneFiles],
  );

  // Trip-log definitions, read from the same row-grain endpoint as the place
  // ones. A trip field carries scoping too (`tripTypes`, the trip's own tags),
  // and reading both the same way means one
  // shape reaches every dialog instead of two.
  const [customFieldDefs, setCustomFieldDefs] = useState<
    ScopedCustomFieldDef[]
  >([]);
  // The types a place can be filed under. ALL of them, including empty ones:
  // the tab bar and the layers list hide a type with no places, but the create
  // dialog must offer every one or a user could never make their first canyon.
  const [placeTypes, setPlaceTypes] = useState<TPlaceType[]>([]);
  // A file's waypoints, sent to Places by the import preview.
  const [waypointImport, setWaypointImport] = useState<{
    places: PlannedPlace[];
    placeTypeId: string;
    wayIds: string[];
  } | null>(null);
  const {
    openPicker: openWayImportPicker,
    input: wayImportInput,
    importFile: importWayFile,
    importRunning: wayImportRunning,
    importFromPlaces,
  } = useWayImport(
    () => {
      setImportedFromOnboarding(false);
      refetchStandaloneFiles();
      refetchCurrentUser();
    },
    undefined,
    {
      placeTypes,
      onPlaceTypesChange: setPlaceTypes,
      placeDefs: placeCustomFieldDefs,
      onPlaceDefsChange: setPlaceCustomFieldDefs,
      uiPreferences: currentUser?.uiPreferences,
      places,
      onPointsChanged: refetch,
      onWaypoints: (places, placeTypeId, wayIds) =>
        setWaypointImport({ places, placeTypeId, wayIds }),
    },
  );

  // Surface background data-load errors as toasts. A failure the open panel
  // says in place (Places and Trips on a first load, Settings and Account for
  // the account) is not also a toast.
  useToastOnce(
    placesError,
    placesState === "failed" && activePanel === "places",
    toast,
  );
  useToastOnce(
    currentUserError,
    activePanel === "settings" || activePanel === "account",
    toast,
  );
  useEffect(() => {
    if (sharedError) toast.error(sharedError);
  }, [sharedError, toast]);
  useEffect(() => {
    if (friendsError) toast.error(friendsError);
  }, [friendsError, toast]);
  useEffect(() => {
    if (notificationsError) toast.error(notificationsError);
  }, [notificationsError, toast]);
  useToastOnce(
    tripLogsError,
    tripLogsState === "failed" && activePanel === "logs",
    toast,
  );
  // A first load that fails is said by Plans itself (its ErrorState); only
  // a later refetch's failure, under a list already shown, is a toast.
  const plansBackgroundError = plans.length > 0 ? plansError : null;
  useEffect(() => {
    if (plansBackgroundError) toast.error(plansBackgroundError);
  }, [plansBackgroundError, toast]);

  useBootDefinitions(
    loadsUserData,
    setPlaceCustomFieldDefs,
    setCustomFieldDefs,
    setPlaceTypes,
  );
  useEffect(() => {
    if (!authenticated) return;
    // hydrateFromUser stays here: it only re-reads /users/me (the gate's own
    // request) for the theme, and the gate itself is themed by it.
    // Best-effort: hydration prefetch for the map/sidebar; UI degrades
    // gracefully (panels show their own empty/error states) if this fails.
    hydrateFromUser().catch(console.error);
    fetchCurrentUser().catch((err) => {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't load your preferences.`));
    });
  }, [authenticated, hydrateFromUser, toast]);

  // Resume tracking any jobs that were pending/processing before page load
  useEffect(() => {
    if (!loadsUserData) return;
    apiFetch<TopoJob[]>("/topo-jobs")
      .then((jobs) => {
        const resumable = jobs.filter(
          (j) =>
            (j.status === "pending" || j.status === "processing") &&
            // Only the caller's OWN jobs resume here: a job shared WITH the
            // user is read-only and its row must never land in the active-jobs
            // ribbon (whose Dismiss/delete is owner-only).
            j.syncRole === "owner",
        );
        if (resumable.length) setActiveTopoJobs(resumable);
      })
      // Best-effort: if this fails, in-progress jobs simply won't resume
      // polling until the next page load — non-critical background refresh.
      .catch((err) => {
        console.error(err);
      });
  }, [loadsUserData]);

  // Topo exports (Stage 2 on-demand pipeline). Owned at App level so the
  // auto-download on completion works regardless of which panel or dialog is
  // open. The hook self-throttles: it only polls while an export is in
  // progress.
  const {
    exports: topoExports,
    loading: topoExportsLoading,
    refetch: refetchTopoExports,
  } = useTopoExports(loadsUserData);

  // Auto-download exports that complete during this session. Snapshot the
  // exports already completed on first successful fetch so we never download a
  // pre-existing export, and never download the same one twice.
  const alreadyCompletedExportIds = useRef<Set<string>>(new Set());
  const autoDownloadedExportIds = useRef<Set<string>>(new Set());
  const exportSnapshotTaken = useRef(false);
  // The hook returns exports=[] synchronously before its first fetch resolves.
  // Snapshotting that empty list would mark a real, pre-existing completed
  // export as "new" once the fetch lands, auto-downloading it on every page
  // load. Gate the snapshot until a fetch has actually completed.
  const exportFetchResolved = useRef(false);
  useEffect(() => {
    if (!authenticated) {
      exportSnapshotTaken.current = false;
      exportFetchResolved.current = false;
      alreadyCompletedExportIds.current = new Set();
      autoDownloadedExportIds.current = new Set();
      return;
    }
    if (topoExportsLoading) {
      exportFetchResolved.current = true;
      return;
    }
    // Not loading, but no fetch has resolved yet → this is the initial empty
    // list, not real data. Wait for the first real fetch.
    if (!exportFetchResolved.current) return;
    if (!exportSnapshotTaken.current) {
      for (const ex of topoExports) {
        if (ex.status === "completed")
          alreadyCompletedExportIds.current.add(ex.id);
      }
      exportSnapshotTaken.current = true;
      return;
    }
    for (const ex of topoExports) {
      if (
        ex.status === "completed" &&
        ex.downloadUrl &&
        !alreadyCompletedExportIds.current.has(ex.id) &&
        !autoDownloadedExportIds.current.has(ex.id)
      ) {
        autoDownloadedExportIds.current.add(ex.id);
        triggerDownload(ex.downloadUrl);
      }
    }
  }, [authenticated, topoExports, topoExportsLoading]);

  // Poll non-terminal jobs every 10 s; fire snackbar on completion
  useEffect(() => {
    const nonTerminal = activeTopoJobs.filter(
      (j) => j.status !== "complete" && j.status !== "failed",
    );
    if (!nonTerminal.length) return;
    const interval = setInterval(async () => {
      for (const job of nonTerminal) {
        try {
          const updated = await apiFetch<TopoJob>(`/topo-jobs/${job.id}`);
          setActiveTopoJobs((prev) =>
            prev.map((j) => (j.id === updated.id ? updated : j)),
          );
          if (updated.status === "complete") {
            setActiveTopoJobs((prev) =>
              prev.filter((j) => j.id !== updated.id),
            );
            refetchNotifications();
            refetchCompletedTopoJobs();
          }
        } catch (err) {
          console.error(`Topo job poll failed for ${job.id}:`, err);
          // transient — will retry next tick
        }
      }
    }, 10_000);
    return () => clearInterval(interval);
  }, [activeTopoJobs, refetchNotifications, refetchCompletedTopoJobs]);

  // The dialog owns the success surface (in-dialog "Submitted" view) and its
  // own close, so no toast/close here.
  const handleTopoJobCreated = useCallback(
    (job: TopoJob) =>
      routeMadeTopoJob(job, {
        track: (made) => setActiveTopoJobs((prev) => [made, ...prev]),
        finished: () => {
          refetchCompletedTopoJobs();
          refetchNotifications();
        },
      }),
    [refetchCompletedTopoJobs, refetchNotifications],
  );

  // Durable delete replaces the old hide-only dismiss so failed rows can't
  // linger invisibly (DELETE /topo-jobs/:id handles failed rows + S3 cleanup
  // + quota). On failure the row stays visible so the user can retry.
  const handleDismissActiveTopoJob = useCallback(
    async (jobId: string) => {
      try {
        await apiFetch(`/topo-jobs/${jobId}`, { method: "DELETE" });
        setActiveTopoJobs((prev) => prev.filter((j) => j.id !== jobId));
        refetchCurrentUser();
      } catch (err) {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't dismiss job.`));
      }
    },
    [refetchCurrentUser, toast],
  );

  // Capture completion-email deep links on mount (?topoJob / ?export), stash
  // in sessionStorage so they survive a Cognito sign-in redirect, then clean
  // the URL once.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    let matched = false;
    const topoJobId = params.get("topoJob");
    if (topoJobId) {
      const layer = params.get("download");
      sessionStorage.setItem("pendingTopoJobId", topoJobId);
      if (layer) sessionStorage.setItem("pendingTopoDownload", layer);
      matched = true;
    }
    const exportId = params.get("export");
    if (exportId) {
      sessionStorage.setItem("pendingExportId", exportId);
      matched = true;
    }
    if (matched) window.history.replaceState({}, "", window.location.pathname);
  }, []);

  // After auth, resolve any stashed deep-link job.
  // With ?download=<layer>: fetch presigned URL for that layer and trigger download.
  // Without ?download: a finished job opens Layers on Sharpened areas, where it
  // is listed; a failed one is not, so it opens TopoDialog.
  useEffect(() => {
    if (!loadsUserData) return;
    const jobId = sessionStorage.getItem("pendingTopoJobId");
    if (!jobId) return;
    sessionStorage.removeItem("pendingTopoJobId");
    const layer = sessionStorage.getItem("pendingTopoDownload");
    if (layer) sessionStorage.removeItem("pendingTopoDownload");

    if (layer) {
      apiFetch<DownloadUrl[]>(`/topo-jobs/${jobId}/download-urls`)
        .then((urls) => {
          const entry = urls.find((u) => u.name === layer);
          if (!entry) {
            toast.error(t`Download layer "${layer}" not found for this job.`);
            return;
          }
          const a = document.createElement("a");
          a.href = entry.mbtilesUrl;
          a.download = `${entry.name}.mbtiles`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        })
        .catch((err) => {
          console.error(err);
          toast.error(messageFromError(err, t`Couldn't start download.`));
        });
    } else {
      apiFetch<TopoJob>(`/topo-jobs/${jobId}`)
        .then((job) => {
          if (job.status === "complete") {
            setLayersStartView({ view: "sharpened" });
            setLayersOpen(true);
            return;
          }
          setActiveTopoJobs((prev) =>
            prev.some((j) => j.id === job.id) ? prev : [job, ...prev],
          );
          setTopoJobOffer(
            sharpenOfferForJob(job.footprint && footprintBounds(job.footprint)),
          );
          setShowTopo(true);
        })
        .catch((err) => {
          console.error(err);
          toast.error(messageFromError(err, t`Couldn't load sharpen job.`));
        });
    }
  }, [loadsUserData, toast]);

  // Resolve a stashed ?export=<id> deep link: download the export directly
  // (mirrors NotificationsPanel.handleDownloadExport). An export that has
  // expired (the API says so, 404) opens the Inbox with that as the toast.
  useEffect(() => {
    if (!loadsUserData) return;
    const exportId = sessionStorage.getItem("pendingExportId");
    if (!exportId) return;
    sessionStorage.removeItem("pendingExportId");

    getTopoExport(exportId)
      .then((view) => {
        if (view.downloadUrl) {
          triggerDownload(view.downloadUrl);
        } else {
          setActivePanel("inbox");
          toast.error(
            view.status === "failed"
              ? (view.errorMessage ?? t`That map couldn't be made.`)
              : t`That map isn't ready yet. It comes to your Inbox when it is.`,
          );
        }
      })
      .catch((err) => {
        console.error(err);
        setActivePanel("inbox");
        toast.error(messageFromError(err, t`Couldn't load that map.`));
      });
  }, [loadsUserData, toast, setActivePanel]);

  // First login (empty account): offer a non-forced onboarding choice once,
  // after the first place fetch completes. The user picks RopeWiki, file
  // import, or starting empty — nothing auto-runs.
  //
  // A FAILED fetch is not an empty account. `places` is `[]` before the first
  // response and stays `[]` when one never arrives, so gating on the count
  // alone greets a user whose load 429'd, timed out or dropped offline with
  // "Welcome to Logjam — load the NSW place database?" over the places they
  // already have. Worse than alarming: the offer they are most likely to take
  // is the one that writes a second copy of a dataset they cannot see. It
  // needs a load that SUCCEEDED and came back empty.
  // Checked during render, the first time the places have loaded.
  if (placesLoaded && !importChecked) {
    setImportChecked(true);
    if (!placesError && places.length === 0) {
      setShowOnboarding(true);
    }
  }

  // Derived values
  const allPlaces = [...places, ...sharedPlaces];
  useEffect(() => {
    allPlacesRef.current = allPlaces;
  });
  const filteredPlaces = useMemo(
    () => [
      ...places.filter((c) => passesFilters(c, filters, true)),
      ...sharedPlaces.filter((c) => passesFilters(c, filters, false)),
    ],
    [places, sharedPlaces, filters],
  );
  const filtersActive = hasActiveFilters(filters);
  const clearFilters = () => setFilters(emptyFilters);
  const place = allPlaces.find((c) => c.id === selectedPlaceID);
  const ownedPlaceIds = new Set(places.map((c) => c.id));
  const isOwnedPlace = place != null && ownedPlaceIds.has(place.id);

  const selectedAreaPlaces = selectedAreaPlaceIds
    .map((id) => allPlaces.find((c) => c.id === id))
    .filter((c): c is TPlace => c != null);

  const cancelDrawingRoute = () => {
    setDrawingRoute(false);
    routeDraft.reset();
    setEditingRouteId(null);
    setDrawColor(null);
    routeHover.set(null);
    // The tool is a PAGE, so leaving it has to go somewhere: back to the way
    // being edited, or to the list a new route came from. A save calls this
    // too and then opens the saved way, which wins.
    setDrawPlaceId(null);
    setDrawPlanId(null);
    setActivePanel(
      drawExitPanel({
        drawPlanId,
        drawPlaceId,
        editingRouteId,
        selectedWayId: selectedWay?.id ?? null,
      }),
    );
    afterRouteCancel.current?.();
    afterRouteCancel.current = null;
  };

  // Discard guard for in-progress route drawing/editing (the same discard-guard
  // the dialogs use for unsaved changes).
  //
  // These two sit ABOVE the loading/unauthenticated early returns below: a
  // hook after an early return runs on some renders and not others, so the
  // sign-in -> map transition would shift every later hook's slot.
  // "Dirty" for a NEW route is any point placed; for an EDIT it is the geometry
  // or a colour the route already had differing from what was opened.
  const editingOriginal = editingRouteId
    ? (routes.find((route) => route.id === editingRouteId) ?? null)
    : null;
  const draftChanged = editingOriginal
    ? JSON.stringify(routeDraft.points) !==
        JSON.stringify(editingOriginal.points) ||
      (editingOriginal.color != null && drawColor !== editingOriginal.color)
    : routeDraft.points.length > 0;

  // The route editor is a map tool, not a Dialog, so it asks for itself.
  const [routeConfirm, setRouteConfirm] = useState<"cancel" | null>(null);
  const abandonRoute = abandonConfirm("route", !editingRouteId);
  const requestCancelRoute = () =>
    draftChanged ? setRouteConfirm("cancel") : cancelDrawingRoute();
  // The browser asks too before a reload or a closed tab drops a route being
  // drawn. Measure borrows `routeDraft` without `drawingRoute`, and its points
  // are no work, as in the confirm above. Guard: e2e/leaveGuard.spec.ts.
  useLeaveGuard(draftChanged && drawingRoute);

  // Any map-selection flow needs the page out of the way so the map is
  // tappable. A phone hides it (and drops a drawing tool's sheet to its peek)
  // until the flow ends.
  const mapInteractionActive =
    pickingCoords ||
    selectingFilterArea ||
    selectingGeoPdfExtent ||
    selectingTopoBbox ||
    selectingExportBox;

  // A map flow is running: a pick, a frame, a box, or a route being drawn. The
  // page nav is dimmed and does nothing until it ends (Logjam GPS's tab bar
  // likewise refuses the other tabs while a route is edited, without dimming),
  // so a press cannot swap the page or the tool away from a flow that asks
  // before it lets go. Every flow goes through this one rule;
  // `e2e/map-flow-nav.spec.ts` guards it.
  const mapFlowActive = mapInteractionActive || drawingRoute;

  // What a flow's Cancel does, for Escape and a phone's Back as well: the
  // dialog or page it came from comes back.
  const cancelGeoPdfExtent = () => {
    setSelectingGeoPdfExtent(false);
    setShowGeoPdf(true);
  };
  const cancelExportBox = () => {
    setBoxPick((pick) => endBox(pick, "export"));
    setShowGeoPdf(true);
  };
  const cancelTopoBox = () => {
    setBoxPick((pick) => endBox(pick, "topo"));
    setShowTopo(true);
  };
  const cancelMapMode = () => {
    if (pickingCoords) cancelPickingCoords();
    else if (selectingFilterArea) cancelFilterAreaSelection();
    else if (selectingGeoPdfExtent) cancelGeoPdfExtent();
    else if (selectingExportBox) cancelExportBox();
    else if (selectingTopoBbox) cancelTopoBox();
  };

  // Escape closes one layer per press. A map flow (a pick, a frame, a box) is
  // the top one, so it ends first; then an armed Measure or Draw tool leaves, as
  // its × does (the route's goes through the discard confirm). Heard on the
  // document because the user is on the map, where no panel holds the key; a
  // layer above it (a dialog, a menu, a field) has already consumed the press.
  const escapeTopLayer = useEffectEvent(() => {
    if (mapInteractionActive) cancelMapMode();
    else if (drawingRoute) requestCancelRoute();
    else setActivePanel(null);
  });
  const toolArmed = measuring || drawingRoute;
  const escapable = toolArmed || mapInteractionActive;

  const pageCoversMap =
    isNarrow &&
    activePanel !== null &&
    !isDraftPanel(activePanel) &&
    !mapInteractionActive;
  // A press panel is a phone's: it ends with the page that covers the map and
  // with the phone width (a window widened past it).
  if ((!isNarrow || pageCoversMap) && pressed) setPressed(null);
  // The More page is a phone's too: a window widened past it leaves none open
  // beside the rail.
  if (!isNarrow && activePanel === "more") setActivePanel(null);

  // A page that opens from inside the map (a search hit, Enter on a pin, the
  // weather bar) makes `main` inert under the focus that opened it: focus goes
  // to the page, or it would drop to the document.
  const wasCovering = useRef(false);
  useEffect(() => {
    const opened = pageCoversMap && !wasCovering.current;
    wasCovering.current = pageCoversMap;
    if (!opened) return;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      focused?.closest("#main-content") ||
      !focused?.isConnected
    )
      requestAnimationFrame(() => document.getElementById("panel")?.focus());
  }, [pageCoversMap]);
  // Layers is a popover over the map: a page that covers the map closes it.
  if (pageCoversMap && layersOpen) setLayersOpen(false);
  useEffect(() => {
    if (!escapable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as Element).closest?.(KEYS_OF_ITS_OWN)) return;
      event.preventDefault();
      escapeTopLayer();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [escapable]);

  // A phone's Back undoes one layer, as Escape does (`ui/backLayers.ts`). The
  // flow on the map is the top one. Under it, the page: a drawing tool leaves
  // as its × does, a pushed page goes back to what it was opened from, and a
  // root (or a page with nothing under it) to the Map. The layers inside the
  // page (a sheet, a dialog, an arrow) are their own and sit between.
  //
  // Only while the shell is what is on screen: a session that expires mid-use,
  // or a consent or region step, replaces it, and the layers under that would
  // answer Back for a screen they are not on.
  const shell = shellState({
    authenticated,
    currentUser,
    signedUpNow: auth.newAccount,
  });
  useBackLayer(shell.live && mapInteractionActive, "mapMode", cancelMapMode);
  useBackLayer(
    shell.live && (activePanel !== null || shownOnMap),
    "page",
    () => {
      if (activePanel === "way-draw") requestCancelRoute();
      else if (isDraftPanel(activePanel) || !popPage()) handlePanelClose();
    },
  );

  // While checking for an existing session, show a branded splash instead of
  // a blank flash before the sign-in form or map appears.
  if (auth.state === "loading") {
    return (
      <div className={classes.splash}>
        <BrandMark className={classes.splashMark} />
      </div>
    );
  }

  if (!authenticated) {
    return (
      <SignIn
        error={auth.error}
        onRedirect={auth.signIn}
        onPasswordSignIn={auth.signInWithPassword}
      />
    );
  }

  const selectedRoute =
    selectedWay?.kind === "route"
      ? (routes.find((r) => r.id === selectedWay.id) ?? null)
      : null;

  /**
   * Open a way's own page, and centre the map on it.
   *
   * Opening and centring are ONE action: a page describing a line while the map
   * shows somewhere else is two halves of an answer.
   */
  const openWay = (way: WayItem, verb?: WayVerbId, replace = false) => {
    setSelectedWay(way);
    setPendingWayVerb(verb ?? null);
    if (way.bounds) setFlyToBounds(way.bounds);
    // `replace`: this way takes the place of the one on screen, which is gone
    // (a copy of a shared route), so it is not a page Back returns to.
    if (replace) setActivePanelRaw("way-detail");
    else setActivePanel("way-detail");
  };

  /** Open a route by id; false when the user no longer holds it (a share
   *  since revoked or a route since deleted). The cached list may predate the
   *  share, or never have loaded, so a miss asks the server before it says so. */
  const openRoute = async (routeId: string): Promise<boolean> => {
    const route = await findRouteById(routes, routeId, getRoutes);
    if (!route) return false;
    if (!routes.includes(route)) refetchRoutes();
    openWay(wayFromRoute(route, currentUser?.id ?? null, sharedPlaceIds));
    return true;
  };

  /**
   * A friend's route has just been copied into the user's own Ways — show them
   * the copy.
   *
   * The copying itself is the way page's, because it is half of "save it and
   * remove the share" and those two halves must not be able to drift apart.
   * What is left here is navigation, which only App can do.
   */
  const showCopiedRoute = (copy: TRoute) => {
    refetchRoutes();
    openWay(
      wayFromRoute(copy, currentUser?.id ?? null, sharedPlaceIds),
      undefined,
      true,
    );
  };

  /** Arm the route tool, from `from` when a point asked for it (as a press on
   *  the map there would have made it the first point). */
  const startDrawingRoute = (from?: MapPointCoord) => {
    setEditingRouteId(null);
    setDrawPlaceId(null);
    setDrawPlanId(null);
    routeDraft.reset();
    if (from) routeDraft.addAnchor([from.longitude, from.latitude]);
    const nextColor = pickNextTrackColor(routes.map((r) => r.color));
    setDrawColor(nextColor);
    setDrawingRoute(true);
    // The tool is a PAGE now, not a card over the map: the panel is where a
    // route's figures already live, and the canvas stays clear for drawing.
    setActivePanel("way-draw");
  };

  /** "Draw a route" from a plan's page: the way is made in the plan, not in
   *  the account, in a colour the plan's other ways lack. */
  const startDrawingRouteForPlan = (plan: TripPlanView) => {
    startDrawingRoute();
    setDrawPlanId(plan.id);
    setDrawColor(pickNextTrackColor(plan.routes.map((route) => route.color)));
    setPlanView("items");
  };

  /** "Draw a route on the map" from a place's Add a way. */
  const startDrawingRouteForPlace = (placeId: string) => {
    startDrawingRoute();
    setDrawPlaceId(placeId);
  };

  /**
   * Arm the measure tool, from `from` when a point asked for it. A measurement
   * is not kept, so arming it over another measurement asks nothing; over a
   * route being drawn it goes through that tool's own discard confirm first,
   * as it does on Logjam GPS.
   */
  const startMeasuring = (from?: MapPointCoord) => {
    const arm = () => {
      routeDraft.reset();
      if (from) routeDraft.addAnchor([from.longitude, from.latitude]);
      setActivePanel("measure");
    };
    if (!drawingRoute) return arm();
    afterRouteCancel.current = arm;
    requestCancelRoute();
  };

  const startEditingRoute = (route: TRoute) => {
    setEditingRouteId(route.id);
    setDrawPlaceId(null);
    setDrawPlanId(null);
    // Anchors come back with the route, so a snapped line reopens with the
    // user's own handful of points rather than every snapped vertex.
    routeDraft.reset({ points: route.points, anchors: route.anchors });
    setDrawColor(route.color ?? pickNextTrackColor(routes.map((r) => r.color)));
    setDrawingRoute(true);
    // Editing centres it too: the points being edited must be on screen.
    const bounds = wayFromRoute(
      route,
      currentUser?.id ?? null,
      sharedPlaceIds,
    ).bounds;
    if (bounds) setFlyToBounds(bounds);
    setActivePanel("way-draw");
  };

  const saveDrawnRoute = async (name: string) => {
    const placeId = drawTarget(editingRouteId, drawPlaceId);
    if (!placeId) return void writeDrawnRoute(name, null, null);
    // Onto a place, which may have gained a route file since the pen was armed
    // (or be gone): ask at the moment of the write, as every
    // other source does.
    setSavingRoute(true);
    try {
      const plan = await planDrawnSave(placeId, getPlaceDetail);
      setSavingRoute(false);
      if (plan.kind === "standalone")
        return void writeDrawnRoute(name, null, null, true);
      const go = async () => writeDrawnRoute(name, placeId, plan.incumbent);
      if (plan.confirm) displaceConfirm.ask({ copy: plan.confirm, run: go });
      else await go();
    } catch (err) {
      console.error(err);
      setSavingRoute(false);
      toast.error(wayFailureMessage(err));
    }
  };

  const writeDrawnRoute = async (
    name: string,
    placeId: string | null,
    incumbent: SlotIncumbent | null,
    placeGone = false,
  ) => {
    setSavingRoute(true);
    try {
      const chosenColor = drawColor ?? undefined;
      const payload = {
        name,
        points: routeDraft.points,
        anchors: routeDraft.anchorIndices,
        ...(chosenColor ? { color: chosenColor } : {}),
      };
      let result: Awaited<ReturnType<typeof createRoute>> | undefined;
      if (drawPlanId && !editingRouteId) {
        await addPlanItem(drawPlanId, { kind: "route", new: payload });
        setNamingRoute(false);
        cancelDrawingRoute();
        toast.done(TRIP_PLAN_PAGE.copy.routeAdded);
        return;
      }
      if (editingRouteId) result = await updateRoute(editingRouteId, payload);
      else if (placeId) {
        try {
          await fillWaySlot({
            incumbent,
            source: "draw",
            write: async () => {
              result = await createRoute({ ...payload, placeId });
            },
          });
        } catch (err) {
          // The route is in; only the old way stayed.
          if (!(err instanceof WayRemovalError)) throw err;
          toast.error(ADD_WAY.copy.removalFailed);
        }
      } else result = await createRoute(payload);
      setNamingRoute(false);
      cancelDrawingRoute();
      refetchRoutes();
      if (placeId) {
        // A file the swap unlinked is drawn on the map from its own copy.
        refetchStandaloneFiles();
        refetchPlaceTracks();
        toast.done(ADD_WAY.copy.routeDone);
      } else {
        if (placeGone) toast.done(ADD_WAY.copy.placeGone);
        if (result)
          openWay(
            wayFromRoute(result, currentUser?.id ?? null, sharedPlaceIds),
          );
      }
    } catch (err) {
      console.error(err);
      if (placeId && (await placeStillGone(placeId))) {
        // Gone between the read and the write: keep the drawing on its own.
        setSavingRoute(false);
        return void writeDrawnRoute(name, null, null, true);
      }
      toast.error(
        placeId
          ? wayFailureMessage(err)
          : messageFromError(err, t`Couldn't save the route.`),
      );
    } finally {
      setSavingRoute(false);
    }
  };

  /** Whether the place a failed write named has been deleted since. */
  const placeStillGone = async (placeId: string) =>
    getPlaceDetail(placeId).then(
      () => false,
      (err: unknown) => placeIsGone(err),
    );

  // Blocking re-consent gate: a signed-in user whose recorded consent version
  // is stale or absent must re-consent before using Logjam Web (the
  // privacy.html / tos.html "re-consent on next sign-in" promise). A new
  // account lands here too and answers the questions the provider's sign-up
  // page cannot ask.
  // Decided once, up beside the data hooks the same answer holds back
  // (`consentGate`), so the gate and the fetches can never disagree.
  if (consentBlocked && currentUser) {
    return (
      <ConsentGate
        consentVersion={currentConsentVersionOf(currentUser)}
        newAccount={currentUser.consentVersion === null}
        currentUsername={currentUser.username}
        onAccepted={applyCurrentUser}
        onSignOut={signOut}
      />
    );
  }

  // Logjam Web's own sign-up form records consent itself, so the gate above
  // never shows for it; this is where that account is asked its regions.
  if (shell.regionStep) {
    return (
      <RegionStep
        onDone={(user) => {
          applyCurrentUser(user);
          auth.finishNewAccount();
        }}
        onSignOut={signOut}
      />
    );
  }

  const dimUI =
    pickingCoords ||
    selectingFilterArea ||
    selectingGeoPdfExtent ||
    boxPickDimsUI(boxPick);

  // A filter changes what the MAP shows too, so the map says so while the
  // Places page is closed or scrolled away, and on no other page: a trip or a
  // way is not about the filter.
  // While a plan is open the map shows it, and says so first.
  const backToMyMap = () => {
    setSelectedPlanId(null);
    setActivePanel(null);
  };
  const mapNotice = planOnMap ? (
    <Notice
      icon="plan"
      twoLines
      // Leaving the plan mid-pick would drop the hidden form behind it.
      action={
        mapFlowActive ? undefined : (
          <IconButton
            icon="close"
            label={TRIP_PLAN_PAGE.copy.backToMap}
            size={14}
            round
            onClick={backToMyMap}
          />
        )
      }
    >
      {`${TRIP_PLAN_PAGE.copy.barPrefix} ${planOnMap.name}`}
    </Notice>
  ) : filtersActive &&
    !dimUI &&
    (activePanel === null || activePanel === "places") ? (
    <Notice
      icon="filter"
      action={
        <IconButton
          icon="close"
          label={t`Clear filters`}
          size={14}
          round
          onClick={clearFilters}
        />
      }
    >{t`Places filter: ${filteredPlaces.length} of ${allPlaces.length} shown`}</Notice>
  ) : null;
  const notices = weatherOn ? (
    <>
      {mapNotice}
      <WeatherBar
        state={weatherMap.state}
        layerKey={weatherLayerKey}
        now={weatherMap.now}
        settled={weatherMap.settled}
        nextReady={weatherMap.nextReady}
        onSettle={weatherMap.settle}
        online={online}
        onRetry={weatherMap.retry}
        onDismiss={() => setTerrainLayer("weather", false)}
        onChooseLayer={() => openLayers("weather")}
        onLayerChange={setWeatherLayer}
      />
    </>
  ) : (
    mapNotice
  );

  // Opening Make a map anew: no stale form, and no pick result from last time.
  const freshExportDialog = () => {
    setExportDialogKey((key) => key + 1);
    setPendingGeoPdfExtent(null);
    setPendingGeoPdfScale(null);
    setPendingExportBox(null);
    setExportAreaSeed(null);
  };

  // "Make a map" from Places: the selection's bounds prefill the chosen product.
  // A topo goes straight to its dialog with the box; a print or GIS map opens a GeoPDF's
  // paper frame on the map over the box, because the paper decides the final
  // extent, and keeps the box for a GIS format.
  const makeMap = (bounds: TBbox, kind: MapKind) => {
    if (kind === "topo") {
      setPendingTopoBbox(bounds);
      setShowTopo(true);
      return;
    }
    freshExportDialog();
    setExportAreaSeed(bounds);
    setBoxPick((pick) => endBox(pick, "export"));
    setGeoPdfPaperAspect(210 / 297);
    setGeoPdfPaperDimensions({ w: 210, h: 297 });
    setGeoPdfInitialExtent(bounds);
    setGeoPdfInitialScale(undefined);
    // No dialog has chosen yet: it will open on the layer it seeds from the
    // map's, so that is the one the frame is drawn on.
    setGeoPdfFramingLayer(seedBaseLayer(activeLayerId, bounds));
    leavePageForMap();
    setSelectingGeoPdfExtent(true);
  };

  // Verbs that START on the map; `MAP_TOOLS` names them and orders them.
  // Handed to Map as actions, not built here: `startMeasuring` writes a ref, and
  // react-hooks/refs refuses a function that does passed to a call in render.
  // One tool cancels another, both ways: a tool chosen over the Add a place
  // pick ends it first. (The tray is shut while a form's pick is armed.)
  const endToolPick = () => {
    if (toolPick) cancelPickingCoords();
  };
  const mapToolActions: MapToolActions = {
    measure: {
      onSelect: () => {
        endToolPick();
        startMeasuring();
      },
    },
    route: {
      onSelect: () => {
        endToolPick();
        startDrawingRoute();
      },
    },
    // Where first: the form opens on the spot picked, and a cancel opens
    // nothing. It ends an armed Measure or Draw tool first, by that tool's own
    // way out (a route with points asks before it goes), and closes the page
    // beside the map, a plan's included, as a filter's area pick does. Chosen
    // again over its own pick it does nothing.
    place: {
      onSelect: () => {
        if (pickingCoords) return;
        const pick = () => {
          // A plan on the map by Show on map is a page's too: the pick is on
          // the user's own map, as on a desk.
          if (planUnder) backToMyMap();
          leavePageForMap();
          setToolPick(true);
          startPickingCoords((latitude, longitude) => {
            setAddPlaceAt({ latitude, longitude });
            setShowAdd(true);
          });
        };
        if (drawingRoute) {
          afterRouteCancel.current = pick;
          requestCancelRoute();
        } else pick();
      },
    },
    makeMap: {
      onSelect: () => {
        endToolPick();
        setBoxPick((pick) => endBox(pick, "export"));
        freshExportDialog();
        setShowGeoPdf(true);
      },
    },
    // The dialog draws the area itself ("Draw the area"), as the Layers
    // popover's Sharpen button opens it.
    sharpen: {
      onSelect: () => {
        endToolPick();
        setShowTopo(true);
      },
      unavailable: sharpenUnavailable(sharpenFor(null)) ?? undefined,
    },
  };
  // A press on a pin or a line on a phone opens its verbs, as Logjam GPS's
  // options sheets do; the page is one verb of them (Open), and the ones that
  // need a form arrive there armed.
  const openPlaceFrom = (id: string, verb?: WebPlaceVerbId) => {
    setSelectedPlaceID(id);
    setActivePanel("place-detail");
    setPlaceVerbRequest(verb ? { id: verb } : null);
  };
  const pinSheetFor = (press: Press) => {
    if (press.kind === "place") {
      const pin = allPlaces.find((each) => each.id === press.id);
      if (!pin) return null;
      return {
        at: press.at,
        title: pin.name,
        entries: () => {
          const off = sharpenUnavailable(sharpenFor(placesBounds([pin])));
          return placeVerbEntries(
            "pin",
            ownedPlaceIds.has(pin.id),
            (id) => openPlaceFrom(pin.id, id === "open" ? undefined : id),
            false,
            off ? { makeTopo: off } : {},
          );
        },
        onClose: closePressed,
      };
    }
    const { way } = press;
    return {
      at: press.at,
      title: way.title,
      entries: () =>
        wayVerbEntries(way, "row", (id) => {
          if (runFileVerb(way, id)) return;
          if (id !== "openPlace") openWay(way, id === "open" ? undefined : id);
          else if (way.placeId) openPlaceFrom(way.placeId);
        }),
      onClose: closePressed,
    };
  };
  const pinSheet = isNarrow && pressed ? pinSheetFor(pressed) : null;

  // The back arrow of a pushed page names where it goes.
  const backLabel = backLabelOf(
    pageStack[pageStack.length - 1],
    (id) => allPlaces.find((place) => place.id === id)?.name,
  );

  return (
    <CurrentUserIdContext.Provider value={currentUser?.id ?? null}>
      <div className={classes.app}>
        {activePanel && !isNarrow && (
          <a
            href="#panel"
            className={classes.skipLink}
            onClick={(event) => {
              const panel = document.getElementById("panel");
              if (!panel) return;
              event.preventDefault();
              panel.focus();
            }}
          >{t`Skip to panel`}</a>
        )}
        {!pageCoversMap && (
          <a
            href="#main-content"
            className={classes.skipLink}
          >{t`Skip to map`}</a>
        )}
        <TopoDialog
          open={showTopo}
          onClose={() => {
            setShowTopo(false);
            setTopoJobOffer(null);
            setBoxPick((pick) => endBox(pick, "topo"));
            // The dialog empties itself on a real close; the drawn area is held
            // out here (going off to draw closes the dialog), so it has to be
            // emptied with it or the next topo starts with the last one's box.
            setPendingTopoBbox(null);
          }}
          onSelectBbox={() => {
            setShowTopo(false);
            setTopoJobOffer(null);
            setBoxPick((pick) => armBox(pick, "topo"));
          }}
          awaitingBbox={selectingTopoBbox}
          pendingBbox={pendingTopoBbox}
          offer={
            pendingTopoBbox
              ? sharpenFor(pendingTopoBbox)
              : (topoJobOffer ?? sharpenFor(null))
          }
          onJobCreated={handleTopoJobCreated}
          existingTopoNames={[...activeTopoJobs, ...completedTopoJobs]
            .map((j) => j.name)
            .filter((n): n is string => !!n)}
        />
        <GeoPdfDialog
          key={exportDialogKey}
          open={showGeoPdf}
          onClose={() => {
            setShowGeoPdf(false);
            setExportAreaSeed(null);
            setPendingExportBox(null);
            setBoxPick((pick) => endBox(pick, "export"));
          }}
          onSelectOnMap={(aspect, paperDims, extent, scale, baseLayerId) => {
            // The latest pick, every visit: the map follows the dialog.
            setGeoPdfFramingLayer(baseLayerId ?? null);
            setGeoPdfPaperAspect(aspect);
            setGeoPdfPaperDimensions(paperDims);
            setGeoPdfInitialExtent(extent);
            setGeoPdfInitialScale(scale);
            setShowGeoPdf(false);
            leavePageForMap();
            setBoxPick((pick) => endBox(pick, "export"));
            setSelectingGeoPdfExtent(true);
          }}
          pendingExtent={pendingGeoPdfExtent}
          pendingScale={pendingGeoPdfScale}
          activeLayerId={activeLayerId}
          terrainLayers={terrainLayers}
          completedTopoJobs={completedTopoJobs}
          mapCenter={mapCenter}
          places={places}
          sharedPlaces={sharedPlaces}
          slopeBands={slopeBands.drawn}
          topoJobsLoaded={completedTopoJobsLoaded}
          areaSeed={exportAreaSeed}
          onPickArea={() => {
            setShowGeoPdf(false);
            leavePageForMap();
            setBoxPick((pick) => armBox(pick, "export"));
          }}
          pendingArea={pendingExportBox}
          onExportQueued={refetchTopoExports}
          sharpenedAreas={sharpenedAreas}
          lidarBlocks={lidar.blocks}
        />
        {/* Outside the dimming wrapper: an opacity there would put the fixed tab
            bar under the map; the bar dims itself when inert. */}
        <NavRail
          activePanel={activePanel}
          litTab={litTab(pageStack, activePanel)}
          inert={mapFlowActive}
          onPanelChange={handlePanelChange}
          badgeCounts={{
            inbox: unreadCount,
            plans: tripPlansBadgeCount(plans),
          }}
        />
        <div className={dimUI ? classes.dimmed : undefined}>
          <RouteFileContext.Provider value={routeFile}>
            <ShowOnMapContext.Provider value={isNarrow ? showOnMap : null}>
              <SidebarPanel
                activePanel={activePanel}
                onClose={handlePanelClose}
                onTopoFlyTarget={setTopoFlyTarget}
                onShowSharpened={() => {
                  // Layers is over the map, which a phone's page covers.
                  if (isNarrow) setActivePanel(null);
                  openLayers("sharpened");
                }}
                logsView={logsView}
                onLogsViewChange={setLogsView}
                onStartDrawingRoute={() => startDrawingRoute()}
                onDrawRouteForPlace={startDrawingRouteForPlace}
                onFocusPoint={(lat, lng) => setFlyToPlace({ lat, lng })}
                pointFocus={pointFocus}
                onPointFocused={clearPointFocus}
                waysLoaded={waysLoaded}
                allRoutes={routes}
                placeTracks={placeTracks}
                standaloneFiles={standaloneFiles}
                standaloneFilesError={standaloneFilesError}
                onRetryStandaloneFiles={refetchStandaloneFiles}
                onOpenWay={openWay}
                onFocusBounds={setFlyToBounds}
                onOpenRoute={(route) =>
                  openWay(
                    wayFromRoute(
                      route,
                      currentUser?.id ?? null,
                      sharedPlaceIds,
                    ),
                  )
                }
                onRoutesChanged={refetchRoutes}
                onOpenRouteById={openRoute}
                currentUserId={currentUser?.id ?? null}
                wayDetail={
                  selectedWay ? (
                    <WayDetailPanel
                      way={liveWay(selectedWay, allWays)}
                      route={selectedRoute}
                      file={
                        standaloneFiles.find(
                          (each) => each.id === selectedWay.id,
                        ) ?? null
                      }
                      placeTrack={
                        placeTracks.find(
                          (each) => each.mediaId === selectedWay.id,
                        ) ?? null
                      }
                      initialVerb={pendingWayVerb}
                      onVerbConsumed={() => setPendingWayVerb(null)}
                      friends={friends}
                      ownedPlaces={places}
                      sharedPlaces={sharedPlaces}
                      allRoutes={routes}
                      backLabel={backLabel}
                      onBack={() => {
                        if (popPage()) return;
                        setSelectedWay(null);
                        setActivePanel("ways");
                      }}
                      onEdit={startEditingRoute}
                      onCopied={showCopiedRoute}
                      // Ids are unique across the three lists.
                      onRenaming={(name) => {
                        renameRoute(selectedWay.id, name);
                        renameStandaloneFile(selectedWay.id, name);
                        renamePlaceTrack(selectedWay.id, name);
                      }}
                      onChanged={() => {
                        refetchRoutes();
                        refetchStandaloneFiles();
                        // A file linked to a place is drawn by the place-tracks layer
                        // too, from its own copy of the colour.
                        refetchPlaceTracks();
                      }}
                      onOpenPlace={(placeId) => {
                        setSelectedPlaceID(placeId);
                        setActivePanel("place-detail");
                      }}
                      onLogTrip={setLogTripFromTrack}
                      routeHover={routeHover}
                    />
                  ) : null
                }
                morePanel={
                  <MorePanel
                    badgeCounts={{
                      inbox: unreadCount,
                      plans: tripPlansBadgeCount(plans),
                    }}
                    plans={plansForMore(plans, plansLoaded, plansError)}
                    onOpen={handlePanelChange}
                  />
                }
                plansPanel={
                  <PlansPanel
                    plans={plans}
                    loaded={plansLoaded}
                    error={plansError}
                    onRefetch={refetchPlans}
                    onOpenPlan={(id, invited) =>
                      openPlan(id, "writeUp", invited)
                    }
                  />
                }
                onOpenPlan={(target) => {
                  refetchPlans();
                  openPlan(target.planId, target.view, target.invited);
                }}
                planDetail={
                  selectedPlanId && planPreviewed ? (
                    <PlanInvitedPage
                      key={selectedPlanId}
                      planId={selectedPlanId}
                      backLabel={backLabel}
                      onBack={() => {
                        if (popPage()) return;
                        setSelectedPlanId(null);
                        setActivePanel("plans");
                      }}
                      onJoined={() => {
                        refetchPlans();
                        setPlanInvited(false);
                      }}
                      onDeclined={() => {
                        refetchPlans();
                        setSelectedPlanId(null);
                        setActivePanel("plans");
                      }}
                      onBlocked={() => {
                        refetchAfterBlock();
                        refetchPlans();
                        setSelectedPlanId(null);
                        setActivePanel("plans");
                      }}
                    />
                  ) : selectedPlanId ? (
                    <PlanDetailPanel
                      myUserId={currentUser?.id ?? null}
                      initialView={planView}
                      key={selectedPlanId}
                      view={planFetch.view}
                      error={planFetch.error}
                      gone={planFetch.gone}
                      name={
                        plans.find((plan) => plan.id === selectedPlanId)?.name
                      }
                      refetch={planFetch.refetch}
                      own={{
                        // A place shared with the caller is added as a copy too.
                        places: [...places, ...sharedPlaces],
                        routes,
                        files: standaloneFiles,
                      }}
                      currentUser={currentUser}
                      onOwnChanged={() => {
                        refetch();
                        refetchRoutes();
                        refetchStandaloneFiles();
                        refetchCurrentUser();
                      }}
                      onOpenItem={(item) => {
                        if (item.kind === "place")
                          setFlyToPlace({
                            lat: item.latitude,
                            lng: item.longitude,
                          });
                        else if (item.kind === "route") {
                          const bounds = boundsOfPoints(item.points);
                          if (bounds) setFlyToBounds(bounds);
                        }
                      }}
                      viewRequest={planViewRequest}
                      onViewRequestConsumed={consumePlanViewRequest}
                      onViewChange={setPlanView}
                      initialViewing={planViewing}
                      onViewingChange={setPlanViewing}
                      onPickPoint={startPickingCoords}
                      pickingPoint={pickingCoords}
                      onDrawRoute={startDrawingRouteForPlan}
                      backLabel={backLabel}
                      onBack={() => {
                        if (popPage()) return;
                        setSelectedPlanId(null);
                        setActivePanel("plans");
                      }}
                      onPlansChanged={refetchPlans}
                      onBlocked={refetchAfterBlock}
                      onStartTripLog={(plan, picked) =>
                        setPlanTripLog({
                          plan,
                          prefill: tripPlanTripLogPrefill(plan),
                          logged: [],
                          picked,
                        })
                      }
                    />
                  ) : null
                }
                drawPanel={
                  drawingRoute ? (
                    <RouteDrawPanel
                      points={routeDraft.points}
                      anchorCount={routeDraft.draft.anchors.length}
                      canUndo={routeDraft.canUndo}
                      atCap={routeDraft.atCap}
                      editingName={
                        routes.find((r) => r.id === editingRouteId)?.name ??
                        null
                      }
                      color={drawColor}
                      onColorChange={setDrawColor}
                      onUndo={routeDraft.undo}
                      onClear={routeDraft.clear}
                      onReverse={routeDraft.reverse}
                      routeHover={routeHover}
                      // Editing keeps the name it already has; naming belongs to
                      // CREATING a route.
                      onSave={() => {
                        const existing = routes.find(
                          (r) => r.id === editingRouteId,
                        );
                        if (existing) void saveDrawnRoute(existing.name);
                        else setNamingRoute(true);
                      }}
                      onCancel={requestCancelRoute}
                      saving={savingRoute}
                      snapMode={snapMode}
                      onSnapModeChange={setSnapMode}
                    />
                  ) : null
                }
                measurePanel={
                  measuring ? (
                    <MeasurePanel
                      points={routeDraft.points}
                      anchorCount={routeDraft.draft.anchors.length}
                      canUndo={routeDraft.canUndo}
                      atCap={routeDraft.atCap}
                      onUndo={routeDraft.undo}
                      onClear={() => routeDraft.reset()}
                      onClose={() => setActivePanel(null)}
                      snapMode={snapMode}
                      onSnapModeChange={setSnapMode}
                    />
                  ) : null
                }
                places={places}
                placesState={placesState}
                placesError={placesError}
                placesTotal={placesTotal}
                sharedPlaces={sharedPlaces}
                onAddPlace={() => setShowAdd(true)}
                onOpenUnifiedImport={() => setShowUnifiedImport(true)}
                onImportWay={openWayImportPicker}
                onImportFile={importWayFile}
                importRunning={wayImportRunning}
                onSharePlaces={(ids) => openSelection(ids, "share")}
                onExportPlaces={(ids) => openSelection(ids, "export")}
                onMakeMap={makeMap}
                sharpenFor={sharpenFor}
                onHoverPlace={placeHighlight.set}
                onFiltersOpenChange={setSidebarSheetOpen}
                onRefetch={refetch}
                filters={filters}
                onChangeFilters={setFilters}
                onDrawFilterArea={startFilterAreaSelection}
                onFilterToMapView={() => {
                  const bounds = mapBoundsRef.current;
                  if (bounds) setFilters({ ...filters, area: bounds });
                }}
                openFiltersRequested={openFiltersRequested}
                onOpenFiltersConsumed={consumeOpenFilters}
                onQuotaChanged={refetchCurrentUser}
                onWaysChanged={() => {
                  refetchStandaloneFiles();
                  refetchPlaceTracks();
                }}
                mapCenter={mapCenter}
                currentUser={currentUser}
                currentUserError={currentUserError}
                onRetryCurrentUser={refetchCurrentUser}
                onCurrentUserChange={applyCurrentUser}
                friends={friends}
                friendRequests={friendRequests}
                onRefetchFriends={refetchFriends}
                onRefetchPlans={refetchPlans}
                onRefetchShared={refetchShared}
                notifications={notifications}
                notificationsLoaded={notificationsLoaded}
                notificationsError={notificationsError}
                notificationsTotal={notificationsTotal}
                onRefetchNotifications={refetchNotifications}
                onOverrideNotificationRead={overrideNotificationRead}
                setSelectedPlaceID={setSelectedPlaceID}
                setActivePanel={setActivePanel}
                place={place}
                isOwnedPlace={isOwnedPlace}
                placeVerbRequest={placeVerbRequest}
                setPlaceVerbRequest={setPlaceVerbRequest}
                onPickCoords={startPickingCoords}
                pickingCoords={pickingCoords}
                mapView={mapBounds}
                onCancelPickCoords={cancelPickingCoords}
                tripLogs={tripLogs}
                selectedTripLogId={selectedTripLogId}
                setSelectedTripLogId={setSelectedTripLogId}
                tripLogsTotal={tripLogsTotal}
                tripLogsState={tripLogsState}
                tripLogsError={tripLogsError}
                onRefetchTripLogs={refetchAfterTripWrite}
                customFieldDefs={customFieldDefs}
                onCustomFieldDefsChange={setCustomFieldDefs}
                placeCustomFieldDefs={placeCustomFieldDefs}
                onPlaceCustomFieldDefsChange={setPlaceCustomFieldDefs}
                placeTypes={placeTypes}
                onPlaceTypesChange={setPlaceTypes}
                hiddenForMap={mapInteractionActive}
                popPage={popPage}
                backLabel={backLabel}
              />
            </ShowOnMapContext.Provider>
          </RouteFileContext.Provider>
        </div>
        {/* A phone's page covers the map; the map stays mounted under it but is
          out of reach of the keyboard and of assistive tech. A drawing tool's
          sheet and a map flow leave it live. */}
        <main id="main-content" className={classes.main} inert={pageCoversMap}>
          <h1 className={classes.visuallyHidden}>{t`Logjam place map`}</h1>
          <Map
            filters={planOnMap ? emptyFilters : filters}
            // An open plan's things are drawn whatever the layer switches say;
            // the switches go on deciding the user's own, shown beside them
            // dimmed (`mutedIds`).
            places={
              planOnMap
                ? [...planMapPlaces, ...(mineShown.places ? places : [])]
                : places
            }
            sharedPlaces={!planOnMap || mineShown.places ? sharedPlaces : []}
            showPlaces={showPlaces || !!planOnMap}
            // One overlay for every line, so nothing has to be partitioned by
            // ownership on the way to the map any more.
            showWays={showWays || !!planOnMap}
            showGauges={showGauges && gaugesHere}
            onShowGauges={() => setShowGauges(true)}
            showMgaGrid={showMgaGrid}
            placeTracks={!planOnMap || mineShown.ways ? placeTracks : []}
            standaloneTracks={
              !planOnMap || mineShown.ways ? standaloneTracks : []
            }
            routes={
              planOnMap
                ? [...planMapRoutes, ...(mineShown.ways ? routes : [])]
                : routes
            }
            mutedIds={mutedIds}
            searchSelects={!planOnMap && !mapFlowActive}
            searchOpensGauge={!mapFlowActive}
            routeHover={routeHover}
            routeFile={routeFile.features}
            selectRoute={(id, at) => {
              const planRoute = planPressed(planOnMap, "route", id);
              if (planRoute) return openPlanItem(planRoute);
              const route = routes.find((r) => r.id === id);
              if (!route) return;
              const way = wayFromRoute(
                route,
                currentUser?.id ?? null,
                sharedPlaceIds,
              );
              if (isNarrow) openPress({ kind: "way", way, at });
              else openWay(way);
            }}
            onAddPlaceAt={(point) => {
              setAddPlaceAt(point);
              setShowAdd(true);
            }}
            // The point is the measurement's first, as a press on the map there
            // would have made it.
            onMeasureFrom={startMeasuring}
            onDrawRouteFrom={startDrawingRoute}
            selectTrack={(mediaId, at) => {
              const way = allWays.find(
                (each) => each.kind !== "route" && each.id === mediaId,
              );
              if (!way) return;
              if (isNarrow) openPress({ kind: "way", way, at });
              else openWay(way);
            }}
            drawingRoute={drawingRoute || measuring}
            measuring={measuring}
            // A measurement has no colour of its own: it draws in the accent.
            drawColor={measuring ? undefined : (drawColor ?? undefined)}
            drawPoints={routeDraft.points}
            drawAnchorIndices={routeDraft.anchorIndices}
            draft={routeDraft.draft}
            editingRouteId={editingRouteId}
            snapMode={snapMode}
            onDrawPointAdd={routeDraft.addAnchor}
            onDrawSnap={routeDraft.applySnap}
            onDrawPointMove={routeDraft.moveAnchorAt}
            onDrawPointDelete={routeDraft.deleteAnchorAt}
            onDrawPointInsert={routeDraft.insertAnchorAt}
            selectPlace={(id) => {
              const planPlace = planPressed(planOnMap, "place", id);
              if (planPlace) return openPlanItem(planPlace);
              const pin = allPlaces.find((each) => each.id === id);
              if (isNarrow && pin) {
                openPress({
                  kind: "place",
                  id: pin.id,
                  at: [pin.longitude, pin.latitude],
                });
                return;
              }
              // A pin opens the place, wherever you pressed it from.
              setSelectedPlaceID(id);
              setActivePanel("place-detail");
            }}
            selectPoint={(placeId, pointId) => {
              const planPlace = planPressed(planOnMap, "place", placeId);
              if (planPlace) return openPlanItem(planPlace);
              closePressed();
              setPointFocus({ placeId, pointId });
              // No fly to the place: the user is looking at the point.
              setSelectedPlaceIDRaw(placeId);
              setActivePanel("place-detail");
            }}
            // A place's page, or a place opened inside a plan.
            openPlaceId={
              routePage?.panel === "place-detail"
                ? routePage.placeId
                : routePage?.panel === "plan-detail" &&
                    routePage.planViewing?.kind === "place"
                  ? routePage.planViewing.id
                  : null
            }
            pickingCoords={pickingCoords}
            onCoordsPicked={handleCoordsPicked}
            onCancelPickCoords={cancelPickingCoords}
            selectingFilterArea={selectingFilterArea}
            onFilterAreaSelected={(bbox) => {
              setSelectingFilterArea(false);
              setFilters({ ...filters, area: bbox });
              // Straight back to where the button was, with the filters open — the
              // panel was closed to uncover the map, not dismissed.
              setActivePanel("places");
              setOpenFiltersRequested(true);
            }}
            onMapBoundsChange={(bounds) => {
              mapBoundsRef.current = bounds;
              setMapBounds(bounds);
              setBasemapView((prev) => viewForBasemaps(prev, bounds));
              setViewRegion((previous) => nextViewRegion(previous, bounds));
            }}
            selectingBbox={boxFor(boxPick) !== null}
            onBboxSelected={(bbox) => {
              if (boxFor(boxPick) === "export") {
                setPendingExportBox(bbox);
                setBoxPick((pick) => endBox(pick, "export"));
                setShowGeoPdf(true);
                return;
              }
              setPendingTopoBbox(bbox);
              setBoxPick((pick) => endBox(pick, "topo"));
              setShowTopo(true);
            }}
            onBboxCancelled={
              boxFor(boxPick) === "export" ? cancelExportBox : cancelTopoBox
            }
            onBasemapHealth={setBasemapHealth}
            topoLayers={mapTopoLayers}
            region={viewRegion}
            terrainAreas={routedAreas}
            slopeBands={slopeBands.drawn}
            coverageCarrier={carrierHere}
            storedCoverageCarrier={coverageCarrier}
            weather={mapWeather}
            activeLayerId={mapLayerId}
            selectingGeoPdfExtent={selectingGeoPdfExtent}
            geoPdfPaperAspect={geoPdfPaperAspect}
            geoPdfPaperDimensions={geoPdfPaperDimensions}
            geoPdfInitialExtent={geoPdfInitialExtent}
            geoPdfInitialScale={geoPdfInitialScale}
            onGeoPdfExtentConfirmed={(extent, scale) => {
              setPendingGeoPdfExtent(extent);
              setPendingGeoPdfScale(scale);
              setSelectingGeoPdfExtent(false);
              setShowGeoPdf(true);
            }}
            onGeoPdfExtentCancelled={cancelGeoPdfExtent}
            onMapViewChange={(view) => setMapCenter(view)}
            initialView={mapCenter}
            homeView={accountRegion(currentUser?.uiPreferences).view}
            topoFlyTarget={topoFlyTarget}
            onTopoFlyConsumed={() => setTopoFlyTarget(null)}
            flyToPlace={flyToPlace}
            onFlyToPlaceConsumed={() => setFlyToPlace(null)}
            // The page is out of sight while the UI is dimmed for a pick, so
            // the map is measured from its own edge then: the pick's pill and
            // Cancel centre on what shows. (A topo pick leaves it up.)
            panelOpen={activePanel !== null && !dimUI}
            pageCoversMap={pageCoversMap}
            pinSheet={pinSheet}
            toolsLocked={pickingCoords && !toolPick}
            sheetOpen={sidebarSheetOpen}
            placeHighlight={placeHighlight}
            placeTypes={placeTypes}
            layersButton={
              <MapButton
                ref={layersButtonRef}
                icon="layers"
                label={t`Layers`}
                expanded={layersOpen}
                onClick={() => setLayersOpen((open) => !open)}
              />
            }
            mapToolActions={mapToolActions}
            notices={notices}
            flyToBounds={flyToBounds}
            onFlyToBoundsConsumed={() => setFlyToBounds(null)}
            onTopoSourceUnavailable={handleTopoSourceUnavailable}
          />
        </main>

        {wayImportInput}
        <LayersPopover
          onImportFile={openWayImportPicker}
          open={layersOpen}
          onClose={() => setLayersOpen(false)}
          anchorRef={layersButtonRef}
          startView={layersStartView}
          sharpenedLoaded={completedTopoJobsLoaded}
          activeTopoJobs={activeTopoJobs}
          friends={friends}
          onSharpen={() => setShowTopo(true)}
          onExportArea={(job) => {
            const bounds = job.footprint && footprintBounds(job.footprint);
            if (bounds) makeMap(bounds, "geopdf");
          }}
          onFlyToArea={setTopoFlyTarget}
          onRefetchCompletedTopoJobs={refetchCompletedTopoJobs}
          onDismissActiveJob={handleDismissActiveTopoJob}
          onQuotaChanged={refetchCurrentUser}
          showPlaces={showPlaces}
          setShowPlaces={setShowPlaces}
          showWays={showWays}
          setShowWays={setShowWays}
          showGauges={showGauges}
          gaugesHere={gaugesHere}
          setShowGauges={setShowGauges}
          showMgaGrid={showMgaGrid}
          setShowMgaGrid={setShowMgaGrid}
          placeCount={places.length + sharedPlaces.length}
          wayCount={showWays ? wayCount : null}
          completedTopoJobs={completedTopoJobs}
          baseLayers={baseLayers}
          activeLayerId={activeLayerId}
          onActiveLayerChange={setActiveLayerId}
          unavailableBasemaps={downBasemaps}
          onBasemapHealth={setBasemapHealth}
          terrainLayers={terrainLayers}
          onTerrainLayerChange={setTerrainLayer}
          coverageCarrier={coverageCarrier}
          onCoverageCarrierChange={setCoverageCarrier}
          weatherLayer={weatherLayerKey}
          onWeatherLayerChange={setWeatherLayer}
          weatherTotals={
            weatherMap.state.status === "ready"
              ? weatherTotalsNow(weatherMap.state.file, weatherMap.now)
              : null
          }
          slopeBands={slopeBands.bands}
          onSlopeBandsChange={slopeBands.setBands}
          mapView={mapCenter}
          mapBounds={mapBounds}
          region={viewRegion}
        />

        <PlanInviteLinkDialog
          enabled={loadsUserData}
          onOpenPlan={(id, invited) => {
            refetchPlans();
            openPlan(id, "writeUp", invited);
          }}
          onShowPlans={() => {
            refetchPlans();
            handlePanelChange("plans");
          }}
        />
        <FriendInviteDialog
          enabled={loadsUserData}
          onFriended={() => {
            refetchFriends();
            // A request waiting between the two is accepted by the link, and
            // its Inbox row is gone on the server.
            refetchNotifications();
          }}
        />

        <ConfirmDialog
          open={routeConfirm === "cancel"}
          copy={abandonRoute}
          onConfirm={() => {
            setRouteConfirm(null);
            cancelDrawingRoute();
          }}
          onClose={() => {
            // Keeping the route also drops whatever was waiting on its discard.
            afterRouteCancel.current = null;
            setRouteConfirm(null);
          }}
        />

        {displaceConfirm.dialog}

        <RouteNameDialog
          open={namingRoute}
          initialName={routes.find((r) => r.id === editingRouteId)?.name ?? ""}
          busy={savingRoute}
          onSave={(name) => void saveDrawnRoute(name)}
          onClose={() => setNamingRoute(false)}
        />

        {selectingFilterArea && (
          <div className={classes.selectAllButtons}>
            <Button
              compact
              variant="filled"
              onClick={cancelFilterAreaSelection}
            >{t`Cancel`}</Button>
          </div>
        )}

        {/* First-login onboarding choice */}
        <OnboardingChoiceDialog
          open={showOnboarding}
          canyonRegions={canyonOffersFor(currentUser?.uiPreferences)}
          onLoaded={refetch}
          onImportFiles={() => {
            setShowOnboarding(false);
            setImportedFromOnboarding(true);
            setShowUnifiedImport(true);
          }}
          onStartEmpty={() => setShowOnboarding(false)}
        />

        {/* The trip form, opened from a track's "Log a trip". Mounted only while
          it is open, so every open starts from the track it was asked for. */}
        {logTripFromTrack && (
          <TripLogDialog
            open={!pickingCoords}
            onClose={() => setLogTripFromTrack(null)}
            onSaved={() => {
              setLogTripFromTrack(null);
              refetchAfterTripWrite();
              refetchCurrentUser();
            }}
            places={places}
            fromTrack={logTripFromTrack}
            customFieldDefs={customFieldDefs}
            onCustomFieldDefsChange={setCustomFieldDefs}
            existingTripTypes={tripLogs.flatMap((trip) => trip.types)}
            onPickCoords={startPickingCoords}
            onPlaceCreated={refetch}
            mapView={mapBounds}
          />
        )}

        {/* The trip form, opened from a plan's "Start a trip log". */}
        {planTripLog?.picked && (
          <TripLogDialog
            open={!pickingCoords}
            onClose={() => setPlanTripLog(null)}
            onSaved={() => {
              setPlanTripLog(null);
              refetchAfterTripWrite();
              refetchCurrentUser();
            }}
            places={places}
            prefill={{ ...planTripLog.prefill, ...planTripLog.picked }}
            loggedAction={(trip) => {
              const { plan } = planTripLog;
              const prefill = tripPlanNextOuting(plan, trip);
              if (!prefill) return undefined;
              const logged = [...planTripLog.logged, ...trip.placeIds];
              const left = tripPlanUnloggedPlaces(plan.places, places, logged);
              return {
                label: TRIP_PLAN_PAGE.copy.tripLogAnother,
                // Never over a form already open from the plan.
                onPress: () =>
                  setPlanTripLog(
                    (open) =>
                      open ?? {
                        plan,
                        prefill,
                        logged,
                        picked:
                          left.length > 0
                            ? null
                            : { placeIds: [], placeTypeIds: [] },
                      },
                  ),
              };
            }}
            customFieldDefs={customFieldDefs}
            onCustomFieldDefsChange={setCustomFieldDefs}
            existingTripTypes={tripLogs.flatMap((trip) => trip.types)}
            onPickCoords={startPickingCoords}
            onPlaceCreated={refetch}
            mapView={mapBounds}
          />
        )}
        {planTripLog && !planTripLog.picked && (
          <PlanTripLogPlacesDialog
            places={tripPlanUnloggedPlaces(
              planTripLog.plan.places,
              places,
              planTripLog.logged,
            )}
            own={places}
            onClose={() => setPlanTripLog(null)}
            onDone={(placeIds, placeTypeIds) =>
              setPlanTripLog({
                ...planTripLog,
                picked: { placeIds, placeTypeIds },
              })
            }
          />
        )}

        {/* Unified file importer (places + logbooks) */}
        <UnifiedImportDialog
          open={(showUnifiedImport || waypointImport != null) && !pickingCoords}
          waypoints={waypointImport}
          onWaysRemoved={refetchStandaloneFiles}
          onWayFile={(file) => {
            // A file that saves nothing puts the user back where they were, so
            // importedFromOnboarding stays until something is saved.
            const taken = importFromPlaces(file, () =>
              setShowUnifiedImport(true),
            );
            if (taken) setShowUnifiedImport(false);
            return taken;
          }}
          onClose={() => {
            setShowUnifiedImport(false);
            setWaypointImport(null);
            setImportedFromOnboarding(false);
          }}
          onBack={
            importedFromOnboarding
              ? () => {
                  setShowUnifiedImport(false);
                  setWaypointImport(null);
                  setImportedFromOnboarding(false);
                  setShowOnboarding(true);
                }
              : undefined
          }
          places={places}
          customFieldDefs={customFieldDefs}
          onCustomFieldDefsChange={setCustomFieldDefs}
          placeCustomFieldDefs={placeCustomFieldDefs}
          placeTypes={placeTypes}
          currentUser={currentUser}
          onRefetchPlaces={refetch}
          onRefetchTripLogs={refetchTripLogs}
          onPickCoords={startPickingCoords}
          mapView={mapBounds}
        />

        {/* Add place dialog */}
        <PlaceDialog
          place={null}
          newPlaceWays={{
            routes,
            currentUserId: currentUser?.id ?? null,
            onRoutesChanged: refetchRoutes,
            onQuotaChanged: refetchCurrentUser,
          }}
          open={showAdd && !pickingCoords}
          initialCoords={addPlaceAt}
          onClose={() => {
            setShowAdd(false);
            setAddPlaceAt(null);
          }}
          onSaved={refetch}
          onPickCoords={startPickingCoords}
          onCancelPickCoords={cancelPickingCoords}
          customFieldDefs={placeCustomFieldDefs}
          onCustomFieldDefsChange={setPlaceCustomFieldDefs}
          placeTypes={placeTypes}
          mapView={mapBounds}
        />

        <SelectedPlacesDialog
          open={selectedAreaPlaceIds.length > 0}
          mode={selectionMode}
          selectedPlaces={selectedAreaPlaces}
          placeCustomFieldDefs={placeCustomFieldDefs}
          placeTypes={placeTypes}
          availablePlaces={allPlaces}
          ownedPlaceIds={ownedPlaceIds}
          friends={friends}
          onClose={() => setSelectedAreaPlaceIds([])}
          onRemovePlace={(id) =>
            setSelectedAreaPlaceIds((ids) => ids.filter((x) => x !== id))
          }
          onAddPlace={(id) =>
            setSelectedAreaPlaceIds((ids) =>
              ids.includes(id) ? ids : [...ids, id],
            )
          }
        />
      </div>
    </CurrentUserIdContext.Provider>
  );
}

export default App;
