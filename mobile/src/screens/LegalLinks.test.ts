// A guest sends our API nothing (ADR 0007), so Report a bug opens an email for
// one and the form only for a linked account. Read as text: there is no
// renderer here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Mutation: drop `&& hasForm` from the condition.
it("opens the bug form only for a linked account", () => {
  const source = readFileSync(join(__dirname, "LegalLinks.tsx"), "utf8");
  expect(source).toContain(
    'if (id === "reportBug" && hasForm) setReporting(true);',
  );
  expect(source).toContain('capabilityStatus("bugReport", accountState');
  expect(source).toContain("reportBug: BUG_REPORT_MAILTO");
  expect(source.match(/setReporting\(true\)/g)).toHaveLength(1);
});
