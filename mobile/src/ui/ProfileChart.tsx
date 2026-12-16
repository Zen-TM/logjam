// A profile chart with a scrubber: some value against position along a line.
// The twin of Logjam Web's `ProfileChart`, drawn from the same shared plot
// (`profilePlot` in `@logjam/shared`) so the two look alike: a line in the
// line's own colour with a faint fill under it, over a muted axis.
//
// Elevation is what it was built for and still the main reader (a drawn
// route's height profile), but a recorded track's SPEED is the same picture of
// a different quantity, so the component takes a plain series plus a
// formatter rather than an ElevationProfile. `elevationSeries`, `speedSeries`
// and `gaugeSeries` in `@logjam/shared` are the adapters.
//
// The scrubber is the part that makes it useful rather than decorative: drag
// across and the readout follows your finger, which is how Logjam Web's profile
// behaves and the only way to answer "how high is it at the 3 km mark". Unlike
// Logjam Web, the readout sits on its own row ABOVE the chart: beside the dot,
// as a pointer has it, it would be under the finger.
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  nearestPlotPoint,
  PROFILE_CHART,
  profilePlot,
  rich,
  type ProfileSeries,
} from "@logjam/shared";
import { PanResponder, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Line, Path, Polyline } from "react-native-svg";

import { spacing, makeStyles, useTheme, muted } from "../theme";
import { SheetScrollLock } from "./BottomSheet";
import { Rich } from "./rich";

/**
 * How much more horizontal than vertical a drag must be before the chart reads
 * it as a scrub rather than letting the panel scroll. 1.5 is ~34° either side
 * of the horizontal; a drag steeper than that belongs to the ScrollView.
 */
const SCRUB_HORIZONTAL_BIAS = 1.5;

function isScrub(gesture: { dx: number; dy: number }): boolean {
  return Math.abs(gesture.dx) > Math.abs(gesture.dy) * SCRUB_HORIZONTAL_BIAS;
}

/** The scrubbed point's dot: Logjam Web's `markerDot`, one space step across.
 *  A View over the Svg, not a circle in it, because the Svg clips its drawing
 *  to its bounds and the dot overhangs the chart at the peak and at both ends.
 *  The chart is inset by half a dot each side, because a sheet's scroll area
 *  clips at the sheet's padding too. */
const DOT = spacing(1);

