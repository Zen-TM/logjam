// Vector file import flow: document picker → shared parser → a GeoJSON file
// in app-private storage for the map, plus the ORIGINAL file, kept beside it as
// a standalone media row (origin "import") that uploads to the user's own
// account like any other media (sync/mediaUpload.ts). The map works offline
// from the moment of import; the upload follows when the account syncs.
//
// PRIVACY: the original goes to the user's own account and nowhere else;
// nothing here shares it. Errors surfaced to the UI are the shared parser's
// static strings or generic transport messages; never file content.
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { File } from "expo-file-system";
import { unzipSync } from "fflate";

import {
  parseVectorImport,
  exportFilename,
  IMPORT_ERRORS,
  importContents,
  importDisplayName,
  pickNextTrackColor,
  writeImportFile,
  MEDIA_DISPLAY_NAME_MAX,
  MEDIA_EXTENSION_BY_MIME,
  MEDIA_SIZE_CAPS,
  TRACK_MIME_TYPES,
  type ImportContents,
  type ImportFileFormat,
  type PlannedWay,
} from "@logjam/shared";

import {
  deleteImportViewState,
  getVectorImport,
  upsertImportViewState,
  type VectorImport,
} from "./importsDb";
import {
  createStandaloneMediaLocal,
  deleteMediaLocal,
} from "../sync/mediaUpload";
import { getMediaById, listStandaloneMedia } from "../sync/mirrorStore";
import { ensureDisplayCached } from "../sync/mediaCache";
import { IMPORTS_DIR, scratchFileUri } from "../offline/localStores";
import { uploadPlanFile } from "../plans/planFileUpload";
import { fileSizeBytes, stageIncomingFile } from "./stagedFile";

// The API's own cap on a track file, so a file the account would refuse at
// sync is refused here, up front. The parser's MAX_IMPORT_POSITIONS is the
// real complexity guard; this also keeps absurd files out of memory.
const MAX_IMPORT_FILE_BYTES = MEDIA_SIZE_CAPS.track;

/**
 * The colour a new import gets until the upload lands. It is the server's own
 * rule (api/src/routes/media.ts runs the same `pickNextTrackColor` over the
 * account's media), so the confirm usually hands back the colour already
 * drawn instead of recolouring the line.
 */
export function pickImportColor(
  existingColors: readonly (string | null | undefined)[],
): string {
  return pickNextTrackColor(existingColors);
}

