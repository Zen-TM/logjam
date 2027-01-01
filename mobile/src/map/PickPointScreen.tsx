// "Select on map" — put a marker where the thing is, and hand the coordinates
// back to the form that asked.
//
// The forms that ask: adding or editing a place, and a trip plan's place. One
// screen, because "where is it" is the same question and a second copy is how
// the two would end up with different basemaps and different reference layers.
//
// A SCREEN, not a mode of the add sheet, and that is forced rather than chosen:
// a `BottomSheet` is an RN `Modal`, which renders in its own window above the
// whole app, so a map drawn behind it would be invisible. Navigating away is
// what lets the map have the screen — and the form is not lost, because
// the sheet stays mounted, hidden, and comes back as the user left it
// (`useMapPick.ts`).
//
// WHAT IT DRAWS, and why that list:
//
//   Basemaps — all of them, down the side, because which rendering you are
//     looking at is most of what makes a spot identifiable. A cliffline on the
//     topo, a creek junction on the imagery and a track on the vector map are
//     three different ways to be sure, and switching between them is the whole
//     reason this screen is not just a coordinate field.
//   Your own things — places and ways, all on. They are
//     the reference that answers "is this the one I already have?" and "does
//     this line go where I think it does".
//   NOT GeoPDFs, and not the topo overlay band. A GeoPDF is an opaque sheet of
//     paper over the map — exactly what you do not want while aiming at a
//     point — and the overlay band's layer-index allocation belongs to
//     `MapScreen`, where it is arithmetic against the basemap's own layer
//     count. Neither is worth a switch here: a picker that needs configuring
//     before it can be used is a second screen wearing one screen's clothes.
//
// PRIVACY: place names and coordinates are drawn from the local mirror and
// never leave the device. The picked point is returned in memory
// (`pickedPoint.ts`) and reaches the server only if the user saves the place,
// through the outbox's authed push like any other write.
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { NativeSyntheticEvent } from "react-native";
import {
  Camera,
  GeoJSONSource,
  Layer,
  Map,
  type MapRef,
  type PressEvent,
} from "@maplibre/maplibre-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  BASEMAP_CATALOG,
  MAP_INK,
  MARKER_COLORS,
  pointBox,
  regionInView,
  t,
} from "@logjam/shared";

import { config } from "../config";
import {
  ON_SCRIM,
  radius,
  scrim,
  spacing,
  makeStyles,
  useTheme,
} from "../theme";
import { Button } from "../ui";
import {
  useMirrorPlaces,
  useMirrorPlaceTypes,
  useMirrorRoutes,
} from "../sync/useSyncQueries";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import {
  useVectorFromSave,
  useViewInSavedNsw,
} from "../offline/useSavedInView";
import { useConnectivity } from "./connectivity";
import { useTracks } from "../tracks/useTracks";
import { snapToFix } from "./anchorHit";
import { BasemapThumb } from "./BasemapThumb";
import { useRegions } from "../regionsPreference";
import { effectiveBasemap, mobileBasemaps, settledView } from "./basemapMeta";
import { pickPointStart } from "./pickPointStart";
import { useBasemapAssets } from "./basemap/basemapAssets";
import { ProtomapsLayers } from "./basemap/ProtomapsLayers";
import { BAND_MARKERS, savedClipBeforeIds } from "./layerOrder";
import { PROTOMAPS_FLAVOR } from "./basemap/protomapsLayersUtils";
import { drawnNsw, useShellStyle } from "./basemap/shellStyle";
import { PlacePinsLayer, toPlaceFeatureCollection } from "./PlacePinsLayer";
import { readLastMapCamera } from "./lastCamera";
import { homeView } from "./mapChrome";
import { readMarkerColorId } from "./mapPreferences";
import { degreesPerDp } from "./scaleBarUtils";
import { useOwnFix } from "./useOwnFix";
import { MAX_LAYER_ZOOM, ResolvedSource, sourceIdFor } from "./ResolvedSource";
import { RoutesLayer } from "./RoutesLayer";
import { MAP_BACK_SPACE, MapBackButton } from "./MapBackButton";
import {
  resolveMapSource,
  type BasemapId,
  type ResolveContext,
} from "./sourceResolver";
import { TrackMapLayers } from "../tracks/TrackMapLayers";

