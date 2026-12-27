import { describe, expect, it } from "vitest";

import { placeVerbs } from "./placeVerbs.js";
import { friendVerb } from "./friends.js";
import { blockConfirm, blockedMessage, reportAbout } from "./safety.js";

// Google Play's user-generated content policy: a person can report and block
// another from where they meet them. Both clients draw from these.
describe("report and block verbs", () => {
  // Mutation: set `for: "friend"` on report or block in FRIEND_VERBS, and a
  // request (the likeliest place to need them) loses both.
  it("are on a friend's row and on a request's", () => {
    for (const id of ["report", "block"] as const)
      expect(friendVerb(id).for).toBe("both");
  });

  // Mutation: mark them `for: "both"` in PLACE_VERBS, and an owner is offered
  // Block the owner on their own place.
  it("are offered on a place shared with you and never on your own", () => {
    for (const platform of ["web", "gps"] as const) {
      const ids = (owned: boolean) =>
        placeVerbs(platform, "page", owned).map((verb) => verb.id);
      expect(ids(false)).toEqual(
        expect.arrayContaining(["report", "blockOwner"]),
      );
      expect(ids(true)).not.toContain("report");
      expect(ids(true)).not.toContain("blockOwner");
    }
  });
});

describe("the copy where no name is known", () => {
  // Logjam GPS mirrors a place's owner as an id. Mutation: drop the fallback in
  // `whoever`, and the confirm reads "Block null?".
  it("says this person, never starting a sentence with the name", () => {
    const copy = blockConfirm(null);
    expect(copy.confirmTitle).toBe("Block this person?");
    expect(copy.confirmBody).not.toMatch(/null|undefined/);
    expect(copy.confirmBody).toContain("unblock this person");
    // Mutation: drop the trip plan sentence from the body in `blockConfirm`.
    expect(copy.confirmBody).toContain("If you're both in a trip plan");
    expect(reportAbout(null, "place")).toBe(
      "About a place this person shared with you.",
    );
    expect(blockedMessage(null)).toBe("Blocked.");
    expect(blockedMessage("bob")).toBe("bob is blocked.");
  });
});
