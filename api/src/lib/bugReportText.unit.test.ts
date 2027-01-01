import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bugReportText, PUBLISH_MARKER } from "./bugReportText";

const report = {
  surface: "gps",
  what: "The map went blank.\nIt should not.",
  steps: "Open the map",
  version: "Logjam GPS 0.1.1",
} as const;

describe("bugReportText", () => {
  // Mutation: move the Reporter line below PUBLISH_MARKER, and publishing an
  // issue names who sent it.
  it("keeps the reporter above the published part", () => {
    const { title, body } = bugReportText(report, "alice");
    const [kept, published] = body.split(PUBLISH_MARKER);
    expect(kept).toContain("alice");
    expect(published).not.toContain("alice");
    expect(title).not.toContain("alice");
    for (const part of [
      "Logjam GPS",
      "It should not.",
      "Open the map",
      "0.1.1",
    ])
      expect(published).toContain(part);
  });

  it("titles it with the start of the report, on one line", () => {
    expect(bugReportText(report, "alice").title).toBe(
      "bug: The map went blank. It should not.",
    );
    expect(
      bugReportText({ ...report, what: "x".repeat(90) }, "alice").title,
    ).toBe(`bug: ${"x".repeat(60)}…`);
  });

  it("leaves out steps nobody gave", () => {
    expect(bugReportText({ ...report, steps: "" }, "alice").body).not.toContain(
      "Steps",
    );
  });

  // Mutation: reword a heading or a surface here without bug.yml.
  it("uses the public form's own headings", () => {
    const form = readFileSync(
      join(__dirname, "../../../.github/ISSUE_TEMPLATE/bug.yml"),
      "utf8",
    );
    const { body } = bugReportText(report, "alice");
    const headings = [...body.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    expect(headings).toHaveLength(4);
    for (const heading of headings)
      expect(form).toContain(`label: ${heading}\n`);
    for (const surface of ["web", "gps"] as const) {
      const text = bugReportText({ ...report, surface }, "alice").body;
      const name = /### Where\n\n(.+)/.exec(text)![1];
      expect(form).toContain(`- ${name}\n`);
    }
  });

  // Mutation: use a fixed ``` fence. The text then ends its own code block and
  // the comment after it is hidden from whoever reviews the issue.
  it("fences text that holds a fence of its own", () => {
    const what = "```\n<!-- hidden -->\n```";
    expect(bugReportText({ ...report, what }, "alice").body).toContain(
      `\`\`\`\`text\n${what}\n\`\`\`\``,
    );
  });

  // Mutation: reword PUBLISH_MARKER without the workflow.
  it("writes the marker the publish workflow cuts at", () => {
    expect(
      readFileSync(
        join(__dirname, "../../../infra/bug-reports/publish.yml"),
        "utf8",
      ),
    ).toContain(`MARKER: "${PUBLISH_MARKER}"`);
  });
});
