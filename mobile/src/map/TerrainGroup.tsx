// The Terrain group as the map draws it — contours, slope, hillshade, land
// tenure, fire and phone coverage — for any screen that shows the map: the
// map itself, and the save screen's preview, which draws what a saved area
// carries. Weather is not here: only the map draws it.
import { useMemo, useState } from "react";
import {
  Images,
  Layer,
  type ColorReliefLayerSpecification,
  type LineLayerSpecification,
} from "@maplibre/maplibre-react-native";
import {
  contourSpecOf,
  coverageCarrierHere,
  drawsCoverage,
  drawsNswContours,
  drawsNswHillshade,
  LAND_EDGE_LINES,
  LAND_EDGE_MINZOOM,
  landColor,
  landEdgeOpacity,
  layerIn,
  nswContourStyle,
  slopeReliefColor,
  SLOPE_MIN_ZOOM,
  zoomFadeIn,
  type CarrierId,
  type Region,
  type TerrainLayerKey,
  type TerrainSwitchKey,
  WORLD,
} from "@logjam/shared";

import {
  COVERAGE_IMAGES,
  coverageLayerFilter,
  coverageLayerId,
  coverageLayerPaint,
  coverageMinZoom,
} from "./coverageLayers";
import { fireLayerIds, fireLayerPaints, fireMinZoom } from "./fireLayers";
import { MAX_LAYER_ZOOM, ResolvedSource, sourceIdFor } from "./ResolvedSource";
import { savedTerrainCtx } from "../offline/coveredByOfflineMaps";
import { useTerrainFromSave } from "../offline/useSavedInView";
import { useSlopeBands } from "./slopeBandsPreference";
import {
  resolveMapSource,
  type BasemapId,
  type ResolveContext,
  type Viewport,
} from "./sourceResolver";
import { hillshadeFadeFrom, hillshadeShading } from "./terrainRoutes";
import { writeTileJsons } from "./tileJsonFile";
import { TopoVectorOverlay, topoVectorLayerIds } from "./TopoVectorOverlay";

/** The shared expression builder's untyped result, as MLRN types the paint. */
type LineColor = NonNullable<
  NonNullable<LineLayerSpecification["paint"]>["line-color"]
>;
type LineOpacity = NonNullable<
  NonNullable<LineLayerSpecification["paint"]>["line-opacity"]
>;
type ColorReliefColor = NonNullable<
  NonNullable<ColorReliefLayerSpecification["paint"]>["color-relief-color"]
>;

export type TerrainGroup = ReturnType<typeof useTerrainGroup>;

