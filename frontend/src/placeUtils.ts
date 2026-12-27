import { useEffect, useMemo, useState, useCallback } from "react";
import { loadSession } from "./auth/oidc";
import type {
  ScopedCustomFieldDef,
  StandaloneFile,
  ThemeSchemeId,
  TripLogCustomFieldDef,
  NotificationPreferences,
  MediaItem,
  MediaLinkedType,
  MediaMetadata,
  MediaOrigin,
  PlaceMergePolicy,
  SlopeBand,
  Units,
  ElevationPoint,
  ElevationProfile,
  TrackClimb,
  SharableEntityType,
  Language,
  BlockedUser,
  BugReportRequest,
  ReportRequest,
} from "@logjam/shared";
import {
  ELEVATION_TRACK_MAX_SAMPLES,
  PLACE_SEARCH_API_PATH,
  language,
  loadStateOf,
  tallyNotifications,
  type PlaceSearchRequest,
  type PlaceSearchResponse,
  t,
} from "@logjam/shared";
import {
  settleReadOverrides,
  withReadOverrides,
  type ReadOverrides,
} from "./notificationReadOverrides";
import type {
  BulkShareItem,
  BulkShareRequest,
  BulkShareResult,
  FriendShareRow,
  FriendShares,
  LeaderboardResponse,
} from "@logjam/shared";
import { ApiError } from "./errors/ApiError";
import { messageFromError } from "./errors/messageFromError";
// Profiles already sampled this session, so reopening or editing a line does
// not re-ask the DEM a question it has answered (see the module's header).
import {
  cacheProfile,
  cachedProfile,
  profileCacheGeneration,
} from "./elevationCache";

// The server's REST response shapes are declared ONCE in shared/ and
// re-exported here, so the mobile client (mobile/src/api/types.ts) and this
// file cannot drift. Every existing `from "./placeUtils"` import still resolves.
export type { TPlace, TNotification, TTripLog, TUser } from "@logjam/shared";
import type { TPlace, TNotification, TTripLog, TUser } from "@logjam/shared";
import {
  mediaCategory,
  stripPhotoMetadata,
  usernameAvailable as sharedUsernameAvailable,
} from "@logjam/shared";

export type TFriend = {
  id: string;
  username: string;
  friendshipId: string;
};

export type TFriendRequest = {
  id: string;
  requester: { id: string; username: string };
};

export type TSearchUser = {
  id: string;
  username: string;
};

export type TPlaceShare = {
  id: string;
  placeId: string;
  sharedWith: { id: string; username: string };
};

const API_BASE_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080";

// useAuth registers a handler here so apiFetch can flip the UI back to the
// sign-in screen when the refresh token has expired or been revoked.
// Without this, the UI would stay "authenticated" while every API call 401s.
let sessionExpiredHandler: (() => void) | null = null;
export function setSessionExpiredHandler(handler: (() => void) | null) {
  sessionExpiredHandler = handler;
}
function notifySessionExpired() {
  if (sessionExpiredHandler) sessionExpiredHandler();
}

/** What every API call carries: who is asking, and the language its refusals are written in. */
function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Accept-Language": language(),
  };
}

async function getIdToken(): Promise<string> {
  if (import.meta.env.VITE_AUTH_MODE === "fake") return "fake-token";
  // loadSession refreshes with the refresh token when the ID token has
  // expired (every hour), one refresh for however many calls are waiting.
  try {
    const user = await loadSession();
    if (!user?.id_token) {
      notifySessionExpired();
      throw new Error("No auth session");
    }
    return user.id_token;
  } catch (err) {
    notifySessionExpired();
    throw err;
  }
}

// Every API call fetches its own fresh token internally, so hooks don't
// need a token parameter — just a boolean to control whether to fetch.
export async function apiFetch<T>(
  path: string,
  options?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const token = await getIdToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options?.method ?? "GET",
    signal: options?.signal,
    headers: {
      ...authHeaders(token),
      ...(options?.body != null && { "Content-Type": "application/json" }),
    },
    ...(options?.body != null && { body: JSON.stringify(options.body) }),
  });
  if (!res.ok) {
    if (res.status === 401) notifySessionExpired();
    const method = options?.method ?? "GET";
    let serverMessage: string | undefined;
    try {
      const body = await res.clone().json();
      if (typeof body?.error === "string") serverMessage = body.error;
    } catch {
      // non-JSON body — ignore
    }
    throw new ApiError(res.status, path, method, serverMessage);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

// Like apiFetch but also surfaces the X-Total-Count header (the true owner-
// filtered total before the server's list cap). `total` is null when the header
// is absent or unparseable. Used by list hooks to show a "Showing N of TOTAL"
// truncation caption. The body shape is unchanged (a bare array), so
// non-paginated consumers keep using plain apiFetch.
export async function apiFetchWithTotal<T>(
  path: string,
): Promise<{ data: T; total: number | null }> {
  const token = await getIdToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    headers: authHeaders(token),
  });
  if (!res.ok) {
    if (res.status === 401) notifySessionExpired();
    let serverMessage: string | undefined;
    try {
      const body = await res.clone().json();
      if (typeof body?.error === "string") serverMessage = body.error;
    } catch {
      // non-JSON body — ignore
    }
    throw new ApiError(res.status, path, "GET", serverMessage);
  }
  const header = res.headers.get("X-Total-Count");
  const parsed = header == null ? NaN : Number(header);
  const total = Number.isFinite(parsed) ? parsed : null;
  const data = (await res.json()) as T;
  return { data, total };
}

export async function apiFetchBlob(
  path: string,
  options?: { method?: string; body?: unknown },
): Promise<Blob> {
  const token = await getIdToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options?.method ?? "GET",
    headers: {
      ...authHeaders(token),
      ...(options?.body != null && { "Content-Type": "application/json" }),
    },
    ...(options?.body != null && { body: JSON.stringify(options.body) }),
  });
  if (!res.ok) {
    if (res.status === 401) notifySessionExpired();
    const method = options?.method ?? "GET";
    let serverMessage: string | undefined;
    try {
      const body = await res.clone().json();
      if (typeof body?.error === "string") serverMessage = body.error;
    } catch {
      // non-JSON body — ignore
    }
    throw new ApiError(res.status, path, method, serverMessage);
  }
  return res.blob();
}

// Like apiFetchBlob but calls onAccepted() as soon as headers arrive (server
// has accepted the request) — before the body is available. Lets callers close
// dialogs / show toasts without waiting for the full response body.
export async function apiFetchBlobStreamed(
  path: string,
  options: { method?: string; body?: unknown },
  onAccepted: () => void,
): Promise<Blob> {
  const token = await getIdToken();
  const method = options.method ?? "GET";
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      ...authHeaders(token),
      ...(options.body != null && { "Content-Type": "application/json" }),
    },
    ...(options.body != null && { body: JSON.stringify(options.body) }),
  });
  if (!res.ok) {
    if (res.status === 401) notifySessionExpired();
    let serverMessage: string | undefined;
    try {
      const body = await res.clone().json();
      if (typeof body?.error === "string") serverMessage = body.error;
    } catch {
      // non-JSON body — ignore
    }
    throw new ApiError(res.status, path, method, serverMessage);
  }
  // Headers received — server accepted. Fire callback before awaiting body.
  onAccepted();
  return res.blob();
}

export type RopeWikiCandidatePayload = {
  ropeWikiId: number;
  rw: {
    ropeWikiId: number;
    name: string;
    latitude: number;
    longitude: number;
    // RopeWiki's OWN shape, which keeps its camelCase names: it is foreign
    // data and its snapshot is persisted on the row and compared field by
    // field on refresh, so renaming these keys would make every stored
    // snapshot look like a user edit. The API translates them to reserved
    // field keys at the boundary where a value reaches a place.
    numAbseils: number | null;
    longestAbseil: number | null;
    vGrade: number | null;
    aGrade: number | null;
    commitment: number | null;
    quality: number | null;
    hours: number | null;
    sources?: [string, string][];
  };
  candidates: {
    placeId: string;
    name: string;
    latitude: number;
    longitude: number;
    distanceMeters: number;
    nameMatch: boolean;
  }[];
};

export type ImportResult = {
  imported: number;
  autoLinked: number;
  skipped: number;
  review: RopeWikiCandidatePayload[];
  errors: string[];
  /** ISO timestamp of the RopeWiki corpus the server used. Null if unknown. */
  sourceUpdatedAt: string | null;
};

