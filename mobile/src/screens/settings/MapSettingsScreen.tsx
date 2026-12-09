// Settings → Map: how the map screen behaves on THIS phone.
//
// Every preference here is device-scoped and stored in `prefsDb`, so the whole
// page works as a guest, works with no signal, and reads synchronously — there
// is no loading state on this screen and no row that can be blocked (§10's
// reason-in-subtitle has nothing to say here).
//
// The map reads these on FOCUS, not only at mount (`MapScreen`'s
// `useFocusEffect`), so a change made here is in place by the time the user
// swipes back to the map. The one exception is the marker colour, which is a
// layer style and re-renders immediately.
//
// WHY NO SNAP PICKER: snapping governs what the NEXT TAP of a drafting tool
// does, so it belongs in that tool's HUD where it already lives (DESIGN.md —
// tool behaviour goes with the tool, not in a settings page).
//
// PRIVACY: sides, colours, enums and two sampling numbers. Nothing positional.
import { useCallback, useState } from "react";
import { formatHeight, t } from "@logjam/shared";

import {
  isCompassEnabled,
  setCompassEnabled,
} from "../../map/compassPreference";
import {
  currentDeclinationDeg,
  isDeclinationLearned,
  lastCompassDiagnostics,
} from "../../map/heading";
import { ensureForegroundLocationPermission } from "../../map/locationPermission";
import {
  MARKER_COLORS,
  MARKER_COLOR_ORDER,
  isNorthUpLocked,
  isCompassWarningsEnabled,
  isScaleBarEnabled,
  isSpeedElevationEnabled,
  writeCompassWarningsEnabled,
  writeSpeedElevationEnabled,
  readKeepAwakeMode,
  readLongPressAction,
  readMapControlSide,
  readMarkerColorId,
  readNorthReference,
  writeKeepAwakeMode,
  writeLongPressAction,
  writeMapControlSide,
  writeMarkerColorId,
  writeNorthReference,
  writeNorthUpLocked,
  writeScaleBarEnabled,
  type KeepAwakeMode,
  type LongPressAction,
  type MapControlSide,
  type MarkerColorId,
  type NorthReference,
} from "../../map/mapPreferences";
import {
  ACCURACY_LIMITS,
  readAccuracyLimitM,
  readFixRate,
  writeAccuracyLimitM,
  writeFixRate,
  type AccuracyLimitM,
  type FixRate,
} from "../../tracks/recordingPreferences";
import {
  ensureStepPermission,
  readSensorLoggingEnabled,
  sensorCapabilities,
  sensorLoggingAvailable,
  sensorLogStatus,
  SENSOR_LOG_MB_PER_HOUR,
  writeSensorLoggingEnabled,
} from "../../tracks/sensorLog";
import { applyRecordingOptionsToActiveTrack } from "../../tracks/trackRecorder";
import {
  ScreenScroll,
  SectionHeader,
  ColourField,
  Toast,
  type ToastMessage,
} from "../../ui";
import { ChoiceGroup, PreferenceRow } from "./settingsKit";

// The action key stays `waypoint` (it is a stored preference), the WORD does
// not: a waypoint is a place of the Marker type now, and this screen and the
// long-press sheet are one vocabulary (DESIGN.md).
const LONG_PRESS_LABELS: Record<LongPressAction, string> = {
  ask: t`Ask each time`,
  waypoint: t`Drop a marker`,
  navigate: t`Navigate`,
  route: t`Draw a route`,
  measure: t`Measure`,
  place: t`Add place`,
};

/**
 * Nothing for `true` — it is the default and agrees with everything else on the
 * screen. `magnetic` gets a line because it is the one that makes two things on
 * the same screen disagree, and the user has to know which one moved.
 */
const NORTH_REFERENCE_HINTS: Partial<Record<NorthReference, string>> = {
  magnetic: t`Applies only to the compass — the map is always oriented true north.`,
};

