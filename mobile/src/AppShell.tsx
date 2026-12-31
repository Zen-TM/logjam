// The app shell: bottom tabs (Map / Places / Logs / Saved / More) with native
// stacks for detail screens, behind the consent gate. The More tab is a hub
// folding Inbox, Plans, Account, Friends, Sync issues and Settings off the tab
// bar.
//
// Mounts for a GUEST as well as an authenticated user. Everything that talks to
// the server is registered conditionally below — a guest starts no sync engine,
// registers no push token, fetches no user record and runs no auto-download.
// Local storage is untouched by that distinction: guest mutations still write
// the mirror and still enqueue to the outbox, which is precisely what makes
// linking an account later a flush rather than a migration.
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Linking, useWindowDimensions, View } from "react-native";
import {
  DarkTheme,
  DefaultTheme,
  createNavigationContainerRef,
  NavigationContainer,
} from "@react-navigation/native";
import * as Notifications from "expo-notifications";
import type { SignOutHandler } from "./offline/signOutConfirm";
import { announceRouteLeaveBlocked, isRouteEditing } from "./map/routeEditLock";
import {
  keepAccountSlopeBands,
  setSlopeBandsAccount,
} from "./map/slopeBandsPreference";
import { keepAccountRegions } from "./regionsPreference";
import { keepAccountUnits, useDisplayUnits } from "./unitsPreference";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import {
  currentConsentVersionOf,
  NAV_MAP,
  NAV_MORE,
  navLabel,
  isThemeSchemeId,
  language,
  needsReconsent,
  SETTINGS,
  t,
  TRIP_PLANS_LIST,
  type IconIdea,
} from "@logjam/shared";

import {
  fetchCurrentUser,
  getUnreadNotificationCount,
  recordLanguage,
  useApiQuery,
} from "./api/queries";
import { AccountStateProvider } from "./auth/AccountStateContext";
import { languageToSend } from "./languageSetting";
import type { AccountState } from "./auth/capabilities";
import { pendingDeletes } from "./notifications/pendingNotificationDeletes";
import {
  getCachedUnreadCount,
  registerInboxRefresh,
} from "./sync/notificationsCache";
import { onMirrorChanged } from "./sync/syncDb";
import { registerShellTriggers } from "./shellTriggers";
import { registerSyncTriggers } from "./sync/syncEngine";
import { makeThemed, setThemeSchemeId, useTheme, useThemeMode } from "./theme";
import { MapScreen } from "./map/MapScreen";
import { RegionDownloadScreen } from "./map/RegionDownloadScreen";
import type { BasemapId } from "./map/sourceResolver";
import { registerTopoAutoDownload } from "./offline/topoAutoDownload";
import { registerSavedGaugeHistoryRefresh } from "./gauges/savedPlaceHistories";
import { registerPlaceRegistryRefresh } from "./offline/placeRegistry";
import { canRunNow } from "./offline/networkPolicy";
import { BackgroundToast } from "./BackgroundToast";
import { ConfirmHost } from "./ConfirmHost";
import { registerForPushNotifications } from "./notifications/pushRegistration";
import { planPushRefresh } from "./notifications/planPushRefresh";
import { ongoingTapKind } from "./notifications/ongoingTap";
import { createTapIntake } from "./notifications/tapIntake";
import {
  destinationCall,
  notificationTapTarget,
  tapTargetCall,
  type DestinationTarget,
} from "./notifications/tapTarget";
import { PLACE_FOCUS_DEGREES } from "./saved/bboxOfPoints";
import { SavedScreen, type SavedItemReveal } from "./saved/SavedScreen";
import type { SavedCategory } from "./saved/savedKeys";
import { AccountScreen } from "./screens/AccountScreen";
import { PlaceDetailScreen } from "./places/PlaceDetailScreen";
import { PlacesScreen } from "./places/PlacesScreen";
import { PickPointScreen } from "./map/PickPointScreen";
import { announcePickLeaveBlocked, onPointPicker } from "./map/pickerTabLock";
import { PickAreaScreen } from "./map/PickAreaScreen";
import { readAreaPickerStart, setPickedArea } from "./map/pickedArea";
import { setPickedPoint } from "./map/pickedPoint";
import { ConsentGate } from "./screens/ConsentGate";
import { RegionStep } from "./screens/RegionStep";
import { showsRegionStep } from "./screens/regionChoice";
import { FriendsScreen } from "./screens/FriendsScreen";
import { FriendSharesScreen } from "./sharing/FriendSharesScreen";
import { LeaderboardScreen } from "./screens/LeaderboardScreen";
import { MoreScreen } from "./screens/MoreScreen";
import { NotificationsScreen } from "./screens/NotificationsScreen";
import { PlanPreview } from "./plans/PlanPreview";
import { PlanScreen } from "./plans/PlanScreen";
import { PlansScreen } from "./plans/PlansScreen";
import {
  pollPlans,
  refreshCachedPlan,
  registerPlansPoll,
} from "./plans/plansCache";
import { SettingsScreen, type SettingsPage } from "./screens/SettingsScreen";
import { DisplaySettingsScreen } from "./screens/settings/DisplaySettingsScreen";
import { MapSettingsScreen } from "./screens/settings/MapSettingsScreen";
import { NotificationSettingsScreen } from "./screens/settings/NotificationSettingsScreen";
import { OfflineSettingsScreen } from "./screens/settings/OfflineSettingsScreen";
import { RegionsSettingsScreen } from "./screens/settings/RegionsSettingsScreen";
import { PrivacySettingsScreen } from "./screens/settings/PrivacySettingsScreen";
import { SyncIssuesScreen } from "./screens/SyncIssuesScreen";
import type { MirrorTrip } from "./sync/mirrorStore";
import { LogsScreen } from "./logs/LogsScreen";
import { StatsScreen } from "./logs/StatsScreen";
import { TripDetailScreen } from "./logs/TripDetailScreen";
import {
  backLabelOf,
  Hero,
  Icon,
  LoadingState,
  tabBadgeLabel,
  tabBadgeStyle,
  TAB_BAR_TOP_PAD,
  ToastHost,
  useTabBarHeight,
} from "./ui";

function useNavigationTheme() {
  const theme = useTheme();
  const base = useThemeMode() === "dark" ? DarkTheme : DefaultTheme;
  return useMemo(
    () => ({
      ...base,
      colors: {
        ...base.colors,
        primary: theme.accent,
        background: theme.page,
        card: theme.card,
        text: theme.text,
        border: theme.line,
        notification: theme.accent,
      },
    }),
    [base, theme],
  );
}