/** The selection ring's width, and the amount its radius has to exceed the
 *  thumb's for the two curves to sit concentric. */
const THUMB_RING = 2;

export type PickedPoint = { latitude: number; longitude: number };

export function PickPointScreen({
  initialPoint,
  hidePlaceId = null,
  onCancel,
  onConfirm,
}: {
  /** A coordinate already in the form, if any — the picker opens on it with the
   *  marker already placed, so "nudge what I typed" is one drag. */
  initialPoint: PickedPoint | null;
  /**
   * The place being MOVED, which must not draw itself.
   *
   * Its pin sits exactly where the dropped point starts, so leaving it in put a
   * labelled pin under the cursor that does not move with it — two markers
   * for one thing, the stale one wearing the name. Every OTHER place stays:
   * "not on top of the one next to it" is half of why this screen exists.
   */
  hidePlaceId?: string | null;
  onCancel: () => void;
  onConfirm: (point: PickedPoint) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const regionIds = useRegions();
  const [home] = useState(() => homeView(regionIds));

  const insets = useSafeAreaInsets();
  // Read once: `initialViewState` is only honoured on the first render, and
  // re-reading the module store mid-session would move a map the user is
  // already panning. Same rule as RegionDownloadScreen.
  const [start] = useState(() =>
    pickPointStart(initialPoint, readLastMapCamera(), home),
  );
  const [pickedBasemapId, setBasemapId] = useState<BasemapId>(
    start.pickedBasemapId,
  );
  const [picked, setPicked] = useState<PickedPoint | null>(initialPoint);
  const mapRef = useRef<MapRef>(null);

  const { center: startCenter, zoom: startZoom } = start;
  // The ground the map shows decides its basemaps (ADR 0051): the bounds of
  // its last settle, the opening point before the first.
  const [startLon, startLat] = startCenter;
  const startView = useMemo(
    () => pointBox(startLon, startLat),
    [startLon, startLat],
  );
  const [settledBounds, setSettledBounds] = useState<readonly number[] | null>(
    null,
  );
  const view = useMemo(
    () => settledView(settledBounds, startView),
    [settledBounds, startView],
  );
  const basemapId = effectiveBasemap(pickedBasemapId, view);

  const basemapAssets = useBasemapAssets();

  // Saved regions count here exactly as they do on the map: a picker that only
  // worked with signal would be useless at the trailhead, which is where a
  // place most often gets added.
  const { artifacts, drawnArtifacts, nswStore } = useMapArtifacts();
  const connectivity = useConnectivity();
  const nswFromSave = useViewInSavedNsw(
    drawnArtifacts,
    settledBounds ? view : null,
  );
  // The vector basemap is read from the archive of the region the map shows.
  const region = useMemo(() => regionInView(view), [view]);
  const vectorFromSave = useVectorFromSave(
    artifacts,
    region,
    settledBounds ? view : null,
  );
  const ctx: ResolveContext = useMemo(
    () => ({
      connectivity,
      artifacts,
      nswStore,
      nswFromSave,
      vectorFromSave,
      cdnBaseUrl: config.topoCdnBaseUrl,
    }),
    [connectivity, artifacts, nswStore, nswFromSave, vectorFromSave],
  );
  const basemapResolved = useMemo(
    () => resolveMapSource({ kind: "basemap", basemapId, region }, ctx),
    [basemapId, region, ctx],
  );
  const shellStyle = useShellStyle(
    basemapAssets.localBaseUrl,
    PROTOMAPS_FLAVOR,
    drawnNsw(basemapResolved),
  );
  // Which side of the remote source the pick's saved clips sit, as on the map.
  const savedClipBefore = useMemo(
    () => savedClipBeforeIds(basemapResolved, (key) => `pick-basemap-${key}`),
    [basemapResolved],
  );

  const places = useMirrorPlaces();
  // The pins are drawn in their TYPE's colour here too — a picker that coloured
  // places differently from the map they were picked off would be a second
  // vocabulary.
  const placeTypes = useMirrorPlaceTypes();
  const placeTypeColors = useMemo(() => {
    const colors: Record<string, string> = {};
    for (const type of placeTypes.data ?? []) colors[type.id] = type.color;
    return colors;
  }, [placeTypes.data]);
  const ownedFc = useMemo(
    () =>
      toPlaceFeatureCollection(
        (places.data ?? []).filter(
          (place) => place.syncRole === "owner" && place.id !== hidePlaceId,
        ),
        placeTypeColors,
      ),
    [hidePlaceId, placeTypeColors, places.data],
  );
  const sharedFc = useMemo(
    () =>
      toPlaceFeatureCollection(
        (places.data ?? []).filter((place) => place.syncRole === "shared"),
        placeTypeColors,
      ),
    [placeTypeColors, places.data],
  );

  const { tracks } = useTracks();
  const routes = useMirrorRoutes();

  const markerShape = useMemo<GeoJSON.FeatureCollection | null>(
    () =>
      picked
        ? {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: {},
                geometry: {
                  type: "Point",
                  coordinates: [picked.longitude, picked.latitude],
                },
              },
            ],
          }
        : null,
    [picked],
  );

  const ownFix = useOwnFix();
  const ownCoord = ownFix?.coord ?? null;
  const [markerColorId] = useState(readMarkerColorId);
  const ownShape = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: "FeatureCollection",
      features: ownCoord
        ? [
            {
              type: "Feature",
              properties: {},
              geometry: { type: "Point", coordinates: ownCoord },
            },
          ]
        : [],
    }),
    [ownCoord],
  );
  const zoomRef = useRef(startZoom);

  // A plain tap places the point. No press-and-hold: this screen does exactly
  // one thing, so making the gesture a deliberate one would be ceremony — and
  // the two buttons below are what makes a mis-tap free to correct.
  const handleMapPress = useCallback(
    (event: NativeSyntheticEvent<PressEvent>) => {
      const [longitude, latitude] = snapToFix(
        ownCoord,
        event.nativeEvent.lngLat,
        degreesPerDp(zoomRef.current),
      );
      setPicked({ latitude, longitude });
    },
    [ownCoord],
  );

  return (
    <View style={styles.root}>
      <Map
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        mapStyle={shellStyle}
        attribution={false}
        logo={false}
        compass={false}
        onPress={handleMapPress}
        onRegionDidChange={(event) => {
          zoomRef.current = event.nativeEvent.zoom;
          setSettledBounds(event.nativeEvent.bounds);
        }}
      >
        <Camera initialViewState={{ center: startCenter, zoom: startZoom }} />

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
                  key={`pick-basemap-${resolved.key}`}
                  type="raster"
                  minzoom={resolved.layerMinZoom ?? 0}
                  maxzoom={resolved.layerMaxZoom ?? MAX_LAYER_ZOOM}
                  id={`pick-basemap-${resolved.key}`}
                  beforeId={
                    savedClipBefore[`pick-basemap-${resolved.key}`] ??
                    BAND_MARKERS.land
                  }
                  style={{ rasterOpacity: 1 }}
                />
              )}
            </ResolvedSource>
          ) : null,
        )}

        {/* Reference only — none of these is pressable here, because every tap
            on this screen means "the place is there". */}
        <TrackMapLayers
          tracks={tracks}
          liveCoord={null}
          showTracks
          onTrackPress={noop}
        />
        <RoutesLayer
          routes={routes.data ?? EMPTY_ROUTES}
          hiddenRouteId={null}
        />
        <PlacePinsLayer
          ownedFc={ownedFc}
          sharedFc={sharedFc}
          idPrefix="pick-"
        />

        {/* Where the user is; a tap beside it lands on it. A dot, not the
            map's arrow: no compass runs here, so it has no direction to
            claim. Grey when the fix is old or coarse, as the arrow is.
            Mounted before there is a fix, so the picked point is always
            added after it and drawn over it. */}
        <GeoJSONSource id="pick-user-location" data={ownShape}>
          <Layer
            key="pick-user-location-dot"
            type="circle"
            id="pick-user-location-dot"
            style={{
              circleRadius: 7,
              circleColor:
                ownFix?.quality === "live"
                  ? MARKER_COLORS[markerColorId]
                  : MAP_INK.grid,
              circleStrokeColor: MAP_INK.casing,
              circleStrokeWidth: 2,
            }}
          />
        </GeoJSONSource>

        {/* The dropped point: a ringed dot in the accent — the same cursor the
            map draws for "here is where you pointed", not a place pin. Nothing
            has been saved yet, and a pin would say otherwise. */}
        {markerShape ? (
          <GeoJSONSource id="pick-point" data={markerShape}>
            <Layer
              key="pick-point-dot"
              type="circle"
              id="pick-point-dot"
              style={{
                circleRadius: 8,
                circleColor: theme.accent,
                circleStrokeColor: MAP_INK.ring,
                circleStrokeWidth: 3,
              }}
            />
          </GeoJSONSource>
        ) : null}
      </Map>

      {/* Basemaps down the side the action column is NOT on, mirroring the map
          screen's own split so the two feel like the same map. */}
      <View style={[styles.basemaps, { top: insets.top + spacing(2) }]}>
        {mobileBasemaps(view).map((id) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={t`Use ${BASEMAP_CATALOG.find((entry) => entry.id === id)?.name ?? t`this map`}`}
            accessibilityState={{ selected: id === basemapId }}
            style={[styles.thumb, id === basemapId && styles.thumbActive]}
            onPress={() => setBasemapId(id)}
          >
            <BasemapThumb basemapId={id} />
          </Pressable>
        ))}
      </View>

      <MapBackButton top={insets.top + spacing(2)} onPress={onCancel} />

      <View
        style={[styles.hint, { top: insets.top + spacing(2) }]}
        pointerEvents="none"
      >
        <Text style={styles.hintText}>
          {picked ? t`Tap again to move the point` : t`Tap the spot`}
        </Text>
      </View>

      {/* NO `insets.bottom` here: this screen is pushed inside a tab stack, so
          the tab bar is already sitting below it and has already taken the
          gesture inset. Adding it again would float the buttons a full
          navigation bar's height above the tabs. */}
      <View style={styles.actions}>
        <View style={styles.action}>
          <Button
            label={t`Cancel`}
            variant="outlineAccent"
            onPress={onCancel}
          />
        </View>
        <View style={styles.action}>
          <Button
            label={t`Use this point`}
            icon="done"
            // Absent-minded taps aside, there is nothing to confirm without a
            // point — and a button that exists only to refuse is worse than a
            // disabled one saying why (DESIGN.md), which is what the hint
            // above is for.
            disabled={picked == null}
            disabledReason={t`Tap the map to pick a point`}
            onPress={() => picked && onConfirm(picked)}
          />
        </View>
      </View>
    </View>
  );
}

