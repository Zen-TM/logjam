// HUD for both point-drawing map tools — route draw and measure.
//
// ONE panel, because the two tools are one interaction: the same anchors, the
// same drag/delete handles, the same snapping. They differ at the EXIT and in
// the ink (shared/DESIGN.md §11) — measure has no Save and draws dotted — and a second
// component would have been a second place for the shared 90 % to rot.
//
// A TOOLBAR, not a card. While a tool is armed it takes the SEARCH PILL'S SLOT
// at the top of the screen — search is not reachable mid-draw anyway, and on a
// phone the map is the thing being worked in, so the chrome should not eat a
// third of it. Compact rows: what you have drawn, then what you can do about it.
// Snapping is a disclosure from the action row, like the colour palette: a
// setting set once, not a block kept on screen.
//
// The route tool also carries the two properties of the LINE it is making —
// direction and colour. They live here rather than in the route's options sheet
// because both of them edit the route, and one "Edit" that lands you on the map
// beats three sheet rows that each do a different thing to a line you cannot
// see. They act on the DRAFT: a reverse or a colour written straight to the
// stored route would disagree with the open editor until Save, and a discard
// would silently keep it. Measure has neither — its points are not a line
// anyone keeps, and a shared panel that grows a tool's private controls is how
// the shared 90 % rots. Both are absent props for measure, exactly as Save is.
//
// The colour palette is a DISCLOSURE, not a permanent strip: ten swatches is a
// third of a phone's map, and this is a toolbar over the thing being worked in.
//
// Two controls that remove things, and the trash is only ever the first:
//   Trash  — clear every point, stay in the tool, undoable.
//            The same glyph, the same words and the same meaning on Logjam Web.
//   ×      — leave the tool. Route draw confirms first (in the caller);
//            measure does not, because a measurement is a question asked once.
// Having these the other way round would read as "cancel throws my work away"
// and leave the trash looking like the safer of the two.
//
// Gain/loss come from the DEM on demand and are simply absent offline — which
// is the case these tools are built for.
import { useState } from "react";
import { Text, View } from "react-native";
import {
  formatDistanceM,
  routeLengthM,
  mapSnapButtonLabel,
  mapMeasurePointsLabel,
  mapMeasureVerbs,
  type MapMeasureVerb,
  type MapMeasureVerbId,
  MAP_MEASURE_START_NOTE,
  MAX_ROUTE_POINTS,
  TRACK_COLORS,
  trackColorName,
  type SnapMode,
  t,
} from "@logjam/shared";

import {
  radius,
  spacing,
  withAlpha,
  makeStyles,
  useTheme,
  muted,
  veil,
} from "../theme";
import { Button, IconButton, ColourField, FieldError } from "../ui";
import { ElevationReadout } from "./ElevationReadout";
import { SnapPicker } from "./SnapPicker";
import { useElevationProfile } from "./useElevationProfile";

const SAVING = t`Saving…`;
const VERBS = Object.fromEntries(
  mapMeasureVerbs("gps").map((verb) => [verb.id, verb]),
) as Record<MapMeasureVerbId, MapMeasureVerb>;

