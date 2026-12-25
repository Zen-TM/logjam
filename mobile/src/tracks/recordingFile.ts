// A recording made on another device, read back from its file: the points this
// phone doesn't hold in its own database.
//
// PRIVACY: precise location history. Held only while a panel or an export
// needs it, never logged.
import * as FileSystem from "expo-file-system/legacy";
import {
  importedFeaturesToSeries,
  parseVectorImport,
  type TrackSeriesPoint,
} from "@logjam/shared";

import { exportTrack, type ExportFormat } from "../fileExport";
import { ensureDisplayCached } from "../sync/mediaCache";
import { notifyMirrorChanged } from "../sync/syncDb";

type RecordingFile = {
  id: string;
  filename: string | null;
  localDisplayPath: string | null;
};

/** Fetched once if it isn't on this phone; throws when it can't be. */
export async function readRecordingFile(
  file: RecordingFile,
): Promise<TrackSeriesPoint[]> {
  const uri = await ensureDisplayCached(file.id);
  if (uri === null) throw new Error("The recording's file isn't here.");
  // Fetched just now: whoever asks for a connection first can stop.
  if (file.localDisplayPath === null) notifyMirrorChanged();
  const text = await FileSystem.readAsStringAsync(uri);
  return importedFeaturesToSeries(
    parseVectorImport(file.filename ?? "track.gpx", text).features,
  );
}

/** As `exportTrack` writes one made here, under the name it has now. */
export async function exportRecordingFile(
  file: RecordingFile,
  name: string,
  format: ExportFormat,
): Promise<string | null> {
  const points = (await readRecordingFile(file)).flatMap((point) =>
    point.timestampMs === null
      ? []
      : [{ ...point, timestampMs: point.timestampMs, accuracyM: null }],
  );
  if (points.length === 0) throw new Error("The recording has no points.");
  return exportTrack({ name, points }, format);
}
