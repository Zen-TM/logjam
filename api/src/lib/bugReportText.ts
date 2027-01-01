// The issue a bug report becomes. The part above PUBLISH_MARKER is for the
// maintainer only; infra/bug-reports/publish.yml copies what is below it to
// the public repository. Pure, so the exact text is a unit test
// (bugReportText.unit.test.ts). Always in English, whatever the reporter's
// language: the maintainer reads it, under the headings of the public form
// (.github/ISSUE_TEMPLATE/bug.yml).
import type { BugReportRequest } from "@logjam/shared";

export const PUBLISH_MARKER = "=== Published from here down ===";

const SURFACES: Record<BugReportRequest["surface"], string> = {
  web: "Logjam Web",
  gps: "Logjam GPS",
};

const HEADINGS = {
  reporter: "Reporter",
  where: "Where",
  what: "What happened, and what you expected",
  steps: "Steps to reproduce",
  version: "Version",
};

const TITLE_CHARS = 60;

/** The reporter's text as a code block: drawn exactly as typed, so an HTML
 *  comment can't hide a line from the review, and no @name notifies anyone. */
function verbatim(text: string): string {
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}text\n${text}\n${fence}`;
}

export function bugReportText(
  report: BugReportRequest,
  username: string,
): { title: string; body: string } {
  const summary = report.what.replace(/\s+/g, " ").trim();
  // By character, not by UTF-16 unit, which could cut an emoji in half.
  const characters = [...summary];
  const start =
    characters.length > TITLE_CHARS
      ? `${characters.slice(0, TITLE_CHARS).join("")}…`
      : summary;
  const title = `bug: ${start}`;
  return {
    title,
    body: [
      `${HEADINGS.reporter}: ${username}`,
      PUBLISH_MARKER,
      `### ${HEADINGS.where}\n\n${SURFACES[report.surface]}`,
      `### ${HEADINGS.what}\n\n${verbatim(report.what)}`,
      ...(report.steps
        ? [`### ${HEADINGS.steps}\n\n${verbatim(report.steps)}`]
        : []),
      `### ${HEADINGS.version}\n\n${verbatim(report.version)}`,
    ].join("\n\n"),
  };
}
