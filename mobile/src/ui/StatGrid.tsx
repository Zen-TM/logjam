import { Pressable, Text, View } from "react-native";

import { radius, spacing, makeStyles, useTheme, muted } from "../theme";
import { lastStatIsAlone, type GridReferencePart } from "@logjam/shared";

import { Icon } from "./Icon";
import { t } from "@logjam/shared";
import { PartsText } from "./PartsText";

export type Stat = {
  label: string;
  value: string;
  /** Full-width cell instead of half. For a value that wraps badly at half
   *  width — a coordinate pair is the case this exists for. */
  span?: boolean;
  /** A figure read at arm's length while moving: the `instrument` role. */
  instrument?: boolean;
  /** Under the value, muted: why there is no figure. */
  note?: string;
  /** Makes the cell copy its value on tap, and draws a copy glyph beside the
   *  value so the tap can be found: a tile that only reveals it is a button
   *  when pressed is one nobody presses. */
  onCopy?: () => void;
  /** `value` in runs drawn apart (`PartsText`): a grid reference's figures. */
  parts?: readonly GridReferencePart[];
};

// Two-column grid of labelled stats — the Place-detail Overview (Grade /
// Length / Abseils / Longest drop / Water / Rating): an uppercase eyebrow label
// above the value. A last stat that would sit alone in its row takes the whole
// row (`lastStatIsAlone`), so no half-row is left empty.
//
// A cell is on the card colour only when it does something (`onCopy`): the
// fill means "press me" (UX §4). A read-only cell sits on the page with the
// same box, so a grid of both lines up.
export function StatGrid({ stats }: { stats: Stat[] }) {
  const theme = useTheme();
  const styles = useStyles();
  const loneLast = lastStatIsAlone(stats);

  return (
    <View style={styles.grid}>
      {stats.map((stat, index) => {
        const wide = stat.span || (loneLast && index === stats.length - 1);
        // The width is in the key: facts arrive one by one, and a cell that
        // was the lone last one kept its full width on Android once a later
        // fact joined it, when only its style changed.
        const key = `${stat.label}:${wide ? "wide" : "half"}`;
        const content = (
          <>
            <Text style={styles.label}>{stat.label}</Text>
            {/* The glyph shares the value's row rather than being pinned to
                the corner, so a long value wraps before it instead of running
                underneath it. */}
            <View style={styles.valueRow}>
              <Text style={stat.instrument ? styles.instrument : styles.value}>
                <PartsText
                  value={stat.value}
                  parts={stat.parts}
                  setApartRole="rowTitle"
                />
              </Text>
              {stat.onCopy ? (
                <Icon
                  idea="copy"
                  size={14}
                  color={theme.textMuted}
                  style={styles.copyGlyph}
                />
              ) : null}
            </View>
            {stat.note ? <Text style={styles.note}>{stat.note}</Text> : null}
          </>
        );
        return stat.onCopy ? (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={`${stat.label}: ${stat.value}`}
            accessibilityHint={t`Copies it to the clipboard`}
            onPress={stat.onCopy}
            style={({ pressed }) => [
              styles.cell,
              wide && styles.span,
              pressed && styles.pressed,
            ]}
          >
            {content}
          </Pressable>
        ) : (
          <View
            key={key}
            style={[styles.cell, styles.readOnly, wide && styles.span]}
          >
            {content}
          </View>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing(1) },
  cell: {
    flexGrow: 1,
    flexBasis: "47%",
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: radius.md,
    padding: spacing(1.5),
    gap: spacing(0.25),
  },
  readOnly: { backgroundColor: "transparent", borderColor: "transparent" },
  span: { flexBasis: "100%" },
  pressed: { backgroundColor: theme.cardPressed },
  label: { ...muted(theme, textRole.section), letterSpacing: 0.8 },
  valueRow: { flexDirection: "row", alignItems: "flex-end", gap: spacing(1) },
  note: { ...muted(theme, textRole.meta) },
  value: {
    flexShrink: 1,
    ...textRole.heading,
    color: theme.text,
  },
  instrument: { flexShrink: 1, ...textRole.instrument, color: theme.text },
  // Pushed to the cell's right edge; the bottom nudge sits it on the value's
  // baseline rather than on the bottom of its line box.
  copyGlyph: { marginLeft: "auto", marginBottom: spacing(0.5) },
}));
