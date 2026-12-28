// What Logjam Web's "Add a way" dialog decides, away from the DOM. Logjam
// GPS's `places/placeRoutes.ts` is the same over its own mirror; the words are
// `ADD_WAY`'s.
import {
  addPlaceRoutes,
  ApiError,
  attachableRoutes,
  fileRoutes,
  parseVectorImport,
} from "@logjam/shared";
import { createRoute, deleteRoute, type TRoute } from "../../placeUtils";

/** The user's own routes the panel offers (`attachableRoutes` decides which). */
export function ownAttachableRoutes(
  routes: readonly TRoute[],
  currentUserId: string | null,
  placeId: string,
  query: string,
): TRoute[] {
  return attachableRoutes(
    routes.filter((route) => route.ownerId === currentUserId),
    placeId,
    query,
  );
}

/**
 * Make a place's routes from a file's text: one per track, all or none, the
 * file itself going nowhere near the place (shared `placeRoute.ts`). `target`
 * is asked only once there is something to write, so a place still being added
 * is made at the first route. Resolves to how many were added.
 */
export async function addFileRoutes({
  fileName,
  text,
  name,
  held,
  target,
  onCreated,
}: {
  fileName: string;
  text: string;
  /** What the file goes by: a single track's route takes it. */
  name: string;
  /** How many routes the place already holds. */
  held: number;
  target: () => Promise<string>;
  onCreated?: (routeId: string) => void;
}): Promise<number> {
  const drafts = fileRoutes(parseVectorImport(fileName, text), name);
  await addPlaceRoutes({
    drafts,
    held,
    create: async (draft) => {
      const route = await createRoute({ ...draft, placeId: await target() });
      onCreated?.(route.id);
      return route;
    },
    remove: (route) => deleteRoute(route.id),
  });
  return drafts.length;
}

/** The place a drawing is added to; an edit never links. */
export function drawTarget(
  editingRouteId: string | null,
  drawPlaceId: string | null,
): string | null {
  return editingRouteId ? null : drawPlaceId;
}

/** Where leaving the Route tool goes: back to the plan or the place it was
 *  armed from, to the way being edited, or to the list a new route came from. */
export function drawExitPanel({
  drawPlanId,
  drawPlaceId,
  editingRouteId,
  selectedWayId,
}: {
  drawPlanId: string | null;
  drawPlaceId: string | null;
  editingRouteId: string | null;
  selectedWayId: string | null;
}): "plan-detail" | "place-detail" | "way-detail" | "ways" {
  if (drawPlanId) return "plan-detail";
  if (drawPlaceId) return "place-detail";
  return editingRouteId && selectedWayId === editingRouteId
    ? "way-detail"
    : "ways";
}

/** A place that was deleted, or unshared from the user, while the pen was out. */
export function placeIsGone(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 403);
}
