import { copyViolations } from "@logjam/shared";
import { describe, expect, it } from "vitest";

import {
  signOutConfirm,
  signOutConfirmBody,
  type SignOutCounts,
} from "./signOutConfirm";

const none: SignOutCounts = {
  unsynced: 0,
  unresolved: 0,
  recordings: 0,
  routeDraft: 0,
  regions: 0,
  regionBytes: 0,
  geoPdfs: 0,
  topos: 0,
};

describe("signOutConfirm", () => {
  // Mutation: return null from signOutConfirm when there are no lines.
  it("asks even with nothing to lose, saying sign-in needs a connection", () => {
    const body = signOutConfirmBody(signOutConfirm(none, true));
    expect(body).toMatch(/needs an internet connection\.$/);
    expect(body).not.toMatch(/removes from this phone/);
  });

  it("says what goes and what stays, one line per kind that has something", () => {
    const confirm = signOutConfirm(
      {
        ...none,
        unsynced: 3,
        regions: 2,
        regionBytes: 250 * 1024 ** 2,
        geoPdfs: 1,
        topos: 4,
      },
      false,
    );
    expect(confirm).toEqual({
      title: "Sign out of Logjam GPS?",
      everywhere: false,
      intro: "This removes from this phone:",
      lines: [
        "3 changes not yet synced. These are lost for good.",
        "2 offline maps (250 MB)",
        "1 imported GeoPDF. An imported file can only come back from the original file.",
        "4 sharpened areas",
      ],
      keeps:
        "Your synced places and trips stay in your account. To see them on this phone again, you need to sign in, which needs an internet connection.",
      canSyncFirst: false,
    });
  });

  it("leaves out a kind with nothing in it", () => {
    const confirm = signOutConfirm({ ...none, topos: 1 }, true);
    expect(confirm.lines).toEqual(["1 sharpened area"]);
  });

  it("says a single change is lost in the singular", () => {
    expect(signOutConfirm({ ...none, unsynced: 1 }, false).lines).toEqual([
      "1 change not yet synced. It is lost for good.",
    ]);
  });

  it("offers Sync first only with unsynced changes and a connection", () => {
    expect(signOutConfirm({ ...none, unsynced: 2 }, true).canSyncFirst).toBe(
      true,
    );
    expect(signOutConfirm({ ...none, unsynced: 2 }, false).canSyncFirst).toBe(
      false,
    );
    // Regions are not synced work: syncing cannot save them.
    expect(signOutConfirm({ ...none, regions: 1 }, true).canSyncFirst).toBe(
      false,
    );
  });

  // Mutation: drop the note from signOutConfirmBody.
  it("asks about the other sessions even with nothing on the phone to lose", () => {
    const confirm = signOutConfirm(none, true, true);
    expect(confirm.title).toBe("Sign out everywhere?");
    expect(signOutConfirmBody(confirm)).toBe(
      [
        "Every other phone and browser signed in to your account is signed out too.",
        "",
        "Your synced places and trips stay in your account. To see them on this phone again, you need to sign in, which needs an internet connection.",
      ].join("\n"),
    );
  });

  it("puts the other sessions first, then what this phone loses, in one confirm", () => {
    const confirm = signOutConfirm({ ...none, topos: 1 }, true, true);
    const body = signOutConfirmBody(confirm).split("\n");
    expect(body[0]).toMatch(/^Every other phone and browser/);
    expect(body).toContain("• 1 sharpened area");
    expect(copyViolations(signOutConfirmBody(confirm))).toEqual([]);
  });

  it("keeps the copy rules and carries no name or coordinate", () => {
    const confirm = signOutConfirm(
      {
        unsynced: 2,
        unresolved: 2,
        recordings: 2,
        routeDraft: 1,
        regions: 2,
        regionBytes: 1024 ** 3,
        geoPdfs: 2,
        topos: 2,
      },
      true,
    );
    const body = signOutConfirmBody(confirm);
    expect(
      [confirm.title, confirm.intro, ...confirm.lines, confirm.keeps].flatMap(
        copyViolations,
      ),
    ).toEqual([]);
    // Counts and a size only: no decimal coordinate, no quoted name.
    expect(body).not.toMatch(/-?\d+\.\d{4,}/);
    expect(body).not.toMatch(/["“”]/);
    expect(body.split("\n")[0]).toBe("This removes from this phone:");
  });
});
