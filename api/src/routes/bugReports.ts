// A bug report from a signed-in user. Nothing is stored in Logjam: it becomes
// an issue in a private repository (services/bugReportIssue.ts), or, where
// that is not set up or refuses it, an email to SUPPORT_EMAIL. The text may
// describe a place, so it never reaches a log (lib/logger.ts redacts it; this
// file logs which way it went).
import { Router, Response } from "express";
import {
  BUG_REPORT_MAX_CHARS,
  BUG_REPORT_VERSION_MAX_CHARS,
  say,
} from "@logjam/shared";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import { AppError, malformed } from "../middleware/errorHandler";
import { bugReportLimiter } from "../middleware/rateLimit";
import { bugReportText } from "../lib/bugReportText";
import { getEnv } from "../lib/env";
import { logger } from "../lib/logger";
import { escapeHtml } from "../lib/reportEmail";
import { resolveUser } from "../lib/resolveUser";
import { createBugReportIssue } from "../services/bugReportIssue";
import { sendEmail } from "../services/email";

const router = Router();

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw malformed(`${field} must be text`);
  if (value.length > max)
    throw malformed(`${field} is longer than ${max} characters`, 413);
  return value.trim();
}

// ── POST /bug-reports ─────────────────────────────────────────
// Body is a BugReportRequest. 204 once GitHub or the email provider has it;
// 503 when neither took it.
router.post(
  "/",
  requireAuth,
  bugReportLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const reporter = await resolveUser(req.user!.sub);
    const { surface, what, steps, version } = req.body ?? {};
    if (surface !== "web" && surface !== "gps")
      throw malformed("surface must be web or gps");
    const report = {
      surface,
      what: text(what, "what", BUG_REPORT_MAX_CHARS),
      steps: text(steps ?? "", "steps", BUG_REPORT_MAX_CHARS),
      version: text(version, "version", BUG_REPORT_VERSION_MAX_CHARS),
    } as const;
    if (!report.what) throw malformed("what is required");

    const issue = bugReportText(report, reporter.username);
    let via = "github";
    if (!(await createBugReportIssue(issue))) {
      via = "email";
      const to = getEnv().SUPPORT_EMAIL;
      const sent =
        !!to &&
        (await sendEmail({
          to,
          subject: say`Logjam bug report.`,
          text: issue.body,
          html: `<pre style="white-space:pre-wrap">${escapeHtml(issue.body)}</pre>`,
        }));
      if (!sent)
        throw new AppError(
          503,
          say`Couldn't send your report. Try again in a little while.`,
        );
    }
    logger.info({ surface, via }, "bug_report_sent");
    res.status(204).send();
  },
);

export default router;
