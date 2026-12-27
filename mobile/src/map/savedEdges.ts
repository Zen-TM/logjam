// What Logjam GPS draws to tell saved ground from ground it only has a rough
// picture of. Offline the map shows whatever it can: the saved areas at full
// detail, and outside them the bundled overview and any tile the saved clips
// still hold. A saved clip's low-zoom tiles are whole and reach far past the
// box that was saved (one z4 tile is 22° wide), so what shows outside a box is
// a patchwork whose edges are tile edges and mean nothing. Hiding it behind an
// opaque fill was unreliable at exactly those zooms, and hid every tile the
// phone could still draw; this marks it instead, and hides nothing:
//
//   - a translucent wash over everything OUTSIDE the saved boxes
//     (`unsavedShade`), and
//   - a line round the saved ground (`savedOutline`),
//
// both from `savedGroundBoxes`, so a glance at any zoom says saved or not.
//
// The shade is built as DISJOINT RECTANGLES of the complement, not as a world
// polygon with a hole per box. Holes are the obvious encoding and they do not
// survive contact with reality: two saved areas that overlap (the same ground
// saved at two depths, which is a normal thing to do) give earcut two
// overlapping holes, and it triangulates them into a wedge of unshaded map
// that looks saved. Rectangles of the complement cannot overlap by
// construction. They are also cut into pieces no bigger than `SHADE_PIECE`: a
// single fill polygon spanning 360° of longitude is carried into every tile
// MapLibre builds and failed to render on device. Guard:
// mobile/src/map/savedEdges.test.ts.

import { lonTurn, type Region } from "@logjam/shared";

import {
  drawsTerrain,
  localArtifactUri,
  type MapArtifact,
  type ResolvedTileSource,
} from "./sourceResolver";

/** [west, south, east, north] */
export type SavedBox = [number, number, number, number];

// Web Mercator's own latitude limit.
const MERCATOR_LIMIT = 85.06;

/** The widest or tallest one shade polygon is, in degrees. */
const SHADE_PIECE = 30;

function rectangle(
  west: number,
  south: number,
  east: number,
  north: number,
): GeoJSON.Position[][] {
  return [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
}

/** `[from, to]` cut into pieces of at most SHADE_PIECE, as the cut points. */
function pieces(from: number, to: number): number[] {
  const count = Math.ceil((to - from) / SHADE_PIECE);
  return Array.from({ length: count + 1 }, (_, i) =>
    i === count ? to : from + ((to - from) * i) / count,
  );
}

/**
 * Everywhere the given boxes do NOT cover, over the whole world, as a
 * MultiPolygon. With no boxes it is the whole world: offline with nothing saved
 * here, nothing is saved anywhere on screen.
 *
 * Method: cut the world into vertical bands at every box edge. Inside one band
 * each box either spans it fully or not at all, so the covered latitudes are
 * just a set of intervals — merge them, and the gaps are the band's share of
 * the complement.
 */
export function unsavedShade(boxes: SavedBox[]): GeoJSON.Feature {
  const cuts = [-180, 180];
  for (const [west, , east] of boxes) {
    if (west > -180 && west < 180) cuts.push(west);
    if (east > -180 && east < 180) cuts.push(east);
  }
  const edges = [...new Set(cuts)].sort((a, b) => a - b);

  const polygons: GeoJSON.Position[][][] = [];
  const add = (west: number, south: number, east: number, north: number) => {
    const xs = pieces(west, east);
    const ys = pieces(south, north);
    for (let i = 0; i < xs.length - 1; i++) {
      for (let j = 0; j < ys.length - 1; j++) {
        polygons.push(rectangle(xs[i], ys[j], xs[i + 1], ys[j + 1]));
      }
    }
  };

  for (let i = 0; i < edges.length - 1; i++) {
    const bandWest = edges[i];
    const bandEast = edges[i + 1];

    // Boxes spanning this whole band, as latitude intervals, merged.
    const spans = boxes
      .filter(([west, , east]) => west <= bandWest && east >= bandEast)
      .map(([, south, , north]): [number, number] => [south, north])
      .sort((a, b) => a[0] - b[0]);
    const covered: [number, number][] = [];
    for (const [south, north] of spans) {
      const last = covered[covered.length - 1];
      if (last && south <= last[1]) last[1] = Math.max(last[1], north);
      else covered.push([south, north]);
    }

    // The gaps between (and around) those intervals are unsaved ground.
    let cursor = -MERCATOR_LIMIT;
    for (const [south, north] of covered) {
      if (south > cursor) {
        add(bandWest, cursor, bandEast, Math.min(south, MERCATOR_LIMIT));
      }
      cursor = Math.max(cursor, north);
    }
    if (cursor < MERCATOR_LIMIT)
      add(bandWest, cursor, bandEast, MERCATOR_LIMIT);
  }

  return {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates: polygons },
  };
}

