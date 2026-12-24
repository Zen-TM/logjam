// Whether a basemap's tile server is down, from the map's own source events.
// Kept out of `Map.tsx` so it can be tested without a map.
import { BASEMAP_FAIL_AFTER, isServerFault, NSW_STYLE } from "@logjam/shared";
import { BASE_LAYERS } from "./baseLayers";

type OnHealth = ((id: string, down: boolean) => void) | undefined;

/** The basemap a map source draws, or null: NSW's has more than one source. */
function basemapOfSource(sourceId: unknown): string | null {
  if (typeof sourceId !== "string") return null;
  const id = Object.keys(NSW_STYLE.sources).includes(sourceId)
    ? NSW_STYLE.sourceId
    : sourceId;
  return BASE_LAYERS.some((layer) => layer.id === id) ? id : null;
}

/** A tile arrived: its basemap's run of failures is over. */
export function baseTileLoaded(
  fails: Record<string, number>,
  sourceId: unknown,
  onHealth: OnHealth,
) {
  const id = basemapOfSource(sourceId);
  if (!id || !fails[id]) return;
  fails[id] = 0;
  onHealth?.(id, false);
}

/** Counts a source's error against its basemap; false if it is not one's. */
export function baseTileFailed(
  fails: Record<string, number>,
  sourceId: unknown,
  error: unknown,
  onHealth: OnHealth,
): boolean {
  const id = basemapOfSource(sourceId);
  if (!id) return false;
  // A device with no signal is the offline notice's business, not an outage of
  // this server.
  const status = (error as { status?: number } | undefined)?.status;
  if (navigator.onLine && isServerFault(status)) {
    fails[id] = (fails[id] ?? 0) + 1;
    if (fails[id] >= BASEMAP_FAIL_AFTER) onHealth?.(id, true);
  }
  return true;
}
