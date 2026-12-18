// Reporting another user, optionally pointing at one item they shared with the
// reporter: the in-app report Google Play's user-generated content policy asks
// for. Nothing is stored. The report is one email to SUPPORT_EMAIL through the
// API's SMTP sender, carrying ids and usernames, never a place's details
// (lib/reportEmail.ts), and the note never reaches a log
// (lib/logger.ts redacts `req.body.note`; this file logs a count at most).
import { Router, Response } from "express";
import {
  isReportItemType,
  REPORT_NOTE_MAX_CHARS,
  say,
  type ReportItemType,
} from "@logjam/shared";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { reportLimiter } from "../middleware/rateLimit";
import { resolveUser } from "../lib/resolveUser";
import { getEnv } from "../lib/env";
import { logger } from "../lib/logger";
import { reportEmail } from "../lib/reportEmail";
import { requireReportableItem } from "../lib/reportItem";
import { sendEmail } from "../services/email";

const router = Router();

// ── POST /reports ─────────────────────────────────────────────
// Body { userId, item?: { type, id }, note? }. 204 once the email is handed
// to the provider; 503 when it was not, so the user is never told a report
// went that did not.
router.post(
  "/",
  requireAuth,
  reportLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const reporter = await resolveUser(req.user!.sub);
    const { userId, item, note } = req.body ?? {};
    if (typeof userId !== "string" || userId.length === 0)
      throw malformed("userId is required");
    if (note !== undefined && typeof note !== "string")
      throw malformed("note must be text");
    if (note !== undefined && note.length > REPORT_NOTE_MAX_CHARS)
      throw malformed(
        `note is longer than ${REPORT_NOTE_MAX_CHARS} characters`,
        413,
      );
    let reportedItem: { type: ReportItemType; id: string } | null = null;
    if (item !== undefined && item !== null) {
      if (!isReportItemType(item.type) || typeof item.id !== "string")
        throw malformed("item must be a type and an id");
      reportedItem = { type: item.type, id: item.id };
    }
    if (userId === reporter.id)
      throw new AppError(400, say`You can't report yourself.`);

    const reported = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true },
    });
    if (!reported) throw new AppError(404, say`Couldn't find that person.`);
    if (reportedItem)
      await requireReportableItem(reporter.id, reported.id, reportedItem);

    const to = getEnv().SUPPORT_EMAIL;
    const trimmed = typeof note === "string" ? note.trim() : "";
    const sent =
      !!to &&
      (await sendEmail({
        to,
        ...reportEmail({
          reporter: { id: reporter.id, username: reporter.username },
          reported,
          item: reportedItem,
          note: trimmed.length > 0 ? trimmed : null,
          at: new Date(),
        }),
      }));
    if (!sent)
      throw new AppError(
        503,
        say`Couldn't send your report. Try again in a little while.`,
      );
    logger.info({ itemType: reportedItem?.type ?? null }, "report_sent");
    res.status(204).send();
  },
);

export default router;
