// Decoded DEM tiles held in memory, tagged with WHERE THEY CAME FROM.
//
// The origin matters because some reads are of the saved regions only
// (`sampleElevationsOffline`, and the first read of a profile, which decides
// whether anything has to be fetched). A tile fetched over the network minutes
// ago must NOT answer those: it would pass for saved coverage the phone does
// not have.
//
// Its own module, free of expo-sqlite, so the rule has a test. Guard: `src/offline/demTileCache.test.ts`.
//
// One tile is 256 KB of float metres, and a profile re-samples the same handful
// on every vertex drag, so this is what keeps dragging a route cheap.
// Insertion-ordered eviction, like the API's cache: the access pattern is a
// burst over neighbouring tiles, where true LRU would barely differ.
export type TileOrigin = "saved" | "network";

const MAX_CACHED_TILES = 32;

type Entry = { tile: Float32Array; origin: TileOrigin };

const entries = new Map<string, Entry>();

export function cacheTile(
  key: string,
  tile: Float32Array,
  origin: TileOrigin,
): void {
  if (entries.size >= MAX_CACHED_TILES) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
  entries.set(key, { tile, origin });
}

/**
 * The cached tile, or undefined when nothing usable is held.
 *
 * `allowNetwork: false` (a saved-regions-only read) hides network-sourced tiles — see the note above.
 */
export function cachedTile(
  key: string,
  { allowNetwork }: { allowNetwork: boolean },
): Float32Array | undefined {
  const entry = entries.get(key);
  if (!entry) return undefined;
  if (!allowNetwork && entry.origin === "network") return undefined;
  return entry.tile;
}

/** Dropped on wipe/sign-out: the cache holds terrain around the user's area. */
export function clearDemTileCache(): void {
  entries.clear();
}
