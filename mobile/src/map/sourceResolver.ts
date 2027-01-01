// MapSourceResolver — pure resolution of logical map layers to concrete tile
// sources. Every tile source on the mobile map flows through here, so later
// stages (offline downloads, imports) change *data* (the artifacts registry),
// never the map screen.
//
// Policy (shared/DESIGN.md):
//  - Full-coverage artifacts (topo overlays, imports): local-first ALWAYS once
//    downloaded — connectivity flaps never remount a mid-place overlay.
//  - Subset-coverage artifacts (basemap regions): offline, the local region(s)
//    alone. Online, saved ground is drawn from the phone whatever the signal:
//    MapLibre stretches a coarse remote tile over one that is still loading, so
//    a remote source on top blurs a sharp saved tile on a weak signal, and it
//    never tells JS that a tile is slow. A raster basemap's saved clips sit
//    OVER its remote source up to the detail they were saved at, and under it
//    past that (`resolveBasemap`). A vector basemap is never stacked on its own
//    saves (its labels would draw twice): it is one source or the other, saved
//    while the view lies wholly inside a save (`savedClipOver` for ours,
//    `viewInSavedNsw` for NSW's) and remote elsewhere. The contours, hillshade
//    and slope follow the same rule (`savedTerrainOver`).
//  - OSM-family basemaps are online-only by policy; offline they resolve to
//    "unavailable" and the picker greys them out.
//
// Privacy: artifacts carry region bboxes (place-area coordinates). Never log
// a MapArtifact path or bbox; resolver results carry no bbox provenance
// beyond the bounds MapLibre needs.
import {
  areasInRegion,
  BASEMAP_CATALOG,
  layerIn,
  lonMid,
  lonOverlap,
  lonWidth,
  NSW_STYLE,
  REGIONS,
  REGION_MIN_ZOOM,
  WORLD,
  contourClaim,
  drawnMaxzoom,
  wrapLon,
  type BasemapCatalogEntry,
  type Region,
  SHARPENED_SOURCE_PREFIX,
  TERRAIN_ROUTED_FROM,
  CLAIM_ZOOM,
  regionClaim,
  TIER_OF_ARCHIVE_LAYER,
  type TileLayer,
  type TileRange,
  type LidarBlock,
  type RoutedTerrain,
  type SharpenedArea,
  type SharpenedOverlay,
  type TerrainArchive,
  type TerrainArchiveLayer,
  type TerrainLayerKey,
  type TopoLayerFormat,
  type TopoLayerKey,
  vectorIn,
  withLidarBlocks,
  worldFillCredit,
} from "@logjam/shared";

import type { NswStore } from "../offline/nswStore";

import {
  sharpenedArchiveAddress,
  terrainRoutes,
  tileRectBounds,
  tilesMeeting,
  tilesOutside,
  tileRectCovering,
  type TileRect,
} from "./terrainRoutes";
import type { TileJson } from "./tileJsonFile";

/**
 * A string, as the catalogue's ids are data: `resolveMapSource` throws on one it
 * does not hold, and `basemapMeta.test.ts` ("are all ids the resolver draws")
 * covers every id a picker lists.
 */
export type BasemapId = BasemapCatalogEntry["id"];

export type LogicalLayerRef =
  /**
   * `region` is the one the map shows (`regionShown`): the vector basemap is
   * read from its archive, online outside a save (`vectorFromSave`), and from
   * the clips saved of it.
   * Any other basemap ignores it. Required, so that a caller cannot leave the
   * vector map with no archive by leaving it out.
   */
  | {
      kind: "basemap";
      basemapId: BasemapId;
      region: Region | null;
      /**
       * Online, the basemap whose saved clips draw with this one's remote
       * source: the user's pick. Differs from `basemapId` while the pick's
       * server is down and `basemapId` stands in for it (`basemapToShow`); its
       * clips then draw over the fallback. Omitted, `basemapId` itself.
       */
      clipsOf?: BasemapId;
    }
  | {
      kind: "topo-overlay";
      jobId: string;
      layer: TopoLayerKey;
      format: TopoLayerFormat;
      /** Presigned pmtiles URL from /topo-jobs/completed-overlays (null if expired). */
      remoteUrl: string | null;
      attribution?: string;
    }
  /**
   * One Terrain group layer of `region`, the one the map shows
   * (`regionShown`): the layer is not drawn where `region` has none. `viewport`
   * picks the one saved clip drawn offline below the zoom routing starts at.
   * `shared/src/terrain.ts` holds the layers.
   */
  | {
      kind: "terrain";
      /** Weather has no archive of the region's to resolve: it is read from the forecast's own files (`weatherSource`). */
      layer: Exclude<TerrainLayerKey, "weather">;
      region: Region | null;
      viewport?: Viewport | null;
      /**
       * Contours of the world entry only: the region whose lines are drawn over
       * it, so the world's are read outside that region's claim alone.
       */
      beside?: Region | null;
    }
  | { kind: "geopdf-import"; importId: string }
  | { kind: "vector-import"; importId: string };

export type ResolvedTileSource =
  | {
      status: "ok";
      /** Stable identity — React key for the source component; change ⇔ remount. */
      key: string;
      /**
       * `raster-dem`: a terrarium DEM, which MapLibre draws itself.
       * `hosted-vector`: the NSW vector map, whose source and layers are part
       * of the map's style (basemap/shellStyle.ts), so nothing mounts for it.
       */
      sourceType: "vector" | "raster" | "raster-dem" | "hosted-vector";
      url?: string;
      tiles?: string[];
      tileSize?: number;
      minZoom?: number;
      maxZoom?: number;
      bounds?: [west: number, south: number, east: number, north: number];
      /** Read from a TileJSON the phone writes, in place of `url` (tileJsonFile.ts). */
      tileJson?: TileJson;
      /** The zooms its layers draw at, where they don't draw at every zoom. */
      layerMinZoom?: number;
      layerMaxZoom?: number;
      /**
       * Drawn only when the TileJSONs of the rest cannot be written
       * (`writeTileJsons`): the plain archive at every zoom, with the cuts
       * along it dropped, and dropped itself when they are written.
       */
      fallbackOnly?: true;
      attribution?: string;
      origin: "remote" | "local";
      /**
       * On a saved clip of a raster basemap: `above` the remote source (the
       * pick's own, or the fallback that stands in for it), offline too, or,
       * online, `below` it at the zooms past the clip's own detail.
       */
      placement?: "below" | "above";
      /** A saved NSW vector map's areas: its one source has no `bounds`. */
      savedBoxes?: [west: number, south: number, east: number, north: number][];
    }
  | {
      status: "unavailable";
      key: string;
      reason:
        | "offline-not-downloaded"
        | "online-only-source"
        | "no-remote-url"
        | "not-available-here";
    };

