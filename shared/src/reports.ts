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

/** One row of GET /blocks, and the answer to POST /blocks. */
export type BlockedUser = {
  id: string;
  username: string;
  blockedAt: string;
};
