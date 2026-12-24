// Shell style builder. Same shell approach as Logjam Web's
// frontend/src/components/map/Map.tsx: empty style + glyphs/sprite only, with
// sources and layers mounted declaratively on top. The NSW map is the
// exception: its 400-odd layers are already style-spec JSON, so they go into
// the style as they are, under the band markers, rather than as that many
// mounted components. The style must be an OBJECT — a JSON string is
// treated as a style URL by the native side, which drops the glyphs entry and
// silently kills every symbol layer's text (shellStyle.test.ts).
//
// Glyphs + sprite resolve to the bundled copy under file:// ALWAYS (online
// too) once the first-launch install completes (basemapAssets.ts): zero glyph
// fetches, and offline regions render labels with zero network.
// The remote host is only the fallback while installing on first
// launch or if the install fails. No user data rides these requests either way.
import { useMemo } from "react";
import {
  NSW_STYLE,
  nswTerrainAnchor,
  REGION_MIN_ZOOM,
  TERRAIN_BASEMAP_ANCHORS,
  type ThemeTokens,
} from "@logjam/shared";
import type { StyleSpecification } from "@maplibre/maplibre-react-native";

import { useTheme } from "../../theme";
import { BAND_MARKERS } from "../layerOrder";
import type { ResolvedTileSource } from "../sourceResolver";

export const BASEMAP_ASSETS_REMOTE_BASE =
  "https://protomaps.github.io/basemaps-assets";

export type ProtomapsFlavor = "light" | "dark";

type Drawable = Extract<ResolvedTileSource, { status: "ok" }>;

/** What the style needs of the resolver's answer for the NSW vector map. */
export type NswDrawn = Pick<Drawable, "tiles" | "savedBoxes">;

/**
 * The resolver's answer for the NSW vector map, which the map's style draws:
 * absent when another basemap stands in, offline with no save of it, and on
 * every map showing something else.
 */
export function drawnNsw(
  basemap: readonly ResolvedTileSource[],
): Drawable | null {
  return (
    basemap.find(
      (r): r is Drawable =>
        r.status === "ok" && r.sourceType === "hosted-vector",
    ) ?? null
  );
}

/** White under the saved areas only, so the overview map still shows outside. */
const PAPER = "nsw-saved-paper";

/**
 * The style's sources: the service's, or offline the one file holding every
 * saved area (`ensureNswStore`), which starts at the pyramid's first zoom.
 */
function nswSources(nsw: NswDrawn): StyleSpecification["sources"] {
  const { tiles, savedBoxes = [] } = nsw;
  if (!tiles) return NSW_STYLE.sources;
  return {
    ...Object.fromEntries(
      Object.entries(NSW_STYLE.sources).map(([id, source]) => [
        id,
        {
          ...source,
          tiles,
          minzoom: Math.max(source.minzoom, REGION_MIN_ZOOM),
        },
      ]),
    ),
    [PAPER]: {
      type: "geojson",
      // One feature a box: overlapping rings of one MultiPolygon cut holes.
      // Guard: shellStyle.test.ts.
      data: {
        type: "FeatureCollection",
        features: savedBoxes.map(([w, s, e, n]) => ({
          type: "Feature",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [w, s],
                [e, s],
                [e, n],
                [w, n],
                [w, s],
              ],
            ],
          },
        })),
      },
    },
  };
}

/**
 * The NSW style's layers by the band marker each goes under, split where the
 * Terrain group goes in, as the Protomaps stack is (`protomapsBandMarkers`).
 * Until the bundled fonts and sprite are on the phone it draws without the
 * layers that need them.
 */
function nswBands(
  assetsReady: boolean,
  saved: boolean,
): Record<string, typeof NSW_STYLE.layers> {
  const at = (id: string) =>
    NSW_STYLE.layers.findIndex((l) => l.id === nswTerrainAnchor(id));
  const water = at(TERRAIN_BASEMAP_ANCHORS.hillshade);
  const top = at(TERRAIN_BASEMAP_ANCHORS.slope);
  const drawn = (from: number, to?: number) =>
    NSW_STYLE.layers
      .slice(from, to)
      .filter(
        (l) =>
          assetsReady || (l.type !== "symbol" && !l.paint?.["fill-pattern"]),
      )
      // Offline the white sheet covers the saved areas, not the world.
      .map((l) =>
        saved && l.type === "background"
          ? {
              ...l,
              type: "fill" as const,
              source: PAPER,
              minzoom: REGION_MIN_ZOOM,
              paint: { "fill-color": l.paint?.["background-color"] },
            }
          : l,
      );
  return {
    [BAND_MARKERS.land]: drawn(0, water),
    [BAND_MARKERS.water]: drawn(water, top),
    [BAND_MARKERS.top]: drawn(top),
  };
}

export function buildShellStyle(
  localAssetsBaseUrl: string | null,
  flavor: ProtomapsFlavor,
  theme: ThemeTokens,
  nsw: NswDrawn | null = null,
): StyleSpecification {
  const base = (localAssetsBaseUrl ?? BASEMAP_ASSETS_REMOTE_BASE).replace(
    /\/+$/,
    "",
  );
  const bands = nsw
    ? nswBands(localAssetsBaseUrl != null, nsw.tiles != null)
    : {};
  const sprite = `${base}/sprites/v4/${flavor}`;
  return {
    version: 8,
    sources: nsw ? nswSources(nsw) : {},
    layers: [
      // A background layer so the style is never empty. It is the PAGE colour,
      // and it has to be the same colour the offline shade washes with: where
      // no tile draws, the background is what the shade is over, and two
      // different "nothing here" colours reads as a rendering fault.
      {
        id: "background",
        type: "background",
        paint: { "background-color": theme.page },
      },
      ...Object.values(BAND_MARKERS).flatMap((id) => [
        ...((bands[id] ?? []) as StyleSpecification["layers"]),
        {
          id,
          type: "background" as const,
          layout: { visibility: "none" as const },
        },
      ]),
    ],
    glyphs: `${base}/fonts/{fontstack}/{range}.pbf`,
    // NSW's icons sit beside Protomaps' under their own prefix; only the
    // bundled copy holds them.
    sprite:
      nsw && localAssetsBaseUrl != null
        ? [
            { id: "default", url: sprite },
            { id: NSW_STYLE.spriteId, url: `${base}/sprites/nsw/sprite` },
          ]
        : sprite,
  };
}

/**
 * The shell style in the scheme Logjam GPS is painted in. A scheme change hands
 * the map a new style object, which reloads it: the background is the one
 * colour the map cannot take as a layer prop.
 */
export function useShellStyle(
  localAssetsBaseUrl: string | null,
  flavor: ProtomapsFlavor,
  nsw: NswDrawn | null,
): StyleSpecification {
  const theme = useTheme();
  // On what the drawing reads: a new object for the same source must not
  // reload the style.
  const drawn = nsw != null;
  const uri = nsw?.tiles?.[0];
  const boxes = JSON.stringify(nsw?.savedBoxes ?? []);
  return useMemo(
    () =>
      buildShellStyle(
        localAssetsBaseUrl,
        flavor,
        theme,
        drawn
          ? {
              ...(uri != null && { tiles: [uri] }),
              savedBoxes: JSON.parse(boxes),
            }
          : null,
      ),
    [localAssetsBaseUrl, flavor, theme, drawn, uri, boxes],
  );
}
