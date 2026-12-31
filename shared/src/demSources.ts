// Which DEMs Logjam reads heights from, and which one answers for a position.
//
// One declaration and one sampler, so the API, Logjam GPS and Logjam Web
// cannot disagree about where a height came from. Each runtime supplies only
// its own tile I/O (a `DemTileReader`): the API fetches and decodes with
// `canvas`, Logjam GPS reads saved files and decodes with `fflate`.
// docs/decisions/0028-a-height-comes-from-the-finest-dem-source-that-has-it.md
//
// A source is a public XYZ tile set (`urlTemplate`), a PMTiles archive Logjam
// builds and serves itself (`archivePath`), or a sharpened area's private
// archive (`areaId`, shared/src/sharpen.ts), which each runtime opens itself.
// docs/decisions/0030-dem-tiles-are-terrarium-png-in-pmtiles.md
//
// PRIVACY: positions here are precise wilderness coordinates and a tile index
// is a coarse location. Nothing in this file logs, and no reader may.

import { PMTiles, type Source } from "pmtiles";

import {
  demSampleHeight,
  resolveDemSamples,
  type DemSampleAddress,
} from "./demTiles.js";
import type { SamplePosition } from "./elevation.js";
import type { LicenceId } from "./licences.js";
import { lonWithin, wrapLon } from "./placeGeo.js";
import {
  groundAround,
  RECORDED_CLIMB_METHOD,
  walkedSegments,
  type GroundRange,
} from "./recordedClimb.js";
import {
  layerIn,
  regionHolds,
  regionOfArea,
  REGIONS,
  WORLD,
  worldFillCredit,
  type Region,
} from "./regions.js";

export type DemSource = {
  /** Recorded on a saved `dem-region` file and on every result read from it. */
  id: string;
  /**
   * The one zoom heights are read at. Tiles saved for offline use are fetched
   * at this zoom too, so a saved area can never hold a depth the sampler
   * cannot use.
   */
  sampleZoom: number;
  /**
   * [west, south, east, north] the source can answer in, or null for
   * worldwide. A box across the date line is wrapped or unwrapped
   * (`lonWithin`; guard: `demSources.test.ts`, the describe
   * "demSourceCovers"). Inside it a missing tile or a no-data pixel still
   * means "not here", and the position falls through to the next source. A
   * region's own source answers only inside the region's borders as well: its
   * archive holds the world's heights past them (`demSourceCovers`).
   */
  coverage: readonly [number, number, number, number] | null;
  /**
   * XYZ template of a public tile set; `{y}` is the XYZ row, not the TMS row
   * MBTiles stores. Null for a source read from an archive.
   */
  urlTemplate: string | null;
  /**
   * A PMTiles archive under the CDN's `/master`, beside the vector basemap.
   * Null for a public tile set.
   */
  archivePath: string | null;
  /**
   * A sharpened area's job id. Its archive is private, so neither field
   * above names it: the runtime opens it after checking the caller may read
   * the area (`sharpenedDemSource`; the API's check: `api/src/__tests__/sharpenedAreas.test.ts`).
   */
  areaId?: string;
  /** What the source is licensed under (`licences.ts`). */
  licence: LicenceId;
  /** Required by the source's terms wherever a height from it is shown. */
  credit: string;
  /** The same credit for MapLibre, which renders HTML in `attribution`. */
  creditHtml: string;
};

/**
 * AWS Open Data terrain tiles: ~30 m SRTM over Australia. A z13 tile is
 * ~4.9 km across at this latitude, so its 256 px grid lands near 19 m/px: a
 * little finer than the data, and deeper zooms only interpolate.
 */
export const TERRARIUM = {
  id: "terrarium",
  sampleZoom: 13,
  coverage: null,
  archivePath: null,
  urlTemplate:
    "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
  licence: "terrain-tiles",
  credit: "Terrain data: Terrain Tiles (Mapzen / Tilezen), via AWS Open Data.",
  creditHtml:
    'Terrain data: <a href="https://registry.opendata.aws/terrain-tiles">Terrain Tiles</a> (Mapzen / Tilezen).',
} as const satisfies DemSource;

