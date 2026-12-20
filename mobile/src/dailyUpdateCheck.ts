// Looks for an OTA update once a day, on any network, and downloads it for the
// next cold launch. expo-updates' own launch check is off
// (`updates.checkAutomatically` in app.json), so a launch never waits on the
// update server. Never reloads: an update applies when the app next starts, not
// under the user's hands. Guard: dailyUpdateCheck.test.ts.
import * as Updates from "expo-updates";

import { readPref, writePref } from "./prefsDb";

const LAST_CHECK_KEY = "updates.lastCheck";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True when the last completed check is a day old or more. A missing, unreadable
 * or future time (a clock set back) counts as due, so the check cannot stick.
 */
export function updateCheckDue(lastCheck: string | null, now: number): boolean {
  const last = lastCheck === null ? NaN : Number(lastCheck);
  return !(now >= last && now - last < DAY_MS);
}

/** Run once after launch. Failures are dropped: the next launch tries again. */
export async function checkForUpdateOnce(now = Date.now()): Promise<void> {
  if (__DEV__ || !Updates.isEnabled) return;
  if (!updateCheckDue(readPref(LAST_CHECK_KEY), now)) return;
  try {
    const check = await Updates.checkForUpdateAsync();
    if (check.isAvailable) await Updates.fetchUpdateAsync();
    writePref(LAST_CHECK_KEY, String(now));
  } catch {
    // Offline or the server is down. Nothing is logged: the request names the
    // update server and the phone's runtime, and a retry costs nothing.
  }
}
