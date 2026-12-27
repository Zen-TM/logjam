// The download screen's selection frame, as pure geometry.
//
// The frame is stored as insets in SCREEN pixels from the map view's edges, and
// converted to a geographic bbox with the map's own visible bounds as the
// reference rectangle. That conversion is synchronous — which is the whole
// point: dragging an edge updates the tile count and the size estimate in the
// same frame as the finger moves, where round-tripping through the native
// `getCoordinateFromView` per drag event would lag behind it.
//
// It assumes a NORTH-UP, unpitched map, because `getVisibleBounds` returns the
// axis-aligned box around a rotated view, which no linear mapping can undo. The
// download screen disables rotation and pitch for exactly this reason.
import { tileMetersPerPixel } from "./scaleBarUtils";
import {
  downloadableBasemaps,
  formatGroundStep,
  pointBox,
  REGIONS,
  t,
  vectorIn,
  vectorsTouching,
  type LonLatBox,
  type Region,
  type RegionBbox,
  WORLD,
} from "@logjam/shared";

export type FrameInsets = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type FrameViewport = {
  north: number;
  south: number;
  east: number;
  west: number;
  /** Map view size in the same pixel units as the insets. */
  width: number;
  height: number;
};

export type FrameEdge = "top" | "right" | "bottom" | "left";

/** Nothing smaller than a comfortable thumb-width of map. */
export const MIN_FRAME_PX = 72;

/** Web Mercator y for a latitude (unscaled) — linear in screen space. */
function mercatorY(latitude: number): number {
  return Math.asinh(Math.tan((latitude * Math.PI) / 180));
}

function inverseMercatorY(y: number): number {
  return (Math.atan(Math.sinh(y)) * 180) / Math.PI;
}

/**
 * Frame insets → the area the user has framed. Longitude is linear in x;
 * latitude is linear in *Mercator* y, not in degrees (a 1:1 degree mapping
 * skews the box, and the skew grows with how much of the world is on screen).
 */
export function frameToBbox(
  view: FrameViewport,
  frame: FrameInsets,
): RegionBbox {
  const lonSpan = view.east - view.west;
  const west = view.west + (frame.left / view.width) * lonSpan;
  const east = view.west + ((view.width - frame.right) / view.width) * lonSpan;

  const yNorth = mercatorY(view.north);
  const ySouth = mercatorY(view.south);
  const ySpan = ySouth - yNorth;
  const north = inverseMercatorY(yNorth + (frame.top / view.height) * ySpan);
  const south = inverseMercatorY(
    yNorth + ((view.height - frame.bottom) / view.height) * ySpan,
  );
  return { west, south, east, north };
}

/**
 * The inverse of `frameToBbox`: where the frame has to sit, in this viewport,
 * to describe an area the user chose earlier.
 *
 * Exists so re-opening the area picker shows the box you already have instead
 * of a blank default. Without it the only way to adjust a saved area is to draw
 * it again from scratch, and there is no way at all to SEE which area a filter
 * is currently applying — every other filter shows its own value back.
 *
 * Clamped to the viewport and to MIN_FRAME_PX, so a bbox that is partly (or
 * entirely) off-screen still yields a usable frame rather than handles the user
 * cannot reach. Callers put the camera on the bbox first; the clamp is the
 * fail-safe for when that lands slightly off, not the normal path. Clamping can
 * only ever WIDEN the area, never silently narrow it past what was saved.
 */
export function bboxToFrame(
  view: FrameViewport,
  bbox: RegionBbox,
): FrameInsets {
  const lonSpan = view.east - view.west;
  const yNorth = mercatorY(view.north);
  const ySpan = mercatorY(view.south) - yNorth;

  // A degenerate viewport (zero span) has no mapping to invert; the map has not
  // settled yet, so the opening frame is the honest answer.
  if (lonSpan === 0 || ySpan === 0) return defaultFrameInsets(view);

  const left = ((bbox.west - view.west) / lonSpan) * view.width;
  const right = view.width - ((bbox.east - view.west) / lonSpan) * view.width;
  const top = ((mercatorY(bbox.north) - yNorth) / ySpan) * view.height;
  const bottom =
    view.height - ((mercatorY(bbox.south) - yNorth) / ySpan) * view.height;

  // Opposite insets are clamped as a pair: each is allowed at most whatever the
  // other leaves, minus the minimum frame. Clamping them independently against
  // the full extent lets both edges of one axis cross over each other and
  // produces a negative-width frame.
  const fit = (near: number, far: number, extent: number): [number, number] => {
    const room = Math.max(0, extent - MIN_FRAME_PX);
    const a = Math.min(Math.max(near, 0), room);
    const b = Math.min(Math.max(far, 0), room - a);
    return [a, b];
  };
  const [clampedLeft, clampedRight] = fit(left, right, view.width);
  const [clampedTop, clampedBottom] = fit(top, bottom, view.height);

  return {
    top: clampedTop,
    bottom: clampedBottom,
    left: clampedLeft,
    right: clampedRight,
  };
}

/**
 * Move one edge by a drag delta, keeping the frame inside the view and no
 * smaller than MIN_FRAME_PX. Each handle is a one-dimensional constraint, which
 * is why edges are the handles rather than corners: there is no anchor to track
 * and no aspect ratio to couple, so any shape is reachable — a tall narrow strip
 * for a creek line, a wide short one for a plateau.
 */
