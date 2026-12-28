import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NSW_REGION, type Region } from "@logjam/shared";

import {
  CURRENT_CONSENT_VERSION,
  accountWriteSettled,
  consentGate,
  shellState,
  showsRegionStep,
} from "./consent";

// User-data hooks must not fetch data behind the gate (frontend/AGENTS.md).
// `settled` is what those hooks wait on, and `blocked` is what renders the gate —
// one function so the two can't drift.
describe("consentGate", () => {
  it("neither blocks nor releases while the current user is still loading", () => {
    expect(consentGate(null)).toEqual({ blocked: false, settled: false });
  });

  it("blocks a stale-consent user, and holds their data fetches", () => {
    expect(consentGate({ consentVersion: "2020-01-01" })).toEqual({
      blocked: true,
      settled: false,
    });
  });

  it("blocks a user who has never consented", () => {
    expect(consentGate({ consentVersion: null }).blocked).toBe(true);
  });

  it("releases a user whose recorded consent is current", () => {
    expect(consentGate({ consentVersion: CURRENT_CONSENT_VERSION })).toEqual({
      blocked: false,
      settled: true,
    });
  });

  // Mutation: compare with CURRENT_CONSENT_VERSION in needsReconsent (or
  // return it from currentConsentVersionOf) and this turns red.
  it("blocks on the server's version even when the recorded one matches the build's", () => {
    expect(
      consentGate({
        consentVersion: CURRENT_CONSENT_VERSION,
        currentConsentVersion: "2999-01-01",
      }).blocked,
    ).toBe(true);
  });
});

const TWO_REGIONS: Region[] = [NSW_REGION, { ...NSW_REGION, id: "nz" }];

// App renders RegionStep on exactly this answer (App.tsx is too heavy to mount
// here); useAuth.test.tsx guards that `newAccount` is true only after a form
// sign-up.
describe("showsRegionStep", () => {
  // Mutation: return `signedUpNow` alone and the one-region case goes red.
  it("follows a form sign-up when there is a second region", () => {
    expect(showsRegionStep({ signedUpNow: true, regions: TWO_REGIONS })).toBe(
      true,
    );
    expect(showsRegionStep({ signedUpNow: true, regions: [NSW_REGION] })).toBe(
      false,
    );
  });

  // Mutation: return `offersRegionChoice(regions)` alone and this goes red.
  it("is not asked of anyone who did not just sign up", () => {
    expect(showsRegionStep({ signedUpNow: false, regions: TWO_REGIONS })).toBe(
      false,
    );
  });
});

describe("the region step after Logjam Web's own sign-up form", () => {
  // Mutation: delete App's `if (shell.regionStep)` block, its `shellState` call with
  // `signedUpNow: auth.newAccount`, or its `finishNewAccount()`, and the form's
  // new account is never asked, or is asked again on every render.
  it("is drawn by App from useAuth's new-account flag", () => {
    const app = readFileSync(join(__dirname, "components/App.tsx"), "utf8");
    expect(app).toContain("signedUpNow: auth.newAccount");
    expect(app).toContain("if (shell.regionStep) {");
    expect(app).toContain("<RegionStep");
    expect(app).toContain("auth.finishNewAccount()");
  });
});

// What App draws, and whether the shell is on screen (the Back layers answer
// for it only then). A failed or loading account has no `currentUser` and is
// still the shell.
describe("shellState", () => {
  const user = { consentVersion: CURRENT_CONSENT_VERSION } as Parameters<
    typeof consentGate
  >[0];
  const stale = { consentVersion: "0" } as Parameters<typeof consentGate>[0];
  const base = {
    authenticated: true,
    currentUser: user,
    signedUpNow: false,
    regions: TWO_REGIONS,
  };

  // Mutation: have `live` wait on `currentUser` (`!!currentUser &&`): a failed
  // account load then has no Back layers and Back leaves the site.
  it("is the shell while the account is loading or failed", () => {
    expect(shellState({ ...base, currentUser: null }).live).toBe(true);
  });

  // Mutation: drop the consent gate, `!regionStep` or `authenticated` from `live`.
  it("is not the shell behind the sign-in, the consent gate or the region step", () => {
    expect(shellState({ ...base, authenticated: false }).live).toBe(false);
    expect(shellState({ ...base, currentUser: stale }).live).toBe(false);
    const step = shellState({ ...base, signedUpNow: true });
    expect(step).toEqual({ regionStep: true, live: false });
  });

  // Mutation: drop `!!currentUser &&`: the step is asked of nobody.
  it("asks the region step of a known account only", () => {
    expect(
      shellState({ ...base, currentUser: null, signedUpNow: true }).regionStep,
    ).toBe(false);
  });
});

