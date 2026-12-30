// Public LiDAR heights: blocks, one z12 tile each, holding the three archives a
// sharpened area holds, listed by one public index that the API and both
// clients read. topo/build_lidar_blocks.py writes them; the example both sides'
// tests read is __fixtures__/lidar-index.json.
//
// The index carries no path or URL, only the parts each path is built from, so
// a bad file cannot point a reader anywhere else.

import { tileX2lon, tileY2lat } from "./geoPdfTileMath.js";
import type { LidarBlock, RoutedTerrain } from "./sharpen.js";

/** Under the CDN's `/master`. A breaking change is `v2/`, beside this. */
const LIDAR_DIR = "master/lidar/v1";
export const LIDAR_INDEX_PATH = `${LIDAR_DIR}/index.json`;

/** Stands for the blocks in an area export's `sourceJobIds`: the user's areas
 *  listed before it rank above them, the rest below (topo/export_worker.py,
 *  which reads the blocks itself; `test_area_export.py` `SyncWithShared`). */
export const LIDAR_SOURCE_MARKER = "lidar";

export type LidarIndexEntry = {
  x: number;
  y: number;
  rev: string;
  zmax: 16 | 17;
  captured: string | null;
  contours: boolean;
};

export type LidarIndex = {
  v: 1;
  built: string;
  /** One credit line for every block. */
  credit: string;
  /** Where the survey outlines are, under `/master`. */
  surveysPath: string;
  blocks: LidarIndexEntry[];
};

const isZ12 = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < 4096;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The index from its parsed JSON, or null. Strict: one bad or repeated block,
 * or a version this build does not know, rejects the whole file, and every
 * reader then answers as though there were no blocks. Unknown extra fields are
 * ignored. Guard: `lidarBlocks.test.ts`.
 */
export function parseLidarIndex(raw: unknown): LidarIndex | null {
  if (!isRecord(raw) || raw.v !== 1) return null;
  const { built, credit, surveys, blocks } = raw;
  if (
    typeof built !== "string" ||
    Number.isNaN(Date.parse(built)) ||
    typeof credit !== "string" ||
    credit === "" ||
    typeof surveys !== "string" ||
    !/^surveys-[0-9a-f]+\.pmtiles$/.test(surveys) ||
    !Array.isArray(blocks)
  )
    return null;
  const entries: LidarIndexEntry[] = [];
  const seen = new Set<string>();
  for (const block of blocks as unknown[]) {
    if (!isRecord(block)) return null;
    const { x, y, rev, zmax, captured, contours } = block;
    if (
      !isZ12(x) ||
      !isZ12(y) ||
      typeof rev !== "string" ||
      !/^[0-9a-f]{8}$/.test(rev) ||
      (zmax !== 16 && zmax !== 17) ||
      !(
        captured === null ||
        (typeof captured === "string" &&
          /^\d{4}(0[1-9]|1[0-2])$/.test(captured))
      ) ||
      typeof contours !== "boolean" ||
      seen.has(`${x}/${y}`)
    )
      return null;
    seen.add(`${x}/${y}`);
    entries.push({ x, y, rev, zmax, captured, contours });
  }
  return {
    v: 1,
    built,
    credit,
    surveysPath: `${LIDAR_DIR}/${surveys}`,
    blocks: entries,
  };
}

/** The index's blocks, as the router and the sampler take them. */
export function lidarBlockAreas(index: LidarIndex): LidarBlock[] {
  return index.blocks.map(({ x, y, rev, zmax, captured, contours }) => {
    const dir = `${LIDAR_DIR}/${x}-${y}-${rev}`;
    return {
      id: `b-${x}-${y}-${rev}`,
      zmax,
      tiles15: [8 * x, 8 * y, 8 * x + 7, 8 * y + 7],
      coverage: [
        tileX2lon(x, 12),
        tileY2lat(y + 1, 12),
        tileX2lon(x + 1, 12),
        tileY2lat(y, 12),
      ],
      contours,
      credit: index.credit,
      createdAt: index.built,
      captured,
      tier: 1,
      surveysPath: index.surveysPath,
      paths: {
        heights: `${dir}/heights.pmtiles`,
        slope: `${dir}/slope.pmtiles`,
        contours: contours ? `${dir}/contours.pmtiles` : null,
      },
    };
  });
}

/**
 * The caller's areas and the public blocks as one list for the router and the
 * sampler. A user's area stays above the blocks unless it meets at least one,
 * its own capture month is known, and every block it meets was captured
 * strictly later: then it is tier 2, under them. A tier rather than a pairwise
 * rule, which could order three archives in a circle. Guard:
 * `lidarBlocks.test.ts` ("withLidarBlocks").
 */
export function withLidarBlocks<A extends RoutedTerrain, B extends LidarBlock>(
  areas: readonly A[],
  blocks: readonly B[],
): (A | B)[] {
  const ranked = areas.map((area) => {
    const { captured } = area;
    if (!captured) return area;
    const [x0, y0, x1, y1] = area.tiles15;
    const met = blocks.filter(
      ({ tiles15: [bx0, by0, bx1, by1] }) =>
        bx0 <= x1 && bx1 >= x0 && by0 <= y1 && by1 >= y0,
    );
    const superseded =
      met.length > 0 &&
      met.every((b) => b.captured !== null && b.captured > captured);
    return superseded ? { ...area, tier: 2 as const } : area;
  });
  return [...ranked, ...blocks];
}
