// Pure builder for vector topo overlay layer definitions — the Logjam GPS port of
// Logjam Web's structural layer creation + applyVectorPaint
// (`frontend/src/components/map/Map.tsx`), collapsed into one declarative pass
// (React re-renders on VectorStyleSettings change, so the Logjam Web
// structural/paint split isn't needed here).
//
// Expressions mirror the Logjam Web layer set verbatim; only the font differs
// ("Noto Sans Medium" — the mobile glyph host's stack; Logjam Web uses Open Sans).
// Width/colour/size math comes from @logjam/shared so live map, Logjam Web, and baked
// exports stay in lockstep.
import {
  CONTOUR_LABELS_MIN_ZOOM,
  CONTOURS_MIN_ZOOM,
  CONTOURS_MINOR_MIN_ZOOM,
  contourLabelField,
  contourLabelHalo,
  contourMajorFilter,
  contourMinorFilter,
  contourWidthStops,
  rgbaCssFromHex,
  type ContourSpec,
  type VectorStyleSettings,
  zoomFadeIn,
} from "@logjam/shared";

import { topoLabelText } from "./mapLabelText";

export type TopoVectorLayerDef = {
  /** Suffix appended to the per-overlay layer id ("minor", "road-label", …). */
  suffix: string;
  type: "line" | "fill" | "symbol";
  sourceLayer: "contours";
  filter?: unknown[];
  minzoom?: number;
  /** MLRN camelCase style object (paint + layout merged). */
  style: Record<string, unknown>;
};

function contourPixelWidth(widthM: number): unknown[] {
  const { z12, z18 } = contourWidthStops(widthM);
  return ["interpolate", ["linear"], ["zoom"], 12, z12, 18, z18];
}

function contourLayerDefs(
  vs: VectorStyleSettings,
  spec: ContourSpec,
): TopoVectorLayerDef[] {
  const labelText = topoLabelText(vs.labelScale ?? 1);
  return [
    {
      suffix: "minor",
      type: "line",
      sourceLayer: "contours",
      filter: contourMinorFilter(spec),
      minzoom: CONTOURS_MINOR_MIN_ZOOM,
      style: {
        lineOpacity: zoomFadeIn(CONTOURS_MINOR_MIN_ZOOM),
        lineColor: rgbaCssFromHex(vs.contours.minorColour),
        lineWidth: contourPixelWidth(vs.contours.minorWidthM),
      },
    },
    {
      suffix: "major",
      type: "line",
      sourceLayer: "contours",
      filter: contourMajorFilter(spec),
      minzoom: CONTOURS_MIN_ZOOM,
      style: {
        lineOpacity: zoomFadeIn(CONTOURS_MIN_ZOOM),
        lineColor: rgbaCssFromHex(vs.contours.majorColour),
        lineWidth: contourPixelWidth(vs.contours.majorWidthM),
      },
    },
    {
      suffix: "labels",
      type: "symbol",
      sourceLayer: "contours",
      filter: contourMajorFilter(spec),
      minzoom: CONTOUR_LABELS_MIN_ZOOM,
      style: {
        textOpacity: zoomFadeIn(CONTOUR_LABELS_MIN_ZOOM),
        textField: contourLabelField(spec),
        ...labelText,
        symbolPlacement: "line",
        // LAZ-derived contours are very knobbly — 150° lets labels place
        // along wiggly runs at low zoom (Logjam Web parity, see
        // frontend/src/components/map/Map.tsx).
        textMaxAngle: 150,
        textColor: rgbaCssFromHex(vs.contours.majorColour),
        textHaloColor: contourLabelHalo(vs.contours.majorColour),
        textHaloWidth: 1.5,
      },
    },
  ];
}

/**
 * The statewide contours' layer definitions, styled by `vs`, with major lines
 * and labels read from the region's `spec` (its `contourSpec`).
 */
export function buildTopoVectorLayerDefs(
  vs: VectorStyleSettings,
  spec: ContourSpec,
): TopoVectorLayerDef[] {
  return contourLayerDefs(vs, spec);
}
