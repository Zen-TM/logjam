// What Logjam Web's trip form decides about a way, away from the DOM. A trip
// keeps a way as a COPY of a file on it (the API links a trip's files, never a
// way), so every ADD_WAY source but the pen becomes a File that is uploaded
// onto the draft trip: the original is never touched and survives the trip.
// Logjam GPS's `logs/tripWays.ts` is the same decision over its own mirror.
import {
  ADD_WAY,
  GPX_MIME_TYPE,
  mediaCategory,
  routeTripFile,
  t,
  type MediaItem,
  type StandaloneFile,
} from "@logjam/shared";
import {
  getMediaDownloadUrls,
  uploadMedia,
  type TRoute,
} from "../../placeUtils";
import { generateThumbnail, resolveMediaType } from "../media/mediaFiles";

/** A track file onto a trip. `sourceMediaId` is the recording it copies,
 *  where it copies one. */
export async function uploadTripTrack(
  tripId: string,
  file: File,
  sourceMediaId?: string,
): Promise<MediaItem> {
  const resolved = resolveMediaType(file);
  if (!resolved) throw new Error(t`Unsupported track file.`);
  return uploadMedia({
    linkedType: "tripLog",
    linkedId: tripId,
    file,
    mediaType: resolved.mediaType,
    thumbnail: await generateThumbnail(file, resolved.category),
    sourceMediaId,
  });
}

/** The user's recordings or imports a trip can copy: every route file of that
 *  origin. Unlike a place's slot, a file already on a place is fine, since the
 *  trip takes a copy and leaves the place alone. */
export function tripFiles(
  files: readonly StandaloneFile[],
  origin: StandaloneFile["origin"],
): StandaloneFile[] {
  return files.filter(
    (file) =>
      file.origin === origin && mediaCategory(file.mediaType) === "track",
  );
}

/** A stored file's bytes, as a File to upload again. */
export async function fetchMediaFile(
  mediaId: string,
  filename: string,
): Promise<File> {
  const { items } = await getMediaDownloadUrls([mediaId]);
  const url = items[0]?.displayUrl;
  if (!url) throw new Error("The file could not be fetched.");
  const response = await fetch(url);
  if (!response.ok) throw new Error("The file could not be fetched.");
  return new File([await response.blob()], filename);
}

/** A drawn route's line, written out as the GPX a track upload takes. */
export function routeGpxFile(route: Pick<TRoute, "name" | "points">): File {
  const { text, filename } = routeTripFile(route);
  return new File([text], filename, { type: GPX_MIME_TYPE });
}

/** The picker's steps. Its owner holds the step, so its dialog can name it and
 *  back out of it one layer at a time. */
export type TripWayMode = "sources" | "routes" | "tracks" | "imports";

export function tripWayTitle(mode: TripWayMode): string {
  return {
    sources: ADD_WAY.copy.title,
    routes: ADD_WAY.copy.routeTitle,
    tracks: ADD_WAY.copy.trackTitle,
    imports: ADD_WAY.copy.importTitle,
  }[mode];
}
