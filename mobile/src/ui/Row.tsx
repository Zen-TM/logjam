import type { GridReferencePart } from "@logjam/shared";
import type { ComponentProps } from "react";
import {
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";

import {
  hitSlop,
  opacity,
  radius,
  spacing,
  wash,
  withAlpha,
  makeStyles,
  muted,
  textScale,
  useTheme,
} from "../theme";
import { showDisabledReason } from "./disabledReason";
import { holdTick } from "./holdTick";
import { Icon, type Glyph } from "./Icon";
import { PartsText } from "./PartsText";
import { BADGE_SIZE, halfRadius } from "./pill";

/** Past this drawn text size a row's trailing column stops fitting beside its words. */
const LARGE_TEXT = 1.3;

// Canonical list row, laid out horizontally: a leading node (icon tile / dot /
// thumbnail), a title + optional subtitle, and an optional trailing accessory
// (StatusPill, chevron, action buttons).
//
// THE CARD FILL MEANS "PRESS ME" (UX §4). A row with `onPress` or `onLongPress`
// sits on the card colour and answers a press; a row with neither is read-only:
// no fill, no edge, no pressed state, but the same padding, so its tile and
// title line up with the pressable rows above and below it. A row with only
// trailing controls (a ⋯) is read-only: its controls are the pressables.
//
// Pass `icon` + `hue` for the standard identity tile: a 40pt rounded square
// filled SOLID with the hue under an `onFill` glyph, as on Logjam Web (a hue
// glyph on a wash of itself fails 3:1 on dark cards). That tile is how a
// list of mixed kinds stays scannable — colour and glyph say *what* a row is
// before the text is read — so prefer it over a bare `leading` node whenever
// the row has a kind. `progress` (0-1) draws a hue-coloured determinate bar
// pinned to the row's bottom edge for in-flight work, drawn in the accent.
export function Row({
  title,
  titleParts,
  subtitle,
  leading,
  icon,
  hue,
  right,
  badge,
  footer,
  chevron = false,
  rightBelow = false,
  progress,
  onPress,
  onLongPress,
  checked,
  selected = false,
  disabled = false,
  disabledReason,
  accessibilityLabel,
  accessibilityActions,
  onAccessibilityAction,
  // TWO lines for the title, and that is a text-size rule rather than a taste
  // one: at a large OS font setting (or a large in-app multiplier) a one-line
  // cap cuts a long title off mid-word, with no way to read the rest. A row
  // that grows is legible; a row that truncates is a dead end. Two rather
  // than unlimited, because a title is often a user-supplied NAME and a
  // pasted paragraph should not become a screen-tall row. Pass 1 where a single line is load-bearing.
  titleNumberOfLines = 2,
  // The subtitle is UNCAPPED by default: it is our own copy, not user data, and
  // it is where the explanations live ("Every layer of every finished job, once
  // each"). Any fixed cap is a sentence that survives at one text size and is
  // cut off at the next — two lines is simply a bigger size at which to fail.
  subtitleNumberOfLines,
  style,
}: {
  title: string;
  /** `title` in runs drawn apart (`PartsText`): a grid reference's figures. */
  titleParts?: readonly GridReferencePart[];
  subtitle?: string;
  leading?: React.ReactNode;
  icon?: Glyph;
  hue?: string;
  right?: React.ReactNode;
  /**
   * How many are waiting on this row, drawn before `right` (§5's trailing
   * order). A count is a badge, never the subtitle; zero is absent. The
   * caller words it for a screen reader in `accessibilityLabel` ("Inbox, 3
   * unread").
   */
  badge?: number;
  /**
   * Full-width content pinned under the row's own line, INSIDE the card — the
   * slot for per-row actions that don't fit the trailing accessory (§5's order
   * runs out at one inline action). Keeping them inside the card is what says
   * which row they belong to; floating them underneath reads as a caption for
   * the row below.
   */
  footer?: React.ReactNode;
  /**
   * "This opens something": the disclosure arrow, last on the line. An
   * unavailable row opens nothing, so it draws none; always ask for it here,
   * never draw the glyph in `right` (guard: disabledPressed.test.ts).
   */
  chevron?: boolean;
  /**
   * `right` is a column of several things (a size, glyphs, a ⋯). At a large
   * text size it takes the line's width from the title, so it drops under the
   * subtitle, right-aligned, and the words get the whole card.
   */
  rightBelow?: boolean;
  progress?: number | null;
  onPress?: () => void;
  /** Press-and-hold — the way a multi-select starts (DESIGN.md). */
  onLongPress?: () => void;
  /**
   * The row IS a switch (`SwitchRow`): pressing anywhere on it flips it, and a
   * screen reader meets one `switch` named by the title, not a row and a
   * second control inside it.
   */
  checked?: boolean;
  /**
   * Picked: an accent border, no tint. The canonical
   * "a selection is a STATE of the row, not a label on it" treatment — the
   * active basemap and a multi-selected saved asset are the same thing.
   */
  selected?: boolean;
  /**
   * Unavailable right now, with the reason in the subtitle (UX §5): the tile,
   * title and controls dim AND the row stops responding, while the subtitle
   * stays at full strength (at the disabled opacity it falls under 3:1), and a
   * screen reader hears it as the reason. Dropping `onPress` alone leaves a row that looks live and silently
   * does nothing, which is worse than a visibly dead one.
   */
  disabled?: boolean;
  /** Why, where the subtitle doesn't say: the row stays pressable to tell it. */
  disabledReason?: string;
  accessibilityLabel?: string;
  accessibilityActions?: ComponentProps<
    typeof Pressable
  >["accessibilityActions"];
  onAccessibilityAction?: ComponentProps<
    typeof Pressable
  >["onAccessibilityAction"];
  titleNumberOfLines?: number;
  /** Raise it when the subtitle is a short explanation rather than a status. */
  subtitleNumberOfLines?: number;
  style?: ViewStyle | ViewStyle[];
}) {
  const theme = useTheme();
  const styles = useStyles();

  const lead =
    leading ??
    (icon ? <IconTile icon={icon} hue={hue ?? theme.accent} /> : null);

  // The card is a COLUMN so a footer can sit under the line; the line keeps the
  // horizontal layout every row has always had. `progress` stays a direct child
  // of the card, not of the line: it is absolutely positioned against the card's
  // padding box, and nesting it would inset the bar by the card's padding.
  // Our multiplier times the OS's: the size the words are actually drawn at.
  const { fontScale } = useWindowDimensions();
  const stackRight =
    rightBelow && right != null && textScale * fontScale >= LARGE_TEXT;
  const rightNode =
    right != null || badge ? (
      <View
        style={[
          styles.right,
          badge ? styles.rightRow : null,
          disabled && styles.disabled,
          stackRight && styles.rightBelow,
        ]}
      >
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>
        ) : null}
        {right}
      </View>
    ) : null;
  const body = (
    <>
      <View style={styles.line}>
        {lead != null ? (
          <View style={[styles.leading, disabled && styles.disabled]}>
            {lead}
          </View>
        ) : null}
        <View style={styles.main}>
          <Text
            style={[styles.title, disabled && styles.disabled]}
            numberOfLines={titleNumberOfLines}
          >
            <PartsText value={title} parts={titleParts} setApartRole="detail" />
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={subtitleNumberOfLines}>
              {subtitle}
            </Text>
          ) : null}
          {stackRight ? rightNode : null}
        </View>
        {stackRight ? null : rightNode}
        {chevron && !disabled ? (
          <Icon idea="disclosure" size={20} color={theme.textMuted} />
        ) : null}
      </View>
      {footer != null ? (
        <View style={[styles.footer, disabled && styles.disabled]}>
          {footer}
        </View>
      ) : null}
      {progress != null ? (
        <View style={styles.progressTrack}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: theme.accent,
                width: `${Math.min(100, Math.max(0, progress * 100))}%`,
              },
            ]}
          />
        </View>
      ) : null}
    </>
  );

  if (!onPress && !onLongPress) {
    return (
      <View
        // A read-only row is one stop for a screen reader only when the screen
        // composed a label for it; otherwise its parts read separately.
        accessible={accessibilityLabel != null}
        accessibilityLabel={accessibilityLabel}
        style={[
          styles.row,
          styles.readOnly,
          selected && styles.selected,
          style,
        ]}
      >
        {body}
      </View>
    );
  }
  const tellWhy =
    disabled && disabledReason
      ? () => showDisabledReason(disabledReason)
      : undefined;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "switch"}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={
        tellWhy ? disabledReason : disabled ? subtitle : undefined
      }
      accessibilityState={{
        disabled: disabled && !tellWhy,
        selected,
        checked,
      }}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      onPress={tellWhy ?? onPress}
      onLongPress={
        tellWhy ??
        (onLongPress
          ? () => {
              holdTick();
              onLongPress();
            }
          : undefined)
      }
      disabled={disabled && !tellWhy}
      hitSlop={hitSlop}
      style={({ pressed }) => [
        styles.row,
        selected && styles.selected,
        pressed && styles.pressed,
        style,
      ]}
    >
      {body}
    </Pressable>
  );
}

