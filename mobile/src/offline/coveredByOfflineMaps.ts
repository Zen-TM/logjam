// Whether saved map regions already hold a place's or a way's ground, for the
// coverage line on their pages and the plan's "Map downloaded" pill.
import {
  lonBoxWithin,
  lonMid,
  lonNear,
  lonWithin,
  NSW_STYLE,
  regionInView,
  SHARPENED_SOURCE_PREFIX,
  WORLD,
  type LonLatBox,
  type Region as MapRegion,
} from "@logjam/shared";

import { boundsView } from "../map/basemapMeta";
import { unsavedShade, withinTheWorld } from "../map/savedEdges";
import {
  AREA_CLIP_KIND,
  bboxOnScreen,
  holdsBasemap,
  holdsContours,
  holdsHillshade,
  holdsSlope,
  outOfDateSave,
  type MapArtifact,
  type ResolveContext,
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
  if (boxes.some((box) => boxHolds(box, bbox))) return true;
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

/** The ground asked for: the view, and `SWITCH_MARGIN` past it to switch to a
 *  save it is not drawn from yet (`staying` false). */
function askedOf(view: LonLatBox, staying: boolean): Bbox {
  const margin = staying ? 0 : SWITCH_MARGIN;
  const dx = (view.east - view.west) * margin;
  const dy = (view.north - view.south) * margin;
  return [view.west - dx, view.south - dy, view.east + dx, view.north + dy];
}

const boxHolds = (box: Bbox, [west, south, east, north]: Bbox) =>
  lonBoxWithin(box[0], box[2], west, east) &&
  box[1] <= south &&
  box[3] >= north;

/**
 * The one saved file, of those `holds` accepts, that wholly holds the view, by
 * its id: what our vector map and the terrain layers are drawn from online. One,
 * not several that hold it together: overlapping clips of a vector map draw
 * their labels twice. The one drawn now (`was`) is kept while it holds the
 * view. Guard: `coveredByOfflineMaps.test.ts` ("savedClipOver").
 */
export function savedClipOver(
  artifacts: readonly MapArtifact[],
  holds: (artifact: MapArtifact) => boolean,
  view: LonLatBox,
  was: string | null,
): string | null {
  const covers = (a: MapArtifact) =>
    a.bbox != null && holds(a) && boxHolds(a.bbox, askedOf(view, a.id === was));
  const kept = artifacts.find((a) => a.id === was);
  if (kept && covers(kept)) return kept.id;
  return artifacts.find(covers)?.id ?? null;
}

/**
 * Whether saves together hold all of `box`. The samples answer across the 180°
 * line; the unsaved rectangles find the hole between saves that the samples
 * miss. Both sides of that comparison in [-180, 180], whichever turn of the
 * world the view is on.
 */
function whollyCovered(
  box: Bbox,
  saves: readonly Pick<MapArtifact, "bbox">[],
): boolean {
  const boxes = saves.flatMap(({ bbox }) => (bbox ? [bbox] : []));
  const regions = boxes.map((bbox) => ({
    kind: "basemap-region" as const,
    bbox,
  }));
  if (!coveredByOfflineMaps(box, regions)) return false;
  const rings = (
    unsavedShade(boxes.flatMap((b) => withinTheWorld(b)))
      .geometry as GeoJSON.MultiPolygon
  ).coordinates;
  return withinTheWorld(box).every(([w, s, e, n]) =>
    rings.every(
      ([ring]) =>
        ring![0]![0]! >= e ||
        ring![2]![0]! <= w ||
        ring![0]![1]! >= n ||
        ring![2]![1]! <= s,
    ),
  );
}

/** The terrain layers drawn from a save online. */
export type SavedTerrainLayer = "contours" | "hillshade" | "slope";

const TERRAIN_SAVES = {
  contours: { holds: holdsContours, archive: "contours" },
  hillshade: { holds: holdsHillshade, archive: "heights" },
  slope: { holds: holdsSlope, archive: "slope" },
} as const;

/**
 * The saved clip a terrain layer is drawn from online (`savedClipOver`), or
 * null for the CDN. Null too while part of a sharpened area of the user's is in
 * view and not saved: they made it, and the save would hide it (one that blocks
 * supersede, tier 2, is not drawn over them). A public LiDAR block the
 * save lacks does not count; Update fetches it. Guard:
 * `coveredByOfflineMaps.test.ts` ("savedTerrainOver").
 */
export function savedTerrainOver(
  layer: SavedTerrainLayer,
  region: MapRegion | null,
  ctx: Pick<ResolveContext, "artifacts" | "sharpenedAreas">,
  view: LonLatBox | null,
  was: string | null,
): string | null {
  if (!region || !view) return null;
  const { holds, archive } = TERRAIN_SAVES[layer];
  const clip = savedClipOver(
    ctx.artifacts,
    (a) => holds(a, [region]),
    view,
    was,
  );
  if (clip === null) return null;
  const screens = withinTheWorld([
    view.west,
    view.south,
    view.east,
    view.north,
  ]);
  const hidden = (ctx.sharpenedAreas ?? []).some((area) => {
    if (area.tier === 2 || (layer === "contours" && !area.contours))
      return false;
    // A save clips an area to its own frame, so the part in view is asked for.
    const clips = ctx.artifacts.filter(
      (a) =>
        a.kind === AREA_CLIP_KIND[archive] &&
        a.logicalKey === `${SHARPENED_SOURCE_PREFIX}${area.id}`,
    );
    const [west, south, east, north] = area.coverage;
    return screens.some(([w, s, e, n]) => {
      const seen: Bbox = [
        Math.max(west, w),
        Math.max(south, s),
        Math.min(east, e),
        Math.min(north, n),
      ];
      return (
        seen[0] < seen[2] && seen[1] < seen[3] && !whollyCovered(seen, clips)
      );
    });
  });
  return hidden ? null : clip;
}

/**
 * `ctx` as a terrain layer drawn from the saved `clip` reads it: offline, with
 * no other clip of a region's own archive, so the layer's sources do not
 * change as the view moves inside it. The world's clips stay beside a
 * region's held hillshade, which they shade round (`routeTerrain`). Guard:
 * `coveredByOfflineMaps.test.ts` ("the world's clip under a saved hillshade").
 */
export function savedTerrainCtx(
  ctx: ResolveContext,
  layer: SavedTerrainLayer,
  clip: string | null,
): ResolveContext {
  if (clip === null || ctx.connectivity !== "online") return ctx;
  const { holds } = TERRAIN_SAVES[layer];
  const ofWorld = (a: MapArtifact) => holdsHillshade(a, [ctx.world ?? WORLD]);
  const beside =
    layer === "hillshade" &&
    !ctx.artifacts.some((a) => a.id === clip && ofWorld(a));
  return {
    ...ctx,
    connectivity: "offline",
    artifacts: ctx.artifacts.filter(
      (a) => a.id === clip || !holds(a) || (beside && ofWorld(a)),
    ),
  };
}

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
  return whollyCovered(askedOf(view, wasSaved), saves);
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
