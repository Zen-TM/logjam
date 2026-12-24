// The words of the sign-out confirmation, from what this phone holds that is
// not in the account (`wipedStores.ts` says what that can be).
//
// One confirm that says what goes and what stays, and counts it
// (`shared/DESIGN.md` §9). A line appears only for a kind that has something
// in it. It asks even with no lines: the synced copy leaves the phone too, and
// only a sign-in, which needs a connection, brings it back.
//
// PRIVACY: counts and a total size, never a name, a coordinate or a bounding
// box: an alert is the screen most likely to be screenshotted.
import {
  formatBytes,
  plural,
  SIGN_OUT_EVERYWHERE_NOTE,
  t,
} from "@logjam/shared";

import type { Loss } from "./wipedStores";

/**
 * What a screen calls to sign out. `accountDeleted` is the one case that does
 * not ask: the account is gone, so nothing is waiting to sync and "your places
 * stay in your account" would be untrue.
 */
export type SignOutHandler = (options?: {
  accountDeleted?: boolean;
  /** Also end the account's sessions on every other phone and browser. */
  everywhere?: boolean;
}) => void;

/** What the wipe would take, by kind. A zero is a kind with nothing in it. */
export type SignOutCounts = Record<Loss, number> & {
  /** What the saved map regions take on disk. */
  regionBytes: number;
};

export type SignOutConfirm = {
  title: string;
  /** Introduces the lines. */
  intro: string;
  lines: string[];
  /** What stays. */
  keeps: string;
  /** Also ends the account's other sessions. */
  everywhere: boolean;
  /** Offer "Sync first": there is unsynced work and the phone can reach Logjam. */
  canSyncFirst: boolean;
};

const LOST = (count: number) =>
  count === 1 ? t`It is lost for good.` : t`These are lost for good.`;

/**
 * Each kind's line, for its count. In the order they are shown: what cannot be
 * got back at all, then what can only come back from a file, then what can be
 * downloaded again.
 */
const LINES: { loss: Loss; text: (n: number, c: SignOutCounts) => string }[] = [
  {
    loss: "unsynced",
    text: (n) =>
      [
        plural(n, "# change not yet synced.", "# changes not yet synced."),
        LOST(n),
      ].join(" "),
  },
  {
    loss: "unresolved",
    text: (n) =>
      [
        plural(
          n,
          "# edit left to resolve in Sync issues.",
          "# edits left to resolve in Sync issues.",
        ),
        LOST(n),
      ].join(" "),
  },
  {
    loss: "recordings",
    text: (n) =>
      [
        plural(
          n,
          "# recorded track not yet backed up.",
          "# recorded tracks not yet backed up.",
        ),
        LOST(n),
      ].join(" "),
  },
  {
    loss: "routeDraft",
    text: () => t`A route you were drawing. It is lost for good.`,
  },
  {
    loss: "regions",
    text: (n, c) =>
      plural(
        n,
        "# offline map ({0})",
        "# offline maps ({0})",
        formatBytes(c.regionBytes),
      ),
  },
  {
    loss: "geoPdfs",
    text: (n) =>
      [
        plural(n, "# imported GeoPDF.", "# imported GeoPDFs."),
        t`An imported file can only come back from the original file.`,
      ].join(" "),
  },
  {
    loss: "topos",
    text: (n) => plural(n, "# sharpened area", "# sharpened areas"),
  },
];

/**
 * The confirmation for these counts. `online` is whether Logjam can be reached
 * right now.
 */
export function signOutConfirm(
  counts: SignOutCounts,
  online: boolean,
  everywhere = false,
): SignOutConfirm {
  const lines = LINES.filter(({ loss }) => counts[loss] > 0).map(
    ({ text, loss }) => text(counts[loss], counts),
  );
  return {
    title: everywhere ? t`Sign out everywhere?` : t`Sign out of Logjam GPS?`,
    everywhere,
    intro: t`This removes from this phone:`,
    lines,
    keeps: t`Your synced places and trips stay in your account. To see them on this phone again, you need to sign in, which needs an internet connection.`,
    canSyncFirst: online && counts.unsynced > 0,
  };
}

/** The confirmation as one alert body. */
export function signOutConfirmBody(confirm: SignOutConfirm): string {
  const loss =
    confirm.lines.length === 0
      ? []
      : [confirm.intro, ...confirm.lines.map((line) => `• ${line}`), ""];
  return [
    ...(confirm.everywhere ? [SIGN_OUT_EVERYWHERE_NOTE, ""] : []),
    ...loss,
    confirm.keeps,
  ].join("\n");
}
