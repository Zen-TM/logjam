// WHICH VERB EACH SELECTED ROW GETS, and the sentence that tells the user so
// before anything is shared or sent.
//
// A multi-select can hold a waypoint (shareable — live and revocable), a
// recorded track (copyable only — a file, gone for good once taken), a region
// download (neither), and a route someone shared WITH the user (theirs to look
// at, not to pass on). The mechanism is never the user's choice — it is the
// only thing each kind supports — so the whole job here is to sort the
// selection and then SAY what the sort came to, in the confirm, before the
// action runs. A user who thought all 23 were revocable has been misled by this
// screen, which is the same failure the single-item panel's two promise banners
// exist to prevent (see SharePanel.tsx's header).
//
// Both clients share a selection with this: Logjam GPS's Saved and Places
// screens, and Logjam Web's Ways page. What differs is how one file is sent,
// which each passes to `runBulkShare`.
//
// PRIVACY: item titles are user text and routinely name places. The
// sentences before a run count rows and never list them; a file's name reaches
// only the progress line and the report. Nothing in this module logs.
import { messageFromError } from "./apiErrors.js";
import { plural, t } from "./i18n.js";
import type {
  BulkShareItem,
  BulkShareItemType,
  BulkShareResult,
} from "./sharing.js";

/** What a screen hands in: one selected row, stripped to what decides its verb. */
export type BulkShareCandidate = {
  /** The row's stable key, so a caller can match a result back to its card. */
  key: string;
  /**
   * Someone else owns it. Checked BEFORE the two verbs rather than inferred
   * from their absence: a LiDAR topo shared with you is a file on this handset
   * and keeps its `sendCopy`, so absence alone would have offered to pass on
   * someone else's map — the same asymmetry `AssetActions.sharedWithYou`
   * guards.
   */
  sharedWithYou?: true;
  /** A live, revocable grant — see `AssetActions.share`. */
  share?: { entityType: BulkShareItemType; entityId: string };
  /** A file handed over for keeps, by the name the user knows it by. A client
   *  adds what it needs to send one. */
  sendCopy?: { filename: string };
};

export type BulkShareSkipReason =
  | "shared-with-you"
  | "not-shareable"
  /**
   * The account does not hold it yet — its `create` op is still in the outbox,
   * so there is no server row to grant anyone access to. Temporary, unlike the
   * other two, and it clears itself the moment the queue drains.
   */
  | "not-uploaded";

export type BulkSharePlan<C extends BulkShareCandidate = BulkShareCandidate> = {
  /** Rows that get a live, revocable share, as the API's item list. */
  shares: BulkShareItem[];
  /** Rows that can only be handed over as a file. One upload each. */
  copies: C[];
  /** Rows a bulk share can do nothing with, and why. */
  skipped: { candidate: C; reason: BulkShareSkipReason }[];
  /** shares + copies — nothing will happen at all when this is 0. */
  actionableCount: number;
};

/**
 * Sort a selection into the two verbs and the leftovers.
 *
 * A row carrying BOTH verbs takes the SHARE. It is the recoverable one: a
 * mis-share is revoked from the item's own sheet, a mis-sent copy is a file in
 * someone else's hands forever. Nothing in Logjam GPS currently offers both, but
 * the tie has to break somewhere and this is the direction that can be undone.
 */
export function planBulkShareSelection<C extends BulkShareCandidate>(
  candidates: C[],
  /**
   * Ids the SERVER has never seen (`sync/outbox.ts` `pendingCreateIds`). A live
   * share is a grant on a server row, so a route drawn ten minutes ago is
   * skipped here rather than sent to an endpoint that answers 404 and reported
   * afterwards as a failure. Copies are unaffected — they ship a local file.
   */
  notUploadedIds: ReadonlySet<string> = new Set(),
): BulkSharePlan<C> {
  const shares: BulkShareItem[] = [];
  const copies: C[] = [];
  const skipped: { candidate: C; reason: BulkShareSkipReason }[] = [];

  for (const candidate of candidates) {
    if (candidate.sharedWithYou) {
      skipped.push({ candidate, reason: "shared-with-you" });
      continue;
    }
    if (candidate.share) {
      if (notUploadedIds.has(candidate.share.entityId)) {
        skipped.push({ candidate, reason: "not-uploaded" });
      } else {
        shares.push(candidate.share);
      }
      continue;
    }
    if (candidate.sendCopy) {
      copies.push(candidate);
      continue;
    }
    skipped.push({ candidate, reason: "not-shareable" });
  }

  return {
    shares,
    copies,
    skipped,
    actionableCount: shares.length + copies.length,
  };
}

// ── Running one, and reporting on it ─────────────────────────────────────────
// THE TWO HALVES HAVE NOTHING IN COMMON BUT THE BUTTON THAT STARTED THEM.
// Granting 60 shares is one request. Sending 8 copies is 8 requests, each of
// which can fail on its own. So a run is a QUEUE with progress, and its result
// is a report, not a boolean.

export type BulkShareProgress =
  /** Uploading the copies, one at a time. `done` counts finished attempts. */
  | { phase: "copies"; done: number; total: number; filename: string }
  /** The single grant request. Brief, but not instant on a bad link. */
  | { phase: "shares" };