type MapStackParams = {
  // `focus` = "show on map" from Saved, or the resolved extent of a trip's
  // route attachment (see MapScreen's `focus` prop): a bbox to fit on
  // arrival. Params only — never persisted or logged.
  MapView:
    | {
        focus?: {
          bbox: [number, number, number, number];
          nonce: number;
          /** Switch the map to this basemap on arrival — see SavedItem.focusBasemapId. */
          basemapId?: BasemapId;
          /** Which saved item this is, to toggle its layer on before flying. */
          reveal?: SavedItemReveal;
          /** It is a place's own route: turn that layer on. */
          placeRoutes?: true;
          tripRoutes?: true;
        };
        // `editRoute` = "Edit points" from Saved: arm the draw tool on an
        // existing route. An id, never geometry — the map reads the points
        // from the mirror it already has.
        editRoute?: { routeId: string; nonce: number };
        // `drawRouteFor` = "Draw one on the map": arm the pen. From a place
        // page it carries that place's id and saves onto it;
        // from Saved's add sheet the id is null and the route stands alone.
        drawRouteFor?: {
          placeId: string | null;
          /** From a plan's page: the finished route is made in it, in a colour
           *  its other ways lack. */
          planId?: string;
          planRouteColors?: string[];
          nonce: number;
        };
        // `continueTrack` = "Continue recording" from Saved: pick a finished
        // track back up. An id, never points.
        continueTrack?: { trackId: string; nonce: number };
        // `startRecording` = "Record a track" from Saved's add sheet.
        startRecording?: { nonce: number };
        // `navigatePlace` = "Navigate here" from a place's verbs. An id,
        // never a coordinate: navigation params are persisted and dumped by
        // devtools, and the map reads the point from the mirror it already has.
        navigatePlace?: { placeId: string; nonce: number };
        // `planMode` = "Show on map" from a plan: its items only, read from
        // the plans cache. An id, never the plan.
        planMode?: { planId: string; nonce: number };
      }
    | undefined;
  // Where the place form went to point at a map. A coordinate already in
  // the form arrives as params, with the id of the place being moved so the
  // picker can leave its own pin off; the answer goes back through
  // `pickedPoint.ts`.
  MapPickPoint: PickPointParams;
  MapPlaceDetail: { placeId: string; name: string };
  MapTripDetail: { trip: MirrorTrip };
  // Where the map was looking when "Save an offline map" was tapped, so
  // the download screen opens on the same ground. Params only, never persisted.
  // A plan's Save an offline map of this area passes its items' bounds.
  MapRegionDownload: RegionDownloadParams;
};

type RegionDownloadParams =
  | {
      basemapId: BasemapId;
      center: [number, number];
      zoom: number;
    }
  | { bounds: [number, number, number, number] }
  | undefined;

type PlacesStackParams = {
  PlaceList: undefined;
  PlaceDetail: { placeId: string; name: string };
  PlaceTripDetail: { trip: MirrorTrip };
  /**
   * The full-screen point picker for the add/edit form. Its ANSWER does not
   * come back through params — a place's coordinate must not be written into
   * navigation state, which persists and is dumped by devtools — it comes back
   * in memory through `places/pickedPoint.ts`. What travels here is only where
   * to open, which is a coordinate the user typed themselves and is on screen
   * in front of them.
   */
  PlacePickPoint: PickPointParams;
  /**
   * The full-screen area picker for the place filter. NOTHING travels here —
   * not even where to open. A drawn box is a region of places, which is the
   * kind of value the point picker's params comment carves out an exception
   * AGAINST: both directions go through `map/pickedArea.ts` in memory.
   */
  PlacePickArea: undefined;
};

/** Where a point picker opens: the point the form already holds, and the place
 *  being moved, whose own pin it leaves off. */
type PickPointParams =
  { latitude?: number; longitude?: number; placeId?: string } | undefined;

function pickPointParams(
  from: { latitude: number; longitude: number } | null,
  placeId?: string,
): PickPointParams {
  return from || placeId ? { ...from, placeId } : undefined;
}

function PickPointRoute({
  navigation,
  params,
}: {
  navigation: { goBack: () => void };
  params: PickPointParams;
}) {
  return (
    <PickPointScreen
      // A request may carry a place id and no coordinate (a blank form), which
      // must open with no marker.
      initialPoint={
        params?.latitude != null && params.longitude != null
          ? { latitude: params.latitude, longitude: params.longitude }
          : null
      }
      hidePlaceId={params?.placeId ?? null}
      onCancel={() => navigation.goBack()}
      onConfirm={(point) => {
        setPickedPoint(point);
        navigation.goBack();
      }}
    />
  );
}

type TripsStackParams = {
  TripList: undefined;
  /**
   * The retrospective screen, pushed from the Logs hero. `activity` scopes it
   * to one trip type — the drill-down is the SAME screen with a narrower set,
   * so a stack route carrying a tag is all the second surface needs.
   */
  TripStats: { activity?: string } | undefined;
  TripDetail: { trip: MirrorTrip };
  TripPlaceDetail: { placeId: string; name: string };
  TripPickPoint: PickPointParams;
};

type SavedStackParams = {
  // `filter` lands the screen on one category — the map's layer sheet points
  // at the regions it manages, and "All" would make the user find them again.
  // `nonce` so following the same pointer twice re-selects it.
  // `highlightKey` names ONE row to pulse on arrival: the inbox's "View in
  // Saved" knows which item its notification was about, and a filter alone does
  // not answer "which of these forty".
  SavedHome:
    | {
        filter?: SavedCategory;
        nonce?: number;
        highlightKey?: string;
        /** Open the file picker on arrival: the map's "Import a file" row. */
        startImport?: boolean;
      }
    | undefined;
  /**
   * The point picker for the "place from coordinates" form — the same screen
   * the Places stack registers, because a stack can only push its own routes
   * and the alternative is a cross-tab jump that leaves the form behind.
   * Coordinates travel IN only (where to open); the answer comes back in memory
   * through `map/pickedPoint.ts`.
   */
  SavedPickPoint: PickPointParams;
  // Saved's "Save an offline map", pushed here so Back is Saved.
  SavedRegionDownload: RegionDownloadParams;
};

type MoreStackParams = {
  MoreHome: undefined;
  // A tapped announcement push opens its message over the inbox.
  Inbox:
    | { openAnnouncement?: { announcementId: string; nonce: number } }
    | undefined;
  // Reached from a notification that refers to a place — pushed inside the
  // More stack so Back returns to the inbox, not to another tab's history.
  MorePlaceDetail: { placeId: string };
  // A plan's Save an offline map of this area, pushed here so Back is the plan.
  MoreRegionDownload: RegionDownloadParams;
  MoreTripDetail: { trip: MirrorTrip };
  // A plan left or deleted comes back here with what happened.
  Plans: { message?: { text: string; at: number } } | undefined;
  // The name rides along for the hero while the cached plan is read.
  /** `view`: the tab it opens on, People for a join request. `invited`: it
   *  opens as the invite's preview (`opensPreview`), until Join. */
  Plan: {
    planId: string;
    name: string;
    view?: "people" | "items";
    invited?: boolean;
    joined?: boolean;
    /** Said once as a toast on arrival: a route drawn for the plan was added. */
    notice?: string;
  };
  // A point picked on a map, for a plan's place or a place page's edit. The
  // answer comes back in memory through `map/pickedPoint.ts`.
  PlanPickPoint: PickPointParams;
  Account: undefined;
  Friends: undefined;
  // The per-friend sharing audit, pushed from a friend's overflow sheet. Params
  // rather than a fetch: the friendship id and the username are all the screen
  // needs, and both are already in the row that opened it.
  FriendShares: { friendshipId: string; username: string };
  Leaderboard: undefined;
  SyncIssues: undefined;
  Settings: undefined;
  // Settings sub-pages. One route each rather than one parameterised route: the
  // back stack reads Settings › Map the way the user got there.
  SettingsDisplay: undefined;
  SettingsRegions: undefined;
  SettingsMap: undefined;
  SettingsNotifications: undefined;
  SettingsOffline: undefined;
  SettingsPrivacy: undefined;
};

/** Settings root → the route that page lives at. */
const SETTINGS_ROUTES: Record<SettingsPage, keyof MoreStackParams> = {
  display: "SettingsDisplay",
  regions: "SettingsRegions",
  map: "SettingsMap",
  notifications: "SettingsNotifications",
  offline: "SettingsOffline",
  privacy: "SettingsPrivacy",
};

