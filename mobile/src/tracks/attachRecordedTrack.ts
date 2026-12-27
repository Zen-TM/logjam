import * as FileSystem from "expo-file-system/legacy";
import { trackPointsToGpx, type RecordedTrackPoint } from "@logjam/shared";

import { scratchFileUri } from "../offline/localStores";
import { attachMediaLocal } from "../sync/mediaUpload";
import { getTrack, listTrackPoints, type Track } from "./tracksDb";

/** A recording's GPX copy: its name and bytes, which is how a copy that names
 *  no recording is recognised again (`isWayOnTrip`). */
export function recordedTripFile(name: string, points: RecordedTrackPoint[]) {
  const text = trackPointsToGpx(name, points);
  return {
    filename: `${name}.gpx`,
    sizeBytes: new TextEncoder().encode(text).length,
    text,
  };
}

/**
 * Attach a recording to a place or a trip as a GPX file. A local write: the
 * file is queued for upload, so it works with no signal.
 *
 * Shared by the attachment strip ("From a recorded track") and the trip form
 * ("Log a trip" on a track), so the two cannot disagree about what an attached
 * recording is.
 *
 * A GPX of a recorded track is the densest coordinate artefact Logjam GPS
 * produces — a timestamped trace of a whole descent. It is scratch: it exists
 * only until `attachMediaLocal` has copied it into media-cache/, so it goes in
 * the wiped scratch dir AND is deleted here (the GeoPDF pipeline's contract).
 *
 * On a trip the copy names its recording (`sourceMediaId`), so the recording
 * stops offering "Log a trip". The id is the recording's account copy, minted
 * when it was backed up at finish and used as the server's id for it, so it is
 * known before the upload and works offline; it is read from the track's row
 * now rather than from the caller's copy, which may predate the backup. A
 * recording whose backup failed has none yet, and its copy goes unlinked.
 *
 * Resolves false for a recording with too few points to be a line; throws on a
 * failure, with an error whose message may carry the track's name, so a caller
 * says its own words.
 */
export async function attachRecordedTrack(
  linkedType: "place" | "tripLog",
  linkedId: string,
  track: Pick<Track, "id" | "name">,
): Promise<boolean> {
  let scratch: string | null = null;
  try {
    const points = await listTrackPoints(track.id);
    if (points.length < 2) return false;
    // Written out as GPX, the shape both clients already read: the attachment
    // shows on the Logjam Web trip and on the map, and the file is one the user
    // can open anywhere. The local recording is left untouched.
    scratch = await scratchFileUri(`${track.id}.gpx`);
    const file = recordedTripFile(track.name, points);
    await FileSystem.writeAsStringAsync(scratch, file.text);
    const sourceMediaId =
      linkedType === "tripLog"
        ? ((await getTrack(track.id))?.mediaId ?? undefined)
        : undefined;
    await attachMediaLocal(
      linkedType,
      linkedId,
      {
        uri: scratch,
        mimeType: "application/gpx+xml",
        fileName: file.filename,
      },
      sourceMediaId,
    );
    return true;
  } finally {
    if (scratch) {
      await FileSystem.deleteAsync(scratch, { idempotent: true }).catch(
        console.error,
      );
    }
  }
}
