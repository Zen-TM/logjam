// Reporting and blocking another person, on both clients: a friend's or a
// request's menu, a place shared with you, and the list of who you have
// blocked under Privacy and security. The wire shapes and limits are
// `../reports.ts`; what the API does is api/src/routes/blocks.ts and
// reports.ts. Google Play's user-generated content policy asks for both
// inside the app.
import { t } from "../i18n.js";
import type { ReportItemType } from "../reports.js";
import type { ConfirmCopy } from "./confirm.js";

export const REPORT = {
  title: t`Report a problem`,
  noteLabel: t`What happened? (optional)`,
  notePlaceholder: t`Tell us what is wrong.`,
  send: t`Send report`,
  thanks: t`Thanks, we'll look into it.`,
  failed: t`Couldn't send your report.`,
  noteTooLong: t`That note is too long.`,
} as const;

/** Report a bug, for a signed-in user (POST /bug-reports). The question labels
 *  are the ones the public form asks, `.github/ISSUE_TEMPLATE/bug.yml`. Guard:
 *  bugReportForm.test.ts. */
export const BUG_REPORT = {
  title: t`Report a bug`,
  intro: t`This goes to the maintainer privately, on GitHub. It may be published as a public issue, after anything that identifies you or a place is taken out.`,
  whatLabel: t`What happened, and what you expected`,
  stepsLabel: t`Steps to reproduce`,
  stepsPlaceholder: t`Open a trip, then choose Edit`,
  whatMissing: t`Say what happened.`,
  send: t`Send report`,
  thanks: t`Thanks, your report was sent.`,
  failed: t`Couldn't send your report.`,
} as const;

/** What the form adds to the report by itself. */
export function bugReportSends(version: string): string {
  return t`Sent with it: your username and ${version}.`;
}

/** Where a name is not known (a place's owner on Logjam GPS, which mirrors an
 *  id and no username), the copy says "this person". Never starts a sentence. */
const whoever = (username: string | null) => username ?? t`this person`;

/** What the report is about, under the title: nothing for the person alone. */
export function reportAbout(
  username: string | null,
  about: ReportItemType | null,
): string {
  const who = whoever(username);
  switch (about) {
    case "place":
      return t`About a place ${who} shared with you.`;
    case "route":
      return t`About a route ${who} shared with you.`;
    case "topoJob":
      return t`About a LiDAR map ${who} shared with you.`;
    case "plan":
      return t`About a plan you and ${who} are in.`;
    case "photo":
      return t`About a photo ${who} shared with you.`;
    case null:
      return t`About ${who}.`;
  }
}

/** What a report does and does not tell the person reported. */
export const REPORT_PRIVACY_NOTE = t`They aren't told who reported them. A person reads each report; nothing acts on it automatically.`;

/** Blocking ends sharing both ways and cannot be quietly undone. */
export function blockConfirm(username: string | null): ConfirmCopy {
  const who = whoever(username);
  return {
    confirmTitle: t`Block ${who}?`,
    confirmBody: t`Any friendship or friend request between you ends, and everything you share with each other stops being shared, both ways. If you're both in a trip plan, one of you leaves it: them if you lead it, otherwise you. What that person added stays. They can't find you or send you a friend request, and aren't told. You can unblock ${who} in Settings, but sharing does not come back.`,
    confirmLabel: t`Block`,
    tone: "destructive",
    icon: "block",
  };
}

export function blockedMessage(username: string | null): string {
  return username ? t`${username} is blocked.` : t`Blocked.`;
}

export const BLOCK = {
  failed: t`Couldn't block this person.`,
} as const;

/** The list under Privacy and security. */
export const BLOCKED_PEOPLE = {
  title: t`Blocked people`,
  empty: t`You haven't blocked anyone.`,
  unblock: t`Unblock`,
  loadFailed: t`Couldn't load the people you've blocked.`,
  unblockFailed: t`Couldn't unblock this person.`,
} as const;

export function unblockedMessage(username: string): string {
  return t`${username} is unblocked. Nothing they shared comes back.`;
}