const MapStack = createNativeStackNavigator<MapStackParams>();
const PlacesStack = createNativeStackNavigator<PlacesStackParams>();
const TripsStack = createNativeStackNavigator<TripsStackParams>();
const SavedStack = createNativeStackNavigator<SavedStackParams>();
const MoreStack = createNativeStackNavigator<MoreStackParams>();
const Tabs = createBottomTabNavigator();

/**
 * Map focus for one place — a tight box around its point (~1 km across), which
 * is what `MapView`'s `focus` param takes. Built at navigation time and never
 * stored: a region of interest stays off the server (mobile/AGENTS.md, Privacy and battery).
 */
function placeFocus(place: {
  id?: string;
  latitude: number;
  longitude: number;
}) {
  return {
    placeId: place.id,
    bbox: [
      place.longitude - PLACE_FOCUS_DEGREES,
      place.latitude - PLACE_FOCUS_DEGREES,
      place.longitude + PLACE_FOCUS_DEGREES,
      place.latitude + PLACE_FOCUS_DEGREES,
    ] as [number, number, number, number],
    nonce: Date.now(),
  };
}

const useStackScreenOptions = makeThemed(
  (theme) =>
    ({
      headerStyle: { backgroundColor: theme.card },
      headerTintColor: theme.text,
      contentStyle: { backgroundColor: theme.page },
    }) as const,
);

// A settings page under the same in-page Hero as the rest of More.
function SettingsPageRoute({
  title,
  navigation,
  route,
  children,
}: {
  title: string;
  navigation: {
    goBack: () => void;
    getState: () => Parameters<typeof backLabelOf>[0];
  };
  route: { key: string };
  children: ReactNode;
}) {
  return (
    <View style={{ flex: 1 }}>
      <Hero
        title={title}
        onBack={() => navigation.goBack()}
        backLabel={backLabelOf(navigation.getState(), route.key)}
      />
      {children}
    </View>
  );
}

// One download screen for three stacks: the Map tab's, the Saved tab's and the
// More tab's for a plan's "Save an offline map of this area", so Back returns to
// where it was opened from, named by `backLabelOf`, instead of the Map tab.
function RegionDownloadRoute({
  navigation,
  route,
}: {
  navigation: {
    goBack: () => void;
    getState: () => Parameters<typeof backLabelOf>[0];
    getParent: () =>
      | { navigate: (name: string, params?: object) => void }
      | undefined;
  };
  route: { key: string; params?: RegionDownloadParams };
}) {
  return (
    <RegionDownloadScreen
      onBack={() => navigation.goBack()}
      backLabel={backLabelOf(navigation.getState(), route.key)}
      // The download is already running by now: it reports as a card in
      // the Saved tab's Regions filter, which is also where it lives
      // once it lands.
      onStarted={() => {
        // Popped as well as left: without it, coming back lands on the
        // framing screen for an area already downloading.
        navigation.goBack();
        navigation.getParent()?.navigate("Saved", {
          screen: "SavedHome",
          params: { filter: "region", nonce: Date.now() },
        });
      }}
      {...(route.params && "bounds" in route.params
        ? { initialBounds: route.params.bounds }
        : {
            initialBasemapId: route.params?.basemapId,
            initialCenter: route.params?.center,
            initialZoom: route.params?.zoom,
          })}
    />
  );
}

function MapStackNav() {
  const stackScreenOptions = useStackScreenOptions();
  return (
    <MapStack.Navigator screenOptions={stackScreenOptions}>
      <MapStack.Screen name="MapView" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <MapScreen
            onOpenPlace={(placeId, name) =>
              navigation.navigate("MapPlaceDetail", { placeId, name })
            }
            onIncomingFile={() => {
              // Merged, or the map loses its params and leaves plan mode.
              navigation.popTo("MapView", undefined, { merge: true });
              navigation.getParent()?.navigate("Map");
            }}
            onImportFile={() =>
              navigation.getParent()?.navigate("Saved", {
                screen: "SavedHome",
                params: {
                  filter: "import",
                  nonce: Date.now(),
                  startImport: true,
                },
              })
            }
            onSaveMapsOffline={(context) =>
              navigation.navigate("MapRegionDownload", context)
            }
            focus={route.params?.focus ?? null}
            editRoute={route.params?.editRoute ?? null}
            drawRouteFor={route.params?.drawRouteFor ?? null}
            continueTrack={route.params?.continueTrack ?? null}
            startRecording={route.params?.startRecording ?? null}
            navigatePlace={route.params?.navigatePlace ?? null}
            planMode={route.params?.planMode ?? null}
            // The whole More stack is named, so Back from the plan lands on
            // Plans, whatever More held when the user left for the map.
            onOpenPlan={(planId, notice) =>
              navigation.getParent()?.navigate("More", {
                state: {
                  routes: [
                    { name: "MoreHome" },
                    { name: "Plans" },
                    {
                      name: "Plan",
                      params: {
                        planId,
                        name: TRIP_PLANS_LIST.title,
                        view: "items",
                        notice,
                      },
                    },
                  ],
                },
              })
            }
            onPickPoint={(from, hidePlaceId) =>
              navigation.navigate(
                "MapPickPoint",
                pickPointParams(from, hidePlaceId),
              )
            }
          />
        )}
      </MapStack.Screen>
      <MapStack.Screen name="MapPickPoint" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <PickPointRoute navigation={navigation} params={route.params} />
        )}
      </MapStack.Screen>
      {/* Its own hero owns the back affordance (DESIGN.md). */}
      <MapStack.Screen
        name="MapRegionDownload"
        options={{ headerShown: false }}
      >
        {({ navigation, route }) => (
          <RegionDownloadRoute navigation={navigation} route={route} />
        )}
      </MapStack.Screen>
      {/* Place and trip detail both carry their own Hero, which owns the
          back affordance (DESIGN.md). */}
      <MapStack.Screen name="MapPlaceDetail" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <PlaceDetailScreen
            onPickPoint={(from, placeId) =>
              navigation.navigate(
                "MapPickPoint",
                pickPointParams(from, placeId),
              )
            }
            placeId={route.params.placeId}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenTrip={(trip) =>
              navigation.navigate("MapTripDetail", { trip })
            }
            onShowOnMap={(place) =>
              navigation.navigate("MapView", { focus: placeFocus(place) })
            }
            // Back to the map this page sits on: a second one would take the
            // navigation with it on Back.
            onNavigateTo={(place) =>
              navigation.popTo("MapView", {
                navigatePlace: { placeId: place.id, nonce: Date.now() },
              })
            }
            onFocusOnMap={(bbox) =>
              navigation.navigate("MapView", {
                focus: { bbox, nonce: Date.now(), placeRoutes: true },
              })
            }
            onShowPlaceOnMap={(linked) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                // placeFocus, not a route bbox: a single point yields a
                // zero-span bbox, which the camera reads as "fit nothing".
                params: { focus: placeFocus(linked) },
              })
            }
            onDrawRoute={(id) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { drawRouteFor: { placeId: id, nonce: Date.now() } },
              })
            }
            onDeleted={() => navigation.goBack()}
          />
        )}
      </MapStack.Screen>
      <MapStack.Screen name="MapTripDetail" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <TripDetailScreen
            trip={route.params.trip}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenPlace={(placeId, name) =>
              navigation.navigate("MapPlaceDetail", { placeId, name })
            }
            onFocusOnMap={(bbox) =>
              navigation.navigate("MapView", {
                focus: { bbox, nonce: Date.now(), tripRoutes: true },
              })
            }
          />
        )}
      </MapStack.Screen>
    </MapStack.Navigator>
  );
}

