// The slope bands, edited from the Terrain tab of the layers sheet: the same
// table as Logjam Web's, driven by the same edits (`@logjam/shared`). Every
// editable number is a boundary, so a gap or an overlap cannot be made.
//
// An edit is drawn and kept on the phone at once, then sent to the account
// once the user pauses (`slopeBandsPreference.ts`, which also says why there
// is no outbox for it).
import { useEffect, useMemo, useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  hasSlopeScaleEnd,
  insertSlopeBand,
  MAP_TERRAIN,
  nextSlopeBandsEdit,
  removeSlopeBand,
  rgbaCssFromHex,
  setSlopeScale,
  setSlopeScaleColour,
  setSlopeThreshold,
  setSlopeUpper,
  slopeBandsError,
  slopeBoundaryError,
  slopeBoundaryRange,
  slopeScale,
  DEFAULT_SLOPE_SCALE,
  SLOPE_SCALE_COLOURS,
  type SlopeBand,
  type SlopeBandsEdit,
  t,
} from "@logjam/shared";

import { radius, spacing, makeStyles, useTheme } from "../theme";
import { Button, ColourField, FieldError, IconButton } from "../ui";
import {
  editSlopeBands,
  flushSlopeBands,
  useSlopeBands,
  useSlopeBandsSendFailed,
} from "./slopeBandsPreference";

const SEND_FAILED = t`Saved on this phone, but it didn't reach your account. Logjam Web will not show it yet.`;

/** The bands as the editor holds them: what is typed, valid or not. */
function useSlopeBandsEdit() {
  const kept = useSlopeBands();
  const [edit, setEdit] = useState<SlopeBandsEdit | null>(null);
  // Closing the editor sends what is waiting rather than dropping it.
  useEffect(() => flushSlopeBands, []);

  return {
    bands: edit?.bands ?? kept,
    setBands: (bands: SlopeBand[]) => {
      const next = nextSlopeBandsEdit(edit, bands);
      setEdit(next);
      if (next.lastValid && next.lastValid !== edit?.lastValid)
        editSlopeBands(next.lastValid);
    },
    sendError: useSlopeBandsSendFailed() ? SEND_FAILED : null,
  };
}

/** The editor, as the layers sheet shows it in place of the tabs. */
export function SlopeBandsEditor() {
  const styles = useStyles();
  const { bands, setBands, sendError } = useSlopeBandsEdit();
  const scale = slopeScale(bands);
  const error = slopeBandsError(bands);
  const add = (position: number) => {
    const next = insertSlopeBand(bands, position);
    if (next) setBands(next);
  };

  return (
    <View style={styles.body}>
      <Text style={styles.intro}>{MAP_TERRAIN.copy.slopeBandsIntro}</Text>

      <ColourField
        icon="colour"
        label={t`Shallowest colour`}
        palette={SLOPE_SCALE_COLOURS}
        value={scale.start.slice(0, 7)}
        onChange={(rgb) => setBands(setSlopeScaleColour(bands, "start", rgb))}
      />
      {hasSlopeScaleEnd(bands) ? (
        <ColourField
          icon="colour"
          label={t`Steepest colour`}
          palette={SLOPE_SCALE_COLOURS}
          value={scale.end.slice(0, 7)}
          onChange={(rgb) => setBands(setSlopeScaleColour(bands, "end", rgb))}
        />
      ) : null}
      <Button
        compact
        variant="outlineAccent"
        label={t`Reset colours`}
        onPress={() =>
          setBands(
            setSlopeScale(
              bands,
              DEFAULT_SLOPE_SCALE.start,
              DEFAULT_SLOPE_SCALE.end,
            ),
          )
        }
      />

      <View style={styles.table}>
        <BoundaryRow
          lead={t`Transparent below`}
          label={t`Transparency threshold in degrees`}
          value={bands[0].fromDeg}
          range={slopeBoundaryRange(bands, "threshold")}
          onCommit={(deg) => setBands(setSlopeThreshold(bands, deg))}
          onAdd={insertSlopeBand(bands, 0) ? () => add(0) : undefined}
        />
        {bands.map((band, idx) => (
          <BoundaryRow
            key={idx}
            lead={t`${band.fromDeg}° to`}
            label={t`Band ${idx + 1} upper angle in degrees`}
            removeLabel={t`Remove band ${idx + 1}`}
            value={band.toDeg}
            range={slopeBoundaryRange(bands, idx)}
            colour={band.colour}
            onCommit={(deg) => setBands(setSlopeUpper(bands, idx, deg))}
            onRemove={
              bands.length > 1
                ? () => setBands(removeSlopeBand(bands, idx))
                : undefined
            }
            onAdd={
              insertSlopeBand(bands, idx + 1) ? () => add(idx + 1) : undefined
            }
          />
        ))}
      </View>

      <FieldError message={error ?? sendError} />
    </View>
  );
}

