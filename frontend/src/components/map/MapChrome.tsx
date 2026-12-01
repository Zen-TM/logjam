import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type * as maplibregl from "maplibre-gl";
import type { SharpenUnavailable } from "@logjam/shared";
import {
  MapButton,
  MapButtonGroup,
  Icon,
  Menu,
  NorthNeedle,
  Tooltip,
  useEscape,
  useOutsidePress,
  type MenuEntry,
  type Glyph,
} from "../../ui";
import { useIsMobile } from "../../useIsMobile";
import { useToast } from "../feedback/ToastProvider";
import classes from "./MapChrome.module.css";
import { t } from "@logjam/shared";

/** How long the closing tray fades: `trayOut` in MapChrome.module.css. */
const TRAY_CLOSE_MS = 100;

type MapToolBase = {
  id: string;
  label: string;
  icon: Glyph;
  /** Where the map is the tool cannot run: `state` is drawn beside its label, `reason` is the tooltip. */
  unavailable?: SharpenUnavailable;
};
export type MapTool =
  | (MapToolBase & { onSelect: () => void })
  | (MapToolBase & { menu: readonly MenuEntry[] });

type LocateState = "off" | "waiting" | "on" | "error";

/** MapLibre's GeolocateControl state, read from the classes it puts on its own
 *  (hidden) button — the documented styling hooks for exactly this. */
function locateStateOf(button: Element): LocateState {
  const has = (name: string) =>
    button.classList.contains(`maplibregl-ctrl-geolocate-${name}`);
  if (has("waiting")) return "waiting";
  if (has("active-error") || has("background-error")) return "error";
  if (has("active") || has("background")) return "on";
  return "off";
}

/**
 * The controls floating over the map, in two edges: the ACTION edge on the right
 * (Layers in its own corner; Tools, 3D, locate and zoom stacked above the
 * credits) and the INSTRUMENT edge on the left (MapLibre's scale bar). Search
 * is top-left with notices beneath it.
 *
 * The compass is in the action column, above 3D, on wide web: a laptop's
 * buttons that turn the view are together. Narrow web keeps it on the
 * instrument edge beside the scale bar, where Logjam GPS keeps its own
 * on-map instruments, so a phone in a browser reads like the app.
 *
 * Zoom, compass and locate are our own buttons driving the map through its
 * public API, so they share the kit's size, focus ring and labels; locate still
 * uses MapLibre's GeolocateControl underneath for the dot, the accuracy circle
 * and follow mode.
 */
