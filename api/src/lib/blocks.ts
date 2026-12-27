// A block is one row in `user_blocks`, and either direction counts: between a
// pair where one has blocked the other there is no friendship, no share and no
// new request, and every refusal reads as "no such user" (or the one friend
// request refusal) so it never names the block. POST /blocks is the write
// (routes/blocks.ts); this file is the one read, so each place that creates
// access between two users asks the same question. Guard:
// src/__tests__/blocks.test.ts, which names the gate each test turns red.
import type { Prisma } from "@prisma/client";

type Db = Prisma.TransactionClient;

/** Whether `userId` and any of `otherIds` have blocked each other, either
 *  way. A block is answered as if there were no one there. */
export async function blockedWithAny(
  db: Db,
  userId: string,
  otherIds: string[],
): Promise<boolean> {
  if (otherIds.length === 0) return false;
  // Two reads, not one OR: the planner answers the OR with a whole scan of
  // the pair index, where each half has an index of its own. Guard:
  // src/__tests__/queryPlans.test.ts (GET /plans/:id/preview).
  const byUser = await db.userBlock.count({
    where: { blockerId: userId, blockedId: { in: otherIds } },
  });
  if (byUser > 0) return true;
  const ofUser = await db.userBlock.count({
    where: { blockerId: { in: otherIds }, blockedId: userId },
  });
  return ofUser > 0;
}

/**
 * Serialise writes about one pair of users for the rest of the transaction.
 * A block and a friend request (or an invite link's redeem) race otherwise:
 * the request inserts its friendship before the block's insert is visible, and
 * the pair ends friends and blocked. Take it first, then read the block.
 */
export async function lockPair(db: Db, a: string, b: string): Promise<void> {
  const key = [a, b].sort().join(":");
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** The ids `userId` has blocked and the ids that have blocked `userId`: both
 *  are hidden from the user's search. */
export async function blockedIdsEitherWay(
  db: Db,
  userId: string,
): Promise<string[]> {
  const rows = await db.userBlock.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true },
  });
  return rows.map((row) =>
    row.blockerId === userId ? row.blockedId : row.blockerId,
  );
}

/**
 * The check a write that creates or accepts a friendship runs inside its
 * transaction: lock the pair, then throw `refusal` if either has blocked the
 * other. Taking the lock first is what makes a block that commits a moment
 * later find the friendship, and a friendship that follows find the block.
 */
export async function refuseIfBlocked(
  tx: Db,
  a: string,
  b: string,
  refusal: Error,
): Promise<void> {
  await lockPair(tx, a, b);
  if (await blockedWithAny(tx, a, [b])) throw refusal;
}
