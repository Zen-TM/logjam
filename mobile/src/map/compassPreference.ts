// The compass tape's on/off switch (Settings → This phone).
//
// DEVICE-scoped like the app lock, and for the same kind of reason: it is a
// statement about this handset (it runs the magnetometer, and a phone whose
// compass reads badly is a phone-specific problem), not an account preference
// to push to the user's other devices.
//
// Defaults to ON. It runs the magnetometer and the accelerometer, only while
// the map tab is focused and in front (ADR 0010).
import { readPref, writePref } from "../prefsDb";

const COMPASS_PREF_KEY = "mapCompassEnabled";

/** Synchronous: the map's first frame is already right. Only an explicit "off"
 *  is off. */
export function isCompassEnabled(): boolean {
  return readPref(COMPASS_PREF_KEY) !== "off";
}

/** False when the device refused to store it, so the caller can say so. */
export function setCompassEnabled(enabled: boolean): boolean {
  return writePref(COMPASS_PREF_KEY, enabled ? "on" : "off");
}
