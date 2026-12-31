// "Area on map" — frame a box of country, and hand it back to the Places
// filter that asked for it.
//
// A SCREEN, not a mode of the filter sheet, and forced for the same reason
// `PickPointScreen` is one: a `BottomSheet` is an RN `Modal`, rendering in its
// own window above the whole app, so a map drawn behind it would be invisible.
// The sheet re-opens in the state the user left it when the picker returns.
//
// THE GESTURE IS THE DOWNLOAD SCREEN'S, not the web's. Logjam Web draws a box
// by clicking one corner and then the other, which works there because the
// pointer hovers and the box can be seen growing under it. A finger does not
// hover: tap-anchor-tap would show nothing at all between the two taps. So this
// reuses `SelectionFrame` — a frame that is visible and adjustable from the
// moment the screen opens, with the map panning and pinching underneath it.
// That component carries a lot of hard-won detail (pixel-snapped scrim panels,
// gesture handlers that must not be rebuilt mid-drag, `pointerEvents` that
// leave the map draggable through the dimmed area); reusing it gets all of it.
//
// WHAT IT DRAWS: place pins, and NOTHING else — no waypoints, no ways, no
// basemap rail. `PickPointScreen` carries all of those because its question is
// "is this the thing I already have?", which is about individual objects a
// metre apart. This screen's question is "which places", answered at
// kilometres, so everything else is clutter over the box being drawn.
//
// There is no basemap rail: anything pinned to a
// screen edge is an obstacle to a frame whose handles live on those edges: a
// rail top-right puts pressable thumbs exactly where the right handle travels
// as the frame is reshaped, and a handle under a thumb cannot be grabbed back.
// Clamping the frame away from it would silently narrow a restored area on a
// round trip that changed nothing. The basemap carries over from the map the
// user was last looking at (`lastCamera`), which is the one they know.
//
// PRIVACY: place positions are drawn from the local mirror and never leave the
// device. The framed box is returned in memory (`pickedArea.ts`) and reaches
// nothing but the filter state on the screen that asked.
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import {
  Camera,
  Layer,
  Map,
  type LngLatBounds,
  type MapRef,
} from "@maplibre/maplibre-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { pointBox, regionInView, type RegionBbox, t } from "@logjam/shared";

import { config } from "../config";
import { spacing, makeStyles } from "../theme";
import { Button, Notice } from "../ui";
import { useMirrorPlaces, useMirrorPlaceTypes } from "../sync/useSyncQueries";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import {
  useVectorFromSave,
  useViewInSavedNsw,
} from "../offline/useSavedInView";
import { useConnectivity } from "./connectivity";
import { readEffectiveBasemap } from "./basemapPreference";
import { useBasemapAssets } from "./basemap/basemapAssets";
import { ProtomapsLayers } from "./basemap/ProtomapsLayers";
import { BAND_MARKERS, savedClipBeforeIds } from "./layerOrder";
import { PROTOMAPS_FLAVOR } from "./basemap/protomapsLayersUtils";
import { drawnNsw, useShellStyle } from "./basemap/shellStyle";
import { PlacePinsLayer, toPlaceFeatureCollection } from "./PlacePinsLayer";
import { readLastMapCamera } from "./lastCamera";
import { readRegions } from "../regionsPreference";
import { homeView } from "./mapChrome";
import { MAX_LAYER_ZOOM, ResolvedSource, sourceIdFor } from "./ResolvedSource";
import { MAP_BACK_SPACE, MapBackButton } from "./MapBackButton";
import { SelectionFrame } from "./SelectionFrame";
import {
  bboxToFrame,
  defaultFrameInsets,
  frameToBbox,
  type FrameInsets,
  type FrameViewport,
} from "./regionFrame";
import {
  resolveMapSource,
  type BasemapId,
  type ResolveContext,
} from "./sourceResolver";

/**
 * Breathing room around a restored area, so the frame that comes back has
 * somewhere to be.
 *
 * Fitting the camera to the saved box EXACTLY is the obvious thing and the
 * wrong one: the box then fills the viewport, `bboxToFrame` answers with zero
 * insets, and the frame lands flush with the screen edges — no scrim, no
 * outline you can see, and four handles half off the screen with nothing to
 * drag them by. Padding the fit zooms out just enough that the same box sits
 * inside the view with its handles in reach. It changes the camera only; the
 * area itself still comes back exactly as it was saved.
 */