export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A KMZ may not expand past what a bare .kml import is allowed to be (Guard:
// vectorImports.test.ts). The ceiling above is checked against the COMPRESSED
// file, so without this a 20 MB zip of zeroes inflates to gigabytes — on the
// one input path an outside party controls, and before any downstream guard
// (MAX_IMPORT_POSITIONS) gets to run.
const MAX_KMZ_UNCOMPRESSED_BYTES = MAX_IMPORT_FILE_BYTES;

/**
 * KMZ = zip with a KML inside (canonically doc.kml). Returns the KML text.
 *
 * Takes BYTES, not base64. Reading as bytes avoids per-byte JS decoding loops
 * on Hermes (without a JIT, decoding large strings in JS freezes the UI
 * thread). `new File(uri).bytes()` is native.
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
    entries = unzipSync(bytes, { filter: ({ name }) => name === entry.name });
  } catch {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  const inflated = entries[entry.name];
  if (!inflated) throw new Error(IMPORT_ERRORS.unparseable);
  return { fileName: entry.name, text: new TextDecoder().decode(inflated) };
}

/** A picked file, read and parsed, held while the user decides what it becomes. */
export type ImportPreview = {
  /** The file as the parser read it: a KMZ as the KML inside. */
  text: string;
  format: ImportFileFormat;
  parsed: ParsedVector;
  contents: ImportContents;
  /** What the file goes by as one Way. */
  baseName: string;
  /** Friend this file arrived from, when it came in through "Send a copy". */
  sentBy: string | null;
};

/**
 * Stage, size-check and parse a vector file, for the preview or a straight
 * import. Shared head of the picker flow and the incoming-intent ("Open in
 * Logjam") flow.
 */
export async function readImportPreview(
  sourceUri: string,
  displayName: string,
  sentBy: string | null = null,
): Promise<ImportPreview> {
  // THE SIZE CHECK LIVES HERE, not in the picker: both the picker and the share
  // sheet ("Open in Logjam") route here. Checking size before reading into
  // memory avoids unbounded string allocations on input paths an outside party
  // controls (Guard: stagedFile.test.ts). Staging additionally gives the KMZ
  // reader a real file to take bytes from (share-sheet URIs are `content://`).
  const staged = await stageIncomingFile({
    uri: sourceUri,
    maxBytes: MAX_IMPORT_FILE_BYTES,
    tooLargeMessage: IMPORT_ERRORS.tooLarge,
    scratchName: `vector-incoming-${randomId()}`,
  });
  try {
    const { sourceName, text } = await readVectorText(staged.uri, displayName);
    const parsed = parseVectorImport(sourceName, text);
    return {
      text,
      format: sourceExtension(sourceName),
      parsed,
      contents: importContents(parsed),
      baseName: vectorImportName(parsed, displayName, sentBy),
      sentBy,
    };
  } finally {
    if (staged.scratch) {
      await FileSystem.deleteAsync(staged.scratch, { idempotent: true }).catch(
        () => {},
      );
    }
  }
}

/**
 * Parse + persist a whole vector file as one Way. What attaching a file to a
 * Place, accepting a received file and the plan import do: no preview.
 */
export async function importVectorSource(
  sourceUri: string,
  displayName: string,
  /** Friend this file arrived from, when it came in through "Send a copy". */
  sentBy: string | null = null,
): Promise<VectorImport> {
  const preview = await readImportPreview(sourceUri, displayName, sentBy);
  const [record] = await saveImportWays(preview, [
    { name: preview.baseName, features: null },
  ]);
  return record;
}

/**
 * Store each planned Way. One that keeps the picked file stores it as it is;
 * the others store the file `writeImportFile` makes of their features, parsed
 * back the way a second device will read it. All or none: a failure removes
 * the Ways already stored.
 */
export async function saveImportWays(
  preview: ImportPreview,
  ways: readonly PlannedWay[],
): Promise<VectorImport[]> {
  const stored: VectorImport[] = [];
  try {
    for (const way of ways) {
      const name = way.name.slice(0, MEDIA_DISPLAY_NAME_MAX);
      if (way.features === null) {
        stored.push(
          await storeImport({
            name,
            format: preview.format,
            text: preview.text,
            parsed: preview.parsed,
            sentBy: preview.sentBy,
          }),
        );
        continue;
      }
      const text = writeImportFile(preview.format, name, way.features);
      stored.push(
        await storeImport({
          name,
          format: preview.format,
          text,
          parsed: parseVectorImport(`import.${preview.format}`, text),
          sentBy: preview.sentBy,
        }),
      );
    }
  } catch (err) {
    for (const record of stored) {
      await deleteVectorImport(record.id).catch(() => {});
    }
    throw err;
  }
  return stored;
}

type ParsedVector = ReturnType<typeof parseVectorImport>;

/** The name an import goes by: the file's own, else its filename. */
function vectorImportName(
  parsed: ParsedVector,
  filename: string,
  sentBy: string | null,
): string {
  return importDisplayName({
    contentName: parsed.name ?? null,
    filename,
    sentBy,
  });
}

/** What the API takes with a track file (the account's upload and a plan's). */
function vectorImportMetadata(parsed: ParsedVector) {
  return {
    bbox: parsed.bbox,
    featureCount: parsed.features.length,
    positionCount: parsed.stats.positions,
  };
}

/** A staged file's text, as the parser reads it: a KMZ as the KML inside. */
async function readVectorText(
  sourceUri: string,
  displayName: string,
): Promise<{ sourceName: string; text: string }> {
  if (displayName.toLowerCase().endsWith(".kmz")) {
    const { fileName, text } = kmlFromKmz(new File(sourceUri).bytesSync());
    return { sourceName: fileName, text };
  }
  return {
    sourceName: displayName,
    text: await FileSystem.readAsStringAsync(sourceUri),
  };
}

async function storeImport({
  name,
  format,
  text,
  parsed,
  sentBy,
}: {
  name: string;
  format: ImportFileFormat;
  /** The original to keep and upload. */
  text: string;
  parsed: ParsedVector;
  sentBy: string | null;
}): Promise<VectorImport> {
  const dir = IMPORTS_DIR;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  // A staging id for the two files. The row's real identity is the media id,
  // minted by createStandaloneMediaLocal below — the files are named from this
  // one because they have to exist before there is a row to name them after.
  const id = randomId();
  const fileUri = `${dir}${id}.geojson`;
  const sourceUriStored = `${dir}${id}-source.${format}`;
  const collection = JSON.stringify({
    type: "FeatureCollection",
    features: parsed.features,
  });
  try {
    await FileSystem.writeAsStringAsync(fileUri, collection);
    // The original, kept verbatim beside its derivation: the picked file, or a
    // split Way's own file (ADR 0056). `text` rather than
    // a copy of `sourceUri` so a KMZ lands as the KML it contains: the staged
    // original is a zip, `writeAsStringAsync` is UTF-8, and Logjam GPS does not
    // read a KMZ's bundled assets anyway — so the text it parsed IS the most
    // faithful original it can honestly offer.
    // ponytail: text-only. A KMZ's icons/overlays are dropped; keeping the zip
    // needs a binary-safe SAF write, do it when someone asks for those assets
    // back.
    await FileSystem.writeAsStringAsync(sourceUriStored, text);

    // The ORIGINAL is what uploads, never the GeoJSON beside it: the
    // derivation is lossy (only `name` and `coordTimes` survive), so a second
    // device rebuilding from it would hold strictly less than this one does.
    // The GeoJSON stays a local convenience, re-derivable from the bytes.
    const mediaId = await createStandaloneMediaLocal({
      filePath: sourceUriStored,
      // A track's own name can hold a path separator or a leading dot.
      filename: exportFilename(name, format, "import"),
      mediaType: MIME_BY_FORMAT[format],
      origin: "import",
      displayName: name,
      // A local guess so the line draws before the upload lands; the server
      // reassigns authoritatively at confirm (see finalizeConfirmed).
      color: pickImportColor(
        [
          ...(await listStandaloneMedia("import")),
          ...(await listStandaloneMedia("track")),
        ].map((m) => m.color),
      ),
      metadata: vectorImportMetadata(parsed),
    });
    await upsertImportViewState({
      mediaId,
      visible: true,
      path: fileUri.replace(/^file:\/\//, ""),
      sourcePath: sourceUriStored.replace(/^file:\/\//, ""),
      sentBy,
    });
    const record = await getVectorImport(mediaId);
    if (!record)
      throw new Error("Import row vanished immediately after writing it");
    return record;
  } catch (err) {
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    await FileSystem.deleteAsync(sourceUriStored, { idempotent: true }).catch(
      () => {},
    );
    throw err;
  }
}

/**
 * Extension → MIME, inverted from the shared table rather than restated: two
 * lists that must agree are one declaration (root AGENTS.md). A format the
 * server does not accept cannot appear here, because it would have no entry.
 */
const MIME_BY_FORMAT: Record<ImportFileFormat, string> = Object.fromEntries(
  TRACK_MIME_TYPES.map((mime) => [MEDIA_EXTENSION_BY_MIME[mime], mime]),
) as Record<ImportFileFormat, string>;

/**
 * The stored original's extension: the picked file's own, narrowed to the
 * three the parser accepts so nothing user-supplied reaches a filesystem path.
 * A KMZ is stored as the KML extracted from it (see parseAndStore).
 */
function sourceExtension(sourceName: string): ImportFileFormat {
  const lower = sourceName.toLowerCase();
  if (lower.endsWith(".gpx")) return "gpx";
  if (lower.endsWith(".kml") || lower.endsWith(".kmz")) return "kml";
  return "geojson";
}

export async function pickVectorFile(): Promise<DocumentPicker.DocumentPickerAsset | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    // GPX/KML MIME types are inconsistent across Android file providers —
    // accept everything and let the extension-dispatching parser decide.
    type: "*/*",
    copyToCacheDirectory: true,
    multiple: false,
  });
  return picked.canceled || picked.assets.length === 0
    ? null
    : picked.assets[0];
}

