// The email a report becomes: ids, usernames, what kind of item, the reporter's
// note and when. Never a place's name, coordinates, tags or field values: the
// maintainer looks those up under docs/DATA-ACCESS-POLICY.md, so a report
// inbox holds nothing a user did not choose to write. Pure, so the exact
// fields are a unit test (reportEmail.unit.test.ts).
import { quote, say, type ReportItemType } from "@logjam/shared";

export type ReportEmailFields = {
  reporter: { id: string; username: string };
  reported: { id: string; username: string };
  item: { type: ReportItemType; id: string } | null;
  note: string | null;
  at: Date;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// A username is a handle someone typed. Strip anything that could end a header
// line, and cap it, so a subject cannot be made to say something else.
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, " ").slice(0, 40);
}

export function reportEmail(fields: ReportEmailFields): {
  subject: string;
  text: string;
  html: string;
} {
  // A line with nothing to say is left out, not filled in with a word.
  const lines: [string, string][] = [
    ["Reporter", `${fields.reporter.username} (${fields.reporter.id})`],
    ["Reported", `${fields.reported.username} (${fields.reported.id})`],
    ...(fields.item
      ? [["Item", `${fields.item.type} ${fields.item.id}`] as [string, string]]
      : []),
    ["Sent", fields.at.toISOString()],
    ...(fields.note ? [["Note", fields.note] as [string, string]] : []),
  ];
  return {
    subject: say`Logjam report about ${quote(headerSafe(fields.reported.username))}.`,
    text: lines.map(([label, value]) => `${label}: ${value}`).join("\n"),
    html: lines
      .map(
        ([label, value]) =>
          `<p><strong>${label}:</strong> <span style="white-space:pre-wrap">${escapeHtml(value)}</span></p>`,
      )
      .join(""),
  };
}
