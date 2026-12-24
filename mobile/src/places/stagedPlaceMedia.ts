// What the Add-a-place form holds while the place is still being made: photos
// and videos, and ways (a place holds one, a trip any number). Nothing is queued until the place is, so a
// cancelled form leaves no upload, link or route behind.
import { attachBatch } from "../media/attachBatch";
import type { PickedFile } from "../sync/mediaUpload";
import type { StagedWay } from "./AddWaySheet";

export type StagedMedia = { files: PickedFile[]; ways: StagedWay[] };

export const NO_STAGED_MEDIA: StagedMedia = { files: [], ways: [] };

export const hasStagedMedia = (staged: StagedMedia) =>
  staged.files.length > 0 || staged.ways.length > 0;

/**
 * Queue the staged picks against the place that was just queued. Each one
 * waits in the outbox for the place's create (`flush.ts`, `isLinkPending`), so
 * this works with no signal. One failure never costs the rest; it is reported
 * so the toast can say the place was added without all of them.
 */
export async function queueStagedMedia(
  placeId: string,
  staged: StagedMedia,
  attach: (file: PickedFile) => Promise<unknown>,
): Promise<{ failed: boolean }> {
  const { failed } = await attachBatch(staged.files, attach);
  let wayFailed = false;
  for (const way of staged.ways) {
    try {
      await way.write(placeId);
    } catch (err) {
      console.error(err);
      wayFailed = true;
    }
  }
  return { failed: failed > 0 || wayFailed };
}

/**
 * Free what a form that is not going to save holds: each photo's picked file
 * and each way's, if it holds one (a file picked for a way sits in the picker's
 * cache until it is written). Both go through the caller's `discardFile`, so
 * the hook owns the filesystem and this stays testable.
 */
export function discardStagedMedia(
  staged: StagedMedia,
  discardFile: (uri: string) => Promise<void>,
): void {
  for (const file of staged.files) void discardFile(file.uri);
  for (const way of staged.ways) void way.discard?.();
}