/**
 * Pick → parse → upload straight into a plan: the file is the plan's and
 * nothing of it stays on the phone or in the account. Online only. A KMZ goes
 * up as the KML inside it, as the account's import keeps it.
 */
export async function importVectorFileIntoPlan(
  planId: string,
): Promise<{ status: "added"; name: string } | { status: "cancelled" }> {
  const asset = await pickVectorFile();
  if (!asset) return { status: "cancelled" };
  // The size check is `importVectorSource`'s, for the same reason.
  const staged = await stageIncomingFile({
    uri: asset.uri,
    maxBytes: MAX_IMPORT_FILE_BYTES,
    tooLargeMessage: IMPORT_ERRORS.tooLarge,
    scratchName: `vector-incoming-${randomId()}`,
  });
  const upload = await scratchFileUri(`plan-import-${randomId()}`);
  try {
    const { sourceName, text } = await readVectorText(staged.uri, asset.name);
    const parsed = parseVectorImport(sourceName, text);
    const format = sourceExtension(sourceName);
    const name = vectorImportName(parsed, asset.name, null);
    await FileSystem.writeAsStringAsync(upload, text);
    await uploadPlanFile(planId, {
      uri: upload,
      sizeBytes: await fileSizeBytes(upload),
      filename: `${name}.${format}`,
      mediaType: MIME_BY_FORMAT[format],
      displayName: name,
      metadata: vectorImportMetadata(parsed),
    });
    return { status: "added", name };
  } finally {
    for (const path of [staged.scratch, upload])
      if (path)
        await FileSystem.deleteAsync(path, { idempotent: true }).catch(
          () => {},
        );
  }
}

