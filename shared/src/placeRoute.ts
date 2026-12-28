import { mediaCategory } from "./media.js";

/**
 * A place's ways: every drawn route linked to it by `placeId`, and the one
 * track file it may hold. Logjam Web and Logjam GPS both read a place through
 * here so neither can say "No routes yet" about one the other shows a route for.
 */
export function placeRoutes<
  R extends { placeId: string | null },
  M extends { mediaType: string },
>(
  placeId: string,
  routes: readonly R[],
  media: readonly M[],
): { routes: R[]; file: M | null } {
  return {
    routes: routes.filter((r) => r.placeId === placeId),
    file: media.find((m) => mediaCategory(m.mediaType) === "track") ?? null,
  };
}
