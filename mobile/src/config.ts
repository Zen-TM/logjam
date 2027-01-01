import packageJson from "../package.json";

import { resolveAuthMode } from "./authMode";
import { t } from "@logjam/shared";

// Runtime config, read from EXPO_PUBLIC_* env at build time (parallels the web
// VITE_* split: dev vs prod parity via separate env files / EAS profiles).
// Non-secret values only — the OIDC issuer and client ID are public by design;
// no secrets belong here.

function required(name: string, value: string | undefined): string {
  if (!value) {
    // Fail loudly — a missing URL must not silently fall back.
    throw new Error(`Missing required env var ${name}`);
  }
  return value;
}

const apiUrl = required("EXPO_PUBLIC_API_URL", process.env.EXPO_PUBLIC_API_URL);

export const config = {
  apiUrl,
  authMode: resolveAuthMode(process.env.EXPO_PUBLIC_AUTH_MODE, apiUrl),
  // Which seeded user a fake-auth dev build acts as ("fake-bob-sub").
  // Unset = alice, the historical default. Ignored outside fake auth.
  fakeSub: process.env.EXPO_PUBLIC_FAKE_SUB ?? null,
  oidcIssuer: process.env.EXPO_PUBLIC_OIDC_ISSUER,
  oidcClientId: process.env.EXPO_PUBLIC_OIDC_CLIENT_ID,
  // CDN serving master topo tiles + (future) Protomaps basemap/glyphs —
  // parallels the web TOPO_CDN_BASE_URL.
  topoCdnBaseUrl:
    process.env.EXPO_PUBLIC_TOPO_CDN_BASE_URL ?? "https://tiles.logjam.earth",
  // Where Logjam Web lives: a friend invite link made here opens there.
  // Required, with no default, so a dev build cannot hand out a link to prod
  // (Guard: config.test.ts).
  webUrl: required("EXPO_PUBLIC_WEB_URL", process.env.EXPO_PUBLIC_WEB_URL),
} as const;

// Client-version discipline: every API request carries this header so
// the server can enforce a min-supported-version / forced-upgrade lever before
// any stale build ships. package.json is the one declaration of the app version;
// app.config.ts reads the same field (guard: versionAgreement.test.ts).
export const CLIENT_VERSION_HEADER = "x-logjam-client";
export const CLIENT_SEMVER: string = packageJson.version;
export const CLIENT_VERSION = `mobile/${CLIENT_SEMVER}`;
/** The version as a person reads it; `CLIENT_VERSION` is a header value. */
export const CLIENT_VERSION_LABEL = t`Logjam GPS ${CLIENT_SEMVER}`;
