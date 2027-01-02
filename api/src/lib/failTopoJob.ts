import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import type { UserSentence } from "@logjam/shared";
import prisma from "../services/prisma";
import { s3 } from "../services/awsClients";
import { getEnv } from "./env";
import { logger, safeErrorForLog } from "./logger";

/**
 * Fails a topo job no worker will finish: one that died, or never launched.
 * Deletes the input ZIP too, as the worker would have: nothing retries from it
 * (retry is a new job and a new upload). Only the caller that won the flip
 * deletes, so a worker that did claim the job keeps its input.
 * Guard: routes/topoJobsStart.unit.test.ts.
 */
export async function failTopoJob(
  id: string,
  from: "pending" | "processing",
  errorMessage: UserSentence,
): Promise<{ count: number }> {
  const claim = await prisma.topoJob.updateMany({
    where: { id, status: from },
    data: { status: "failed", errorMessage },
  });
  if (claim.count === 1) {
    try {
      await s3.send(
        new DeleteObjectCommand({
          Bucket: getEnv().S3_BUCKET_TOPO ?? "",
          Key: `inputs/${id}/upload.zip`,
        }),
      );
    } catch (err) {
      logger.warn(
        { err: safeErrorForLog(err), id },
        "topo_input_delete_failed",
      );
    }
  }
  return claim;
}