/**
 * The source that answers anywhere the finer ones do not: the world entry's
 * heights where it declares an archive, else the public Terrarium tiles. An
 * archive's box would make it a regional source to the slope reading
 * (`demSlopeReading` skips a null `coverage`, and the 30 m worldwide heights
 * are too coarse for a slope), so it is read with none. Guards:
 * `demSources.test.ts` ("the worldwide source").
 */
export function worldwideSource(world: Region = WORLD): DemSource {
  const heights = layerIn(world, "heights");
  return heights ? { ...heights, coverage: null } : TERRARIUM;
}

/**
 * Every public source, finest first: each region's, then the worldwide one.
 * The order IS the precedence.
 */
export const DEM_SOURCES: readonly DemSource[] = [
  ...REGIONS.flatMap((region) => region.dem),
  worldwideSource(),
];

/** What a sharpened area's source id starts with, before its job id. */
export const SHARPENED_SOURCE_PREFIX = "lidar-";

/**
 * The climb id every sharpened area's heights are stored under: finer than
 * any public source, and naming no job, so a track's stored label says
 * nothing of which area it crossed.
 */
export const SHARPENED_CLIMB_SOURCE = "lidar";

/**
 * A climb summed from the recorder's own GPS heights: what a track carries
 * when no DEM could answer along the whole of it, and what a stored climb
 * with no source beside it is taken to be.
 */
export const GPS_CLIMB_SOURCE = "gps";

/**
 * Where a track's stored climb and descent can have come from, finest first:
 * every DEM source, then GPS heights. Recorded beside the figures so a phone
 * can tell later that a finer source could now answer. The public Terrarium
 * tiles stay on the list when the world has an archive of its own: tracks
 * already carry that id, and `climbRank` ranks it with the archive.
 */
export const CLIMB_SOURCES: readonly string[] = [
  SHARPENED_CLIMB_SOURCE,
  ...DEM_SOURCES.map((source) => source.id),
  ...(DEM_SOURCES.some((source) => source.id === TERRARIUM.id)
    ? []
    : [TERRARIUM.id]),
  GPS_CLIMB_SOURCE,
];

/**
 * Where an id sits in `CLIMB_SOURCES`, or -1. The Terrarium tiles rank with
 * the worldwide source that now answers in their place: a climb stored from
 * them is not finer or coarser than one read from the archive for the same
 * ground, so neither replaces the other. Guard: `demSources.test.ts` ("climb
 * sources", "rank the Terrarium tiles with the world's archive").
 */
export function climbRank(id: string): number {
  return CLIMB_SOURCES.indexOf(id === TERRARIUM.id ? worldwideSource().id : id);
}

/** The climb id a height read from `sourceId` is stored under. */
export function climbSourceOf(sourceId: string): string {
  return sourceId.startsWith(SHARPENED_SOURCE_PREFIX)
    ? SHARPENED_CLIMB_SOURCE
    : sourceId;
}

export function isClimbSource(value: unknown): value is string {
  return CLIMB_SOURCES.includes(value as string);
}

/**
 * Whether `candidate` is a finer source than the one a climb was stored from.
 * Whether to replace that climb is `isBetterClimb`'s call. Nothing stored means
 * GPS. An id this build does not know was
 * written by a newer one from a source it cannot read, so it is never
 * replaced.
 */
export function isFinerClimbSource(
  candidate: string,
  stored: string | null | undefined,
): boolean {
  const rank = climbRank(candidate);
  return rank >= 0 && rank < climbRank(stored ?? GPS_CLIMB_SOURCE);
}

/**
 * The tile URL for an address in a source, at the zoom it is read at.
 *
 * The y is the XYZ row, NOT the TMS row an MBTiles store flips to. Getting
 * that wrong does not error: it returns a valid tile for somewhere else, and
 * the caller shows a confident height from the wrong place.
 */
