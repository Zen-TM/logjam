// Direct per-item sharing — the vocabulary both clients and the API read.
//
// TWO DIFFERENT PROMISES live in this file, and the words for them are not
// interchangeable:
//
//   SHARE ("Share")        — a live, revocable view of a row the sender still
//                            owns. The recipient sees the sender's copy; the
//                            sender can take it back; the recipient can never
//                            edit it. Routes, LiDAR topos.
//
//   SEND A COPY ("Send a   — a file handed over. Once accepted it is the
//   copy")                   recipient's own, editable, permanent, and NOT
//                            revocable. Imported GPX/KML, recorded tracks.
//
// A UI that words these the same way teaches users that a sent file can be
// taken back, which it cannot. Keep the two verbs distinct everywhere.

import { plural, t } from "./i18n.js";

/**
 * What a `Share` row may point at.
 *
 * Places are absent deliberately: they keep `PlaceShare`, which is
 * load-bearing in sync, notifications and tombstones. Two tables, ONE reader —
 * `api/src/lib/shareAccess.ts` unions them, and nothing else re-derives the
 * decision.
 */
export const SHARABLE_ENTITY_TYPES = [
  // A place is shared through a `PlaceShare` row, not a polymorphic `Share`
  // one, and admitting "place" here would silently widen /shares to a table
  // it cannot write. See BULK_SHARE_ITEM_TYPES below, which is where "place"
  // is admitted and the only caller that fans a mixed list across both tables.
  "route",
  "topoJob",
] as const;

export type SharableEntityType = (typeof SHARABLE_ENTITY_TYPES)[number];

export function isSharableEntityType(
  value: unknown,
): value is SharableEntityType {
  return (
    typeof value === "string" &&
    (SHARABLE_ENTITY_TYPES as readonly string[]).includes(value)
  );
}

/**
 * What a sent file was made from. Drives the recipient's provenance line and
 * nothing else — the bytes are the bytes.
 */
export const FILE_SEND_SOURCE_KINDS = ["import", "track"] as const;
export type FileSendSourceKind = (typeof FILE_SEND_SOURCE_KINDS)[number];

/**
 * WHICH VERB a way the user owns gets, on both clients: a route is a synced
 * row and is Shared, a recording or an import is a file and is sent as a copy.
 * Never both on one kind, and neither on a way shared with the user.
 *
 * The rule only. Whether the verb is offered on a given row also reads the
 * client's own state (Logjam GPS withholds a copy whose bytes are not on the
 * phone), which stays with each client. Parity: Logjam GPS's
 * `assetActions.test.ts` and Logjam Web's `wayActions.test.ts` both check
 * their descriptors against this.
 */
export const WAY_SHARE_VERB = {
  route: "share",
  track: "sendCopy",
  import: "sendCopy",
} as const satisfies Record<"route" | FileSendSourceKind, string>;

/**
 * Per-recipient state of one send.
 *
 * The download gate reads THIS, never the S3 object's existence: one object
 * serves every recipient of a send, so "declined" has to be a property of the
 * recipient rather than of the bytes. Deleting the object when one person
 * declines (or accepts) strands everyone else on the same send.
 */
export const FILE_SEND_STATUSES = ["pending", "accepted", "declined"] as const;
export type FileSendStatus = (typeof FILE_SEND_STATUSES)[number];

/**
 * How long sent bytes live before the S3 lifecycle rule removes them and the
 * reaper sweeps the rows. A week is long enough that a friend who is out of
 * signal for a trip still gets the file, short enough that unclaimed sends do
 * not accumulate against the sender's quota.
 *
 * The S3 lifecycle rule on the prefix is the thing that actually deletes the
 * object; this constant must stay >= that rule's expiry, or a row can outlive
 * its bytes and offer the recipient a download that 404s.
 */
export const FILE_SEND_TTL_DAYS = 7;

/**
 * Cap on a sent file.
 *
 * The invariant is "anything importable is sendable" — the recipient's accept
 * runs the same import the sender's file came through, so a send cap below an
 * import cap creates files a user can hold but not pass on, which is a worse
 * thing to explain than a big upload.
 *
 * Mobile has TWO import ceilings and this is the larger: vector files stop at
 * MAX_IMPORT_FILE_BYTES = 30 MB (imports/vectorImports.ts), GeoPDFs at
 * MAX_GEOPDF_FILE_BYTES = 64 MB (geopdf/importPipeline.ts). Raising either one
 * means raising this.
 */
export const FILE_SEND_MAX_BYTES = 64 * 1024 * 1024;

