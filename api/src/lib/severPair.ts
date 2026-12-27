// Everything one user can see of another through a friendship, taken back in
// both directions, in the caller's transaction. DELETE /friends/:id (unfriend)
// and POST /blocks run it, so "no live access is left" has one definition.
//
// Place shares go by raw DELETE ... RETURNING so each one that is revoked gets
// its tombstones and its recipient's place_shared purge, and a share made
// between a separate read and the delete gets neither. Every other share type
// is `revokeAllSharesBetween` (lib/shareAccess.ts). Guards:
// src/__tests__/friends.test.ts (unfriend), src/__tests__/blocks.test.ts.
import type { Prisma } from "@prisma/client";
import { placeIdOfMedia } from "./mediaLink";
import { revokeAllSharesBetween } from "./shareAccess";
import {
  friendshipDeleteTombstones,
  shareRevokeTombstones,
  writeTombstones,
} from "./syncTombstones";

type Friendship = { id: string; requesterId: string; addresseeId: string };

export async function severPair(
  tx: Prisma.TransactionClient,
  userId: string,
  otherId: string,
  /** The pair's friendship row, of any status, or null when they have none. */
  friendship: Friendship | null,
): Promise<void> {
  const revokedShares = await tx.$queryRaw<
    {
      id: string;
      placeId: string;
      sharedById: string;
      sharedWithId: string;
    }[]
  >`DELETE FROM place_shares
     WHERE (shared_by_id = ${userId} AND shared_with_id = ${otherId})
        OR (shared_by_id = ${otherId} AND shared_with_id = ${userId})
    RETURNING id, place_id AS "placeId", shared_by_id AS "sharedById",
              shared_with_id AS "sharedWithId"`;

  // Place-level media ids of every place whose share is being revoked: each
  // sharee's mirror must forget the place AND its media (sync tombstone
  // fan-out, written in the same transaction below).
  const revokedPlaceIds = revokedShares.map((s) => s.placeId);
  const revokedPlaceMedia =
    revokedPlaceIds.length > 0
      ? await tx.media.findMany({
          where: { linkedType: "place", linkedId: { in: revokedPlaceIds } },
          select: { id: true, linkedType: true, linkedId: true },
        })
      : [];
  const mediaIdsByPlace = new Map<string, string[]>();
  for (const m of revokedPlaceMedia) {
    const placeId = placeIdOfMedia(m);
    if (placeId === null) continue;
    const list = mediaIdsByPlace.get(placeId) ?? [];
    list.push(m.id);
    mediaIdsByPlace.set(placeId, list);
  }
  // A linked route rides with the shared place record, so it goes too.
  const revokedRoutes =
    revokedPlaceIds.length > 0
      ? await tx.route.findMany({
          where: { placeId: { in: revokedPlaceIds } },
          select: { id: true, placeId: true },
        })
      : [];
  const routeIdByPlace = new Map(
    revokedRoutes.map((route) => [route.placeId!, route.id]),
  );
  await writeTombstones(tx, [
    ...(friendship
      ? friendshipDeleteTombstones({
          friendshipId: friendship.id,
          userIds: [friendship.requesterId, friendship.addresseeId],
        })
      : []),
    ...revokedShares.flatMap((s) =>
      shareRevokeTombstones({
        placeOwnerId: s.sharedById,
        shareeId: s.sharedWithId,
        shareId: s.id,
        placeId: s.placeId,
        placeMediaIds: mediaIdsByPlace.get(s.placeId) ?? [],
        routeId: routeIdByPlace.get(s.placeId) ?? null,
      }),
    ),
  ]);
  // Every OTHER share type between the two: direct per-item Shares (route,
  // topo job) in both directions, plus file sends the recipient has not taken
  // yet.
  await revokeAllSharesBetween(tx, userId, otherId);
  for (const s of revokedShares) {
    await tx.notification.deleteMany({
      where: {
        userId: s.sharedWithId,
        type: "place_shared",
        payload: { path: ["placeId"], equals: s.placeId },
      },
    });
  }
  if (!friendship) return;
  // The friend_request / friend_request_accepted notifications that referenced
  // this friendship, on either party's side.
  await tx.notification.deleteMany({
    where: {
      userId: { in: [friendship.requesterId, friendship.addresseeId] },
      type: { in: ["friend_request", "friend_request_accepted"] },
      payload: { path: ["friendshipId"], equals: friendship.id },
    },
  });
  await tx.friendship.delete({ where: { id: friendship.id } });
}