function SavedStackNav() {
  const stackScreenOptions = useStackScreenOptions();
  return (
    <SavedStack.Navigator screenOptions={stackScreenOptions}>
      {/* No native header: SavedScreen leads with its own Hero. */}
      <SavedStack.Screen name="SavedHome" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <SavedScreen
            initialFilter={
              route.params?.filter
                ? {
                    category: route.params.filter,
                    nonce: route.params.nonce ?? 0,
                  }
                : undefined
            }
            initialImport={
              route.params?.startImport ? (route.params.nonce ?? 0) : undefined
            }
            initialHighlight={
              route.params?.highlightKey
                ? {
                    key: route.params.highlightKey,
                    nonce: route.params.nonce ?? 0,
                  }
                : undefined
            }
            onOpenMap={(bbox, basemapId, reveal) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: bbox
                  ? { focus: { bbox, nonce: Date.now(), basemapId, reveal } }
                  : undefined,
              })
            }
            // Pushed in this stack, not the Map tab's, so Back is Saved.
            onDownloadRegion={() => navigation.navigate("SavedRegionDownload")}
            onEditRoute={(routeId) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { editRoute: { routeId, nonce: Date.now() } },
              })
            }
            onPickPoint={(from, hidePlaceId) =>
              navigation.navigate(
                "SavedPickPoint",
                pickPointParams(from, hidePlaceId),
              )
            }
            // The recorder lives on the map, and so does the mode it puts
            // Logjam GPS into — this hands the id over rather than arming it here.
            onContinueRecording={(trackId) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { continueTrack: { trackId, nonce: Date.now() } },
              })
            }
            // Both of these are made ON the map, so the add sheet hands the
            // request over rather than growing a second way to do it.
            onRecordTrack={() =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { startRecording: { nonce: Date.now() } },
              })
            }
            onDrawRoute={() =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { drawRouteFor: { placeId: null, nonce: Date.now() } },
              })
            }
            // The bearing line and the user dot are the map's, so this hands
            // the id over rather than growing a second navigator.
            // user there from here is a waypoint or route asking "which shared
            // place brought me?".
            onOpenPlace={(placeId, name) =>
              navigation.getParent()?.navigate("Places", {
                screen: "PlaceDetail",
                params: { placeId, name },
              })
            }
          />
        )}
      </SavedStack.Screen>
      <SavedStack.Screen name="SavedPickPoint" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <PickPointRoute navigation={navigation} params={route.params} />
        )}
      </SavedStack.Screen>
      <SavedStack.Screen
        name="SavedRegionDownload"
        options={{ headerShown: false }}
      >
        {({ navigation, route }) => (
          <RegionDownloadRoute navigation={navigation} route={route} />
        )}
      </SavedStack.Screen>
    </SavedStack.Navigator>
  );
}

function PlacesStackNav() {
  const stackScreenOptions = useStackScreenOptions();
  return (
    <PlacesStack.Navigator screenOptions={stackScreenOptions}>
      {/* No native header on any of these: each screen leads with its own
          Hero (DESIGN.md). */}
      <PlacesStack.Screen name="PlaceList" options={{ headerShown: false }}>
        {({ navigation }) => (
          <PlacesScreen
            onOpenPlace={(place) =>
              navigation.navigate("PlaceDetail", {
                placeId: place.id,
                name: place.name,
              })
            }
            onShowOnMap={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { focus: placeFocus(place) },
              })
            }
            onNavigateTo={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  navigatePlace: { placeId: place.id, nonce: Date.now() },
                },
              })
            }
            onPickPoint={(from, hidePlaceId) =>
              navigation.navigate(
                "PlacePickPoint",
                pickPointParams(from, hidePlaceId),
              )
            }
            onPickArea={() => navigation.navigate("PlacePickArea")}
            onDrawRoute={(id) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { drawRouteFor: { placeId: id, nonce: Date.now() } },
              })
            }
          />
        )}
      </PlacesStack.Screen>
      {/* Registered on the Places stack alone: the filter that opens it lives
          on the Places list, unlike the point picker, which three stacks
          reach. */}
      <PlacesStack.Screen name="PlacePickArea" options={{ headerShown: false }}>
        {({ navigation }) => (
          <PickAreaScreen
            initialArea={readAreaPickerStart()}
            onCancel={() => navigation.goBack()}
            onConfirm={(area) => {
              setPickedArea(area);
              navigation.goBack();
            }}
          />
        )}
      </PlacesStack.Screen>
      {/* The picker owns the whole screen — see PickPlacePointScreen for why
          it cannot be a mode of the sheet that opened it. */}
      <PlacesStack.Screen
        name="PlacePickPoint"
        options={{ headerShown: false }}
      >
        {({ navigation, route }) => (
          <PickPointRoute navigation={navigation} params={route.params} />
        )}
      </PlacesStack.Screen>
      <PlacesStack.Screen name="PlaceDetail" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <PlaceDetailScreen
            onPickPoint={(from, placeId) =>
              navigation.navigate(
                "PlacePickPoint",
                pickPointParams(from, placeId),
              )
            }
            placeId={route.params.placeId}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenTrip={(trip) =>
              navigation.navigate("PlaceTripDetail", { trip })
            }
            onShowOnMap={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { focus: placeFocus(place) },
              })
            }
            onNavigateTo={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  navigatePlace: { placeId: place.id, nonce: Date.now() },
                },
              })
            }
            onFocusOnMap={(bbox) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  focus: { bbox, nonce: Date.now(), placeRoutes: true },
                },
              })
            }
            onShowPlaceOnMap={(linked) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                // placeFocus, not a route bbox: a single point yields a
                // zero-span bbox, which the camera reads as "fit nothing".
                params: { focus: placeFocus(linked) },
              })
            }
            onDrawRoute={(id) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { drawRouteFor: { placeId: id, nonce: Date.now() } },
              })
            }
            onDeleted={() => navigation.goBack()}
          />
        )}
      </PlacesStack.Screen>
      <PlacesStack.Screen
        name="PlaceTripDetail"
        options={{ headerShown: false }}
      >
        {({ navigation, route }) => (
          <TripDetailScreen
            trip={route.params.trip}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenPlace={(placeId, name) =>
              navigation.navigate("PlaceDetail", { placeId, name })
            }
            onFocusOnMap={(bbox) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  focus: { bbox, nonce: Date.now(), tripRoutes: true },
                },
              })
            }
          />
        )}
      </PlacesStack.Screen>
    </PlacesStack.Navigator>
  );
}