/**
 * Make sure an import's bytes are on THIS phone, deriving the GeoJSON the map
 * draws from.
 *
 * A file imported on another device arrives as a row long before its bytes do
 * (rows sync eagerly, blobs are fetched on demand), so this is the step
 * between "it is in your list" and "it is on your map". Returns the GeoJSON
 * path, or null when the file could not be fetched — offline, most often,
 * which is not an error worth a dialog on a screen full of other files.
 *
 * Idempotent and safe to call on every render pass: it short-circuits the
 * moment the derived file exists.
 */
export async function ensureImportOnDevice(
  mediaId: string,
): Promise<string | null> {
  const existing = await getVectorImport(mediaId);
  if (!existing) return null;
  if (existing.path) {
    const info = await FileSystem.getInfoAsync(`file://${existing.path}`);
    if (info.exists) return existing.path;
  }

  // The ORIGINAL is the media blob; the GeoJSON is derived from it here, the
  // same way the importing device derived its own.
  const sourceUri = await ensureDisplayCached(mediaId);
  if (!sourceUri) return null;

  const media = await getMediaById(mediaId);
  if (!media) return null;
  const text = await FileSystem.readAsStringAsync(sourceUri);
  const parsed = parseVectorImport(media.filename ?? "import.geojson", text);

  await FileSystem.makeDirectoryAsync(IMPORTS_DIR, { intermediates: true });
  const fileUri = `${IMPORTS_DIR}${mediaId}.geojson`;
  await FileSystem.writeAsStringAsync(
    fileUri,
    JSON.stringify({ type: "FeatureCollection", features: parsed.features }),
  );
  const path = fileUri.replace(/^file:\/\//, "");
  await upsertImportViewState({
    mediaId,
    visible: existing.visible,
    path,
    sourcePath: sourceUri.replace(/^file:\/\//, ""),
    sentBy: existing.sentBy,
  });
  return path;
}

/**
 * Delete an import everywhere: the media row (which syncs, so it goes from
 * every device), this phone's view state, and the derived GeoJSON.
 *
 * The ORIGINAL is not deleted here — it is the media row's cached blob, and
 * `deleteMediaLocal`'s op owns unlinking it along with the server row. Deleting
 * it twice is harmless; deleting it here and then failing to delete the row
 * would leave an upload pointing at bytes that are gone.
 */
export async function deleteVectorImport(id: string): Promise<void> {
  const media = await getMediaById(id);
  const view = await deleteImportViewState(id);
  if (media) await deleteMediaLocal(media);
  if (view?.path) {
    await FileSystem.deleteAsync(`file://${view.path}`, {
      idempotent: true,
    }).catch(() => {});
  }
}
