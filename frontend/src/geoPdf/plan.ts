// What a GeoPDF reads from the archives of the region its sheet is in, worked
// out from its config alone. The renderer plans its strips from the same
// functions, and the dialog's background prefetch (prefetch.ts) asks the same
// question before any render, so both name the same tiles. Pure; nothing here
// touches the network.
import {
  BASEMAP_CATALOG,
  computeTileToMapTransform,
  computeZoom,
  geoPdfBaseTileZoom,
  geoPdfMaxNativeZoom,
  NSW_STYLE,
  TARGET_DPI,
  wrapTileX,
  type SharpenedOverlay,
  type TerrainArchive,
  type TileLayer,
  type TileCoord,
  type TileToMapTransform,
  type VectorArchive,
} from "@logjam/shared";
import {
  areasOnPage,
  contourTilesBySource,
  demBlockRows,
  overlaysDrawn,
  STATEWIDE,
  terrainReadZoom,
  terrainTileReader,
  terrainTileReads,
  vectorReadZoom,
  type TerrainTileRead,
} from "./terrain";
import { sheetTerrain, type SheetTerrain } from "./sheetTerrain";
import { displayZoomForScale } from "./draw/common";
import type { GeoPdfRenderInput } from "./types";

/** The map's size and the zooms it is drawn and read at. */
export function printGeometry(config: GeoPdfRenderInput["config"]) {
  const { north, south, east, west } = config.extent;
  const centreLat = (north + south) / 2;
  const zoom = computeZoom(
    config.scale,
    centreLat,
    TARGET_DPI,
    geoPdfMaxNativeZoom(config.baseLayer),
  );
  const probe = computeTileToMapTransform(zoom, north, south, east, west, 1, 1);
  return {
    centreLat,
    zoom,
    nativeW: Math.round(probe.srcW),
    nativeH: Math.round(probe.srcH),
    // Overlays are read as deep as the print allows whatever the sheet is.
    overlayZoom: computeZoom(config.scale, centreLat, TARGET_DPI, 18),
  };
}
export type PrintGeometry = ReturnType<typeof printGeometry>;

/** The tiles a raster base is read from, placed on the print's map image. */
export function rasterBaseTiles(
  config: GeoPdfRenderInput["config"],
  g: PrintGeometry,
) {
  const { north, south, east, west } = config.extent;
  return computeTileToMapTransform(
    geoPdfBaseTileZoom(config.baseLayer, config.scale, g.centreLat),
    north,
    south,
    east,
    west,
    g.nativeW,
    g.nativeH,
  );
}

/** Whether the sheet's base layer is a vector catalogue entry, read from an archive. */
export const isVectorBase = (config: GeoPdfRenderInput["config"]): boolean =>
  BASEMAP_CATALOG.some((e) => e.id === config.baseLayer && e.kind === "vector");

/**
 * The archive and tiles a vector base is read from, or null for a raster base
 * or where `archive` is null (the sheet's region has none).
 * The tile zoom follows the style zoom it is drawn at, not the print's: more
 * pixels on the page do not put more features in a tile.
 */
export function vectorBasemap(
  config: GeoPdfRenderInput["config"],
  g: PrintGeometry,
  archive: VectorArchive | null,
) {
  if (!isVectorBase(config) || !archive) return null;
  const { north, south, east, west } = config.extent;
  const styleZoom = displayZoomForScale(config.scale, g.centreLat);
  const zoom = Math.floor(Math.min(styleZoom, archive.maxzoom));
  return {
    path: archive.archivePath,
    styleZoom,
    transform: computeTileToMapTransform(
      Math.max(zoom, 0),
      north,
      south,
      east,
      west,
      g.nativeW,
      g.nativeH,
    ),
  };
}

/** Whether the base layer is a provider's own vector tiles, drawn here. */
export const isHostedBase = (config: GeoPdfRenderInput["config"]): boolean =>
  BASEMAP_CATALOG.some(
    (e) => e.id === config.baseLayer && e.kind === "hosted-vector",
  );

