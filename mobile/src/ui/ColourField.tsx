import { LinearGradient } from "expo-linear-gradient";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Dimensions,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import {
  controlSize,
  hitSlop,
  inlineText,
  radius,
  scrim,
  slopTo,
  spacing,
  makeStyles,
  useTheme,
  opacity,
} from "../theme";
import { Icon, type Glyph } from "./Icon";
import { IconButton } from "./IconButton";
import { Row } from "./Row";
import {
  hexToHsva,
  hsvaToHex,
  hueLabel,
  isHexRgba,
  t,
  type Hsva,
} from "@logjam/shared";

const SWATCH = 32;
const CELL = 48;
const THUMB = 20;

/**
 * A colour, as on Logjam Web (`ColourField`): the label at the left, the
 * colour as a filled disc at the right, and only the disc presses. The choice
 * is ALWAYS a floating card over the screen, opened from that disc and closed
 * by the ×, a press outside it, or (from a palette) a choice: never an inline
 * row of swatches pushing the form around it. The one kit component for it; a
 * screen that needs a colour uses this. Guard: colourField.test.ts.
 *
 * With a `palette` the choice is one of a closed list. Without one it is any
 * colour with opacity (`#RRGGBBAA`), for a topo's cartography: Logjam Web's
 * plane, hue and opacity strips and hex field. A drag applies when the finger
 * lifts, not as it moves: each change redraws the map, and on a low-end phone
 * that left the thumb lurching hundreds of ms behind the finger.
 *
 * The colour's NAME is the disc's accessible name ("Colour: Teal"): the disc
 * shows the colour, so words beside it would say the same thing twice.
 * `hideLabel` keeps the label as the name and draws only the disc, for a bar
 * that already says what the colour is for (the route-drawing toolbar).
 *
 * `icon` draws it as a settings row instead: the card, the icon tile and the
 * disc at the right, all of it pressing, so it sits among its card siblings.
 *
 * Words are text-coloured and the tick is the one ink, `onFill`; the palette is
 * light precisely so a mark on top of a swatch stays legible.
 */
