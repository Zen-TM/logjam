import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { GAUGES, type Gauge, type GaugeUnits } from "@logjam/shared";
import { useIsMobile } from "../../useIsMobile";
import { Popover } from "../../ui";
import { isPanelNudge, useKeepPointClear } from "../map/useKeepPointClear";
import { GaugeView } from "./GaugeView";

/** A gauge pressed on the map, anchored at the gauge. Mounted only while one
 *  is open; closing, or moving the map, takes it away. */
export default function GaugePopover({
  map,
  gauge,
  attribution,
  generatedAt,
  units,
  onClose,
}: {
  map: maplibregl.Map;
  gauge: Gauge;
  attribution: string;
  generatedAt: string;
  units: GaugeUnits;
  onClose: (id: string) => void;
}) {
  const narrow = useIsMobile();
  const close = useCallback(() => onClose(gauge.id), [onClose, gauge.id]);
  const [now] = useState(Date.now);
  const [anchorEl] = useState(() => document.createElement("div"));
  const anchorRef = useRef<HTMLElement | null>(anchorEl);
  const panelRef = useRef<HTMLElement | null>(null);
  useKeepPointClear(map, [gauge.lon, gauge.lat], panelRef, narrow);
  useEffect(() => {
    const marker = new maplibregl.Marker({ element: anchorEl })
      .setLngLat([gauge.lon, gauge.lat])
      .addTo(map);
    // The panel's own nudge (`useKeepPointClear`) is not looking away.
    const lookAway = (e: object) => {
      if (!isPanelNudge(e)) close();
    };
    map.on("movestart", lookAway);
    return () => {
      map.off("movestart", lookAway);
      marker.remove();
    };
  }, [map, gauge.lon, gauge.lat, anchorEl, close]);
  const dismiss = () => {
    close();
    map.getCanvas().focus();
  };
  return (
    <Popover
      open
      onClose={dismiss}
      anchorRef={anchorRef}
      label={GAUGES.title}
      placement="bottom-start"
      docked={narrow}
      panelRef={panelRef}
      fit
      dismissOnOutsidePress
      suppressAskWithin={map.getContainer()}
      closeButton={false}
    >
      <GaugeView
        gauge={gauge}
        attribution={attribution}
        generatedAt={generatedAt}
        units={units}
        now={now}
        onClose={dismiss}
      />
    </Popover>
  );
}