/**
 * The finest scale denominator whose sheet still draws the NSW map's walking
 * tracks, which only its z16 tiles hold. 1:25 000 is the state's own bushwalking
 * sheet, and a track's dashes there are about 1 mm wide; past it an A0 sheet
 * would also ask the server for thousands of tiles. Guard:
 * e2e/geopdf-render.spec.ts ("reads its z16 tiles").
 */
export const NSW_TRACKS_MAX_SCALE = 25_000;

/**
 * The tiles the NSW Base Map is read from, or null for any other base: the
 * main source overzoomed past its deepest zoom, and the detail source on a
 * sheet fine enough to draw it. No prefetch: a third party's tiles are read
 * only when a print is asked for.
 */
export function hostedBasemap(
  config: GeoPdfRenderInput["config"],
  g: PrintGeometry,
) {
  if (!isHostedBase(config)) return null;
  const { north, south, east, west } = config.extent;
  const styleZoom = displayZoomForScale(config.scale, g.centreLat);
  const read = (id: string) => {
    const source = NSW_STYLE.sources[id]!;
    const zoom = Math.max(
      source.minzoom,
      Math.min(Math.floor(styleZoom), source.maxzoom),
    );
    return {
      urlTemplate: source.tiles[0]!,
      transform: computeTileToMapTransform(
        zoom,
        north,
        south,
        east,
        west,
        g.nativeW,
        g.nativeH,
      ),
    };
  };
  return {
    styleZoom,
    main: read(NSW_STYLE.sourceId),
    detail:
      config.scale <= NSW_TRACKS_MAX_SCALE
        ? read(NSW_STYLE.detailSourceId)
        : null,
  };
}

/** The DEM tiles one layer reads, per strip. */
export type TerrainBlocks = {
  demZoom: number;
  t: TileToMapTransform;
  cols: number;
  rows: number;
  read: (z: number, x: number, y: number) => TerrainTileRead;
  /** Per span: the DEM tile rows it draws from (halo included) and its reads. */
  blocks: { r0: number; r1: number; reads: TerrainTileRead[] }[];
};

/**
 * The tiles a heights or slope layer reads for each span of map rows (a
 * strip's drawn rows), in the DEM block `demBlockRows` gives it. `archive` is
 * the sheet's region's, which sets the deepest zoom it holds.
 */
export function planTerrainBlocks(
  config: GeoPdfRenderInput["config"],
  g: PrintGeometry,
  areas: readonly SharpenedOverlay[],
  archiveLayer: "heights" | "slope",
  archive: Pick<TerrainArchive, "maxzoom">,
  spans: readonly { from: number; to: number }[],
): TerrainBlocks {
  const { north, south, east, west } = config.extent;
  const demZoom = terrainReadZoom(
    Math.min(g.zoom, g.overlayZoom),
    archive.maxzoom,
    areas,
  );
  const t = computeTileToMapTransform(
    demZoom,
    north,
    south,
    east,
    west,
    g.nativeW,
    g.nativeH,
  );
  const last = t.tiles[t.tiles.length - 1]!;
  const cols = last.x - t.minTileX + 1;
  const rows = last.y - t.minTileY + 1;
  const read = terrainTileReader(areas, archiveLayer, archive.maxzoom);
  const blocks = spans.map((span) => {
    const { r0, r1 } = demBlockRows(span.from, span.to, t, rows);
    const tiles: TileCoord[] = [];
    for (let r = r0; r <= r1; r++)
      for (let c = 0; c < cols; c++)
        tiles.push({ z: demZoom, x: t.minTileX + c, y: t.minTileY + r });
    // Heights are stretched up from an ancestor (smooth); slope is not.
    return {
      r0,
      r1,
      reads: terrainTileReads(tiles, demZoom, read, archiveLayer === "heights"),
    };
  });
  return { demZoom, t, cols, rows, read, blocks };
}

/** A read of a statewide archive: its path under the origin, and the tile. */
export type StatewideRead = {
  path: string;
  z: number;
  x: number;
  y: number;
};

