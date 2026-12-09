// Authenticated API client — port of the web apiFetch (frontend/src/
// placeUtils.ts) with mobile offline-session semantics.
//
// Differences from web, both deliberate:
//  - Every request carries the x-logjam-client version header (forced-upgrade
//    lever — never drop it).
//  - No auto-sign-out on token trouble. The web flips to the sign-in screen on
//    any 401/refresh failure; here that would brick Logjam GPS mid-trip. The
//    session-rejected handler fires ONLY when the provider actively rejects
//    the refresh while online (classifySessionError), or there is no session,
//    never on network failure.
import { ApiError, language } from "@logjam/shared";

import { config, CLIENT_VERSION, CLIENT_VERSION_HEADER } from "../config";
import { getSession } from "../auth/oidcSession";
import { classifySessionError } from "../auth/sessionErrors";
import { markNoResponse } from "./noResponse";

// useAuth registers a handler so the UI can drop to the sign-in screen (with
// an explanatory banner) when the refresh token is actively rejected —
// revoked, expired-and-online, disabled, or password changed.
let sessionRejectedHandler: (() => void) | null = null;
export function setSessionRejectedHandler(handler: (() => void) | null): void {
  sessionRejectedHandler = handler;
}
function notifySessionRejected(): void {
  if (sessionRejectedHandler) sessionRejectedHandler();
}

async function getIdToken(): Promise<string> {
  if (config.authMode === "fake") return "fake-token";
  // Refreshes with the refresh token when the ID token is within a minute of
  // expiring. Always settles (oidcSession.ts times it out): this runs BEFORE
  // fetchWithTimeout below, so a hang here hangs the request no matter what
  // REQUEST_TIMEOUT_MS says.
  try {
    const session = await getSession();
    if (!session) {
      // No session at all (signed out, or the refresh was rejected).
      notifySessionRejected();
      throw new Error("No auth session");
    }
    return session.idToken;
  } catch (err) {
    if (classifySessionError(err) === "rejected") notifySessionRejected();
    // Transient (offline, flaky network): surface the error to the caller —
    // the request fails, the session survives.
    throw err;
  }
}

function baseHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    // The language the API writes its refusals in.
    "Accept-Language": language(),
    [CLIENT_VERSION_HEADER]: CLIENT_VERSION,
    // DEV ONLY, and only in fake-auth builds: act as a specific seeded user.
    // Without it every fake-auth client is alice, which makes anything with a
    // second person in it — sharing, sending a copy, a friend request —
    // untestable on real devices.
    //
    // Safe by construction rather than by discipline: `config.authMode` is
    // "fake" only in a dev build, and the API's matching `x-fake-sub` handling
    // lives INSIDE its own fake-auth branch, which throws at module load when
    // NODE_ENV=production (api/src/middleware/auth.ts). A production build
    // sends this header to a server that has no code to read it.
    ...(config.authMode === "fake" && config.fakeSub
      ? { "x-fake-sub": config.fakeSub }
      : {}),
  };
}

/**
 * Auth + client-version headers for non-JSON transports (file downloads via
 * expo-file-system) that can't go through apiFetch. Same token path, same
 * offline-session semantics.
 */
export async function getAuthedRequestHeaders(): Promise<
  Record<string, string>
> {
  return baseHeaders(await getIdToken());
}

