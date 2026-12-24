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
  TERRAIN_BASEMAP_ANCHORS,
  type ThemeTokens,
} from "@logjam/shared";
import type { StyleSpecification } from "@maplibre/maplibre-react-native";

import { useTheme } from "../../theme";
import { BAND_MARKERS } from "../layerOrder";

export const BASEMAP_ASSETS_REMOTE_BASE =
  "https://protomaps.github.io/basemaps-assets";

export type ProtomapsFlavor = "light" | "dark";

/**
 * Whether the map's style draws the NSW vector map: the resolver's answer, so
 * it is left out offline, when another basemap stands in, and on every map
 * showing something else.
 */
export function drawsNswStyle(
  basemap: readonly { status: string; sourceType?: string }[],
): boolean {
  return basemap.some(
    (r) => r.status === "ok" && r.sourceType === "hosted-vector",
  );
}

/**
 * Where NSW holds no tile, MapLibre Native draws its parent (z14, z13 or
 * coarser) as it is, without the road layers that start deeper than that: a
 * vehicle track would vanish from z16, a local road over a z13 parent from z14.
 * So each thin line that stops at z16 has a second layer, under every road and
 * narrowed to stay hidden where the wide ones do draw. It starts at the thin
 * roads' first zoom, or the parent would not hold it either, and opacity hides
 * it until a parent could lack the line drawn there. Logjam Web's MapLibre
 * lays a parent out at the map's zoom and needs none of this. Guard:
 * shellStyle.test.ts.
 */
function keepThinRoads(
  layers: typeof NSW_STYLE.layers,
): typeof NSW_STYLE.layers {
  const roads = layers.filter(
    (l) => l.type === "line" && l["source-layer"] === "RoadAgg_M",
  );
  const thin = roads.filter((l) => l.maxzoom === 16 && l.minzoom! < 16);
  const wide = roads.filter((l) => l.minzoom === 16 && !l.maxzoom);
  const first = Math.min(...thin.map((l) => l.minzoom!));
  const width = (l: (typeof layers)[number]) =>
    l.paint!["line-width"] as number;
  const symbol = (l: (typeof layers)[number]) => l.filter![2];
  // One factor for a road's casing and fill: the widest of them just inside
  // the widest solid line that will be drawn over it.
  const narrowed = (l: (typeof layers)[number]) => {
    const same = (other: typeof l) => symbol(other) === symbol(l);
    const cover = Math.max(
      ...wide.filter((w) => same(w) && !w.paint!["line-dasharray"]).map(width),
    );
    const widest = Math.max(...thin.filter(same).map(width));
    return width(l) * Math.min(1, (0.85 * cover) / widest);
  };
  const copies = thin.map(({ maxzoom: _, ...l }) => ({
    ...l,
    id: `${l.id} under`,
    minzoom: first,
    paint: {
      ...l.paint,
      "line-width": narrowed(l),
      // From its own start on, the thin line covers its copy exactly.
      "line-opacity": [
        "step",
        ["zoom"],
        0,
        l.minzoom! > first ? l.minzoom! : 16,
        1,
      ],
    },
  }));
  const before = layers.indexOf(wide[0]!);
  return [...layers.slice(0, before), ...copies, ...layers.slice(before)];
}

const NSW_LAYERS = keepThinRoads(NSW_STYLE.layers);

/**
 * The NSW style's layers by the band marker each goes under, split where the
 * Terrain group goes in, as the Protomaps stack is (`protomapsBandMarkers`).
 * Until the bundled fonts and sprite are on the phone it draws without the
 * layers that need them.
 */
function nswBands(
  assetsReady: boolean,
): Record<string, typeof NSW_STYLE.layers> {
  const at = (id: string) =>
    NSW_LAYERS.findIndex((l) => l.id === nswTerrainAnchor(id));
  const water = at(TERRAIN_BASEMAP_ANCHORS.hillshade);
  const top = at(TERRAIN_BASEMAP_ANCHORS.slope);
  const drawn = (from: number, to?: number) =>
    NSW_LAYERS.slice(from, to).filter(
      (l) => assetsReady || (l.type !== "symbol" && !l.paint?.["fill-pattern"]),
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
  nsw = false,
): StyleSpecification {
  const base = (localAssetsBaseUrl ?? BASEMAP_ASSETS_REMOTE_BASE).replace(
    /\/+$/,
    "",
  );
  const bands = nsw ? nswBands(localAssetsBaseUrl != null) : {};
  const sprite = `${base}/sprites/v4/${flavor}`;
  return {
    version: 8,
    sources: nsw ? NSW_STYLE.sources : {},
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
  nsw: boolean,
): StyleSpecification {
  const theme = useTheme();
  return useMemo(
    () => buildShellStyle(localAssetsBaseUrl, flavor, theme, nsw),
    [localAssetsBaseUrl, flavor, theme, nsw],
  );
}
