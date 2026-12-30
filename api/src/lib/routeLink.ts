// Route ↔ place linking: the one rule in the routes feature that isn't a
// straight copy of the waypoint CRUD shape. A place holds several routes, up to
// MAX_ROUTES_PER_PLACE, and linking one never moves another off.
//
// The visibility consequence is the part that is easy to miss: a linked route
// is visible to everyone the place is shared with (it follows place-level
// MEDIA, not the owner-private waypoint rule). So an unlink silently REVOKES
// sharee visibility with no delete anywhere, and must emit tombstones for the
// route exactly as a delete would. PATCH /routes/:id and the sync push handler
// both call this.

import { Prisma } from "@prisma/client";
import { say, parseRouteAnchors, MAX_ROUTES_PER_PLACE } from "@logjam/shared";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { writeTombstones, routeUnlinkTombstones } from "./syncTombstones";

/**
 * Anchor indices for a validated point list, or SQL NULL.
 *
 * Lives here rather than in the route handler so both write paths —
 * PATCH /routes/:id and the sync push op — apply the same anchor rules
 * consistently without dropping vertices.
 *
 * validateRoutePayload has already rejected a malformed list, so this only
 * re-parses for the normalised numbers. Null means "no record", which is a
 * legitimate state (routes drawn before snapping existed) rather than a
 * failure, and the client reads it as every point being the user's own.
 *
 * DbNull, not JsonNull: "no anchor record" is the absence of a value, so it
 * belongs in the column as SQL NULL rather than the JSON literal `null`.
 * Postgres distinguishes the two and only the former reads back as null.
 */
export function parseAnchorsOrNull(
  value: unknown,
  pointCount: number,
): number[] | typeof Prisma.DbNull {
  const parsed = parseRouteAnchors(value, pointCount);
  const anchors = "error" in parsed ? null : parsed.anchors;
  return anchors ?? Prisma.DbNull;
}

/** Sharee user ids for a place — who loses sight of a route unlinked from it. */
export async function placeShareeIds(
  tx: Prisma.TransactionClient,
  placeId: string,
): Promise<string[]> {
  const shares = await tx.placeShare.findMany({
    where: { placeId },
    select: { sharedWithId: true },
  });
  return shares.map((share) => share.sharedWithId);
}

/**
 * Apply a placeId change for `routeId` inside `tx`, writing the tombstones the
 * visibility change requires.
 *
 * `placeId === null` unlinks. The caller must already have verified that the
 * route is owned by the caller and that the place (when non-null) is too —
 * resolving a place association is an owner-scoped lookup that belongs in the
 * route layer (resolveRoutePlaceId below), not here.
 */
export async function applyRoutePlaceLink(
  tx: Prisma.TransactionClient,
  args: {
    routeId: string;
    placeId: string | null;
    /** Current placeId of the route being moved, to detect a no-op. */
    currentPlaceId: string | null;
  },
): Promise<void> {
  const { routeId, placeId, currentPlaceId } = args;

  if (placeId === currentPlaceId) return;

  if (placeId !== null) {
    // ponytail: count then write, so two writes at the same instant can leave
    // one over the cap; lock the place row if that ever matters.
    const held = await tx.route.count({ where: { placeId } });
    if (held >= MAX_ROUTES_PER_PLACE) {
      throw new AppError(
        409,
        say`A place can have up to ${MAX_ROUTES_PER_PLACE} routes. Take one off first.`,
      );
    }
  }

  // Leaving a place: its sharees lose this route.
  if (currentPlaceId !== null) {
    const shareeIds = await placeShareeIds(tx, currentPlaceId);
    await writeTombstones(tx, routeUnlinkTombstones({ routeId, shareeIds }));
  }

  await tx.route.update({ where: { id: routeId }, data: { placeId } });
}

/**
 * Resolve an optional placeId association: must be a place OWNED by the
 * caller. The owner-scoped lookup makes a foreign id indistinguishable from a
 * nonexistent one (no existence oracle), mirroring resolvePlaceAssociation in
 * routes/waypoints.ts.
 *
 * undefined → undefined (PATCH: leave unchanged); null → null (clears).
 */
export async function resolveRoutePlaceId(
  userId: string,
  placeId: unknown,
): Promise<string | null | undefined> {
  if (placeId === undefined) return undefined;
  if (placeId === null) return null;
  if (typeof placeId !== "string") {
    throw malformed("placeId must be a string or null");
  }
  const owned = await prisma.place.count({
    where: { id: placeId, ownerId: userId },
  });
  if (owned !== 1) throw new AppError(400, say`Couldn't find that place.`);
  return placeId;
}