export type RefreshResult = {
  added: number;
  autoLinked: number;
  review: RopeWikiCandidatePayload[];
  updated: number;
  unchanged: number;
  userEdited: number;
  errors: string[];
  /** ISO timestamp of the RopeWiki corpus the server used. Null if unknown. */
  sourceUpdatedAt: string | null;
};

export type RopeWikiApplyDecision = {
  ropeWikiId: number;
  action: "link" | "create" | "skip";
  targetPlaceId?: string;
};

export type RopeWikiApplyResult = {
  linked: number;
  created: number;
  skipped: number;
  errors: string[];
  /** ISO timestamp of the RopeWiki corpus the server used. Null if unknown. */
  sourceUpdatedAt: string | null;
};

const regionQuery = (regionId: string) =>
  `?region=${encodeURIComponent(regionId)}`;

export function importFromRopeWiki(regionId: string): Promise<ImportResult> {
  return apiFetch<ImportResult>(`/ropewiki/import${regionQuery(regionId)}`, {
    method: "POST",
  });
}

export function applyRopeWikiImport(
  regionId: string,
  decisions: RopeWikiApplyDecision[],
): Promise<RopeWikiApplyResult> {
  return apiFetch<RopeWikiApplyResult>(
    `/ropewiki/import/apply${regionQuery(regionId)}`,
    { method: "POST", body: { decisions } },
  );
}

export function refreshFromRopeWiki(regionId: string): Promise<RefreshResult> {
  return apiFetch<RefreshResult>(`/ropewiki/refresh${regionQuery(regionId)}`, {
    method: "POST",
  });
}

export type CreatePlaceData = {
  name: string;
  altNames?: string[];
  latitude: number;
  longitude: number;
  /** Required by the API — a place with no type would have no form to fill in
   *  and no tab to appear under. */
  placeTypeId: string;
  notes?: string | null;
  /** Type-specific values, keyed by definition key. */
  fieldValues?: Record<string, unknown>;
};

export function createPlace(data: CreatePlaceData): Promise<TPlace> {
  return apiFetch<TPlace>("/places", { method: "POST", body: data });
}

export function updatePlace(
  id: string,
  data: Partial<Omit<TPlace, "id" | "createdAt" | "updatedAt" | "ropeWikiId">>,
): Promise<TPlace> {
  return apiFetch<TPlace>(`/places/${id}`, { method: "PATCH", body: data });
}

export function deletePlace(id: string): Promise<void> {
  return apiFetch<void>(`/places/${id}`, { method: "DELETE" });
}

export function bulkDeletePlaces(
  ids: string[],
): Promise<{ deletedIds: string[] }> {
  return apiFetch<{ deletedIds: string[] }>("/places/bulk/delete", {
    method: "POST",
    body: { ids },
  });
}

// Full place record incl. place-level media (and, for owners, trip logs with
// their media). The list endpoints omit media; this is the only source for it.
export type TPlaceDetail = TPlace & {
  media: MediaItem[];
  tripLogs?: (TTripLog & { media: MediaItem[] })[];
};

export function getPlaceDetail(id: string): Promise<TPlaceDetail> {
  return apiFetch<TPlaceDetail>(`/places/${id}`);
}

// A place's track (GPX/KML) for the map track layer: a presigned download URL
// plus its assigned colour. Only places the user can access are returned.
export type PlaceTrack = {
  placeId: string;
  mediaId: string;
  color: string | null;
  displayUrl: string;
  /**
   * What the file is: whether it is a recording or an import, and its
   * display name.
   */
  filename: string;
  displayName: string | null;
  origin: MediaOrigin | null;
  fileSizeBytes: number;
  metadata: MediaMetadata;
};

export function getPlaceTracks(): Promise<PlaceTrack[]> {
  return apiFetch<PlaceTrack[]>("/places/tracks");
}