function TripsStackNav() {
  const stackScreenOptions = useStackScreenOptions();
  return (
    <TripsStack.Navigator screenOptions={stackScreenOptions}>
      {/* Logs and trip detail both carry their own Hero, so the native
          header is off and the hero owns the back affordance (DESIGN.md). */}
      <TripsStack.Screen name="TripList" options={{ headerShown: false }}>
        {({ navigation }) => (
          <LogsScreen
            onOpenTrip={(trip) => navigation.navigate("TripDetail", { trip })}
            onOpenStats={() => navigation.navigate("TripStats")}
          />
        )}
      </TripsStack.Screen>
      <TripsStack.Screen name="TripStats" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <StatsScreen
            activity={route.params?.activity ?? null}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            // Pushed rather than swapped in place, so Back returns to the whole
            // picture the user drilled down from.
            onOpenActivity={(activity) =>
              navigation.push("TripStats", { activity })
            }
          />
        )}
      </TripsStack.Screen>
      <TripsStack.Screen name="TripDetail" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <TripDetailScreen
            trip={route.params.trip}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenPlace={(placeId, name) =>
              navigation.navigate("TripPlaceDetail", { placeId, name })
            }
            onFocusOnMap={(bbox) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  focus: { bbox, nonce: Date.now(), tripRoutes: true },
                },
              })
            }
          />
        )}
      </TripsStack.Screen>
      <TripsStack.Screen
        name="TripPlaceDetail"
        options={{ headerShown: false }}
      >
        {({ navigation, route }) => (
          <PlaceDetailScreen
            onPickPoint={(from, placeId) =>
              navigation.navigate(
                "TripPickPoint",
                pickPointParams(from, placeId),
              )
            }
            placeId={route.params.placeId}
            onBack={() => navigation.goBack()}
            backLabel={backLabelOf(navigation.getState(), route.key)}
            onOpenTrip={(trip) => navigation.navigate("TripDetail", { trip })}
            onShowOnMap={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { focus: placeFocus(place) },
              })
            }
            onNavigateTo={(place) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  navigatePlace: { placeId: place.id, nonce: Date.now() },
                },
              })
            }
            onFocusOnMap={(bbox) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: {
                  focus: { bbox, nonce: Date.now(), placeRoutes: true },
                },
              })
            }
            onShowPlaceOnMap={(linked) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                // placeFocus, not a route bbox: a single point yields a
                // zero-span bbox, which the camera reads as "fit nothing".
                params: { focus: placeFocus(linked) },
              })
            }
            onDrawRoute={(id) =>
              navigation.getParent()?.navigate("Map", {
                screen: "MapView",
                params: { drawRouteFor: { placeId: id, nonce: Date.now() } },
              })
            }
            onDeleted={() => navigation.goBack()}
          />
        )}
      </TripsStack.Screen>
      <TripsStack.Screen name="TripPickPoint" options={{ headerShown: false }}>
        {({ navigation, route }) => (
          <PickPointRoute navigation={navigation} params={route.params} />
        )}
      </TripsStack.Screen>
    </TripsStack.Navigator>
  );
}

function TabIcon({ idea, color }: { idea: IconIdea; color: string }) {
  return <Icon idea={idea} size={22} color={color} />;
}

// Module-level: the intake outlives a shell remount (a sign-in change), which
// is what keeps one tap from being followed twice. The ref is untyped across
// nested navigators; runtime routes are the tab/screen names registered below.
const navigationRef = createNavigationContainerRef<never>();
type TapNav = { navigate: (name: string, params?: object) => void };
type TabsState = Parameters<typeof onPointPicker>[0];

/** The one way a destination is opened, from an Inbox row and from a tap on
 *  its push alike (the route itself is `destinationCall`). */
function openDestination(nav: TapNav, destination: DestinationTarget) {
  const call = destinationCall(destination, Date.now());
  nav.navigate(call.name, call.params);
}

/** Where a tapped notification goes. Cold start, warm start and the app in the
 *  foreground all end here, via `tapIntake`. */
function openNotificationTap(
  nav: TapNav & { getRootState: () => TabsState | undefined },
  data: unknown,
) {
  // Where the tap goes — including the guard the tab bar applies, for the
  // same reason. The precedence lives in notifications/tapTarget, pure and
  // tested, because nothing in mobile/ can run this component.
  const tabs = nav.getRootState();
  const target = notificationTapTarget({
    data,
    routeEditing: isRouteEditing(),
    pickingPoint: !!tabs && onPointPicker(tabs),
  });
  if (target.kind === "picking") {
    announcePickLeaveBlocked();
    return;
  }
  if (target.kind === "blocked") {
    // With the toast, so the tap is answered rather than silently ignored.
    announceRouteLeaveBlocked();
    return;
  }
  // A TAP DELIBERATELY DOES NOT MARK THE NOTIFICATION READ: a banner is a
  // glance, often from a lock screen, whereas read means "seen, nothing
  // left to do here". The unread list is the queue of things the user
  // still has to deal with, and emptying it on the strength of a
  // tap-through takes rows out of the one list they are looked for in.
  // Opening the row is what reads it. An announcement push opens its
  // message on the inbox, and the message is read when the user closes it.
  const call = tapTargetCall(target, Date.now());
  nav.navigate(call.name, call.params);
}

const tapIntake = createTapIntake<unknown>(
  () => navigationRef.isReady(),
  (data) =>
    openNotificationTap(
      navigationRef as unknown as Parameters<typeof openNotificationTap>[0],
      data,
    ),
);

function offerTap(response: Notifications.NotificationResponse) {
  tapIntake.offer(
    response.notification.request.identifier,
    response.notification.request.content.data,
  );
}

// The ongoing notifications' taps (`ongoingTap.ts`) join the push taps in
// `tapIntake`, so they wait for the navigator and meet the same guards. A warm
// tap is a `url` event, always new. The launching URL is read once per shell
// MOUNT, under an id of its own: `getInitialURL` keeps returning it, so one
// mount must not follow it twice, but the foreground services outlive the
// activity, so a tap after a swipe from Recents starts a new activity under a
// JS runtime that is still alive, and that mount must read it afresh. The cost:
// a shell that mounts again (sign-in change) follows the launching tap again.
// A task relaunched from Recents after the process died replays its original
// intent into a fresh runtime and is followed too; that is not told apart.
// Guard: `tapIntake.test.ts`.
let ongoingTapCount = 0;
let launchMounts = 0;
function offerOngoingUrl(url: string | null | undefined, id: string) {
  const ongoing = ongoingTapKind(url);
  if (ongoing) tapIntake.offer(id, { ongoing });
}

/** Sign-out: a tap held for, or still waiting in the phone's last-response
 *  slot for, the account that is leaving must not open for the next one. */
export function dropPendingNotificationTap() {
  tapIntake.clear();
  Notifications.clearLastNotificationResponse();
}

