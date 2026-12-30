import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  MAP_POINT,
  MAP_POINT_NO_FIX_NOTE,
  WEATHER,
  mapPointFacts,
  mapPointStepBack,
  mapPointVerbs,
  type MapPointView,
  type CarrierId,
  type MapPointCoord,
  type MapPointVerbId,
  type SharpenedArea,
  t,
  type WeatherPointSource,
} from "@logjam/shared";
import { useElevationPoint } from "../../placeUtils";
import { useIsMobile } from "../../useIsMobile";
import { WeatherView } from "../weather/WeatherView";
import { useOnline, useWeather } from "../weather/useWeather";
import {
  IconButton,
  IconTile,
  Popover,
  Row,
  StatGrid,
  type Stat,
} from "../../ui";
import { PointAnchor } from "./PointAnchor";
import { useHeightDetail, useTerrainPointFacts } from "./terrainPointFacts";
import { useKeepPointClear } from "./useKeepPointClear";
import { useFactStat } from "./useFactStat";
import { useWeatherPoint } from "./weatherPoint";
import classes from "./MapPointPopover.module.css";

/**
 * "What is here?": the panel a press on empty map opens, anchored at the point
 * it asked about, with a dot left there (`MAP_POINT`, shared/contracts). It
 * shows the facts and one Options row; Options holds the verbs, and the weather
 * opens from there. The coordinates copy where they are pressed.
 *
 * Mounted only while a point is being asked about, so the elevation request is
 * tied to the panel being open and never fires for a stale point.
 *
 * PRIVACY (shared/DESIGN.md §13): the coordinate goes to this panel, and to
 * the clipboard when the user presses it; the toasts are fixed sentences.
 * `from` is the browser's own fix, which this never asks for.
 */
