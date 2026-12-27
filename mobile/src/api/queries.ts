// Typed API calls + data hooks for read-only screens. Follows the
// web hook pattern (frontend/src/placeUtils.ts): useState + useEffect +
// fetchCount + refetch, returning { data, loading, error, refetch } with
// user-friendly error strings via messageFromError.
import { useCallback, useEffect, useState } from "react";
import {
  messageFromError,
  usernameAvailable,
  type Language,
  type TripLogCustomFieldDef,
} from "@logjam/shared";

import { CLIENT_VERSION, CLIENT_VERSION_HEADER, config } from "../config";
import { apiFetch, apiFetchIfChanged } from "./apiFetch";
import type { TNotification, TUser } from "./types";

export function fetchCurrentUser(): Promise<TUser> {
  return apiFetch<TUser>("/users/me");
}

// A rename reaches every screen showing the account row at once: More stays
// mounted under Account, and a refetch would show the old name until it lands.
const userSavedListeners = new Set<(user: TUser) => void>();

export function updateUsername(username: string): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { username },
  }).then((user) => {
    for (const listener of userSavedListeners) listener(user);
    return user;
  });
}

/** `useApiQuery` of the account row, which a username save also updates. */
export function useCurrentUser(errorFallback: string, enabled = true) {
  const query = useApiQuery(fetchCurrentUser, errorFallback, enabled);
  const { setData } = query;
  useEffect(() => {
    userSavedListeners.add(setData);
    return () => {
      userSavedListeners.delete(setData);
    };
  }, [setData]);
  return query;
}

/** Before an account exists, so no token: the sign-up form's username check. */
export const isUsernameFree = (username: string): Promise<boolean> =>
  usernameAvailable(config.apiUrl, username, {
    [CLIENT_VERSION_HEADER]: CLIENT_VERSION,
  });

/** A new account sends its chosen username in the same PATCH as its consent. */
export function updateConsent(
  consentVersion: string,
  username?: string,
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { consentVersion, ...(username && { username }) },
  });
}

// Place and trip reads live in the offline mirror (src/sync/useSyncQueries.ts).

/** `data` is null when the inbox is still the response `etag` names. */
export function getNotifications(etag: string | null) {
  return apiFetchIfChanged<TNotification[]>("/notifications", etag);
}

/** Every notification the account has read goes, server-side; unread ones stay. */
export function clearReadNotifications(): Promise<void> {
  return apiFetch<void>("/notifications", { method: "DELETE" });
}

export function getUnreadNotificationCount(): Promise<{ count: number }> {
  return apiFetch<{ count: number }>("/notifications/unread-count");
}

export function markNotificationRead(id: string): Promise<void> {
  return apiFetch<void>(`/notifications/${id}/read`, { method: "PATCH" });
}

export function markAllNotificationsRead(): Promise<void> {
  return apiFetch<void>("/notifications/read-all", { method: "PATCH" });
}

// ── Custom fields (trip logs AND places) ────────────────────────────────────
//
// The DEFINITIONS live in User.uiPreferences (`tripLogCustomFields` /
// `placeCustomFields`), so adding and renaming both go through PATCH /users/me
// with the full list — the API takes the whole array, not a delta. Deleting is
// its own endpoint because it must also strip the orphaned VALUES off every row
// that carried one, which only the server can do transactionally.
//
// Online-only, deliberately: this edits an account-level preference that every
// device and Logjam Web share, so an offline queue would need conflict rules for a
// list the user could also be reordering in a browser. The forms degrade to the
// fields they already know about.
//
// The two entities differ only in a route segment, a prefs key and two response
// key names — all of them here, so no caller re-derives them.

export type CustomFieldEntity = "tripLog" | "place";

const CUSTOM_FIELD_ROUTES = {
  tripLog: {
    segment: "trip-log",
    defsKey: "tripLogCustomFields",
    countKey: "tripLogCount",
    removedKey: "removedFromTripCount",
  },
  place: {
    segment: "place",
    defsKey: "placeCustomFields",
    countKey: "placeCount",
    removedKey: "removedFromPlaceCount",
  },
} as const;

/** Tell the account which language this phone runs in (`uiPreferences.language`), for the messages sent with nobody asking. */
export function recordLanguage(language: Language): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { language },
  });
}

export function updateCustomFieldDefs(
  entity: CustomFieldEntity,
  fields: TripLogCustomFieldDef[],
): Promise<TUser> {
  return apiFetch<TUser>("/users/me", {
    method: "PATCH",
    body: { [CUSTOM_FIELD_ROUTES[entity].defsKey]: fields },
  });
}

/** How many of the user's rows carry a value for this field. */
export async function getCustomFieldImpact(
  entity: CustomFieldEntity,
  key: string,
): Promise<number> {
  const route = CUSTOM_FIELD_ROUTES[entity];
  const result = await apiFetch<Record<string, number>>(
    `/custom-fields/${route.segment}/${encodeURIComponent(key)}/impact`,
  );
  return result[route.countKey] ?? 0;
}

/** Deletes the definition; resolves with how many rows lost a value. */
export async function deleteCustomFieldDef(
  entity: CustomFieldEntity,
  key: string,
): Promise<number> {
  const route = CUSTOM_FIELD_ROUTES[entity];
  const result = await apiFetch<Record<string, number>>(
    `/custom-fields/${route.segment}/${encodeURIComponent(key)}`,
    { method: "DELETE" },
  );
  return result[route.removedKey] ?? 0;
}

/** The user's current defs for one entity, from a fetched user. */
export function customFieldDefsOf(
  user: TUser | null,
  entity: CustomFieldEntity,
): TripLogCustomFieldDef[] {
  return user?.uiPreferences?.[CUSTOM_FIELD_ROUTES[entity].defsKey] ?? [];
}

// ── Generic query hook ────────────────────────────────────────────────────────

export type QueryState<T> = {
  data: T | null;
  setData: (data: T) => void;
  loading: boolean;
  error: string | null;
  refetch: () => void;
};

/**
 * Fetch-on-mount hook with refetch. `fetcher` must be referentially stable
 * (module-level function) — it is deliberately not in the dependency list.
 */
export function useApiQuery<T>(
  fetcher: () => Promise<T>,
  errorFallback: string,
  enabled = true,
): QueryState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  // Each fetch the effect below starts raises loading and clears the last
  // error, in the render that starts it.
  const requestKey = enabled ? fetchCount : null;
  const [startedKey, setStartedKey] = useState<number | null>(null);
  if (requestKey !== startedKey) {
    setStartedKey(requestKey);
    if (requestKey !== null) {
      setLoading(true);
      setError(null);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetcher()
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!cancelled) setError(messageFromError(err, errorFallback));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);

  return { data, setData, loading, error, refetch };
}