// Fetches place tracks only while the map layer is enabled. Bumping the
// returned `refetch` re-pulls (e.g. after a track upload).
export function usePlaceTracks(enabled: boolean) {
  const [tracks, setTracks] = useState<PlaceTrack[]>([]);
  const [error, setError] = useState<string | null>(null);
  // True once the first fetch settles. An empty list before then is not "no
  // tracks" (shared/DESIGN.md §11), and Ways says so rather than flashing its
  // first-run screen at every user.
  const [loaded, setLoaded] = useState(false);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    // Guards against an earlier in-flight request landing after a newer one
    // (e.g. a write bumps refetch mid-request) and overwriting fresh state
    // with stale data — mirrors useTopoExports.
    let cancelled = false;
    getPlaceTracks()
      .then((data) => {
        if (!cancelled) setTracks(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load place tracks.`));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  /** Shows a new name at once; the refetch after the write confirms it. */
  const rename = useCallback((id: string, name: string) => {
    setTracks((rows) =>
      rows.map((row) =>
        row.mediaId === id ? { ...row, displayName: name } : row,
      ),
    );
  }, []);

  return { tracks, loaded, error, refetch, rename };
}

// ── Routes ───────────────────────────────────────────────────────────────
// User-authored lines. Unlike tracks, geometry arrives INLINE (no presigned
// blob to fetch and parse) — see the Route model in the API schema.

export type TRoute = {
  id: string;
  ownerId: string;
  placeId: string | null;
  name: string;
  color: string;
  points: [number, number][];
  /**
   * Indices into `points` marking the vertices the USER placed, as opposed to
   * the ones snapping filled in. Null on routes drawn before snapping existed,
   * which reads as "every point is the user's".
   */
  anchors: number[] | null;
  createdAt: string;
  updatedAt: string;
};

/** A PATCH/POST that changed a place link reports which route it displaced. */
export type RouteWriteResult = TRoute & {
  displacedRoute: { id: string; name: string } | null;
};

export function getRoutes(): Promise<TRoute[]> {
  return apiFetch<TRoute[]>("/routes");
}

export function createRoute(data: {
  name: string;
  points: [number, number][];
  anchors?: number[] | null;
  placeId?: string | null;
  color?: string;
}): Promise<RouteWriteResult> {
  return apiFetch<RouteWriteResult>("/routes", { method: "POST", body: data });
}

export function updateRoute(
  id: string,
  data: Partial<{
    name: string;
    points: [number, number][];
    anchors: number[] | null;
    placeId: string | null;
    color: string;
  }>,
): Promise<RouteWriteResult> {
  return apiFetch<RouteWriteResult>(`/routes/${id}`, {
    method: "PATCH",
    body: data,
  });
}

export function deleteRoute(id: string): Promise<void> {
  return apiFetch<void>(`/routes/${id}`, { method: "DELETE" });
}

/**
 * Elevation profile for an arbitrary line, sampled from the DEM server-side.
 *
 * Never stored: geometry is the source of truth, so the profile is re-derived
 * whenever it is shown. See shared/src/elevation.ts.
 */
export function getElevationProfile(
  line: ProfiledLine,
): Promise<ElevationProfile & { attribution: string }> {
  return apiFetch<ElevationProfile & { attribution: string }>(
    "/elevation/profile",
    {
      method: "POST",
      // A track asks for the sample ceiling Logjam GPS asks for, so the two
      // clients read the same climb off the same line.
      body: Array.isArray(line[0]?.[0])
        ? { segments: line, maxSamples: ELEVATION_TRACK_MAX_SAMPLES }
        : { points: line },
    },
  );
}

/** The height and slope at one spot, read server-side from the DEM. */
export function getElevationPoint(
  point: [number, number],
): Promise<ElevationPoint & { attribution: string }> {
  return apiFetch<ElevationPoint & { attribution: string }>(
    "/elevation/point",
    { method: "POST", body: { point } },
  );
}

/**
 * The point popover's one request: height and slope for a tapped spot. Not
 * cached: the popover is mounted per point, so a tap is a request, and nothing
 * here keeps the coordinate past it.
 */
export function useElevationPoint(lon: number, lat: number) {
  // Filed under the point it answers, so a new point reads as loading without
  // the effect having to reset anything.
  const key = `${lon},${lat}`;
  const [answer, setAnswer] = useState<{
    key: string;
    reading: ElevationPoint | null;
  } | null>(null);
  useEffect(() => {
    let current = true;
    getElevationPoint([lon, lat])
      .catch((err) => {
        console.error(err);
        return null;
      })
      .then((reading) => {
        if (current) setAnswer({ key: `${lon},${lat}`, reading });
      });
    return () => {
      current = false;
    };
  }, [lon, lat]);
  const settled = answer?.key === key;
  return {
    reading: settled ? answer.reading : null,
    loading: !settled,
  };
}

/**
 * What a profile can be asked for: one line (a route, the measure tool), or a
 * track's segments, which the server samples without crossing the gap between
 * them.
 */
export type ProfiledLine = [number, number][] | [number, number][][];

/**
 * Loads a profile for the given points, keyed on the geometry itself: move a
 * vertex and it re-samples, reopen the same line and it does not.
 *
 * Backed by `elevationCache.ts`. A cache hit is seeded SYNCHRONOUSLY, before
 * the first paint, so a line that has already been sampled draws its chart
 * immediately rather than flashing "Reading the terrain…" at someone who was
 * just looking at it.
 */
export function useElevationProfile(points: ProfiledLine | null) {
  const geometryKey = points ? JSON.stringify(points) : null;
  const [profile, setProfile] = useState<
    (ElevationProfile & { attribution: string }) | null
  >(() => (geometryKey ? cachedProfile(geometryKey) : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The geometry the network is asked about: set with the rest when a line
  // turns up that the cache doesn't know, and read by the effect below.
  const [fetchKey, setFetchKey] = useState<string | null>(null);

  // Each new geometry settles from the cache, or starts loading, during
  // render. `undefined` until the first render has done so.
  const [profiledKey, setProfiledKey] = useState<string | null | undefined>(
    undefined,
  );
  if (geometryKey !== profiledKey) {
    setProfiledKey(geometryKey);
    const known = geometryKey ? cachedProfile(geometryKey) : null;
    setFetchKey(geometryKey && !known ? geometryKey : null);
    if (!geometryKey) {
      setProfile(null);
    } else {
      if (known) setProfile(known);
      setLoading(!known);
      setError(null);
    }
  }

  useEffect(() => {
    if (!fetchKey) return;
    // A late response from a previous line must not overwrite this one's.
    let current = true;
    const askedIn = profileCacheGeneration();
    getElevationProfile(JSON.parse(fetchKey) as ProfiledLine)
      .then((result) => {
        // Cached even if this hook has moved on to another line, but not if
        // the user or their areas changed meanwhile: the answer read what
        // the caller could see then (elevationCache.ts).
        cacheProfile(fetchKey, result, askedIn);
        if (current) setProfile(result);
      })
      .catch((err) => {
        console.error(err);
        if (current)
          setError(messageFromError(err, t`Couldn't load elevation.`));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [fetchKey]);

  return { profile, loading, error };
}

/** Fetches routes only while the map layer is enabled, mirroring
 * usePlaceTracks. Bump `refetch` after any route write. */
export function useRoutes(enabled: boolean) {
  const [routes, setRoutes] = useState<TRoute[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** True once the first fetch settles — see `usePlaceTracks`. */
  const [loaded, setLoaded] = useState(false);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    getRoutes()
      .then((data) => {
        if (!cancelled) setRoutes(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load routes.`));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  /** Shows a new name at once; the refetch after the write confirms it. */
  const rename = useCallback((id: string, name: string) => {
    setRoutes((rows) =>
      rows.map((row) => (row.id === id ? { ...row, name: name } : row)),
    );
  }, []);

  return { routes, loaded, error, refetch, rename };
}

/** `rows` with `saved` laid over the row of the same id. */
function withSaved<T extends { id: string }>(rows: T[], saved: T): T[] {
  return rows.map((row) => (row.id === saved.id ? { ...row, ...saved } : row));
}

export function usePlaces(enabled: boolean) {
  const [places, setPlaces] = useState<TPlace[]>([]);
  // True owner-filtered total before the server's list cap; null until known.
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True once a fetch has SUCCEEDED, not merely settled: a failed first load
  // is `state: "failed"`, never an empty list (`loadStateOf`).
  const [loaded, setLoaded] = useState(false);
  const [fetchCount, setFetchCount] = useState(0);

  // A new request (the gate opening, or a refetch) shows loading from the
  // render that asks for it; the effect fetches and lowers it.
  const request = enabled ? fetchCount : null;
  const [requested, setRequested] = useState<number | null>(null);
  if (request !== requested) {
    setRequested(request);
    if (request !== null) {
      setLoading(true);
      setError(null);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    apiFetchWithTotal<TPlace[]>("/places")
      .then(({ data, total }) => {
        if (cancelled) return;
        setPlaces(data);
        setTotal(total);
        setLoaded(true);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load places.`));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  /** `saved`, the row a write answered with, shows before the list comes back. */
  const refetch = useCallback((saved?: TPlace) => {
    if (saved) setPlaces((rows) => withSaved(rows, saved));
    setFetchCount((n) => n + 1);
  }, []);

  return {
    places,
    total,
    loading,
    loaded,
    state: loadStateOf(loaded, error),
    error,
    refetch,
  };
}

export function useSharedPlaces(enabled: boolean) {
  const [places, setPlaces] = useState<TPlace[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  // A new request (the gate opening, or a refetch) shows loading from the
  // render that asks for it; the effect fetches and lowers it.
  const request = enabled ? fetchCount : null;
  const [requested, setRequested] = useState<number | null>(null);
  if (request !== requested) {
    setRequested(request);
    if (request !== null) setLoading(true);
  }

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    apiFetch<TPlace[]>("/places/shared")
      .then((data) => {
        if (!cancelled) setPlaces(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load shared places.`));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  return { places, loading, error, refetch };
}

// ── Current user ──────────────────────────────────────────────

export function fetchCurrentUser(): Promise<TUser> {
  return apiFetch<TUser>("/users/me");
}

// ── Processing credits ────────────────────────────────────────

/** What a worker job would cost, and what the caller has left this month.
 * `credits` is null when the server's adaptive estimator has too little
 * history to have an opinion — render that as unknown, never as free. */
export type ComputeEstimate = {
  estimatedSeconds: number | null;
  credits: number | null;
  used: number;
  quota: number;
  remaining: number;
  resetAt: string;
  wouldExceed: boolean;
};

export type ComputeEstimateRequest = { kind: "topo"; tileCount: number | null };

export function fetchComputeEstimate(
  request: ComputeEstimateRequest,
): Promise<ComputeEstimate> {
  return apiFetch<ComputeEstimate>("/compute-estimate", {
    method: "POST",
    body: request,
  });
}

export function useCurrentUser(enabled: boolean) {
  const [currentUser, setCurrentUser] = useState<TUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);
  // Signed out (an expired session leaves Logjam Web mounted): the next person
  // to sign in must never see this user's row, not even until their own
  // /users/me answers. Reset during render, not in the effect.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled);
    if (!enabled) {
      setCurrentUser(null);
      setError(null);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchCurrentUser()
      .then((user) => {
        if (cancelled) return;
        setCurrentUser(user);
        setError(null);
      })
      // NOT best-effort, despite reading like it. This is Logjam Web's only
      // source for the signed-in user, and `null` is load-bearing downstream:
      // Account renders "Loading…" for as long as it stays null, and
      // `currentUserId` feeds way ownership, where "no user" reads as "not
      // mine" and hands a friend's shared route the OWNER's verbs. Without
      // surfacing `error`, a 429 or 500 leaves both permanent with nothing to
      // retry.
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load your account.`));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetchCurrentUser = useCallback(() => {
    setError(null);
    setFetchCount((n) => n + 1);
  }, []);

  // Synchronously replace the cached user (e.g. with the row returned by a
  // consent PATCH) so gates keyed on user fields update without a refetch gap.
  return {
    currentUser,
    error,
    refetchCurrentUser,
    applyCurrentUser: setCurrentUser,
  };
}

export function updateCurrentUserThemeScheme(
  themeSchemeId: ThemeSchemeId,
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { themeSchemeId },
  });
}

export function updateUserPreferences(
  prefs: Partial<{
    themeSchemeId: ThemeSchemeId;
    // NOTE: no `tripLogCustomFields` / `placeCustomFields` here. Definitions
    // are rows, written through the row-grain calls below; sending them here
    // is a 400 naming the replacement rather than a silent no-op.
    notifications: Partial<NotificationPreferences>;
    importMergePolicy: PlaceMergePolicy;
    leaderboardOptIn: boolean;
    copyPlaceMedia: boolean;
    slopeBands: SlopeBand[];
    regions: string[];
    language: Language;
    units: Units;
  }>,
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", { method: "PATCH", body: prefs });
}

export function updateNotificationPreferences(
  notifications: Partial<NotificationPreferences>,
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { notifications },
  });
}

// Which custom-field family a management call targets. Maps 1:1 to the API's
// `/custom-fields/:entity/...` route segment and to the User.uiPreferences key
// the definitions live under (trip-log → tripLogCustomFields, place →
// placeCustomFields).
export type CustomFieldEntityKind = "trip-log" | "place";

// ── place types ─────────────────────────────────────────────────────────────
//
// A type is a CATEGORY of place, carrying its icon and colour and owning the
// field definitions scoped to it. Three are SYSTEM types (`ownerId: null`) —
// global rows every account shares, which is what lets a shared or copied place
// of a system type resolve for its recipient with no reconciliation at all.
// They cannot be renamed or deleted; the API answers 404 rather than 403 for
// either, the same way every id-addressed surface does.

export type TPlaceType = {
  id: string;
  ownerId: string | null;
  name: string;
  iconKey: string;
  color: string;
  position: number;
  isSystem: boolean;
  /** The caller's own places of this type. Two rules read it: a type with
   *  none is hidden from the tab bar and the layer list (but ALWAYS offered
   *  when creating a place, or a user could never make their first canyon),
   *  and a type with places in it cannot be deleted. */
  placeCount: number;
};

export function getPlaceTypes(): Promise<TPlaceType[]> {
  return apiFetch<{ types: TPlaceType[] }>("/place-types").then((r) => r.types);
}

export function createPlaceType(body: {
  name: string;
  iconKey: string;
  color: string;
}): Promise<TPlaceType> {
  return apiFetch<TPlaceType>("/place-types", { method: "POST", body });
}

export function updatePlaceType(
  id: string,
  body: Partial<{
    name: string;
    iconKey: string;
    color: string;
    position: number;
  }>,
): Promise<TPlaceType> {
  return apiFetch<TPlaceType>(`/place-types/${id}`, { method: "PATCH", body });
}

/** Deletes an EMPTY type. A type holding places is refused — deleting a
 *  category must never delete what is in it — and the caller offers a reassign
 *  instead. Returns how many definitions scoped only to it went with it. */
export function deletePlaceType(
  id: string,
): Promise<{ removedFieldCount: number }> {
  return apiFetch<{ removedFieldCount: number }>(`/place-types/${id}`, {
    method: "DELETE",
  });
}

/** Move every place of one type to another, so an unwanted type can then be
 *  deleted without taking its places with it. */
export function reassignPlaceType(
  id: string,
  toPlaceTypeId: string,
): Promise<{ movedCount: number }> {
  return apiFetch<{ movedCount: number }>(`/place-types/${id}/reassign`, {
    method: "POST",
    // The server reads `placeTypeId` (api/src/routes/placeTypes.ts, pinned by
    // api/src/__tests__/placeTypes.test.ts), not `toPlaceTypeId`.
    body: { placeTypeId: toPlaceTypeId },
  });
}

/**
 * Adopt, discard or append one value the place is holding for a field this
 * owner has no definition for.
 *
 * ONE endpoint for the three because they share every precondition and differ
 * only in what they do at the end. Returns the updated place, so a caller can
 * render the result without a refetch — though adopting also creates a
 * definition, and the caller has to reload those.
 */
export function resolveForeignField(
  placeId: string,
  key: string,
  action: "adopt" | "discard" | "notes",
): Promise<TPlace> {
  return apiFetch<TPlace>(
    `/places/${placeId}/foreign-fields/${encodeURIComponent(key)}`,
    { method: "POST", body: { action } },
  );
}

// ── custom field definitions: ROW-GRAIN, always ─────────────────────────────
//
// Custom field definitions are written per-row rather than as a whole list on
// the user record. Whole-list updates cannot preserve scoping (`placeTypeIds`
// and `appliesToAllTypes`) or handle shared system definitions, and per-row
// writes allow two devices adding fields concurrently to preserve both.

/** Every definition for one entity, WITH its scoping. */
export function getCustomFields(
  entity: CustomFieldEntityKind,
): Promise<ScopedCustomFieldDef[]> {
  return apiFetch<{ fields: ScopedCustomFieldDef[] }>(
    `/custom-fields/${entity}`,
  ).then((res) => res.fields);
}

/**
 * Add one definition. `placeTypeIds` says which types it appears on;
 * `appliesToAllTypes` covers types created later, which join rows cannot.
 * Neither given means the field appears on NO form — visible and fixable,
 * unlike one that appears on every form.
 */
export function createCustomField(
  entity: CustomFieldEntityKind,
  field: TripLogCustomFieldDef,
  scope?: { placeTypeIds?: string[]; appliesToAllTypes?: boolean },
): Promise<ScopedCustomFieldDef[]> {
  // The server answers with the ONE definition it made ({ field }), and every
  // caller wants the list that definition now belongs to, in the server's
  // order — so read the list back (`res.fields` is not returned here).
  return apiFetch<{ field: ScopedCustomFieldDef }>(`/custom-fields/${entity}`, {
    method: "POST",
    body: { field, ...scope },
  }).then(() => getCustomFields(entity));
}

/**
 * Change a definition in place, addressed by KEY. The key is not writable: it
 * is what stored values are keyed by, so a rename that moved it would orphan
 * every value the field already holds.
 */
export function updateCustomField(
  entity: CustomFieldEntityKind,
  key: string,
  patch: {
    label?: string;
    type?: string;
    min?: number | null;
    max?: number | null;
    position?: number;
    placeTypeIds?: string[];
    appliesToAllTypes?: boolean;
  },
): Promise<ScopedCustomFieldDef[]> {
  return apiFetch<{ fields: ScopedCustomFieldDef[] }>(
    `/custom-fields/${entity}/${encodeURIComponent(key)}`,
    { method: "PATCH", body: patch },
  ).then((res) => res.fields);
}

// How many of the user's rows (trip logs or places) carry a value for a custom
// field. Shown as an impact warning before renaming or deleting the field. The
// server names the count per-entity (tripLogCount / placeCount); this
// normalizes it to a plain `count`.
export function getCustomFieldImpact(
  entity: CustomFieldEntityKind,
  key: string,
): Promise<{ count: number }> {
  return apiFetch<{ tripLogCount?: number; placeCount?: number }>(
    `/custom-fields/${entity}/${encodeURIComponent(key)}/impact`,
  ).then((res) => ({
    count: entity === "place" ? (res.placeCount ?? 0) : (res.tripLogCount ?? 0),
  }));
}

// Delete a custom field: drops its definition and strips its value from every
// row (trip log or place) that carried one. Returns the surviving definitions
// and how many rows had a value removed. The server response is per-entity
// (tripLogCustomFields/removedFromTripCount vs placeCustomFields/
// removedFromPlaceCount); this normalizes it.
export function deleteCustomField(
  entity: CustomFieldEntityKind,
  key: string,
): Promise<{ remainingDefs: ScopedCustomFieldDef[]; removedCount: number }> {
  return apiFetch<{
    tripLogCustomFields?: ScopedCustomFieldDef[];
    placeCustomFields?: ScopedCustomFieldDef[];
    removedFromTripCount?: number;
    removedFromPlaceCount?: number;
  }>(`/custom-fields/${entity}/${encodeURIComponent(key)}`, {
    method: "DELETE",
  }).then((res) =>
    entity === "place"
      ? {
          remainingDefs: res.placeCustomFields ?? [],
          removedCount: res.removedFromPlaceCount ?? 0,
        }
      : {
          remainingDefs: res.tripLogCustomFields ?? [],
          removedCount: res.removedFromTripCount ?? 0,
        },
  );
}

export function exportUserData(): Promise<Blob> {
  return apiFetchBlob("/users/me/export");
}

export function updateUsername(username: string): Promise<TUser> {
  return apiFetch<TUser>("/users/me", { method: "PATCH", body: { username } });
}

export function deleteAccount(): Promise<void> {
  return apiFetch<void>("/users/me", { method: "DELETE" });
}

export const usernameAvailable = (username: string): Promise<boolean> =>
  sharedUsernameAvailable(API_BASE_URL, username);

export function recordConsent(
  version: string,
  username?: string,
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { consentVersion: version, ...(username && { username }) },
  });
}

// ── Trip Logs ─────────────────────────────────────────────────

export function getTripLogs(placeId: string): Promise<TTripLog[]> {
  return apiFetch<TTripLog[]>(`/places/${placeId}/trips`);
}

// Single trip log incl. its media (with fresh presigned URLs). Used by the
// view dialog, which needs media regardless of which list it was opened from.
export function getTripLog(id: string): Promise<TTripLog> {
  return apiFetch<TTripLog>(`/trips/${id}`);
}

export function createTripLog(data: {
  date: string;
  endDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
  // Ordered, max MAX_PLACES_PER_TRIP. Independent of displayName — both may be
  // set, either may be omitted.
  placeIds?: string[];
  displayName?: string | null;
  types?: string[] | null;
}): Promise<TTripLog> {
  return apiFetch<TTripLog>("/trips", {
    method: "POST",
    body: data,
  });
}

export function updateTripLog(
  id: string,
  data: {
    date?: string;
    endDate?: string | null;
    notes?: string | null;
    customFields?: Record<string, unknown>;
    // Replaces the full linked-place set when present.
    placeIds?: string[];
    displayName?: string | null;
    types?: string[] | null;
  },
): Promise<TTripLog> {
  return apiFetch<TTripLog>(`/trips/${id}`, {
    method: "PATCH",
    body: data,
  });
}

export function deleteTripLog(id: string): Promise<void> {
  return apiFetch<void>(`/trips/${id}`, { method: "DELETE" });
}

/** Owner-only, one request for a selection. The server refuses more than its
 *  `BULK_DELETE_LIMIT` at once (413), so a longer selection is sent in chunks. */
export async function bulkDeleteTripLogs(
  ids: string[],
  chunkSize = 500,
): Promise<string[]> {
  const deleted: string[] = [];
  for (let start = 0; start < ids.length; start += chunkSize) {
    const { deletedIds } = await apiFetch<{ deletedIds: string[] }>(
      "/trips/bulk/delete",
      {
        method: "POST",
        body: { ids: ids.slice(start, start + chunkSize) },
      },
    );
    deleted.push(...deletedIds);
  }
  return deleted;
}

// ── Unified file import (idempotent, batch-tagged) ────────────

export type BulkPlaceInput = {
  name: string;
  latitude: number;
  longitude: number;
  altNames?: string[];
  notes?: string | null;
  fieldValues?: Record<string, unknown>;
};

// One place row to import. The client decides per row whether the data should
// merge into an existing place or create a new one (see the unified importer).
export type BulkPlaceRow = {
  data: BulkPlaceInput;
  resolution: { kind: "create" } | { kind: "merge"; placeId: string };
};

export type BulkPlaceRequest = {
  importBatchId: string;
  /** Every row of one import lands in ONE type, chosen before column mapping —
   *  the type's field labels are what the columns map onto. */
  placeTypeId: string;
  rows: BulkPlaceRow[];
  mergePolicy?: PlaceMergePolicy;
};

// One row that folded into an existing place: the name as it appeared in the
// user's file, and the place it merged into. Reported per merge so the import
// can say which places it changed, not just how many.
export type PlaceMergePair = {
  sourceName: string;
  targetName: string;
};

export type BulkPlaceResult = {
  batchId: string;
  created: number;
  merged: number;
  merges: PlaceMergePair[];
  skipped: number;
  errors: { rowIndex: number; message: string }[];
  /** Rows that landed with something left out. */
  warnings: { rowIndex: number; message: string }[];
  /** Set here, not by the API: a later request failed, so these weren't sent. */
  unsent?: { count: number; error: unknown };
};

/** Under the API's 1 MB body cap, counted in UTF-8, with room for the rest. */
const BULK_ROWS_MAX_BYTES = 800_000;

/**
 * Sends the rows in as many requests as their notes need, under one batch id so
 * Undo takes them all. A first request that fails throws. A later one returns
 * what was saved, with `unsent`, so the caller can offer that Undo.
 */
export async function bulkPlaceImport(
  body: BulkPlaceRequest,
): Promise<BulkPlaceResult> {
  const encoder = new TextEncoder();
  const chunks: BulkPlaceRow[][] = [[]];
  let bytes = 0;
  for (const row of body.rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (bytes + size > BULK_ROWS_MAX_BYTES && bytes > 0) {
      chunks.push([]);
      bytes = 0;
    }
    chunks[chunks.length - 1].push(row);
    bytes += size;
  }

  let total: BulkPlaceResult | undefined;
  let sent = 0;
  for (const rows of chunks) {
    let result: BulkPlaceResult;
    try {
      result = await apiFetch<BulkPlaceResult>("/places/bulk", {
        method: "POST",
        body: { ...body, rows },
      });
    } catch (error) {
      if (!total) throw error;
      return { ...total, unsent: { count: body.rows.length - sent, error } };
    }
    const offset = sent;
    sent += rows.length;
    total = total
      ? {
          batchId: result.batchId,
          created: total.created + result.created,
          merged: total.merged + result.merged,
          merges: [...total.merges, ...result.merges],
          skipped: total.skipped + result.skipped,
          errors: [
            ...total.errors,
            ...result.errors.map((error) => ({
              ...error,
              rowIndex: error.rowIndex + offset,
            })),
          ],
          warnings: [
            ...total.warnings,
            ...result.warnings.map((warning) => ({
              ...warning,
              rowIndex: warning.rowIndex + offset,
            })),
          ],
        }
      : result;
  }
  return total!;
}

// One trip row to import. `placeId` is resolved client-side (null = place-less);
// `sourcePlaceName` is ALWAYS the raw file string and is the idempotency basis.
export type BulkTripLogInput = {
  placeId: string | null;
  sourcePlaceName: string;
  displayName?: string | null;
  types?: string[] | null;
  date: string;
  notes?: string | null;
  customFields?: Record<string, unknown>;
};

export type BulkTripLogRequest = {
  importBatchId: string;
  trips: BulkTripLogInput[];
};

export type BulkTripLogResult = {
  batchId: string;
  imported: number;
  updated: number;
  errors: { index: number; error: string }[];
};

export function bulkCreateTripLogs(
  body: BulkTripLogRequest,
): Promise<BulkTripLogResult> {
  return apiFetch<BulkTripLogResult>("/trips/bulk", { method: "POST", body });
}

export type UndoImportResult = {
  deletedPlaces: number;
  deletedTrips: number;
  restoredPlaces: number;
  restoredTrips: number;
  /** Fields changed since the import, which Undo left as they were. */
  keptFields: number;
};

export function undoImport(batchId: string): Promise<UndoImportResult> {
  return apiFetch<UndoImportResult>(`/imports/${batchId}`, {
    method: "DELETE",
  });
}

export function getAllTripLogs(params?: {
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<TTripLog[]> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set("search", params.search);
  if (params?.dateFrom) qs.set("dateFrom", params.dateFrom);
  if (params?.dateTo) qs.set("dateTo", params.dateTo);
  const query = qs.toString();
  return apiFetch<TTripLog[]>(`/trips${query ? `?${query}` : ""}`);
}

export function useTripLogs(enabled: boolean) {
  const [tripLogs, setTripLogs] = useState<TTripLog[]>([]);
  // True owner-filtered total before the server's list cap; null until known.
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  // False until a fetch succeeds: an empty list before then is not "no trips
  // yet", and saying so flashes a first-run screen at every user, or covers a
  // failed load (`state: "failed"`, `loadStateOf`).
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  // A new request (the gate opening, or a refetch) shows loading from the
  // render that asks for it; the effect fetches and lowers it.
  const request = enabled ? fetchCount : null;
  const [requested, setRequested] = useState<number | null>(null);
  if (request !== requested) {
    setRequested(request);
    if (request !== null) {
      setLoading(true);
      setError(null);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    apiFetchWithTotal<TTripLog[]>("/trips")
      .then(({ data, total }) => {
        if (cancelled) return;
        setTripLogs(data);
        setTotal(total);
        setLoaded(true);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load trips.`));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  /** `saved`, the row a write answered with, shows before the list comes back. */
  const refetch = useCallback((saved?: TTripLog) => {
    if (saved) setTripLogs((rows) => withSaved(rows, saved));
    setFetchCount((n) => n + 1);
  }, []);

  return {
    tripLogs,
    total,
    loading,
    loaded,
    state: loadStateOf(loaded, error),
    error,
    refetch,
  };
}

// ── Media (object storage) ────────────────────────────────────

type MediaUploadMeta = {
  linkedType: MediaLinkedType;
  /** Null on a standalone file (`linkedType: "none"`), which names its `origin` instead. */
  linkedId: string | null;
  origin?: MediaOrigin;
  displayName?: string;
  /** What the API checks against `origin` (shared `parseMediaMetadata`). */
  metadata?: Record<string, unknown>;
  filename: string;
  mediaType: string;
  /** A trip's copy of a recorded track: the recording it came from. */
  sourceMediaId?: string;
  /** A track this one takes over from, deleted with it at confirm. */
  replaces?: string;
};

type PresignMediaResponse = {
  mediaId: string;
  displayUploadUrl: string;
  thumbnailUploadUrl: string | null;
};

// Direct PUT to a presigned S3 URL. Intentionally raw (not apiFetch): the target
// is S3, not our API, and it must NOT carry the Authorization header. The
// Content-Type must match what the presign signed, or S3 rejects it; null sends
// none, for a URL that signed none.
//
// Uses XMLHttpRequest rather than fetch so an optional onProgress callback can
// report upload progress — fetch cannot observe request-body upload progress.
// onProgress fires with bytes (loaded, total) as the body streams to S3. With
// stallMs, a request that sends nothing for that long is aborted and rejects.
export function putToPresignedUrl(
  url: string,
  body: Blob,
  contentType: string | null,
  onProgress?: (loaded: number, total: number) => void,
  stallMs?: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    let stall: ReturnType<typeof setTimeout> | undefined;
    let stalled = false;
    const arm = () => {
      if (!stallMs) return;
      clearTimeout(stall);
      stall = setTimeout(() => {
        stalled = true;
        xhr.abort();
      }, stallMs);
    };
    xhr.upload.onprogress = (e) => {
      arm();
      if (onProgress && e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onloadend = () => clearTimeout(stall);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed (network error)"));
    xhr.ontimeout = () => reject(new Error("Upload failed (timeout)"));
    xhr.onabort = () =>
      reject(new Error(stalled ? "Upload stalled" : "Upload cancelled"));
    arm();
    xhr.send(body);
  });
}

// Orchestrates the two-phase upload: presign → PUT display (+ thumbnail) → confirm.
// A photo loses its embedded metadata first, coordinates included; one that
// can't be read is refused rather than sent as it is.
// Guard: placeUtils.photoMetadata.test.ts.
// `thumbnail` is the client-generated JPEG for images/videos, or null for tracks.
export async function uploadMedia(params: {
  linkedType: MediaLinkedType;
  linkedId: string | null;
  origin?: MediaOrigin;
  displayName?: string;
  metadata?: Record<string, unknown>;
  file: File;
  mediaType: string;
  thumbnail: Blob | null;
  sourceMediaId?: string;
  /** The uploaded track on this place that this one replaces. The API swaps
   *  them when the upload is confirmed, so a failed upload keeps the old one. */
  replaces?: string;
}): Promise<MediaItem> {
  const body =
    mediaCategory(params.mediaType) === "image"
      ? new Blob([
          stripPhotoMetadata(new Uint8Array(await params.file.arrayBuffer())),
        ])
      : params.file;
  const meta: MediaUploadMeta = {
    linkedType: params.linkedType,
    linkedId: params.linkedId,
    ...(params.origin && { origin: params.origin }),
    ...(params.displayName && { displayName: params.displayName }),
    ...(params.metadata && { metadata: params.metadata }),
    filename: params.file.name,
    mediaType: params.mediaType,
    ...(params.sourceMediaId && { sourceMediaId: params.sourceMediaId }),
    replaces: params.replaces,
  };
  // Declared sizes are signed into the presigned PUT's Content-Length, so the
  // uploaded bytes must match what's declared here (server caps per category).
  const presigned = await apiFetch<PresignMediaResponse>("/media/presign", {
    method: "POST",
    body: {
      ...meta,
      sizeBytes: body.size,
      thumbnailSizeBytes: params.thumbnail ? params.thumbnail.size : undefined,
    },
  });
  await putToPresignedUrl(presigned.displayUploadUrl, body, params.mediaType);
  if (presigned.thumbnailUploadUrl && params.thumbnail) {
    await putToPresignedUrl(
      presigned.thumbnailUploadUrl,
      params.thumbnail,
      "image/jpeg",
    );
  }
  return apiFetch<MediaItem>(`/media/${presigned.mediaId}/confirm`, {
    method: "POST",
    body: meta,
  });
}

export function deleteMedia(id: string): Promise<void> {
  return apiFetch<void>(`/media/${id}`, { method: "DELETE" });
}

/**
 * Move a standalone file (an import or a recording) onto a place as its route,
 * or off it with null. The same row changes parent, so the file survives being
 * replaced; a photo or an upload has no life apart from its parent and the API
 * refuses to move one.
 */
export function linkMediaToPlace(
  id: string,
  placeId: string | null,
  /** The uploaded track on that place this one takes over from; the API
   *  deletes it in the same step as the move. */
  replaces?: string,
): Promise<MediaItem> {
  return apiFetch<MediaItem>(`/media/${id}/link`, {
    method: "PATCH",
    body:
      placeId === null
        ? { linkedType: "none" }
        : { linkedType: "place", linkedId: placeId, replaces },
  });
}

// ── Standalone files ──────────────────────────────────────────
// A file that belongs to nobody but the user: a GPX/KML/GeoJSON they imported,
// or a track Logjam GPS recorded. The list is metadata only — blob content
// comes from POST /media/download-urls, which is where the egress gate lives,
// so a URL is minted only for the files actually being drawn.

export function getStandaloneFiles(): Promise<StandaloneFile[]> {
  return apiFetch<StandaloneFile[]>("/media/standalone");
}

export function useStandaloneFiles(enabled: boolean) {
  const [files, setFiles] = useState<StandaloneFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** True once the first fetch settles — see `usePlaceTracks`. */
  const [loaded, setLoaded] = useState(false);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getStandaloneFiles()
      .then((data) => {
        if (!cancelled) setFiles(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load your files.`));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => {
    setError(null);
    setFetchCount((n) => n + 1);
  }, []);

  /** Shows a new name at once; the refetch after the write confirms it. */
  const rename = useCallback((id: string, name: string) => {
    setFiles((rows) =>
      rows.map((row) => (row.id === id ? { ...row, displayName: name } : row)),
    );
  }, []);

  return { files, loaded, error, refetch, rename };
}

export function renameMedia(
  id: string,
  displayName: string,
): Promise<MediaItem> {
  return apiFetch<MediaItem>(`/media/${id}`, {
    method: "PATCH",
    body: { displayName },
  });
}

/**
 * Replaces a recorded track's stored climb. The API takes any valid climb:
 * the caller sends only one read from a finer source than the stored one
 * (`isFinerClimbSource`).
 */
export function reclimbMedia(
  id: string,
  climb: TrackClimb,
): Promise<MediaItem> {
  return apiFetch<MediaItem>(`/media/${id}`, { method: "PATCH", body: climb });
}

export function recolourMedia(id: string, color: string): Promise<MediaItem> {
  return apiFetch<MediaItem>(`/media/${id}`, {
    method: "PATCH",
    body: { color },
  });
}

export function getMediaDownloadUrls(ids: string[]): Promise<{
  items: { id: string; displayUrl: string; thumbnailUrl: string | null }[];
}> {
  return apiFetch<{
    items: { id: string; displayUrl: string; thumbnailUrl: string | null }[];
  }>("/media/download-urls", { method: "POST", body: { ids } });
}

/** A standalone file resolved to something the map track layer can fetch. */
export type StandaloneTrack = {
  mediaId: string;
  color: string | null;
  displayUrl: string;
};

/**
 * Presigned URLs for the standalone files currently toggled onto the map.
 * Ids the server won't serve (egress cap, deleted row) are simply absent from
 * the response — they drop off the map rather than erroring the whole layer.
 *
 * A file LINKED to a place is excluded: it is that place's way, and the
 * place-tracks layer already draws it. Without this the same geometry is
 * fetched twice, presigned twice against the egress meter, and stacked on
 * itself — invisible until two colours disagree.
 */
export function useStandaloneTracks(
  files: StandaloneFile[],
  shownIds: string[],
) {
  const [tracks, setTracks] = useState<StandaloneTrack[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Nothing shown, nothing drawn: the last answer is dropped during render.
  // (No request is in flight to overwrite it: the effect cancels its own.)
  const showsAny = files.some(
    (file) => file.linkedPlaceId === null && shownIds.includes(file.id),
  );
  if (!showsAny && tracks.length > 0) setTracks([]);

  useEffect(() => {
    const shown = files.filter(
      (file) => file.linkedPlaceId === null && shownIds.includes(file.id),
    );
    if (shown.length === 0) return;
    let cancelled = false;
    getMediaDownloadUrls(shown.map((file) => file.id))
      .then(({ items }) => {
        if (cancelled) return;
        const colorById = new Map(shown.map((file) => [file.id, file.color]));
        setTracks(
          items.map((item) => ({
            mediaId: item.id,
            color: colorById.get(item.id) ?? null,
            displayUrl: item.displayUrl,
          })),
        );
        setError(null);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load your files.`));
      });
    return () => {
      cancelled = true;
    };
  }, [files, shownIds]);

  return { tracks, error };
}

// ── Location search ───────────────────────────────────────────

/** The place registry of region `region`, through the API. The query goes in
 *  the body. */
export function searchPlaceRegistry(
  q: string,
  limit: number,
  signal: AbortSignal,
  region: string,
): Promise<PlaceSearchResponse> {
  const body: PlaceSearchRequest = { q, limit, region };
  return apiFetch(PLACE_SEARCH_API_PATH, { method: "POST", body, signal });
}

// ── Friends ───────────────────────────────────────────────────

export function searchUsers(
  query: string,
): Promise<{ data: TSearchUser[]; total: number | null }> {
  return apiFetchWithTotal<TSearchUser[]>(
    `/friends/search?q=${encodeURIComponent(query)}`,
  );
}

export function getFriends(): Promise<TFriend[]> {
  return apiFetch<TFriend[]>("/friends");
}

export function getFriendRequests(): Promise<TFriendRequest[]> {
  return apiFetch<TFriendRequest[]>("/friends/requests");
}

/** Resolves with the friendship row: `friendRequestMadeFriend` reads it. */
export function sendFriendRequest(addresseeId: string): Promise<unknown> {
  return apiFetch<unknown>("/friends/request", {
    method: "POST",
    body: { addresseeId },
  });
}

export function acceptFriendRequest(friendshipId: string): Promise<void> {
  return apiFetch<void>(`/friends/${friendshipId}/accept`, { method: "PATCH" });
}

export function declineFriendRequest(friendshipId: string): Promise<void> {
  return apiFetch<void>(`/friends/${friendshipId}/decline`, {
    method: "PATCH",
  });
}

export function removeFriend(friendshipId: string): Promise<void> {
  return apiFetch<void>(`/friends/${friendshipId}`, { method: "DELETE" });
}

// Blocking and reporting another person (api/src/routes/blocks.ts, reports.ts).
export function blockUser(userId: string): Promise<BlockedUser> {
  return apiFetch<BlockedUser>("/blocks", { method: "POST", body: { userId } });
}

export function getBlockedUsers(): Promise<BlockedUser[]> {
  return apiFetch<BlockedUser[]>("/blocks");
}

export function unblockUser(userId: string): Promise<void> {
  return apiFetch<void>(`/blocks/${userId}`, { method: "DELETE" });
}

export function reportUser(report: ReportRequest): Promise<void> {
  return apiFetch<void>("/reports", { method: "POST", body: report });
}

export function reportBug(report: BugReportRequest): Promise<void> {
  return apiFetch<void>("/bug-reports", { method: "POST", body: report });
}

export function getLeaderboard(): Promise<LeaderboardResponse> {
  return apiFetch<LeaderboardResponse>("/friends/leaderboard");
}

// Invite links (api/src/routes/friendInvites.ts). The token only ever travels
// in a request body.
export function createFriendInvite(): Promise<{ token: string }> {
  return apiFetch("/friends/invites", { method: "POST" });
}

export function getFriendInvites(): Promise<{ id: string }[]> {
  return apiFetch("/friends/invites");
}

export function revokeFriendInvites(): Promise<void> {
  return apiFetch<void>("/friends/invites", { method: "DELETE" });
}

export function previewFriendInvite(
  token: string,
): Promise<{ inviter: { username: string }; alreadyFriends: boolean }> {
  return apiFetch("/friends/invites/preview", {
    method: "POST",
    body: { token },
  });
}

export function redeemFriendInvite(token: string): Promise<TFriend> {
  return apiFetch<TFriend>("/friends/invites/redeem", {
    method: "POST",
    body: { token },
  });
}

export function useFriends(enabled: boolean) {
  const [friends, setFriends] = useState<TFriend[]>([]);
  const [requests, setRequests] = useState<TFriendRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    getFriends()
      .then((data) => {
        if (!cancelled) setFriends(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load friends.`));
      });
    getFriendRequests()
      .then((data) => {
        if (!cancelled) setRequests(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load friend requests.`));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  return { friends, requests, error, refetch };
}

// ── Sharing ───────────────────────────────────────────────────

export function sharePlaceWith(
  placeId: string,
  sharedWithUserId: string,
): Promise<void> {
  return apiFetch<void>(`/places/${placeId}/share`, {
    method: "POST",
    body: { sharedWithUserId },
  });
}

/**
 * Share many places with many friends in one request. Re-sharing is a no-op the
 * server counts rather than a 409, which is why the bulk dialog uses this and
 * not `sharePlaceWith` in a loop. One `batchId` makes the recipient's inbox one
 * row.
 */
export function bulkSharePlaces(
  placeIds: string[],
  recipientIds: string[],
): Promise<BulkShareResult> {
  return bulkShare({
    items: placeIds.map((entityId) => ({ entityType: "place", entityId })),
    recipientIds,
    batchId: crypto.randomUUID(),
    copyCount: 0,
  });
}

/** One bulk share, and the END of it: called after its file copies, so the one
 *  push it fires announces files that have arrived. */
export function bulkShare(body: BulkShareRequest): Promise<BulkShareResult> {
  return apiFetch<BulkShareResult>("/bulk-share", { method: "POST", body });
}

export function unsharePlaceWith(
  placeId: string,
  userId: string,
): Promise<void> {
  return apiFetch<void>(`/places/${placeId}/share/${userId}`, {
    method: "DELETE",
  });
}

export function getPlaceShares(placeId: string): Promise<TPlaceShare[]> {
  return apiFetch<TPlaceShare[]>(`/places/${placeId}/shares`);
}

// ── Direct sharing, non-place entities ───────────────────────
// Waypoints, routes and LiDAR topo jobs. A live, read-only view
// the owner can revoke — NOT the same promise as a sent copy below.

export type TEntityShare = {
  id: string;
  entityType: SharableEntityType;
  entityId: string;
  sharedWith: { id: string; username: string };
};

export function getEntityShares(
  entityType: SharableEntityType,
  entityId: string,
): Promise<TEntityShare[]> {
  return apiFetch<TEntityShare[]>(`/shares/${entityType}/${entityId}`);
}

export function shareEntityWith(
  entityType: SharableEntityType,
  entityId: string,
  sharedWithUserId: string,
): Promise<void> {
  return apiFetch<void>(`/shares`, {
    method: "POST",
    body: { entityType, entityId, sharedWithUserId },
  });
}

export function unshareEntityWith(
  entityType: SharableEntityType,
  entityId: string,
  userId: string,
): Promise<void> {
  return apiFetch<void>(`/shares/${entityType}/${entityId}/${userId}`, {
    method: "DELETE",
  });
}

/**
 * Who owns a row shared with you, for the confirms that name them.
 *
 * The friends list is the only place the web holds a username for an id: rows
 * shared with you carry `ownerId` and nothing else, and a share can only exist
 * between friends — so a miss here means the friendship has just gone, and the
 * copy falls back to "The owner" rather than inventing a name.
 */
export function ownerUsername(
  friends: TFriend[],
  ownerId: string,
): string | null {
  return friends.find((friend) => friend.id === ownerId)?.username ?? null;
}

// ── Sent copies (FileSend), recipient side ────────────────────
// A file a friend handed over. Accepting downloads it and it is then THEIRS —
// there is no revoking a copy, so nothing here may be worded as if there were.
// Web has no vector-import feature, so accepting means a browser download, not
// an import.
//
// The sender side holds no local file either: it sends one the account already
// keeps (an import's original, a recording's GPX), copied inside S3.

/** Send friends a copy of one of the user's own files. Not revocable. */
export function sendCopyOfMedia(
  mediaId: string,
  recipientIds: string[],
  /** The bulk action this file is part of: the send notifies in the inbox but
   *  pushes nothing, and `bulkShare`, called last, does that once. */
  batchId?: string,
): Promise<{ filename: string }> {
  return apiFetch<{ filename: string }>("/file-sends/from-media", {
    method: "POST",
    body: { mediaId, recipientIds, batchId },
  });
}

// NO `GET /file-sends/inbox` HELPER. The Inbox draws every send from the
// notification each one writes, and answers it there, avoiding a second
// separately-fetched copy that could disagree about what is pending.

/** Returns a short-lived presigned URL. Accepted rows stay downloadable until
 *  the send expires, which is what makes a re-download possible after a failed
 *  transfer (the API flips status when the URL is issued, not when it lands). */
export function acceptFileSend(
  fileSendId: string,
): Promise<{ downloadUrl: string; filename: string }> {
  return apiFetch<{ downloadUrl: string; filename: string }>(
    `/file-sends/${fileSendId}/accept`,
    { method: "POST" },
  );
}

export function declineFileSend(fileSendId: string): Promise<void> {
  return apiFetch<void>(`/file-sends/${fileSendId}/decline`, {
    method: "POST",
  });
}

// ── Sharing audit, per friend ─────────────────────────────────
// Answers "what does Bob see?" from the Friends panel. Deliberately a dedicated
// endpoint rather than share rows on the /places list payload: the list is
// capped at 500 (so client-side grouping would silently under-count), and the
// list helper also serves /places/shared, where recipient rows would expose the
// owner's other recipients to a sharee.

// The row shape is `FriendShareRow` in shared/src/sharing.ts — (entityType,
// entityId, name, sharedAt), the same pair a bulk share speaks, because the
// payload covers every shareable kind and not just places. THIS panel still
// renders places only (it filters on `entityType`), so waypoint/route/topo
// shares are visible on Logjam GPS and not here yet.
export type TFriendShareRow = FriendShareRow;
export type TFriendShares = FriendShares;

export function getFriendShares(friendshipId: string): Promise<TFriendShares> {
  return apiFetch<TFriendShares>(`/friends/${friendshipId}/shares`);
}

/**
 * Revoke what I own that is shared with this friend. Friendship survives.
 *
 * `items` NAMES what to revoke, and this panel always passes the place rows it
 * is showing: the endpoint's no-body form means "everything, both tables", and
 * a panel whose confirm counts places must not silently revoke the item shares
 * it never listed.
 */
export function unshareAllWithFriend(
  friendshipId: string,
  items: BulkShareItem[],
): Promise<{ revokedCount: number }> {
  return apiFetch<{ revokedCount: number }>(`/friends/${friendshipId}/shares`, {
    method: "DELETE",
    body: {
      items: items.map(({ entityType, entityId }) => ({
        entityType,
        entityId,
      })),
    },
  });
}

/** What a place copy did beyond minting the row — see `PlaceCopyResult`. */
export type CopiedPlace = TPlace & {
  mediaCopied?: number;
  mediaSkipped?: number;
  mediaOutOfSpace?: true;
};

/**
 * Copy a shared place into my own account.
 *
 * NO `copyMedia` IN THE BODY, deliberately: the server then falls back to the
 * account's `uiPreferences.copyPlaceMedia`, which is what the user last chose
 * in Settings. Sending a value here would silently override that preference.
 * The response says what actually happened to the media, which is what the
 * caller reports.
 */
export function copyPlace(placeId: string): Promise<CopiedPlace> {
  return apiFetch<CopiedPlace>(`/places/${placeId}/copy`, { method: "POST" });
}

/** The route sibling. A copy is always unlinked — see api/src/routes/routes.ts. */
export function copyRoute(routeId: string): Promise<TRoute> {
  return apiFetch<TRoute>(`/routes/${routeId}/copy`, { method: "POST" });
}

// ── Notifications ─────────────────────────────────────────────

/** `read: false` marks it unread again (the Inbox's ⋯ and its selection bar). */
export function markNotificationRead(id: string, read = true): Promise<void> {
  return apiFetch<void>(`/notifications/${id}/read`, {
    method: "PATCH",
    body: { read },
  });
}

export function markAllNotificationsRead(): Promise<void> {
  return apiFetch<void>("/notifications/read-all", { method: "PATCH" });
}

export function deleteNotification(id: string): Promise<void> {
  return apiFetch<void>(`/notifications/${id}`, { method: "DELETE" });
}

export function clearReadNotifications(): Promise<void> {
  return apiFetch<void>("/notifications", { method: "DELETE" });
}

export function useNotifications(enabled: boolean) {
  const [notifications, setNotifications] = useState<TNotification[]>([]);
  // True total (pre server-side list cap); null until known.
  const [total, setTotal] = useState<number | null>(null);
  // True once the first fetch has SETTLED, either way: an empty list before
  // then is not "Nothing yet".
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);
  const [readOverrides, setReadOverrides] = useState<ReadOverrides>(
    () => new Map(),
  );

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    apiFetchWithTotal<TNotification[]>("/notifications")
      .then(({ data, total }) => {
        if (cancelled) return;
        setNotifications(data);
        setTotal(total);
        setError(null);
        setReadOverrides((prev) => settleReadOverrides(prev, data));
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load notifications.`));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  // The badge counts the list the Inbox shows, the way Logjam GPS's tab badge
  // does. `/notifications/unread-count` counts every stored row, including the
  // ones the list drops because their share or friendship is gone, so the rail
  // said 11 over an inbox that said "5 unread". A batch counts once, as its row.
  const shown = useMemo(
    () => withReadOverrides(notifications, readOverrides),
    [notifications, readOverrides],
  );
  const unreadCount = useMemo(() => tallyNotifications(shown).unread, [shown]);

  /** Show `read` for these rows now, ahead of the write; `null` takes it back
   *  (the write failed). */
  const overrideRead = useCallback(
    (ids: string[], read: boolean | null) =>
      setReadOverrides((prev) => {
        const next = new Map(prev);
        for (const id of ids) {
          if (read === null) next.delete(id);
          else next.set(id, read);
        }
        return next;
      }),
    [],
  );

  return {
    notifications: shown,
    total,
    loaded,
    unreadCount,
    error,
    refetch,
    overrideRead,
  };
}

// ── Filters ───────────────────────────────────────────────────
//
// The predicate itself lives in `shared/src/placeFilter.ts` so the mobile
// Places screen applies the SAME rules; re-exported here under the names the
// web callers have always used.

export {
  passesPlaceFilters as passesFilters,
  isPlaceDoneByViewer,
  activePlaceFilterCount as activeFilterCount,
  hasActivePlaceFilters as hasActiveFilters,
  placeMatchesSearch,
  comparePlaces,
  customFilterKind,
  reconcileCustomFilters,
  EMPTY_PLACE_FILTERS as emptyFilters,
} from "@logjam/shared";
export type {
  PlaceFilters as TFilters,
  PlaceDateRange as TDateRange,
  PlaceCustomFieldFilter as TCustomFieldFilter,
  PlaceSortKey,
} from "@logjam/shared";

// ── Vector style (live, per-user) ─────────────────────────────

import type { TopoExportJobView } from "@logjam/shared";

// ── Topo exports (Stage 2 on-demand pipeline) ────────────────

// Polls every `pollMs` while enabled AND at least one export is in progress
// (queued/running), so a completing export is observed without always-on
// polling. Falls back to a single fetch once everything is terminal.
export function useTopoExports(enabled: boolean, pollMs: number = 5000) {
  const [exports, setExports] = useState<TopoExportJobView[]>([]);
  // True total (pre server-side list cap); null until known.
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  // True once the first fetch has settled, either way.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  // A new request (the gate opening, or a refetch) shows loading from the
  // render that asks for it; the effect fetches and lowers it.
  const request = enabled ? fetchCount : null;
  const [requested, setRequested] = useState<number | null>(null);
  if (request !== requested) {
    setRequested(request);
    if (request !== null) setLoading(true);
  }

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiFetchWithTotal<{ exports: TopoExportJobView[] }>("/topo-exports")
      .then(({ data, total }) => {
        if (!cancelled) {
          setExports(data.exports);
          setTotal(total);
          setError(null);
        }
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load your maps.`));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const hasInProgress = exports.some(
    (e) => e.status === "queued" || e.status === "running",
  );
  useEffect(() => {
    if (!enabled || pollMs <= 0 || !hasInProgress) return;
    const id = setInterval(() => setFetchCount((n) => n + 1), pollMs);
    return () => clearInterval(id);
  }, [enabled, pollMs, hasInProgress]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);
  return { exports, total, loading, loaded, error, refetch };
}

export function deleteTopoExport(id: string): Promise<void> {
  return apiFetch<void>(`/topo-exports/${id}`, { method: "DELETE" });
}

export function getTopoExport(id: string): Promise<TopoExportJobView> {
  return apiFetch<TopoExportJobView>(`/topo-exports/${id}`);
}

// Renders `v3a4III`, omitting unset segments. Re-exported from
// shared/src/canyonGrade.ts so Logjam Web and Logjam GPS format identically.
export { formatCanyonGrade } from "@logjam/shared";
