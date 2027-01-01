// The public LiDAR blocks Logjam GPS draws and reads while online, and cuts
// from when a map is saved, listed by the one public index (`parseLidarIndex`,
// shared/src/lidarBlocks.ts). The list is kept in memory only: a saved clip
// carries its own block (`MapArtifact.block`). Foreground only (ADR 0013):
// the callers are the map and the save screen (useLidarBlocks.ts), an update
// of a saved map and a height lookup.
//
// PRIVACY: the request carries no headers and no query, only the public file's
// path, so every phone sends the same thing. A failure is a state, never a log
// line. Guards: lidarFeed.test.ts ("with nothing else sent", "keeps the last
// good blocks"). A block's id is a tile: never log it.
import {
  LIDAR_INDEX_PATH,
  lidarBlockAreas,
  lon2tileX,
  lat2tileY,
  parseLidarIndex,
  type LidarBlock,
} from "@logjam/shared";

import { config } from "../config";
import type { Viewport } from "./sourceResolver";

const REFRESH_MS = 60 * 60_000;
/** After a request that got no answer at all. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 15_000;

const NONE: readonly LidarBlock[] = [];
let held: readonly LidarBlock[] = NONE;
let heldBuilt: string | null = null;
let nextAt = 0;
let lastRead: "none" | "ok" | "failed" = "none";
let running: Promise<readonly LidarBlock[]> | null = null;

export const heldLidarBlocks = (): readonly LidarBlock[] => held;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Told when a read starts and ends: `useSyncExternalStore`'s half. */
export function subscribeLidar(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Whether a save knows which blocks there are: an index was read, or an answer
 * that none is published. `failed` is neither with no read under way, and a
 * save says so.
 */
export function lidarIndexState(): "loading" | "ready" | "failed" {
  if (lastRead === "ok") return "ready";
  return lastRead === "failed" && !running ? "failed" : "loading";
}

/** The blocks after any read that is due. A failed or unreadable read keeps the
 *  last good ones. `retry` asks at once where the CDN has never answered (the
 *  map opening, or the signal returning). */
export function refreshLidarBlocks({
  retry = false,
} = {}): Promise<readonly LidarBlock[]> {
  if (retry && lastRead !== "ok") nextAt = 0;
  if (!running && Date.now() >= nextAt) {
    running = read().finally(() => {
      running = null;
      changed();
    });
    changed();
  }
  return running ?? Promise.resolve(held);
}

/** A later failure never unsays an answer the CDN has given. */
const failed = () => {
  if (lastRead !== "ok") lastRead = "failed";
};

/**
 * What a height lookup asks: the held blocks, refreshed behind it. It never
 * waits, so a stalled index delays no answer; a lookup made before the first
 * read lands answers without blocks.
 */
export function lidarBlocks(): readonly LidarBlock[] {
  void refreshLidarBlocks();
  return held;
}

async function read(): Promise<readonly LidarBlock[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(
      `${config.topoCdnBaseUrl}/${LIDAR_INDEX_PATH}`,
      { signal: controller.signal },
    );
    nextAt = Date.now() + REFRESH_MS;
    const index = response.ok ? parseLidarIndex(await response.json()) : null;
    // 403 and 404 are the CDN saying there is no index: nothing to save.
    if (index || [403, 404].includes(response.status)) lastRead = "ok";
    else failed();
    // The same build keeps the same list, so nothing is recut.
    if (index && index.built !== heldBuilt) {
      held = lidarBlockAreas(index);
      heldBuilt = index.built;
    }
  } catch {
    failed();
    if (nextAt <= Date.now()) nextAt = Date.now() + RETRY_MS;
  } finally {
    clearTimeout(timer);
  }
  return held;
}

/**
 * The z12 tiles the view meets and one more each way, as `x0,y0,x1,y1`, or
 * null where no block is to be drawn (no view yet, or one wider than four z12
 * tiles). Each block is a native source per layer, so only those near the view
 * are handed to the map; a string, so that panning inside a tile changes
 * nothing. The margin is what stops a flash: a block that mounts on screen
 * leaves its ground blank while it loads (seen on a phone with no margin).
 */
export function lidarWindow(view: Viewport | null): string | null {
  if (!view) return null;
  const { west, south, east, north } = view;
  const x0 = lon2tileX(west, 12);
  const x1 = lon2tileX(east, 12);
  const y0 = lat2tileY(north, 12);
  const y1 = lat2tileY(south, 12);
  if (x1 < x0 || x1 - x0 > 4 || y1 - y0 > 4) return null;
  return [x0 - 1, y0 - 1, x1 + 1, y1 + 1].join(",");
}

export function blocksInWindow(
  blocks: readonly LidarBlock[],
  window: string | null,
): readonly LidarBlock[] {
  if (window === null) return NONE;
  const [x0, y0, x1, y1] = window.split(",").map(Number);
  return blocks.filter(({ tiles15 }) => {
    // z15 to z12.
    const x = tiles15[0] >> 3;
    const y = tiles15[1] >> 3;
    return x >= x0! && x <= x1! && y >= y0! && y <= y1!;
  });
}

/** For tests. */
export const resetLidarFeed = (): void => {
  held = NONE;
  heldBuilt = null;
  nextAt = 0;
  lastRead = "none";
  running = null;
};
