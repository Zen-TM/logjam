// Sharing a thing, and sending a copy of it: Logjam Web's `ShareDialog.tsx` and
// `SendCopyDialog.tsx`, Logjam GPS's `sharing/SharePanel.tsx` (both modes).
//
// A sentence about what a friend can or cannot do is a claim about the API
// (shared/DESIGN.md §12): each promise below is checked against the
// routes that grant it, and it is written once so no screen words it again.
import type { BulkShareItemType } from "../sharing.js";
import type { ScreenContract } from "./types.js";
import { plural, t } from "../i18n.js";

export const SHARE_SHEET = {
  id: "share.sheet",
  question: t`Who can see this?`,
  sections: [
    // What the friends you pick will be able to do.
    { key: "promise" },
    // Shown once there are enough friends to need it.
    { key: "search" },
    { key: "sharedWith" },
    { key: "candidates" },
  ],
  copy: {
    sharedWith: t`Shared with`,
    shareWith: t`Share with`,
    searchFriends: t`Search friends`,
    allHaveAccess: t`All your friends already have access.`,
  },
} as const satisfies ScreenContract;

export const SEND_COPY = {
  id: "share.sendCopy",
  question: t`Who gets a copy?`,
  sections: [{ key: "promise" }, { key: "search" }, { key: "friends" }],
  copy: {
    searchFriends: t`Search friends`,
    promise: t`They'll keep their own copy — you can't take it back.`,
  },
} as const satisfies ScreenContract;

const STOP = t`You can stop sharing anytime.`;

/**
 * What can be shared, as the promise to a friend tells it apart: a
 * sharpened area is a LiDAR job (`topoJob`) that grants other things, and
 * `lidarJob` is either, for a surface that can't tell which.
 */
export type SharePromiseKind = BulkShareItemType | "sharpenedArea" | "lidarJob";

/**
 * What sharing a LiDAR job promises a friend, decided once for both
 * clients: a sharpened area grants other things than an older topo, and a
 * row with no `syncRole` is one a client rebuilt from what it saved, whose
 * kind it can't know (every row the API sends stamps one). contracts.test.ts.
 */
export function lidarJobSharePromise(
  job: { syncRole?: unknown; sharpened?: unknown } | undefined,
): SharePromiseKind {
  if (!job?.syncRole) return "lidarJob";
  return job.sharpened ? "sharpenedArea" : "topoJob";
}

/** Several things at once. A place can be copied or put in a plan and the rest
 *  can't, so a selection holding one promises more. */
export type SelectionPromiseKind = "selection" | "selectionWithPlaces";

export function selectionPromiseKind(
  items: readonly { entityType: BulkShareItemType }[],
): SelectionPromiseKind {
  return items.some((item) => item.entityType === "place")
    ? "selectionWithPlaces"
    : "selection";
}

/** What sharing one thing of this kind lets a friend do. */
export function sharePromise(
  kind: SharePromiseKind | SelectionPromiseKind,
): string {
  switch (kind) {
    case "place":
      return t`Friends you pick can see this place with its notes, photos and points, save a copy, export it, or add it to a trip plan, where everyone in the plan can see it. Your trips stay private. Stopping sharing doesn't remove copies they've already made.`;
    case "route":
      return t`Friends you pick can see this route on their map and export it, but can't change or delete it. ${STOP}`;
    case "topoJob":
      return t`Friends you pick can see this LiDAR map on their map and download or export it. Only you can delete it. ${STOP}`;
    // No surface offers a download or export of the area itself, only of its
    // vegetation layer (contracts.test.ts; the old Export is offered by kind,
    // frontend mapsModel.test.ts).
    case "sharpenedArea":
      return t`Friends you pick get this sharpened area's heights and its vegetation layer if it has one, and see its terrain on Logjam Web's map. Only you can delete it. ${STOP}`;
    // What is true of both kinds, for a row whose kind isn't known.
    case "lidarJob":
      return t`Friends you pick can see this on their map. Only you can delete it. ${STOP}`;
    case "selection":
      return t`Friends you pick can view and export these, but can't change them. ${STOP}`;
    case "selectionWithPlaces":
      return t`Friends you pick can view and export these. They can also save copies of places, or add them to a trip plan, where everyone in the plan can see them. Stopping sharing doesn't remove copies they've already made.`;
  }
}

/**
 * What the run will do, one sentence per verb it uses, each in that verb's own
 * words: a user who believes a sent file can be taken back was misled here. The
 * copy half is LAST because it is the one that cannot be undone, and last is
 * what a person still has in mind when they press the button.
 */
export function bulkSharePromises(
  /** The run's two halves; only their lengths are read. */
  plan: { shares: readonly unknown[]; copies: readonly unknown[] },
): { text: string; forKeeps: boolean }[] {
  const lines: { text: string; forKeeps: boolean }[] = [];
  if (plan.shares.length > 0) {
    lines.push({
      text: plural(
        plan.shares.length,
        "# item will be shared — they can view and export, and you can stop sharing whenever you like.",
        "# items will be shared — they can view and export, and you can stop sharing whenever you like.",
      ),
      forKeeps: false,
    });
  }
  if (plan.copies.length > 0) {
    lines.push({
      text: plural(
        plan.copies.length,
        "# item will be sent as a copy — those become theirs to keep, and you can't take them back.",
        "# items will be sent as a copy — those become theirs to keep, and you can't take them back.",
      ),
      forKeeps: true,
    });
  }
  return lines;
}

/**
 * The other sentences that say who can see something. Both clients read them
 * from here, and `shareSentences.test.ts` in each fails on a client that types
 * one of its own.
 */
export const SHARE_SENTENCES = {
  notesHint: t`Visible to friends you share the place with. Per-trip notes stay private.`,
  linkedRoutes: t`Friends you share a place with can see its linked routes.`,
  linkedFile: t`The file is linked to the place, so friends you share the place with can see it. It stays in Saved, and unlinking it later leaves it there.`,
} as const;

/**
 * What a way shared with you is to you, and what stops it showing. `via` is
 * null for a way shared on its own, `{ place: name }` for one that came with a
 * place, and `{ place: null }` for one whose place the reader cannot name. Each
 * is a whole message, so no fragment of one sits in a hole of another.
 */
export function sharedWayNote(via: { place: string | null } | null): string {
  if (!via) return t`Shared with you — you can see it, but not change it.`;
  if (via.place === null)
    return t`Shared with you as part of a place — you can see it, but not change it. Removing that place is what stops it showing here.`;
  return t`Shared with you as part of ${via.place} — you can see it, but not change it. Removing that place is what stops it showing here.`;
}

/** The count's unit on a friend's sharing screen. */
export function friendSeesUnit(count: number): string {
  return count === 1 ? t`item they can see` : t`items they can see`;
}

/** A friend picker with nobody to pick, and the way out of it. */
export function noFriendsMessage(purpose: "share" | "copy"): {
  title: string;
  body: string;
} {
  return {
    title: t`No friends yet`,
    body:
      purpose === "share"
        ? t`Sharing is between friends. Add one in Friends, then come back.`
        : t`Copies go to friends. Add one in Friends, then come back.`,
  };
}

export function noFriendsMatch(query: string): string {
  return t`No friends match “${query.trim()}”.`;
}

/** The send button: one copy, or how many. */
export function sendCopyLabel(count: number): string {
  return count > 1 ? t`Send ${count} copies` : t`Send a copy`;
}