/** The address of one tile of a public set's `{z}/{x}/{y}` template; a column past the date line wraps. */
export function publicTileAddress(template: string, r: TileCoord): string {
  return template
    .replace("{z}", `${r.z}`)
    .replace("{x}", `${wrapTileX(r.x, r.z)}`)
    .replace("{y}", `${r.y}`);
}

/** Heights with an archive are opened ahead; a public tile set has nothing to open, only its template to use. */
export function openHeights<T>(
  heights: Pick<TileLayer, "archivePath" | "urlTemplate"> | null,
  open: (path: string) => T,
  take: (template: string) => void,
): T | null {
  if (heights?.archivePath) return open(heights.archivePath);
  if (heights?.urlTemplate) take(heights.urlTemplate);
  return null;
}

/** One height or slope tile: over HTTP where `url` is a public set's template, else from the archive at it. */
export function readSheetTile<T>(
  url: string,
  r: TileCoord,
  http: (address: string) => T,
  archive: () => T,
): T {
  return url.includes("{z}") ? http(publicTileAddress(url, r)) : archive();
}

/**
 * Every statewide tile a render of this config reads, each once: the vector
 * base, the heights for the hillshade, the slope, the contours. Reads an area serves are left
 * out (they are presigned, never prefetched). The whole map is one span: the
 * strips' blocks overlap by their halo and together cover exactly that.
 */
export function statewideReads(
  input: GeoPdfRenderInput,
  terrain: SheetTerrain = sheetTerrain(input.config.extent),
): StatewideRead[] {
  const { config } = input;
  const g = printGeometry(config);
  if (!(g.nativeW > 0 && g.nativeH > 0)) return [];
  const areas = areasOnPage(input.areas, config.extent);
  const drawn = overlaysDrawn(config, terrain);
  const out = new Map<string, StatewideRead>();
  const add = (path: string, r: TileCoord) =>
    out.set(`${path} ${r.z}/${r.x}/${r.y}`, { path, ...r });
  const basemap = vectorBasemap(config, g, terrain.vector);
  if (basemap)
    for (const tile of basemap.transform.tiles) add(basemap.path, tile);
  const whole = [{ from: 0, to: g.nativeH }];
  const layers: [TileLayer | null, "heights" | "slope"][] = [
    [drawn.hillshade ? terrain.heights : null, "heights"],
    [config.overlays.includes("slope") ? terrain.slope : null, "slope"],
  ];
  for (const [layer, archiveLayer] of layers) {
    // A public tile set is read over HTTP as the sheet is drawn, not ahead.
    const path = layer?.archivePath;
    if (!layer || !path) continue;
    for (const r of planTerrainBlocks(
      config,
      g,
      areas,
      archiveLayer,
      layer,
      whole,
    ).blocks[0]!.reads)
      if (r.source === STATEWIDE) add(path, r);
  }
  const contourZoom = vectorReadZoom(
    terrain.contours,
    config.scale,
    g.centreLat,
    g.overlayZoom,
  );
  if (terrain.contours && contourZoom !== null && drawn.contours) {
    const { north, south, east, west } = config.extent;
    const t = computeTileToMapTransform(
      contourZoom,
      north,
      south,
      east,
      west,
      g.nativeW,
      g.nativeH,
    );
    const tiles = contourTilesBySource(areas, t.tiles).get(STATEWIDE) ?? [];
    for (const tile of tiles) add(terrain.contours.archivePath, tile);
  }
  const landZoom = vectorReadZoom(
    terrain.land,
    config.scale,
    g.centreLat,
    g.overlayZoom,
  );
  if (terrain.land && landZoom !== null && config.overlays.includes("land")) {
    const { north, south, east, west } = config.extent;
    const t = computeTileToMapTransform(
      landZoom,
      north,
      south,
      east,
      west,
      g.nativeW,
      g.nativeH,
    );
    for (const tile of t.tiles) add(terrain.land.archivePath, tile);
  }
  return [...out.values()];
}
