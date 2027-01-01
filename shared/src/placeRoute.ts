import { ADD_WAY, WayRefusedError } from "./contracts/addWay.js";
import { plural } from "./i18n.js";
import {
  MAX_ROUTES_PER_PLACE,
  MIN_ROUTE_POINTS,
  ROUTE_NAME_MAX_LENGTH,
  roundCoord,
  simplifyToFit,
  type RoutePoint,
} from "./routeValidation.js";
import { IMPORT_ERRORS, type VectorImportResult } from "./vectorImport.js";

/**
 * Making a place's routes from a recording or a file: a place holds routes and
 * never the file, whose times would tell a sharee when its owner was there.
 * Logjam Web and Logjam GPS both go through here.
 */
export type NewPlaceRoute = { name: string; points: RoutePoint[] };

/** What to say once `count` routes are on the place. */
export function routesAdded(count: number): string {
  return plural(
    count,
    "Route added to this place.",
    "# routes added to this place.",
  );
}

/** A line as a route holds it: no times or elevations, simplified to fit. */
export function routeLine(
  positions: readonly (readonly number[])[],
): RoutePoint[] {
  return simplifyToFit(
    positions.map((p): RoutePoint => [roundCoord(p[0]!), roundCoord(p[1]!)]),
  ).points;
}

/**
 * One route per track of a parsed file, a track's segments joined. A file of
 * one track takes `name`, the file's; several take their own track names.
 * Throws where no track is a line.
 */
export function fileRoutes(
  parsed: VectorImportResult,
  name: string,
): NewPlaceRoute[] {
  const tracks = new Map<
    number | string,
    { name?: string; positions: number[][] }
  >();
  parsed.features.forEach((feature, i) => {
    const { geometry, properties } = feature;
    const lines =
      geometry.type === "LineString"
        ? [geometry.coordinates]
        : geometry.type === "MultiLineString"
          ? geometry.coordinates
          : [];
    if (lines.length === 0) return;
    const key = properties.track ?? `feature ${i}`;
    const track = tracks.get(key) ?? { name: properties.name, positions: [] };
    for (const line of lines)
      for (const position of line) track.positions.push(position);
    tracks.set(key, track);
  });
  const lines = [...tracks.values()].filter(
    (track) => track.positions.length >= MIN_ROUTE_POINTS,
  );
  if (lines.length === 0) throw new WayRefusedError(IMPORT_ERRORS.noLine);
  return lines.map((track, i) => ({
    name: (lines.length === 1
      ? name
      : (track.name ?? `${name} ${i + 1}`)
    ).slice(0, ROUTE_NAME_MAX_LENGTH),
    points: routeLine(track.positions),
  }));
}

/**
 * Add `drafts` to a place holding `held` routes: all of them or none. Too many
 * are refused before anything is written, and a failure part way takes back the
 * ones already in. What can't be taken back is on the place, where it can be
 * removed by hand.
 */
export async function addPlaceRoutes<T>({
  drafts,
  held,
  create,
  remove,
}: {
  drafts: readonly NewPlaceRoute[];
  held: number;
  create: (draft: NewPlaceRoute) => Promise<T>;
  remove: (created: T) => Promise<unknown>;
}): Promise<void> {
  const room = Math.max(0, MAX_ROUTES_PER_PLACE - held);
  if (drafts.length > room) {
    throw new WayRefusedError(
      room === 0
        ? ADD_WAY.copy.routesFull
        : plural(
            drafts.length,
            "This file has # track and the place has room for {0}.",
            "This file has # tracks and the place has room for {0}.",
            room,
          ),
    );
  }
  const created: T[] = [];
  try {
    for (const draft of drafts) created.push(await create(draft));
  } catch (err) {
    for (const route of created) await remove(route).catch(() => {});
    throw err;
  }
}