export function useTerrainGroup({
  terrainLayers,
  basemapId,
  terrainRegion,
  viewportBbox,
  ctx,
  areasEpoch,
  coverageCarrier,
  savedFirst,
}: {
  terrainLayers: Record<TerrainSwitchKey, boolean>;
  /** The basemap drawn: the contours and hillshade draw only where it takes them. */
  basemapId: BasemapId;
  terrainRegion: Region | null;
  viewportBbox: Viewport | null;
  ctx: ResolveContext;
  areasEpoch: number;
  coverageCarrier: CarrierId | null;
  /** Online too, draw the contours, hillshade and slope from a save that holds
   *  the view. Off for a preview of what a save would fetch. */
  savedFirst: boolean;
}) {
  const connectivity = ctx.connectivity;
  const landArchive = layerIn(terrainRegion, "land");
  const fireArchive = layerIn(terrainRegion, "fire");
  const coverageArchive = layerIn(terrainRegion, "coverage");
  // Online, each of these three is drawn from a saved clip that holds the view,
  // else from the CDN (`savedTerrainOver`).
  // Followed offline too, so a flap at a save's edge does not swap the source.
  const contoursClip = useTerrainFromSave(
    "contours",
    terrainRegion,
    ctx,
    viewportBbox,
    savedFirst,
  );
  const slopeClip = useTerrainFromSave(
    "slope",
    terrainRegion,
    ctx,
    viewportBbox,
    savedFirst,
  );
  const hillshadeClip = useTerrainFromSave(
    "hillshade",
    terrainRegion,
    ctx,
    viewportBbox,
    savedFirst,
  );
  // The world is drawn round a region only online, and not under a save.
  const hillshadeMinZoom = hillshadeFadeFrom(
    terrainRegion,
    ctx.world ?? WORLD,
    connectivity === "online" && hillshadeClip === null,
  );
  // Lit from the map, not the default viewport: MapLibre Native uploads a
  // viewport light once (hillshade_layer_tweaker.cpp), so the shading would
  // depend on the bearing the layer mounted at. One paint for every source.
  // Guard: `terrainRoutes.test.ts` ("hillshadeShading": "is the one fade from
  // the region's first zoom, for every hillshade source").
  const hillshadePaint = {
    "hillshade-illumination-anchor": "map",
    "hillshade-exaggeration": hillshadeShading(hillshadeMinZoom),
  } as const;
  const contoursResolved = useMemo(
    () =>
      drawsNswContours(basemapId, terrainLayers.contours)
        ? writeTileJsons(
            resolveMapSource(
              { kind: "terrain", layer: "contours", region: terrainRegion },
              savedTerrainCtx(ctx, "contours", contoursClip),
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [
      basemapId,
      terrainLayers.contours,
      terrainRegion,
      ctx,
      contoursClip,
      areasEpoch,
    ],
  );
  // The world's lines round the region's, a list of their own for their own
  // spec; drawn from their own saved clip where one holds the view.
  const linesBeside = terrainRegion?.id === WORLD.id ? null : terrainRegion;
  const worldClip = useTerrainFromSave(
    "contours",
    linesBeside && WORLD,
    ctx,
    viewportBbox,
    savedFirst,
  );
  const worldContoursResolved = useMemo(
    () =>
      linesBeside && drawsNswContours(basemapId, terrainLayers.contours)
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "contours",
                region: WORLD,
                beside: linesBeside,
              },
              savedTerrainCtx(ctx, "contours", worldClip),
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [
      basemapId,
      terrainLayers.contours,
      linesBeside,
      ctx,
      worldClip,
      areasEpoch,
    ],
  );
  const landResolved = useMemo(
    () =>
      terrainLayers.land
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "land",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [terrainLayers.land, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  const fireResolved = useMemo(
    () =>
      terrainLayers.fire
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "fire",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [terrainLayers.fire, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  // Once per mount, so the tint ages with the map's own session, no timer.
  const [fireNow] = useState(() => new Date());
  const firePaints = useMemo(
    () => (fireArchive ? fireLayerPaints(fireArchive, fireNow) : null),
    [fireArchive, fireNow],
  );
  // The carrier that counts here: the stored pick only where the region lists
  // it, as the layers sheet reads it, so nothing is fetched or tapped for one
  // the row says is not chosen.
  const carrierHere = coverageCarrierHere(terrainRegion, coverageCarrier);
  const coverageOn = drawsCoverage(terrainLayers.coverage, carrierHere);
  const coverageResolved = useMemo(
    () =>
      coverageOn
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "coverage",
                region: terrainRegion,
                viewport: viewportBbox,
              },
              ctx,
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [coverageOn, terrainRegion, viewportBbox, ctx, areasEpoch],
  );
  const coveragePaint = useMemo(
    () => (coverageArchive ? coverageLayerPaint(coverageArchive) : null),
    [coverageArchive],
  );
  const coverageFilterExpr = useMemo(
    () =>
      coverageArchive && carrierHere
        ? coverageLayerFilter(coverageArchive, carrierHere)
        : undefined,
    [coverageArchive, carrierHere],
  );
  // The view picks which saved clip draws offline and nothing online, where
  // each pan would otherwise route the hillshade and slope over the world tier
  // again and rewrite their TileJSONs. Guard: `sharpenedWiring.test.ts` ("the
  // Terrain group": "re-resolves the hillshade and slope on a pan only offline").
  const terrainViewport = connectivity === "online" ? null : viewportBbox;
  const slopeResolved = useMemo(
    () =>
      terrainLayers.slope
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "slope",
                region: terrainRegion,
                viewport: terrainViewport,
              },
              savedTerrainCtx(ctx, "slope", slopeClip),
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [
      terrainLayers.slope,
      terrainRegion,
      terrainViewport,
      ctx,
      slopeClip,
      areasEpoch,
    ],
  );
  const hillshadeResolved = useMemo(
    () =>
      drawsNswHillshade(basemapId, terrainLayers.hillshade)
        ? writeTileJsons(
            resolveMapSource(
              {
                kind: "terrain",
                layer: "hillshade",
                region: terrainRegion,
                viewport: terrainViewport,
              },
              savedTerrainCtx(ctx, "hillshade", hillshadeClip),
            ).filter((r) => r.status === "ok"),
            areasEpoch,
          )
        : [],
    [
      basemapId,
      terrainLayers.hillshade,
      terrainRegion,
      terrainViewport,
      ctx,
      hillshadeClip,
      areasEpoch,
    ],
  );
  const contoursStyle = useMemo(() => nswContourStyle(basemapId), [basemapId]);
  // The lines of the region the map shows are cut to its own spec.
  const contourSpec = contourSpecOf(terrainRegion);

  return {
    contoursResolved,
    worldContoursResolved,
    slopeResolved,
    landResolved,
    fireResolved,
    coverageResolved,
    hillshadeResolved,
    landArchive,
    fireArchive,
    firePaints,
    coverageArchive,
    coveragePaint,
    coverageFilterExpr,
    hillshadePaint,
    contoursStyle,
    contourSpec,
  };
}

/** The contour sources, each with the spec its lines read by: the world's, then the region's over them. */
const contourSources = (group: TerrainGroup) => [
  ...group.worldContoursResolved.map((r) => ({
    r,
    spec: WORLD.contourSpec,
  })),
  ...group.contoursResolved.map((r) => ({ r, spec: group.contourSpec })),
];

/** Every layer id the group draws, by Terrain key, for `terrainBeforeIds`. */
export function terrainGroupLayerIds(
  group: TerrainGroup,
): Omit<Record<TerrainLayerKey, string[]>, "weather"> {
  return {
    contours: contourSources(group).flatMap(({ r, spec }) =>
      topoVectorLayerIds(
        `terrain-contours-${r.key}`,
        group.contoursStyle,
        spec,
      ),
    ),
    slope: group.slopeResolved.map((r) => `terrain-slope-${r.key}`),
    land: group.landResolved.flatMap((r) => [
      ...LAND_EDGE_LINES.map((_, i) => `terrain-land-edge-${i}-${r.key}`),
    ]),
    fire: group.fireResolved.flatMap((r) => fireLayerIds(r.key)),
    coverage: group.coverageResolved.map((r) => coverageLayerId(r.key)),
    hillshade: group.hillshadeResolved.map((r) => `terrain-hillshade-${r.key}`),
  };
}

export function TerrainGroupLayers({
  group,
  beforeIds,
}: {
  group: TerrainGroup;
  /** Where each layer id goes (`terrainBeforeIds`). */
  beforeIds: Record<string, string>;
}) {
  const slopeBands = useSlopeBands();
  const {
    landArchive,
    fireArchive,
    firePaints,
    coverageArchive,
    coveragePaint,
  } = group;
  return (
    <>
      {/* The Terrain group's shading and slope: MapLibre draws both from
          a terrarium DEM. The bands are a paint expression, so changing
          them on Logjam Web repaints this layer, no rebuild. */}
      {group.hillshadeResolved.map((r) => (
        <ResolvedSource key={r.key} resolved={r}>
          <Layer
            key={`terrain-hillshade-${r.key}`}
            type="hillshade"
            id={`terrain-hillshade-${r.key}`}
            beforeId={beforeIds[`terrain-hillshade-${r.key}`]}
            minzoom={r.layerMinZoom ?? 0}
            maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
            paint={group.hillshadePaint}
          />
        </ResolvedSource>
      ))}
      {landArchive &&
        group.landResolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            {LAND_EDGE_LINES.map(({ width, offset, blur, opacity }, i) => (
              <Layer
                key={`terrain-land-edge-${i}-${r.key}`}
                type="line"
                id={`terrain-land-edge-${i}-${r.key}`}
                source-layer={landArchive.sourceLayer}
                beforeId={beforeIds[`terrain-land-edge-${i}-${r.key}`]}
                minzoom={Math.max(r.layerMinZoom ?? 0, LAND_EDGE_MINZOOM)}
                maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                paint={{
                  "line-color": landColor(landArchive) as LineColor,
                  "line-width": width,
                  "line-offset": offset,
                  "line-blur": blur,
                  "line-opacity": landEdgeOpacity(opacity) as LineOpacity,
                }}
              />
            ))}
          </ResolvedSource>
        ))}
      {fireArchive &&
        firePaints &&
        group.fireResolved.map((r) => {
          const [fillId, edgeId] = fireLayerIds(r.key);
          return (
            <ResolvedSource key={r.key} resolved={r}>
              <Layer
                key={fillId}
                type="fill"
                id={fillId}
                source-layer={fireArchive.sourceLayer}
                beforeId={beforeIds[fillId]}
                minzoom={fireMinZoom(r.layerMinZoom)}
                maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                paint={firePaints.fill}
              />
              <Layer
                key={edgeId}
                type="line"
                id={edgeId}
                source-layer={fireArchive.sourceLayer}
                beforeId={beforeIds[edgeId]}
                minzoom={fireMinZoom(r.layerMinZoom)}
                maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                paint={firePaints.edge}
              />
            </ResolvedSource>
          );
        })}
      {group.coverageResolved.length > 0 ? (
        <Images images={COVERAGE_IMAGES} />
      ) : null}
      {coverageArchive &&
        coveragePaint &&
        group.coverageResolved.map((r) => {
          const id = coverageLayerId(r.key);
          return (
            <ResolvedSource key={r.key} resolved={r}>
              <Layer
                key={id}
                type="fill"
                id={id}
                source-layer={coverageArchive.sourceLayer}
                filter={group.coverageFilterExpr}
                beforeId={beforeIds[id]}
                minzoom={coverageMinZoom(r.layerMinZoom)}
                maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
                paint={coveragePaint}
              />
            </ResolvedSource>
          );
        })}
      {group.slopeResolved.map((r) => (
        <ResolvedSource key={r.key} resolved={r}>
          <Layer
            key={`terrain-slope-${r.key}`}
            type="color-relief"
            id={`terrain-slope-${r.key}`}
            beforeId={beforeIds[`terrain-slope-${r.key}`]}
            minzoom={Math.max(r.layerMinZoom ?? 0, SLOPE_MIN_ZOOM)}
            maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
            paint={{
              "color-relief-opacity": zoomFadeIn(
                SLOPE_MIN_ZOOM,
              ) as unknown as number,
              "color-relief-color": slopeReliefColor(
                slopeBands,
              ) as ColorReliefColor,
            }}
          />
        </ResolvedSource>
      ))}

      {/* The statewide contours: a topo area's contour layers, on the
          statewide archive (or the clips saved from it). */}
      {contourSources(group).map(({ r, spec }) => (
        <ResolvedSource key={r.key} resolved={r}>
          <TopoVectorOverlay
            idPrefix={`terrain-contours-${r.key}`}
            sourceID={sourceIdFor(r.key)}
            beforeIds={beforeIds}
            vectorStyle={group.contoursStyle}
            spec={spec}
            minzoom={r.layerMinZoom ?? 0}
            maxzoom={r.layerMaxZoom ?? MAX_LAYER_ZOOM}
          />
        </ResolvedSource>
      ))}
    </>
  );
}
