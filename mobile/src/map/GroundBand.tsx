// The ground band, bottom to top: topo overlays (a sharpened area's
// vegetation), GeoPDFs, vector imports. Drawn by the map and by the save
// screen's preview, from the same lists.
import type { NativeSyntheticEvent } from "react-native";
import {
  GeoJSONSource,
  Layer,
  type PressEvent,
} from "@maplibre/maplibre-react-native";
import { MAP_INK } from "@logjam/shared";

import type { GeoPdfImport } from "../geopdf/geoPdfImportsDb";
import type { VectorImport } from "../imports/importsDb";
import { PLAN_DIM } from "../plans/planMap";
import { ResolvedSource } from "./ResolvedSource";
import { resolveMapSource, type ResolveContext } from "./sourceResolver";
import type { TopoOverlayRef } from "./topoOverlays";

/** A vector import with its file on this phone (`path` set: the caller filters). */
type DrawnImport = Pick<VectorImport, "id" | "color" | "path">;

export type GroundMounts = ReturnType<typeof groundMounts>;

export function groundMounts(
  overlayRefs: readonly TopoOverlayRef[],
  geoPdfs: readonly Pick<GeoPdfImport, "id">[],
  ctx: ResolveContext,
) {
  return {
    overlays: overlayRefs.map((ref) => ({
      ref,
      resolved: resolveMapSource(ref, ctx).filter((r) => r.status === "ok"),
    })),
    geoPdfs: geoPdfs.map((geoPdf) => ({
      geoPdf,
      resolved: resolveMapSource(
        { kind: "geopdf-import", importId: geoPdf.id },
        ctx,
      ).filter((r) => r.status === "ok"),
    })),
  };
}

/** The band's layer ids, bottom to top, for `chainBeforeIds`. */
export function groundBandIds(
  mounts: GroundMounts,
  imports: readonly DrawnImport[],
): string[] {
  return [
    ...mounts.overlays.flatMap(({ resolved }) =>
      resolved.map((r) => `topo-layer-${r.key}`),
    ),
    ...mounts.geoPdfs.flatMap(({ geoPdf, resolved }) =>
      resolved.map(() => `geopdf-layer-${geoPdf.id}`),
    ),
    ...imports.flatMap((i) => [
      `import-fill-${i.id}`,
      `import-line-${i.id}`,
      `import-point-${i.id}`,
    ]),
  ];
}

export function GroundBandLayers({
  mounts,
  imports,
  beforeIds,
  dim = false,
  onImportPress,
}: {
  mounts: GroundMounts;
  imports: readonly DrawnImport[];
  beforeIds: Record<string, string>;
  /** Faint, under a plan on the map. */
  dim?: boolean;
  onImportPress?: (
    importId: string,
    event: NativeSyntheticEvent<PressEvent>,
  ) => void;
}) {
  return (
    <>
      {/* Topo overlays: one translucent RasterLayer each. */}
      {mounts.overlays.flatMap(({ resolved }) =>
        resolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            <Layer
              key={`topo-layer-${r.key}`}
              type="raster"
              id={`topo-layer-${r.key}`}
              beforeId={beforeIds[`topo-layer-${r.key}`]}
              style={{ rasterOpacity: 0.8 }}
            />
          </ResolvedSource>
        )),
      )}

      {/* GeoPDF imports: device-tiled MBTiles rendered through
          the resolver's local-artifact path — one translucent RasterLayer
          per ready import, above the overlay band. */}
      {mounts.geoPdfs.flatMap(({ geoPdf, resolved }) =>
        resolved.map((r) => (
          <ResolvedSource key={r.key} resolved={r}>
            <Layer
              key={`geopdf-layer-${geoPdf.id}`}
              type="raster"
              id={`geopdf-layer-${geoPdf.id}`}
              beforeId={beforeIds[`geopdf-layer-${geoPdf.id}`]}
              // Full opacity (1), not `geoPdf.opacity`: the layers sheet has
              // no opacity control, so reading the column would leave
              // imports with no way to adjust opacity. A future opacity
              // control re-wires this line and the default in
              // importPipeline together.
              style={{ rasterOpacity: 1 }}
            />
          </ResolvedSource>
        )),
      )}

      {/* Vector imports: device-local GeoJSON from user files,
          above the overlay band, below the place layers. Each
          import is one GeoJSONSource read straight off disk. */}
      {imports.map((imported) => (
        <GeoJSONSource
          key={imported.id}
          id={`import-${imported.id}`}
          data={`file://${imported.path}`}
          onPress={
            onImportPress
              ? (event) => onImportPress(imported.id, event)
              : undefined
          }
        >
          <Layer
            key={`import-fill-${imported.id}`}
            type="fill"
            id={`import-fill-${imported.id}`}
            beforeId={beforeIds[`import-fill-${imported.id}`]}
            filter={["==", "$type", "Polygon"] as never}
            style={{
              fillColor: imported.color,
              fillOpacity: dim ? PLAN_DIM * 0.2 : 0.2,
            }}
          />
          <Layer
            key={`import-line-${imported.id}`}
            type="line"
            id={`import-line-${imported.id}`}
            beforeId={beforeIds[`import-line-${imported.id}`]}
            filter={
              [
                "any",
                ["==", "$type", "LineString"],
                ["==", "$type", "Polygon"],
              ] as never
            }
            style={{
              lineColor: imported.color,
              lineWidth: 3,
              lineOpacity: dim ? PLAN_DIM : 0.9,
              lineJoin: "round",
              lineCap: "round",
            }}
          />
          <Layer
            key={`import-point-${imported.id}`}
            type="circle"
            id={`import-point-${imported.id}`}
            beforeId={beforeIds[`import-point-${imported.id}`]}
            filter={["==", "$type", "Point"] as never}
            style={{
              circleRadius: 5,
              circleColor: imported.color,
              circleStrokeColor: MAP_INK.ring,
              circleStrokeWidth: 1.5,
              circleOpacity: dim ? PLAN_DIM : 1,
              circleStrokeOpacity: dim ? PLAN_DIM : 1,
            }}
          />
        </GeoJSONSource>
      ))}
    </>
  );
}
