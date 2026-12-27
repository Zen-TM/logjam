// Save a way — a route or a recorded track — out of Logjam GPS as GPX or KML,
// or hand back an imported file exactly as it arrived.
//
// Serialisation is shared (shared/src/routeExport.ts for an authored route,
// shared/src/trackExport.ts for a recording) so the file a phone writes is
// byte-identical to the one the web downloads. Only the "where does it go"
// part is per-platform, and that is all this file is — which is why it sits
// here rather than under routes/ or tracks/: both own a caller, neither owns
// the writing.
//
// ANDROID uses the Storage Access Framework through expo-file-system's
// Directory API: the user picks a real folder, we write into it, and the file
// lands somewhere they can find with any file manager. Not the legacy
// StorageAccessFramework helpers: they accept only com.android.externalstorage
// trees, so a phone whose picker offers just Downloads (or Drive) rejects a
// valid grant. Guard: fileExport.test.ts. No new native module — expo-sharing
// would mean a fresh dev client build for what SAF already does.
//
// iOS has no SAF equivalent, so export fails loudly there rather than
// pretending. It needs expo-sharing (share sheet, whose "Save to Files" is the
// iOS answer to a folder picker), which is a native dependency and a rebuild —
// a deliberate follow-up, not a silent no-op. When it lands it goes in
// saveExportFile alone and both callers get it at once.
//
// PRIVACY: the written file IS the line through a place, and for a recording
// it is precise timestamped location history. It goes only to the folder the
// user chose; nothing here logs the name, the path, or the geometry.
import { Platform } from "react-native";
import { Directory, File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import {
  exportFilename,
  GEOJSON_MIME_TYPE,
  GPX_MIME_TYPE,
  KML_MIME_TYPE,
  MEDIA_EXTENSION_BY_MIME,
  buildPlaceExport,
  type PlaceTypeName,
  routeToGpx,
  routeToKml,
  trackPointsToGpx,
  trackPointsToKml,
  type ExportFieldLabel,
  type RecordedTrackPoint,
  type TExportFormat,
  type TPlace,
  type RoutePoint,
  t,
} from "@logjam/shared";

// Returned in place of a name when the provider didn't report one. "/" cannot
// be in a file name, so it cannot be mistaken for one; `savedMessage` words it.
const UNNAMED = "/";

/** The toast for a file `saveExportFile` wrote, named or not. */
export function savedMessage(filename: string): string {
  return filename === UNNAMED
    ? t`Saved to the folder you chose.`
    : t`Saved ${filename}.`;
}

// Directory.pickDirectoryAsync rejects with this code when the user backs out.
const PICKER_CANCELLED = "ERR_PICKER_CANCELLED";

export type ExportFormat = "gpx" | "kml";

/** Thrown when the platform can't save a file at all — the caller says so. */
export class ExportUnsupportedError extends Error {
  constructor() {
    super(t`Saving files isn't supported on this device yet.`);
    this.name = "ExportUnsupportedError";
  }
}

// "Name.gpx" -> "Name 2026-11-06 1432.gpx" (local time). A second export lands
// on a new name instead of a clash, because on a clash Android 10 names an
// unknown MIME type "Name.gpx (1)", which no app opens as GPX. Two exports in
// the same minute still clash and get Android's naming. Guard: fileExport.test.ts.
function stampedName(filename: string, now = new Date()): string {
  const dot = filename.lastIndexOf(".");
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}${p(now.getMinutes())}`;
  return `${filename.slice(0, dot)} ${stamp}${filename.slice(dot)}`;
}

/**
 * Write one file to a folder the user picks.
 *
 * Returns the filename actually used on success (or `UNNAMED` when the provider didn't
 * report it), or null when the user backed
 * out of the folder picker — a cancel is not a failure and must not raise an
 * error the caller shows as one.
 */
async function saveExportFile(
  filename: string,
  // Read once a folder is picked: a plan's file can be 30 MB.
  content: string | (() => Promise<Uint8Array<ArrayBuffer>>),
  mimeType: string,
): Promise<string | null> {
  if (Platform.OS !== "android") throw new ExportUnsupportedError();

  let directory: Directory;
  try {
    directory = await Directory.pickDirectoryAsync();
  } catch (err) {
    if ((err as { code?: string }).code === PICKER_CANCELLED) return null;
    throw err;
  }

  // The provider makes the name unique itself: Android's
  // FileSystemProvider.createDocument runs FileUtils.buildUniqueFile, and the
  // Downloads and external-storage providers both extend it. On Android 10 a
  // MIME type its table doesn't know (GPX, GeoJSON) gets the counter after the
  // extension on a clash, "route.gpx (1)"; KML gets "route (1).kml". We used to
  // list the folder and count ourselves, but Directory.list() is a synchronous
  // call on the JS thread, one provider query per child, and on Downloads the
  // children's URIs are opaque ids whose names can't be compared.
  const data = typeof content === "string" ? content : await content();
  const file = directory.createFile(stampedName(filename), mimeType);
  await file.write(data);

  // The real name only when the URI says it. On Downloads the new file's id is
  // a number, so claiming `filename` could name a file that doesn't exist.
  const extension = filename.slice(filename.lastIndexOf("."));
  return file.name.toLowerCase().endsWith(extension.toLowerCase())
    ? file.name
    : UNNAMED;
}

const mimeTypeFor = (format: ExportFormat) =>
  format === "gpx" ? GPX_MIME_TYPE : KML_MIME_TYPE;

/** An authored route: `<rte>` / `<LineString>`, no timestamps. */
export async function exportRoute(
  route: { name: string; points: RoutePoint[] },
  format: ExportFormat,
): Promise<string | null> {
  const content =
    format === "gpx"
      ? routeToGpx(route.name, route.points)
      : routeToKml(route.name, route.points);
  return saveExportFile(
    exportFilename(route.name, format),
    content,
    mimeTypeFor(format),
  );
}

/**
 * A file already on the device, written back out unchanged.
 *
 * The import path's reason for existing: an imported GPX's GeoJSON is a LOSSY
 * derivation, so handing one back as "your file" would quietly drop the
 * descriptions, symbols, extensions and rte/trk distinction the user gave us.
 * The bytes go out as they came in.
 */
export async function exportStoredFile(
  storedPath: string,
  filename: string,
): Promise<string | null> {
  const content = await FileSystem.readAsStringAsync(`file://${storedPath}`);
  return saveExportFile(filename, content, mimeTypeForFilename(filename));
}

