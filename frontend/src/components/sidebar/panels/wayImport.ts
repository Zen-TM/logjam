// Importing a file of lines (GPX, KML, GeoJSON) as Ways of kind Import.
//
// The same row Logjam GPS's Saved screen makes: the original file is stored
// untouched as a standalone `import` when one Way holds all of it, and the
// parse only supplies its name and the bounds the list and map need. A split
// Way gets a file of its own (ADR 0056). Parse errors are the parser's static
// strings, so nothing here carries a filename or a coordinate to a log.
import {
  IMPORT_ERRORS,
  exportFilename,
  importDisplayName,
  MEDIA_SIZE_CAPS,
  parseVectorImport,
  writeImportFile,
  type ImportFileFormat,
  type PlannedWay,
  type VectorImportResult,
} from "@logjam/shared";
import { uploadMedia } from "../../../placeUtils";
import { uploadPlanFile } from "../../../plansApi";
import { resolveMediaType } from "../../media/mediaFiles";

/** `putToPresignedUrl`'s messages for a PUT that never got an answer. */
const STORAGE_UNREACHABLE = [
  "Upload failed (network error)",
  "Upload failed (timeout)",
  "Upload stalled",
];

/** What the file picker offers: the formats `parseVectorImport` reads. */
export const WAY_IMPORT_ACCEPT = ".gpx,.kml,.geojson";

/** What `readImportFile` found in a picked file, ready to save as Ways. */
export type ReadImport = {
  file: File;
  mediaType: string;
  /** What the file is written in; a Way split out of it is written the same. */
  format: ImportFileFormat;
  parsed: VectorImportResult;
  /** What the file goes by as one Way. */
  name: string;
};

/** Resolves once the browser has painted what was just rendered. */
export const afterPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve)),
  );

/** Checks and parses a picked file. Parsing is synchronous and long for a big
 *  route: callers show their progress first and `afterPaint` before this. */
export async function readImportFile(
  file: File,
  /** The friend who sent it, whose file name is then what it goes by. */
  sentBy: string | null = null,
): Promise<ReadImport> {
  const resolved = resolveMediaType(file);
  if (resolved?.category !== "track") {
    throw new Error(IMPORT_ERRORS.unsupportedExtension);
  }
  if (file.size > MEDIA_SIZE_CAPS.track)
    throw new Error(IMPORT_ERRORS.tooLarge);

  const parsed = parseVectorImport(file.name, await file.text());
  const extension = file.name.toLowerCase().split(".").pop();
  return {
    file,
    mediaType: resolved.mediaType,
    format: extension === "gpx" || extension === "kml" ? extension : "geojson",
    parsed,
    name: importDisplayName({
      contentName: parsed.name,
      filename: file.name,
      sentBy,
    }),
  };
}

/**
 * Saves one Way of an import: the picked file as it is when `way.features` is
 * null, else a file written for it in the picked file's format. In the plan
 * `planId` when it is for one: the same file, stored in the plan and not the
 * account. Resolves to the new media row's id, or null in a plan.
 */
export async function uploadWay(
  read: ReadImport,
  way: PlannedWay,
  planId?: string,
): Promise<string | null> {
  let file = read.file;
  let mediaType = read.mediaType;
  let { parsed } = read;
  if (way.features) {
    const text = writeImportFile(read.format, way.name, way.features);
    file = new File([text], exportFilename(way.name, read.format, "import"));
    mediaType = resolveMediaType(file)?.mediaType ?? read.mediaType;
    parsed = parseVectorImport(file.name, text);
  }
  const metadata = {
    bbox: parsed.bbox,
    featureCount: parsed.features.length,
    positionCount: parsed.stats.positions,
  };
  try {
    if (planId) {
      await uploadPlanFile(planId, {
        file,
        mediaType,
        displayName: way.name,
        metadata,
      });
      return null;
    }
    return (
      await uploadMedia({
        linkedType: "none",
        linkedId: null,
        origin: "import",
        displayName: way.name,
        metadata,
        file,
        mediaType,
        thumbnail: null,
      })
    ).id;
  } catch (err) {
    // The storage PUT's own failures are `Error`s `messageFromError` can't
    // tell from a bug; the user's next step is the same as for an offline API.
    if (err instanceof Error && STORAGE_UNREACHABLE.includes(err.message)) {
      throw new Error("Network Error");
    }
    throw err;
  }
}

/** Resolves to the name the import goes by: the whole file, as one Way. */
export async function importWayFile(
  file: File,
  planId?: string,
): Promise<string> {
  const read = await readImportFile(file);
  await uploadWay(read, { name: read.name, features: null }, planId);
  return read.name;
}
