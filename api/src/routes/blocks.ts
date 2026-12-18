// Blocking another user: the in-app system Google Play's user-generated
// content policy asks for, and a privacy boundary of its own. A block ends
// every way the pair can see each other's data (lib/severPair.ts, lib/
// blockPlans.ts) and the gates that create access (friend requests, invite
// links, plan joins, search) refuse the pair while it stands. Unblocking
// removes the block and restores nothing. The map of paths and the test that
// holds each: src/__tests__/blocks.test.ts.
import { Router, Response } from "express";
import { say } from "@logjam/shared";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { getParam } from "../lib/getParam";
import { resolveUser } from "../lib/resolveUser";
import { lockPair } from "../lib/blocks";
import { severPair } from "../lib/severPair";
import { severPlansBetween } from "../lib/blockPlans";
import { logger } from "../lib/logger";

const router = Router();

/** Every notification payload key that names another person. A block deletes
 *  what each of the pair holds that names the other. */
const PERSON_KEYS = [
  "sharedById",
  "sentById",
  "acceptedById",
  "requesterId",
  "invitedById",
  "approvedById",
  "memberId",
];

function noOne(): AppError {
  return new AppError(404, say`Couldn't find that person.`);
}

// ── GET /blocks ───────────────────────────────────────────────
// The people the caller has blocked, newest first. Never who has blocked them.
router.get(
  "/",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const rows = await prisma.userBlock.findMany({
      where: { blockerId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        createdAt: true,
        blocked: { select: { id: true, username: true } },
      },
    });
    res.json(
      rows.map((row) => ({
        ...row.blocked,
        blockedAt: row.createdAt.toISOString(),
      })),
    );
  },
);

// ── POST /blocks ──────────────────────────────────────────────
// Body { userId }. 201 when it is new, 200 when they were already blocked
// (the sever runs again either way, so a share made since is taken back).
router.post(
  "/",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const { userId } = req.body ?? {};
    if (typeof userId !== "string" || userId.length === 0)
      throw malformed("userId is required");
    if (userId === user.id)
      throw new AppError(400, say`You can't block yourself.`);
    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true },
    });
    if (!target) throw noOne();

    const { created, blockedAt, after } = await prisma.$transaction(
      async (tx) => {
        await lockPair(tx, user.id, target.id);
        const existing = await tx.userBlock.findUnique({
          where: {
            blockerId_blockedId: { blockerId: user.id, blockedId: target.id },
          },
        });
        const row =
          existing ??
          (await tx.userBlock.create({
            data: { blockerId: user.id, blockedId: target.id },
          }));
        // Any friendship, whatever its status, and both directions of every
        // share: the same revoke an unfriend runs.
        const friendship = await tx.friendship.findFirst({
          where: {
            OR: [
              { requesterId: user.id, addresseeId: target.id },
              { requesterId: target.id, addresseeId: user.id },
            ],
          },
          select: { id: true, requesterId: true, addresseeId: true },
        });
        await severPair(tx, user.id, target.id, friendship);
        await tx.notification.deleteMany({
          where: {
            OR: [
              ...PERSON_KEYS.map((key) => ({
                userId: user.id,
                payload: { path: [key], equals: target.id },
              })),
              ...PERSON_KEYS.map((key) => ({
                userId: target.id,
                payload: { path: [key], equals: user.id },
              })),
            ],
          },
        });
        // Last: it locks plan rows, so everything above has already taken its.
        const after = await severPlansBetween(tx, user.id, target.id);
        return { created: !existing, blockedAt: row.createdAt, after };
      },
    );
    for (const run of after) await run();

    // Counts only: who blocked whom is not a log line.
    logger.info({ created }, "user_blocked");
    res.status(created ? 201 : 200).json({
      id: target.id,
      username: target.username,
      blockedAt: blockedAt.toISOString(),
    });
  },
);

// ── DELETE /blocks/:userId ────────────────────────────────────
// Unblock: the row goes and nothing else comes back. They are not friends,
// nothing is shared, and a plan they left is still left.
router.delete(
  "/:userId",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const { count } = await prisma.userBlock.deleteMany({
      where: { blockerId: user.id, blockedId: getParam(req.params.userId) },
    });
    if (count === 0) throw noOne();
    res.status(204).send();
  },
);

export default router;
