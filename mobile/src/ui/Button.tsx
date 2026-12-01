import { t } from "@logjam/shared";
import { ActivityIndicator, Pressable, Text } from "react-native";

import {
  controlSize,
  opacity,
  radius,
  slopTo,
  spacing,
  makeStyles,
  useTheme,
} from "../theme";
import { Icon, type Glyph } from "./Icon";
import { showDisabledReason, type Disablable } from "./disabledReason";

export type { Disablable };

// A compact button is drawn at `controlSize.md`; the slop takes its target to
// the 48pt minimum.
const COMPACT_SLOP = slopTo(controlSize.md);

type ButtonVariant = "filledAccent" | "outlineAccent" | "ghost" | "destructive";

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  /** Optional leading glyph, tinted with the label. */
  icon?: Glyph;
  /** A glyph after the label: "expand" for a button that opens a menu. */
  trailingIcon?: Glyph;
  /** Shrink-wrap for use inside a header/row instead of as a block action. */
  compact?: boolean;
  /**
   * Take an equal share of the row it sits in. Two grown buttons split the
   * width; the label is already centred, so they read as one control each
   * rather than as a pair of tags floating at the left edge.
   */
  grow?: boolean;
} & Disablable;

// Mirrors Logjam Web's button system (filled accent / outline accent / ghost);
// other variants added as screens need them. `destructive` is the verb of a
// destructive confirm and nothing else: a warning fill with the ink label,
// always wearing a glyph (`src/ConfirmHost.tsx`).
// Buttons are pill-shaped: the one rounded family shared with chips and pills.
export function Button({
  label,
  onPress,
  variant = "filledAccent",
  disabled = false,
  disabledReason,
  reasonShown,
  loading = false,
  icon,
  trailingIcon,
  compact = false,
  grow = false,
}: ButtonProps) {
  const theme = useTheme();
  const styles = useStyles();

  // A disabled button stays pressable and says why (shared/DESIGN.md §5): the
  // press shows `disabledReason` as a toast. A loading one is working, and a
  // press has nothing to say.
  const inactive = loading;
  // Words are never an intent colour: an outline button's label is the text
  // colour and its EDGE is the accent, as on Logjam Web.
  const filled = variant === "filledAccent" || variant === "destructive";
  const tint = filled ? theme.onFill : theme.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      // Not `disabled` in the state: TalkBack may then refuse the double-tap
      // that asks why, so the hint says it is unavailable instead.
      accessibilityHint={
        disabled ? `${t`Unavailable.`} ${disabledReason}` : undefined
      }
      accessibilityState={{ disabled: loading, busy: loading }}
      onPress={
        disabled
          ? () =>
              disabledReason &&
              !reasonShown &&
              showDisabledReason(disabledReason)
          : onPress
      }
      disabled={inactive}
      hitSlop={compact ? COMPACT_SLOP : undefined}
      style={({ pressed }) => [
        styles.base,
        compact && styles.compact,
        grow && styles.grow,
        styles[variant],
        pressed &&
          !disabled &&
          (filled ? styles.pressedFilled : styles.pressed),
        // A button that is loading is working, not unavailable: it keeps its
        // colour, as on Logjam Web.
        disabled && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={tint} />
      ) : (
        <>
          {icon ? (
            <Icon idea={icon} size={compact ? 16 : 18} color={tint} />
          ) : null}
          <Text
            style={[
              styles.label,
              compact && styles.labelCompact,
              { color: tint },
            ]}
          >
            {label}
          </Text>
          {trailingIcon ? (
            <Icon idea={trailingIcon} size={compact ? 16 : 18} color={tint} />
          ) : null}
        </>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  base: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing(0.5),
    borderRadius: radius.pill,
    paddingVertical: spacing(1.5),
    paddingHorizontal: spacing(2),
    minHeight: controlSize.lg,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    // A pill is never narrower than it is tall: a glyph-only button is a circle.
    // Guard: pill.test.ts.
    minWidth: controlSize.lg,
  },
  compact: {
    paddingVertical: spacing(0.5),
    paddingHorizontal: spacing(1.5),
    minHeight: controlSize.md,
    minWidth: controlSize.md,
  },
  grow: { flex: 1 },
  // EVERY button wears the pressable card fill and a hairline (UX §4: filled is
  // interactive); the one primary of a surface overrides it with the accent. The
  // outline's edge is the accent and its label stays the text colour.
  filledAccent: { backgroundColor: theme.accent, borderColor: theme.accent },
  destructive: { backgroundColor: theme.warning, borderColor: theme.warning },
  outlineAccent: { borderColor: theme.accent },
  ghost: {},
  pressed: { backgroundColor: theme.cardPressed },
  pressedFilled: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
  label: { ...textRole.rowTitle },
  labelCompact: { ...textRole.control },
}));
