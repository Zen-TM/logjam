// Logjam GPS's half of a bulk share: how ONE file leaves the phone. The order,
// the report and the words are `runBulkShare` in `@logjam/shared`.
import * as Crypto from "expo-crypto";

import {
  runBulkShare as run,
  type BulkShareCandidate as Candidate,
  type BulkShareOutcome,
  type BulkSharePlan,
  type BulkShareProgress,
} from "@logjam/shared";

import { bulkShare } from "../api/shares";
import { sendFileCopy } from "../api/fileSends";

/** A selected row, whose copy is a file on this phone. */
export type BulkShareCandidate = Omit<Candidate, "sendCopy"> & {
  sendCopy?: {
    sourceKind: "import" | "track";
    filename: string;
    resolveFile: () => Promise<{ uri: string; cleanup?: () => Promise<void> }>;
  };
};

export function runBulkShare({
  plan,
  recipientIds,
  onProgress,
}: {
  plan: BulkSharePlan<BulkShareCandidate>;
  recipientIds: string[];
  onProgress: (progress: BulkShareProgress) => void;
}): Promise<BulkShareOutcome> {
  const batchId = Crypto.randomUUID();
  return run({
    plan,
    recipientIds,
    batchId,
    onProgress,
    share: bulkShare,
    onError: (err) => console.error(err),
    sendCopy: async ({ sendCopy }) => {
      const { filename, sourceKind, resolveFile } = sendCopy!;
      const { uri, cleanup } = await resolveFile();
      try {
        await sendFileCopy({
          fileUri: uri,
          filename,
          sourceKind,
          recipientIds,
          batchId,
        });
      } finally {
        // The track scratch file goes whether the send worked or not; an
        // import's stored original has no cleanup.
        await cleanup?.().catch(() => {});
      }
    },
  });
}