export function DraftToolPanel({
  tool,
  points,
  anchorCount,
  canUndo,
  atCap,
  editingName,
  saving,
  onUndo,
  onClear,
  onSave,
  onDiscard,
  onReverse,
  color,
  onColorChange,
  snapMode,
  onSnapModeChange,
  allowNetwork = true,
}: {
  /** Which tool owns the taps — the only thing that varies in this panel. */
  tool: "route" | "measure";
  points: readonly [number, number][];
  /** User-placed vertices — what the count reports, never snapped filler. */
  anchorCount: number;
  canUndo: boolean;
  atCap: boolean;
  /** Set when editing a saved route, so the HUD says which. */
  editingName: string | null;
  saving: boolean;
  onUndo: () => void;
  onClear: () => void;
  /** Absent for measure: its points are a question, not an asset. */
  onSave?: () => void;
  onDiscard: () => void;
  /** Route only — flip the draft's direction. */
  onReverse?: () => void;
  /** The draft's colour, once picked. Null draws in the default accent. */
  color?: string | null;
  /** Route only — set the colour the draft saves with. */
  onColorChange?: (color: string) => void;
  snapMode: SnapMode;
  onSnapModeChange: (mode: SnapMode) => void;
  /**
   * False in "Simulating offline mode": elevation then comes only from tiles
   * already on the phone, and nothing goes out.
   */
  allowNetwork?: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const { profile, loading } = useElevationProfile([points], { allowNetwork });
  const hasLine = points.length >= 2;
  const [snapOpen, setSnapOpen] = useState(false);

  return (
    <View style={styles.bar}>
      <View style={styles.readoutRow}>
        <Text style={styles.distance}>
          {hasLine
            ? formatDistanceM(routeLengthM(points as [number, number][]))
            : "—"}
        </Text>
        <Text style={styles.meta}>
          {anchorCount === 0
            ? tool === "measure"
              ? MAP_MEASURE_START_NOTE.gps
              : t`Tap the map to start`
            : mapMeasurePointsLabel(anchorCount)}
        </Text>
        <View style={styles.spacer} />
      </View>
      <ElevationReadout profile={profile} loading={loading} />

      {editingName ? (
        <Text
          style={styles.editing}
          numberOfLines={1}
        >{t`Editing “${editingName}”`}</Text>
      ) : null}

      {atCap ? (
        <FieldError
          message={t`Maximum of ${MAX_ROUTE_POINTS} points reached.`}
        />
      ) : null}

      {/* Two groups in one row: what you do to the line on the left, what the
          line is and how you leave it on the right. The picked point's delete
          verb is NOT here — it rides next to the point itself on the map
          (RouteDraftLayer), where the thumb already is. */}
      <View style={styles.actions}>
        <View style={styles.group}>
          <IconButton
            icon="undo"
            accessibilityLabel={VERBS.undo.label}
            disabled={!canUndo || saving}
            disabledReason={saving ? SAVING : t`Nothing to undo`}
            onPress={onUndo}
          />
          <IconButton
            icon="delete"
            accessibilityLabel={VERBS.clear.label}
            disabled={points.length === 0 || saving}
            disabledReason={saving ? SAVING : t`Nothing to clear`}
            onPress={onClear}
          />
          <Button
            label={mapSnapButtonLabel(snapMode)}
            icon={snapOpen ? "collapse" : "expand"}
            variant="ghost"
            compact
            disabled={saving}
            disabledReason={SAVING}
            onPress={() => setSnapOpen((open) => !open)}
          />
        </View>
        <View style={styles.group}>
          {onReverse ? (
            <IconButton
              icon="reverse"
              accessibilityLabel={t`Reverse the direction of this route`}
              disabled={!hasLine || saving}
              disabledReason={saving ? SAVING : t`Needs two points`}
              onPress={onReverse}
            />
          ) : null}
          {/* THE SWATCH IS THE CONTROL, not a glyph tinted with the colour: a
              droplet asks the user to decode a metaphor before they can see
              what it is set to, while a filled square IS the answer. It keeps
              an IconButton's 40pt box so it lines up with the buttons either
              side of it and stays a real tap target. */}
          {onColorChange ? (
            <ColourField
              label={t`Route colour`}
              hideLabel
              palette={TRACK_COLORS}
              value={color ?? theme.accent}
              nameOf={trackColorName}
              disabled={saving}
              onChange={onColorChange}
            />
          ) : null}
          <IconButton
            icon="close"
            accessibilityLabel={
              tool === "measure" ? VERBS.leave.label : t`Cancel drawing`
            }
            disabled={saving}
            disabledReason={SAVING}
            onPress={onDiscard}
          />
          {onSave ? (
            <Button
              label={saving ? t`Saving…` : t`Save`}
              icon="done"
              compact
              disabled={!hasLine || saving}
              disabledReason={saving ? SAVING : t`Needs two points`}
              onPress={onSave}
            />
          ) : null}
        </View>
      </View>

      {snapOpen ? (
        <SnapPicker
          mode={snapMode}
          onChange={onSnapModeChange}
          disabled={saving}
        />
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  bar: {
    backgroundColor: withAlpha(theme.page, veil.map),
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: theme.accent,
    paddingHorizontal: spacing(1.5),
    paddingVertical: spacing(1),
    gap: spacing(1),
  },
  readoutRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: spacing(1),
  },
  distance: {
    ...textRole.heading,
    color: theme.text,
    fontVariant: ["tabular-nums"],
  },
  meta: { ...muted(theme, textRole.meta), flexShrink: 1 },
  editing: { ...muted(theme, textRole.meta) },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing(1),
  },
  group: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  spacer: { flex: 1 },
}));
