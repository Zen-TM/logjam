// Report a bug in the clients asks what the public form asks, so a report
// copied to a public issue reads like one filed there.
//
// Mutation that turns it red: reword a label in BUG_REPORT or in bug.yml.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BUG_REPORT } from "./contracts/safety.js";

it("asks the public bug form's questions", () => {
  const form = readFileSync(
    join(import.meta.dirname, "../../.github/ISSUE_TEMPLATE/bug.yml"),
    "utf8",
  );
  const labels = [...form.matchAll(/^ {6}label: (.+)$/gm)].map((m) => m[1]);
  expect(labels).toEqual([
    "Where",
    BUG_REPORT.whatLabel,
    BUG_REPORT.stepsLabel,
    "Version",
    "Privacy",
  ]);
});
