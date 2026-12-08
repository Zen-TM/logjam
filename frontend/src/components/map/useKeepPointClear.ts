import { useEffect, type RefObject } from "react";
import type * as maplibregl from "maplibre-gl";

/** How far above a docked panel's top the point's centre is left: clear of the
 *  dot's own radius with room to see it. */
const MARGIN_PX = 28;

/** Event data on the map's `movestart`: the panel's own nudge, which the
 *  anchors that close on a map move must not read as looking away. Guard:
 *  PointAnchor.test.tsx. */
const KEEPS_PANEL = { keepsPanel: true };

/** Whether a `movestart` is the panel's own nudge. */
export function isPanelNudge(e: object): boolean {
  return "keepsPanel" in e;
}

/** How far to move the map up so a point at `pointY` (viewport pixels) sits
 *  `MARGIN_PX` above a panel whose top is at `panelTop`; 0 when it already
 *  does, so a point in view never moves the map. */
export function liftToClearPanel(pointY: number, panelTop: number): number {
  return Math.max(0, pointY - (panelTop - MARGIN_PX));
}

/**
 * A phone's docked map panel is about a point that can sit behind it: when it
 * opens, and each time it grows (Options, the forecast), the map eases up just
 * enough to leave the point above the panel. Desktop panels sit beside their
 * point, so `active` is false there. MapLibre jumps rather than eases under
 * `prefers-reduced-motion`.
 */
export function useKeepPointClear(
  map: maplibregl.Map,
  lngLat: [number, number],
  panelRef: RefObject<HTMLElement | null>,
  active: boolean,
) {
  const [lng, lat] = lngLat;
  useEffect(() => {
    const panel = panelRef.current;
    if (!active || !panel || typeof ResizeObserver === "undefined") return;
    const clear = () => {
      const mapTop = map.getContainer().getBoundingClientRect().top;
      const lift = liftToClearPanel(
        mapTop + map.project([lng, lat]).y,
        panel.getBoundingClientRect().top,
      );
      if (lift > 0) map.panBy([0, lift], {}, KEEPS_PANEL);
    };
    const observer = new ResizeObserver(clear);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [map, lng, lat, panelRef, active]);
}