export default function MapChrome({
  map,
  geolocate,
  is3D,
  onToggle3D,
  search,
  notices,
  layersButton,
  tools,
  selectingArea = false,
  toolsLocked = false,
}: {
  /** Null until the map has loaded. */
  map: maplibregl.Map | null;
  geolocate: maplibregl.GeolocateControl | null;
  is3D: boolean;
  onToggle3D: () => void;
  search: ReactNode;
  notices?: ReactNode;
  layersButton?: ReactNode;
  tools: readonly MapTool[];
  /** While an area is being selected: a second tool can't start over it, and
   *  the map stays north-up and flat (Map.tsx), so 3D and the compass are off. */
  selectingArea?: boolean;
  /** A pick that is not a tool's own is armed: the tray stays shut, so a tool
   *  cannot start over it and take its callback. */
  toolsLocked?: boolean;
}) {
  const toast = useToast();
  const narrow = useIsMobile();
  const [bearing, setBearing] = useState(0);
  const [zoom, setZoom] = useState({ atMin: false, atMax: false });
  const [locate, setLocate] = useState<LocateState>("off");
  const [toolsOpenState, setToolsOpen] = useState(false);
  const toolsOpen = toolsOpenState && !selectingArea && !toolsLocked;
  // The tray stays drawn for `TRAY_CLOSE_MS` after it closes, to fade; under
  // reduced motion it goes at once.
  const [trayDrawn, setTrayDrawn] = useState(false);
  if (toolsOpen && !trayDrawn) setTrayDrawn(true);
  useEffect(() => {
    if (toolsOpen || !trayDrawn) return;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const timer = setTimeout(
      () => setTrayDrawn(false),
      still ? 0 : TRAY_CLOSE_MS,
    );
    return () => clearTimeout(timer);
  }, [toolsOpen, trayDrawn]);
  const trayId = useId();
  // The tray AND its button: opening the tray leaves focus on the button, so
  // Escape has to be heard there too (`e2e/a11y.spec.ts`, the Tools tray).
  const toolsLineRef = useRef<HTMLDivElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!map) return;
    const sync = () => {
      setBearing(map.getBearing());
      const current = map.getZoom();
      setZoom({
        atMin: current <= map.getMinZoom(),
        atMax: current >= map.getMaxZoom(),
      });
    };
    sync();
    map.on("rotate", sync);
    map.on("zoomend", sync);
    return () => {
      map.off("rotate", sync);
      map.off("zoomend", sync);
    };
  }, [map]);

  useEffect(() => {
    if (!map || !geolocate) return;
    const button = map
      .getContainer()
      .querySelector(".maplibregl-ctrl-geolocate");
    if (!button)
      throw new Error(
        "GeolocateControl button not found — was the control added?",
      );
    const observer = new MutationObserver(() =>
      setLocate(locateStateOf(button)),
    );
    observer.observe(button, { attributes: true, attributeFilter: ["class"] });
    const onError = () =>
      toast.error(
        t`Couldn't find your location. Check that this site may use it.`,
      );
    geolocate.on("error", onError);
    return () => {
      observer.disconnect();
      geolocate.off("error", onError);
    };
  }, [map, geolocate, toast]);

  useEscape(toolsOpen ? toolsLineRef : null, () => {
    setToolsOpen(false);
    toolsButtonRef.current?.focus();
  });

  // Closes on any press elsewhere. One on the map only stops the map asking
  // about that point (`takeDismissingPress`); one on a control still acts.
  useOutsidePress(
    toolsOpen,
    [toolsLineRef],
    () => setToolsOpen(false),
    map?.getContainer() ?? null,
  );

  const compass = (
    <MapButton
      icon={NorthNeedle}
      label={t`Reset north`}
      disabled={!map || selectingArea}
      className={classes.compass}
      style={{ "--bearing": `${bearing}deg` } as CSSProperties}
      onClick={() => map?.resetNorthPitch()}
    />
  );

  const runTool = (action: () => void) => {
    setToolsOpen(false);
    action();
  };

  return (
    <>
      <div className={classes.topLeft}>{search}</div>
      {notices && (
        <div className={classes.notices} aria-live="polite">
          {notices}
        </div>
      )}
      <div className={classes.topRight}>{layersButton}</div>

      <div className={classes.actions}>
        <div ref={toolsLineRef} className={classes.toolsLine}>
          {trayDrawn && (
            <div
              id={trayId}
              role="group"
              aria-label={t`Tools`}
              inert={!toolsOpen}
              className={`${classes.tray} ${toolsOpen ? "" : classes.trayClosing}`}
            >
              {tools.map((tool, index) => {
                const item = {
                  className: `${classes.trayItem} ${index === 0 ? classes.trayFirst : ""}`,
                  style: { "--i": index } as CSSProperties,
                };
                const face = (
                  <>
                    <Icon
                      idea={tool.icon}
                      size={18}
                      className={classes.trayGlyph}
                    />
                    <span className={classes.trayLabel}>{tool.label}</span>
                  </>
                );
                return "menu" in tool ? (
                  <Menu
                    key={tool.id}
                    label={tool.label}
                    placement="top-end"
                    entries={tool.menu.map((entry) =>
                      "separator" in entry
                        ? entry
                        : { ...entry, onSelect: () => runTool(entry.onSelect) },
                    )}
                    trigger={(props) => (
                      <button {...props} type="button" {...item}>
                        {face}
                      </button>
                    )}
                  />
                ) : tool.unavailable ? (
                  // Stays focusable and says why, as a disabled Button does
                  // (shared/DESIGN.md §5); pressing it does nothing.
                  <Tooltip
                    key={tool.id}
                    content={tool.unavailable.reason}
                    placement="top-end"
                    openOnPress
                  >
                    {(describedById) => (
                      <button
                        type="button"
                        aria-disabled
                        aria-describedby={describedById}
                        {...item}
                        className={`${item.className} ${classes.trayUnavailable}`}
                      >
                        {face}
                        {/* Without it the name reads "Sharpen an areaNot
                            available here", and axe's label-content-name-
                            mismatch cannot match it to what is drawn. It
                            renders no gap: the tray item is a flex row. */}{" "}
                        <span className={classes.trayState}>
                          {tool.unavailable!.state}
                        </span>
                      </button>
                    )}
                  </Tooltip>
                ) : (
                  <button
                    key={tool.id}
                    type="button"
                    {...item}
                    onClick={() => runTool(tool.onSelect)}
                  >
                    {face}
                  </button>
                );
              })}
            </div>
          )}
          <MapButton
            ref={toolsButtonRef}
            // Logjam GPS's glyphs for the same button; the ruler is the measure
            // tool's alone (one idea, one icon).
            icon={toolsOpen ? "close" : "add"}
            label={t`Tools`}
            expanded={toolsOpen}
            aria-controls={toolsOpen ? trayId : undefined}
            disabled={selectingArea || toolsLocked}
            onClick={() => setToolsOpen((current) => !current)}
          />
        </div>
        {!narrow && compass}
        <MapButton
          icon="lidar"
          label={t`3D terrain`}
          pressed={is3D}
          onClick={onToggle3D}
          disabled={!map || selectingArea}
        />
        <MapButton
          icon="locate"
          label={t`Show my location`}
          pressed={locate === "on" || locate === "waiting"}
          aria-busy={locate === "waiting"}
          disabled={!geolocate}
          onClick={() => geolocate?.trigger()}
        />
        <MapButtonGroup label={t`Zoom`}>
          <MapButton
            icon="zoomIn"
            label={t`Zoom in`}
            disabled={!map || zoom.atMax}
            onClick={() => map?.zoomIn()}
          />
          <MapButton
            icon="zoomOut"
            label={t`Zoom out`}
            disabled={!map || zoom.atMin}
            onClick={() => map?.zoomOut()}
          />
        </MapButtonGroup>
      </div>

      {narrow && <div className={classes.instruments}>{compass}</div>}
    </>
  );
}
