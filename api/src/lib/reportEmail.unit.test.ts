import { describe, expect, it } from "vitest";
import { reportEmail } from "./reportEmail";

// The inbox holds ids, usernames, the kind of item and the reporter's own
// words, and nothing about a place: the maintainer looks that up under
// docs/DATA-ACCESS-POLICY.md.
//
// Mutation that turns it red: add a field to ReportEmailFields and print it
// (a place's name, say): the exact-lines test names the extra line. Drop
// escapeHtml from the html body and the escaping test goes red.
const fields = {
  reporter: { id: "r-1", username: "alice" },
  reported: { id: "u-2", username: "bob" },
  item: { type: "place" as const, id: "p-9" },
  note: "rude <b>name</b> & more",
  at: new Date("2026-12-18T01:02:03.000Z"),
};

describe("reportEmail", () => {
  it("carries exactly the reporter, the reported, the item, the time and the note", () => {
    expect(reportEmail(fields).text.split("\n")).toEqual([
      "Reporter: alice (r-1)",
      "Reported: bob (u-2)",
      "Item: place p-9",
      "Sent: 2026-12-18T01:02:03.000Z",
      "Note: rude <b>name</b> & more",
    ]);
  });

  it("leaves out the item and the note when there are none", () => {
    expect(
      reportEmail({ ...fields, item: null, note: null }).text.split("\n"),
    ).toEqual([
      "Reporter: alice (r-1)",
      "Reported: bob (u-2)",
      "Sent: 2026-12-18T01:02:03.000Z",
    ]);
  });

  it("escapes the note in the html body", () => {
    const { html } = reportEmail(fields);
    expect(html).toContain("rude &lt;b&gt;name&lt;/b&gt; &amp; more");
    expect(html).not.toContain("<b>name</b>");
  });

  it("keeps a username from ending the subject line", () => {
    const { subject } = reportEmail({
      ...fields,
      reported: { id: "u-2", username: "bob\r\nBcc: x@example.com" },
    });
    expect(subject).not.toMatch(/[\r\n]/);
  });
});
