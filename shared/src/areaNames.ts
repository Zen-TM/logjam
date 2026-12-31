// Place names read from a saved area's own vector tiles, for searching ground
// no place registry covers (ADR 0034), in the registry's own file shape so
// `searchPlaces` ranks them: there is no second ranking. The tiles are the
// Protomaps basemap's, which carry no waterfall, gorge, valley or ridge.
// Guard: areaNames.test.ts.
import { VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { PMTiles } from "pmtiles";

import {
  PLACE_REGISTRY_ATTRIBUTION,
  PLACE_REGISTRY_FORMAT,
  type PlaceRegistryFile,
} from "./placeRegistry.js";
import { lonLatToTile } from "./mapRegionEstimate.js";
import { wrapLon } from "./placeGeo.js";
import { regionAt, regionsWithRegistry, type Region } from "./regions.js";
import type { SnapArchive } from "./snapTiles.js";

/** Bumped when what a saved area's file holds changes: a phone rebuilds it. */
export const AREA_NAMES_FORMAT = 1;

export type AreaNamesFile = PlaceRegistryFile & { areaFormat: number };

export function isAreaNamesFile(value: unknown): value is AreaNamesFile {
  const file = value as AreaNamesFile | null;
  return (
    file?.areaFormat === AREA_NAMES_FORMAT &&
    file.format === PLACE_REGISTRY_FORMAT &&
    Array.isArray(file.names)
  );
}

// As topo/build_place_registry.py has them: pieces of one creek or street
// further apart than this are two features; coordinates are written in
// 1/COORD_SCALE degrees; and how far a "near" settlement may be.
const MERGE_GAP_DEG = 0.05;
const COORD_SCALE = 100_000;
const NEAR_MAX_DEG = 0.5;
const SETTLEMENT_TIERS: Record<string, number> = {
  "place=city": 0,
  "place=town": 0,
  "place=village": 1,
  "place=suburb": 1,
  "place=hamlet": 2,
  "place=locality": 2,
};
// One feature is often mapped as several kinds under these keys (a street that
// is residential then tertiary, a creek that becomes a river, a lake's label
// beside its point), so they merge by key.
const MERGED_BY_KEY = new Set(["highway", "waterway", "water"]);
// Places on such a line, often with its name, and not a piece of it: they stay
// their own row, as the registry's builder keeps a node apart from a line.
const POINT_KINDS = new Set([
  "highway=trailhead",
  "waterway=waterfall",
  "waterway=dam",
  "waterway=weir",
]);

type Row = {
  name: string;
  kind: string;
  lon: number;
  lat: number;
  west: number;
  south: number;
  east: number;
  north: number;
  alternate: string | null;
};

/** Rows gathered one at a time, a feature that crosses tiles kept once. */
export class NameRows {
  private rows: Row[] = [];
  private byName = new Map<string, Row[]>();

  get size(): number {
    return this.rows.length;
  }

  add(
    name: string,
    kind: string,
    lon: number,
    lat: number,
    alternate: string | null = null,
  ): void {
    const [key] = kind.split("=");
    const group = `${name}\n${MERGED_BY_KEY.has(key) && !POINT_KINDS.has(kind) ? key : kind}`;
    const same = this.byName.get(group);
    const found = same?.find(
      (r) =>
        lon >= r.west - MERGE_GAP_DEG &&
        lon <= r.east + MERGE_GAP_DEG &&
        lat >= r.south - MERGE_GAP_DEG &&
        lat <= r.north + MERGE_GAP_DEG,
    );
    if (found) {
      // ponytail: the row's point stays the first piece's, and two rows that
      // grow into each other stay two; the builder's union-find if either shows.
      found.west = Math.min(found.west, lon);
      found.east = Math.max(found.east, lon);
      found.south = Math.min(found.south, lat);
      found.north = Math.max(found.north, lat);
      found.alternate ??= alternate;
      return;
    }
    const row = {
      name,
      kind,
      lon,
      lat,
      west: lon,
      east: lon,
      south: lat,
      north: lat,
      alternate,
    };
    this.rows.push(row);
    if (same) same.push(row);
    else this.byName.set(group, [row]);
  }

  /** Every row of a file already written, to combine several areas'. */
  addFile(file: PlaceRegistryFile): void {
    const alternates = new Map(file.alternates);
    file.names.forEach((name, i) => {
      this.add(
        name,
        file.kinds[file.kind[i]],
        file.lon[i] / file.coordScale,
        file.lat[i] / file.coordScale,
        alternates.get(i)?.[0] ?? null,
      );
    });
  }

  /** The file, `pause()` awaited every so many rows. */
  async file(pause: () => Promise<void>): Promise<AreaNamesFile> {
    const kinds: string[] = [];
    const settlements = this.rows.flatMap((r, i) => {
      const tier = SETTLEMENT_TIERS[r.kind];
      return tier === undefined ? [] : [{ ...r, i, tier }];
    });
    // The nearest settlement, of the row's own tier or bigger if one is in
    // reach, as the registry's builder picks it.
    const near = (row: Row, self: number) => {
      const tier = SETTLEMENT_TIERS[row.kind] ?? Infinity;
      const shrink = Math.cos((row.lat * Math.PI) / 180);
      let best = -1;
      let bestD = NEAR_MAX_DEG;
      let bestAny = -1;
      let anyD = NEAR_MAX_DEG;
      for (const s of settlements) {
        if (s.i === self) continue;
        const d = Math.hypot((s.lon - row.lon) * shrink, s.lat - row.lat);
        if (d < anyD) [bestAny, anyD] = [s.i, d];
        if (s.tier <= tier && d < bestD) [best, bestD] = [s.i, d];
      }
      return best >= 0 ? best : bestAny;
    };
    const nearest: number[] = [];
    for (let i = 0; i < this.rows.length; i++) {
      if (i % 1000 === 0) await pause();
      nearest.push(near(this.rows[i], i));
    }
    return {
      format: PLACE_REGISTRY_FORMAT,
      areaFormat: AREA_NAMES_FORMAT,
      version: "",
      attribution: PLACE_REGISTRY_ATTRIBUTION,
      licence: "ODbL-1.0",
      coordScale: COORD_SCALE,
      kinds,
      names: this.rows.map((r) => r.name),
      kind: this.rows.map((r) => {
        const at = kinds.indexOf(r.kind);
        return at >= 0 ? at : kinds.push(r.kind) - 1;
      }),
      lon: this.rows.map((r) => Math.round(r.lon * COORD_SCALE)),
      lat: this.rows.map((r) => Math.round(r.lat * COORD_SCALE)),
      near: nearest,
      alternates: this.rows.flatMap((r, i): [number, string[]][] =>
        r.alternate ? [[i, [r.alternate]]] : [],
      ),
    };
  }
}

// The OSM key each Protomaps POI `kind` came from, which the registry's words
// and ranking are written in; any other is an amenity.
const POI_KEYS: Record<string, string> = Object.fromEntries(
  Object.entries({
    natural: [
      "peak",
      "volcano",
      "cliff",
      "saddle",
      "spring",
      "cave_entrance",
      "beach",
      "bare_rock",
      "glacier",
      "wood",
      "scrub",
      "wetland",
      "rock",
      "stone",
    ],
    waterway: ["waterfall", "dam", "weir"],
    water: ["water"],
    boundary: ["national_park", "protected_area"],
    leisure: [
      "park",
      "nature_reserve",
      "marina",
      "golf_course",
      "playground",
      "pitch",
    ],
    tourism: [
      "viewpoint",
      "attraction",
      "camp_site",
      "camp_pitch",
      "caravan_site",
      "picnic_site",
      "wilderness_hut",
      "alpine_hut",
      "information",
      "hotel",
      "motel",
      "guest_house",
      "hostel",
      "museum",
      "gallery",
      "zoo",
    ],
    highway: ["trailhead", "path", "track", "service", "pedestrian", "footway"],
    historic: [
      "memorial",
      "monument",
      "ruins",
      "archaeological_site",
      "boundary_stone",
    ],
    aeroway: ["aerodrome"],
    landuse: [
      "residential",
      "commercial",
      "industrial",
      "cemetery",
      "grass",
      "forest",
      "meadow",
    ],
  }).flatMap(([key, values]) => values.map((value) => [value, key])),
);

// As the registry's builder leaves out: a stop repeats its street's name, and
// a council area a town's.
const EXCLUDED_POIS = new Set(["bus_stop", "platform", "administrative"]);

const WATERWAYS = new Set(["stream", "river", "canal", "drain", "ditch"]);

/** A tile feature's `key=value`, or null to leave it out. */
function osmKind(layer: string, properties: Record<string, unknown>) {
  const { kind, kind_detail: detail } = properties;
  if (typeof kind !== "string") return null;
  const value = typeof detail === "string" ? detail : kind;
  if (layer === "places") return `place=${value}`;
  if (layer === "roads") {
    if (kind === "rail") return `railway=${value}`;
    if (kind === "ferry") return "route=ferry";
    if (kind === "aerialway") return `aerialway=${value}`;
    return `highway=${value}`;
  }
  if (layer === "water") {
    return WATERWAYS.has(kind) ? `waterway=${kind}` : `water=${value}`;
  }
  if (layer === "pois") {
    const first = kind.split(";")[0];
    if (EXCLUDED_POIS.has(first)) return null;
    return `${POI_KEYS[first] ?? "amenity"}=${first}`;
  }
  // Any other layer's names (an island's) read as what the tile calls them.
  return `place=${value}`;
}

/** A point on the feature: a line's middle vertex, where a centre may not be. */
function pointOn(
  feature: VectorTileFeature,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  const geometry = feature.toGeoJSON(x, y, z).geometry;
  // The decoder drops rings with no area, so a polygon can come out empty.
  const middle = (line: number[][] | undefined) =>
    line?.length
      ? (line[Math.floor(line.length / 2)] as [number, number])
      : null;
  switch (geometry.type) {
    case "Point":
      return geometry.coordinates as [number, number];
    case "MultiPoint":
    case "LineString":
      return middle(geometry.coordinates);
    case "MultiLineString":
    case "Polygon":
      return middle(geometry.coordinates[0]);
    case "MultiPolygon":
      return middle(geometry.coordinates[0]?.[0]);
    default:
      return null;
  }
}

/**
 * The names of a saved clip of a vector basemap, `bbox` being the saved box,
 * or null when a place registry covers all of it. Only names no registry
 * covers go in. One tile at a time, `pause()` awaited before each one read; a
 * `pause` that rejects stops the read.
 */
export async function readAreaNames(
  source: SnapArchive,
  [west, south, east, north]: readonly [number, number, number, number],
  pause: () => Promise<void>,
  regions?: readonly Region[],
): Promise<AreaNamesFile | null> {
  const covering = regionsWithRegistry(regions);
  const covered = (lon: number, lat: number) =>
    regionAt(wrapLon(lon), lat, covering) !== null;
  const archive = new PMTiles(source);
  // z15 in every archive we declare: its deepest, with every name.
  const { maxZoom: z } = await archive.getHeader();
  const n = 2 ** z;
  const lonOf = (x: number) => (x / n) * 360 - 180;
  const latOf = (y: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const rows = new NameRows();
  let uncovered = false;
  let skipped = 0;
  // The tiles the clip was cut to (planExtract's), none past the date line.
  const first = lonLatToTile(west, north, z);
  const last = lonLatToTile(east, south, z);
  for (let x = first.x; x <= last.x; x++) {
    for (let y = first.y; y <= last.y; y++) {
      // ponytail: a tile with four covered corners is skipped, so a notch of
      // border narrower than a tile (~1 km) loses its names.
      if (
        covered(lonOf(x), latOf(y)) &&
        covered(lonOf(x + 1), latOf(y)) &&
        covered(lonOf(x), latOf(y + 1)) &&
        covered(lonOf(x + 1), latOf(y + 1))
      ) {
        // Skipped tiles cost arithmetic alone, but an area may be all of them.
        if (++skipped % 256 === 0) await pause();
        continue;
      }
      uncovered = true;
      await pause();
      const result = await archive.getZxy(z, x, y);
      if (!result) continue;
      const tile = new VectorTile(new PbfReader(new Uint8Array(result.data)));
      for (const [layerName, layer] of Object.entries(tile.layers)) {
        for (let i = 0; i < layer.length; i++) {
          const feature = layer.feature(i);
          const { name, "name:en": english } = feature.properties;
          if (typeof name !== "string" || !name.trim()) continue;
          const kind = osmKind(layerName, feature.properties);
          const point = kind && pointOn(feature, x, y, z);
          if (!point || covered(point[0], point[1])) continue;
          rows.add(
            name.trim(),
            kind,
            point[0],
            point[1],
            typeof english === "string" && english !== name ? english : null,
          );
        }
      }
    }
  }
  return uncovered ? rows.file(pause) : null;
}
