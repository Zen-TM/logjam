// Where a recording has no points although the phone moved: a slot canyon with
// no sky, most often. Both clients draw those stretches dotted, so a straight
// line nobody walked doesn't read as a recorded one.
//
// PRIVACY: precise location history. Nothing here logs.
import { haversineMeters } from "./placeGeo.js";

/**
 * Both must be reached. Time alone is a rest (nothing is stored while the
 * phone stays put), and distance alone is a drive, or walking at the slowest
 * recording rate (120 s, about 150 m).
 *
 * ponytail: judged on four recorded canyon days, where they catch the one known
 * outage and draw one of the many long stops dotted. Lower them if real holes
 * stay solid, raise them if stops turn dotted.
 */
export const TRACK_GAP_MIN_MS = 3 * 60_000;
export const TRACK_GAP_MIN_M = 100;

type Position = number[];

/**
 * One line, cut into what was recorded and the straight joins across gaps.
 * `timesMs` runs parallel to `line`; a vertex with no time never makes a gap.
 */
export function splitAtGaps<P extends Position>(
  line: readonly P[],
  timesMs: readonly (number | null | undefined)[],
): { recorded: P[][]; gaps: P[][] } {
  const recorded: P[][] = [];
  const gaps: P[][] = [];
  let run: P[] = [];
  line.forEach((position, i) => {
    const previous = line[i - 1];
    if (previous && isGap(previous, position, timesMs[i - 1], timesMs[i])) {
      if (run.length >= 2) recorded.push(run);
      gaps.push([previous, position]);
      run = [];
    }
    run.push(position);
  });
  if (run.length >= 2) recorded.push(run);
  return { recorded, gaps };
}

function isGap(
  from: Position,
  to: Position,
  fromMs: number | null | undefined,
  toMs: number | null | undefined,
): boolean {
  // Written so an unparseable time (NaN) is no gap either.
  if (fromMs == null || toMs == null || !(toMs - fromMs >= TRACK_GAP_MIN_MS))
    return false;
  return haversineMeters(from[1]!, from[0]!, to[1]!, to[0]!) >= TRACK_GAP_MIN_M;
}

type LineFeature = {
  type: "Feature";
  geometry: { type: string };
  properties: object | null;
};

/**
 * A parsed file's feature as the features to draw: itself when it has no gap,
 * else its recorded part and its gaps, the latter with `gap: true` for the
 * layer filters. Reads the times where either client's parser leaves them:
 * `coordTimes` (`vectorImport.ts`), or togeojson's `coordinateProperties.times`,
 * nested per line for a MultiLineString. A file's times need not match its
 * points (a KML `gx:Track` with fewer `<when>` than `<gx:coord>`), so they count
 * only where there is one for every point.
 */
export function splitFeatureAtGaps<F extends LineFeature>(feature: F): F[] {
  const { type, coordinates } = feature.geometry as {
    type: string;
    coordinates: Position[] | Position[][];
  };
  const { coordTimes, coordinateProperties, ...properties } =
    (feature.properties ?? {}) as {
      coordTimes?: unknown;
      coordinateProperties?: { times?: unknown };
    };
  const times = coordTimes ?? coordinateProperties?.times;
  if (!Array.isArray(times) || times.length !== coordinates?.length)
    return [feature];
  const lines =
    type === "LineString"
      ? [{ line: coordinates as Position[], times }]
      : type === "MultiLineString"
        ? (coordinates as Position[][]).map((line, i) => ({
            line,
            times: times[i] as unknown,
          }))
        : [];
  const parts = lines.map(({ line, times }) =>
    splitAtGaps(
      line,
      Array.isArray(times) && times.length === line.length
        ? times.map((time) =>
            typeof time === "string" ? Date.parse(time) : null,
          )
        : [],
    ),
  );
  const gaps = parts.flatMap((part) => part.gaps);
  if (gaps.length === 0) return [feature];
  const drawn = (coordinates: Position[][], extra: object) =>
    ({
      ...feature,
      geometry: { type: "MultiLineString", coordinates },
      properties: { ...properties, ...extra },
    }) as F;
  return [
    drawn(
      parts.flatMap((part) => part.recorded),
      {},
    ),
    drawn(gaps, { gap: true }),
  ];
}
