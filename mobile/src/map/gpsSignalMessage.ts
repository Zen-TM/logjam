import { displayUnits, t } from "@logjam/shared";

/**
 * What the map toast says when the signal is weak (`coarse`) or gone. The
 * error of a weak fix is a distance, so it reads in the units in force.
 * Guard: `gpsSignalMessage.test.ts`.
 */
export function gpsSignalMessage(coarse: boolean): string {
  if (!coarse)
    return t`No GPS signal — the grey arrow is where you last had one.`;
  return displayUnits() === "imperial"
    ? t`Weak GPS signal — your position could be out by hundreds of feet.`
    : t`Weak GPS signal — your position could be out by hundreds of metres.`;
}
