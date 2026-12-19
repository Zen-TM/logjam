// A block's reach into plans. A plan is a space its members share, so two
// people who have blocked each other cannot both be in one. For each plan both
// have a row in, in the block's transaction (the plan row's lock, like every
// plan write):
//   - both active: the blocker's own leadership decides. A leader removes the
//     blocked person; anyone else leaves, since they cannot remove a leader.
//     Another leader always remains: the one who stays is a leader, or the
//     plan already had a leader who is neither.
//   - one active, one not yet (invited, asking): the pending row goes.
//   - neither active (invited or asking, both): both rows stay; nothing is
//     shared until one joins, and `refuseBlockedJoiner` refuses that join
//     while the other is in.
// What the one who goes added stays in the plan, as for any leave. The person
// removed is told as a leader's removal tells them (`plan_access_ended`,
// "removed"), which does not name a block.
// Guard: src/__tests__/blocks.test.ts ("plans").
import type { Prisma } from "@prisma/client";
import { AppError } from "../middleware/errorHandler";
import { say } from "@logjam/shared";
import { blockedWithAny } from "./blocks";
import { touchPlan } from "./planAccess";
import { memberGone } from "./planItems";
import { activeMemberIds, dropMembership, notifyPlan } from "./planMembership";

type Db = Prisma.TransactionClient;

/** Throws the 404 a missing request gets when `userId` has a block with anyone
 *  already active in the plan, so a block holds against a link, an invite or
 *  an approval that arrives after it. */
export async function refuseBlockedJoiner(
  tx: Db,
  planId: string,
  userId: string,
  refusal: AppError = new AppError(404, say`Couldn't find that plan.`),
): Promise<void> {
  const members = await activeMemberIds(tx, planId, [userId]);
  if (await blockedWithAny(tx, userId, members)) throw refusal;
}

/** Returns the work to run after the transaction commits. */
export async function severPlansBetween(
  tx: Db,
  blockerId: string,
  blockedId: string,
): Promise<Array<() => void | Promise<void>>> {
  const rows = await tx.tripPlanMember.findMany({
    where: { userId: { in: [blockerId, blockedId] } },
    select: { planId: true, userId: true },
  });
  const count = new Map<string, number>();
  for (const row of rows)
    count.set(row.planId, (count.get(row.planId) ?? 0) + 1);
  const after: Array<() => void | Promise<void>> = [];
  // Plan rows lock in id order, so two blocks at once cannot deadlock.
  for (const [planId, n] of [...count].sort(([a], [b]) => a.localeCompare(b))) {
    if (n !== 2) continue;
    await touchPlan(tx, planId);
    const members = await tx.tripPlanMember.findMany({
      where: { planId, userId: { in: [blockerId, blockedId] } },
      select: { userId: true, status: true, role: true },
    });
    const blocker = members.find((m) => m.userId === blockerId);
    const blocked = members.find((m) => m.userId === blockedId);
    if (!blocker || !blocked) continue;
    const plan = await tx.tripPlan.findUniqueOrThrow({
      where: { id: planId },
      select: { name: true },
    });
    let goes: { userId: string; status: string } | null = null;
    let removedBy: string | null = null;
    if (blocker.status === "active" && blocked.status === "active") {
      goes = blocker.role === "leader" ? blocked : blocker;
      removedBy = blocker.role === "leader" ? blockerId : null;
    } else if (blocker.status === "active") goes = blocked;
    else if (blocked.status === "active") goes = blocker;
    if (!goes) continue;
    if (goes.status === "active")
      after.push(
        await memberGone(tx, {
          planId,
          memberId: goes.userId,
          removedBy,
          deleteAdded: false,
          deleteFiles: false,
        }),
      );
    await dropMembership(tx, planId, goes.userId);
    if (goes.userId === blockedId && goes.status === "active")
      after.push(
        await notifyPlan(tx, [blockedId], {
          type: "plan_access_ended",
          payload: { planId, reason: "removed", planName: plan.name },
        }),
      );
  }
  return after;
}
