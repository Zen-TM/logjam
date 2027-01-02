import * as Sentry from "@sentry/react-native";

/**
 * Tells us why a sign-out left something on the phone. `reasons` are
 * `offline/wipeFailure.ts`'s codes, never an error's own message. Sends
 * nothing unless crash reports are on (`initSentry` never ran).
 */
export function reportWipeFailure(reasons: readonly string[]): void {
  Sentry.captureMessage(`wipe-incomplete:${reasons.join("; ")}`, "warning");
}