/** Display filename cap. The one user-supplied string on a send — never logged. */
export const FILE_SEND_FILENAME_MAX_LENGTH = 255;

// ── Bulk share ───────────────────────────────────────────────────────────────
//
// ONE user action — "share these 23 things with these 3 friends" — spanning
// BOTH verbs above. The mechanism is picked per item and never by the user:
// a route gets a Share, a recorded track gets a Send a copy, because that
// is the only thing each kind supports. The UI's job is to say which items
// went which way BEFORE the action runs (the confirm), not to make the user
// choose.

/**
 * What one bulk-share line may point at.
 *
 * `place` is admitted HERE and nowhere else: a place share is a `PlaceShare`
 * row, not a `Share` row (see `SHARABLE_ENTITY_TYPES` above), and the bulk
 * endpoint is the one caller that fans a mixed list across both tables. Keeping
 * the union bulk-only stops "place" leaking into `SHARABLE_ENTITY_TYPES`,
 * where it would silently widen `/shares` to a table it cannot write.
 */
export const BULK_SHARE_ITEM_TYPES = [
  ...SHARABLE_ENTITY_TYPES,
  "place",
] as const;

export type BulkShareItemType = (typeof BULK_SHARE_ITEM_TYPES)[number];

export function isBulkShareItemType(
  value: unknown,
): value is BulkShareItemType {
  return (
    typeof value === "string" &&
    (BULK_SHARE_ITEM_TYPES as readonly string[]).includes(value)
  );
}

export type BulkShareItem = {
  entityType: BulkShareItemType;
  entityId: string;
};

/** The body of `POST /bulk-share`, called LAST in a bulk action. */
export type BulkShareRequest = {
  items: BulkShareItem[];
  recipientIds: string[];
  /** Groups every notification the action creates. One per action. */
  batchId: string;
  /** Copies already sent under this `batchId`, so a copy-only action still
   *  fires its one push. */
  copyCount: number;
};

/**
 * Cap on one bulk-share request.
 *
 * A bound, not a product decision — the same reason `MAX_RECIPIENTS_PER_SEND`
 * exists. With the recipient cap this is 200 x 25 = 5000 share rows per
 * request, which is one `createMany` per table, not 5000 round trips.
 */
export const MAX_BULK_SHARE_ITEMS = 200;

/**
 * What a bulk share DID, in counts and nothing else.
 *
 * Deliberately not per-id: an id-keyed result ("that one wasn't yours") is an
 * existence oracle on ids the caller may have guessed, which is the rule
 * `/shares` already follows by answering 404 rather than 403. The caller
 * supplied the list, so it can label its own rows from the totals.
 */
export type BulkShareResult = {
  /** New share rows written, summed over items x recipients. */
  granted: number;
  /** Pairs that already existed — re-sharing is a no-op, never an error. */
  alreadyShared: number;
  /**
   * Items the sender may not share (not theirs, or gone since the list was
   * built), summed over recipients. Never says WHICH.
   */
  ineligible: number;
};

// ── The per-friend sharing audit ─────────────────────────────────────────────
//
// "What does Bob see, and how do I take it back?" — the question sharing is
// never authored from, because a share is granted per item from that item's own
// sheet. GET /friends/:id/shares answers it from the PERSON's side, in both
// directions, and DELETE /friends/:id/shares is the bulk revoke of the forward
// one.
//
// A ROW IS NOT A PLACE: routes and LiDAR topos live in the `Share`
// table, and an audit screen that only looked at places would show "nothing
// shared" for them. The row carries the same (entityType, entityId) pair the
// bulk share speaks, so the two halves of the feature cannot disagree about
// what a shareable thing is.
//
// WHAT IT STILL DOES NOT SAY: a shared place carries its place-level notes,
// its points, its place-level media and its linked route with it, with no `Share` row of
// their own. Those are not rows here and cannot be revoked individually —
// unsharing the PLACE is what takes them back. Every surface listing these
// rows has to say so, or the user unshares three routes and believes the
// friend is blind. (A place LINKED to a shared place carries nothing: a link
// grants no visibility at all.)

/**
 * One thing one friend can see, in either direction.
 *
 * `name` is nullable because a job may be untitled (a LiDAR topo with no name) — `shareRowTitle` is the one place
 * that decides what an untitled row is called.
 */
