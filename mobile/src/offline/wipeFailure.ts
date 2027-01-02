// Why a step of the sign-out wipe failed, in words safe to show and to send.
//
// PRIVACY: a native delete error carries the whole path, and an imported file's
// path ends in its name, which is often a place's. So nothing of a message is
// passed on but the phrases listed here. Guard: wipeFailure.test.ts.
const KNOWN_CAUSES = [
  "unable to delete file",
  "unable to delete directory",
  "directory is not empty",
  "failed to list contents",
  "no such file",
  "permission denied",
  "isn't deletable",
  "database is locked",
  "disk is full",
  "no space left",
  "disk i/o error",
  "readonly database",
];

/** An error as the known phrases its message holds, else only "error". */
export function wipeFailureCause(err: unknown): string {
  const message = err instanceof Error ? err.message.toLowerCase() : "";
  const known = KNOWN_CAUSES.filter((cause) => message.includes(cause));
  return known.length > 0 ? known.join(", ") : "error";
}

// What libraries keep in the cache directory. An entry outside this list may
// be a file the user named.
const KNOWN_CACHE_ENTRIES = new Set([
  "DocumentPicker",
  "ExpoVideoCache",
  "ImageManipulator",
  "ImagePicker",
  "WebView",
  "http-cache",
  "image_cache",
  "image_manager_disk_cache",
  "logjam-scratch",
  "logjam-tilejson",
  "sentry",
  "updates.db.lck",
]);

export const cacheEntryLabel = (entry: string): string =>
  KNOWN_CACHE_ENTRIES.has(entry) ? entry : "other";