export default function MapPointPopover({
  map,
  point,
  from,
  terrainAreas,
  coverageCarrier,
  weatherPoint,
  startAt,
  onClose,
  onAddPlace,
  onMeasure,
  onDrawRoute,
}: {
  map: maplibregl.Map;
  point: MapPointCoord;
  /** The viewer's fix if the browser already has one, else null. */
  from: MapPointCoord | null;
  /** What the map's terrain is routed to: the user's sharpened areas and the
   *  public LiDAR blocks, for the height's Detail row. */
  terrainAreas?: readonly SharpenedArea[];
  /** The user's carrier pick, or null before one is picked; it counts where
   *  the region holding the point lists it. */
  coverageCarrier: CarrierId | null;
  /** What the Weather overlay is drawing, or null with it off. */
  weatherPoint: WeatherPointSource | null;
  /** A right-click opens the panel on Options, with no facts to go back to. */
  startAt?: "options";
  onClose: () => void;
  onAddPlace: (point: MapPointCoord) => void;
  onMeasure: (point: MapPointCoord) => void;
  onDrawRoute: (point: MapPointCoord) => void;
}) {
  // On narrow web the panel docks above the tab bar, so it is the same size
  // wherever the point is (`useKeepPointClear` eases the map so the dot stays
  // above it), and it carries its own title and ×, as Logjam GPS's sheet does.
  const narrow = useIsMobile();
  // The element the dot is drawn into, and the popover's anchor.
  const [anchorEl] = useState(() => document.createElement("div"));
  const anchorRef = useRef<HTMLElement | null>(anchorEl);
  const panelRef = useRef<HTMLElement | null>(null);
  useKeepPointClear(map, [point.longitude, point.latitude], panelRef, narrow);

  // One request for the height and the slope.
  const { reading, loading } = useElevationPoint(
    point.longitude,
    point.latitude,
  );
  const metres = reading?.elevationM ?? null;
  const detail = useHeightDetail(
    point,
    metres == null ? null : (reading?.demSourceIds[0] ?? null),
    terrainAreas,
  );
  const { reading: weatherMap, pending: weatherMapPending } = useWeatherPoint(
    weatherPoint,
    point,
  );
  // Whether or not their overlays are on: read from the archives, not from layers.
  const { land, fire, coverage } = useTerrainPointFacts(point, coverageCarrier);

  // Options and the weather swap the body in place and back out one step
  // (shared/DESIGN.md §10). The press is what fetches the weather.
  const [view, setView] = useState<MapPointView>(startAt ?? "point");
  const online = useOnline();
  const weather = useWeather(point, metres);
  const bodyRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const previousView = useRef(view);
  // The pressed control is unmounted by the swap: focus goes to the arrow on
  // the way in and to the row that was opened on the way out
  // (frontend/DESIGN.md §2).
  useEffect(() => {
    const was = previousView.current;
    previousView.current = view;
    if (was === view) return;
    const deeper = view === "weather" || was === "point";
    if (deeper) backRef.current?.focus();
    else
      bodyRef.current
        ?.querySelector<HTMLButtonElement>(`[data-verb="${was}"] button`)
        ?.focus();
  }, [view]);

  // Pressed too soon, the weather would be asked without a height and answer
  // for the cell's own DEM, which in canyon country can be far from the spot.
  const checkingHeight = loading;

  const factStat = useFactStat();
  const stats: Stat[] = mapPointFacts({
    point,
    elevation:
      metres != null
        ? { state: "known", metres }
        : loading
          ? { state: "checking" }
          : { state: "unavailable" },
    from,
    detail: detail.value,
    detailPending: loading || detail.pending,
    slopeDegrees: reading?.slopeDegrees ?? null,
    // The panel is drawn before these arrive: their rows hold their place so
    // it does not grow under the pointer (Popover also keeps its side).
    slopePending: loading,
    weatherMapPending: weatherMapPending ? (weatherPoint?.layer ?? null) : null,
    land,
    fire,
    coverage,
    weatherMap,
  }).map(factStat);

  const close = () => {
    onClose();
    // The dot is gone, and so is the thing focus was on: back to the map.
    map.getCanvas().focus();
  };

  const run: Record<
    Extract<MapPointVerbId, "drawRoute" | "addPlace" | "measure" | "weather">,
    () => void
  > = {
    drawRoute: () => onDrawRoute(point),
    addPlace: () => onAddPlace(point),
    measure: () => onMeasure(point),
    weather: () => {
      setView("weather");
      weather.load();
    },
  };

  return (
    <>
      <PointAnchor
        map={map}
        point={point}
        element={anchorEl}
        onClose={onClose}
      />
      <Popover
        open
        onClose={close}
        anchorRef={anchorRef}
        label={MAP_POINT.title}
        placement="bottom-start"
        docked={narrow}
        panelRef={panelRef}
        fit
        dismissOnOutsidePress
        suppressAskWithin={map.getContainer()}
        // Escape undoes one layer: the forecast, then Options, then the panel.
        onEscape={() => {
          const back =
            view === "options" && startAt ? null : mapPointStepBack(view);
          if (back) setView(back);
          else close();
        }}
        closeButton={false}
      >
        <div className={classes.body} ref={bodyRef}>
          {view === "point" ? (
            <>
              {narrow && (
                <div className={classes.viewHeader}>
                  <span className={classes.viewTitle}>{MAP_POINT.title}</span>
                  <IconButton icon="close" label={t`Close`} onClick={close} />
                </div>
              )}
              <StatGrid stats={stats} />
              {from === null && (
                <p className={classes.note}>{MAP_POINT_NO_FIX_NOTE.web}</p>
              )}
              <Row
                title={MAP_POINT.copy.options}
                leading={<IconTile icon="overflow" hue="var(--color-accent)" />}
                data-verb="options"
                onOpen={() => setView("options")}
              />
            </>
          ) : (
            <>
              <div className={classes.viewHeader}>
                {!(view === "options" && startAt) && (
                  <IconButton
                    ref={backRef}
                    icon="back"
                    label={
                      view === "weather"
                        ? t`Back to options`
                        : MAP_POINT.copy.backToPoint
                    }
                    onClick={() => setView(mapPointStepBack(view) ?? "point")}
                  />
                )}
                <span className={classes.viewTitle}>
                  {view === "weather" ? WEATHER.title : MAP_POINT.copy.options}
                </span>
                {narrow && (
                  <IconButton icon="close" label={t`Close`} onClick={close} />
                )}
              </div>
              {view === "weather" ? (
                <WeatherView
                  state={weather.state}
                  online={online}
                  onLoad={weather.load}
                  model={weather.model}
                  onModel={weather.chooseModel}
                />
              ) : (
                <div className={classes.verbs}>
                  {mapPointVerbs("web").map((verb) => (
                    <Row
                      key={verb.id}
                      title={verb.label}
                      leading={
                        <IconTile icon={verb.icon} hue="var(--color-accent)" />
                      }
                      data-verb={verb.id}
                      {...(verb.id === "weather" && (!online || checkingHeight)
                        ? {
                            disabled: true,
                            subtitle: online
                              ? MAP_POINT.copy.elevationChecking
                              : WEATHER.copy.needsConnection,
                          }
                        : {})}
                      onOpen={() => {
                        run[verb.id as keyof typeof run]();
                        // The weather stays in the panel; the others go on to
                        // a flow of their own.
                        if (verb.id !== "weather") close();
                      }}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </Popover>
    </>
  );
}