export function demTileUrl(
  source: DemSource & { urlTemplate: string },
  tileX: number,
  tileY: number,
): string {
  return source.urlTemplate
    .replace("{z}", String(source.sampleZoom))
    .replace("{x}", String(tileX))
    .replace("{y}", String(tileY));
}

/**
 * The credit lines for the sources a result was read from, each once. A
 * sharpened area's, and a public LiDAR block's, carries the heights credit of the region it was filled
 * from too (`regionOfArea`): where its survey has no ground, its archive holds
 * that region's heights. A region's heights, and an area filled from them,
 * carry the world's heights credit too where the world declares heights: past
 * the region's own data its archive holds the world's (`worldFillCredit`). The
 * world's line rides every such source whether or not a reading came from a
 * filled pixel: a credit is attribution only, so naming one source too many is
 * the safe error.
 * Guards: `demSources.test.ts` ("credits a sharpened area with the region that
 * filled it", "credits the world's heights beside a region's, where the world
 * declares them").
 */
export function demCredits(
  sourceIds: readonly string[] = DEM_SOURCES.map((source) => source.id),
  sources: readonly DemSource[] = DEM_SOURCES,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): string[] {
  const lines = sources
    .filter((source) => sourceIds.includes(source.id))
    .flatMap((source) => {
      const { id, coverage } = source;
      // An area or a block: filled from the region's heights where its
      // survey has no ground.
      const filled = id.startsWith(SHARPENED_SOURCE_PREFIX);
      const region =
        filled && coverage
          ? regionOfArea(coverage, regions)
          : (regions.find((r) => r.dem.includes(source)) ?? null);
      return [
        source.credit,
        filled && coverage
          ? (layerIn(region, "heights")?.credit ?? null)
          : null,
        worldFillCredit(region, world)?.credit ?? null,
      ];
    })
    .filter((line): line is string => line !== null);
  return [...new Set(lines)];
}

/** Every public block has its heights from this zoom down to its `zmax`. */
const BLOCK_MIN_ZOOM = 15;

const isBlock = (source: DemSource) =>
  source.archivePath != null && source.id.startsWith(SHARPENED_SOURCE_PREFIX);

/**
 * A long line reads the public blocks at z15 (4 m pixels). At their deepest
 * zoom a tile is 250 m across, so nearly every sample decodes, and on a phone
 * downloads, a tile of its own. `maxTiles` is how many the reader will take at
 * that depth.
 */
export function blocksAtLineDetail(
  sources: readonly DemSource[],
  positions: readonly SamplePosition[],
  maxTiles: number,
): readonly DemSource[] {
  const deepest = Math.max(
    0,
    ...sources.filter(isBlock).map((source) => source.sampleZoom),
  );
  const tiles = new Set(resolveDemSamples(positions, deepest).map(demTileKey));
  if (tiles.size <= maxTiles) return sources;
  return sources.map((source) =>
    isBlock(source) ? { ...source, sampleZoom: BLOCK_MIN_ZOOM } : source,
  );
}

export type DemTileAddress = { tileX: number; tileY: number };

/** The key a `DemTileReader` files a decoded tile under. */
export function demTileKey({ tileX, tileY }: DemTileAddress): string {
  return `${tileX}/${tileY}`;
}

const archives = new Map<string, PMTiles>();

/**
 * An open archive, from a URL or a runtime's own `Source` over a file. Held
 * per key, because the object keeps the header and directory pages: opening
 * one per lookup would fetch them again every time.
 */
export function demArchive(archive: string | Source): PMTiles {
  const key = typeof archive === "string" ? archive : archive.getKey();
  let opened = archives.get(key);
  if (!opened) archives.set(key, (opened = new PMTiles(archive)));
  return opened;
}

/**
 * Drop an archive that failed to open or read. The library remembers a failed
 * header or directory read for the life of the object, so the same object
 * would fail every later lookup without asking again: a phone that tapped the
 * map once out of range would have no NSW heights until it restarted.
 */
export function forgetDemArchive(archive: PMTiles) {
  for (const [key, held] of archives)
    if (held === archive) archives.delete(key);
}

