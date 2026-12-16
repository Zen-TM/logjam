// Scale bar drawn in JS (MapLibre RN v10 ships no scale-bar ornament — it
// exposes compass, attribution and logo only). Sits along the bottom-left edge
// of the map, under the native compass.
//
// It updates IMPERATIVELY, through a ref, rather than from props. The bar has
// to follow the camera continuously to be worth having — a bar that only
// redraws once a gesture settles is wrong for the whole duration of every pan —
// and `onRegionIsChanging` fires at gesture rate. Routing that through the map
// screen's state would re-reconcile every layer, source and badge on the screen
// at 60 Hz; this way the only thing that re-renders is the bar.
import { forwardRef, useImperativeHandle, useState } from "react";
import { Text, View } from "react-native";

import {
  fontSize,
  radius,
  spacing,
  makeStyles,
  withAlpha,
  veil,
} from "../theme";
import { metersPerPixel } from "@logjam/shared";
import { chooseScaleStep } from "./scaleBarUtils";

export type ScaleBarHandle = {
  update: (latitude: number, zoom: number) => void;
};

/**
 * The bar's drawn height: label + gap + rule + its own padding, derived from the
 * same tokens the stylesheet below uses so the two cannot drift.
 *
 * Exported because MapLibre's compass ornament is positioned by a NUMBER, not by
 * layout — it is a native view outside this tree — so the only way it can sit
 * clear of the instruments is to be told how tall they are. That number has to
 * shrink when the user turns this off (MapScreen), or the compass floats above
 * an empty gap when the bar is hidden.
 */
export const SCALE_BAR_HEIGHT = Math.round(
  fontSize.xs * 1.35 + spacing(0.25) + 6 + spacing(0.25) + spacing(0.5),
);

export const ScaleBar = forwardRef<
  ScaleBarHandle,
  {
    latitude: number;
    zoom: number;
    /** Horizontal space the bar may occupy, in px. */
    maxWidth: number;
  }
>(function ScaleBar({ latitude, zoom, maxWidth }, ref) {
  const styles = useStyles();

  const [camera, setCamera] = useState({ latitude, zoom });

  useImperativeHandle(ref, () => ({
    update: (nextLatitude: number, nextZoom: number) => {
      if (!Number.isFinite(nextLatitude) || !Number.isFinite(nextZoom)) return;
      setCamera((current) =>
        current.latitude === nextLatitude && current.zoom === nextZoom
          ? current
          : { latitude: nextLatitude, zoom: nextZoom },
      );
    },
  }));

  // Guard the degenerate first frame (zero-width layout) rather than letting
  // chooseScaleStep throw during mount.
  if (maxWidth <= 0) return null;
  const step = chooseScaleStep(
    metersPerPixel(camera.latitude, camera.zoom),
    maxWidth,
  );

  return (
    <View style={styles.root} pointerEvents="none">
      <Text style={styles.label}>{step.label}</Text>
      <View style={[styles.rule, { width: step.widthPx }]} />
    </View>
  );
});

const useStyles = makeStyles((theme, textRole) => ({
  // Translucent warm backing: the bar sits over map imagery that can be any
  // brightness, and hairlines over topo raster are otherwise unreadable.
  root: {
    alignSelf: "flex-start",
    alignItems: "flex-start",
    backgroundColor: withAlpha(theme.page, veil.map),
    borderRadius: radius.sm,
    paddingHorizontal: spacing(1),
    paddingTop: spacing(0.25),
    paddingBottom: spacing(0.5),
    gap: spacing(0.25),
  },
  label: { ...textRole.caption, color: theme.text },
  // Capped rule: bottom edge plus down-turned ends.
  rule: {
    height: 6,
    borderColor: theme.text,
    borderLeftWidth: 2,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderBottomLeftRadius: 1,
    borderBottomRightRadius: 1,
  },
}));
