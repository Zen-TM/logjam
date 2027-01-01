// Where the topo band sits in Logjam Web's style: over the basemap, under
// every track, route and place pin, as on Logjam GPS
// (mobile/src/map/layerOrder.ts). The statewide slope and hillshade cover
// whole areas, and over a route they would tint and shade it. Over the vector
// basemap the Terrain group goes inside the basemap instead, under its roads
// and labels (shared TERRAIN_BASEMAP_ANCHORS).
import {
  type Region,
  TERRAIN_LAYER_KEYS,
  terrainBeforeIds,
  type TerrainLayerKey,
  TOUCH_TARGET_MIN,
} from "@logjam/shared";

/**
 * Lowest track, route or pin layer: the first `Map.tsx` adds on load, and
 * every other one goes on above it. Guard: `layerOrder.test.ts`.
 */
export const TOPO_CEILING = "standalone-tracks-hit";

/**
 * The wash over ground Logjam has no map data for: over every basemap, under the
 * topo band and all a user draws. Guard: `layerOrder.test.ts`.
 */
export const NO_MAP_DATA_LAYER = "no-map-data";

/**
 * The gauge drops go over the topo band and under every pin, so a pin on a
 * gauge is the one pressed. Guard: `layerOrder.test.ts`.
 */
export const GAUGE_LAYER = "gauge-drops";
export const GAUGE_LABELS = "gauge-labels";
export const GAUGE_BELOW = "place-highlight";

/**
 * The map grid sits at the gauges' height, over the topo band and under every
 * pin, as on Logjam GPS. Guard: `layerOrder.test.ts`.
 */
export const GRID_LINES = "mga-grid-lines";
export const GRID_LABELS = "mga-grid-labels";

/** The pins and their status badges as drawn. */
export const PLACE_MARK_LAYERS = [
  "place-circles",
  "visited-place-badges",
  "shared-place-badges",
  "shared-place-circles",
];

/** An invisible disc round each pin, own and shared, so a press that misses
 *  the drawn dot (a 4 to 10 px radius, by zoom) still picks it. */
export const PLACE_HIT_LAYERS = ["place-hit", "shared-place-hit"];

/** The hit disc's radius in px: a finger's target on every pointer, since a
 *  mouse loses nothing by a pin that is easier to hit. */
export const PLACE_HIT_RADIUS = TOUCH_TARGET_MIN / 2;

/** Every layer a press on a place lands on. */
export const PLACE_PRESS_LAYERS = [...PLACE_MARK_LAYERS, ...PLACE_HIT_LAYERS];

/** The places' points (`placePointLayers.ts`). */
export const PLACE_POINT_DOT_LAYER = "place-points";
export const PLACE_POINT_HALO_LAYER = "place-points-halo";
export const PLACE_POINT_HIT_LAYER = "place-points-hit";
export const PLACE_POINT_LABEL_LAYER = "place-points-labels";

/** The focused place's ring, edge under line, on each pin source. */
export const FOCUS_RING_LAYERS = {
  own: ["place-focus-edge", "place-focus-line"],
  shared: ["shared-place-focus-edge", "shared-place-focus-line"],
} as const;

/** Everything else on the map with a press of its own. A gauge drop under one
 *  of these is not the thing pressed. */
export const PRESSABLE_LAYERS = [
  ...PLACE_PRESS_LAYERS,
  PLACE_POINT_HIT_LAYER,
  "routes-hit",
  "standalone-tracks-hit",
];

/**
 * The topo entry id of a region's Terrain layer: the region's id, then the
 * layer's key, with no dash, because `Map.tsx` splits a topo layer's id
 * `topo-<entry id>-<suffix>` at its first dash. Guard: `terrainEntries.test.ts`
 * ("names each entry so its layer is read back from the id").
 */
export function terrainEntryId(region: Region, key: TerrainLayerKey): string {
  return `${region.id}${key}`;
}

const ENTRY_ID = new RegExp(`^[a-z0-9]+(${TERRAIN_LAYER_KEYS.join("|")})$`);

/** The layer a topo entry id is a region's Terrain layer for, or null: any other entry. */
export function terrainKeyOf(entryId: string): TerrainLayerKey | null {
  return (ENTRY_ID.exec(entryId)?.[1] as TerrainLayerKey | undefined) ?? null;
}

/**
 * The Land overlay's edge lines of `region`, by the id
 * `topo-<entry id>-<suffix>` every topo layer has. The edge lines add
 * `-<index>`.
 */