/**
 * The declination in force, spelled out under the control it explains.
 *
 * It is the whole of the difference between the two options above, so this is
 * where it belongs — not in a row of its own, where it would read as a setting
 * rather than as a fact about where the user is standing. Deliberately at the
 * bottom of the hint and in plain words: nobody needs it, and the one person
 * who does is transferring a bearing onto a paper topo and wants the number.
 *
 * It also says whether the value is REAL or the fallback, which is otherwise
 * unobservable — the app derives the true declination from a location fix
 * (heading.ts, `learnDeclination`) and quietly uses a single NSW constant until
 * it gets one. "Which of those am I on" is otherwise a question nothing on the
 * device can answer.
 */
/**
 * What the compass itself is reporting, under the control that depends on it.
 *
 * Provisional in the sense that every threshold above it is set from little
 * data — this line is how that gets tuned. It is also the only place a user
 * can find out whether the app thinks their compass is healthy.
 */
function compassHint(): string {
  return t`Compass: ${lastCompassDiagnostics()}`;
}

function declinationHint(): string {
  const degrees = Math.abs(currentDeclinationDeg()).toFixed(1);
  const east = currentDeclinationDeg() >= 0;
  return isDeclinationLearned()
    ? east
      ? t`Magnetic north is ${degrees}° east of true north here.`
      : t`Magnetic north is ${degrees}° west of true north here.`
    : east
      ? t`Assuming ${degrees}° east for NSW — no GPS fix yet to measure it.`
      : t`Assuming ${degrees}° west for NSW — no GPS fix yet to measure it.`;
}

const KEEP_AWAKE_LABELS: Record<KeepAwakeMode, string> = {
  off: t`Never`,
  recording: t`While recording`,
  map: t`On the map`,
};

const FIX_RATE_LABELS: Record<FixRate, string> = {
  finest: t`Finest`,
  detailed: t`Detailed`,
  balanced: t`Balanced`,
  batterySaver: t`Battery saver`,
};

/**
 * The actual rate: two words the labels can only gesture at.
 *
 * It describes the RECORDED LINE, not the marker on the map — the map keeps its
 * own faster watcher for the marker while it is on screen (see MapScreen's
 * position effect), so the saving these presets buy is the one that accrues for
 * the rest of the trip, with the phone in a pack. Saying otherwise on this
 * screen would be a promise the map breaks the moment the user looks at it.
 */
const FIX_RATE_HINTS: Record<FixRate, string> = {
  finest: t`A recorded position every 3 seconds. Shortest battery life.`,
  detailed: t`A recorded position every 10 seconds.`,
  balanced: t`A recorded position every 30 seconds. The default.`,
  batterySaver: t`A recorded position every 2 minutes. Longest battery life, roughest line.`,
};

function accuracyLabel(limit: AccuracyLimitM): string {
  return limit === 0 ? t`Keep all` : formatHeight(limit);
}

