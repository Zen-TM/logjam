// Which compass warning the map shows, if any.
//
// The two warnings are drawn one at a time, interference first: it is the one
// with a cause the user can remove. The Settings → Map switch turns both off,
// and the × on a warning hides that one until Logjam GPS next starts. Nothing
// here is stored: the dismissals are module state, so they outlive the map
// screen remounting and not the process.

export type CompassWarning = "interference" | "calibration";

let dismissed: readonly CompassWarning[] = [];

export function dismissedCompassWarnings(): readonly CompassWarning[] {
  return dismissed;
}

/** Hide `warning` until the next start; returns the new set for React state. */
export function dismissCompassWarning(
  warning: CompassWarning,
): readonly CompassWarning[] {
  if (!dismissed.includes(warning)) dismissed = [...dismissed, warning];
  return dismissed;
}

export function visibleCompassWarning({
  enabled,
  interference,
  calibration,
  dismissed,
}: {
  enabled: boolean;
  interference: boolean;
  calibration: boolean;
  dismissed: readonly CompassWarning[];
}): CompassWarning | null {
  if (!enabled) return null;
  if (interference && !dismissed.includes("interference"))
    return "interference";
  if (calibration && !dismissed.includes("calibration")) return "calibration";
  return null;
}

/**
 * Should the next probe come quickly? Only while a warning that could be shown
 * is up or being confirmed: with the switch off, or the warning dismissed,
 * nobody is watching it clear, so the slow cadence is enough.
 */
export function compassProbesUrgent({
  enabled,
  interferenceUrgent,
  calibrationUrgent,
  dismissed,
}: {
  enabled: boolean;
  interferenceUrgent: boolean;
  calibrationUrgent: boolean;
  dismissed: readonly CompassWarning[];
}): boolean {
  return (
    enabled &&
    ((interferenceUrgent && !dismissed.includes("interference")) ||
      (calibrationUrgent && !dismissed.includes("calibration")))
  );
}