export interface MapArtifact {
  id: string;
  /**
   * `dem-region` is the odd one out: the worldwide terrarium clips are never
   * resolved to a tile source, because nothing draws them. They hold the
   * terrarium tiles the elevation sampler reads offline
   * (`offline/demLookup.ts`), and exist here so they are registered, sized,
   * grouped and deleted like every other downloaded file. The `nsw-5m` clip is
   * also drawn, as the Terrain group's hillshade (`holdsHillshade`).
   */
  kind:
    | "basemap-region"
    | "dem-region"
    /** A clip of the statewide contours, saved with the basemap they draw on. */
    | "contours-region"
    /** A clip of the statewide slope, saved the same way. */
    | "slope-region"
    /** A clip of the Land overlay, saved the same way. */
    | "land-region"
    /** A clip of the Fire history overlay, saved the same way. */
    | "fire-region"
    /** A clip of the Coverage overlay, saved the same way. */
    | "coverage-region"
    /** A clip of the public LiDAR survey outlines, read by the Detail row. */
    | "surveys-region"
    | "topo-overlay"
    | "geopdf-import"
    | "vector-import";
  /** basemapId | "<jobId>/<layer>" | importId */
  logicalKey: string;
  format: "pmtiles" | "mbtiles";
  sourceType: "vector" | "raster" | "raster-dem";
  /** Absolute app-private path, backup-excluded. */
  path: string;
  bbox: [number, number, number, number] | null;
  minzoom: number | null;
  maxzoom: number | null;
  sizeBytes: number;
  downloadedAt: string;
  /** Set when an update replaced an older file of the same card: that file's
   *  own first-saved time. See `cardDates`. */
  firstSavedAt?: string | null;
  /**
   * User's display rename for the Saved tab (optional — absent on artifacts
   * built outside the registry). Display only: resolution keys off
   * `logicalKey`, never this.
   */
  label?: string | null;
  /**
   * The download run this came from — one "Save an offline map" tap covering one
   * area with several basemaps. Saved groups its cards by this; `groupLabel` is
   * the name the user gave that area. Both absent on artifacts that predate
   * grouping (and on imports), which then stand alone. Display only, like
   * `label`: resolution keys off `logicalKey`.
   */
  groupId?: string | null;
  groupLabel?: string | null;
  /**
   * The CDN path of the archive a vector basemap clip was cut from: the vector
   * map draws only the clips cut from the archive of the region it shows
   * (`holdsBasemap`). Null on every other artifact, and on a vector clip saved
   * before it was kept.
   */
  archivePath?: string | null;
  /**
   * The upstream style a saved NSW vector map's tiles belong to (see
   * `outOfDateSave`). Null on every other artifact.
   */
  styleVersion?: string | null;
  /**
   * The public LiDAR block a saved clip was cut from, as the index listed it:
   * what the offline map and sampler rank and draw it by, with no index. Kept
   * on the file's own row, so it goes when the file does. Null on every other
   * artifact.
   */
  block?: LidarBlock | null;
}

export interface ResolveContext {
  /**
   * The one file the saved NSW vector map is drawn from, and the saves it holds
   * (nswStore.ts). A save it does not hold is not saved ground here.
   */
  nswStore?: Pick<NswStore, "path" | "ids"> | null;
  /**
   * Online, draw the NSW vector map from that file: the view lies wholly inside
   * up-to-date saves (`viewInSavedNsw`).
   */
  nswFromSave?: boolean;
  /**
   * Online, draw our vector map from this saved clip (an artifact id) alone:
   * the view lies wholly inside it (`savedClipOver`).
   */
  vectorFromSave?: string | null;
  connectivity: "online" | "offline";
  artifacts: MapArtifact[];
  /** e.g. TOPO_CDN_BASE_URL — protomaps archive + glyph/sprite host. */
  cdnBaseUrl: string;
  /**
   * The sharpened areas the user can see, from completed-overlays: online,
   * the Terrain group reads each one's own archive inside it.
   */
  sharpenedAreas?: readonly SharpenedOverlay[];
  /**
   * The public LiDAR blocks near the view (lidarFeed.ts), drawn from the CDN
   * online only; offline the saved clips of blocks are drawn (`savedBlocks`).
   * `sharpenedAreas` is then already ranked against all of them
   * (`withLidarBlocks`).
   */
  lidarBlocks?: readonly LidarBlock[];
  /**
   * The account's kept areas (offline/sharpenedAreaStore.ts): offline, the
   * Terrain group reads the clips saved of them.
   */
  keptSharpenedAreas?: readonly SharpenedArea[];
  /** The tier under every region's hillshade and slope: `WORLD` unless a test says. */
  world?: Region;
}

const RASTER_TILE_SIZE = 256;
/** Matches TILE_SIZE in shared/src/geoPdfImport/tilePlan.ts. */
const GEOPDF_TILE_SIZE = 512;