export function ProfileChart({
  series,
  formatValue,
  formatX,
  hint,
  accessibilityLabel,
  color,
}: {
  series: ProfileSeries;
  /** Renders the scrubbed value — the chart knows no units. */
  formatValue: (value: number) => string;
  /** Renders the scrubbed position: metres along, or a time of day. */
  formatX: (x: number) => string;
  /** Shown until the first scrub, in place of the readout. */
  hint: string;
  accessibilityLabel: string;
  /** The line's map colour, so chart and map agree on which line this is.
   *  Omitted for a chart of no line on the map: the accent. */
  color?: string;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const ink = color ?? theme.accent;

  // Drawn in real pixels, not a stretched viewBox, so the dot stays round
  // and the stroke stays its own width. Zero until the first layout.
  const [width, setWidth] = useState(0);
  // Before the first layout the plot is worked out at a nominal width, only to
  // know whether there is anything to draw.
  const plot = useMemo(
    () => profilePlot(series, Math.max(width, 1)),
    [series, width],
  );
  // The finger's x, not the point under it: the point is read against the
  // current plot, so a series that grows under a still finger (a live
  // recording) keeps the dot on the line.
  const [scrubX, setScrubX] = useState<number | null>(null);
  const scrubbed =
    plot && scrubX != null && width > 0
      ? nearestPlotPoint(plot.points, scrubX)
      : null;

  // The chart lives inside a sheet's ScrollView, and the two gestures it must
  // tell apart share a finger: ACROSS is a scrub, UP/DOWN is the user trying to
  // scroll the panel. It claims on touch-down so a plain press still reads a
  // value, then hands the gesture back unless the drag has PROVEN horizontal.
  //
  // The bias is the whole point. Releasing only while |dy| > |dx| is a 45° line
  // through a gesture nobody aims that precisely: a scroll begun with any
  // sideways drift would stay with the chart and turn into a scrub. Scrolling
  // is the common intent and scrubbing the deliberate one, so the chart takes
  // the gesture only inside ~34° of horizontal, and once it has, it keeps it
  // — a scrub that wobbles vertically must not be stolen back mid-drag.
  // ONE SWIPE, ONE PURPOSE, and it has to hold in both directions. Handing a
  // vertical drag to the scroll is half of it; the other half is that the
  // native ScrollView will intercept a drag that wanders vertically LATER in
  // the gesture, yanking a curving scrub away mid-read. So the moment this
  // chart decides a touch is its own, it freezes the sheet's scroll until the
  // finger lifts — after that the direction of travel stops mattering.
  const scrollLock = useContext(SheetScrollLock);
  const scrubbing = useRef(false);
  const claimGesture = () => {
    if (scrubbing.current) return;
    scrubbing.current = true;
    scrollLock?.setLocked(true);
  };
  const releaseGesture = () => {
    scrubbing.current = false;
    scrollLock?.setLocked(false);
    setScrubX(null);
  };
  // A chart unmounted mid-scrub (the sheet closing under the finger) must not
  // leave the scroll frozen for the next thing rendered into it.
  useEffect(() => () => scrollLock?.setLocked(false), [scrollLock]);

  // eslint-disable-next-line react-hooks/refs -- create() only stores the handlers; they read refs on touch, never during render
  const [responder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_event, gesture) => isScrub(gesture),
      onPanResponderTerminationRequest: () => !scrubbing.current,
      // THE line that makes any of the above matter on Android. A PanResponder
      // blocks the native responder by DEFAULT, and blocking is not a
      // negotiation: `NativeViewHierarchyManager.setJSResponder` stops the
      // parent ScrollView's `onInterceptTouchEvent` from ever firing, so the
      // scroll never asks and `onPanResponderTerminationRequest` is never
      // consulted. Angle arithmetic in JS cannot fix a scroll that was never
      // offered the touch — which is why biasing the angle alone would change nothing.
      // With this false, the native ScrollView intercepts a vertical drag past
      // its own touch slop and we get `onPanResponderTerminate`, while a
      // horizontal drag never trips its slop and stays ours.
      onShouldBlockNativeResponder: () => false,
      onPanResponderGrant: (event) => {
        // A press with no travel yet is the chart's — it reads a value straight
        // away — but it does NOT lock the scroll: until the finger moves, the
        // gesture could still turn out to be a scroll, and that is the one
        // decision this component must not make early.
        scrubbing.current = false;
        setScrubX(event.nativeEvent.locationX);
      },
      onPanResponderMove: (event, gesture) => {
        if (isScrub(gesture)) claimGesture();
        setScrubX(event.nativeEvent.locationX);
      },
      onPanResponderRelease: releaseGesture,
      onPanResponderTerminate: releaseGesture,
    }),
  );

  // Too few known values to join: the figures around the chart already say so.
  if (!plot) return null;

  return (
    <View style={styles.wrap}>
      {/* Reserves its own line so the chart doesn't jump when the readout
          appears under a finger. */}
      <View style={styles.readoutRow}>
        {scrubbed ? (
          // VALUE FIRST, then where it is, joined by a word. Two bare numbers
          // in the order of the axes would require already knowing which axis
          // is which — the units do not settle it, since a height and a
          // distance are both metres. "51 m at 3.7 km" says the same thing in
          // the order the question is asked, costs no extra line, and works
          // unchanged for a speed against a clock ("4.2 km/h at 2:41 pm").
          <Text style={styles.readout}>
            <Rich
              parts={rich`${formatValue(scrubbed.value)}  <at>at</at>  ${formatX(scrubbed.at)}`}
              tags={{
                at: (text) => <Text style={styles.readoutAt}>{text}</Text>,
              }}
            />
          </Text>
        ) : (
          <Text style={styles.readoutHint}>{hint}</Text>
        )}
      </View>

      <View
        style={styles.chart}
        onLayout={(event: LayoutChangeEvent) =>
          setWidth(event.nativeEvent.layout.width)
        }
        accessibilityLabel={accessibilityLabel}
        {...responder.panHandlers}
      >
        {width > 0 ? (
          // Non-interactive so the TOUCH lands on the container: locationX is
          // measured against whichever view received it.
          <Svg width={width} height={PROFILE_CHART.height} pointerEvents="none">
            <Path
              d={plot.area}
              fill={ink}
              fillOpacity={PROFILE_CHART.areaOpacity}
            />
            <Polyline
              points={plot.line}
              fill="none"
              stroke={ink}
              strokeWidth={PROFILE_CHART.strokeWidth}
              strokeLinejoin="round"
            />
            <Line
              x1={0}
              y1={plot.plotHeight}
              x2={width}
              y2={plot.plotHeight}
              stroke={theme.textMuted}
              strokeOpacity={PROFILE_CHART.axisOpacity}
            />
            {scrubbed ? (
              <Line
                x1={scrubbed.x}
                y1={0}
                x2={scrubbed.x}
                y2={plot.plotHeight}
                stroke={theme.textMuted}
                strokeDasharray="3 3"
              />
            ) : null}
          </Svg>
        ) : null}
        {scrubbed ? (
          <View
            pointerEvents="none"
            style={[
              styles.dot,
              {
                left: scrubbed.x - DOT / 2,
                top: scrubbed.y - DOT / 2,
                backgroundColor: ink,
              },
            ]}
          />
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  wrap: { gap: spacing(0.5) },
  readoutRow: { height: 18, justifyContent: "center" },
  readout: {
    ...textRole.control,
    color: theme.text,
    fontVariant: ["tabular-nums"],
  },
  readoutHint: { ...muted(theme, textRole.meta) },
  readoutAt: { ...muted(theme, textRole.detail) },
  chart: { height: PROFILE_CHART.height, marginHorizontal: DOT / 2 },
  dot: {
    position: "absolute",
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    borderWidth: 1.5,
    borderColor: theme.page,
  },
}));
