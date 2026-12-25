// Every file the OS hands Logjam GPS arrives here first — and is refused here,
// before a byte is read or copied, if it is too big to survive.
//
// THE ORDER IS THE POINT: stat first, refuse second, copy third (Guard:
// stagedFile.test.ts). Checking size before copying or reading avoids filling
// disk with oversized files or reading unbounded files into memory.
//
// Staging exists because a `content://` URI is not a file: neither the native
// hasher nor `expo-file-system/next` can open one. It is copied natively — which
// is also what lets the KMZ reader take the bytes as a `Uint8Array` instead of
// decoding base64 a character at a time.
//
// PRIVACY: file names and paths stay in-app; nothing here logs either.
import * as FileSystem from "expo-file-system/legacy";

import LogjamPdfRenderer from "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule";
import { scratchFileUri } from "../offline/localStores";
import { classifyIncomingBytes, type IncomingFileKind } from "./incomingIntent";

/** The file is over the cap its caller gave. */
export class FileTooLargeError extends Error {
  override name = "FileTooLargeError";
}

/**
 * Size in bytes, for a `file://` or a `content://` URI alike (expo answers the
 * latter from the stream's `available()`). Throws when the URI can't be opened
 * at all — a caller that can't measure a file must not go on to read it (Guard:
 * stagedFile.test.ts).
 */
export async function fileSizeBytes(uri: string): Promise<number> {
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) throw new Error("Logjam GPS couldn't open that file.");
  return info.size ?? 0;
}

/**
 * A readable `file://` URI for `uri`, no larger than `maxBytes`.
 *
 * Returns the scratch path it created (or null), which the caller deletes in a
 * `finally` — the scratch tree is inside `SCRATCH_DIR`, so a missed one is
 * still covered by the account wipe rather than loose in the cache directory.
 */
export async function stageIncomingFile(params: {
  uri: string;
  maxBytes: number;
  /** Static, user-facing; never file content. */
  tooLargeMessage: string;
  scratchName: string;
}): Promise<{ uri: string; scratch: string | null }> {
  const size = await fileSizeBytes(params.uri);
  // What the provider says, or 0 when it won't: the copy is what holds the cap.
  if (size > params.maxBytes)
    throw new FileTooLargeError(params.tooLargeMessage);
  if (params.uri.startsWith("file://"))
    return { uri: params.uri, scratch: null };
  const scratch = await scratchFileUri(params.scratchName);
  try {
    // `content://` is Android's alone, and only its copy can be bounded.
    if (params.uri.startsWith("content://"))
      await LogjamPdfRenderer.copyIncomingFile(
        params.uri,
        scratch,
        params.maxBytes,
      );
    else await FileSystem.copyAsync({ from: params.uri, to: scratch });
  } catch (err) {
    await FileSystem.deleteAsync(scratch, { idempotent: true }).catch(() => {});
    // The provider understated the size: the copy found out.
    if ((err as { code?: unknown }).code === "ERR_TOO_LARGE")
      throw new FileTooLargeError(params.tooLargeMessage);
    throw err;
  }
  return { uri: scratch, scratch };
}

/**
 * Open a file another app hands over: staged first, because expo's
 * `readAsStringAsync` refuses a `content://` URI from any provider but external
 * storage, then sniffed from the copy. `handle` gets a
 * `file://` URI, so the import's own staging makes no second copy; the scratch
 * file lasts until `handle` settles.
 */
export async function withIncomingFile(
  uri: string,
  params: Omit<Parameters<typeof stageIncomingFile>[0], "uri">,
  handle: (fileUri: string, kind: IncomingFileKind | null) => Promise<void>,
): Promise<void> {
  const staged = await stageIncomingFile({ ...params, uri });
  try {
    const head = await FileSystem.readAsStringAsync(staged.uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: 4096,
    });
    await handle(
      staged.uri,
      classifyIncomingBytes(
        Uint8Array.from(atob(head), (c) => c.charCodeAt(0)),
      ),
    );
  } finally {
    if (staged.scratch) {
      await FileSystem.deleteAsync(staged.scratch, { idempotent: true }).catch(
        () => {},
      );
    }
  }
}