/**
 * Every open archive, dropped. On sign-out too: an archive opened on a saved
 * clip holds that clip's header, which carries the saved area's bounds.
 */
export function clearDemArchives() {
  archives.clear();
}

/**
 * The PNG bytes an archive holds for these tiles, keyed by `demTileKey`. The
 * runtime opens the archive (a URL, or its own `Source` over a file) and
 * decodes the bytes; a tile the archive lacks is simply absent.
 */
export async function readDemArchive(
  archive: PMTiles,
  source: DemSource,
  tiles: readonly DemTileAddress[],
): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>();
  try {
    await Promise.all(
      tiles.map(async (address) => {
        const tile = await archive.getZxy(
          source.sampleZoom,
          address.tileX,
          address.tileY,
        );
        if (tile) found.set(demTileKey(address), new Uint8Array(tile.data));
      }),
    );
  } catch (error) {
    forgetDemArchive(archive);
    throw error;
  }
  return found;
}

/**
 * A runtime's tile I/O: the decoded tiles it has for `source`, at the source's
 * `sampleZoom`, keyed by `demTileKey`. A tile that does not exist is simply
 * absent; a failure the caller must not mistake for "no terrain" throws.
 */
export type DemTileReader = (
  source: DemSource,
  tiles: readonly DemTileAddress[],
) => Promise<ReadonlyMap<string, Float32Array>>;

export type DemSamples = {
  /** Metres at each position, as read. Null where no source has a height. */
  heights: (number | null)[];
  /** The source each height came from. */
  sourceIds: (string | null)[];
  /**
   * `heights` with the offset between two sources taken out at each seam and
   * the jump taken out at each pause gap, so climb and descent are summed
   * from this and count neither. Equal to `heights` when one source answered
   * throughout a line in one piece. For a recorded line it is the height
   * walked at instead (`walkedHeights`), which differs beside any steep ground.
   */
  levelled: (number | null)[];
  /**
   * What climb and descent are summed from when it is finer than `levelled`:
   * a track's GPS stretches carry every fix, not one value per sample
   * (`fillDemFromGps` in trackStats.ts). Absent means `levelled`.
   */
  climbSeries?: number[];
  /** `RECORDED_CLIMB_METHOD`, on a line read as recorded. */
  climbMethod?: number;
};

/**
 * Whether `source` answers at `position`: inside its `coverage` box and, for a
 * region's own source, inside the region's borders. A region's archive holds
 * the world's heights past its own data, out to whole world tiles
 * (`topo/margin_fill.py`), so the box says only where the archive has tiles: a
 * height read there would be stored, ranked and named as the region's survey
 * (ADR 0055). Past the borders the next source answers, under its own id.
 * Guard: `demSources.test.ts` (the describe "demSourceCovers").
 */
export function demSourceCovers(
  source: DemSource,
  position: SamplePosition,
  regions: readonly Region[] = REGIONS,
): boolean {
  if (!source.coverage) return true;
  const [west, south, east, north] = source.coverage;
  if (
    !(
      lonWithin(position.lon, west, east) &&
      position.lat >= south &&
      position.lat <= north
    )
  )
    return false;
  const region = regions.find((r) => r.dem.some((d) => d.id === source.id));
  return !region || regionHolds(region, wrapLon(position.lon), position.lat);
}

/**
 * Read the DEM at each position, in order.
 *
 * Every position gets the finest source that has a height there. Where two
 * consecutive known samples come from different sources (a seam), the step
 * between them is measured in ONE source: the finest that has a height at
 * both, found by walking the list from the coarser of the two. That is not
 * always the coarser one itself: two footprints that only touch share neither,
 * and the walk goes on to a source under both. If none has both, the step is
 * not counted.
 *
 * Nor is the step between two samples on different segments of the line (a
 * pause gap): that ground was not walked, whatever any source says of it, so
 * it is never read as a seam. Nor is the edge between two public blocks, which
 * are one build of the same surveys. `demSources.test.ts` holds each case.
 *
 * `recorded` is for a line a phone recorded, never one drawn on the map: its
 * climb is summed over the ground around each position (`walkedSegments`). That
 * ground is read from the source that answered the position itself.
 */