export const landEdgeLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "land")}-edge`;
/** The Fire history overlay's tint and its edge, named the same way. */
export const fireFillLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "fire")}-fill`;
export const fireEdgeLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "fire")}-edge`;
/** The Coverage overlay's hatch, the same way. */
export const coverageFillLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "coverage")}-fill`;
/** The Weather overlay's colour field and its wind arrows, the same way. */
export const weatherFieldLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "weather")}-dem`;
export const weatherArrowsLayer = (region: Region): string =>
  `topo-${terrainEntryId(region, "weather")}-arrows`;

/** The gauge a press lands on, or null when a pin, route or track is there
 *  too: each layer's click handler fires on its own, so this picks the winner. */
export function pressedGaugeId(
  map: {
    getLayer(id: string): unknown;
    queryRenderedFeatures(
      point: [number, number],
      options: { layers: string[] },
    ): { properties?: Record<string, unknown> | null }[];
  },
  point: [number, number],
): string | null {
  const over = PRESSABLE_LAYERS.filter((id) => map.getLayer(id));
  if (over.length && map.queryRenderedFeatures(point, { layers: over }).length)
    return null;
  const id = map.queryRenderedFeatures(point, { layers: [GAUGE_LAYER] })[0]
    ?.properties?.id;
  return typeof id === "string" ? id : null;
}
type Drawn = { properties?: Record<string, unknown> | null };

/** Under an open plan the user's own pins and lines are `muted`, and the
 *  plan's win. */
export function ownLast<F extends Drawn>(features: readonly F[]): F[] {
  return [...features].sort(
    (a, b) => Number(!!a.properties?.muted) - Number(!!b.properties?.muted),
  );
}

/** Whether a press on a track leaves it to a plan's line under the same spot. */
export function yieldsToPlanLine(
  track: Drawn | undefined,
  routes: readonly Drawn[],
): boolean {
  return (
    !!track?.properties?.muted &&
    routes.some((route) => !route.properties?.muted)
  );
}

/**
 * The place a press at `point` picks, or null. A drawn pin or badge under the
 * press wins, the topmost if several; otherwise, of the hit discs it falls in,
 * the pin whose centre is nearest, so the wider target never takes a press
 * from a pin that is closer to it.
 */
export function pressedPlaceId(
  map: {
    getLayer(id: string): unknown;
    queryRenderedFeatures(
      point: [number, number],
      options: { layers: string[] },
    ): {
      properties?: Record<string, unknown> | null;
      geometry?: { type: string; coordinates?: unknown } | null;
    }[];
    project(lngLat: [number, number]): { x: number; y: number };
    unproject(point: [number, number]): { lng: number };
  },
  point: [number, number],
): string | null {
  const query = (ids: string[]) => {
    const present = ids.filter((id) => map.getLayer(id));
    return present.length
      ? map.queryRenderedFeatures(point, { layers: present })
      : [];
  };
  const idOf = (f: { properties?: Record<string, unknown> | null }) =>
    typeof f.properties?.id === "string" ? f.properties.id : null;
  const drawn = ownLast(query(PLACE_MARK_LAYERS)).find(idOf);
  if (drawn) return idOf(drawn);
  // A feature's longitude is its world copy's at 0; project it on the copy
  // pressed, or a pin across the 180th meridian is a world away.
  const pressedLng = map.unproject(point).lng;
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const feature of ownLast(query(PLACE_HIT_LAYERS))) {
    const id = idOf(feature);
    if (!id || feature.geometry?.type !== "Point") continue;
    const [lng, lat] = feature.geometry.coordinates as [number, number];
    const wrap = Math.round((pressedLng - lng) / 360) * 360;
    const at = map.project([lng + wrap, lat]);
    const distance = Math.hypot(at.x - point[0], at.y - point[1]);
    if (distance < bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

/** How long after its panel closes a press on the gauge still counts as the
 *  press that closed it. */
export const GAUGE_RETAP_MS = 500;

/** Whether a press on gauge `id` is the one that just closed its panel. The
 *  panel closes on pointerdown and the map's click comes after, so without
 *  this the same press would open it again. */
export function pressClosedGauge(
  id: string,
  closed: { id: string; at: number } | null,
  now: number,
): boolean {
  return closed?.id === id && now - closed.at < GAUGE_RETAP_MS;
}

/**
 * Stacks the topo entries' layers (`groups`, bottom of the map first) directly
 * under `TOPO_CEILING`, each group's layers in their own order.
 */
export function stackTopoLayers(
  map: {
    getLayer(id: string): unknown;
    moveLayer(id: string, beforeId?: string): unknown;
  },
  groups: readonly (readonly string[])[],
): void {
  let before = map.getLayer(TOPO_CEILING) ? TOPO_CEILING : undefined;
  for (const group of [...groups].reverse()) {
    const present = group.filter((lid) => map.getLayer(lid));
    for (const lid of present) map.moveLayer(lid, before);
    if (present.length > 0) before = present[0];
  }
}

/**
 * Over the vector basemap, moves the Terrain group (`layerIds`, each key's
 * layers bottom first) out of the topo band and into the basemap, under its
 * roads and labels. `anchorId` turns a Protomaps id into the map's.
 */
export function moveTerrainIntoBasemap(
  map: { moveLayer(id: string, beforeId?: string): unknown },
  layerIds: Readonly<Record<TerrainLayerKey, readonly string[]>>,
  anchorId: (protomapsLayerId: string) => string,
): void {
  for (const [lid, before] of terrainBeforeIds(layerIds, anchorId))
    map.moveLayer(lid, before);
}