/** One boundary: the number is the only thing typed; the rest is read. */
function BoundaryRow({
  lead,
  label,
  removeLabel,
  value,
  range,
  colour,
  onCommit,
  onRemove,
  onAdd,
}: {
  lead: string;
  label: string;
  /** Names the remove button; needed with `onRemove`. */
  removeLabel?: string;
  value: number;
  range: { min: number; max: number };
  /** The band's own colour; absent on the transparency threshold. */
  colour?: string;
  onCommit: (deg: number) => void;
  onRemove?: () => void;
  /** Absent when there is no room (eight bands, or no whole degree left). */
  onAdd?: () => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const swatch = useMemo(
    () => (colour ? rgbaCssFromHex(colour) : "transparent"),
    [colour],
  );

  const commit = () => {
    if (draft == null) return;
    const why = slopeBoundaryError(range, draft);
    // Told rather than snapped back: the reason stays until the next keystroke.
    setProblem(why);
    if (why == null && Number(draft) !== value) onCommit(Number(draft));
    setDraft(null);
  };

  return (
    <View>
      <View style={styles.line}>
        <Text style={styles.lead}>{lead}</Text>
        <TextInput
          style={styles.input}
          value={draft ?? String(value)}
          onChangeText={(text) => {
            setDraft(text);
            setProblem(null);
          }}
          onBlur={commit}
          onSubmitEditing={commit}
          keyboardType="number-pad"
          returnKeyType="done"
          maxLength={2}
          selectTextOnFocus
          accessibilityLabel={label}
        />
        <Text style={styles.lead}>°</Text>
        <View
          style={[
            styles.swatch,
            { backgroundColor: swatch, borderColor: theme.lineStrong },
          ]}
        />
        <View style={styles.actions}>
          {onRemove && removeLabel ? (
            <IconButton
              icon="delete"
              accessibilityLabel={removeLabel}
              onPress={onRemove}
            />
          ) : null}
          <IconButton
            icon="add"
            accessibilityLabel={t`Add a band here`}
            disabled={!onAdd}
            disabledReason={t`No room for another band here`}
            onPress={onAdd ?? (() => undefined)}
          />
        </View>
      </View>
      <FieldError message={problem} />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1.5) },
  intro: { ...textRole.body, color: theme.textMuted },
  table: { gap: spacing(0.5) },
  line: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  lead: { ...textRole.body, color: theme.text },
  input: {
    ...textRole.body,
    color: theme.text,
    backgroundColor: theme.field,
    borderWidth: 1,
    borderColor: theme.lineStrong,
    borderRadius: radius.md,
    paddingVertical: spacing(1),
    paddingHorizontal: spacing(1.5),
    minWidth: spacing(6),
    textAlign: "center",
  },
  swatch: {
    width: spacing(4),
    height: spacing(4),
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  actions: { flexDirection: "row", marginLeft: "auto" },
}));