export function ColourField({
  label,
  palette,
  value,
  onChange,
  nameOf,
  hideLabel = false,
  disabled = false,
  icon,
  hue,
}: {
  label: string;
  onChange: (next: string) => void;
  hideLabel?: boolean;
  disabled?: boolean;
  icon?: Glyph;
  /** The tile's hue under `icon`, as the sibling rows in an options sheet take. */
  hue?: string;
} & (
  | {
      /** The closed list to choose from. */
      palette: readonly string[];
      value: string | undefined;
      /** What to CALL each colour, as its accessible name. Without one a swatch
       *  answers to its hex, which is a name but not a helpful one. */
      nameOf?: (color: string) => string;
    }
  | {
      /** Without a palette, any colour: `value` is `#RRGGBBAA`. */
      palette?: undefined;
      value: string;
      nameOf?: undefined;
    }
)) {
  const theme = useTheme();
  const styles = useStyles();

  const [open, setOpen] = useState(false);
  const keyboard = useKeyboardHeight();
  const chosen = value ? (nameOf?.(value) ?? value) : t`No colour`;
  return (
    <View style={icon ? undefined : styles.field}>
      {icon ? (
        <Row
          icon={icon}
          hue={hue}
          title={label}
          accessibilityLabel={`${label}: ${chosen}`}
          disabled={disabled}
          onPress={() => setOpen(true)}
          right={<Swatch colour={value} />}
        />
      ) : (
        <>
          {hideLabel ? null : <Text style={styles.label}>{label}</Text>}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${chosen}`}
            accessibilityState={{ expanded: open, disabled }}
            disabled={disabled}
            hitSlop={hitSlop}
            onPress={() => setOpen(true)}
            style={({ pressed }) => [
              styles.trigger,
              pressed && styles.pressed,
              disabled && styles.disabled,
            ]}
          >
            <Swatch colour={value} />
          </Pressable>
        </>
      )}

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable
          accessibilityLabel={t`Close`}
          style={[
            styles.backdrop,
            // The hex field is the card's last line: with the keyboard up the
            // card sits on it, so what is being typed stays in view.
            keyboard > 0 && {
              justifyContent: "flex-end",
              paddingBottom: keyboard + spacing(1),
            },
          ]}
          onPress={() => setOpen(false)}
        >
          {/* A press on the card itself must not fall through to the backdrop. */}
          <Pressable style={styles.card} onPress={() => undefined}>
            <View style={styles.head}>
              <Text style={styles.title}>{label}</Text>
              <IconButton
                icon="close"
                accessibilityLabel={t`Close`}
                onPress={() => setOpen(false)}
              />
            </View>
            {palette ? (
              <View style={styles.grid}>
                {palette.map((color) => (
                  <Pressable
                    key={color}
                    accessibilityRole="button"
                    accessibilityLabel={nameOf?.(color) ?? color}
                    accessibilityState={{ selected: color === value }}
                    onPress={() => {
                      setOpen(false);
                      onChange(color);
                    }}
                    style={[styles.cell, color === value && styles.cellChosen]}
                  >
                    <View style={[styles.swatch, { backgroundColor: color }]}>
                      {color === value ? (
                        <Icon idea="done" size={16} color={theme.onFill} />
                      ) : null}
                    </View>
                  </Pressable>
                ))}
              </View>
            ) : (
              <FreePicker label={label} value={value} onChange={onChange} />
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

/** How much of the screen the keyboard covers, 0 while it is down. The
 *  keyboard's top against the whole screen, as `BottomSheet` measures it:
 *  `height` leaves out a translucent navigation bar under it. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (event) =>
      setHeight(
        Math.max(
          event.endCoordinates.height,
          Dimensions.get("screen").height - event.endCoordinates.screenY,
        ),
      ),
    );
    const hidden = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/** The disc, over a checkerboard: the only way a translucent colour can show
 *  that it is translucent. */
function Swatch({ colour }: { colour: string | undefined }) {
  const styles = useStyles();
  return (
    <View style={[styles.swatch, styles.clip]}>
      <Checker />
      <View
        style={[styles.fill, { backgroundColor: colour ?? "transparent" }]}
      />
    </View>
  );
}

// The literal colours below (the grey checkerboard, the white-to-black plane,
// the rainbow) are the colour SPACE being drawn, not the theme: they are what
// the picker is a picture of, and must not change with the scheme.
const CHECK = 8;
const CHECK_COLOURS = ["#888888", "#cccccc"] as const;
const HUE_STOPS = [
  "#ff0000",
  "#ffff00",
  "#00ff00",
  "#00ffff",
  "#0000ff",
  "#ff00ff",
  "#ff0000",
] as const;
const PLANE_HEIGHT = 160;

/** Squares enough to cover the card's widest strip; the parent clips them.
 *  Memoised: it has no props, and 240 views redrawn on every move of a drag
 *  is work for nothing. */
const Checker = memo(function Checker() {
  const styles = useStyles();
  return (
    <View style={styles.fill} pointerEvents="none">
      {Array.from({ length: 6 }, (_, row) => (
        <View key={row} style={styles.checkRow}>
          {Array.from({ length: 40 }, (_, col) => (
            <View
              key={col}
              style={{
                width: CHECK,
                height: CHECK,
                backgroundColor: CHECK_COLOURS[(row + col) % 2],
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
});

/** Any colour with opacity: Logjam Web's free `ColourField`, for a finger. */
function FreePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const styles = useStyles();
  const [hsva, setHsva] = useState<Hsva>(() => hexToHsva(value));
  const [draft, setDraft] = useState(value);
  // The last value emitted or received. Without it, the parent echoing a drag
  // back as `value` would reset the plane mid-drag, and a hue of 0 and 360 (or
  // any hue at zero saturation) would snap to whatever the round trip reads.
  const committed = useRef(value);

  useEffect(() => {
    if (value === committed.current) return;
    committed.current = value;
    setHsva(hexToHsva(value));
    setDraft(value);
  }, [value]);

  // A drag's colour, drawn here but not yet applied.
  const dragged = useRef<string | null>(null);
  const change = (next: Hsva, { live = true } = {}) => {
    const hex = hsvaToHex(next);
    committed.current = hex;
    setHsva(next);
    setDraft(hex);
    if (live) onChange(hex);
    else dragged.current = hex;
  };
  const drag = (next: Hsva) => change(next, { live: false });
  const release = () => {
    if (dragged.current != null) onChange(dragged.current);
    dragged.current = null;
  };

  const pure = hsvaToHex({ h: hsva.h, s: 100, v: 100, a: 1 });
  const opaque = hsvaToHex({ ...hsva, a: 1 });
  // A complete colour applies as it is typed: the card closes
  // on a press outside, which unmounts the field without blurring it.
  const typeDraft = (text: string) => {
    setDraft(text);
    if (isHexRgba(text) && text.toLowerCase() !== committed.current)
      change(hexToHsva(text.toLowerCase()));
  };
  const revertDraft = () => {
    if (!isHexRgba(draft)) setDraft(value);
  };

  return (
    <View style={styles.picker}>
      <Track
        style={[styles.plane, { backgroundColor: pure }]}
        at={{ x: hsva.s / 100, y: 1 - hsva.v / 100 }}
        onMove={(x, y) => drag({ ...hsva, s: x * 100, v: (1 - y) * 100 })}
        onRelease={release}
        label={t`Saturation and brightness`}
        valueText={t`Saturation ${Math.round(hsva.s)}%, brightness ${Math.round(hsva.v)}%`}
        // One axis is the adjustable value; the other is a pair of actions.
        step={(dir) =>
          change({ ...hsva, s: Math.max(0, Math.min(100, hsva.s + dir * 10)) })
        }
        actions={[
          {
            name: "brighter",
            label: t`Brighter`,
            run: () => change({ ...hsva, v: Math.min(100, hsva.v + 10) }),
          },
          {
            name: "darker",
            label: t`Darker`,
            run: () => change({ ...hsva, v: Math.max(0, hsva.v - 10) }),
          },
        ]}
      >
        <LinearGradient
          style={styles.fill}
          colors={["#ffffff", "#ffffff00"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
        />
        <LinearGradient
          style={styles.fill}
          colors={["#00000000", "#000000"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
        />
      </Track>
      <Track
        style={styles.strip}
        hitSlop={slopTo(controlSize.sm)}
        at={{ x: hsva.h / 360, y: 0.5 }}
        onMove={(x) => drag({ ...hsva, h: x * 360 })}
        onRelease={release}
        label={t`Hue`}
        valueText={hueLabel(hsva.h)}
        step={(dir) =>
          change({ ...hsva, h: Math.max(0, Math.min(360, hsva.h + dir * 15)) })
        }
      >
        <LinearGradient
          style={styles.fill}
          colors={HUE_STOPS}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
        />
      </Track>
      <Track
        style={styles.strip}
        hitSlop={slopTo(controlSize.sm)}
        at={{ x: hsva.a, y: 0.5 }}
        onMove={(x) => drag({ ...hsva, a: x })}
        onRelease={release}
        label={t`Opacity`}
        valueText={`${Math.round(hsva.a * 100)}%`}
        step={(dir) =>
          change({ ...hsva, a: Math.max(0, Math.min(1, hsva.a + dir * 0.1)) })
        }
      >
        <Checker />
        <LinearGradient
          style={styles.fill}
          colors={[`${opaque.slice(0, 7)}00`, opaque]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
        />
      </Track>
      <TextInput
        style={styles.hex}
        value={draft}
        onChangeText={typeDraft}
        onBlur={revertDraft}
        onSubmitEditing={revertDraft}
        maxLength={9}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="done"
        accessibilityLabel={t`${label}, as #RRGGBBAA`}
      />
    </View>
  );
}

/**
 * A surface a finger drags a thumb across, reporting where it is as 0–1 on
 * each axis; to a screen reader, a slider stepped by swipes.
 */
function Track({
  style,
  hitSlop: slop,
  at,
  onMove,
  onRelease,
  label,
  valueText,
  step,
  actions = [],
  children,
}: {
  style: StyleProp<ViewStyle>;
  /** For a track drawn under the 48 dp a touch target needs. */
  hitSlop?: number;
  at: { x: number; y: number };
  onMove: (x: number, y: number) => void;
  /** The finger lifted, or the gesture was taken away. */
  onRelease: () => void;
  label: string;
  valueText: string;
  step: (direction: 1 | -1) => void;
  actions?: { name: string; label: string; run: () => void }[];
  children: ReactNode;
}) {
  const styles = useStyles();
  const box = useRef({ width: 1, height: 1, left: 0, top: 0 });
  // Through a ref, and the responder built once: a new PanResponder swaps the
  // handlers mid-drag and drops the gesture (SelectionFrame.tsx has the long
  // version of why).
  const onMoveRef = useRef(onMove);
  const onReleaseRef = useRef(onRelease);
  useEffect(() => {
    onMoveRef.current = onMove;
    onReleaseRef.current = onRelease;
  });
  const responder = useMemo(() => {
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    const report = (pageX: number, pageY: number) => {
      const { width, height, left, top } = box.current;
      onMoveRef.current(
        clamp((pageX - left) / width),
        clamp((pageY - top) / height),
      );
    };
    /* eslint-disable react-hooks/refs -- create() only stores the handlers; they read refs on touch, never during render */
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      // Where the track starts on the page, from the first touch: the touch's
      // offset into it is `location`, and every move after is measured from
      // the page so a finger that leaves the track keeps steering it.
      onPanResponderGrant: ({ nativeEvent: e }) => {
        box.current.left = e.pageX - e.locationX;
        box.current.top = e.pageY - e.locationY;
        report(e.pageX, e.pageY);
      },
      onPanResponderMove: ({ nativeEvent: e }) => report(e.pageX, e.pageY),
      onPanResponderRelease: () => onReleaseRef.current(),
      onPanResponderTerminate: () => onReleaseRef.current(),
    });
    /* eslint-enable react-hooks/refs */
  }, []);

  return (
    <View
      {...responder.panHandlers}
      onLayout={({ nativeEvent: { layout } }) => {
        box.current.width = layout.width;
        box.current.height = layout.height;
      }}
      style={style}
      hitSlop={slop}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: valueText }}
      accessibilityActions={[
        { name: "increment" },
        { name: "decrement" },
        ...actions.map(({ name, label: actionLabel }) => ({
          name,
          label: actionLabel,
        })),
      ]}
      onAccessibilityAction={({ nativeEvent }: AccessibilityActionEvent) => {
        const name = nativeEvent.actionName;
        if (name === "increment") step(1);
        else if (name === "decrement") step(-1);
        else actions.find((a) => a.name === name)?.run();
      }}
    >
      {/* Not touchable: a touch on the thumb or a gradient would measure
          `location` from the child instead of the track. Only the drawing is
          clipped to the track's corners; the thumb overhangs them at an end. */}
      <View
        style={[
          styles.fill,
          styles.clip,
          { borderRadius: StyleSheet.flatten(style)?.borderRadius },
        ]}
        pointerEvents="none"
      >
        {children}
      </View>
      <View
        style={[
          styles.thumb,
          { left: `${at.x * 100}%`, top: `${at.y * 100}%` },
        ]}
        pointerEvents="none"
      >
        <View style={styles.thumbRing} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  field: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing(1),
    minHeight: CELL,
  },
  label: { ...textRole.rowTitle, flex: 1, color: theme.text },
  trigger: {
    width: CELL,
    height: CELL,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: CELL / 2,
  },
  pressed: { backgroundColor: theme.cardPressed },
  disabled: { opacity: opacity.disabled },
  // The disc's own hairline, so a light swatch does not vanish into a light
  // card (and a dark one into a dark card).
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.line,
  },
  backdrop: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.light,
    padding: spacing(3),
  },
  card: {
    backgroundColor: theme.page,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: theme.line,
    padding: spacing(2),
    gap: spacing(1),
    width: "100%",
    maxWidth: 320,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: { ...textRole.rowTitle, color: theme.text },
  // Three to a row, as on Logjam Web: a single flat row of ten spends the width
  // showing nine colours nobody picked.
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
  cell: {
    width: "33.33%",
    height: CELL + spacing(1),
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: "transparent",
  },
  cellChosen: { borderColor: theme.accent },
  clip: { overflow: "hidden" },
  fill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  checkRow: { flexDirection: "row" },
  picker: { gap: spacing(1.5) },
  plane: { height: PLANE_HEIGHT, borderRadius: radius.sm },
  strip: { height: controlSize.sm, borderRadius: controlSize.sm / 2 },
  thumb: {
    position: "absolute",
    width: THUMB,
    height: THUMB,
    marginLeft: -THUMB / 2,
    marginTop: -THUMB / 2,
    borderRadius: THUMB / 2,
    borderWidth: 1,
    borderColor: "#000000",
  },
  // White inside black, so the ring shows on white as well as on black.
  thumbRing: {
    flex: 1,
    borderRadius: THUMB / 2,
    borderWidth: 2,
    borderColor: "#ffffff",
  },
  hex: {
    ...textRole.body,
    ...Platform.select(inlineText.code),
    color: theme.text,
    backgroundColor: theme.field,
    borderWidth: 1,
    borderColor: theme.lineStrong,
    borderRadius: radius.md,
    minHeight: controlSize.lg,
    paddingHorizontal: spacing(1.5),
  },
}));