export async function sampleDem(
  positions: readonly SamplePosition[],
  readTiles: DemTileReader,
  sources: readonly DemSource[] = DEM_SOURCES,
  { recorded = false }: { recorded?: boolean } = {},
): Promise<DemSamples> {
  const ranges: (GroundRange | null)[] = positions.map(() => null);
  const heights: (number | null)[] = positions.map(() => null);
  const ranks: number[] = positions.map(() => -1);

  /** The heights `sources[rank]` has for these positions, by position index. */
  async function read(
    rank: number,
    indices: readonly number[],
    { around = false } = {},
  ) {
    const source = sources[rank]!;
    const inside = indices.filter((i) =>
      demSourceCovers(source, positions[i]!),
    );
    const found = new Map<number, number>();
    if (inside.length === 0) return found;
    // Each position, followed by the ground around it where that is wanted.
    const spots = inside.map((i) => [
      positions[i]!,
      ...(around ? groundAround(positions[i]!) : []),
    ]);
    const addresses = resolveDemSamples(spots.flat(), source.sampleZoom);
    const wanted = new Map<string, DemSampleAddress>();
    // The positions' own tiles first: a reader that caps how many it fetches
    // must not spend the cap on ground beside the line.
    const perSpot = spots[0]!.length;
    const own = addresses.filter((_, k) => k % perSpot === 0);
    for (const address of [...own, ...addresses])
      wanted.set(demTileKey(address), address);
    const tiles = await readTiles(source, [...wanted.values()]);
    const heightAt = (address: DemSampleAddress) =>
      demSampleHeight(tiles.get(demTileKey(address)), address);
    inside.forEach((i, k) => {
      const [height, ...near] = addresses
        .slice(k * perSpot, (k + 1) * perSpot)
        .map(heightAt);
      if (height == null) return;
      found.set(i, height);
      if (!around) return;
      const ground = [height, ...near.filter((value) => value != null)];
      ranges[i] = { lowM: Math.min(...ground), highM: Math.max(...ground) };
    });
    return found;
  }

  let open = positions.map((_, i) => i);
  for (let rank = 0; rank < sources.length && open.length > 0; rank++) {
    const found = await read(rank, open, { around: recorded });
    for (const [i, height] of found) {
      heights[i] = height;
      ranks[i] = rank;
    }
    open = open.filter((i) => !found.has(i));
  }

  const oneSurface = (a: number, b: number) =>
    sources[a]!.id === sources[b]!.id ||
    (isBlock(sources[a]!) && isBlock(sources[b]!));

  const levelled = heights.slice();
  let previous = -1;
  let offset = 0;
  for (let i = 0; i < heights.length; i++) {
    const height = heights[i];
    if (height == null) continue;
    const gap =
      previous >= 0 && positions[i]!.segment !== positions[previous]!.segment;
    if (previous >= 0 && (gap || !oneSurface(ranks[i]!, ranks[previous]!))) {
      let step = 0;
      const coarser = Math.max(ranks[i]!, ranks[previous]!);
      for (let rank = coarser; !gap && rank < sources.length; rank++) {
        const both = await read(rank, [previous, i]);
        if (both.size === 2) {
          step = both.get(i)! - both.get(previous)!;
          break;
        }
      }
      offset = levelled[previous]! + step - height;
    }
    levelled[i] = height + offset;
    const range = ranges[i];
    if (range)
      ranges[i] = { lowM: range.lowM + offset, highM: range.highM + offset };
    previous = i;
  }

  return {
    heights,
    sourceIds: ranks.map((rank) => sources[rank]?.id ?? null),
    ...(recorded
      ? {
          levelled: walkedSegments(
            levelled,
            ranges,
            positions.map((position) => position.segment),
          ),
          climbMethod: RECORDED_CLIMB_METHOD,
        }
      : { levelled }),
  };
}