export function MapSettingsScreen() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "error") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );
  // Every write can fail (a full or unavailable store), and a switch that
  // silently reverts on the next launch is the failure this must not have.
  const stored = useCallback(
    (ok: boolean) => {
      if (!ok) notify(t`This phone wouldn't store that setting.`);
      return ok;
    },
    [notify],
  );

  const [controlSide, setControlSide] =
    useState<MapControlSide>(readMapControlSide);
  const [markerColorId, setMarkerColorId] =
    useState<MarkerColorId>(readMarkerColorId);
  const [keepAwake, setKeepAwake] = useState<KeepAwakeMode>(readKeepAwakeMode);
  const [northUp, setNorthUp] = useState(isNorthUpLocked);
  const [longPress, setLongPress] =
    useState<LongPressAction>(readLongPressAction);
  const [compassEnabled, setCompassEnabledState] = useState(isCompassEnabled);
  const [northReference, setNorthReference] =
    useState<NorthReference>(readNorthReference);
  const [scaleBar, setScaleBar] = useState(isScaleBarEnabled);
  const [speedElevation, setSpeedElevation] = useState(isSpeedElevationEnabled);
  const [compassWarnings, setCompassWarnings] = useState(
    isCompassWarningsEnabled,
  );
  const [accuracyLimit, setAccuracyLimit] =
    useState<AccuracyLimitM>(readAccuracyLimitM);
  const [sensorLogging, setSensorLogging] = useState(readSensorLoggingEnabled);
  // Read once: the answer is a property of the handset AND of the build (a user
  // build has no logger compiled in at all), and neither can change while this
  // screen is open.
  const [sensorCaps] = useState(sensorCapabilities);
  const [fixRate, setFixRate] = useState<FixRate>(readFixRate);

  // Turning the compass ON is where the location permission gets asked for — it
  // needs one, and a switch that goes on and shows nothing is the failure mode
  // worth one prompt to avoid.
  //
  // THE STATE MOVES FIRST, and that is what stops the switch jittering. RN's
  // Switch animates to the new position the moment it is pressed, then snaps
  // back to whatever `value` still says on the next render — so an await
  // between the press and the state, even one that resolves immediately with
  // the permission already granted, would draw on → off → on. Moving first and
  // reverting on refusal means the only animation the user sees is the one
  // their thumb asked for.
  const toggleCompass = useCallback(async () => {
    const next = !compassEnabled;
    setCompassEnabledState(next);
    if (next && !(await ensureForegroundLocationPermission())) {
      setCompassEnabledState(!next);
      return;
    }
    if (!stored(setCompassEnabled(next))) setCompassEnabledState(!next);
  }, [compassEnabled, stored]);

  // Same shape as the compass toggle above, and for a stronger reason: this
  // one needs a POSITION, so a switch that goes on and shows two dashes
  // forever is exactly what one permission prompt avoids.
  const toggleSpeedElevation = useCallback(async () => {
    const next = !speedElevation;
    setSpeedElevation(next);
    if (next && !(await ensureForegroundLocationPermission())) {
      setSpeedElevation(!next);
      return;
    }
    if (!stored(writeSpeedElevationEnabled(next))) setSpeedElevation(!next);
  }, [speedElevation, stored]);

  return (
    <>
      <ScreenScroll>
        {/* ── Layout ────────────────────────────────────────────────────── */}
        <ChoiceGroup
          label={t`Button side`}
          options={[
            { value: "right", label: t`Right` },
            { value: "left", label: t`Left` },
          ]}
          value={controlSide}
          onChange={(next) => {
            const side = next as MapControlSide;
            if (!stored(writeMapControlSide(side))) return;
            setControlSide(side);
          }}
          // Says the compass and scale bar move too, because that is the part
          // a one-word chip can't: they swap with the buttons rather than
          // staying put. Search is the exception and is not worth a sentence.
          hint={t`The compass and scale bar move to the other side.`}
        />

        <SectionHeader title={t`Your location marker`} />
        <ColourField
          icon="colour"
          label={t`Colour`}
          palette={MARKER_COLOR_ORDER.map((id) => MARKER_COLORS[id])}
          value={MARKER_COLORS[markerColorId]}
          nameOf={(color) =>
            MARKER_COLOR_ORDER.find((id) => MARKER_COLORS[id] === color) ??
            color
          }
          onChange={(color) => {
            const id = MARKER_COLOR_ORDER.find(
              (candidate) => MARKER_COLORS[candidate] === color,
            );
            if (!id || !stored(writeMarkerColorId(id))) return;
            setMarkerColorId(id);
          }}
        />

        <SectionHeader title={t`On the map`} />
        <PreferenceRow
          icon="northUp"
          title={t`Map always north-up`}
          value={northUp}
          ready
          onToggle={() => {
            const next = !northUp;
            if (!stored(writeNorthUpLocked(next))) return;
            setNorthUp(next);
          }}
        />
        <PreferenceRow
          icon="scaleBar"
          title={t`Scale bar`}
          value={scaleBar}
          ready
          onToggle={() => {
            const next = !scaleBar;
            if (!stored(writeScaleBarEnabled(next))) return;
            setScaleBar(next);
          }}
        />

        {/* The two instruments that keep a sensor running carry the same one-line
            cost, said the same way — a per-row variation would read as a
            difference in kind when the only difference is which sensor. */}
        <PreferenceRow
          icon="compass"
          title={t`Compass`}
          subtitle={t`Uses more battery on the map.`}
          value={compassEnabled}
          ready
          onToggle={() => void toggleCompass()}
        />

        {/* Beneath the two instruments it joins in the same stack. */}
        <PreferenceRow
          icon="elevation"
          title={t`Speed and elevation`}
          subtitle={t`Uses more battery on the map.`}
          value={speedElevation}
          ready
          onToggle={() => void toggleSpeedElevation()}
        />

        <PreferenceRow
          icon="warning"
          title={t`Compass warnings`}
          subtitle={t`Warns if the compass is wrong.`}
          value={compassWarnings}
          ready
          onToggle={() => {
            const next = !compassWarnings;
            if (!stored(writeCompassWarningsEnabled(next))) return;
            setCompassWarnings(next);
          }}
        />

        <ChoiceGroup
          label={t`Compass bearings from`}
          options={[
            { value: "true", label: t`True north` },
            { value: "magnetic", label: t`Magnetic north` },
          ]}
          value={northReference}
          hint={[
            NORTH_REFERENCE_HINTS[northReference],
            declinationHint(),
            compassHint(),
          ]
            .filter(Boolean)
            .join(" ")}
          disabledReason={compassEnabled ? undefined : t`Needs the compass`}
          onChange={(next) => {
            const reference = next as NorthReference;
            if (!stored(writeNorthReference(reference))) return;
            setNorthReference(reference);
          }}
        />

        <ChoiceGroup
          label={t`Press and hold the map to`}
          options={(Object.keys(LONG_PRESS_LABELS) as LongPressAction[]).map(
            (action) => ({
              value: action,
              label: LONG_PRESS_LABELS[action],
            }),
          )}
          value={longPress}
          onChange={(next) => {
            const action = next as LongPressAction;
            if (!stored(writeLongPressAction(action))) return;
            setLongPress(action);
          }}
        />

        <ChoiceGroup
          label={t`Keep the screen on`}
          options={(Object.keys(KEEP_AWAKE_LABELS) as KeepAwakeMode[]).map(
            (mode) => ({
              value: mode,
              label: KEEP_AWAKE_LABELS[mode],
            }),
          )}
          value={keepAwake}
          onChange={(next) => {
            const mode = next as KeepAwakeMode;
            if (!stored(writeKeepAwakeMode(mode))) return;
            setKeepAwake(mode);
          }}
        />

        {/* ── Recording ─────────────────────────────────────────────────── */}
        <SectionHeader title={t`Recording`} />
        <ChoiceGroup
          label={t`Track detail`}
          options={(Object.keys(FIX_RATE_LABELS) as FixRate[]).map((rate) => ({
            value: rate,
            label: FIX_RATE_LABELS[rate],
          }))}
          value={fixRate}
          hint={FIX_RATE_HINTS[fixRate]}
          onChange={(next) => {
            const rate = next as FixRate;
            if (!stored(writeFixRate(rate))) return;
            setFixRate(rate);
            // A recording in progress takes the new rate now, rather than at
            // the next one — a user drops to the finest rate FOR a tricky
            // stretch, and getting it on the following trip is no use.
            applyRecordingOptionsToActiveTrack()
              .then((applied) => {
                if (applied)
                  notify(t`Recording now at the new detail.`, "done");
              })
              .catch((error: unknown) => {
                console.error(error);
                notify(t`Couldn't change the recording in progress.`);
              });
          }}
        />

        <ChoiceGroup
          label={t`Discard track positions less accurate than`}
          options={ACCURACY_LIMITS.map((limit) => ({
            value: String(limit),
            label: accuracyLabel(limit),
          }))}
          value={String(accuracyLimit)}
          onChange={(next) => {
            const limit = Number(next) as AccuracyLimitM;
            if (!stored(writeAccuracyLimitM(limit))) return;
            setAccuracyLimit(limit);
          }}
        />

        {/* ── Research ──────────────────────────────────────────────────────
            Developer-only, default off, and worded as what it is rather than
            as a feature: it costs battery, it produces a file only a laptop
            can read, and nothing in the app gets better while it is on. It is
            here rather than behind a hidden gesture because the person who
            needs it is the person carrying the phone into the place, and a
            setting they cannot find is a trip's data lost. */}
        {sensorLoggingAvailable() && sensorCaps != null && (
          <PreferenceRow
            icon="sensors"
            title={t`Log raw sensors`}
            subtitle={sensorLoggingSubtitle(sensorCaps, sensorLogging)}
            subtitleNumberOfLines={4}
            value={sensorLogging}
            ready
            onToggle={() => {
              const next = !sensorLogging;
              if (!stored(writeSensorLoggingEnabled(next))) return;
              setSensorLogging(next);
              // The step counter needs ACTIVITY_RECOGNITION at runtime, and a
              // manifest entry does not grant it — without the prompt that
              // channel is silently empty and reads exactly like a phone that
              // never moved. Asked on the way ON only, and a refusal costs the
              // step column and nothing else.
              if (next) void ensureStepPermission();
              // Takes effect at the NEXT recording, deliberately: starting a
              // logger into a run already in progress would produce a file
              // whose first half is missing, and nothing downstream could tell
              // that from a phone that stopped sampling.
              notify(
                next
                  ? t`Raw sensors will be logged from the next recording.`
                  : t`Sensor logging off from the next recording.`,
                "done",
              );
            }}
          />
        )}
      </ScreenScroll>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </>
  );
}

