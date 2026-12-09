// Thin re-export — the canonical consent version and needsReconsent() live in
// shared/src/consent.ts so api and frontend do not diverge.
import {
  CURRENT_CONSENT_VERSION,
  currentConsentVersionOf,
  needsReconsent,
  offersRegionChoice,
  type Region,
} from "@logjam/shared";

export { CURRENT_CONSENT_VERSION, currentConsentVersionOf, needsReconsent };

/**
 * The single consent decision, used twice: to render ConsentGate INSTEAD of
 * Logjam Web, and to hold every user-data hook and boot effect until consent
 * is settled (frontend/AGENTS.md, src/consent.test.ts).
 *
 * Two callers, one derivation, on purpose: a gate that renders on a different
 * condition than the one holding the fetches would allow user data to load
 * behind the gate.
 *
 * `blocked` and `settled` are not opposites — while `currentUser` is still
 * loading neither is true, which is what makes the prefetches wait rather than
 * race the answer.
 */
export function consentGate(
  currentUser: Parameters<typeof needsReconsent>[0] | null,
): { blocked: boolean; settled: boolean } {
  // Nothing to decide from yet. Not blocked (no gate flash before we know),
  // not settled (no fetches until we do).
  if (!currentUser) return { blocked: false, settled: false };
  const blocked = needsReconsent(currentUser);
  return { blocked, settled: !blocked };
}

/** Whether the region step follows a sign-up the form just completed. */
export function showsRegionStep({
  signedUpNow,
  regions,
}: {
  signedUpNow: boolean;
  regions?: readonly Region[];
}): boolean {
  return signedUpNow && offersRegionChoice(regions);
}

/**
 * What `App` draws, from the same facts its early returns read: the region step
 * (a form sign-up's, asked once the account is known), and whether Logjam Web
 * itself is on screen. A failed or still-loading account is the shell too (a
 * page shows its retry), so `live` does not wait on `currentUser`. The Back
 * layers answer for the shell only while it is on screen. Guard:
 * consent.test.ts ("shellState").
 */
export function shellState({
  authenticated,
  currentUser,
  signedUpNow,
  regions,
}: {
  authenticated: boolean;
  currentUser: Parameters<typeof needsReconsent>[0] | null;
  signedUpNow: boolean;
  regions?: readonly Region[];
}): { regionStep: boolean; live: boolean } {
  const regionStep = !!currentUser && showsRegionStep({ signedUpNow, regions });
  return {
    regionStep,
    live: authenticated && !consentGate(currentUser).blocked && !regionStep,
  };
}

/**
 * Whether an automatic write to the account may go out: consent has settled and
 * the region step that follows a form sign-up is past, so the write cannot race
 * the step's own `PATCH {regions}` and be applied over it. Guard:
 * consent.test.ts ("accountWriteSettled"). Logjam GPS's twin is
 * `languageToSend` (mobile/src/languageSetting.ts, guard
 * mobile/src/languageSetting.test.ts).
 */
export function accountWriteSettled({
  settled,
  signedUpNow,
  regions,
}: {
  settled: boolean;
  signedUpNow: boolean;
  regions?: readonly Region[];
}): boolean {
  return settled && !showsRegionStep({ signedUpNow, regions });
}