/** A plan's file, saved as the bytes it is. */
export async function exportPlanFile(
  uri: string,
  file: { filename: string; mediaType: string },
): Promise<string | null> {
  // The API takes a PDF whatever it is called, and `stampedName` needs a dot.
  const extension = MEDIA_EXTENSION_BY_MIME[file.mediaType] ?? "bin";
  const lower = file.filename.toLowerCase();
  const named =
    lower.endsWith(`.${extension}`) ||
    (extension === "jpg" && lower.endsWith(".jpeg"));
  return saveExportFile(
    named ? file.filename : `${file.filename}.${extension}`,
    () => new File(uri).bytes(),
    file.mediaType,
  );
}

const mimeTypeForFilename = (filename: string) => {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".gpx")) return GPX_MIME_TYPE;
  if (lower.endsWith(".kml")) return KML_MIME_TYPE;
  return GEOJSON_MIME_TYPE;
};

/** A recording: `<trk>` / `<gx:Track>`, timestamps and pause gaps preserved. */
export async function exportTrack(
  track: { name: string; points: RecordedTrackPoint[] },
  format: ExportFormat,
): Promise<string | null> {
  const content =
    format === "gpx"
      ? trackPointsToGpx(track.name, track.points)
      : trackPointsToKml(track.name, track.points);
  return saveExportFile(
    exportFilename(track.name, format, "track"),
    content,
    mimeTypeFor(format),
  );
}

/** A place as GPX, KML, GeoJSON or CSV: the file Logjam Web downloads. */
export async function exportPlace(
  place: TPlace,
  format: TExportFormat,
  defs: ExportFieldLabel[],
  types: PlaceTypeName[],
): Promise<string | null> {
  const { content, mimeType, filename } = buildPlaceExport(
    [place],
    format,
    defs,
    types,
  );
  return saveExportFile(filename, content, mimeType);
}
