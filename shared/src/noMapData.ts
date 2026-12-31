// Where Logjam has no map data: the ground outside every region's border, while
// the world itself declares none. Both clients wash it with the page colour
// and, with no region on screen, say so in words. A world that declares an
// archive answers everywhere, so all of it goes quiet with no change here.
// Guard: `noMapData.test.ts`.
import { t } from "./i18n.js";
import {
  declaresAnything,
  REGIONS,
  WORLD,
  type Region,
  type Ring,
} from "./regions.js";

type Position = [lon: number, lat: number];
export type Shade = {
  type: "Feature";
  properties: Record<string, never>;
  geometry: { type: "MultiPolygon"; coordinates: Position[][][] };
};

// Web Mercator's own latitude limit.
const MERCATOR_LIMIT = 85.06;

/** The widest or tallest one shade polygon is, in degrees. */
const SHADE_PIECE = 30;

/** Lighter than Logjam GPS's offline wash (0.6): a worldwide map drawn under it
 *  is still one a person reads. */
export const NO_MAP_DATA_OPACITY = 0.35;

/** A line across a band, as its latitude at the band's west and east edges. */
type Across = readonly [atWest: number, atEast: number];
const middle = ([atWest, atEast]: Across) => (atWest + atEast) / 2;
const between = (from: number, to: number, share: number) =>
  share === 1 ? to : from + (to - from) * share;

/** Where `ring` crosses the band, south to north. */
function crossings(ring: Ring, west: number, east: number): Across[] {
  return ring
    .flatMap(([lonA, latA], i): Across[] => {
      const [lonB, latB] = ring[(i + 1) % ring.length]!;
      if (Math.min(lonA, lonB) > west || Math.max(lonA, lonB) < east) return [];
      if (lonA === lonB) return [];
      const at = (lon: number) =>
        latA === latB
          ? latA
          : latA + ((latB - latA) * (lon - lonA)) / (lonB - lonA);
      return [[at(west), at(east)]];
    })
    .sort((a, b) => middle(a) - middle(b));
}

/**
 * Everywhere outside `rings`, over the whole world. With no rings it is the
 * whole world. Longitudes are in [-180, 180].
 *
 * Built as DISJOINT pieces, not a world polygon with a hole per ring: rings
 * that overlap give the triangulation overlapping holes, and it leaves a wedge
 * unshaded. No piece is over `SHADE_PIECE`: a fill polygon spanning 360° of
 * longitude failed to render on a phone.
 *
 * Method: cut the world into bands at every vertex. Inside one, each ring is a
 * set of spans from edge to edge; merge them, and the gaps are the band's
 * share. Each piece is [sw, se, ne, nw, sw].
 */
// ponytail: where two overlapping rings cross inside a band, the piece follows
// one of them, off by a sliver no wider than the band. Cut at crossings too if
// two regions' borders ever show it.
export function shadeOutside(rings: readonly Ring[]): Shade {
  const lons = rings.flat().map(([lon]) => lon);
  const cuts = [
    ...new Set([-180, 180, ...lons.filter((lon) => Math.abs(lon) < 180)]),
  ].sort((a, b) => a - b);

  const coordinates: Position[][][] = [];
  const add = (west: number, east: number, south: Across, north: Across) => {
    const columns = Math.ceil((east - west) / SHADE_PIECE);
    const rows = Math.ceil(
      Math.max(north[0] - south[0], north[1] - south[1]) / SHADE_PIECE,
    );
    const corner = (column: number, row: number): Position => {
      const across = column / columns;
      return [
        between(west, east, across),
        between(
          between(south[0], south[1], across),
          between(north[0], north[1], across),
          row / rows,
        ),
      ];
    };
    for (let i = 0; i < columns; i++)
      for (let j = 0; j < rows; j++)
        coordinates.push([
          [
            corner(i, j),
            corner(i + 1, j),
            corner(i + 1, j + 1),
            corner(i, j + 1),
            corner(i, j),
          ],
        ]);
  };

  const clamp = (lat: number) =>
    Math.max(-MERCATOR_LIMIT, Math.min(MERCATOR_LIMIT, lat));
  for (let i = 0; i < cuts.length - 1; i++) {
    const west = cuts[i]!;
    const east = cuts[i + 1]!;
    const spans = rings
      .flatMap((ring) => {
        const lines = crossings(ring, west, east).map(
          ([a, b]): Across => [clamp(a), clamp(b)],
        );
        return lines.flatMap((south, k) =>
          k % 2 === 0 ? [{ south, north: lines[k + 1]! }] : [],
        );
      })
      .sort((a, b) => middle(a.south) - middle(b.south));

    let cursor: Across = [-MERCATOR_LIMIT, -MERCATOR_LIMIT];
    for (const { south, north } of spans) {
      if (middle(south) > middle(cursor)) add(west, east, cursor, south);
      if (middle(north) > middle(cursor)) cursor = north;
    }
    if (middle(cursor) < MERCATOR_LIMIT)
      add(west, east, cursor, [MERCATOR_LIMIT, MERCATOR_LIMIT]);
  }
  return {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates },
  };
}

/** The ground to wash, or null where the world declares data of its own. */
export function noMapDataShade(
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): Shade | null {
  return declaresAnything(world)
    ? null
    : shadeOutside(regions.flatMap((region) => region.borders));
}

/** What a map says with no region on screen (`regionInView` is null). */
export function noMapDataNotice(regions: readonly Region[] = REGIONS): string {
  const covered = regions.map((region) => region.fullName).join(", ");
  return t`Logjam has no map data here. It covers ${covered}.`;
}
