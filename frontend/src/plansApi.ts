// The /plans calls Logjam Web makes, and the list and plan hooks. Shapes
// and limits are `@logjam/shared`'s `tripPlans.ts`; nothing here re-lists them.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./errors/ApiError";
import {
  planDocumentKind,
  stripPhotoMetadata,
  TRIP_PLAN_PAGE,
  TRIP_PLANS_LIST,
  type TripPlanAnswerPut,
  type TripPlanAnswerView,
  type TripPlanCreate,
  type TripPlanFormCreate,
  type TripPlanFormPatch,
  type TripPlanFormView,
  type TripPlanInvitedPreview,
  type TripPlanLeaderForm,
  type TripPlanItem,
  type TripPlanItemAdd,
  type TripPlanItemKind,
  type TripPlanFilePatch,
  type TripPlanPlacePatch,
  type TripPlanRoutePatch,
  type TripPlanInviteView,
  type TripPlanLinkPreview,
  type TripPlanMemberStatus,
  type TripPlanMemberView,
  type TripPlanRedeemResult,
  type TripPlanRole,
  type TripPlanPatch,
  type TripPlanSectionCreate,
  type TripPlanSectionPatch,
  type TripPlanSectionView,
  type TripPlanSummary,
  type TripPlanView,
} from "@logjam/shared";
import { apiFetch, putToPresignedUrl } from "./placeUtils";
import { messageFromError } from "./errors/messageFromError";

const plan = (id: string) => `/plans/${encodeURIComponent(id)}`;

export const getPlans = () =>
  apiFetch<{ plans: TripPlanSummary[] }>("/plans").then((body) => body.plans);
export const getPlan = (id: string) => apiFetch<TripPlanView>(plan(id));
export const createPlan = (body: TripPlanCreate) =>
  apiFetch<TripPlanView>("/plans", { method: "POST", body });
export const patchPlan = (id: string, body: TripPlanPatch) =>
  apiFetch<TripPlanView>(plan(id), { method: "PATCH", body });
export const archivePlan = (id: string, archived: boolean) =>
  apiFetch<TripPlanSummary>(`${plan(id)}/archive`, {
    method: "POST",
    body: { archived },
  });
export const deletePlan = (id: string) =>
  apiFetch<void>(plan(id), { method: "DELETE" });
/** Leave, decline an invite or withdraw a request: one call, by status. */
export const leavePlan = (id: string, deleteAdded = false) =>
  apiFetch<void>(
    `${plan(id)}/members/me${deleteAdded ? "?deleteAdded=true" : ""}`,
    { method: "DELETE" },
  );

export const createSection = (planId: string, body: TripPlanSectionCreate) =>
  apiFetch<TripPlanSectionView>(`${plan(planId)}/sections`, {
    method: "POST",
    body,
  });
export const patchSection = (
  planId: string,
  sectionId: string,
  body: TripPlanSectionPatch,
) =>
  apiFetch<TripPlanSectionView>(
    `${plan(planId)}/sections/${encodeURIComponent(sectionId)}`,
    { method: "PATCH", body },
  );
export const reorderSections = (planId: string, ids: string[]) =>
  apiFetch<{ sections: TripPlanSectionView[] }>(
    `${plan(planId)}/sections/order`,
    { method: "PUT", body: { ids } },
  );
export const deleteSection = (planId: string, sectionId: string) =>
  apiFetch<void>(`${plan(planId)}/sections/${encodeURIComponent(sectionId)}`, {
    method: "DELETE",
  });

const form = (planId: string, formId: string) =>
  `${plan(planId)}/forms/${encodeURIComponent(formId)}`;

export const createForm = (planId: string, body: TripPlanFormCreate) =>
  apiFetch<TripPlanFormView>(`${plan(planId)}/forms`, { method: "POST", body });
/** Forms of the plans the caller leads, other than `except`, to copy. */
export const getLeaderForms = (except: string) =>
  apiFetch<{ forms: TripPlanLeaderForm[] }>(
    `/plans/leader-forms?except=${encodeURIComponent(except)}`,
  ).then((body) => body.forms);
export const patchForm = (
  planId: string,
  formId: string,
  body: TripPlanFormPatch,
) =>
  apiFetch<TripPlanFormView>(form(planId, formId), { method: "PATCH", body });
export const deleteForm = (planId: string, formId: string) =>
  apiFetch<void>(form(planId, formId), { method: "DELETE" });
export const putAnswer = (
  planId: string,
  formId: string,
  body: TripPlanAnswerPut,
) =>
  apiFetch<TripPlanAnswerView>(`${form(planId, formId)}/answers/me`, {
    method: "PUT",
    body,
  });

