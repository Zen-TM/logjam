// Reporting and blocking another user (POST /reports, POST /blocks). The wire
// shapes and limits both clients and the API read.

/** What a report may point at: one thing the reported person shared with the
 *  reporter, or a plan they are both in. The API refuses anything the reporter
 *  cannot see, with the 404 a missing id gets. */
export const REPORT_ITEM_TYPES = [
  "place",
  "route",
  "topoJob",
  "plan",
  "photo",
] as const;
export type ReportItemType = (typeof REPORT_ITEM_TYPES)[number];

export function isReportItemType(value: unknown): value is ReportItemType {
  return (
    typeof value === "string" &&
    (REPORT_ITEM_TYPES as readonly string[]).includes(value)
  );
}

/** The longest note a report takes, in characters. */
export const REPORT_NOTE_MAX_CHARS = 1000;

export type ReportRequest = {
  /** The person being reported. */
  userId: string;
  /** One thing they shared with the reporter, when the report is about it. */
  item?: { type: ReportItemType; id: string };
  note?: string;
};

/** The longest answer to each question of a bug report, in characters. */
export const BUG_REPORT_MAX_CHARS = 4000;
/** The longest version string one carries: a browser's user agent. */
export const BUG_REPORT_VERSION_MAX_CHARS = 400;

/** POST /bug-reports: the fields of .github/ISSUE_TEMPLATE/bug.yml. */
export type BugReportRequest = {
  surface: "web" | "gps";
  /** What happened, and what the reporter expected. */
  what: string;
  steps?: string;
  /** Filled in by the client: the browser, or the installed Logjam GPS. */
  version: string;
};

/** One row of GET /blocks, and the answer to POST /blocks. */
export type BlockedUser = {
  id: string;
  username: string;
  blockedAt: string;
};