/**
 * The identity tile: a square filled with the hue, the glyph in `onFill`. What
 * Row draws from `icon` and `hue`, and what a row shows elsewhere (a medal on
 * the right). `label` names it for a screen reader when the glyph carries
 * meaning the row's text does not.
 */
export function IconTile({
  icon,
  hue,
  label,
}: {
  icon: Glyph;
  hue: string;
  label?: string;
}) {
  const theme = useTheme();
  const styles = useStyles();
  return (
    <View
      style={[styles.iconTile, { backgroundColor: hue }]}
      accessible={label != null}
      accessibilityRole={label != null ? "image" : undefined}
      accessibilityLabel={label}
    >
      <Icon idea={icon} size={20} color={theme.onFill} />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  row: {
    // Column + centred: with no footer, one full-width child is vertically
    // centred when the 56pt floor bites.
    justifyContent: "center",
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: radius.lg,
    padding: spacing(1.5),
    minHeight: 56,
    overflow: "hidden",
  },
  line: { flexDirection: "row", alignItems: "center", gap: spacing(1.5) },
  footer: { paddingTop: spacing(1) },
  pressed: { backgroundColor: theme.cardPressed },
  // An accent edge and no tint: a tint drops the subtitle's contrast
  // (UX §9), and Logjam Web's selected row is the same edge.
  selected: { borderColor: theme.accent },
  disabled: { opacity: opacity.disabled },
  // No fill and no edge colour, but the border's width stays: the box is the
  // same size as a pressable row's.
  readOnly: { backgroundColor: "transparent", borderColor: "transparent" },
  leading: { alignItems: "center", justifyContent: "center" },
  iconTile: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  main: { flex: 1, gap: spacing(0.25) },
  right: {
    alignItems: "flex-end",
    justifyContent: "center",
    gap: spacing(0.5),
  },
  rightRow: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  badge: {
    minWidth: BADGE_SIZE,
    height: BADGE_SIZE,
    paddingHorizontal: spacing(1),
    borderRadius: halfRadius(BADGE_SIZE),
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.warning,
  },
  badgeText: { ...textRole.caption, color: theme.onFill },
  rightBelow: { alignSelf: "flex-end" },
  title: { ...textRole.rowTitle, color: theme.text },
  subtitle: muted(theme, textRole.detail),
  progressTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: withAlpha(theme.text, wash.selected),
  },
  progressFill: { height: 3, borderRadius: radius.pill },
}));
