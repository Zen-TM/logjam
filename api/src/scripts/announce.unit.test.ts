import { describe, it, expect, vi } from "vitest";

vi.mock("../services/prisma", () => ({ default: {} }));
vi.mock("../services/push", () => ({ sendPushToUser: vi.fn() }));

import { parseSendFlags, prepareAnnouncement } from "./announce";

describe("prepareAnnouncement", () => {
  it("takes the first line's heading as the title and the rest as the body", () => {
    expect(
      prepareAnnouncement("\n# New maps\n\nThe **NSW** layer is back.\n"),
    ).toEqual({ title: "New maps", body: "The **NSW** layer is back." });
  });

  // Mutation: drop the BOM/CRLF normalisation; the title check then blames a
  // missing title, and \r is stored in the body.
  it.each([
    ["CRLF", "# New maps\r\n\r\nLine one.\r\nLine two.\r\n"],
    ["a BOM", "\uFEFF# New maps\n\nLine one.\nLine two."],
  ])("reads a file with %s", (_, markdown) => {
    expect(prepareAnnouncement(markdown)).toEqual({
      title: "New maps",
      body: "Line one.\nLine two.",
    });
  });

  // Mutation: stop refusing on `dropped`, so a message the clients would
  // degrade gets sent anyway.
  it("refuses a body that uses anything outside the subset", () => {
    expect(
      prepareAnnouncement("# Hi\n\n<b>bold</b> and ![x](https://e.com/a.png)"),
    ).toEqual({ refused: ["raw HTML", "an image"] });
  });

  // Mutation: take the title from anywhere, or accept Markdown in it.
  it.each([
    ["no heading first", "Hello\n\n# Late title"],
    ["a level-2 title", "## Title\n\nbody"],
    ["no body", "# Title\n"],
    ["Markdown in the title", "# The **new** maps\n\nbody"],
    // Mutation: ignore the title's own `dropped`.
    ["raw HTML in the title", "# Hi <b>x</b>\n\nbody"],
  ])("refuses %s", (_, markdown) => {
    expect(prepareAnnouncement(markdown)).toHaveProperty("refused");
  });
});

describe("parseSendFlags", () => {
  it("reads one recipient and the go-ahead, in either order", () => {
    expect(parseSendFlags([])).toEqual({ confirmed: false });
    expect(parseSendFlags(["--yes"])).toEqual({ confirmed: true });
    for (const flags of [
      ["--to", "alice", "--yes"],
      ["--yes", "--to", "alice"],
    ])
      expect(parseSendFlags(flags)).toEqual({
        confirmed: true,
        username: "alice",
      });
  });

  // Mutation: ignore what it does not know instead of returning null, and a
  // reply meant for one person goes to every user.
  it.each([[["--to"]], [["--to", "--yes"]], [["--too", "alice", "--yes"]]])(
    "refuses %j",
    (flags) => {
      expect(parseSendFlags(flags)).toBeNull();
    },
  );
});
