// A file straight into a plan, a way's or a photo or PDF, as the account's own
// upload does it: presign, PUT to the signed URL, confirm. Online only; unlike
// the account's, nothing is queued, so a failure is the caller's to show and
// the file can be picked again.
//
// PRIVACY: a photo goes up without its embedded metadata, coordinates
// included, from a copy; one that can't be read is refused. Guard:
// planFileUpload.test.ts.
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import { planDocumentKind, stripPhotoMetadata } from "@logjam/shared";

import { uploadToPresignedUrl } from "../api/presignedTransfer";
import {
  confirmPlanFile,
  presignPlanFile,
  type PlanFileBody,
} from "./plansApi";
import { afterPlanWrite } from "./plansCache";
import { scratchFileUri } from "../offline/localStores";

type Upload = { uri: string; sizeBytes: number } & PlanFileBody;

export async function uploadPlanFile(
  planId: string,
  file: Upload,
): Promise<void> {
  if (planDocumentKind(file.mediaType) !== "photo") return send(planId, file);
  const bytes = stripPhotoMetadata(await new File(file.uri).bytes());
  const uri = await scratchFileUri(`plan-photo-${Crypto.randomUUID()}`);
  try {
    await new File(uri).write(bytes);
    await send(planId, { ...file, uri, sizeBytes: bytes.length });
  } finally {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
}

async function send(planId: string, file: Upload): Promise<void> {
  const { uri, sizeBytes, ...body } = file;
  const { mediaId, displayUploadUrl } = await presignPlanFile(planId, {
    ...body,
    sizeBytes,
  });
  const put = await uploadToPresignedUrl(displayUploadUrl, uri, {
    "Content-Type": body.mediaType,
  });
  if (put.status < 200 || put.status >= 300)
    throw new Error(`Upload failed (${put.status})`);
  await confirmPlanFile(planId, mediaId, body);
  await afterPlanWrite(planId);
}