export type FriendShareRow = {
  entityType: BulkShareItemType;
  entityId: string;
  name: string | null;
  sharedAt: string;
  /**
   * RECEIVED ROWS ONLY: this row is ALSO visible through a place its owner
   * shared, so dropping its direct share would change nothing — the place arm
   * survives and the next delta pull brings the row straight back.
   *
   * The SERVER answers this, because only the server can. A client deriving it
   * from its own mirror is right only once the mirror has pulled the linked
   * row: on a phone that has not yet synced, the same route would offer a
   * Remove that silently undoes itself.
   */
  alsoViaPlace?: true;
};

export type FriendShares = {
  /** Things I own that this friend can see. Mine to revoke, in bulk or one at a time. */
  sharedWithThem: FriendShareRow[];
  /** Things this friend owns that I can see. Theirs to withdraw; mine to drop. */
  sharedWithYou: FriendShareRow[];
};

/**
 * The kind, lower-case, as it reads mid-sentence — "place", "route", "sharpened area".
 *
 * Feeds `removeShareConfirm`'s `kindLabel` and the row subtitles on both
 * clients, so a kind cannot be worded two ways on two screens. Indexed by
 * `BulkShareItemType` on purpose: a new shareable kind cannot be added without
 * naming it here. A function, so the words follow the language in force when
 * it is called, not at import.
 */
export const shareKindLabel = (kind: BulkShareItemType): string =>
  ({
    place: t`place`,
    route: t`route`,
    topoJob: t`sharpened area`,
  })[kind];

/** What an audit row is called, untitled jobs included. */
export function shareRowTitle(row: FriendShareRow): string {
  return row.name ?? t`Untitled ${shareKindLabel(row.entityType)}`;
}

/**
 * Whether a row someone else shared with me can be COPIED into my own account.
 *
 * THE TWO HALVES OF "SAVE A COPY" ARE DIFFERENT MECHANISMS, and this predicate
 * covers only the first:
 *
 *   ROWS — a place (`POST /places/:id/copy`) and a route
 *          (`POST /routes/:id/copy`) are copied INTO THE ACCOUNT. They sync,
 *          they are the copier's to edit, and they outlive the share.
 *   MAP  — a LiDAR topo is downloaded ONTO THE DEVICE, which is what "things
 *   ARTEFACT  you made sync, maps you downloaded stay on this device" already
 *          says (`mobile/src/saved/savedKeys.ts`). The download is the copy
 *          and it ALREADY outlives the share: the phone's Saved card is built
 *          from its local registry, not from the server's job list, and
 *          `removeSharedEntity` deliberately drops nothing local for it.
 *
 * So jobs are absent here not because a sharee cannot keep one, but because
 * keeping one is not an account copy. Making it one would duplicate multi-GB
 * S3 output against the recipient's 5 GiB quota and mint a `completed` job row
 * that never ran — which the adaptive runtime estimator reads.
 *
 * Takes only the kind, so the option sheets (which hold an entity type, not a
 * `FriendShareRow`) can ask the same question the audit screen asks.
 */
export function isCopyableSharedRow(row: {
  entityType: BulkShareItemType;
}): boolean {
  return row.entityType === "place" || row.entityType === "route";
}

/**
 * The confirm before "save a copy, then stop sharing" — ONE action, two server
 * calls, and the reason it needs its own wording rather than the two it bundles.
 *
 * `copyConfirm` says the copy is yours and survives; `removeShareConfirm` says
 * the owner keeps the original and can share it again. Run back to back, those
 * two promises leave the one question this button actually raises unanswered:
 * WHAT DOES NOT COME WITH THE COPY. After the remove there is no second chance
 * to notice, so the gap has to be named before the tap, not after.
 *
 * `mediaLeftBehind` is that gap. A place copy takes its route; its photos and
 * files come only when the copier asked for them (or their remembered
 * `copyPlaceMedia` did), and on the phone the removal deletes the cached blobs
 * too — so a silent omission here is not "you can ask them again", it is gone
 * from the device in the same tap.
 */
