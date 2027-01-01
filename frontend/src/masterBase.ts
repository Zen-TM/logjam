/**
 * Where `/master/*` (the shared map data) is read from: the build's map host
 * (`VITE_TILES_URL`, set by deploy-frontend.yml), else this origin, which the
 * dev and preview servers proxy. A worker passes the origin it was handed.
 * Guards: masterBase.test.ts, cspAgreement.test.ts.
 */
export const masterBase = (origin: string = window.location.origin): string =>
  masterPrefix() || origin;

/** The same for a plain `fetch`, which needs no origin of its own. */
export const masterPrefix = (): string => import.meta.env.VITE_TILES_URL ?? "";
