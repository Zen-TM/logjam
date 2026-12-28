// Adding routes to a place from a recording or a file. The place never takes
// the file (shared `placeRoute.ts`), and every read here is of the phone's own
// copy, so it works with no signal. Logjam Web's `dialogs/addWayModel.ts` is
// the same over the API.
//
// PRIVACY: track points are precise location history. Never logged.
import * as FileSystem from "expo-file-system/legacy";
import {
  addPlaceRoutes,
  fileRoutes,
  MIN_ROUTE_POINTS,
  parseVectorImport,
  ROUTE_NAME_MAX_LENGTH,
  routeLine,
  t,
  WayRefusedError,
  type NewPlaceRoute,
} from "@logjam/shared";

import { ensureDisplayCached } from "../sync/mediaCache";
import { getMediaById, listMirrorRoutes } from "../sync/mirrorStore";
import { createRouteLocal, deleteRouteLocal } from "../sync/outbox";
import { listTrackPoints } from "../tracks/tracksDb";

/** The one route a recording made on this phone becomes. */
export async function trackRoutes(track: {
  id: string;
  name: string;
}): Promise<NewPlaceRoute[]> {
  const fixes = await listTrackPoints(track.id);
  const points = routeLine(fixes.map(({ lon, lat }) => [lon, lat]));
  if (points.length < MIN_ROUTE_POINTS)
    throw new WayRefusedError(t`That recording is too short to be a route.`);
  return [{ name: track.name.slice(0, ROUTE_NAME_MAX_LENGTH), points }];
}

/** A file's routes, from its text. */
export async function textRoutes(
  uri: string,
  filename: string,
  name: string,
): Promise<NewPlaceRoute[]> {
  const text = await FileSystem.readAsStringAsync(uri);
  return fileRoutes(parseVectorImport(filename, text), name);
}

/**
 * The routes of a file in the account: an import, or a recording made on
 * another device. Read from this phone's copy where it has one, else fetched
 * once. The format comes from the account's filename: a fetched copy's own
 * name has no extension.
 */
export async function storedRoutes(
  mediaId: string,
  name: string,
): Promise<NewPlaceRoute[]> {
  const uri = await ensureDisplayCached(mediaId);
  if (!uri) throw new WayRefusedError(t`Needs a connection to copy`);
  const filename = (await getMediaById(mediaId))?.filename;
  return textRoutes(uri, filename ?? "track.gpx", name);
}

/** Put `drafts` on a place, all of them or none. Resolves to how many. */
export async function addRoutesToPlace(
  placeId: string,
  drafts: readonly NewPlaceRoute[],
): Promise<number> {
  const routes = await listMirrorRoutes();
  await addPlaceRoutes({
    drafts,
    held: routes.filter((route) => route.placeId === placeId).length,
    create: (draft) => createRouteLocal({ ...draft, placeId }),
    remove: deleteRouteLocal,
  });
  return drafts.length;
}
