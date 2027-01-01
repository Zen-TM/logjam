import {
  areasInRegion,
  contourClaim,
  type ContourSpec,
  drawnMaxzoom,
  layerIn,
  type Region,
  WEATHER_MAP,
  type SharpenedOverlay,
  type TerrainLayerKey,
  type TileLayer,
  WORLD,
  worldFillCredit,
} from "@logjam/shared";

import { terrainEntryId } from "./layerOrder";
import { WEATHER_CREDIT_HTML } from "./weatherLayers";
import {
  isRouted,
  routedAttribution,
  terrainAddress,
  terrainTileTemplate,
  WORLD_BOUNDS,
  WORLD_CONTOURS_KEY,
} from "./terrainRouter";

/** A tile source the router answers, in place of an archive's own URL. */
export type RoutedTiles = {
  template: string;
  minzoom: number;
  maxzoom: number;
  bounds: readonly [number, number, number, number];
};

/** One Terrain layer as an entry of `topoLayers`, beside the topo areas' layers. */
export type TerrainEntry = {
  id: string;
  pmtilesUrl: string;
  format:
    | "vector"
    | "slope"
    | "coverage"
    | "fire"
    | "land"
    | "hillshade"
    | "weather";
  attribution: string;
  /** The archive's first zoom, which the hillshade fades in from. */
  minzoom?: number;
  tiles?: RoutedTiles;
  /** The spec of its contour lines, where it is not the drawn region's. */
  contourSpec?: ContourSpec;
  /** The world's contour lines round the region's, drawn with them. */
  beside?: TerrainEntry;
};

/**
 * The Terrain group's layers of `region` as entries of `topoLayers`, beside the
 * topo areas' layers. A layer the region has no archive for has no entry, and
 * a map over no region has none at all. Same origin, like the vector basemap:
 * `/master/*` is served by the web distribution and proxied in dev. An id is
 * `terrainEntryId`'s, with no dash, and the contours' ends in "contours":
 * Map.tsx splits a layer id at its first dash and styles an entry as contours
 * by that word. Guard: `terrainEntries.test.ts` ("names each entry so its
 * layer is read back from the id").
 *
 * For a user who can see sharpened `areas` that `region` holds, the surfaces
 * a sharpened area replaces are read through the router (terrainRouter.ts), to
 * the deeper of the region archive's top zoom and the deepest zoom an area
 * holds. Contours stop at z14 either way, and deeper zooms overzoom it. Where
 * `world` declares contours too, the region's entry carries the world's lines
 * `beside` it, each source cut to its side of the claim (`contourClaim`). The
 * hillshade and slope are routed too wherever `world` declares that layer, to
 * put the world tier round the region's ground, over the whole world's
 * extent; with none (prod) they read the region's archive as they always have.
 * Guard: `terrainEntries.test.ts` (the describe "the world tier under a
 * region", "routes the hillshade over the whole world where the world declares
 * it").
 */
export function terrainEntries(
  region: Region | null,
  areas: readonly SharpenedOverlay[],
  world: Region = WORLD,
): Partial<Record<TerrainLayerKey, TerrainEntry>> {
  if (!region) return {};
  const held = areasInRegion(region, areas);
  const deepest = Math.max(...held.map((a) => a.zmax));

  const entry = (
    key: Exclude<TerrainLayerKey, "weather">,
    format: TerrainEntry["format"],
  ): TerrainEntry | null => {
    const archive: TileLayer | null = layerIn(region, key);
    if (!archive) return null;
    // The region's archive holds the world's heights past its own data
    // whether or not the world has a tier of its own for this layer, so the
    // world's heights are credited beside the region's on the hillshade, the
    // slope and the contours. Guard: `terrainEntries.test.ts` ("credits the
    // world's heights on each layer declared filled, whatever tiers the world
    // declares").
    const fill =
      key === "hillshade" || key === "slope" || key === "contours"
        ? worldFillCredit(region, world, key === "hillshade" ? "heights" : key)
        : null;
    const credit = fill
      ? `${archive.creditHtml} ${fill.creditHtml}`
      : archive.creditHtml;
    const plain = {
      id: terrainEntryId(region, key),
      pmtilesUrl: terrainAddress(archive),
      format,
      attribution: credit,
      minzoom: archive.minzoom,
    };
    // The world tier under the region's hillshade and slope: its contours are
    // a source of their own, beside the region's (`beside`, below).
    const under =
      (key === "hillshade" || key === "slope") && region.id !== world.id
        ? layerIn(world, key)
        : null;
    // A public tile set is read through the router even alone, which turns a
    // tile that fails into "draw the parent" where the map would otherwise drop
    // the whole layer.
    const worldLines =
      key === "contours" && contourClaim(region, world)
        ? layerIn(world, key)
        : null;
    const alone =
      held.length === 0 && !under && !worldLines && !archive.urlTemplate;
    if (alone || !isRouted(key)) return plain;
    const template = terrainTileTemplate(region, key, held);
    let beside: TerrainEntry | undefined;
    if (worldLines) {
      const lines = terrainTileTemplate(region, WORLD_CONTOURS_KEY, held);
      beside = {
        id: terrainEntryId(world, key),
        pmtilesUrl: lines,
        format,
        attribution: worldLines.creditHtml,
        minzoom: worldLines.minzoom,
        contourSpec: world.contourSpec,
        tiles: {
          template: lines,
          minzoom: worldLines.minzoom,
          maxzoom: worldLines.maxzoom,
          bounds: WORLD_BOUNDS,
        },
      };
    }
    return {
      ...plain,
      ...(beside && { beside }),
      // In the source key, so a new set of areas gets a new source.
      pmtilesUrl: template,
      minzoom: Math.min(archive.minzoom, under?.minzoom ?? archive.minzoom),
      attribution: routedAttribution(credit, held, under?.creditHtml),
      tiles: {
        template,
        minzoom: Math.min(archive.minzoom, under?.minzoom ?? archive.minzoom),
        maxzoom:
          key === "contours"
            ? archive.maxzoom
            : Math.max(
                drawnMaxzoom(archive),
                under ? drawnMaxzoom(under) : 0,
                deepest,
              ),
        bounds:
          under || worldLines || archive.urlTemplate
            ? WORLD_BOUNDS
            : (layerIn(region, "heights")?.coverage ?? archive.coverage),
      },
    };
  };

  // Weather's archive changes with the layer and step: App.tsx names the one
  // to draw (`useWeatherMap`), and this is only the id and the credit.
  const weather: TerrainEntry | null = layerIn(region, "weather")
    ? {
        id: terrainEntryId(region, "weather"),
        pmtilesUrl: `${window.location.origin}/${WEATHER_MAP.prefix}`,
        format: "weather",
        attribution: WEATHER_CREDIT_HTML,
      }
    : null;

  const made = {
    weather,
    contours: entry("contours", "vector"),
    land: entry("land", "land"),
    coverage: entry("coverage", "coverage"),
    fire: entry("fire", "fire"),
    slope: entry("slope", "slope"),
    hillshade: entry("hillshade", "hillshade"),
  } satisfies Record<TerrainLayerKey, TerrainEntry | null>;
  return Object.fromEntries(
    Object.entries(made).filter(([, entry]) => entry !== null),
  ) as Partial<Record<TerrainLayerKey, TerrainEntry>>;
}
