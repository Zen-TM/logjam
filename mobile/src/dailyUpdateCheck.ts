// Looks for an OTA update once a day, on any network, and downloads it for the
// next cold launch. expo-updates' own launch check is off
// (`updates.checkAutomatically` in app.json), so a launch never waits on the
// update server. Never reloads: an update applies when the app next starts, not
// under the user's hands. Guard: dailyUpdateCheck.test.ts.
//
// A guest gets the check too, deliberately not gated through
// auth/capabilities.ts (mobile/AGENTS.md) and not disabled for a guest
// (docs/decisions/0007): the request is unauthenticated, carries no account or
// logbook data (what it does carry is in privacy.html, "App updates") and
// replaces the launch check Expo made for every build, guests included. Without
// it a guest's phone would never get a fix.
import * as Updates from "expo-updates";

import { readPref, writePref } from "./prefsDb";

const LAST_CHECK_KEY = "updates.lastCheck";
const DAY_MS = 24 * 60 * 60 * 1000;
// Long enough to stay out of the first sync after sign-in and the first map load.
export const CHECK_DELAY_MS = 60_000;

/**
 * True when the last completed check is a day old or more. A missing, unreadable
 * or future time (a clock set back) counts as due, so the check cannot stick.
 */
export function updateCheckDue(lastCheck: string | null, now: number): boolean {
  const last = lastCheck === null ? NaN : Number(lastCheck);
  return !(now >= last && now - last < DAY_MS);
}

/** Start the check after a minute; the returned function cancels it. */
export function scheduleUpdateCheck(): () => void {
  const timer = setTimeout(() => void checkForUpdateOnce(), CHECK_DELAY_MS);
  return () => clearTimeout(timer);
}

/** Run once after launch. Failures are dropped: the next launch tries again. */
export async function checkForUpdateOnce(now = Date.now()): Promise<void> {
  // No channel: a build made outside EAS (build-local-apk.sh), which the
  // endpoint answers 400 and never updates (plugins/withUpdateChannel.js).
  if (__DEV__ || !Updates.isEnabled || !Updates.channel) return;
  if (!updateCheckDue(readPref(LAST_CHECK_KEY), now)) return;
  try {
    const check = await Updates.checkForUpdateAsync();
    // A rollBackToEmbedded directive reads as not available, and only a fetch
    // makes the phone take it.
    if (check.isAvailable || check.isRollBackToEmbedded)
      await Updates.fetchUpdateAsync();
    writePref(LAST_CHECK_KEY, String(now));
  } catch {
    // Offline or the server is down. Nothing is logged: the request names the
    // update server and the phone's runtime, and a retry costs nothing.
  }
}