/**
 * What the toggle actually costs and what it produces, in the two sentences a
 * user needs before turning it on. The capability list matters because the
 * answer is per-handset: a phone with no barometer contributes nothing to the
 * elevation question and should not imply it does.
 */
function sensorLoggingSubtitle(
  caps: NonNullable<ReturnType<typeof sensorCapabilities>>,
  enabled: boolean,
): string {
  const channels = [
    caps.gyroscope && caps.accelerometer ? t`Motion` : null,
    caps.barometer ? t`pressure` : null,
    caps.stepCounter ? t`steps` : null,
    t`satellites`,
    t`GPS positions`,
  ].filter(Boolean) as string[];
  // Cost first, and in the same breath as what it buys: the row is four lines
  // and the sentence a user needs before flipping it is the price, not the
  // reassurance. The privacy line stays because it is the second question
  // everyone asks of a thing called "raw sensors": the file holds positions
  // now, so what it can truthfully say is where the file goes.
  // Disk is stated because it is the larger of the two costs and the one that
  // can take the recording down with it if it runs out.
  const what =
    caps.imuFifoEvents > 0
      ? t`${channels.join(", ")} to a file on this phone — costs a few percent of battery and about ${SENSOR_LOG_MB_PER_HOUR} MB an hour.`
      : t`${channels.join(", ")} to a file on this phone — costs some of battery and about ${SENSOR_LOG_MB_PER_HOUR} MB an hour.`;
  if (!enabled) return what;
  const status = sensorLogStatus();
  const tail =
    status == null || !status.logging
      ? t`On from the next recording.`
      : t`Logging now — ${(status.bytes / 1_000_000).toFixed(1)} MB.`;
  return `${what} ${tail}`;
}
