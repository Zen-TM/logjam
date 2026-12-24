// Reading a KMZ, for both clients' imports.
import { strFromU8, unzipSync } from "fflate";
import { MEDIA_SIZE_CAPS } from "./media.js";
import { IMPORT_ERRORS } from "./vectorImport.js";

// A KMZ may not expand past what a bare .kml import is allowed to be (Guard:
// kmz.test.ts). A caller's own size check is against the COMPRESSED
// file, so without this a 20 MB zip of zeroes inflates to gigabytes — on the
// one input path an outside party controls, and before any downstream guard
// (MAX_IMPORT_POSITIONS) gets to run.
const MAX_KMZ_UNCOMPRESSED_BYTES = MEDIA_SIZE_CAPS.track;

/**
 * KMZ = zip with a KML inside (canonically doc.kml). Returns the KML text.
 *
 * Takes BYTES, not base64: per-byte decoding loops freeze the UI thread on
 * Hermes, which has no JIT.
 *
 * TWO PASSES, and the first one inflates nothing. A bare `unzipSync(bytes)`
 * eagerly inflates EVERY entry — icons, overlays, and a hostile 10000:1 entry
 * alike — into JS memory before our first line runs. fflate's `filter` is
 * called with the central-directory record before any inflation, and it sizes
 * the output buffer from that same declared `originalSize`, so refusing there
 * is a real cap: a record that lies high is refused, one that lies low
 * truncates into an unparseable KML rather than growing the buffer.
 */
export function kmlFromKmz(bytes: Uint8Array): {
  fileName: string;
  text: string;
} {
  const declared: { name: string; originalSize: number }[] = [];
  try {
    unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        declared.push({ name, originalSize });
        return false; // listing pass only
      },
    });
  } catch {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  const entry =
    declared.find((e) => e.name.toLowerCase() === "doc.kml") ??
    declared.find((e) => e.name.toLowerCase().endsWith(".kml"));
  if (!entry) throw new Error(IMPORT_ERRORS.unparseable);
  if (entry.originalSize > MAX_KMZ_UNCOMPRESSED_BYTES) {
    throw new Error(IMPORT_ERRORS.tooLarge);
  }
  let entries: Record<string, Uint8Array>;
  try {
    // Only the first record of that name, the one checked above: a zip can
    // hold two, and the other's declared size is unchecked (kmz.test.ts).
    let taken = false;
    entries = unzipSync(bytes, {
      filter: ({ name }) => {
        if (taken || name !== entry.name) return false;
        taken = true;
        return true;
      },
    });
  } catch {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  const inflated = entries[entry.name];
  if (!inflated) throw new Error(IMPORT_ERRORS.unparseable);
  return { fileName: entry.name, text: strFromU8(inflated) };
}