/**
 * The edge of the saved ground, as a MultiLineString: where a box is on one
 * side and nothing saved on the other. Boxes that overlap or touch have no
 * line between them, only round the whole; null with no boxes.
 *
 * Method: cut the plane at every box edge into cells that are each wholly
 * inside or outside the saved ground, then keep each cell side whose two cells
 * differ, joined along its run.
 */
export function savedOutline(boxes: SavedBox[]): GeoJSON.Feature | null {
  if (boxes.length === 0) return null;
  const xs = [...new Set(boxes.flatMap(([w, , e]) => [w, e]))].sort(
    (a, b) => a - b,
  );
  const ys = [...new Set(boxes.flatMap(([, s, , n]) => [s, n]))].sort(
    (a, b) => a - b,
  );
  const saved = (i: number, j: number) =>
    i >= 0 &&
    j >= 0 &&
    i < xs.length - 1 &&
    j < ys.length - 1 &&
    boxes.some(
      ([w, s, e, n]) =>
        w <= xs[i] && e >= xs[i + 1] && s <= ys[j] && n >= ys[j + 1],
    );

  const lines: GeoJSON.Position[][] = [];
  // Horizontal sides: between row j - 1 and row j, a run of columns that differ.
  for (let j = 0; j < ys.length; j++) {
    let start: number | null = null;
    for (let i = 0; i <= xs.length - 1; i++) {
      const edge = i < xs.length - 1 && saved(i, j - 1) !== saved(i, j);
      if (edge && start === null) start = i;
      if (!edge && start !== null) {
        lines.push([
          [xs[start], ys[j]],
          [xs[i], ys[j]],
        ]);
        start = null;
      }
    }
  }
  // Vertical sides: between column i - 1 and column i, a run of rows. Not at
  // the 180° line: it is where a box across it was cut, not an edge of saved
  // ground.
  for (let i = 0; i < xs.length; i++) {
    if (Math.abs(xs[i]) === 180) continue;
    let start: number | null = null;
    for (let j = 0; j <= ys.length - 1; j++) {
      const edge = j < ys.length - 1 && saved(i - 1, j) !== saved(i, j);
      if (edge && start === null) start = j;
      if (!edge && start !== null) {
        lines.push([
          [xs[i], ys[start]],
          [xs[i], ys[j]],
        ]);
        start = null;
      }
    }
  }

  return {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiLineString", coordinates: lines },
  };
}

/**
 * The ground the phone holds at full detail: the saved clips of the basemap
 * being drawn, and every saved Terrain clip, so a save whose basemap clip
 * failed still shows its terrain. A Terrain clip's bounds are the save's box.
 * Only for the map offline: online the basemap is drawn whole and nothing is
 * marked.
 */
export function savedGroundBoxes(
  basemap: readonly ResolvedTileSource[],
  artifacts: readonly MapArtifact[],
  regions?: readonly Region[],
): SavedBox[] {
  return [
    ...basemap.flatMap((r) => {
      if (r.status !== "ok" || r.origin !== "local") return [];
      if (r.savedBoxes) return r.savedBoxes;
      if (r.bounds) return [r.bounds];
      // A clip across the 180° line has no `bounds` to hand a tile source
      // (`localArtifactSource`); its box is still the artifact's.
      const uri = r.url ?? r.tiles?.[0];
      const clip = artifacts.find(
        (a) => a.kind === "basemap-region" && localArtifactUri(a) === uri,
      );
      return clip?.bbox ? [clip.bbox] : [];
    }),
    ...artifacts.flatMap((a) =>
      drawsTerrain(a, regions) && a.bbox ? [a.bbox] : [],
    ),
  ].flatMap(withinTheWorld);
}

/**
 * A box past the 180° line as the two boxes either side of it, so the shade
 * and the outline, which both work in [-180, 180], agree about it. A box is
 * first brought to the turn of the world its west edge is on (a map panned
 * more than once round gives longitudes a turn or more out). A wrapped box,
 * west past east, is not stored: bboxes are written west < east.
 */
export function withinTheWorld([
  west,
  south,
  east,
  north,
]: SavedBox): SavedBox[] {
  const turn = lonTurn(west);
  const [w, e] = [west - turn, east - turn];
  return e > 180
    ? [
        [w, south, 180, north],
        [-180, south, e - 360, north],
      ]
    : [[w, south, e, north]];
}
