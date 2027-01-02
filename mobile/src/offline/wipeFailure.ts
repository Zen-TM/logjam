// Why a step of the sign-out wipe failed, as codes safe to show and to send.
//
// PRIVACY: a native delete error carries the whole path, and an imported file's
// path ends in its name, which is often a place's. So nothing of a message is
// passed on but which of these it matches. Guard: wipeFailure.test.ts.
const KNOWN_CAUSES: readonly (readonly [code: string, seen: RegExp])[] = [
  ["undeletable-file", /unable to delete file/i],
  ["undeletable-directory", /unable to delete directory/i],
  ["not-deletable", /isn't deletable/i],
  ["directory-not-empty", /directory is not empty/i],
  ["unlistable-directory", /failed to list contents/i],
  ["missing-file", /no such file/i],
  ["permission-denied", /permission denied/i],
  ["database-locked", /database is locked/i],
  ["database-readonly", /readonly database/i],
  ["disk-full", /disk is full|no space left/i],
  ["disk-error", /disk i\/o error/i],
];

/** An error as the codes its message matches, else only "error". */
export function wipeFailureCause(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  const codes = KNOWN_CAUSES.filter(([, seen]) => seen.test(message)).map(
    ([code]) => code,
  );
  return codes.length > 0 ? codes.join("+") : "error";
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