const member = (planId: string, userId: string) =>
  `${plan(planId)}/members/${encodeURIComponent(userId)}`;

export const inviteMember = (
  planId: string,
  username: string,
  role: TripPlanRole,
) =>
  apiFetch<TripPlanMemberView>(`${plan(planId)}/members`, {
    method: "POST",
    body: { username, role },
  });
export const setMemberRole = (
  planId: string,
  userId: string,
  role: TripPlanRole,
) =>
  apiFetch<TripPlanMemberView>(member(planId, userId), {
    method: "PATCH",
    body: { role },
  });
export const approveMember = (planId: string, userId: string) =>
  apiFetch<TripPlanMemberView>(`${member(planId, userId)}/approve`, {
    method: "POST",
  });
/** Remove someone, turn down a request or cancel an invite: one call, told
 *  the status the leader saw, so it acts on no one who has since moved on
 *  (a 409 then). */
export const removeMember = (
  planId: string,
  userId: string,
  status: TripPlanMemberStatus,
  deleteFiles = false,
) =>
  apiFetch<void>(
    `${member(planId, userId)}?status=${status}${deleteFiles ? "&deleteFiles=true" : ""}`,
    { method: "DELETE" },
  );

export const createInviteLink = (planId: string) =>
  apiFetch<{ token: string; expiresAt: string }>(`${plan(planId)}/invites`, {
    method: "POST",
  });
export const getInviteLinks = (planId: string) =>
  apiFetch<{ invites: TripPlanInviteView[] }>(`${plan(planId)}/invites`).then(
    (body) => body.invites,
  );
