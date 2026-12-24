// Whether saved map regions already hold a place's or a way's ground, for the
// coverage line on their pages and the plan's "Map downloaded" pill.
import {
  lonBoxWithin,
  lonMid,
  lonNear,
  lonWithin,
  NSW_STYLE,
  regionInView,
  type LonLatBox,
} from "@logjam/shared";

import { boundsView } from "../map/basemapMeta";
import { unsavedShade, withinTheWorld, type SavedBox } from "../map/savedEdges";
import {
  bboxOnScreen,
  holdsBasemap,
  outOfDateSave,
  type MapArtifact,
} from "../map/sourceResolver";

type Bbox = [number, number, number, number];
type Region = Pick<MapArtifact, "kind" | "bbox">;
type Point = [lon: number, lat: number];

/** The longest stretch of a way checked in one step, in degrees (~1 km). */
const LEG_STEP_DEGREES = 0.01;

// A saved region's box may run past 180° (it was framed on a map panned past
// the line); a point's longitude is always in [-180, 180].
const holds = (region: Bbox, [lon, lat]: Point) =>
  lonWithin(lon, region[0], region[2]) && region[1] <= lat && region[3] >= lat;

function savedBoxes(regions: readonly Region[]): Bbox[] {
  return regions.flatMap(({ kind, bbox }) =>
    kind === "basemap-region" && bbox ? [bbox] : [],
  );
}

/**
 * The saved files that hold `basemapId`'s map over `bbox`: for the vector map
 * only the clips cut from the archive of the region the box is in, which is
 * what the map draws there (`holdsBasemap`). Guard:
 * `coveredByOfflineMaps.test.ts` ("heldBasemapIn").
 */
export function heldBasemapIn(
  artifacts: readonly MapArtifact[],
  basemapId: string,
  bbox: Bbox,
): MapArtifact[] {
  const region = regionInView(boundsView(bbox));
  return artifacts.filter((a) => holdsBasemap(a, basemapId, region));
}

/** Whether `bbox` (west, south, east, north, edges included) is held by one
 *  saved region, or by several that together hold its corners and centre. */
// ponytail: five points, so a hole between regions that misses all of them
// still reads as covered; a tile-grid check if that turns up.
export function coveredByOfflineMaps(
  bbox: Bbox,
  regions: readonly Region[],
): boolean {
  const [west, south, east, north] = bbox;
  const boxes = savedBoxes(regions);
  if (
    boxes.some(
      (box) =>
        lonBoxWithin(box[0], box[2], west, east) &&
        box[1] <= south &&
        box[3] >= north,
    )
  )
    return true;
  const samples: Point[] = [
    [west, south],
    [west, north],
    [east, south],
    [east, north],
    [lonMid(west, east), (south + north) / 2],
  ];
  return samples.every((point) => boxes.some((box) => holds(box, point)));
}

/** Whether every point along a way lies in some saved region: each vertex, and
 *  evenly spaced points on any leg longer than a step, so two regions that
 *  tile the way together count. */
export function routeCoveredByOfflineMaps(
  points: readonly Point[],
  regions: readonly Region[],
): boolean {
  const boxes = savedBoxes(regions);
  const covered = (point: Point) => boxes.some((box) => holds(box, point));
  for (let i = 0; i < points.length; i++) {
    if (!covered(points[i])) return false;
    if (i === 0) continue;
    const [lon0, lat0] = points[i - 1];
    // The leg runs the short way round: this vertex in the world copy nearest
    // the last, so a leg over the date line is not read as 360 degrees long.
    const lon1 = lonNear(points[i][0], lon0);
    const lat1 = points[i][1];
    const parts = Math.ceil(
      Math.max(Math.abs(lon1 - lon0), Math.abs(lat1 - lat0)) / LEG_STEP_DEGREES,
    );
    for (let part = 1; part < parts; part++) {
      const t = part / parts;
      if (!covered([lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t]))
        return false;
    }
  }
  return points.length > 0;
}

/** How far past the view, as a share of its size, saved ground must reach
 *  before the map switches to it: a small pan over an edge then doesn't flip
 *  the source back and forth. */
const SWITCH_MARGIN = 0.15;

/**
 * Whether the view lies wholly inside ground covered by up-to-date NSW saves,
 * where the NSW vector map is drawn from the phone even online
 * (`ResolveContext.nswFromSave`). Entering asks for `SWITCH_MARGIN` beyond the
 * view; staying only for the view, so the saved file is never drawn past its
 * ground. Guard: `coveredByOfflineMaps.test.ts` ("viewInSavedNsw").
 */
export function viewInSavedNsw(
  artifacts: readonly MapArtifact[],
  view: LonLatBox,
  wasSaved: boolean,
): boolean {
  const saves = artifacts.filter(
    (a) =>
      a.kind === "basemap-region" &&
      a.logicalKey === NSW_STYLE.sourceId &&
      !outOfDateSave(a),
  );
  const margin = wasSaved ? 0 : SWITCH_MARGIN;
  const dx = (view.east - view.west) * margin;
  const dy = (view.north - view.south) * margin;
  const [west, south, east, north]: SavedBox = [
    view.west - dx,
    view.south - dy,
    view.east + dx,
    view.north + dy,
  ];
  // The samples answer across the 180° line; the unsaved rectangles find the
  // hole between saves that the samples miss. Both sides of that comparison in
  // [-180, 180], whichever turn of the world the view is on.
  if (!coveredByOfflineMaps([west, south, east, north], saves)) return false;
  const rings = (
    unsavedShade(saves.flatMap((a) => (a.bbox ? withinTheWorld(a.bbox) : [])))
      .geometry as GeoJSON.MultiPolygon
  ).coordinates;
  return withinTheWorld([west, south, east, north]).every(([w, s, e, n]) =>
    rings.every(
      ([ring]) =>
        ring![0]![0]! >= e ||
        ring![2]![0]! <= w ||
        ring![0]![1]! >= n ||
        ring![2]![1]! <= s,
    ),
  );
}

/** Whether an out-of-date NSW save shows in the view: one on screen, where the
 *  view is not wholly inside newer ones (which draw over it). */
export function staleNswInView(
  artifacts: readonly MapArtifact[],
  view: LonLatBox,
): boolean {
  return (
    artifacts.some((a) => outOfDateSave(a) && bboxOnScreen(a.bbox, view)) &&
    !viewInSavedNsw(artifacts, view, true)
  );
}