export function copyAndRemoveConfirm(args: {
  /** Lower-case kind as it reads mid-sentence: "place", "route". */
  kindLabel: string;
  itemName: string;
  /** The owner's username, on the surfaces that know it. */
  ownerName?: string | null;
  /**
   * How many place-level media items the copy will NOT bring. Zero — because
   * there are none, or because they are being copied — says nothing.
   */
  mediaLeftBehind?: number;
}): { title: string; body: string } {
  // TWO FORMS OF THE SAME FALLBACK, because it appears in two positions and
  // the generic one is not a proper noun: in sentence-initial position, a
  // lowercase "the owner" reads as a rendering fault. `removeShareConfirm`
  // capitalises its sentence-initial one; this needs both, so it spells both.
  const owner = args.ownerName ?? t`the owner`;
  const Owner = args.ownerName ?? t`The owner`;
  const left = args.mediaLeftBehind ?? 0;
  const leftBehind =
    left === 0
      ? ""
      : plural(
          left,
          "Its # photo or file is NOT copied, and stops being available to you.",
          "Its # photos and files are NOT copied, and stop being available to you.",
        );
  return {
    title: t`Save a copy and remove?`,
    body: [
      t`A copy of “${args.itemName}” is saved to your own ${args.kindLabel}s — yours to edit, and it stays whether or not ${owner} keeps sharing.`,
      leftBehind,
      t`The shared ${args.kindLabel} is then removed from your account, on every device. ${Owner} keeps the original.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// ── Getting rid of something shared WITH you ─────────────────────────────────
//
// The recipient's half of both share tables. `DELETE /places/:id/share/me` and
// `DELETE /shares/:entityType/:entityId/me` have always accepted a recipient
// revoking their own access; what follows is the ONE statement of when a client
// may offer that, and the one wording it offers it with.
//
// Why it is not simply "is this row shared with me": a ROUTE can be visible for
// TWO unrelated reasons (api/src/lib/shareAccess.ts) — a direct `Share` row, or
// its `placeId` pointing at a place shared with the caller. Revoking the
// direct row leaves the place arm standing, so a Remove offered on an
// inherited row would appear to work and bring the row straight back on the
// next pull. What came with a place is removed by removing THAT place, and
// the surfaces say so rather than offering a verb that cannot deliver.

/**
 * Why a row someone else owns is visible to this user — and therefore what, if
 * anything, they can do about it.
 *
 * "direct"     → a share row of their own: Remove is theirs to use.
 * "via-place" → it arrived with a shared place: point at that place.
 * "owned"      → theirs; not a share at all.
 */
export type SharedRowVisibility = "owned" | "direct" | "via-place";

export function sharedRowVisibility(row: {
  /**
   * The server's own word for the caller's relationship to the row. Typed wide
   * because the mobile mirror stores it as a nullable text column (a row synced
   * before the field existed, or one rebuilt offline, carries no role) —
   * anything that is not exactly "shared" is treated as the caller's own, so an
   * unknown role never produces a Remove that the server would refuse.
   */
  syncRole: string | null | undefined;
  /**
   * Places THE CALLER CAN SEE that this row is linked to. Empty — or omitted,
   * for the kinds with no place link at all (topo jobs) — means no
   * inherited arm exists, so a direct share is the whole reason it is here.
   *
   * Both clients already hold this: a route's single `placeId` counts only
   * when that place is in the caller's own place list.
   */
  visibleLinkedPlaceIds?: readonly string[];
}): SharedRowVisibility {
  if (row.syncRole !== "shared") return "owned";
  return (row.visibleLinkedPlaceIds ?? []).length > 0 ? "via-place" : "direct";
}

/**
 * The confirm every surface shows before a recipient removes a share.
 *
 * ONE wording, because six surfaces ask this question and the promise is easy
 * to get wrong in either direction: it is NOT a delete (the owner's row is
 * untouched, so nothing here may say "permanently" or "cannot be undone"), and
 * it is NOT local (the revoke is server-side, so it reaches every device, and
 * neither Logjam Web nor Logjam GPS may be named as the place it happens).
 *
 * The verb is Remove everywhere, never Delete: a recipient tapping Delete on
 * someone else's place has every reason to fear they are destroying the
 * original.
 */
export function removeShareConfirm(args: {
  /** Lower-case kind as it reads mid-sentence: "place", "route", "topo". */
  kindLabel: string;
  itemName: string;
  /** The owner's username, on the surfaces that know it. */
  ownerName?: string | null;
}): { title: string; body: string } {
  return {
    title: t`Remove shared ${args.kindLabel}?`,
    body: removeShareBody(args),
  };
}

/**
 * `removeShareConfirm` for a LiDAR topo that Logjam Web calls a sharpened
 * area. The title is a whole message rather than "sharpened area" in the
 * kind's hole, so a language can decline the phrase as one piece.
 */
export function removeSharedAreaConfirm(args: {
  itemName: string;
  ownerName?: string | null;
}): { title: string; body: string } {
  return {
    title: t`Remove shared sharpened area?`,
    body: removeShareBody(args),
  };
}

function removeShareBody(args: {
  itemName: string;
  ownerName?: string | null;
}): string {
  const owner = args.ownerName ?? t`The owner`;
  return [
    t`“${args.itemName}” is removed from your account, on every device.`,
    t`${owner} keeps the original — ask them to share it again if you want it back.`,
  ].join(" ");
}