const RESTORE_PADDING = 56;

export function PickAreaScreen({
  initialArea,
  onCancel,
  onConfirm,
}: {
  /**
   * The area the filter already holds, if any. The picker opens ON it, with the
   * frame around it, so adjusting an area is a drag rather than a redraw — and
   * so there is a way to SEE which area is being filtered on at all. Every
   * other filter shows its own value back; without this one this one could not.
   */
  initialArea: RegionBbox | null;
  onCancel: () => void;
  onConfirm: (area: RegionBbox) => void;
}) {
  const styles = useStyles();

  const insets = useSafeAreaInsets();
  // Read once: `initialViewState` is honoured on the first render only, and
  // re-reading the module store mid-session would move a map the user is
  // already panning. Same rule as PickPointScreen and RegionDownloadScreen.
  const [lastCamera] = useState(() => readLastMapCamera());
  const [home] = useState(() => homeView(readRegions()));
  // Fixed for the life of the screen: the basemap the user was last looking at,
  // with no way to change it here (see the header for why there is no rail).
  // With no last camera the stored pick is read over home, where the screen
  // opens, since it may be a basemap that ground does not offer.
  const basemapId: BasemapId =
    lastCamera?.basemapId ?? readEffectiveBasemap(pointBox(...home.center));
  const mapRef = useRef<MapRef>(null);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState<FrameInsets | null>(null);
  const [viewport, setViewport] = useState<FrameViewport | null>(null);

  const basemapAssets = useBasemapAssets();

  // Saved regions count here as they do everywhere else: a picker that needed
  // signal would be useless at the trailhead.
  const { artifacts, drawnArtifacts, nswStore } = useMapArtifacts();
  const connectivity = useConnectivity();
  const nswFromSave = useViewInSavedNsw(drawnArtifacts, viewport);
  // The vector basemap is read from the archive of the region the map shows:
  // what the camera opened on until the map first reports its bounds.
  const [openLon, openLat] = initialArea
    ? [
        (initialArea.west + initialArea.east) / 2,
        (initialArea.south + initialArea.north) / 2,
      ]
    : (lastCamera?.center ?? home.center);
  const region = useMemo(
    () => regionInView(viewport ?? pointBox(openLon!, openLat!)),
    [viewport, openLon, openLat],
  );
  const vectorFromSave = useVectorFromSave(artifacts, region, viewport);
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
    () =>
      savedClipBeforeIds(basemapResolved, (key) => `pick-area-basemap-${key}`),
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
        (places.data ?? []).filter((place) => place.syncRole === "owner"),
        placeTypeColors,
      ),
    [placeTypeColors, places.data],
  );
  const sharedFc = useMemo(
    () =>
      toPlaceFeatureCollection(
        (places.data ?? []).filter((place) => place.syncRole === "shared"),
        placeTypeColors,
      ),
    [placeTypeColors, places.data],
  );

  // Stable identity: SelectionFrame's gesture handlers are rebuilt whenever
  // this changes, and rebuilding one mid-drag detaches the native gesture and
  // snaps the frame back. See that component's header.
  const handleFrameChange = useCallback((next: FrameInsets) => {
    setFrame(next);
  }, []);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize({ width, height });
    // Always give the frame a value, even when an area is being restored: the
    // restore needs the map's settled bounds, which arrive later, and a screen
    // that shows no frame until then reads as broken. The camera already opens
    // on the saved area, so the opening frame is close to the final one and the
    // correction is a nudge rather than a jump.
    setFrame((current) => current ?? defaultFrameInsets({ width, height }));
  }, []);

  // One-shot: the saved area is placed under the frame the first time the map
  // reports real bounds. Repeating it on every region change would drag the
  // frame back over the box each time the user panned away from it.
  const restoredRef = useRef(initialArea == null);

  // The map's own bounds are the rectangle the frame is measured against. The
  // conversion is synchronous, so the box keeps up with a drag.
  const applyBounds = useCallback(
    (bounds: LngLatBounds) => {
      if (size.width === 0) return;
      const [west, south, east, north] = bounds;
      const next: FrameViewport = {
        north,
        south,
        east,
        west,
        width: size.width,
        height: size.height,
      };
      setViewport(next);
      if (!restoredRef.current && initialArea) {
        restoredRef.current = true;
        setFrame(bboxToFrame(next, initialArea));
      }
    },
    [size.width, size.height, initialArea],
  );

  const area: RegionBbox | null =
    viewport && frame ? frameToBbox(viewport, frame) : null;

  // Opening the camera on the saved area rather than computing a centre and a
  // zoom for it: `bounds` lets the map do the fitting, and `bboxToFrame` then
  // works from whatever bounds it actually settled on, so the aspect-ratio
  // difference between the box and the screen needs no arithmetic here.
  const initialViewState = initialArea
    ? {
        bounds: [
          initialArea.west,
          initialArea.south,
          initialArea.east,
          initialArea.north,
        ] as LngLatBounds,
        padding: {
          top: RESTORE_PADDING,
          right: RESTORE_PADDING,
          bottom: RESTORE_PADDING,
          left: RESTORE_PADDING,
        },
      }
    : {
        center: lastCamera?.center ?? home.center,
        zoom: lastCamera?.zoom ?? home.zoom,
      };

  return (
    <View style={styles.root}>
      <View style={StyleSheet.absoluteFill} onLayout={handleLayout}>
        <Map
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          mapStyle={shellStyle}
          attribution={false}
          logo={false}
          compass={false}
          // North-up only: the frame maths reads axis-aligned visible bounds,
          // which a rotated or pitched view invalidates — `getVisibleBounds`
          // returns the box AROUND a rotated view, and no linear mapping undoes
          // that. Same constraint as RegionDownloadScreen.
          touchRotate={false}
          touchPitch={false}
          // The settled bounds ride the event, so no native call and no race
          // against the map's creation.
          onRegionDidChange={(event) => applyBounds(event.nativeEvent.bounds)}
        >
          <Camera initialViewState={initialViewState} />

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
                    key={`pick-area-basemap-${resolved.key}`}
                    type="raster"
                    minzoom={resolved.layerMinZoom ?? 0}
                    maxzoom={resolved.layerMaxZoom ?? MAX_LAYER_ZOOM}
                    id={`pick-area-basemap-${resolved.key}`}
                    beforeId={
                      savedClipBefore[`pick-area-basemap-${resolved.key}`] ??
                      BAND_MARKERS.land
                    }
                    style={{ rasterOpacity: 1 }}
                  />
                )}
              </ResolvedSource>
            ) : null,
          )}

          <PlacePinsLayer
            ownedFc={ownedFc}
            sharedFc={sharedFc}
            idPrefix="pick-area-"
          />
        </Map>

        {frame && size.width > 0 ? (
          <SelectionFrame
            insets={frame}
            size={size}
            onChange={handleFrameChange}
          />
        ) : null}
      </View>

      <MapBackButton top={insets.top + spacing(2)} onPress={onCancel} />

      <View
        style={[styles.hint, { top: insets.top + spacing(2) }]}
        pointerEvents="none"
      >
        <Notice>{t`Move the map, drag the edges to frame an area`}</Notice>
      </View>

      {/* NO `insets.bottom`: this screen is pushed inside a tab stack, so the
          tab bar below it has already taken the gesture inset. */}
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
            label={t`Use this area`}
            icon="done"
            // Null only until the map has reported its first bounds — a second
            // or two on launch, not a state the user can get stuck in.
            disabled={area == null}
            disabledReason={t`Waiting for the map`}
            onPress={() => area && onConfirm(area)}
          />
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  root: { flex: 1, backgroundColor: theme.page },
  // Where the notice sits; the kit `Notice` draws it (a scrim under `text`
  // would be dark on dark in Ghost Gum).
  // After the back button, which owns the top left.
  hint: {
    position: "absolute",
    left: MAP_BACK_SPACE,
    right: spacing(2),
  },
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
