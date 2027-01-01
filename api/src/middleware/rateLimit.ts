import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";
import type { AuthenticatedRequest } from "./auth";

// SINGLE-INSTANCE ASSUMPTION.
//
// Every limiter below uses express-rate-limit's default in-process MemoryStore
// (no `store` configured). The counters live in this process's memory, so the
// limits are only correct while exactly ONE API instance runs — which holds
// today (one API container on the brain, infra/brain/compose.yaml). A container restart
// also resets all counters.
//
// If the deployment ever scales horizontally (more than one API process or host, or an ECS
// service with >1 task), each instance keeps its own counters and every limit
// is silently multiplied by the instance count — making the abuse caps
// (friendsSearchLimiter / ropeWikiHeavyLimiter) ineffective. The fix at that
// point is a shared store: back these with `rate-limit-redis` against
// ElastiCache. Do NOT add Redis pre-emptively; the trigger is the move to >1
// instance.

// Prefer authenticated user sub (set by requireAuth) so per-route limiters
// applied after auth get per-user buckets. Falls back to IP for unauthenticated
// requests (e.g. global limiter mounted before per-route auth).
function userOrIpKey(req: Request): string {
  const sub = (req as AuthenticatedRequest).user?.sub;
  if (sub) return `u:${sub}`;
  return `ip:${ipKeyGenerator(req.ip ?? "")}`;
}

// Production ceiling for the global limiter. Not a knob in prod: see
// globalLimitMax().
const GLOBAL_MAX_DEFAULT = 300;

// CI-only headroom for the global limiter.
//
// The integration suite (api/src/__tests__, ~250 tests) runs every actor
// through ONE bucket — this limiter mounts before requireAuth, so userOrIpKey
// always falls back to the runner's IP — and a full run's demand exceeds a
// single 300/60s window. RATE_LIMIT_GLOBAL_MAX raises the cap for that run.
//
// Fail-closed, same shape as the AUTH_MODE=fake guard in lib/env.ts: the
// override is IGNORED whenever NODE_ENV=production, so a stray value in a prod
// environment can never widen the real abuse cap. Read straight from
// process.env (not getEnv()) because this module is imported while index.ts is
// still wiring up; the var is declared in lib/env.ts so it is still validated
// and listed at boot. Covered by rateLimit.unit.test.ts.
function ciLimitMax(
  name:
    | "RATE_LIMIT_GLOBAL_MAX"
    | "RATE_LIMIT_USER_PATCH_MAX"
    | "RATE_LIMIT_BULK_IMPORT_MAX",
  fallback: number,
  env: NodeJS.ProcessEnv,
): number {
  if (env.NODE_ENV === "production") return fallback;
  const override = Number(env[name]);
  return Number.isInteger(override) && override > 0 ? override : fallback;
}

export function globalLimitMax(env: NodeJS.ProcessEnv = process.env): number {
  return ciLimitMax("RATE_LIMIT_GLOBAL_MAX", GLOBAL_MAX_DEFAULT, env);
}

const USER_PATCH_MAX_DEFAULT = 30;

// The same CI headroom for userPatchLimiter, which is per USER, so every
// integration file acting as alice shares one 30-write window: a write-heavy
// file (customFields, placeTypes) would otherwise exhaust the window and cause
// subsequent PATCH /users/me calls to 429. The per-file retry wrappers only
// protect the file that has them. Same fail-closed rule.
export function userPatchLimitMax(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return ciLimitMax("RATE_LIMIT_USER_PATCH_MAX", USER_PATCH_MAX_DEFAULT, env);
}

const BULK_IMPORT_MAX_DEFAULT = 60;

// Same CI headroom and fail-closed rule for bulkImportLimiter.
export function bulkImportLimitMax(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return ciLimitMax("RATE_LIMIT_BULK_IMPORT_MAX", BULK_IMPORT_MAX_DEFAULT, env);
}

export const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: globalLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Before sign-in, so per address. A sign-up form asks once or twice; this is
// what stops it being a way to test a list of names.
export const usernameCheckLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

export const friendsSearchLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Minting a friend invite link. A person hands out a few; this bounds how many
// rows one account can leave in friend_invites (they expire in days).
export const friendInviteCreateLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Previewing and spending a link. The token is 256 random bits, so this is not
// what stops guessing; it stops one account hammering the lookup.
export const friendInviteRedeemLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// The plan invite twins of the two above: minting a plan's links, and
// previewing or redeeming one.
export const planInviteCreateLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

export const planInviteRedeemLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Each report is an email to the maintainer, so a person who is sending
// ten an hour is not reporting, they are flooding the inbox.
export const reportLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Each bug report is an issue (or an email) for the maintainer to read. Its own
// bucket: a person reporting bugs can still report another user.
export const bugReportLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

export const ropeWikiHeavyLimiter = rateLimit({
  windowMs: 5 * 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Elevation profiles fan out to DEM tile fetches over the network per request
// (services/elevation.ts), so cost scales with the bbox a caller asks for, not
// with request count. Interactive though — the measure tool and route editor
// re-request on edit — so this is a ceiling on sustained fan-out, not a
// hard cap.
export const elevationLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// Location search as you type (routes/placeSearch.ts), per user. A client
// asks once the user stops typing for PLACE_SEARCH_DEBOUNCE_MS, so a fast
// typist sends a request per pause, not per key: a minute of hard searching
// is well under 60. The registry is public, so this guards no data, only the
// CPU a scraper would burn: at 120 a minute and 36 ms for the worst query,
// one account costs at most 7 % of a core. The global limiter applies too,
// and so does the edge WAF's 300 requests per 5 min per IP, which counts
// searches with every other API call (infra/terraform/envs/prod/waf.tf).
// Guard: `rateLimit.unit.test.ts` ("placeSearchLimiter").
export const PLACE_SEARCHES_PER_MINUTE = 120;
export const placeSearchLimiter = rateLimit({
  windowMs: 60_000,
  max: PLACE_SEARCHES_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

export const userPatchLimiter = rateLimit({
  windowMs: 60_000,
  max: userPatchLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});

// POST /places/bulk and /trips/bulk take up to 2000 rows per call, so the
// global 300/min lets one user push 600k rows a minute. 60 a minute is one
// import per second, far past a person dropping several CSVs in a row (each
// call is one whole file). The bulk /delete sub-routes are not on it: they
// take bounded id lists and a cleanup must never be refused by a prior import.
export const bulkImportLimiter = rateLimit({
  windowMs: 60_000,
  max: bulkImportLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});