export type BulkShareOutcome = {
  /** New share rows written, summed over items x recipients. */
  granted: number;
  /** Pairs that already existed. Not an error — re-sharing is a no-op. */
  alreadyShared: number;
  /** Items the server would not share, summed over recipients. */
  ineligible: number;
  copiesSent: number;
  /** The files that did not go, by name, so the user knows what to redo. */
  copiesFailed: string[];
  /**
   * The grant leg's failure, if it failed. NOT thrown by the runner: the copies
   * have already left the device by then, and an exception would report a run
   * that partly succeeded as a total failure.
   */
  shareError: string | null;
};

/**
 * Run one bulk share, and report honestly on a partial one.
 *
 * ORDER IS LOAD-BEARING: copies first, `share` last. Every copy carries the
 * `batchId` and stays silent, and the final call fires the ONE push per
 * recipient, so it arrives after the files it announces.
 *
 * RETRY IS NOT SYMMETRIC, so failures are reported per file. Re-running the
 * share half is free: the server skips pairs that exist. Re-running the copies
 * hands the recipient duplicates, and there is no unsend.
 *
 * PRIVACY: filenames routinely name places. They reach the progress line and
 * the report, and never `onError`, which a client logs.
 */
export async function runBulkShare<C extends BulkShareCandidate>({
  plan,
  recipientIds,
  batchId,
  sendCopy,
  share,
  onProgress,
  onError,
}: {
  plan: BulkSharePlan<C>;
  recipientIds: string[];
  /** One per run: the recipient's inbox groups on it. */
  batchId: string;
  /** Send one file. A throw fails that file and no other. */
  sendCopy: (candidate: C) => Promise<unknown>;
  /** `POST /bulk-share`. */
  share: (args: {
    items: BulkShareItem[];
    recipientIds: string[];
    batchId: string;
    copyCount: number;
  }) => Promise<BulkShareResult>;
  onProgress: (progress: BulkShareProgress) => void;
  onError: (err: unknown) => void;
}): Promise<BulkShareOutcome> {
  let copiesSent = 0;
  const copiesFailed: string[] = [];
  for (const [index, candidate] of plan.copies.entries()) {
    const { filename } = candidate.sendCopy!;
    onProgress({
      phase: "copies",
      done: index,
      total: plan.copies.length,
      filename,
    });
    try {
      await sendCopy(candidate);
      copiesSent += 1;
    } catch (err) {
      onError(err);
      copiesFailed.push(filename);
    }
  }

  const outcome: BulkShareOutcome = {
    granted: 0,
    alreadyShared: 0,
    ineligible: 0,
    copiesSent,
    copiesFailed,
    shareError: null,
  };
  // Called with no shares to grant too: it fires the push for the copies, and
  // `copyCount` is how it knows to.
  if (plan.shares.length === 0 && copiesSent === 0) return outcome;
  onProgress({ phase: "shares" });
  try {
    const { granted, alreadyShared, ineligible } = await share({
      items: plan.shares,
      recipientIds,
      batchId,
      copyCount: copiesSent,
    });
    return { ...outcome, granted, alreadyShared, ineligible };
  } catch (err) {
    onError(err);
    return {
      ...outcome,
      shareError: messageFromError(err, t`Couldn't share those items.`),
    };
  }
}

/**
 * The line shown in the panel BEFORE the button, when a selection contains rows
 * a bulk share cannot act on.
 *
 * Up front rather than as errors afterwards: which rows are skipped is entirely
 * predictable from what is on screen, and a predictable exclusion reported as a
 * failure reads as the feature being broken. Null when everything is
 * actionable, so the panel shows nothing rather than a reassuring no-op line.
 */
export function bulkShareTriageLine(plan: BulkSharePlan): string | null {
  if (plan.skipped.length === 0) return null;
  const total = plan.actionableCount + plan.skipped.length;
  const notMine = plan.skipped.filter(
    (row) => row.reason === "shared-with-you",
  ).length;
  const waiting = plan.skipped.filter(
    (row) => row.reason === "not-uploaded",
  ).length;
  const cannot = plan.skipped.length - notMine - waiting;
  // Every reason named when several are present: "5 skipped" alone leaves the
  // user hunting through the list for which five, and the three have different
  // remedies — one is permanent, one usually means "wait for it to finish", and
  // the third clears itself as soon as the queue drains.
  const reasons = [
    notMine > 0
      ? plural(notMine, "# shared with you", "# shared with you")
      : null,
    waiting > 0
      ? plural(waiting, "# not synced yet", "# not synced yet")
      : null,
    cannot > 0
      ? plural(cannot, "# can't be shared", "# can't be shared")
      : null,
  ].filter((part): part is string => part !== null);
  const joined = joinReasons(reasons);
  if (plan.actionableCount === 0) {
    return t`None of these ${total} can be shared — ${joined}.`;
  }
  return t`${plan.actionableCount} of ${total} can be shared — skipping ${joined}.`;
}

