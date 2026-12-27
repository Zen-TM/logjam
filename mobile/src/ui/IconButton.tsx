import { t } from "@logjam/shared";
import { Pressable, StyleSheet } from "react-native";

import {
  controlSize,
  hitSlop,
  ON_SCRIM,
  opacity,
  radius,
  wash,
  withAlpha,
  makeThemed,
  useTheme,
} from "../theme";
import { Icon, type Glyph } from "./Icon";
import { showDisabledReason, type Disablable } from "./disabledReason";

// An intent colour as a glyph on a wash of itself falls under 3:1 on
// Ghost Gum's paper, so a filled button draws its glyph in the text colour and
// the wash alone carries the intent, as on Logjam Web.
const useIntents = makeThemed(
  (theme) => new Set([theme.accent, theme.warning, theme.success]),
);

// Single-glyph tappable — row overflow menus, sheet dismiss, inline delete.
// 40pt square (56pt with `hitSlop`, over the 48pt target), with an
// optional tinted disc so a destructive or primary glyph doesn't float
// unanchored in a row. `accessibilityLabel` is required: a glyph alone is not
// a label to a screen reader.
export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  color,
  disabled = false,
  disabledReason,
  reasonShown,
  filled = false,
  size = 20,
  compact = false,
  onPhoto = false,
}: {
  icon: Glyph;
  onPress: () => void;
  accessibilityLabel: string;
  color?: string;
  filled?: boolean;
  size?: number;
  /** Drawn at `controlSize.sm` (the hit area is still 48 with `hitSlop`), for
   *  a row where 40 would make the bar tall (the weather bar). */
  compact?: boolean;
  /** Over a photo's black, which no scheme colours: white, `controlSize.lg`, as
   *  Logjam Web's `onPhoto` tone is. */
  onPhoto?: boolean;
} & Disablable) {
  const theme = useTheme();
  const INTENTS = useIntents();
  color ??= onPhoto ? ON_SCRIM : theme.textMuted;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      // Not `disabled` in the state: TalkBack may then refuse the double-tap
      // that asks why, so the hint says it is unavailable instead.
      accessibilityHint={
        disabled ? `${t`Unavailable.`} ${disabledReason}` : undefined
      }
      // Stays pressable, and says why (shared/DESIGN.md §5).
      onPress={
        disabled
          ? () =>
              disabledReason &&
              !reasonShown &&
              showDisabledReason(disabledReason)
          : onPress
      }
      hitSlop={hitSlop}
      style={({ pressed }) => [
        styles.base,
        compact && styles.compact,
        onPhoto && styles.onPhoto,
        filled && { backgroundColor: withAlpha(color, wash.strong) },
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Icon
        idea={icon}
        size={size}
        color={
          disabled
            ? theme.textMuted
            : filled && INTENTS.has(color)
              ? theme.text
              : color
        }
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    width: controlSize.md,
    height: controlSize.md,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  compact: { width: controlSize.sm, height: controlSize.sm },
  onPhoto: {
    width: controlSize.lg,
    height: controlSize.lg,
    backgroundColor: withAlpha(ON_SCRIM, wash.strong),
  },
  pressed: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
});
