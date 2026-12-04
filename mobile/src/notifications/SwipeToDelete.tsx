import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, View } from "react-native";

import { IconTile, claimsHorizontalDrag, useReducedMotionRef } from "../ui";
import { makeStyles, spacing, useTheme } from "../theme";
import { swipeDeletes } from "./swipeDelete";

/**
 * A row that deletes when dragged sideways, either way (a left-handed thumb,
 * and the system back gesture owns one screen edge). Plain RN: a `PanResponder`
 * that claims the touch only when the drag is mostly horizontal
 * (`claimsHorizontalDrag`, as the toast does), so a vertical scroll stays the
 * list's and a tap or a hold stays the row's.
 *
 * Behind the row is the warning tile with a trash, only while it is dragged
 * (the card's rounded corners would show it otherwise). The delete itself is
 * `onDelete`: the screen hides the row and offers Undo (`pendingDeletes.ts`).
 */
export function SwipeToDelete({
  enabled,
  onDelete,
  children,
}: {
  /** Off while a selection is running: a drag then belongs to nothing. */
  enabled: boolean;
  onDelete: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const reduced = useReducedMotionRef();
  const [slide] = useState(() => new Animated.Value(0));
  const width = useRef(0);
  // The PanResponder is made once, so it reads the latest props through a ref.
  const latest = useRef({ enabled, onDelete });
  useEffect(() => {
    latest.current = { enabled, onDelete };
  });
  // A row sliding out is already deleted as far as the finger is concerned: it
  // takes no new touch, and one torn down mid-slide (a tab switch) deletes
  // nothing, because the animation never finished.
  const leaving = useRef(false);
  useEffect(() => () => slide.stopAnimation(), [slide]);

  // eslint-disable-next-line react-hooks/refs -- read only in gesture callbacks, never in render
  const [pan] = useState(() => {
    const springBack = () =>
      Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        latest.current.enabled &&
        !leaving.current &&
        claimsHorizontalDrag(g.dx, g.dy),
      // Once claimed, the list's native scroll must not take it back.
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_e, g) => slide.setValue(g.dx),
      onPanResponderRelease: (_e, g) => {
        if (!swipeDeletes(g.dx, g.vx, width.current)) return springBack();
        leaving.current = true;
        Animated.timing(slide, {
          toValue: Math.sign(g.dx) * width.current,
          duration: reduced.current ? 0 : 140,
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished) latest.current.onDelete();
          else leaving.current = false;
        });
      },
      onPanResponderTerminate: springBack,
    });
  });

  // The tile shows on whichever side the row has left.
  const fade = (side: 1 | -1) => ({
    opacity: slide.interpolate({
      inputRange: side === 1 ? [0, 8] : [-8, 0],
      outputRange: side === 1 ? [0, 1] : [1, 0],
      extrapolate: "clamp",
    }),
  });

  return (
    <View onLayout={(e) => (width.current = e.nativeEvent.layout.width)}>
      <View style={styles.behind} pointerEvents="none">
        <Animated.View style={fade(1)}>
          <IconTile icon="delete" hue={theme.warning} />
        </Animated.View>
        <Animated.View style={fade(-1)}>
          <IconTile icon="delete" hue={theme.warning} />
        </Animated.View>
      </View>
      <Animated.View
        {...pan.panHandlers}
        style={{ transform: [{ translateX: slide }] }}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  behind: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(1.5),
  },
}));
