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

/** What the report is about, under the title: nothing for the person alone. */
export function reportAbout(
  username: string,
  about: ReportItemType | null,
): string {
  switch (about) {
    case "place":
      return t`About a place ${username} shared with you.`;
    case "route":
      return t`About a route ${username} shared with you.`;
    case "topoJob":
      return t`About a LiDAR map ${username} shared with you.`;
    case "plan":
      return t`About a plan you and ${username} are in.`;
    case "photo":
      return t`About a photo ${username} shared with you.`;
    case null:
      return t`About ${username}.`;
  }
}

/** What a report does and does not tell the person reported. */
export function reportPrivacyNote(username: string): string {
  return t`${username} isn't told who reported them. Reports are read by a person, not acted on automatically.`;
}

/** Blocking ends sharing both ways and cannot be quietly undone. */
export function blockConfirm(username: string): ConfirmCopy {
  return {
    confirmTitle: t`Block ${username}?`,
    confirmBody: t`You stop being friends, and everything you share with each other stops being shared, both ways. ${username} can't find you or send you a friend request, and isn't told. You can unblock them in Settings, but sharing does not come back.`,
    confirmLabel: t`Block`,
    tone: "destructive",
    icon: "block",
  };
}

export function blockedMessage(username: string): string {
  return t`${username} is blocked.`;
}

export const BLOCK = {
  failed: t`Couldn't block this person.`,
} as const;

/** The list under Privacy and security. */
export const BLOCKED_PEOPLE = {
  title: t`Blocked people`,
  hint: t`They can't find you or send you a friend request.`,
  empty: t`You haven't blocked anyone.`,
  unblock: t`Unblock`,
  loadFailed: t`Couldn't load the people you've blocked.`,
  unblockFailed: t`Couldn't unblock this person.`,
} as const;

export function unblockedMessage(username: string): string {
  return t`${username} is unblocked. Nothing they shared comes back.`;
}