// Foreground pushes show as banners; the inbox badge is refreshed on focus.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export function AppShell({
  accountState,
  newAccount = false,
  onNewAccountDone,
  onLinkAccount,
  onSignOut,
}: {
  accountState: AccountState;
  /** The sign-up form just made the account: ask for its regions first. */
  newAccount?: boolean;
  /** The region step is done, wherever it was asked: never ask it again. */
  onNewAccountDone?: () => void;
  onLinkAccount: () => void;
  onSignOut: SignOutHandler;
}) {
  const theme = useTheme();
  const navigationTheme = useNavigationTheme();
  const stackScreenOptions = useStackScreenOptions();

  const isGuest = accountState === "guest";
  useDisplayUnits();
  const userQuery = useApiQuery(
    fetchCurrentUser,
    t`Couldn't load your account.`,
    !isGuest,
  );
  const [consented, setConsented] = useState(false);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const { fontScale } = useWindowDimensions();
  const tabBarHeight = useTabBarHeight();

  // Register this device for pushes once authenticated (best-effort), and
  // route notification taps: a place reference deep-links to its detail,
  // everything else lands on the inbox. Payloads carry opaque IDs only — the
  // screen fetches details over the authed API.
  // Sync triggers: initial cycle, app foreground, connectivity regained, and
  // the same three moments for the topo auto-download (Settings →
  // Offline and storage; topoAutoDownload.ts says why not a timer) and the place
  // names for search. Torn down on sign-out (shell unmount).
  //
  // A guest registers none of the account-backed ones. This is the
  // load-bearing half of guest mode: without a cycle ever running, local
  // mutations pile up in the outbox exactly as they would offline, and the day
  // an account is linked the first cycle drains them. Registering triggers that
  // could only ever 401 would also mean a failing sync every foreground, and a
  // permanently red sync health line on the More tab. Guard:
  // `shellTriggers.test.ts`. The place names go to a guest too
  // (shellTriggers.ts). The topo auto-download keeps its own
  // registration, apart from sync's.
  useEffect(
    () =>
      registerShellTriggers(accountState, {
        sync: registerSyncTriggers,
        topoAutoDownload: registerTopoAutoDownload,
        placeRegistryRefresh: registerPlaceRegistryRefresh,
        plansPoll: registerPlansPoll,
        inboxRefresh: registerInboxRefresh,
        gaugeHistoryRefresh: registerSavedGaugeHistoryRefresh,
      }),
    [accountState],
  );

  // Take the account's theme choice, so a scheme picked in the browser (or on
  // another phone) is the one Logjam GPS is painted in. Keyed on the ACCOUNT's
  // value only: a scheme just picked on this phone must not be undone by the
  // copy this query fetched before the pick.
  useEffect(() => {
    const accountScheme = userQuery.data?.uiPreferences?.themeSchemeId;
    if (isThemeSchemeId(accountScheme)) setThemeSchemeId(accountScheme);
  }, [userQuery.data?.uiPreferences?.themeSchemeId]);

  // The account's slope bands, kept on the phone so the map has them offline.
  // The same account is where an edit made in the layers sheet is sent.
  const slopeBandsFetched = userQuery.data?.uiPreferences?.slopeBands;
  const accountId = userQuery.data?.id;
  useEffect(() => {
    setSlopeBandsAccount({ signedIn: !isGuest, id: accountId ?? null });
    keepAccountSlopeBands(slopeBandsFetched, accountId);
  }, [slopeBandsFetched, accountId, isGuest]);

  // The account's regions, kept the same way: they set where the map first opens, the first-run
  // basemap and the canyon-list offers (ADR 0051).
  const accountRegions = userQuery.data?.uiPreferences?.regions;
  const accountLoaded = userQuery.data != null;
  useEffect(() => {
    if (!isGuest && accountLoaded) keepAccountRegions(accountRegions);
  }, [accountRegions, accountLoaded, isGuest]);

  // Tell the account which language this phone runs in when it differs from
  // the one recorded, for the messages sent with nobody asking. Nothing in
  // prod (the source language is all there is), nothing for a guest, and
  // nothing behind the consent gate or the new-account region step
  // (`languageToSend`; guard: src/languageSetting.test.ts, the "languageToSend"
  // tests).
  const accountUser = userQuery.data;
  useEffect(() => {
    const next = languageToSend({
      accountState,
      user: accountUser,
      consented,
      newAccount,
      running: language(),
    });
    if (next) recordLanguage(next).catch(console.error);
  }, [accountUser, accountState, consented, newAccount]);

  // The account's units, kept the same way. Absent is its own state: the
  // account never chose, so its home region's units apply.
  const accountUnits = userQuery.data?.uiPreferences?.units;
  useEffect(() => {
    if (!isGuest && accountLoaded) keepAccountUnits(accountUnits);
  }, [accountUnits, accountLoaded, isGuest]);

  useEffect(() => {
    // A guest registers no token (it checks). The tap listener still mounts —
    // it costs nothing and keeps this effect's shape identical either way.
    //
    // This registers the token only when notification permission is ALREADY
    // granted; it never prompts (Settings → Notifications asks).
    void registerForPushNotifications(accountState);
    const subscription =
      Notifications.addNotificationResponseReceivedListener(offerTap);
    // A tap that STARTED the app is not delivered to a listener added after it:
    // it waits in the last-response slot until the shell mounts.
    const launching = Notifications.getLastNotificationResponse();
    if (launching) {
      offerTap(launching);
      // Read once: the native slot outlives a JS reload, and `tapIntake` does
      // not.
      Notifications.clearLastNotificationResponse();
    }
    const ongoingSubscription = Linking.addEventListener("url", (event) =>
      offerOngoingUrl(event.url, `ongoing-${ongoingTapCount++}`),
    );
    // A plan push while Logjam GPS is open: the list and that plan are
    // fetched again, so neither reads stale, if the connection rule allows.
    const received = Notifications.addNotificationReceivedListener(
      (notification) => {
        const refresh = planPushRefresh(
          notification.request.content.data,
          accountState,
        );
        if (!refresh) return;
        void canRunNow("sync")
          .then(async (allowed) => {
            if (!allowed) return;
            await pollPlans();
            if (refresh.planId) await refreshCachedPlan(refresh.planId);
          })
          .catch(console.error);
      },
    );
    return () => {
      subscription.remove();
      ongoingSubscription.remove();
      received.remove();
    };
  }, [accountState]);

  useEffect(() => {
    const id = `ongoing-launch-${launchMounts++}`;
    void Linking.getInitialURL()
      .then((url) => offerOngoingUrl(url, id))
      .catch(console.error);
  }, []);

  // Badge count prefers the notifications cache: it incorporates optimistic
  // (offline) mark-reads immediately and stays correct offline. Only when no
  // cache exists yet (before `registerInboxRefresh`'s first fetch lands) does
  // it fall back to the server count. Best-effort — the badge is decoration.
  //
  // A guest has no notifications at all, and the server fallback would be a
  // guaranteed-failing request on every mirror change.
  const refreshUnread = useCallback(() => {
    if (isGuest) return;
    getCachedUnreadCount(pendingDeletes.hidden())
      .then((cached) => {
        if (cached !== null) {
          setUnreadCount(cached);
          return;
        }
        return getUnreadNotificationCount().then(({ count }) =>
          setUnreadCount(count),
        );
      })
      .catch(console.error);
  }, [isGuest]);

  useEffect(() => {
    refreshUnread();
    // A cache patch (mark-read, offline included) fires notifyMirrorChanged;
    // recompute the badge from the cache so it drops immediately.
    const offMirror = onMirrorChanged(refreshUnread);
    // A swipe-delete hides rows the cache still holds until its Undo toast
    // ends; the badge drops with the swipe and returns on Undo.
    const offSwipes = pendingDeletes.subscribe(refreshUnread);
    return () => {
      offMirror();
      offSwipes();
    };
  }, [refreshUnread]);

  if (userQuery.loading && !userQuery.data) return <LoadingState />;

  // Consent gate: block when we KNOW consent is stale. If the user fetch
  // failed (offline), proceed — never lock someone out of Logjam GPS in the
  // field over an unreachable consent check.
  //
  // A guest passes through the same way an offline user does, and for a
  // stronger reason: consent is recorded ON the user record, so there is
  // nothing to be stale and nowhere to write an answer. The entry chooser
  // carries what a guest actually needs to agree to.
  const user = userQuery.data;
  if (user && !consented && needsReconsent(user)) {
    return (
      <ConsentGate
        consentVersion={currentConsentVersionOf(user)}
        newAccount={user.consentVersion === null}
        currentUsername={user.username}
        accountState={accountState}
        onConsented={() => {
          setConsented(true);
          // Its own region step has run for a new account.
          onNewAccountDone?.();
          userQuery.refetch();
        }}
        onSignOut={onSignOut}
      />
    );
  }

  // Logjam GPS's sign-up form records consent itself, so the gate above never
  // shows for an account it makes: its region step comes here instead.
  if (showsRegionStep(newAccount)) {
    return (
      <RegionStep
        accountState={accountState}
        onDone={() => onNewAccountDone?.()}
        onSignOut={() => onSignOut()}
      />
    );
  }

  return (
    <AccountStateProvider
      accountState={accountState}
      linkAccount={onLinkAccount}
    >
      {/* The background toast is a SIBLING of the whole navigator: a GeoPDF
        import and a region download both run in the background and can finish
        on any tab, so their outcome has no screen of its own to be announced
        from. */}
      <View style={{ flex: 1 }}>
        <NavigationContainer
          ref={navigationRef}
          theme={navigationTheme}
          onReady={tapIntake.flush}
        >
          <Tabs.Navigator
            // Hidden tabs stay attached to the window, `display: none`. By default
            // react-native-screens detaches an inactive tab's native views and
            // re-attaches the whole tree on every switch (a 220-330 ms mount
            // batch on the S9). Costs: the native views stay in memory, a hidden
            // tab keeps re-rendering (react-native-screens ignores freezeOnBlur
            // when it is not detaching), and nothing is drawn or laid out for it.
            // Guard: tabAttach.test.ts.
            detachInactiveScreens={false}
            // A route being drawn or edited owns the map's taps and has no home
            // anywhere else, so the tab bar refuses to take you off it. The draft
            // does survive (routeDraftStore), but nothing on another tab says so —
            // leaving would read as losing the route.
            screenListeners={({ navigation }) => ({
              tabPress: (event) => {
                if (onPointPicker(navigation.getState())) {
                  event.preventDefault();
                  announcePickLeaveBlocked();
                  return;
                }
                if (!isRouteEditing()) return;
                const target = event.target ?? "";
                if (target.startsWith("Map")) return;
                event.preventDefault();
                announceRouteLeaveBlocked();
              },
            })}
            screenOptions={{
              headerShown: false,
              tabBarStyle: {
                backgroundColor: theme.card,
                borderTopColor: theme.line,
                borderTopWidth: 1,
                // Breathing room between the border and the icons. The library's
                // bar is iOS-sized (49pt plus the bottom inset) and sits the icons
                // hard against the top edge on Android. Padding alone would squeeze
                // icon and label into the same height, so the height grows by the
                // same amount — and a set height replaces the library's, so it has
                // to carry the bottom inset itself (the library still pads by it).
                paddingTop: TAB_BAR_TOP_PAD,
                height: tabBarHeight,
              },
              tabBarActiveTintColor: theme.accent,
              tabBarInactiveTintColor: theme.textMuted,
            }}
          >
            <Tabs.Screen
              name="Map"
              options={{
                tabBarLabel: NAV_MAP.label,
                tabBarIcon: ({ color }) => (
                  <TabIcon idea={NAV_MAP.icon} color={color} />
                ),
              }}
            >
              {() => <MapStackNav />}
            </Tabs.Screen>
            <Tabs.Screen
              name="Places"
              options={{
                tabBarLabel: navLabel("places"),
                tabBarIcon: ({ color }) => (
                  <TabIcon idea="place" color={color} />
                ),
              }}
            >
              {() => <PlacesStackNav />}
            </Tabs.Screen>
            <Tabs.Screen
              name="Logs"
              options={{
                tabBarLabel: navLabel("logs"),
                tabBarIcon: ({ color }) => (
                  <TabIcon idea="trip" color={color} />
                ),
              }}
            >
              {() => <TripsStackNav />}
            </Tabs.Screen>
            <Tabs.Screen
              name="Saved"
              options={{
                tabBarLabel: navLabel("saved"),
                tabBarIcon: ({ color }) => (
                  <TabIcon idea="saved" color={color} />
                ),
              }}
            >
              {() => <SavedStackNav />}
            </Tabs.Screen>
            <Tabs.Screen
              name="More"
              options={{
                tabBarLabel: NAV_MORE.label,
                // Leaving More and coming back shows its ROOT, not the page last
                // open inside it: the hub is where a visit starts. React
                // Navigation pops the tab's stack when the tab loses focus.
                popToTopOnBlur: true,
                tabBarIcon: ({ color }) => (
                  <TabIcon idea={NAV_MORE.icon} color={color} />
                ),
                ...(unreadCount
                  ? {
                      tabBarBadge: tabBadgeLabel(unreadCount),
                      tabBarBadgeStyle: tabBadgeStyle(
                        tabBadgeLabel(unreadCount),
                        fontScale,
                      ),
                    }
                  : {}),
              }}
            >
              {() => (
                <MoreStack.Navigator screenOptions={stackScreenOptions}>
                  {/* Every screen here leads with its own Hero, which owns the
                  back affordance (DESIGN.md). */}
                  <MoreStack.Screen
                    name="MoreHome"
                    options={{ headerShown: false }}
                  >
                    {({ navigation }) => (
                      <MoreScreen
                        unreadCount={unreadCount}
                        onOpenInbox={() => navigation.navigate("Inbox")}
                        onOpenAccount={() => navigation.navigate("Account")}
                        onOpenFriends={() => navigation.navigate("Friends")}
                        onOpenPlans={() => navigation.navigate("Plans")}
                        onOpenSyncIssues={() =>
                          navigation.navigate("SyncIssues")
                        }
                        onOpenSettings={() => navigation.navigate("Settings")}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Inbox"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <NotificationsScreen
                        openAnnouncement={route.params?.openAnnouncement}
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onUnreadChanged={refreshUnread}
                        // A share notification is a way in to the place it is
                        // about; the name is unknown here, so the detail screen
                        // resolves it from the id over the authed API.
                        onOpenPlace={(placeId) =>
                          navigation.navigate("MorePlaceDetail", { placeId })
                        }
                        onOpenPlan={(target) =>
                          navigation.navigate("Plan", {
                            planId: target.planId,
                            name: TRIP_PLANS_LIST.title,
                            view: target.view,
                            invited: target.invited,
                          })
                        }
                        // A notification about a saved item is a way in to that
                        // item: the Saved tab, on its filter, with the row pulsed.
                        // The filter alone when the notification names the thing
                        // but not the row (see notificationDestination.ts).
                        onOpenSaved={(filter, highlightKey) =>
                          openDestination(
                            navigation.getParent() as unknown as TapNav,
                            { tab: "saved", filter, highlightKey },
                          )
                        }
                        // Pushed on the More stack above the inbox, like the
                        // place above, so Back returns to the inbox.
                        onOpenFriends={() =>
                          openDestination(
                            navigation.getParent() as unknown as TapNav,
                            { tab: "friends" },
                          )
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="MoreRegionDownload"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <RegionDownloadRoute
                        navigation={navigation}
                        route={route}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="MorePlaceDetail"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <PlaceDetailScreen
                        onPickPoint={(from, placeId) =>
                          navigation.navigate(
                            "PlanPickPoint",
                            pickPointParams(from, placeId),
                          )
                        }
                        placeId={route.params.placeId}
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onOpenTrip={(trip) =>
                          navigation.navigate("MoreTripDetail", { trip })
                        }
                        onShowOnMap={(place) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            params: { focus: placeFocus(place) },
                          })
                        }
                        onNavigateTo={(place) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            params: {
                              navigatePlace: {
                                placeId: place.id,
                                nonce: Date.now(),
                              },
                            },
                          })
                        }
                        onFocusOnMap={(bbox) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            params: {
                              focus: {
                                bbox,
                                nonce: Date.now(),
                                placeRoutes: true,
                              },
                            },
                          })
                        }
                        onShowPlaceOnMap={(linked) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            // placeFocus, not a route bbox: a single point
                            // yields a zero-span bbox, which the camera reads as
                            // "fit nothing".
                            params: { focus: placeFocus(linked) },
                          })
                        }
                        onDrawRoute={(id) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            params: {
                              drawRouteFor: { placeId: id, nonce: Date.now() },
                            },
                          })
                        }
                        onDeleted={() => navigation.goBack()}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="MoreTripDetail"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <TripDetailScreen
                        trip={route.params.trip}
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onOpenPlace={(placeId) =>
                          navigation.navigate("MorePlaceDetail", { placeId })
                        }
                        onFocusOnMap={(bbox) =>
                          navigation.getParent()?.navigate("Map", {
                            screen: "MapView",
                            params: {
                              focus: {
                                bbox,
                                nonce: Date.now(),
                                tripRoutes: true,
                              },
                            },
                          })
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Plans"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <PlansScreen
                        message={route.params?.message}
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onOpenPlan={(plan) =>
                          navigation.navigate("Plan", {
                            planId: plan.id,
                            name: plan.name,
                            invited: plan.status === "invited",
                          })
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Plan"
                    options={{ headerShown: false }}
                    // Each plan its own route: a push for plan B tapped on
                    // plan A's page opens B over A, rather than swapping A's
                    // params under a screen that still holds A's state.
                    getId={({ params }) => params.planId}
                  >
                    {({ navigation, route }) =>
                      route.params.invited ? (
                        <PlanPreview
                          planId={route.params.planId}
                          name={route.params.name}
                          onBack={() => navigation.goBack()}
                          backLabel={backLabelOf(
                            navigation.getState(),
                            route.key,
                          )}
                          onJoined={() =>
                            navigation.setParams({
                              invited: false,
                              joined: true,
                            })
                          }
                          onDeclined={(text) =>
                            navigation.popTo("Plans", {
                              message: { text, at: Date.now() },
                            })
                          }
                          onBlocked={(text) =>
                            navigation.popTo("Plans", {
                              message: { text, at: Date.now() },
                            })
                          }
                        />
                      ) : (
                        <PlanScreen
                          planId={route.params.planId}
                          name={route.params.name}
                          onRenamed={(name) => navigation.setParams({ name })}
                          initialView={route.params.view}
                          joined={route.params.joined}
                          arrival={route.params.notice}
                          onArrivalShown={() =>
                            navigation.setParams({ notice: undefined })
                          }
                          onBack={() => navigation.goBack()}
                          backLabel={backLabelOf(
                            navigation.getState(),
                            route.key,
                          )}
                          onShowOnMap={(planId, bbox) =>
                            navigation.getParent()?.navigate("Map", {
                              screen: "MapView",
                              params: {
                                planMode: { planId, nonce: Date.now() },
                                ...(bbox && {
                                  focus: { bbox, nonce: Date.now() },
                                }),
                              },
                            })
                          }
                          onDrawRoute={(planId, planRouteColors) =>
                            navigation.getParent()?.navigate("Map", {
                              screen: "MapView",
                              params: {
                                drawRouteFor: {
                                  placeId: null,
                                  planId,
                                  planRouteColors,
                                  nonce: Date.now(),
                                },
                              },
                            })
                          }
                          onPickPoint={(from, hidePlaceId) =>
                            navigation.navigate(
                              "PlanPickPoint",
                              pickPointParams(from, hidePlaceId),
                            )
                          }
                          onDownloadMap={(bounds) =>
                            navigation.navigate("MoreRegionDownload", {
                              bounds,
                            })
                          }
                          onGone={(text) =>
                            navigation.popTo("Plans", {
                              message: { text, at: Date.now() },
                            })
                          }
                        />
                      )
                    }
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="PlanPickPoint"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <PickPointRoute
                        navigation={navigation}
                        params={route.params}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Account"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <AccountScreen
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onSignOut={onSignOut}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Friends"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <FriendsScreen
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        onOpenShares={(friend) =>
                          navigation.navigate("FriendShares", friend)
                        }
                        onOpenLeaderboard={() =>
                          navigation.navigate("Leaderboard")
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="Leaderboard"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <LeaderboardScreen
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="FriendShares"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <FriendSharesScreen
                        friendshipId={route.params.friendshipId}
                        username={route.params.username}
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        // Inside the More stack, like the inbox's own place route,
                        // so Back returns to the sharing list.
                        onOpenPlace={(placeId) =>
                          navigation.navigate("MorePlaceDetail", { placeId })
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SyncIssues"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SyncIssuesScreen
                        onBack={() => navigation.goBack()}
                        backLabel={backLabelOf(
                          navigation.getState(),
                          route.key,
                        )}
                        // A stuck change is a way IN to the thing it failed on: the
                        // permanent-failure sheet offers "open it and change it a
                        // way that works". Pushed inside the More stack, like the
                        // inbox's own place route, so Back returns to the issue.
                        onOpenPlace={(placeId) =>
                          navigation.navigate("MorePlaceDetail", { placeId })
                        }
                        onOpenTrip={(trip) =>
                          navigation.navigate("MoreTripDetail", { trip })
                        }
                      />
                    )}
                  </MoreStack.Screen>
                  {/* Settings and its sub-pages lead with the same in-page Hero
                  as the rest of More, so the way back reads alike. */}
                  <MoreStack.Screen
                    name="Settings"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={navLabel("settings")}
                        navigation={navigation}
                        route={route}
                      >
                        <SettingsScreen
                          onOpenPage={(page) =>
                            navigation.navigate(SETTINGS_ROUTES[page])
                          }
                        />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsDisplay"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.display}
                        navigation={navigation}
                        route={route}
                      >
                        <DisplaySettingsScreen />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsRegions"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.regions}
                        navigation={navigation}
                        route={route}
                      >
                        <RegionsSettingsScreen />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsMap"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.map}
                        navigation={navigation}
                        route={route}
                      >
                        <MapSettingsScreen />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsNotifications"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.notifications}
                        navigation={navigation}
                        route={route}
                      >
                        <NotificationSettingsScreen />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsOffline"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.offline}
                        navigation={navigation}
                        route={route}
                      >
                        <OfflineSettingsScreen
                          onOpenSaved={() =>
                            navigation
                              .getParent()
                              ?.navigate("Saved", { screen: "SavedHome" })
                          }
                        />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                  <MoreStack.Screen
                    name="SettingsPrivacy"
                    options={{ headerShown: false }}
                  >
                    {({ navigation, route }) => (
                      <SettingsPageRoute
                        title={SETTINGS.copy.privacy}
                        navigation={navigation}
                        route={route}
                      >
                        <PrivacySettingsScreen />
                      </SettingsPageRoute>
                    )}
                  </MoreStack.Screen>
                </MoreStack.Navigator>
              )}
            </Tabs.Screen>
          </Tabs.Navigator>
        </NavigationContainer>
        <BackgroundToast />
        <ConfirmHost />
        <ToastHost />
      </View>
    </AccountStateProvider>
  );
}