// A request that can hang forever hangs the UI that awaits it: observed on
// hardware (Pixel 9, airplane mode) where a connect() neither succeeds nor
// fails, leaving the app shell on its loading spinner indefinitely. Offline
// must fail fast so screens fall through to their offline paths.
const REQUEST_TIMEOUT_MS = 15_000;

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  // Aborted already, during the token read: an abort event would never come.
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", () => controller.abort(), { once: true });
  return fetch(url, { ...init, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

async function throwApiError(
  res: Response,
  path: string,
  method: string,
): Promise<never> {
  let serverMessage: string | undefined;
  try {
    const body = (await res.clone().json()) as { error?: unknown };
    if (typeof body?.error === "string") serverMessage = body.error;
  } catch {
    // non-JSON body — ignore
  }
  throw new ApiError(res.status, path, method, serverMessage);
}

// ── the user record, cached for a minute ─────────────────────────────────────
//
// Eight screens fetch `/users/me` on mount with nothing between them and no
// cache of any kind, so opening five places was five identical round-trips —
// each one a radio wakeup, a token check and a 15 s timeout's worth of
// hang when there is no signal. The record only changes through a PATCH from
// this device (which lands its own response in the cache below) or from another
// device (a minute late is fine for a username and a theme).
//
// It lives HERE, not beside `fetchCurrentUser`, because six modules PATCH this
// path: an invalidation each caller has to remember is one a caller forgets.
const CURRENT_USER_PATH = "/users/me";
const CURRENT_USER_TTL_MS = 60_000;
let currentUser: { value: unknown; atMs: number } | null = null;

/** Drop the cached user record. Called from `wipeAllLocalData`, which is the
 *  one path both sign-out and a DIFFERENT user signing in go through — the next
 *  person to use this phone must not read the last one's name out of memory. */
export function invalidateCurrentUser(): void {
  currentUser = null;
}

export async function apiFetch<T>(
  path: string,
  options?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const method = options?.method ?? "GET";
  const cacheable = path === CURRENT_USER_PATH;
  if (
    cacheable &&
    method === "GET" &&
    currentUser !== null &&
    Date.now() - currentUser.atMs < CURRENT_USER_TTL_MS
  ) {
    return currentUser.value as T;
  }
  // Everything that can fail here fails WITHOUT an answer from the API: no
  // token because the provider was unreachable, a refused or reset connection, the
  // 15 s abort. Marked so the sync engine can tell the link's failures from an
  // op's (noResponse.ts).
  const res = await (async () => {
    const token = await getIdToken();
    return fetchWithTimeout(
      `${config.apiUrl}${path}`,
      {
        method,
        headers: {
          ...baseHeaders(token),
          ...(options?.body != null && { "Content-Type": "application/json" }),
        },
        ...(options?.body != null && { body: JSON.stringify(options.body) }),
      },
      options?.signal,
    );
  })().catch((err: unknown) => {
    throw markNoResponse(err);
  });
  if (!res.ok) {
    // Unlike web: a 401 does NOT flip the session. A stale-but-refreshable
    // token self-heals on the next getIdToken; an actively-rejected refresh
    // already fired the handler above.
    await throwApiError(res, path, method);
  }
  if (res.status === 204) {
    if (cacheable) invalidateCurrentUser();
    return undefined as T;
  }
  // A connection cut after the status line leaves a body that will not parse:
  // the server may have applied the write, and the reply is lost all the same.
  const value = (await res.json().catch((err: unknown) => {
    throw markNoResponse(err);
  })) as T;
  if (cacheable) {
    // A PATCH answers with the updated record, so the write refreshes the cache
    // instead of merely dropping it. Anything else (a DELETE with a body, a
    // future verb) drops it — the safe direction.
    if (method === "GET" || method === "PATCH") {
      currentUser = { value, atMs: Date.now() };
    } else {
      invalidateCurrentUser();
    }
  }
  return value;
}

// Like apiFetch but also surfaces the X-Total-Count header (true owner-
// filtered total before the server's list cap) for "Showing N of TOTAL"
// captions. Mirrors the web apiFetchWithTotal.
export async function apiFetchWithTotal<T>(
  path: string,
): Promise<{ data: T; total: number | null }> {
  // Sends no ETag, so the answer always has a body.
  const { data, total } = await apiFetchIfChanged<T>(path, null);
  return { data: data as T, total };
}

/**
 * A GET whose `data` is null when the body would be the one `etag` names: the
 * server's 304, an empty body for a poll that found nothing new. `total` is
 * read either way: X-Total-Count is a header, which the ETag does not cover,
 * and Express sends it on a 304 too. The
 * API's Express sends a weak ETag with every JSON response and answers
 * If-None-Match by default (guard: api/src/__tests__/conditionalGets.test.ts).
 * The caller keeps the ETag with its copy, so the two cannot belong to
 * different responses.
 */
export async function apiFetchIfChanged<T>(
  path: string,
  etag: string | null,
): Promise<{ data: T | null; total: number | null; etag: string | null }> {
  const token = await getIdToken();
  const res = await fetchWithTimeout(`${config.apiUrl}${path}`, {
    headers: {
      ...baseHeaders(token),
      ...(etag !== null && { "If-None-Match": etag }),
    },
  });
  const header = res.headers.get("X-Total-Count");
  const parsed = header == null ? NaN : Number(header);
  const total = Number.isFinite(parsed) ? parsed : null;
  if (res.status === 304) return { data: null, total, etag };
  if (!res.ok) await throwApiError(res, path, "GET");
  const data = (await res.json()) as T;
  return { data, total, etag: res.headers.get("ETag") };
}
