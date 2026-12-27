// The report. A bulk share is two legs that fail independently — 60 grants in
// one request, 8 uploads one at a time — and the sentence afterwards is the
// only thing telling the user what is actually in their friends' hands.
//
// Retry is NOT symmetric, which is why a partial run names the files: re-running
// the share half is free, re-running the copy half duplicates whatever already
// went, and there is no unsend.
import { describe, expect, it, vi } from "vitest";

import {
  bulkShareButtonLabel,
  bulkShareOutcomeMessage,
  bulkShareRefusal,
  planBulkShareSelection,
  runBulkShare,
} from "./bulkShareSelection.js";
import { MAX_BULK_SHARE_ITEMS } from "./sharing.js";

const clean = {
  granted: 12,
  alreadyShared: 0,
  ineligible: 0,
  copiesSent: 0,
  copiesFailed: [] as string[],
  shareError: null,
};

describe("bulkShareOutcomeMessage", () => {
  it("reports both legs in one sentence", () => {
    expect(
      bulkShareOutcomeMessage({ ...clean, granted: 6, copiesSent: 2 }),
    ).toEqual({ text: "Shared 6 items and sent 2 copies.", tone: "done" });
  });

  it("says nothing about pairs that were already shared", () => {
    // A no-op the user did not ask about. The count exists so the SERVER can
    // skip the write, not so the sentence can explain it.
    const report = bulkShareOutcomeMessage({ ...clean, alreadyShared: 30 });
    expect(report.text).toBe("Shared 12 items.");
  });

  // Mutation: report it as "Nothing to share.", an error.
  it("says so when they already had everything", () => {
    expect(
      bulkShareOutcomeMessage({ ...clean, granted: 0, alreadyShared: 2 }),
    ).toEqual({ text: "They already have these.", tone: "done" });
  });

  it("NAMES the files that did not go, and reads as an error", () => {
    const report = bulkShareOutcomeMessage({
      ...clean,
      granted: 6,
      copiesSent: 6,
      copiesFailed: ["Claustral.gpx", "Ranon.gpx"],
    });
    expect(report.tone).toBe("error");
    expect(report.text).toContain("Claustral.gpx, Ranon.gpx");
  });

  it("keeps what DID land when the grant leg fails after the uploads", () => {
    const report = bulkShareOutcomeMessage({
      ...clean,
      granted: 0,
      copiesSent: 3,
      shareError: "Couldn't share those items.",
    });
    expect(report.tone).toBe("error");
    // The three copies are gone for good — a message saying only "failed"
    // would have the user send them a second time.
    expect(report.text).toContain("Sent 3 copies");
    expect(report.text).toContain("Couldn't share those items.");
  });

  it("quotes the grant leg's own error when nothing at all landed", () => {
    expect(
      bulkShareOutcomeMessage({
        ...clean,
        granted: 0,
        shareError: "You're offline.",
      }),
    ).toEqual({ text: "You're offline.", tone: "error" });
  });

  it("counts a copy-only wipeout in files", () => {
    expect(
      bulkShareOutcomeMessage({
        ...clean,
        granted: 0,
        copiesFailed: ["a.gpx", "b.gpx"],
      }),
    ).toEqual({ text: "Couldn't send 2 files.", tone: "error" });
  });

  it("says copies, not copys", () => {
    expect(
      bulkShareOutcomeMessage({ ...clean, granted: 0, copiesSent: 1 }).text,
    ).toBe("Sent 1 copy.");
  });
});

