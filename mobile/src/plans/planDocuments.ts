// The photos and PDFs a plan holds beside its places and ways: picked, added
// one after another, and saved off the phone. Opening one is `PlanScreen`'s.
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import {
  attachSummary,
  MEDIA_EXTENSION_BY_MIME,
  mediaCategory,
  messageFromError,
  PLAN_DOCUMENTS,
  planDocumentProblem,
  planDocumentType,
  UnreadablePhotoError,
  type MediaCategory,
} from "@logjam/shared";

import { pickMedia } from "../media/pickMedia";
import { discardPickedFile, type PickedFile } from "../sync/mediaUpload";
import { uploadPlanFile } from "./planFileUpload";

export type PlanDocumentSource = "camera" | "photos" | "pdf";

/** What the user picked; empty when they backed out. A system picker runs only
 *  with no sheet on screen: call it from a sheet's `onClosed`. */
export async function pickPlanDocuments(
  source: PlanDocumentSource,
): Promise<PickedFile[]> {
  if (source !== "pdf")
    return pickMedia(source === "camera" ? "camera" : "library", "photo", [
      "images",
    ]);
  const picked = await DocumentPicker.getDocumentAsync({
    type: "application/pdf",
    copyToCacheDirectory: true,
    multiple: true,
  });
  return picked.canceled
    ? []
    : picked.assets.map((asset) => ({
        uri: asset.uri,
        mimeType: asset.mimeType,
        fileName: asset.name,
      }));
}

/** Why one file didn't go in, in the user's words. */
class NotAddedError extends Error {}

async function addOne(planId: string, file: PickedFile): Promise<string> {
  // The camera may give neither a name nor a type: what it takes is a JPEG.
  const filename =
    file.fileName ??
    `Photo.${MEDIA_EXTENSION_BY_MIME[file.mimeType ?? "image/jpeg"] ?? "jpg"}`;
  const mediaType = planDocumentType(filename, file.mimeType);
  const info = await FileSystem.getInfoAsync(file.uri);
  const sizeBytes = info.exists ? info.size : 0;
  const problem = planDocumentProblem(mediaType, sizeBytes);
  if (problem || !mediaType) throw new NotAddedError(problem ?? undefined);
  await uploadPlanFile(planId, {
    uri: file.uri,
    sizeBytes,
    filename,
    mediaType,
  });
  return mediaType;
}

function whyNot(err: unknown): string {
  if (err instanceof NotAddedError) return err.message;
  if (err instanceof UnreadablePhotoError)
    return PLAN_DOCUMENTS.unreadablePhoto;
  return messageFromError(err, PLAN_DOCUMENTS.addFailed);
}

/**
 * Add every picked file, one after another; one that fails never costs the
 * rest. The one line to say about it, or null with nothing picked: a single
 * file that failed says why. The picker's own copies go either way.
 */
export async function addPlanDocuments(
  planId: string,
  files: readonly PickedFile[],
): Promise<{ message: string; tone: "done" | "error" } | null> {
  const added: (MediaCategory | null)[] = [];
  let why: string | null = null;
  for (const file of files) {
    try {
      added.push(mediaCategory(await addOne(planId, file)));
    } catch (err) {
      console.error(err);
      why = whyNot(err);
    } finally {
      await discardPickedFile(file.uri);
    }
  }
  if (why && files.length === 1) return { message: why, tone: "error" };
  return attachSummary(added, files.length - added.length);
}
