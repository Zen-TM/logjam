import { useCallback, useRef, useState, type ReactNode } from "react";
import { useIsMobile } from "../../useIsMobile";
import { tabOf } from "./navItems";
import BottomSheet from "./BottomSheet";
import type { SheetSnap } from "./BottomSheet";
import {
  DRAFT_PEEK_REVEAL_PX,
  closeAsksFirst,
  isDraftPanel,
  hasNoCloseOnPhone,
  PANEL_TITLES,
  waitsOnAccount,
  type LogsView,
  type PanelId,
} from "./panels";
import type {
  TPlace,
  TFilters,
  TFriend,
  TFriendRequest,
  TNotification,
  TTripLog,
  TUser,
  TRoute,
  PlaceTrack,
  TPlaceType,
} from "../../placeUtils";
import type {
  RegionBbox,
  SharpenOffer,
  StandaloneFile,
  ScopedCustomFieldDef,
} from "@logjam/shared";
import type { LonLatBox } from "@logjam/shared";
import type { GeoJsonPolygonal } from "../dialogs/TopoDialog";
import {
  accountRegion,
  canyonOffersFor,
  gradeSystemOfView,
  TRIPS_LIST,
  type LoadState,
  type NotificationPlanTarget,
  t,
} from "@logjam/shared";
import { PanelBackContext, PanelCloseContext } from "../../ui/Hero";
import { useListKeys } from "../../ui/useListKeys";
import { usePanelFocus } from "../../ui/usePanelFocus";
import classes from "./SidebarPanel.module.css";
import PlacesPanel, { type MapKind } from "./panels/PlacesPanel";
import FriendsPanel from "./panels/FriendsPanel";
import NotificationsPanel from "./panels/NotificationsPanel";
import PlaceDetailPanel from "./panels/PlaceDetailPanel";
import TripDetailPanel from "./panels/TripDetailPanel";
import { placesBounds } from "./panels/placesModel";
import type { WebPlaceVerbId } from "./panels/placeVerbMenu";
import RoutesPanel from "./panels/RoutesPanel";
import type { WayItem } from "./panels/waysModel";
import type { WayVerbId } from "./panels/wayActions";
import AccountPanel from "./panels/AccountPanel";
import AccountFailedPanel from "./panels/AccountFailedPanel";
import SettingsPanel from "./panels/SettingsPanel";
import TripLogsPanel from "./panels/TripLogsPanel";
import AnalyticsPanel from "./panels/AnalyticsPanel";

/** The page's body: where its keys and its focus moves live. Mounted only while
 *  a panel is open, so its listeners have an element to attach to. */
