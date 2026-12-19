// "These user ids are my accepted friends" — the recipient guard every
// fan-out verb runs before it hands anything over.
//
// The rule it enforces is one of the privacy constraints (root AGENTS.md:
// sharing is explicit, between authenticated users who have agreed to be
// friends), so it must not exist twice and drift.
//
// A non-friend in the list fails the WHOLE request rather than being silently
// dropped: a partial fan-out the user was never told about is worse than an
// error, and worse still for bulk, where "23 items to 3 friends" quietly
// becoming "23 items to 2 friends" is invisible on the sender's screen.
//
// PRIVACY: the failure is 403 for both an unknown user id and an existing
// non-friend, and the friendship is checked BEFORE any user-row lookup, so the
// status cannot distinguish "no such user" from "not your friend".
import type { Prisma } from "@prisma/client";
import { type UserSentence } from "@logjam/shared";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { lockPair } from "./blocks";

type Db = Prisma.TransactionClient | typeof prisma;

/** The ids among `ids` that are `senderId`'s accepted friends. */
async function acceptedFriendIds(
  db: Db,
  senderId: string,
  ids: string[],
): Promise<Set<string>> {
  const friendships = await db.friendship.findMany({
    where: {
      status: "accepted",
      OR: [
        { requesterId: senderId, addresseeId: { in: ids } },
        { requesterId: { in: ids }, addresseeId: senderId },
      ],
    },
    select: { requesterId: true, addresseeId: true },
  });
  return new Set(
    friendships.map((row) =>
      row.requesterId === senderId ? row.addresseeId : row.requesterId,
    ),
  );
}

/**
 * The check every create of a share or a file send runs inside its own
 * transaction, before the insert: lock each pair (in id order, so two sends
 * at once cannot deadlock), then read the friendship again. A block commits
 * its sever under the same lock (lib/blocks.ts `lockPair`), so a block that
 * lands between the route's first read and this insert is seen here, and one
 * that lands after waits for this transaction and then takes the row back.
 * Guard: lib/friendRecipients.unit.test.ts.
 */
export async function holdFriends(
  tx: Prisma.TransactionClient,
  senderId: string,
  ids: string[],
  refusal: UserSentence,
): Promise<void> {
  for (const id of [...ids].sort()) await lockPair(tx, senderId, id);
  const friends = await acceptedFriendIds(tx, senderId, ids);
  if (ids.some((id) => !friends.has(id))) throw new AppError(403, refusal);
}

/**
 * Validate a recipient id list. Returns the ids, deduped, order not preserved
 * beyond first-seen (a `Set` round-trip).
 *
 * `maxRecipients` is the caller's own bound — a send and a bulk share cap for
 * different reasons and neither number belongs to this file.
 */
export async function parseFriendRecipientIds({
  senderId,
  value,
  maxRecipients,
  tooManyMessage,
  selfMessage,
  notFriendsMessage,
}: {
  senderId: string;
  value: unknown;
  maxRecipients: number;
  tooManyMessage: UserSentence;
  selfMessage: UserSentence;
  notFriendsMessage: UserSentence;
}): Promise<string[]> {
  if (!Array.isArray(value) || value.length === 0) {
    throw malformed("recipientIds is required");
  }
  if (value.length > maxRecipients) {
    throw new AppError(400, tooManyMessage);
  }
  const ids = [...new Set(value)];
  if (
    !ids.every((id): id is string => typeof id === "string" && id.length > 0)
  ) {
    throw malformed("recipientIds must be user ids");
  }
  if (ids.includes(senderId)) {
    throw new AppError(400, selfMessage);
  }

  const friendIds = await acceptedFriendIds(prisma, senderId, ids);
  if (ids.some((id) => !friendIds.has(id))) {
    throw new AppError(403, notFriendsMessage);
  }
  return ids;
}
