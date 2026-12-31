// The single place that branches on url-vs-tiles / vector-vs-raster-vs-DEM.
// Consumers hand it a ResolvedTileSource (status "ok") plus the Layer
// components; layer ids must be suffixed with resolved.key so two
// generations can coexist during a swap.
import type { ReactNode } from "react";
import {
  RasterDEMSource,
  RasterSource,
  VectorSource,
} from "@maplibre/maplibre-react-native";

import type { ResolvedTileSource } from "./sourceResolver";

/**
 * MapLibre's deepest zoom, the `maxzoom` of a layer that draws at every zoom.
 * Set rather than left out, so a layer whose limit is lifted (routing falling
 * back to statewide, a saved clip going offline) gets this one and not a stale
 * value.
 */
export const MAX_LAYER_ZOOM = 24;

export function sourceIdFor(key: string): string {
  return `src-${key}`;
}

export function ResolvedSource({
  resolved,
  children,
}: {
  resolved: Extract<ResolvedTileSource, { status: "ok" }>;
  children: ReactNode;
}) {
  const common = {
    id: sourceIdFor(resolved.key),
    ...(resolved.url != null && { url: resolved.url }),
    ...(resolved.tiles != null && { tiles: resolved.tiles }),
    ...(resolved.minZoom != null && { minzoom: resolved.minZoom }),
    ...(resolved.maxZoom != null && { maxzoom: resolved.maxZoom }),
    ...(resolved.attribution != null && { attribution: resolved.attribution }),
  };
  // Drawn by the map's style (`drawsNswStyle`).
  if (resolved.sourceType === "hosted-vector") return null;
  // Every DEM Logjam draws is a terrarium archive (ADR 0030).
  if (resolved.sourceType === "raster-dem")
    return (
      <RasterDEMSource
        key={resolved.key}
        {...common}
        tileSize={256}
        encoding="terrarium"
      >
        {children}
      </RasterDEMSource>
    );
  return resolved.sourceType === "vector" ? (
    <VectorSource key={resolved.key} {...common}>
      {children}
    </VectorSource>
  ) : (
    <RasterSource
      key={resolved.key}
      {...common}
      tileSize={resolved.tileSize ?? 256}
    >
      {children}
    </RasterSource>
  );
}