describe("bulkShareButtonLabel", () => {
  const mixed = { shares: [1], copies: [1, 2] };
  const sharesOnly = { shares: [1], copies: [] as unknown[] };

  it("takes the irrevocable verb whenever one copy is in the run", () => {
    expect(bulkShareButtonLabel(mixed, 3, null)).toBe("Send with 3 friends");
    expect(bulkShareButtonLabel(sharesOnly, 3, null)).toBe(
      "Share with 3 friends",
    );
  });

  it("REPORTS THE QUEUE, so a two-minute upload is not a silent spinner", () => {
    expect(
      bulkShareButtonLabel(mixed, 3, {
        phase: "copies",
        done: 2,
        total: 8,
        filename: "Ranon.gpx",
      }),
    ).toBe("Sending 3 of 8 — Ranon.gpx");
  });

  it("names the grant leg too — it is not instant on a bad link", () => {
    expect(bulkShareButtonLabel(mixed, 3, { phase: "shares" })).toBe(
      "Sharing…",
    );
  });
});

describe("bulkShareRefusal", () => {
  const routes = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      key: `r${i}`,
      share: { entityType: "route" as const, entityId: `r${i}` },
    }));
  const file = { key: "f", sendCopy: { filename: "f.gpx" } };

  // Mutation: compare with `>=`, or count the copies too.
  it("refuses only more shares than one call takes, or nothing to do", () => {
    const refusal = (rows: Parameters<typeof planBulkShareSelection>[0]) =>
      bulkShareRefusal(planBulkShareSelection(rows));
    expect(refusal([...routes(MAX_BULK_SHARE_ITEMS), file])).toBeNull();
    expect(refusal(routes(MAX_BULK_SHARE_ITEMS + 1))).toBe(
      "You can share up to 200 items at once",
    );
    expect(refusal([{ key: "region" }])).toBe("None of these can be shared");
  });

  // A copy can't be taken back. Mutation: drop the refusal from runBulkShare.
  it("stops a run before its first copy", async () => {
    const sendCopy = vi.fn(async () => {});
    const share = vi.fn();
    const outcome = await runBulkShare({
      plan: planBulkShareSelection([file, ...routes(MAX_BULK_SHARE_ITEMS + 1)]),
      recipientIds: ["bob"],
      batchId: "batch",
      sendCopy,
      share,
      onProgress: () => {},
      onError: () => {},
    });
    expect(sendCopy).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(bulkShareOutcomeMessage(outcome)).toEqual({
      text: "You can share up to 200 items at once",
      tone: "error",
    });
  });
});

describe("runBulkShare", () => {
  const plan = planBulkShareSelection([
    { key: "a", sendCopy: { filename: "a.gpx" } },
    { key: "b", sendCopy: { filename: "b.gpx" } },
    { key: "r", share: { entityType: "route", entityId: "r" } },
  ]);
  const run = (sendCopy: (c: { key: string }) => Promise<unknown>) => {
    const share = vi.fn(async () => ({
      granted: 1,
      alreadyShared: 0,
      ineligible: 0,
    }));
    const onError = vi.fn();
    const outcome = runBulkShare({
      plan,
      recipientIds: ["bob"],
      batchId: "batch",
      sendCopy,
      share,
      onProgress: () => {},
      onError,
    });
    return { share, onError, outcome };
  };

  // Mutation: let one file's throw end the run, count it in copyCount, or pass
  // onError the filename, which a client would log.
  it("loses one file to a failure and still makes the last call", async () => {
    const failure = new Error("offline");
    const { share, onError, outcome } = run(async ({ key }) => {
      if (key === "a") throw failure;
    });
    expect(await outcome).toMatchObject({
      granted: 1,
      copiesSent: 1,
      copiesFailed: ["a.gpx"],
    });
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(share).toHaveBeenCalledExactlyOnceWith({
      items: [{ entityType: "route", entityId: "r" }],
      recipientIds: ["bob"],
      batchId: "batch",
      copyCount: 1,
    });
  });

  // The push that call fires announces the files. Mutation: call it first.
  it("shares only once every copy has gone", async () => {
    let shareCallsAtLastCopy = -1;
    const { share, outcome } = run(async () => {
      shareCallsAtLastCopy = share.mock.calls.length;
    });
    await outcome;
    expect(shareCallsAtLastCopy).toBe(0);
    expect(share).toHaveBeenCalledTimes(1);
  });
});