// Deterministic non-cryptographic hash for source keys (djb2). A rotated
// presigned URL yields a new key → remount → native re-fetch, which is the
// only reliable update path in the wrapper.
export function hashKey(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function catalogEntry(basemapId: string): BasemapCatalogEntry | undefined {
  return BASEMAP_CATALOG.find((entry) => entry.id === basemapId);
}

/** The uri a saved clip is read from; `savedGroundBoxes` finds a clip by it. */
export const localArtifactUri = (
  artifact: Pick<MapArtifact, "format" | "path">,
): string =>
  artifact.format === "pmtiles"
    ? `pmtiles://file://${artifact.path}`
    : `mbtiles://${artifact.path}`;

function localArtifactSource(
  artifact: MapArtifact,
  logicalId: string,
  attribution?: string,
): Extract<ResolvedTileSource, { status: "ok" }> {
  const uri = localArtifactUri(artifact);
  const key = `${logicalId}:local:${hashKey(uri)}`;
  return {
    status: "ok",
    key,
    sourceType: artifact.sourceType,
    // PMTiles rides the source `url`; MBTiles rides `tiles`.
    ...(artifact.format === "pmtiles" ? { url: uri } : { tiles: [uri] }),
    // SIX region tiles are 256; a GeoPDF import is written at 512 by the tile
    // planner. Declaring 256 for both would make MapLibre pick a tile z one level
    // deeper than it should, hitting maxZoom a level early and overzooming:
    // blurry at walking zoom.
    ...(artifact.sourceType === "raster" && {
      tileSize:
        artifact.kind === "geopdf-import" ? GEOPDF_TILE_SIZE : RASTER_TILE_SIZE,
    }),
    ...(artifact.minzoom != null && { minZoom: artifact.minzoom }),
    ...(artifact.maxzoom != null && { maxZoom: artifact.maxzoom }),
    // A box over the 180° line (east past 180) has no bounds a tile source
    // takes: it is left out, and the source loads whole. Guard: "leaves
    // `bounds` off a sheet across the 180° line" in sourceResolver.test.ts.
    ...(artifact.bbox != null &&
      artifact.bbox[0] >= -180 &&
      artifact.bbox[2] <= 180 && { bounds: artifact.bbox }),
    ...(attribution && { attribution }),
    origin: "local",
  };
}

/**
 * Whether a saved file is a clip of `basemapId`'s map as it is drawn over
 * `region`. For the vector map that is a clip cut from the archive of that
 * region: one of another region's, or saved before clips kept their archive,
 * is not drawn there. The resolver, the offline notice and the place page's
 * coverage row all ask this one question. Guard: `sourceResolver.test.ts`
 * ("holdsBasemap").
 */
export function holdsBasemap(
  artifact: Pick<MapArtifact, "kind" | "logicalKey" | "archivePath">,
  basemapId: string,
  region: Region | null,
): boolean {
  if (artifact.kind !== "basemap-region" || artifact.logicalKey !== basemapId) {
    return false;
  }
  if (basemapId !== "protomaps") return true;
  const archive = vectorIn(region);
  return archive !== null && artifact.archivePath === archive.archivePath;
}

/**
 * A saved NSW vector map whose tiles were made for another style than the one
 * bundled: its symbol numbers may mean other things now, so its card asks for
 * an update and the offline map says so. Guard: `sourceResolver.test.ts`
 * ("an out of date NSW save").
 */
export function outOfDateSave(
  artifact: Pick<MapArtifact, "kind" | "logicalKey" | "styleVersion">,
): boolean {
  return (
    artifact.kind === "basemap-region" &&
    artifact.logicalKey === NSW_STYLE.sourceId &&
    artifact.styleVersion !== NSW_STYLE.version
  );
}

/**
 * The map zoom a saved raster clip's detail runs out at, or null where the
 * remote goes no deeper than the clip. MapLibre draws a 256 px tile of zoom z
 * from map zoom z - 1.5 (it rounds), so tiles past `savedMaxZoom` start at
 * `savedMaxZoom - 0.5`. Guard: `sourceResolver.test.ts` ("gives way to the
 * remote past the detail it was saved at").
 */
function savedDetailEnd(
  savedMaxZoom: number,
  remoteMaxZoom: number,
): number | null {
  return remoteMaxZoom > savedMaxZoom ? savedMaxZoom - 0.5 : null;
}

function resolveBasemap(
  basemapId: BasemapId,
  ctx: ResolveContext,
  region: Region | null,
  clipsOf: BasemapId,
): ResolvedTileSource[] {
  const logicalId = `basemap:${basemapId}`;
  const online = ctx.connectivity === "online";
  // Oldest first: a stack mounted later draws on top (`BAND_MARKERS`), and the
  // registry lists the newest first. Where saves overlap, the newest wins
  // until a style reload (`BAND_MARKERS`).
  const regions = ctx.artifacts
    .filter((a) => holdsBasemap(a, basemapId, region))
    .reverse();

  /**
   * Online, `remote` then the saved clips of `clipsOf` over it, whether it is
   * the pick's own or another basemap standing in for a pick whose server is
   * down. Where the pick's own remote goes deeper than a clip, the clip gives
   * way past its detail (`savedDetailEnd`) and a second source of it lies under
   * the remote there, for tiles that do not load. Never the vector map's clips
   * (`protomaps`): stacked, its labels would draw twice. The side is
   * `placement`, which MapScreen turns into a named band, not mount order.
   * Guard: `sourceResolver.test.ts` ("saved clips and the remote source").
   */
  const withSavedClips = (remote: ResolvedTileSource): ResolvedTileSource[] => {
    const entry = catalogEntry(clipsOf);
    if (entry?.kind !== "raster") return [remote];
    const under: ResolvedTileSource[] = [];
    const over: ResolvedTileSource[] = [];
    for (const a of ctx.artifacts
      .filter((a) => holdsBasemap(a, clipsOf, null))
      .reverse()) {
      const clip = localArtifactSource(
        a,
        `basemap:${clipsOf}`,
        entry.attribution,
      );
      const end =
        clipsOf === basemapId && a.maxzoom != null
          ? savedDetailEnd(a.maxzoom, entry.displayMaxZoom)
          : null;
      over.push({
        ...clip,
        placement: "above",
        ...(end !== null && { layerMaxZoom: end }),
      });
      if (end !== null)
        under.push({
          ...clip,
          key: `${clip.key}:past`,
          placement: "below",
          layerMinZoom: end,
        });
    }
    return [...under, remote, ...over];
  };

  if (basemapId === "protomaps") {
    // Self-hosted vector basemap, read from the archive of the region the map
    // shows: remote online, or the one saved clip the view lies inside
    // (`vectorFromSave`), and offline the clips saved from that archive. A
    // clip of another region's archive is never drawn here, nor one saved
    // before clips named their archive (`holdsBasemap`). Guard:
    // `sourceResolver.test.ts` ("offline: draws only the clips cut from the
    // archive of the region shown").
    const archive = vectorIn(region);
    const protomapsEntry = catalogEntry("protomaps");
    if (!protomapsEntry) {
      throw new Error("protomaps missing from BASEMAP_CATALOG");
    }
    if (!archive) {
      return [
        { status: "unavailable", key: logicalId, reason: "not-available-here" },
      ];
    }
    const inView = regions.find((r) => r.id === ctx.vectorFromSave);
    if (online && inView) {
      return withSavedClips(
        localArtifactSource(inView, logicalId, protomapsEntry.attribution),
      );
    }
    if (online) {
      const url = `pmtiles://${ctx.cdnBaseUrl}/${archive.archivePath}`;
      return withSavedClips({
        status: "ok",
        key: `${logicalId}:remote:${hashKey(url)}`,
        sourceType: "vector",
        url,
        attribution: protomapsEntry.attribution,
        origin: "remote",
      });
    }
    if (regions.length > 0) {
      return regions.map((r) =>
        localArtifactSource(r, logicalId, protomapsEntry.attribution),
      );
    }
    return [
      {
        status: "unavailable",
        key: logicalId,
        reason: "offline-not-downloaded",
      },
    ];
  }

  const entry = catalogEntry(basemapId);
  // The NSW vector map: one source, never stacked (two stacks would label
  // everything twice). The file of every saved area offline, and online inside
  // them; otherwise the service.
  if (entry?.kind === "hosted-vector") {
    const base = {
      status: "ok",
      sourceType: "hosted-vector",
      attribution: entry.attribution,
    } as const;
    const held = regions.filter((a) => ctx.nswStore?.ids.includes(a.id));
    const saved = held.length > 0 ? ctx.nswStore!.path : null;
    if (online && !(ctx.nswFromSave && saved)) {
      return [{ ...base, key: `${logicalId}:remote`, origin: "remote" }];
    }
    if (!saved) {
      return [
        {
          status: "unavailable",
          key: logicalId,
          reason: "offline-not-downloaded",
        },
      ];
    }
    const uri = `mbtiles://${saved}`;
    return [
      {
        ...base,
        key: `${logicalId}:local:${hashKey(uri)}`,
        tiles: [uri],
        savedBoxes: held.flatMap((a) => (a.bbox ? [a.bbox] : [])),
        origin: "local",
      },
    ];
  }
  if (entry?.kind !== "raster") {
    // Fail loudly — an unknown basemap id is a programming error, not a
    // degradable state. The one vector entry is drawn above.
    throw new Error(`Unknown basemap id: ${basemapId}`);
  }

  if (online) {
    const key = `${logicalId}:remote:${hashKey(entry.urlTemplate)}`;
    return withSavedClips({
      status: "ok",
      key,
      sourceType: "raster",
      tiles: [entry.urlTemplate],
      tileSize: RASTER_TILE_SIZE,
      maxZoom: entry.displayMaxZoom,
      attribution: entry.attribution,
      origin: "remote",
    });
  }

  // Offline.
  if (!entry.offlineCapable) {
    return [
      { status: "unavailable", key: logicalId, reason: "online-only-source" },
    ];
  }
  if (regions.length > 0) {
    // In the band they take online: MapLibre RN moves a layer when its anchor
    // changes, one at a time, so clips anchored to each other would be left
    // under the remote when the signal returns. Guard: `layerOrder.test.ts`
    // ("keeps every clip over the remote when the signal returns").
    return regions.map((r) => ({
      ...localArtifactSource(r, logicalId, entry.attribution),
      placement: "above" as const,
    }));
  }
  return [
    { status: "unavailable", key: logicalId, reason: "offline-not-downloaded" },
  ];
}

/** The overview map as the Protomaps vector basemap credits it: the same data. */
const OVERVIEW_KEY = "basemap:overview";

/**
 * The bundled overview map (basemap/overviewAsset.ts, built by
 * scripts/basemap/build-overview.sh), drawn under every basemap while the phone
 * is offline so the zooms below a saved area's own are never blank or in
 * patches. Null online, where the basemap draws the whole map itself, and
 * until the file is on the phone. Guard: `sourceResolver.test.ts` ("the
 * overview map").
 */
export function resolveOverview(
  fileUri: string | null,
  connectivity: ResolveContext["connectivity"],
  maxZoom: number,
): Extract<ResolvedTileSource, { status: "ok" }> | null {
  if (connectivity === "online" || fileUri == null) return null;
  const attribution = catalogEntry("protomaps")?.attribution;
  const url = `pmtiles://${fileUri}`;
  return {
    status: "ok",
    key: `${OVERVIEW_KEY}:local:${hashKey(url)}`,
    sourceType: "vector",
    url,
    maxZoom,
    ...(attribution && { attribution }),
    origin: "local",
  };
}

function resolveTopoOverlay(
  ref: Extract<LogicalLayerRef, { kind: "topo-overlay" }>,
  ctx: ResolveContext,
): ResolvedTileSource[] {
  const logicalKey = `${ref.jobId}/${ref.layer}`;
  const logicalId = `topo-overlay:${logicalKey}`;
  // Full-coverage: local-first ALWAYS — even online.
  const local = ctx.artifacts.find(
    (a) => a.kind === "topo-overlay" && a.logicalKey === logicalKey,
  );
  if (local) {
    return [localArtifactSource(local, logicalId, ref.attribution)];
  }
  if (ctx.connectivity !== "online") {
    return [
      {
        status: "unavailable",
        key: logicalId,
        reason: "offline-not-downloaded",
      },
    ];
  }
  if (!ref.remoteUrl) {
    return [{ status: "unavailable", key: logicalId, reason: "no-remote-url" }];
  }
  const url = `pmtiles://${ref.remoteUrl}`;
  return [
    {
      status: "ok",
      key: `${logicalId}:remote:${hashKey(url)}`,
      sourceType: ref.format,
      url,
      ...(ref.format === "raster" && { tileSize: RASTER_TILE_SIZE }),
      ...(ref.attribution && { attribution: ref.attribution }),
      origin: "remote",
    },
  ];
}

const boxesMeet = (
  [w1, s1, e1, n1]: readonly number[],
  [w2, s2, e2, n2]: readonly number[],
) => w1 <= e2 && w2 <= e1 && s1 <= n2 && s2 <= n1;

/** An area as routing reads it: `tiles` is the archive its TileJSON names. */
type RoutedArea = RoutedTerrain & { tiles: string };

/**
 * The kind each of an area's saved clips is filed as: the statewide clip's of
 * the same layer, under the area's id. Read where clips are filed
 * (`regionClipKind`) and where the offline map looks them up.
 */
export const AREA_CLIP_KIND: Record<TerrainArchiveLayer, MapArtifact["kind"]> =
  {
    heights: "dem-region",
    slope: "slope-region",
    contours: "contours-region",
  };

/** The public LiDAR blocks saved clips were cut from, one per block and rev. */
export function savedBlocks(
  artifacts: readonly Pick<MapArtifact, "block">[],
): LidarBlock[] {
  const byId = new Map<string, LidarBlock>();
  for (const { block } of artifacts) if (block) byId.set(block.id, block);
  return [...byId.values()];
}

/**
 * The areas saved on this phone: each clip of one of the account's kept
 * areas, its range read back from its bounds. A clip of an area no longer
 * listed (deleted or unshared) stays on disk but is not drawn.
 */
function savedAreaClips(
  ctx: ResolveContext,
  layer: TerrainArchiveLayer,
): RoutedArea[] {
  // The account's areas, and the public blocks the saved clips carry.
  const kept = withLidarBlocks(
    ctx.keptSharpenedAreas ?? [],
    savedBlocks(ctx.artifacts),
  );
  return ctx.artifacts.flatMap((clip) => {
    if (clip.kind !== AREA_CLIP_KIND[layer] || !clip.bbox) return [];
    const area = kept.find(
      (a) => clip.logicalKey === `${SHARPENED_SOURCE_PREFIX}${a.id}`,
    );
    if (!area) return [];
    return [
      {
        ...area,
        // Each clip routes on its own: two saved areas can hold one area.
        id: clip.id,
        tiles15: tileRectCovering(15, clip.bbox),
        tiles: `pmtiles://file://${clip.path}`,
      },
    ];
  });
}

/**
 * The statewide clips saved on this phone, as areas to route: drawing two
 * paints their shared tiles twice, so from z15 each tile comes from one.
 * A clip holds every z15 tile its save's box touches. Guard:
 * `sourceResolver.test.ts` ("routes two saved clips offline").
 */
function savedStatewideClips(
  ctx: ResolveContext,
  holds: (clip: MapArtifact) => boolean,
  credit: string,
): RoutedArea[] {
  return ctx.artifacts.flatMap((clip) =>
    holds(clip) && clip.bbox
      ? [
          {
            id: clip.id,
            zmax: clip.maxzoom ?? 15,
            tiles15: tileRectCovering(15, clip.bbox),
            coverage: clip.bbox,
            contours: false,
            credit,
            createdAt: "",
            // Under everything saved: an area, a block, a superseded area.
            tier: 3 as const,
            tiles: `pmtiles://file://${clip.path}`,
          },
        ]
      : [],
  );
}

/**
 * The Terrain group where the user can see a sharpened area, or where the
 * world tier is read (online for the hillshade and slope; offline for the
 * hillshade, from the saved `worldClip`): the statewide
 * source up to the zoom routing starts at, then one source per
 * `terrainRoutes` rectangle, each kept to its tiles by its TileJSON's bounds
 * and read from one archive. Online, the areas are the list's, each read at
 * its fixed address (sharpenedArchives.ts). Offline, they are the area clips
 * saved on this phone and, for a layer that draws one statewide clip when
 * two or more are saved, those clips too. Otherwise each statewide rectangle
 * reads every saved statewide clip that reaches it. A sharpened area routes
 * only inside the `region` it lies in: the source of another region has
 * nothing to put it over. With no area and no world tier, the statewide
 * source alone as before.
 * Guard: `sourceResolver.test.ts` ("routes the Terrain group", "routes saved
 * areas offline", "routes two saved clips offline", "routes a sharpened area
 * only inside its region", "puts the world tier round a region").
 */
function routeTerrain(
  statewide: ResolvedTileSource[],
  archive: Pick<
    TileLayer,
    "id" | "minzoom" | "maxzoom" | "credit" | "coverage"
  >,
  layer: TerrainArchiveLayer,
  ctx: ResolveContext,
  holds: ((clip: MapArtifact) => boolean) | undefined,
  region: Region,
  /** The saved clip of the world's heights the hillshade reads offline. */
  worldClip?: MapArtifact,
): ResolvedTileSource[] {
  // `uri` is what a routed TileJSON reads: an archive's, or a tile template.
  const drawn = statewide.flatMap((s) => {
    if (s.status !== "ok") return [];
    const uri = s.url ?? s.tiles?.[0];
    return uri ? [{ ...s, uri }] : [];
  });
  const online = drawn.some((s) => s.origin === "remote");
  if (online && drawn.length !== 1) return statewide;
  // The world's own clips stop short of where routing starts: over ground no
  // region covers, the one clip chosen is drawn.
  const world = ctx.world ?? WORLD;
  const clips =
    !online && holds && region.id !== world.id
      ? savedStatewideClips(ctx, holds, archive.credit)
      : [];
  const areas: RoutedArea[] = online
    ? areasInRegion(region, [
        ...(ctx.sharpenedAreas ?? []).map((area) => ({
          ...area,
          tiles: `pmtiles://${sharpenedArchiveAddress(area.id, layer)}`,
        })),
        // Public, at its own path on the CDN: no transform, unlike an area's.
        // A block without contours has no path, and none is routed to it.
        ...(ctx.lidarBlocks ?? []).map((block) => ({
          ...block,
          tiles: `pmtiles://${ctx.cdnBaseUrl}/${block.paths[layer]}`,
        })),
      ])
    : [
        ...areasInRegion(region, savedAreaClips(ctx, layer)),
        ...(clips.length > 1 ? clips : []),
      ];
  // The world's contours are sources of their own (`worldContours`); here the
  // region's are only cut to its claim, online and offline, so no line is drawn
  // twice.
  const lines = layer === "contours" ? contourClaim(region, world) : null;
  // The world tier under the region's hillshade and slope. Offline it is read
  // from a saved clip of the world's heights, which only the hillshade is
  // given, at the zooms the clip holds.
  // Guard: `sourceResolver.test.ts` ("shades the saved ground outside a
  // region's claim offline, the region's inside").
  const tier =
    layer !== "contours" && region.id !== world.id
      ? layerIn(world, TIER_OF_ARCHIVE_LAYER[layer])
      : null;
  const under = online
    ? tier && { ...tier, maxzoom: drawnMaxzoom(tier) }
    : tier && worldClip
      ? {
          ...tier,
          urlTemplate: localArtifactUri(worldClip),
          minzoom: Math.max(tier.minzoom, worldClip.minzoom ?? tier.minzoom),
          maxzoom: Math.min(tier.maxzoom, worldClip.maxzoom ?? tier.maxzoom),
        }
      : null;
  if (areas.length === 0 && !under && !lines) return statewide;
  const z = TERRAIN_ROUTED_FROM[layer];
  const sourceType = layer === "contours" ? "vector" : "raster-dem";
  // A tile is the region's or the world's whole. The region's archive holds
  // the world's heights past its own data, out to whole tiles of the world's
  // deepest zoom (`regionClaim`, ADR 0055), so where the claim ends the world's
  // tile begins and nothing is left blank, though a source's bounds cut no finer
  // than its tile zoom and the world stops below z15 here. Guard:
  // `sourceResolver.test.ts` ("leaves no ground between the region's z15 source
  // and the world's top tiles").
  // Online the world is read past the zoom the claim is cut at (`onlineMaxzoom`).
  const claim = under
    ? regionClaim(region, archive, online ? tier!.maxzoom : under.maxzoom)
    : (lines ?? undefined);
  const sourceOf = (
    id: string,
    tiles: string,
    tileZoom: { min: number; max: number },
    rectZoom: number,
    rect: TileRect,
    attribution: string,
    layerZoom: { min: number; max?: number },
  ): ResolvedTileSource => {
    const tileJson: TileJson = {
      tiles: [tiles],
      minzoom: tileZoom.min,
      maxzoom: tileZoom.max,
      bounds: tileRectBounds(rectZoom, rect),
      ...(sourceType === "raster-dem" && { encoding: "terrarium" }),
    };
    return {
      status: "ok",
      // The layer's zooms are part of the identity: two sources with the same
      // tiles and different zooms are two sources.
      key: `${id}:routed:${hashKey(JSON.stringify([tileJson, layerZoom]))}`,
      sourceType,
      tileJson,
      layerMinZoom: layerZoom.min,
      ...(layerZoom.max !== undefined && { layerMaxZoom: layerZoom.max }),
      attribution,
      origin: online ? "remote" : "local",
    };
  };
  const bounded = (
    tiles: string,
    maxzoom: number,
    rect: TileRect,
    attribution: string,
  ) =>
    sourceOf(
      archive.id,
      tiles,
      { min: z, max: maxzoom },
      z,
      rect,
      attribution,
      { min: z },
    );
  // Below the zoom routing starts: the region's archive alone, or where the
  // world tier is read, the region's archive one source per zoom over the
  // tiles that meet its claim, and the world's over the rest (`worldBands`). A
  // coarse tile meeting two of the claim's ranges is drawn by one source, not
  // one per range.
  // ponytail: assumes the region's archive reaches z14, which every region's
  // does (`terrainTiers.test.ts`, "every region's hillshade": "reaches z14, and
  // the world's starts where the region's does and reaches the region's
  // first zoom"): a shallower one would draw nothing at the zooms past its
  // own. Upgrade: clamp `zz` to `archive.maxzoom` and overzoom.
  const below: ResolvedTileSource[] = claim
    ? [
        ...drawn.flatMap((s) =>
          Array.from({ length: z - archive.minzoom }, (_, i) => {
            const zz = archive.minzoom + i;
            return tilesMeeting(zz, claim)
              .filter(
                // A saved clip only where it reaches, as past the routed zoom.
                (rect) =>
                  !s.bounds || boxesMeet(s.bounds, tileRectBounds(zz, rect)),
              )
              .map((rect) =>
                sourceOf(
                  archive.id,
                  s.uri,
                  { min: zz, max: zz },
                  zz,
                  rect,
                  archive.credit,
                  { min: zz, max: zz + 1 },
                ),
              );
          }).flat(),
        ),
        // A saved clip only where it reaches.
        ...(under
          ? worldBands(
              under,
              archive,
              claim,
              areas,
              ctx.cdnBaseUrl,
              sourceOf,
            ).filter(
              (s) =>
                online ||
                !worldClip?.bbox ||
                (s.status === "ok" &&
                  boxesMeet(worldClip.bbox, s.tileJson!.bounds!)),
            )
          : []),
        ...drawn.map(({ uri: _, ...s }) => ({
          ...s,
          fallbackOnly: true as const,
        })),
      ]
    : statewide.map((s) => (s.status === "ok" ? { ...s, layerMaxZoom: z } : s));
  return [
    ...below,
    ...terrainRoutes(areas, layer, claim).flatMap((route) =>
      route.archive === "statewide"
        ? // Each saved clip only where it reaches: a clip's bounds are its
          // save's box, and the CDN's archive has none.
          drawn
            .filter(
              (s) =>
                !s.bounds ||
                boxesMeet(s.bounds, tileRectBounds(z, route.tiles)),
            )
            .map((s) =>
              bounded(
                s.uri,
                s.maxZoom ?? archive.maxzoom,
                route.tiles,
                archive.credit,
              ),
            )
        : // An area's contours are z14 alone; past its deepest zoom
          // MapLibre draws its tiles larger, as Logjam Web draws the parent.
          [
            bounded(
              route.archive.tiles,
              layer === "contours" ? z : route.archive.zmax,
              route.tiles,
              route.archive.credit,
            ),
          ],
    ),
  ];
}

/**
 * The world tier's sources for a region's `claim`: for each zoom the world
 * has tiles at, up to the one routing starts at, the tiles of that zoom the
 * claim does not meet, as rectangles of the world's archive (a tile it meets is
 * the region's, drawn by its own source: `claimMeets`). A region's first zoom
 * is where its claim starts: below it the world has every tile. The deepest
 * zoom is drawn larger past it, and also leaves the ground of every area, so
 * the world's tile never lies under a region's or an area's finer one. Logjam
 * GPS reads the world only to z15 and overzooms it; Logjam Web reads it to its
 * own deepest zoom.
 *
 * A world whose deepest zoom is shallower than z15 has two bands there: up to
 * z15 only the claim is left out, because areas route from z15 and the ground
 * of one outside the claim would be blank before it; from z15 the tiles the
 * claim or an area meets are left out, as the region draws them from there.
 *
 * // ponytail: one source per zoom and rectangle, because a source's bounds
 * keep every tile they touch, so one rectangle cannot leave a different
 * tile set at each zoom. Upgrade: cut at one zoom if a source per rectangle
 * and zoom shows in the map's cost (`regionClaim` cuts each border ring into
 * at most `CLAIM_STRIPS` rectangles so that it does not).
 * Guard: `sourceResolver.test.ts` ("puts the world tier round a region").
 */
function worldBands(
  under: TileLayer,
  region: { minzoom: number },
  claim: readonly TileRange[],
  areas: readonly RoutedArea[],
  cdnBaseUrl: string,
  sourceOf: (
    id: string,
    tiles: string,
    tileZoom: { min: number; max: number },
    rectZoom: number,
    rect: TileRect,
    attribution: string,
    layerZoom: { min: number; max?: number },
  ) => ResolvedTileSource,
): ResolvedTileSource[] {
  const tiles =
    under.urlTemplate ?? `pmtiles://${cdnBaseUrl}/${under.archivePath}`;
  const top = Math.min(under.maxzoom, CLAIM_ZOOM);
  const band = (
    z: number,
    holes: readonly TileRange[],
    layerZoom: { min: number; max?: number },
  ) =>
    tilesOutside(z, holes).map((rect) =>
      sourceOf(
        under.id,
        tiles,
        { min: z, max: z },
        z,
        rect,
        under.credit,
        layerZoom,
      ),
    );
  const held = (z: number) => (z >= region.minzoom ? claim : []);
  const areaTiles = areas.map((a) => a.tiles15 as TileRange);
  const bands: ResolvedTileSource[] = [];
  // Below the region's first zoom the world has every tile, so one source
  // holds all of those zooms.
  let first = under.minzoom;
  if (region.minzoom - under.minzoom > 1) {
    const last = region.minzoom - 1;
    bands.push(
      ...tilesOutside(last, []).map((rect) =>
        sourceOf(
          under.id,
          tiles,
          { min: under.minzoom, max: last },
          last,
          rect,
          under.credit,
          { min: under.minzoom, max: region.minzoom },
        ),
      ),
    );
    first = region.minzoom;
  }
  for (let z = first; z <= top; z++) {
    if (z < top) bands.push(...band(z, held(z), { min: z, max: z + 1 }));
    else if (top < CLAIM_ZOOM) {
      bands.push(...band(z, held(z), { min: z, max: CLAIM_ZOOM }));
      bands.push(
        ...band(z, [...held(CLAIM_ZOOM), ...areaTiles], { min: CLAIM_ZOOM }),
      );
    } else bands.push(...band(z, [...held(z), ...areaTiles], { min: z }));
  }
  return bands;
}

/**
 * A statewide archive of Logjam's own, like the vector basemap: the CDN's
 * archive online, the clips saved of it (`clips`) offline.
 */
function resolveStatewide(
  archive: Pick<
    TileLayer,
    | "id"
    | "archivePath"
    | "urlTemplate"
    | "credit"
    | "minzoom"
    | "maxzoom"
    | "onlineMaxzoom"
  >,
  sourceType: "vector" | "raster-dem",
  clips: MapArtifact["kind"] | null,
  ctx: ResolveContext,
  choose: (regions: MapArtifact[]) => MapArtifact[] = (regions) => regions,
  /** Which of the `clips` kind may be drawn (a `dem-region` holds several DEMs). */
  keep: (artifact: MapArtifact) => boolean = () => true,
): ResolvedTileSource[] {
  const logicalId = archive.id;
  if (ctx.connectivity === "online") {
    // A public tile set is read by its template: there is no archive of it.
    if (archive.urlTemplate) {
      return [
        {
          status: "ok",
          key: `${logicalId}:remote:${hashKey(archive.urlTemplate)}`,
          sourceType,
          tiles: [archive.urlTemplate],
          minZoom: archive.minzoom,
          maxZoom: drawnMaxzoom(archive),
          attribution: archive.credit,
          origin: "remote",
        },
      ];
    }
    const url = `pmtiles://${ctx.cdnBaseUrl}/${archive.archivePath}`;
    return [
      {
        status: "ok",
        key: `${logicalId}:remote:${hashKey(url)}`,
        sourceType,
        url,
        attribution: archive.credit,
        origin: "remote",
      },
    ];
  }
  const regions = ctx.artifacts.filter((a) => a.kind === clips && keep(a));
  if (regions.length === 0) {
    return [
      {
        status: "unavailable",
        key: logicalId,
        reason: "offline-not-downloaded",
      },
    ];
  }
  return choose(regions).map((r) =>
    localArtifactSource(r, logicalId, archive.credit),
  );
}

/**
 * The world's contour lines beside a region's: its statewide source cut to the
 * tiles outside the region's claim (`contourClaim`), one source per rectangle,
 * at its own zooms and drawn larger past them. Guard: `sourceResolver.test.ts`
 * ("the world's contours beside a region's").
 */
function worldContours(
  statewide: ResolvedTileSource[],
  archive: TerrainArchive,
  claim: readonly TileRange[],
): ResolvedTileSource[] {
  const z = archive.maxzoom;
  return statewide.flatMap((s) => {
    if (s.status !== "ok" || !s.url) return [];
    return tilesOutside(z, claim)
      .map((rect) => tileRectBounds(z, rect))
      .filter((bounds) => !s.bounds || boxesMeet(s.bounds, bounds))
      .map((bounds): ResolvedTileSource => {
        const tileJson: TileJson = {
          tiles: [s.url!],
          minzoom: archive.minzoom,
          maxzoom: z,
          bounds,
        };
        return {
          status: "ok",
          key: `${archive.id}:beside:${hashKey(JSON.stringify(tileJson))}`,
          sourceType: "vector",
          tileJson,
          layerMinZoom: archive.minzoom,
          attribution: archive.credit,
          origin: s.origin,
        };
      });
  });
}

/**
 * Whether a saved file can shade the Terrain group's hillshade offline: a
 * region's height clip, and only one that holds the shallow zooms. A clip saved
 * before `demClipMinZoom` is z15 alone, and draws nothing where the map is
 * zoomed out, so it is no clip for this: an area saved that way says "Needs a
 * connection" until it is saved again. Used by the layers sheet's switch and
 * the resolver's candidates alike, so a z15-only clip never beats a z8-15 one.
 * Answers "is anything saved" over `regions` and the world entry, whose clip
 * shades a map over ground no region covers; what the map draws is only the
 * shown region's clips (`resolveTerrain`). Guards: `sourceResolver.test.ts`
 * ("holdsHillshade", "holdsHillshade and drawsTerrain: the world's clip, where
 * the world declares an archive").
 */
export function holdsHillshade(
  artifact: Pick<MapArtifact, "kind" | "logicalKey" | "minzoom">,
  regions: readonly Region[] = [...REGIONS, WORLD],
): boolean {
  return (
    artifact.kind === "dem-region" &&
    artifact.minzoom != null &&
    regions.some(
      ({ terrain: { heights, hillshade } }) =>
        heights !== undefined &&
        hillshade !== undefined &&
        artifact.logicalKey === heights.id &&
        // A save keeps nothing shallower than `REGION_MIN_ZOOM`.
        artifact.minzoom! <= Math.max(hillshade.minzoom, REGION_MIN_ZOOM),
    )
  );
}

/**
 * Whether a saved file is a clip of a region's contours or slope, not an
 * area's own (a sharpened area's clip is filed as this kind too, under its
 * id). The layers sheet's switches and the resolver read the same test.
 * Guard: `sourceResolver.test.ts` ("holdsContours and holdsSlope").
 */
export const holdsContours = (
  artifact: Pick<MapArtifact, "kind" | "logicalKey">,
  regions: readonly Region[] = [...REGIONS, WORLD],
): boolean =>
  artifact.kind === "contours-region" &&
  regions.some((r) => r.terrain.contours?.id === artifact.logicalKey);

export const holdsSlope = (
  artifact: Pick<MapArtifact, "kind" | "logicalKey">,
  regions: readonly Region[] = REGIONS,
): boolean =>
  artifact.kind === "slope-region" &&
  regions.some((r) => r.terrain.slope?.id === artifact.logicalKey);

export const holdsLand = (artifact: Pick<MapArtifact, "kind">): boolean =>
  artifact.kind === "land-region";

export const holdsFire = (artifact: Pick<MapArtifact, "kind">): boolean =>
  artifact.kind === "fire-region";

export const holdsCoverage = (artifact: Pick<MapArtifact, "kind">): boolean =>
  artifact.kind === "coverage-region";

/**
 * Whether a saved file is one the Terrain group can draw offline, whatever
 * its switch says.
 * Guard: `savedEdges.test.ts` ("savedGroundBoxes").
 */
export const drawsTerrain = (
  artifact: Pick<MapArtifact, "kind" | "logicalKey" | "minzoom">,
  regions: readonly Region[] = [...REGIONS, WORLD],
): boolean =>
  holdsContours(artifact, regions) ||
  holdsSlope(artifact, regions) ||
  holdsLand(artifact) ||
  holdsFire(artifact) ||
  holdsCoverage(artifact) ||
  holdsHillshade(artifact, regions);

/**
 * The one clip drawn offline below the zoom `routeTerrain` takes over: the one
 * covering most of the screen, then the nearest its middle, then the biggest,
 * so a canyon saved inside a wider area doesn't crop the slope to its own edge
 * (before the map first settles, the biggest area). A clip is whole tiles, so
 * areas saved near each other share their low-zoom tiles, and the bands are
 * translucent: drawing every clip paints those tiles twice, darker, with a seam
 * where the overlap ends. Side-by-side saves can still show a line here, at
 * the edge of the clip drawn.
 * Guard: `sourceResolver.test.ts` ("draws one slope clip offline", "draws the
 * wider clip where a saved area sits inside another", "draws the clip covering
 * most of the screen").
 */
function mainRegion(viewport: Viewport | null | undefined) {
  return (regions: MapArtifact[]): MapArtifact[] => {
    const lng = viewport ? lonMid(viewport.west, viewport.east) : 0;
    const lat = viewport ? (viewport.south + viewport.north) / 2 : 0;
    const perLng = Math.cos((lat * Math.PI) / 180);
    const away = ({ bbox }: MapArtifact) => {
      if (!bbox) return Number.POSITIVE_INFINITY;
      if (!viewport) return 0;
      const [west, south, east, north] = bbox;
      const half = lonWidth(west, east) / 2;
      const dx =
        Math.max(Math.abs(wrapLon(lng - (west + half))) - half, 0) * perLng;
      const dy = Math.max(south - lat, 0, lat - north);
      return dx * dx + dy * dy;
    };
    const size = ({ bbox }: MapArtifact) =>
      bbox ? lonWidth(bbox[0], bbox[2]) * (bbox[3] - bbox[1]) : 0;
    const onScreen = ({ bbox }: MapArtifact) => {
      if (!bbox || !viewport) return 0;
      const [west, south, east, north] = bbox;
      const wide = lonOverlap(west, east, viewport.west, viewport.east) ?? 0;
      const tall =
        Math.min(north, viewport.north) - Math.max(south, viewport.south);
      return Math.max(wide, 0) * Math.max(tall, 0);
    };
    return [...regions]
      .sort(
        (a, b) =>
          onScreen(b) - onScreen(a) || away(a) - away(b) || size(b) - size(a),
      )
      .slice(0, 1);
  };
}

function resolveImport(
  ref: Extract<LogicalLayerRef, { kind: "geopdf-import" | "vector-import" }>,
  ctx: ResolveContext,
): ResolvedTileSource[] {
  const logicalId = `${ref.kind}:${ref.importId}`;
  // Imports are device-produced: always local, connectivity-independent.
  const local = ctx.artifacts.find(
    (a) => a.kind === ref.kind && a.logicalKey === ref.importId,
  );
  if (local) return [localArtifactSource(local, logicalId)];
  return [
    { status: "unavailable", key: logicalId, reason: "offline-not-downloaded" },
  ];
}

/**
 * Which of `candidates` have downloaded tiles overlapping the given viewport.
 *
 * The offline notice's evidence, and the reason it is a VIEWPORT test rather
 * than anything simpler. The resolver reports a basemap as available the moment
 * ANY region exists for it, wherever on earth — which is right for the resolver
 * (it is choosing a source, not judging coverage) and useless as a notice: a
 * saved region in one area does not provide coverage when viewing blank ground
 * in another, even though the basemap "resolved". Asking what overlaps the
 * rectangle actually on screen is the only version of the question the user is
 * asking.
 *
 * Overlap, not containment: if any part of a saved region is on screen there is
 * real map saved there, and telling someone to switch away from it would be
 * wrong. The saved ground's outline already draws where the data stops.
 */
export function basemapsCoveringViewport(
  artifacts: readonly MapArtifact[],
  viewport: Viewport,
  candidates: readonly BasemapId[],
  region: Region | null,
): BasemapId[] {
  return candidates.filter((candidate) =>
    artifacts.some(
      (artifact) =>
        holdsBasemap(artifact, candidate, region) &&
        bboxOnScreen(artifact.bbox, viewport),
    ),
  );
}

/** What the map is showing, as its settle event reports it. */
export type Viewport = {
  west: number;
  south: number;
  east: number;
  north: number;
};

/** Whether any part of `[west, south, east, north]` is on screen. */
export function bboxOnScreen(
  bbox: readonly [number, number, number, number] | null | undefined,
  viewport: Viewport,
): boolean {
  if (bbox == null) return false;
  const [west, south, east, north] = bbox;
  return (
    lonOverlap(west, east, viewport.west, viewport.east) !== null &&
    south <= viewport.north &&
    north >= viewport.south
  );
}

/**
 * One Terrain group layer of the region the map shows, as a list of sources:
 * none where that region has no such archive. Every source's key carries the
 * archive's id, so the map crossing into another region swaps it. Offline it
 * draws that region's saved clips alone, so another region's data never
 * carries this one's credit, source layer or paint.
 * Guard: `sourceResolver.test.ts` ("draws the region the map shows", "offline:
 * draws only the clips of the region the map shows").
 */
function resolveTerrain(
  {
    layer,
    region,
    viewport,
    beside,
  }: Extract<LogicalLayerRef, { kind: "terrain" }>,
  ctx: ResolveContext,
): ResolvedTileSource[] {
  const archive = region && layerIn(region, layer);
  if (!region || !archive) return [];
  // A hillshade, slope or contours archive holds the world's heights past the region's
  // own data (`worldFillCredit`), whether it is drawn online or from a saved
  // clip, and whether or not the world declares a tier of its own for the
  // layer: a world that declares heights only has no source to carry its
  // credit. Guard: `sourceResolver.test.ts` ("credits the world's heights on
  // the region's hillshade and slope, online and offline").
  const filledBy =
    layer === "hillshade" || layer === "slope" || layer === "contours"
      ? worldFillCredit(
          region,
          ctx.world ?? WORLD,
          layer === "hillshade" ? "heights" : layer,
        )
      : null;
  const credited = filledBy
    ? { ...archive, credit: `${archive.credit} ${filledBy.credit}` }
    : archive;
  const main = mainRegion(viewport);
  const holdsKind =
    (kind: MapArtifact["kind"]) =>
    (a: MapArtifact): boolean =>
      a.kind === kind && a.logicalKey === archive.id;
  const shown = {
    contours: (a: MapArtifact) => holdsContours(a, [region]),
    slope: (a: MapArtifact) => holdsSlope(a, [region]),
    hillshade: (a: MapArtifact) => holdsHillshade(a, [region]),
  };
  switch (layer) {
    case "contours": {
      if (beside) {
        const claim = contourClaim(beside, region);
        return claim
          ? worldContours(
              resolveStatewide(
                archive,
                "vector",
                "contours-region",
                ctx,
                undefined,
                shown.contours,
              ),
              archive as TerrainArchive,
              claim,
            )
          : [];
      }
      return routeTerrain(
        resolveStatewide(
          credited,
          "vector",
          "contours-region",
          ctx,
          undefined,
          shown.contours,
        ),
        credited,
        "contours",
        ctx,
        undefined,
        region,
      );
    }
    case "land":
      return resolveStatewide(
        archive,
        "vector",
        "land-region",
        ctx,
        main,
        holdsKind("land-region"),
      );
    case "fire":
      return resolveStatewide(
        archive,
        "vector",
        "fire-region",
        ctx,
        main,
        holdsKind("fire-region"),
      );
    case "coverage":
      return resolveStatewide(
        archive,
        "vector",
        "coverage-region",
        ctx,
        main,
        holdsKind("coverage-region"),
      );
    case "slope":
      return routeTerrain(
        resolveStatewide(
          credited,
          "raster-dem",
          "slope-region",
          ctx,
          main,
          shown.slope,
        ),
        credited,
        "slope",
        ctx,
        shown.slope,
        region,
      );
    // The saved height clip is registered as a plain raster (the sampler
    // reads its bytes); here it is drawn as the DEM it is.
    case "hillshade":
      return routeTerrain(
        resolveStatewide(
          credited,
          "raster-dem",
          "dem-region",
          ctx,
          (clips) =>
            main(clips).map((r) => ({ ...r, sourceType: "raster-dem" })),
          shown.hillshade,
        ),
        credited,
        "heights",
        ctx,
        shown.hillshade,
        region,
        // ponytail: one saved world clip, the one in view, as where no region
        // is; route them all if two saves must shade one screen.
        main(
          ctx.artifacts.filter((a) => holdsHillshade(a, [ctx.world ?? WORLD])),
        )[0],
      );
  }
}

export function resolveMapSource(
  ref: LogicalLayerRef,
  ctx: ResolveContext,
): ResolvedTileSource[] {
  switch (ref.kind) {
    case "basemap":
      return resolveBasemap(
        ref.basemapId,
        ctx,
        ref.region,
        ref.clipsOf ?? ref.basemapId,
      );
    case "topo-overlay":
      return resolveTopoOverlay(ref, ctx);
    case "terrain":
      return resolveTerrain(ref, ctx);
    case "geopdf-import":
    case "vector-import":
      return resolveImport(ref, ctx);
  }
}