export const revokeInviteLink = (planId: string, inviteId: string) =>
  apiFetch<void>(`${plan(planId)}/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
  });
export const getInvitedPreview = (planId: string) =>
  apiFetch<TripPlanInvitedPreview>(`${plan(planId)}/preview`);
export const joinPlan = (planId: string) =>
  apiFetch<TripPlanView>(`${plan(planId)}/join`, { method: "POST", body: {} });
/** The token travels only in a POST body: a URL ends up in logs. */
export const previewInviteLink = (token: string) =>
  apiFetch<TripPlanLinkPreview>("/plan-invites/preview", {
    method: "POST",
    body: { token },
  });
export const redeemInviteLink = (token: string) =>
  apiFetch<TripPlanRedeemResult>("/plan-invites/redeem", {
    method: "POST",
    body: { token },
  });

/** Add one of the caller's own things. */
export const addPlanItem = (planId: string, body: TripPlanItemAdd) =>
  apiFetch<{
    item: TripPlanItem;
    mediaCopied?: number;
    mediaSkipped?: number;
    mediaOutOfSpace?: true;
  }>(`${plan(planId)}/items`, { method: "POST", body });
/**
 * A file straight into the plan, a way's import or a photo or PDF: presign,
 * PUT, confirm, as the account's own upload does. `meta` is sent to both, as it
 * is there. A photo loses its embedded metadata first, coordinates included;
 * one that can't be read is refused. Guard:
 * placeUtils.photoMetadata.test.ts.
 */
export async function uploadPlanFile(
  planId: string,
  params: {
    file: File;
    mediaType: string;
    /** A way's name and stats; a photo or PDF goes by its file name. */
    displayName?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<TripPlanItem> {
  const file =
    planDocumentKind(params.mediaType) === "photo"
      ? new Blob([
          stripPhotoMetadata(new Uint8Array(await params.file.arrayBuffer())),
        ])
      : params.file;
  const meta = {
    filename: params.file.name,
    mediaType: params.mediaType,
    displayName: params.displayName,
    metadata: params.metadata,
  };
  const base = `${plan(planId)}/items/media`;
  const presigned = await apiFetch<{
    mediaId: string;
    displayUploadUrl: string;
  }>(`${base}/presign`, {
    method: "POST",
    body: { ...meta, sizeBytes: file.size },
  });
  await putToPresignedUrl(presigned.displayUploadUrl, file, params.mediaType);
  const { item } = await apiFetch<{ item: TripPlanItem }>(
    `${base}/${presigned.mediaId}/confirm`,
    { method: "POST", body: meta },
  );
  return item;
}

const item = (planId: string, kind: TripPlanItemKind, itemId: string) =>
  `${plan(planId)}/items/${kind}/${encodeURIComponent(itemId)}`;
/** Save a copy to the caller's own account; the body is the kind's copy shape. */
export const savePlanItem = (
  planId: string,
  kind: TripPlanItemKind,
  itemId: string,
) =>
  // The copy, as the kind's own copy route answers.
  apiFetch<{ id: string; mediaSkipped?: number; mediaOutOfSpace?: true }>(
    `${item(planId, kind, itemId)}/save`,
    // A plan's copy always brings the photos.
    { method: "POST", body: { copyMedia: true } },
  );
export const patchPlanItem = (
  planId: string,
  kind: TripPlanItemKind,
  itemId: string,
  body: TripPlanPlacePatch | TripPlanRoutePatch | TripPlanFilePatch,
) =>
  apiFetch<TripPlanItem>(item(planId, kind, itemId), { method: "PATCH", body });
export const deletePlanItem = (
  planId: string,
  kind: TripPlanItemKind,
  itemId: string,
) => apiFetch<void>(item(planId, kind, itemId), { method: "DELETE" });

/** GET /plans: the cheap list, for the Plans page and the nav badge. */
export function usePlans(enabled: boolean) {
  const [plans, setPlans] = useState<TripPlanSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    // Guards a stale in-flight response landing after a newer one.
    let cancelled = false;
    getPlans()
      .then((data) => {
        if (cancelled) return;
        setPlans(data);
        setError(null);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, TRIP_PLANS_LIST.copy.loadFailed));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchCount]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);
  return { plans, loaded, error, refetch };
}

/** One of a plan's rows as a write answered it. */
type SavedPlanRow = TripPlanItem | TripPlanSectionView | TripPlanFormView;

/** What a plan's page asks of a re-read; `usePlan`'s `refetch`. */
export type RefetchPlan = (options?: {
  quiet?: boolean;
  /** The plan a write answered with, shown before the read is back. */
  saved?: TripPlanView;
  /** The same for a write to one row, laid over the plan as it is by then. */
  savedRow?: SavedPlanRow;
}) => void;

export function withSavedRow(
  plan: TripPlanView,
  saved: SavedPlanRow,
): TripPlanView {
  const put = <T extends { id: string }>(rows: T[]) =>
    rows.map((row) => (row.id === saved.id ? (saved as unknown as T) : row));
  return {
    ...plan,
    sections: put(plan.sections),
    forms: put(plan.forms),
    places: put(plan.places),
    routes: put(plan.routes),
    files: put(plan.files),
  };
}

/**
 * GET /plans/:id: the full fetch the plan's page renders from. A first load
 * that fails is `error` (the page shows it in place); a later one that fails
 * while a view is shown goes to `onBackgroundError` (a toast), unless the
 * refetch was asked `quiet`: after a write whose own failure was just said.
 */
export function usePlan(
  id: string | null,
  onBackgroundError?: (message: string) => void,
) {
  const [view, setView] = useState<TripPlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The first load found no such plan for this caller: a retry cannot help.
  const [gone, setGone] = useState(false);
  const [request, setRequest] = useState({ count: 0, quiet: false });
  // Everything here is one plan's: another id, or the same one opened again
  // after none, starts from nothing. Guard: plansApi.test.tsx.
  const [current, setCurrent] = useState(id);
  if (current !== id) {
    setCurrent(id);
    setView(null);
    setError(null);
    setGone(false);
    setRequest({ count: 0, quiet: false });
  }
  const report = useRef(onBackgroundError);
  // Which plan a view has loaded for: a failure before then is the page's.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    report.current = onBackgroundError;
  });
  useEffect(() => {
    loaded.current = null;
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getPlan(id)
      .then((data) => {
        if (cancelled) return;
        loaded.current = id;
        setView(data);
        setError(null);
        setGone(false);
      })
      .catch((err) => {
        console.error(err);
        if (cancelled) return;
        const message = messageFromError(err, TRIP_PLAN_PAGE.copy.loadFailed);
        if (loaded.current !== id) {
          setError(message);
          setGone(err instanceof ApiError && err.status === 404);
        } else if (!request.quiet) report.current?.(message);
      });
    return () => {
      cancelled = true;
    };
  }, [id, request]);

  const refetch = useCallback<RefetchPlan>((options) => {
    const { saved, savedRow } = options ?? {};
    if (saved) setView(saved);
    if (savedRow) setView((was) => was && withSavedRow(was, savedRow));
    setRequest((was) => ({
      count: was.count + 1,
      quiet: options?.quiet ?? false,
    }));
  }, []);
  // Another plan's view or error is never shown while this one loads.
  return {
    view: view?.id === id ? view : null,
    error,
    gone,
    refetch,
    setView,
  };
}