function noop() {}

/** Stable empty list — a fresh `[]` per render defeats RoutesLayer's memo. */
const EMPTY_ROUTES: never[] = [];

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  basemaps: {
    position: "absolute",
    right: spacing(2),
    gap: spacing(1),
  },
  // The ring has to be ROUNDER than the tile it wraps, by exactly its own
  // width, or its corners cut across the thumb's — a 4 px ring around an 8 px
  // tile would leave a visible notch at each corner.
  thumb: {
    borderRadius: radius.md + THUMB_RING,
    borderWidth: THUMB_RING,
    borderColor: "transparent",
    overflow: "hidden",
  },
  thumbActive: { borderColor: theme.accent },
  // After the back button, which owns the top left.
  hint: {
    position: "absolute",
    left: MAP_BACK_SPACE,
    backgroundColor: scrim.heavy,
    borderRadius: radius.md,
    paddingHorizontal: spacing(2),
    paddingVertical: spacing(1),
  },
  // On a scrim, so white in every scheme (shared/DESIGN.md §7).
  hintText: { ...textRole.detail, color: ON_SCRIM },
  actions: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    gap: spacing(1.5),
    paddingHorizontal: spacing(2),
    paddingVertical: spacing(1.5),
    backgroundColor: theme.page,
  },
  action: { flex: 1 },
}));