/**
 * The panel's heading.
 *
 * Says "Send" the moment a single copy is in the selection, because that is the
 * promise that governs the whole action — a heading reading "Share 23 items"
 * over a list where 8 of them leave for good is the one lie this feature must
 * not tell. It names the ACTIONABLE count, not the selection size: the skipped
 * rows are accounted for in the triage line, and counting them twice makes both
 * numbers wrong.
 */
export function bulkShareTitle(plan: BulkSharePlan): string {
  return plan.copies.length > 0
    ? plural(plan.actionableCount, "Send # item", "Send # items")
    : plural(plan.actionableCount, "Share # item", "Share # items");
}

/**
 * What the run will do, one sentence per verb it uses, each in that verb's own
 * words: a user who believes a sent file can be taken back was misled here. The
 * copy half is LAST because it is the one that cannot be undone, and last is
 * what a person still has in mind when they press the button.
 */
export function bulkSharePromises(
  plan: BulkSharePlan,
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
 * THE CONFIRM on Logjam GPS, whose panel is a tap away from sending. Null when
 * there is nothing to confirm.
 */
export function bulkShareConfirm(
  plan: BulkSharePlan,
  recipientCount: number,
): { title: string; body: string; confirmLabel: string } | null {
  if (plan.actionableCount === 0 || recipientCount === 0) return null;
  return {
    title: plural(recipientCount, "Send to # friend?", "Send to # friends?"),
    body: bulkSharePromises(plan)
      .map(({ text }) => text)
      .join("\n\n"),
    // Never "Share": half of what is about to happen is not a share, and the
    // button is the last word the user reads.
    confirmLabel: plan.copies.length > 0 ? t`Send` : t`Share`,
  };
}

/**
 * The footer button's words, idle and mid-run.
 *
 * IT REPORTS THE UPLOAD QUEUE. Granting shares is one request; sending eight
 * copies is eight round trips over trail signal, and a spinner that says
 * nothing for two minutes is indistinguishable from a hang — the user's only
 * move then is to back out of the sheet, which abandons the run mid-way. "3 of
 * 8 — Ranon.gpx" is what makes waiting a decision rather than a guess.
 */
export function bulkShareButtonLabel(
  plan: { copies: unknown[]; shares: unknown[] },
  recipientCount: number,
  progress: BulkShareProgress | null,
): string {
  if (progress?.phase === "copies") {
    return t`Sending ${progress.done + 1} of ${progress.total} — ${progress.filename}`;
  }
  if (progress?.phase === "shares") return t`Sharing…`;
  if (plan.copies.length > 0) {
    return recipientCount === 0
      ? t`Send with friends`
      : plural(recipientCount, "Send with # friend", "Send with # friends");
  }
  return recipientCount === 0
    ? t`Share with friends`
    : plural(recipientCount, "Share with # friend", "Share with # friends");
}

/**
 * What the toast says afterwards, and whether it is an error.
 *
 * Pure, and separate from the run, because THIS is the part that has to be
 * right: a run where 6 of 8 files went and every share landed is neither a
 * success nor a failure, and a screen that picks one of those two words lies to
 * the user about what is now in their friends' hands.
 *
 * `alreadyShared` is reported only when it is the whole outcome. It is a no-op the user did not
 * ask about, and the count exists so the SERVER can skip the write, not so the
 * sentence can explain it.
 */
export function bulkShareOutcomeMessage(outcome: BulkShareOutcome): {
  text: string;
  tone: "done" | "error";
} {
  const failed = outcome.copiesFailed.length;
  if (outcome.granted === 0 && outcome.copiesSent === 0) {
    // Nothing landed. The share leg's own message beats a generic one; the copy
    // leg has no single error to quote, so it names the count.
    if (outcome.shareError) return { text: outcome.shareError, tone: "error" };
    if (failed > 0) {
      return {
        text: plural(failed, "Couldn't send # file.", "Couldn't send # files."),
        tone: "error",
      };
    }
    if (outcome.alreadyShared > 0)
      return { text: t`They already have these.`, tone: "done" };
    return { text: t`Nothing to share.`, tone: "error" };
  }

  const done =
    outcome.granted > 0 && outcome.copiesSent > 0
      ? t`Shared ${plural(outcome.granted, "# item", "# items")} and sent ${plural(outcome.copiesSent, "# copy", "# copies")}.`
      : outcome.granted > 0
        ? plural(outcome.granted, "Shared # item.", "Shared # items.")
        : plural(outcome.copiesSent, "Sent # copy.", "Sent # copies.");

  // A partial run reports as an ERROR even though most of it worked: the half
  // that did not is the half the user has to do something about, and an
  // info-toned toast is the one people scroll past.
  if (failed > 0) {
    return {
      text: `${done} ${t`Couldn't send ${outcome.copiesFailed.join(", ")}.`}`,
      tone: "error",
    };
  }
  if (outcome.shareError) {
    return { text: `${done} ${outcome.shareError}`, tone: "error" };
  }
  return { text: done, tone: "done" };
}

/** "a", "a and b", "a, b and c" — joins reasons grammatically when multiple are present. */
function joinReasons(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length === 2) return t`${parts[0]} and ${parts[1]}`;
  return t`${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