export function moveFrameEdge(
  frame: FrameInsets,
  edge: FrameEdge,
  deltaPx: number,
  size: { width: number; height: number },
): FrameInsets {
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, 0), max);
  switch (edge) {
    case "top":
      return {
        ...frame,
        top: clamp(
          frame.top + deltaPx,
          size.height - frame.bottom - MIN_FRAME_PX,
        ),
      };
    case "bottom":
      return {
        ...frame,
        bottom: clamp(
          frame.bottom - deltaPx,
          size.height - frame.top - MIN_FRAME_PX,
        ),
      };
    case "left":
      return {
        ...frame,
        left: clamp(
          frame.left + deltaPx,
          size.width - frame.right - MIN_FRAME_PX,
        ),
      };
    case "right":
      return {
        ...frame,
        right: clamp(
          frame.right - deltaPx,
          size.width - frame.left - MIN_FRAME_PX,
        ),
      };
  }
}

/** Share of the box's size added on each side to a plan's starting area. */
export const START_AREA_PAD = 0.12;

/**
 * The area the download frame starts on for a set of places and ways: their
 * bbox, padded by START_AREA_PAD of its size on each side. The bbox arrives
 * already no smaller than a place's frame (planBbox), so a single place keeps
 * a usable box.
 */
export function startingArea([west, south, east, north]: [
  number,
  number,
  number,
  number,
]): [number, number, number, number] {
  const dx = (east - west) * START_AREA_PAD;
  const dy = (north - south) * START_AREA_PAD;
  return [west - dx, south - dy, east + dx, north + dy];
}

/**
 * The ground the frame starts on: a plan's area when the screen opens on one,
 * else the point the camera opens at. What the first maps are picked from.
 * Guard: `regionFrame.test.ts` ("the ground a save starts on").
 */
export function startBox(
  area: readonly [number, number, number, number] | null,
  center: readonly [number, number],
): LonLatBox {
  if (!area) return pointBox(center[0], center[1]);
  const [west, south, east, north] = area;
  return { west, south, east, north };
}

/**
 * The map the save screen previews when none is chosen: the vector map where
 * the region shown has an archive of it, else the first map the ground offers
 * to save (`downloadable`), else the vector map, which previews nothing.
 * Guard: `regionFrame.test.ts` ("the map previewed by default").
 */
export function defaultPreviewFor(
  region: Region | null,
  downloadable: readonly { id: string }[],
): string {
  return vectorIn(region) ? "protomaps" : (downloadable[0]?.id ?? "protomaps");
}

/**
 * Whether a save of this ground brings any map to look at: one the ground
 * offers to save, or a vector archive, which every save there carries. False
 * where only worldwide online maps are drawn: their providers don't allow a
 * saved copy, and heights and weather alone are not a map. Guard:
 * `regionFrame.test.ts` ("the ground a save brings no map of").
 */
export function savesAMap(
  box: RegionBbox,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): boolean {
  return (
    downloadableBasemaps(box, regions).length > 0 ||
    vectorsTouching(box, regions, world).length > 0
  );
}

/**
 * The maps picked when the screen opens: the one it was opened from if the
 * ground offers it to save, else the first it does offer. Nothing when it was
 * opened from the vector map, which a save brings anyway where the region has
 * a vector archive (`regionClipSpecs`). Guard:
 * `regionFrame.test.ts` ("the ground a save starts on").
 */
export function startPicks(box: LonLatBox, startBasemapId: string): string[] {
  const here = downloadableBasemaps(box);
  if (here.some((entry) => entry.id === startBasemapId))
    return [startBasemapId];
  return startBasemapId === "protomaps"
    ? []
    : here.slice(0, 1).map((entry) => entry.id);
}

/** Opening frame: a generous inset, so all four handles are visible at once. */
export function defaultFrameInsets(size: {
  width: number;
  height: number;
}): FrameInsets {
  const horizontal = Math.round(size.width * 0.12);
  const vertical = Math.round(size.height * 0.16);
  return {
    top: vertical,
    bottom: vertical,
    left: horizontal,
    right: horizontal,
  };
}

/**
 * Ground resolution at the centre of a bbox, for the detail picker's caption.
 * "z16" means nothing on its own; "≈ 2 m per pixel" is the thing a user can
 * actually judge a map against.
 *
 * Re-exported (not reimplemented) from scaleBarUtils.ts's `tileMetersPerPixel`:
 * this screen plans against slippy-tile zooms (256-based), the opposite
 * convention from a MapLibre `camera.zoom` — see that file's header for why
 * a second copy of this formula is how the convention split stops being
 * discoverable.
 */
export { tileMetersPerPixel as metresPerPixel } from "./scaleBarUtils";

/** A detail level named by the ground it resolves: "Fine, 2 m". */
export function detailLabel(zoom: number, latitudeDeg: number): string {
  const metres = tileMetersPerPixel(latitudeDeg, zoom);
  const step = formatGroundStep(metres);
  switch (zoom) {
    case 12:
      return t`Overview, ${step}`;
    case 13:
      return t`Coarse, ${step}`;
    case 14:
      return t`Medium, ${step}`;
    case 15:
      return t`Detailed, ${step}`;
    case 16:
      return t`Fine, ${step}`;
    case 17:
      return t`Very fine, ${step}`;
    case 18:
      return t`Finest, ${step}`;
    default:
      return t`Detail, ${step}`;
  }
}