function PanelBody({
  children,
  rootBack,
}: {
  children: ReactNode;
  /** The panel draws its own back arrow (More's), under any page's. */
  rootBack: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  usePanelFocus(ref);
  useListKeys(ref);
  return (
    <div
      ref={ref}
      className={classes.panelBody}
      data-root-back={rootBack ? "" : undefined}
    >
      {children}
    </div>
  );
}

function SidebarPanel({
  activePanel,
  onClose,
  onTopoFlyTarget,
  onShowSharpened,
  logsView,
  onLogsViewChange,
  onStartDrawingRoute,
  waysLoaded,
  // Places
  places,
  placesState,
  placesError,
  placesTotal,
  sharedPlaces,
  onAddPlace,
  onOpenUnifiedImport,
  onImportWay,
  onImportFile,
  importRunning,
  onRefetch,
  filters,
  onChangeFilters,
  onDrawFilterArea,
  onFilterToMapView,
  openFiltersRequested,
  onOpenFiltersConsumed,
  onFiltersOpenChange,
  onHoverPlace,
  onMakeMap,
  sharpenFor,
  onSharePlaces,
  onExportPlaces,
  // LiDAR
  onQuotaChanged,
  onWaysChanged,
  mapCenter,
  currentUser,
  currentUserError,
  onRetryCurrentUser,
  onCurrentUserChange,
  // Friends
  friends,
  friendRequests,
  onRefetchFriends,
  onRefetchPlans,
  onRefetchShared,
  // Notifications
  notifications,
  notificationsLoaded,
  notificationsError,
  notificationsTotal,
  onRefetchNotifications,
  onOverrideNotificationRead,
  setSelectedPlaceID,
  setActivePanel,
  // Place detail
  place,
  isOwnedPlace,
  placeVerbRequest,
  setPlaceVerbRequest,
  allRoutes,
  placeTracks,
  standaloneFiles,
  standaloneFilesError,
  onRetryStandaloneFiles,
  onOpenWay,
  onFocusBounds,
  onOpenRoute,
  onRoutesChanged,
  onOpenRouteById,
  onDrawRouteForPlace,
  onFocusPoint,
  pointFocus,
  onPointFocused,
  wayDetail,
  morePanel,
  plansPanel,
  planDetail,
  onOpenPlan,
  drawPanel,
  measurePanel,
  currentUserId,
  onPickCoords,
  pickingCoords,
  mapView,
  onCancelPickCoords,
  // Trip logs
  tripLogs,
  selectedTripLogId,
  setSelectedTripLogId,
  tripLogsTotal,
  tripLogsState,
  tripLogsError,
  onRefetchTripLogs,
  customFieldDefs,
  onCustomFieldDefsChange,
  placeCustomFieldDefs,
  onPlaceCustomFieldDefsChange,
  placeTypes,
  onPlaceTypesChange,
  // A map flow (a pick, a frame, a box) has the map to itself.
  hiddenForMap,
  popPage,
  backLabel,
}: {
  activePanel: PanelId | null;
  onClose: () => void;
  onTopoFlyTarget: (footprint: GeoJsonPolygonal) => void;
  /** Opens the Layers popover on Terrain → Sharpened areas. */
  onShowSharpened: () => void;
  logsView: LogsView;
  onLogsViewChange: (view: LogsView) => void;
  onStartDrawingRoute: () => void;
  /** False until all three of Ways' fetches settle. */
  waysLoaded: boolean;
  // Places
  places: TPlace[];
  placesState: LoadState;
  placesError: string | null;
  placesTotal: number | null;
  sharedPlaces: TPlace[];
  onAddPlace: () => void;
  onOpenUnifiedImport: () => void;
  /** Opens the picker for a GPX, KML or GeoJSON file (Ways). */
  onImportWay: () => void;
  /** Saves a file a friend sent as a Way, from its Inbox row. */
  onImportFile: (file: File, sentBy: string | null) => boolean;
  /** Whether an import is running, so another can't be taken. */
  importRunning: () => boolean;
  onRefetch: () => void;
  filters: TFilters;
  onChangeFilters: (f: TFilters) => void;
  /** Close the panel and arm the map's box-draw for the area filter. */
  onDrawFilterArea: () => void;
  /** Set the area filter to whatever the map is currently showing. */
  onFilterToMapView: () => void;
  /** Places should open its filter sheet on arrival (back from drawing an area). */
  openFiltersRequested: boolean;
  onOpenFiltersConsumed: () => void;
  onFiltersOpenChange: (open: boolean) => void;
  onHoverPlace: (id: string | null) => void;
  onMakeMap: (bounds: RegionBbox, kind: MapKind) => void;
  /** What sharpening offers for a box, else for the ground the map shows. */
  sharpenFor: (box: RegionBbox | null) => SharpenOffer;
  onSharePlaces: (ids: string[]) => void;
  onExportPlaces: (ids: string[]) => void;
  onQuotaChanged: () => void;
  onWaysChanged: () => void;
  /** Where the map is looking, or null before it has moved. */
  mapCenter: { lat: number; lng: number } | null;
  currentUser: TUser | null;
  /** Set when the signed-in user's own record failed to load — the one fetch
   *  the Account page has no fallback for. */
  currentUserError: string | null;
  onRetryCurrentUser: () => void;
  onCurrentUserChange: (user: TUser) => void;
  // Friends
  friends: TFriend[];
  friendRequests: TFriendRequest[];
  onRefetchFriends: () => void;
  onRefetchPlans: () => void;
  onRefetchShared: () => void;
  // Notifications
  notifications: TNotification[];
  /** False until the first fetch settles — an empty inbox before then is not
   *  "Nothing yet". */
  notificationsLoaded: boolean;
  notificationsError: string | null;
  notificationsTotal: number | null;
  onRefetchNotifications: () => void;
  onOverrideNotificationRead: (ids: string[], read: boolean | null) => void;
  setSelectedPlaceID: (id: string | null) => void;
  setActivePanel: (panel: PanelId | null) => void;
  // Place detail
  place: TPlace | undefined;
  isOwnedPlace: boolean;
  /** A verb pressed on a place's row, or on its pin's sheet on a phone, that
   *  its page has to run (a form, a confirm). Consumed, not counted, like
   *  `openFiltersRequested`; App's, because the map's sheet asks too. */
  placeVerbRequest: { id: WebPlaceVerbId } | null;
  setPlaceVerbRequest: (request: { id: WebPlaceVerbId } | null) => void;
  // Ways
  allRoutes: TRoute[];
  placeTracks: PlaceTrack[];
  standaloneFiles: StandaloneFile[];
  standaloneFilesError: string | null;
  onRetryStandaloneFiles: () => void;
  /** Open a way's page, centring the map on it; `verb` arms one of its actions. */
  onOpenWay: (way: WayItem, verb?: WayVerbId) => void;
  /** Fit the map to a box without opening anything. */
  onFocusBounds: (bounds: [number, number, number, number]) => void;
  onOpenRoute: (route: TRoute) => void;
  onRoutesChanged: () => void;
  /** Open a route's page by id (an Inbox row); false when it is gone. */
  onOpenRouteById: (routeId: string) => Promise<boolean>;
  onDrawRouteForPlace: (placeId: string) => void;
  onFocusPoint: (latitude: number, longitude: number) => void;
  pointFocus: { placeId: string; pointId: string } | null;
  onPointFocused: () => void;
  /**
   * The open way's page and the route tool, built by App because App owns the
   * draft and the selection. Passed as nodes rather than as the fourteen props
   * each would otherwise thread through this shell — the same shape
   * `layersButton` and `notices` already take.
   */
  wayDetail: ReactNode;
  /** Plans and a plan's page, built by App, which owns the plan list (the nav
   *  badge reads it) and the open plan (the map will draw it). */
  plansPanel: ReactNode;
  /** Narrow web's More page, built by App (it owns the badge counts and the plans). */
  morePanel: ReactNode;
  planDetail: ReactNode;
  onOpenPlan: (target: NotificationPlanTarget) => void;
  drawPanel: ReactNode;
  measurePanel: ReactNode;
  currentUserId: string | null;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  pickingCoords: boolean;
  /** What the map shows now, where a short grid reference in the trip form's
   *  new place reads (`PositionField`). */
  mapView?: LonLatBox | null;
  onCancelPickCoords: () => void;
  // Trip logs
  tripLogs: TTripLog[];
  selectedTripLogId: string | null;
  setSelectedTripLogId: (id: string | null) => void;
  tripLogsTotal: number | null;
  /** False until the first trip fetch settles. */
  tripLogsState: LoadState;
  tripLogsError: string | null;
  onRefetchTripLogs: (saved?: TTripLog) => void;
  customFieldDefs: ScopedCustomFieldDef[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  placeCustomFieldDefs: ScopedCustomFieldDef[];
  placeTypes: TPlaceType[];
  onPlaceTypesChange: (types: TPlaceType[]) => void;
  onPlaceCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  /** A map flow is under way. A phone hides the page (it stays mounted, with
   *  its scroll, filters and selection) and a drawing tool's sheet drops to its
   *  peek, until the flow ends. */
  hiddenForMap: boolean;
  /** Back out of a pushed page to what it was opened from; false when there
   *  is nothing to go back to and the page goes to its list. */
  popPage: () => boolean;
  /** What the arrow of a pushed page says, from where it goes. */
  backLabel: string | undefined;
}) {
  const isMobile = useIsMobile();
  // A drawing tool's sheet is the one BottomSheet left: a card over the map at
  // its peek. A page is not a sheet; it fills the phone (`.page`).
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>("peek");
  // Remember the snap to restore to once a map flow ends.
  const [snapBeforePeek, setSnapBeforePeek] = useState<SheetSnap>("peek");
  // Follows hiddenForMap, during render: a flow remembers the snap and drops to
  // peek; its end restores it.
  const [collapsedToPeek, setCollapsedToPeek] = useState(false);
  if (hiddenForMap !== collapsedToPeek) {
    setCollapsedToPeek(hiddenForMap);
    if (hiddenForMap) {
      setSnapBeforePeek(sheetSnap);
      setSheetSnap("peek");
    } else {
      setSheetSnap(snapBeforePeek);
    }
  }

  // An armed drawing tool opens at its peek: its work is on the map, and the
  // sheet keeps only what is read while drawing.
  const [shownPanel, setShownPanel] = useState(activePanel);
  if (activePanel !== shownPanel) {
    setShownPanel(activePanel);
    if (!hiddenForMap && isDraftPanel(activePanel)) setSheetSnap("peek");
  }

  // The same two calls PlacesPanel and the inbox make. Handed to the waypoint
  // and route surfaces so a row that is only visible BECAUSE of a shared place
  // can send the user to the place that brought it — the one place its share
  // can actually be removed.
  const openPlaceDetail = useCallback(
    (placeId: string) => {
      setSelectedPlaceID(placeId);
      setActivePanel("place-detail");
    },
    [setSelectedPlaceID, setActivePanel],
  );

  // The same pair for a trip: its page is where a trip is READ, and every
  // surface that lists one opens it the same way.
  const openTripDetail = (tripLogId: string) => {
    setSelectedTripLogId(tripLogId);
    setActivePanel("trip-detail");
  };

  if (!activePanel) return null;

  // The panel's accessible name. Every page draws its own hero now, so this
  // titles the landmark and nothing else — place-detail computes it for the
  // same reason, after losing its header.
  const title =
    activePanel === "place-detail" && place
      ? place.name
      : PANEL_TITLES[activePanel];

  // Focus follows the step: back out of Stats, onto the button that opened it
  // (DESIGN.md).
  const backToLogs = () => {
    onLogsViewChange("logs");
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          `aside button[aria-label="${TRIPS_LIST.copy.stats}"]`,
        )
        ?.focus(),
    );
  };

  const accountFailed =
    !currentUser && currentUserError !== null && waitsOnAccount(activePanel);
  const placesGradeSystem = gradeSystemOfView(
    mapCenter ? [mapCenter.lng, mapCenter.lat] : null,
    currentUser?.uiPreferences,
  );

  // A More destination's own hero has its back arrow go to More (a plan's page
  // and the views inside a page give their own `onBack`).
  const backToMore =
    isMobile && activePanel !== "more" && tabOf(activePanel) === "more"
      ? { onBack: () => setActivePanel("more"), label: t`Back to More` }
      : null;

  // Every hero in a panel draws the ×, and it does what the rail icon does,
  // except on a phone's tab roots and pushed pages: the tab bar and the back
  // arrow leave those, as on Logjam GPS.
  const panelContent = (
    <PanelCloseContext.Provider
      value={isMobile && hasNoCloseOnPhone(activePanel) ? null : onClose}
    >
      <PanelBackContext.Provider value={backToMore}>
        <PanelBody rootBack={backToMore !== null}>
          {activePanel && accountFailed ? (
            <AccountFailedPanel
              panel={activePanel}
              onRetry={onRetryCurrentUser}
            />
          ) : null}
          {!accountFailed && activePanel === "places" && (
            <PlacesPanel
              places={places}
              placesState={placesState}
              placesError={placesError}
              placesTotal={placesTotal}
              sharedPlaces={sharedPlaces}
              friends={friends}
              placeTypes={placeTypes}
              onPlaceTypesChange={onPlaceTypesChange}
              placeCustomFieldDefs={placeCustomFieldDefs}
              onPlaceCustomFieldDefsChange={onPlaceCustomFieldDefsChange}
              filters={filters}
              onChangeFilters={onChangeFilters}
              onAddPlace={onAddPlace}
              onOpenUnifiedImport={onOpenUnifiedImport}
              onRefetch={onRefetch}
              onQuotaChanged={onQuotaChanged}
              onDrawFilterArea={onDrawFilterArea}
              onFilterToMapView={onFilterToMapView}
              openFiltersRequested={openFiltersRequested}
              onOpenFiltersConsumed={onOpenFiltersConsumed}
              onFiltersOpenChange={onFiltersOpenChange}
              setSelectedPlaceID={setSelectedPlaceID}
              setActivePanel={setActivePanel}
              onHoverPlace={onHoverPlace}
              onMakeMap={onMakeMap}
              sharpenFor={sharpenFor}
              onSharePlaces={onSharePlaces}
              onExportPlaces={onExportPlaces}
              onPlaceVerb={(id) => setPlaceVerbRequest({ id })}
              canyonRegions={canyonOffersFor(currentUser?.uiPreferences)}
              gradeSystem={placesGradeSystem}
              uiPreferences={currentUser?.uiPreferences}
            />
          )}
          {!accountFailed && activePanel === "friends" && (
            <FriendsPanel
              leaderboardOptIn={
                currentUser?.uiPreferences?.leaderboardOptIn ?? false
              }
              accountRegion={accountRegion(currentUser?.uiPreferences)}
              friends={friends}
              friendRequests={friendRequests}
              onRefetchFriends={onRefetchFriends}
              onRefetchShared={onRefetchShared}
              onRefetchNotifications={onRefetchNotifications}
            />
          )}
          {!accountFailed && activePanel === "inbox" && (
            <NotificationsPanel
              notifications={notifications}
              notificationsLoaded={notificationsLoaded}
              notificationsError={notificationsError}
              notificationsTotal={notificationsTotal}
              onRefetchNotifications={onRefetchNotifications}
              onOverrideRead={onOverrideNotificationRead}
              onRefetchFriends={onRefetchFriends}
              onRefetchPlans={onRefetchPlans}
              setSelectedPlaceID={setSelectedPlaceID}
              setActivePanel={setActivePanel}
              onTopoFlyTarget={onTopoFlyTarget}
              onOpenPlan={onOpenPlan}
              onOpenRoute={onOpenRouteById}
              onShowSharpened={onShowSharpened}
              onImportFile={onImportFile}
              importRunning={importRunning}
            />
          )}
          {!accountFailed && activePanel === "logs" && logsView === "stats" && (
            <AnalyticsPanel
              onBack={backToLogs}
              tripLogs={tripLogs}
              tripLogsTotal={tripLogsTotal}
              state={tripLogsState}
              error={tripLogsError}
              onRetry={onRefetchTripLogs}
              places={places}
              customFieldDefs={customFieldDefs}
              placeCustomFieldDefs={placeCustomFieldDefs}
              placeTypes={placeTypes}
            />
          )}
          {!accountFailed && activePanel === "logs" && logsView === "logs" && (
            <TripLogsPanel
              onOpenStats={() => onLogsViewChange("stats")}
              tripLogs={tripLogs}
              tripLogsTotal={tripLogsTotal}
              state={tripLogsState}
              error={tripLogsError}
              onRefetchTripLogs={onRefetchTripLogs}
              onOpenTrip={openTripDetail}
              onFiltersOpenChange={onFiltersOpenChange}
              customFieldDefs={customFieldDefs}
              onCustomFieldDefsChange={onCustomFieldDefsChange}
              places={places}
              onPickCoords={onPickCoords}
              pickingCoords={pickingCoords}
              mapView={mapView}
              onQuotaChanged={onQuotaChanged}
              onRefetchPlaces={onRefetch}
              onOpenUnifiedImport={onOpenUnifiedImport}
            />
          )}
          {!accountFailed && activePanel === "account" && (
            <AccountPanel
              currentUser={currentUser}
              error={currentUserError}
              onRetry={onRetryCurrentUser}
              onUserSaved={onCurrentUserChange}
            />
          )}
          {!accountFailed && activePanel === "settings" && (
            <SettingsPanel
              currentUser={currentUser}
              currentUserError={currentUserError}
              onRetryCurrentUser={onRetryCurrentUser}
              customFieldDefs={customFieldDefs}
              onCustomFieldDefsChange={onCustomFieldDefsChange}
              placeCustomFieldDefs={placeCustomFieldDefs}
              onPlaceCustomFieldDefsChange={onPlaceCustomFieldDefsChange}
              placeTypes={placeTypes}
              onPlaceTypesChange={onPlaceTypesChange}
              onCurrentUserChange={onCurrentUserChange}
            />
          )}
          {!accountFailed && activePanel === "place-detail" && (
            <PlaceDetailPanel
              place={place}
              places={places}
              isOwnedPlace={isOwnedPlace}
              friends={friends}
              onRefetch={onRefetch}
              onRefetchShared={onRefetchShared}
              onRefetchFriends={onRefetchFriends}
              onRefetchNotifications={onRefetchNotifications}
              setSelectedPlaceID={setSelectedPlaceID}
              onPickCoords={onPickCoords}
              pickingCoords={pickingCoords}
              mapView={mapView}
              onCancelPickCoords={onCancelPickCoords}
              customFieldDefs={customFieldDefs}
              onCustomFieldDefsChange={onCustomFieldDefsChange}
              placeCustomFieldDefs={placeCustomFieldDefs}
              onPlaceCustomFieldDefsChange={onPlaceCustomFieldDefsChange}
              placeTypes={placeTypes}
              onQuotaChanged={onQuotaChanged}
              onWaysChanged={onWaysChanged}
              onRefetchTripLogs={onRefetchTripLogs}
              backLabel={backLabel}
              onBack={() => {
                if (!popPage()) setActivePanel("places");
              }}
              onOpenTrip={openTripDetail}
              onMakeMap={(target, kind) => {
                const bounds = placesBounds([target]);
                if (bounds) onMakeMap(bounds, kind);
              }}
              sharpenFor={sharpenFor}
              onExportPlace={(id) => onExportPlaces([id])}
              verbRequest={placeVerbRequest}
              onVerbRequestConsumed={() => setPlaceVerbRequest(null)}
              onAfterDelete={() => setActivePanel("places")}
              routes={allRoutes}
              currentUserId={currentUserId}
              onFocusBounds={onFocusBounds}
              onOpenRoute={onOpenRoute}
              onRoutesChanged={onRoutesChanged}
              onDrawRoute={onDrawRouteForPlace}
              onFocusPoint={onFocusPoint}
              pointFocus={pointFocus}
              onPointFocused={onPointFocused}
            />
          )}
          {!accountFailed && activePanel === "trip-detail" && (
            <TripDetailPanel
              tripLog={tripLogs.find((trip) => trip.id === selectedTripLogId)}
              places={places}
              customFieldDefs={customFieldDefs}
              onCustomFieldDefsChange={onCustomFieldDefsChange}
              existingTripTypes={tripLogs.flatMap((trip) => trip.types)}
              backLabel={backLabel}
              onBack={() => {
                if (!popPage()) setActivePanel("logs");
              }}
              onOpenPlace={openPlaceDetail}
              onRefetchTripLogs={onRefetchTripLogs}
              onRefetchPlaces={onRefetch}
              onQuotaChanged={onQuotaChanged}
              onPickCoords={onPickCoords}
              pickingCoords={pickingCoords}
              mapView={mapView}
              onAfterDelete={() => setActivePanel("logs")}
            />
          )}
          {!accountFailed && activePanel === "way-detail" && wayDetail}
          {activePanel === "more" && morePanel}
          {!accountFailed && activePanel === "plans" && plansPanel}
          {!accountFailed && activePanel === "plan-detail" && planDetail}
          {!accountFailed && activePanel === "way-draw" && drawPanel}
          {!accountFailed && activePanel === "measure" && measurePanel}
          {!accountFailed && activePanel === "ways" && (
            <RoutesPanel
              routes={allRoutes}
              waysLoaded={waysLoaded}
              currentUserId={currentUserId}
              friends={friends}
              placeTracks={placeTracks}
              standaloneFiles={standaloneFiles}
              standaloneFilesError={standaloneFilesError}
              onRetryStandaloneFiles={onRetryStandaloneFiles}
              places={[...places, ...sharedPlaces]}
              sharedPlaces={sharedPlaces}
              onStartDrawingRoute={onStartDrawingRoute}
              onImportWay={onImportWay}
              onOpenWay={onOpenWay}
              onOpenPlace={openPlaceDetail}
              onWaysChanged={() => {
                onRoutesChanged();
                onWaysChanged();
                onQuotaChanged();
              }}
            />
          )}
        </PanelBody>
      </PanelBackContext.Provider>
    </PanelCloseContext.Provider>
  );

  // A drawing tool keeps a sheet over the map, at its peek.
  if (isMobile && isDraftPanel(activePanel)) {
    return (
      <BottomSheet
        snap={sheetSnap}
        onSnapChange={setSheetSnap}
        // A swipe closes what the ✕ closes, except mid-flow (the map is being
        // pressed) and for a tool whose ✕ asks first.
        onClose={
          hiddenForMap || closeAsksFirst(activePanel) ? undefined : onClose
        }
        peek
        title={title}
        peekReveal={DRAFT_PEEK_REVEAL_PX}
      >
        {panelContent}
      </BottomSheet>
    );
  }

  return (
    // The target of the "Skip to panel" link (App.tsx). On a phone the page
    // fills the screen over the map, and a map flow hides it without
    // unmounting it: `inert` takes it out of the tab order and the tree.
    <aside
      id="panel"
      tabIndex={-1}
      className={isMobile ? classes.page : classes.panel}
      aria-label={title}
      data-hidden-for-map={isMobile && hiddenForMap ? "" : undefined}
      inert={isMobile && hiddenForMap}
    >
      {panelContent}
    </aside>
  );
}

export default SidebarPanel;