// Whether an automatic account write may go out: consent settled, and the
// region step after a form sign-up past, or the write races the step's own.
describe("accountWriteSettled", () => {
  // Mutation: return `settled` alone in accountWriteSettled.
  it("waits for the region step that follows a form sign-up", () => {
    expect(
      accountWriteSettled({
        settled: true,
        signedUpNow: true,
        regions: TWO_REGIONS,
      }),
    ).toBe(false);
  });

  // Mutation: return `!showsRegionStep(…)` alone in accountWriteSettled.
  it("waits for consent to settle", () => {
    expect(
      accountWriteSettled({
        settled: false,
        signedUpNow: false,
        regions: TWO_REGIONS,
      }),
    ).toBe(false);
  });

  // Mutation: return `false` always in accountWriteSettled.
  it("is open once consent has settled and the step is past, or there is no step", () => {
    expect(
      accountWriteSettled({
        settled: true,
        signedUpNow: false,
        regions: TWO_REGIONS,
      }),
    ).toBe(true);
    expect(
      accountWriteSettled({
        settled: true,
        signedUpNow: true,
        regions: [NSW_REGION],
      }),
    ).toBe(true);
  });
});

// A hook that takes `currentUser` and writes the account never names
// `authenticated`, so the scan below cannot see it: this one names the call.
// Mutation: drop `accountWriteSettled(…)` for `loadsUserData`, or drop its
// `signedUpNow` argument, in the `useRecordLanguage(…)` call in App.tsx.
describe("App hands the account-writing language hook the gate's settled", () => {
  it("calls useRecordLanguage once, with accountWriteSettled over loadsUserData and the new account", () => {
    const app = readFileSync(
      join(__dirname, "components/App.tsx"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(app.match(/\buseRecordLanguage\(/g)).toHaveLength(1);
    expect(app).toMatch(
      /useRecordLanguage\( currentUser, applyCurrentUser, accountWriteSettled\(\{ settled: loadsUserData, signedUpNow: auth\.newAccount,? \}\),? \)/,
    );
  });
});

// A hook that takes `authenticated` instead of the gate's `settled` fetches
// the user's data behind the consent gate, and nothing renders differently, so
// no render test would notice. App is too heavy to mount; this reads its
// source. Every code line that names `authenticated` is listed below: a new
// one is a new decision about whether it may run before consent settles.
//
// Mutation that turns it red: change `usePlaces(loadsUserData)` (or any hook
// beside it) to take `authenticated`, or `loadsUserData = authenticated &&
// consentSettled` to drop `consentSettled`.
describe("App hands user-data hooks the gate's settled, not authenticated", () => {
  const code = readFileSync(join(__dirname, "components/App.tsx"), "utf8")
    .split("\n")
    .map((line) => line.replace(/\s\/\/.*$/, "").trim())
    .filter((line) => !/^(\/\/|\/?\*)/.test(line) && line !== "");

  const ALLOWED = [
    // The definition, and what the whole of App waits on.
    'const authenticated = auth.state === "authenticated";',
    "const loadsUserData = authenticated && consentSettled;",
    // The consent decision itself is read from /users/me, so it cannot wait.
    "} = useCurrentUser(authenticated);",
    // The second argument is the job-poll's own sign-in check; the first is the gate.
    "} = useCompletedTopoJobs(loadsUserData, authenticated, lidar.built);",
    // Hydrating preferences from the user row, and the export snapshot: both
    // read what useCurrentUser already fetched.
    "if (!authenticated) return;",
    "}, [authenticated, hydrateFromUser, toast]);",
    "if (!authenticated) {",
    "}, [authenticated, topoExports, topoExportsLoading]);",
    // The signed-out screen.
    "if (!authenticated) {",
    // Whether the shell is on screen, for the Back layers (they answer for it
    // only then). It gates nothing that fetches.
    "authenticated,",
  ];

  it("names `authenticated` only where listed", () => {
    const used = code.filter((line) => /\bauthenticated\b/.test(line));
    expect(
      used.sort(),
      "src/components/App.tsx names `authenticated` on lines that differ from ALLOWED: a hook that takes it loads user data before consent settles. Pass `loadsUserData` instead; if the line truly must run before consent, add it to ALLOWED in src/consent.test.ts with the reason (and remove an entry whose line is gone).",
    ).toEqual([...ALLOWED].sort());
  });

  it("derives loadsUserData from settled, and hands it to the data hooks", () => {
    expect(code).toContain(
      "const { blocked: consentBlocked, settled: consentSettled } =",
    );
    expect(
      code.filter((l) => /\bloadsUserData\b/.test(l)).length,
    ).toBeGreaterThanOrEqual(15);
  });
});
