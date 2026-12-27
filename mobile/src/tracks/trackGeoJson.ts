// Pure: stored track points → GeoJSON for MLRN. Segments become separate
// line strings so the rendered track breaks across pause gaps instead of
// drawing a teleport line.
import { splitAtGaps, type RecordedTrackPoint } from "@logjam/shared";

type TrackPart = {
  type: "Feature";
  geometry: { type: "MultiLineString"; coordinates: [number, number][][] };
  /** Drawn dotted: the phone moved here and stored nothing. */
  properties: { gap: boolean };
};

export type TrackShape = {
  type: "FeatureCollection";
  features: [recorded: TrackPart, gaps: TrackPart];
};

export function trackPointsToShape(points: RecordedTrackPoint[]): TrackShape {
  const segments: RecordedTrackPoint[][] = [];
  for (const point of points) {
    const last = segments.at(-1);
    if (last && last[0]!.segment === point.segment) last.push(point);
    else segments.push([point]);
  }
  // A 1-point segment cannot render as a line: the split drops it.
  const parts = segments.map((segment) =>
    splitAtGaps(
      segment.map((point): [number, number] => [point.lon, point.lat]),
      segment.map((point) => point.timestampMs),
    ),
  );
  const part = (
    coordinates: [number, number][][],
    gap: boolean,
  ): TrackPart => ({
    type: "Feature",
    geometry: { type: "MultiLineString", coordinates },
    properties: { gap },
  });
  return {
    type: "FeatureCollection",
    features: [
      part(
        parts.flatMap(({ recorded }) => recorded),
        false,
      ),
      part(
        parts.flatMap(({ gaps }) => gaps),
        true,
      ),
    ],
  };
}
