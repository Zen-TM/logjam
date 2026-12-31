import {
  Fragment,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  contractSectionKeys,
  isOverlayTerrainKey,
  MAP_LAYERS,
  boxCentre,
  gridNamedAt,
  gridOverlayTitle,
  type GridId,
  MAP_OVERLAYS,
  MAP_TERRAIN,
  overlayAwaitsChoice,
  overlayChoiceLabel,
  coverageCarrierHere,
  layerIn,
  overlayChoiceOption,
  overlayChoicePick,
  overlayLegends,
  sharpenOfferFor,
  sharpenUnavailable,
  weatherLayer,
  type WeatherLayerKey,
  type CarrierId,
  type LonLatBox,
  type Region,
  PLACE_TYPE_COLORS,
  MAP_OVERLAY_REFINEMENTS,
  WAY_OVERLAYS,
  wayOverlayOf,
  type WayOverlay,
  slopeLegendRows,
  contourSpecOf,
  takesContours,
  terrainHint,
  takesHillshade,
  type OverlayLegend,
  type OverlayTerrainKey,
  type SectionKeysOn,
  type SlopeBand,
  type TerrainSwitchKey,
  plural,
  t,
} from "@logjam/shared";
import type { CompletedTopoJob } from "../../topoLayerTypes";
import type { GeoJsonPolygonal, TopoJob } from "../dialogs/TopoDialog";
import type { TFriend, TPlace, TPlaceType } from "../../placeUtils";
import type { WayItem } from "../sidebar/panels/waysModel";
import type { OverlaySwitches } from "./overlaySwitches";
import SharpenedAreasView from "./SharpenedAreasView";
import BasemapGallery, { type BaseLayer } from "./BasemapGallery";
import SlopeSettings from "../dialogs/topoSettings/SlopeSettings";
import {
  Button,
  ChipRail,
  Dialog,
  Icon,
  IconButton,
  IconTile,
  Popover,
  Row,
  Toggle,
  type Glyph,
} from "../../ui";
import classes from "./LayersPopover.module.css";

type View =
  | SectionKeysOn<typeof MAP_LAYERS, "web">
  | "slopeBands"
  | "sharpened"
  | OverlayView;

/** The sub-views of the Places and Ways rows. */
type OverlayView = "places" | "ways";

/** A request to open Layers on a view the button does not: Logjam Web's own
 *  `openLayers` in `App` makes one. */
export type LayersStart = { view: "sharpened" | "weather" };

/** The tab a view belongs to. */
const tabOf = (view: View): View =>
  view === "sharpened" || view === "slopeBands"
    ? "terrain"
    : view === "places" || view === "ways"
      ? "overlays"
      : view;

const copy = MAP_LAYERS.copy;
const terrainCopy = MAP_TERRAIN.copy;
const tabLabel: Record<SectionKeysOn<typeof MAP_LAYERS, "web">, string> = {
  basemap: copy.tabBasemap,
  terrain: copy.tabTerrain,
  overlays: copy.tabOverlays,
  weather: copy.tabWeather,
};

const SHOW_TERRAIN_LABEL: Record<"contours" | "slope" | "hillshade", string> = {
  contours: t`Show contours`,
  slope: t`Show slope`,
  hillshade: t`Show hillshade`,
};

const SHOW_OVERLAY_TERRAIN_LABEL: Record<"land" | "fire" | "coverage", string> =
  {
    land: t`Show land tenure`,
    fire: t`Show fire history`,
    coverage: t`Show coverage`,
  };

const SHOW_GRID_LABEL: Record<GridId, string> = {
  mga2020: t`Show MGA grid`,
  nztm2000: t`Show NZTM grid`,
  utm: t`Show UTM grid`,
};

/**
 * What is drawn on the map, in a popover over it — not a page, because it is a
 * question about the map. Four tabs (Map, Terrain, Overlays, Weather); a row with more
 * inside it than a switch (the slope bands) opens a sub-view in place.
 */
export default function LayersPopover({
  open,
  onClose,
  anchorRef,
  switches,
  placeTypes,
  places,
  sharedPlaces,
  allWays,
  showGauges,
  gaugesHere,
  setShowGauges,
  showMgaGrid,
  setShowMgaGrid,
  completedTopoJobs,
  baseLayers,
  activeLayerId,
  onActiveLayerChange,
  unavailableBasemaps,
  onBasemapHealth,
  terrainLayers,
  onTerrainLayerChange,
  coverageCarrier,
  onCoverageCarrierChange,
  weatherLayer: weatherLayerKey,
  onWeatherLayerChange,
  weatherTotals,
  slopeBands,
  onSlopeBandsChange,
  mapView,
  mapBounds,
  region,
  onImportFile,
  startView,
  sharpenedLoaded,
  activeTopoJobs,
  friends,
  onSharpen,
  onExportArea,
  onFlyToArea,
  onRefetchCompletedTopoJobs,
  onDismissActiveJob,
  onQuotaChanged,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  switches: OverlaySwitches;
  placeTypes: readonly TPlaceType[];
  places: readonly TPlace[];
  sharedPlaces: readonly TPlace[];
  /** Null while the lines are not loaded (they load with their layer). */
  allWays: readonly WayItem[] | null;
  showGauges: boolean;
  /** Whether the region the map shows has a gauge feed: without one the row reads "Not available here" and is off. */
  gaugesHere: boolean;
  setShowGauges: (v: boolean) => void;
  showMgaGrid: boolean;
  setShowMgaGrid: (v: boolean) => void;
  completedTopoJobs: CompletedTopoJob[];
  baseLayers: readonly BaseLayer[];
  activeLayerId: string;
  onActiveLayerChange: (id: string) => void;
  /** Basemaps whose tile server is down, and the swatch probe that tells. */
  unavailableBasemaps?: ReadonlySet<string>;
  onBasemapHealth?: (id: string, down: boolean) => void;
  terrainLayers: Readonly<Record<TerrainSwitchKey, boolean>>;
  onTerrainLayerChange: (key: TerrainSwitchKey, on: boolean) => void;
  coverageCarrier: CarrierId | null;
  onCoverageCarrierChange: (carrier: CarrierId) => void;
  weatherLayer: WeatherLayerKey;
  onWeatherLayerChange: (layer: WeatherLayerKey) => void;
  /** The totals the weather run on the map has, once it is known. */
  weatherTotals?: readonly string[] | null;
  slopeBands: SlopeBand[];
  onSlopeBandsChange: (bands: SlopeBand[]) => void;
  mapView: { lng: number; lat: number; zoom: number } | null;
  /** The ground the map shows, which the grid row is named for (null until the map reports it). */
  mapBounds: LonLatBox | null;
  /** The region the map shows: a layer it has no data for reads "Not available here" and is off. */
  region: Region | null;
  /** Opens the importer (the same entry the Ways and Logs lists use). */
  onImportFile: () => void;
  /**
   * A request to open on a sub-view instead of where the popover was. Each
   * request is a new object, so asking again for the same view navigates
   * again (Back, then the Inbox's Show once more).
   */
  startView: LayersStart | null;
  /** False until the first fetch of sharpened areas settles (shared/DESIGN.md §11). */
  sharpenedLoaded: boolean;
  activeTopoJobs: TopoJob[];
  friends: TFriend[];
  /** Opens the dialog for a new sharpened area, as the tray's Sharpen an area does. */
  onSharpen: () => void;
  onExportArea: (job: CompletedTopoJob) => void;
  onFlyToArea: (footprint: GeoJsonPolygonal) => void;
  onRefetchCompletedTopoJobs: () => void;
  onDismissActiveJob: (jobId: string) => void;
  onQuotaChanged: () => void;
}) {
  const [view, setView] = useState<View>("basemap");
  // However it closes (the button toggles `open` itself), the next opening
  // is on the tab it was last on, the first time on Map, as Logjam GPS's Layers
  // sheet is (in memory, not persisted). A sub-view falls back to the tab it
  // opened from. A start request made in the same render wins.
  const [wasOpen, setWasOpen] = useState(open);
  // The row whose sub-view was just left: its button takes focus back as it
  // mounts, and never after another view has been up.
  const [leftView, setLeftView] = useState<OverlayView | null>(null);
  if (leftView && view !== "overlays") setLeftView(null);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setView(tabOf);
      setLeftView(null);
    }
  }
  const [seenStartView, setSeenStartView] = useState(startView);
  if (seenStartView !== startView) {
    setSeenStartView(startView);
    if (startView) setView(startView.view);
  }

  // Only a sharpened area made with the vegetation layer has one to switch.
  const hasVegetation = completedTopoJobs.some((job) =>
    job.layers.some((layer) => layer.name === "vegetation"),
  );
  const legends = overlayLegends(region);
  // A stored pick is one carrier for every region; where the region in view
  // does not list it the row asks again, as if none were picked.
  const carrierHere = coverageCarrierHere(region, coverageCarrier);

  const placeCount = places.length + sharedPlaces.length;
  const wayCount = allWays?.length ?? null;
  const subView = view === "places" || view === "ways" ? view : null;
  const backToOverlays = () => {
    setLeftView(subView);
    setView("overlays");
  };

  const close = () => {
    setView(tabOf);
    onClose();
  };

  return (
    <Popover
      open={open}
      onClose={close}
      anchorRef={anchorRef}
      // Escape undoes one layer (shared/DESIGN.md §3).
      onEscape={subView ? backToOverlays : undefined}
      label={
        subView
          ? copy[subView]
          : view === "slopeBands"
            ? terrainCopy.slopeBands
            : view === "sharpened"
              ? terrainCopy.sharpenedAreas
              : t`Map layers`
      }
      className={classes.popover}
      // Panning or pressing the map closes it; the Layers button toggles.
      dismissOnOutsidePress
      // Both views carry their own × in the header.
      closeButton={false}
    >
      {view === "sharpened" ? (
        <SharpenedAreasView
          onBack={() => setView("terrain")}
          onClose={close}
          activeTopoJobs={activeTopoJobs}
          completedTopoJobs={completedTopoJobs}
          friends={friends}
          loaded={sharpenedLoaded}
          onSharpen={() => {
            close();
            onSharpen();
          }}
          sharpenOff={sharpenUnavailable(sharpenOfferFor(null, region))}
          onExportArea={(job) => {
            close();
            onExportArea(job);
          }}
          onFlyTo={onFlyToArea}
          onRefetchCompletedTopoJobs={onRefetchCompletedTopoJobs}
          onDismissActiveJob={onDismissActiveJob}
          onQuotaChanged={onQuotaChanged}
        />
      ) : subView ? (
        <OverlaySubView
          title={copy[subView]}
          onBack={backToOverlays}
          onClose={close}
          rows={
            subView === "places"
              ? placeRows(switches, placeTypes, places, sharedPlaces)
              : wayRows(switches, allWays)
          }
        />
      ) : view === "slopeBands" ? (
        <SlopeBandsView
          onBack={() => setView("terrain")}
          onClose={close}
          bands={slopeBands}
          onChange={onSlopeBandsChange}
        />
      ) : (
        <>
          <div className={classes.head}>
            <ChipRail
              label={t`Layers view`}
              className={classes.grow}
              options={contractSectionKeys(MAP_LAYERS, "web").map((key) => ({
                value: key,
                label: tabLabel[key],
              }))}
              value={view}
              onChange={setView}
            />
            <IconButton icon="close" label={t`Close`} onClick={close} />
          </div>
          {/* Exhaustive by type: a tab the contract names and this popover
              does not draw, or the reverse, fails `tsc` (`MAP_LAYERS`). */}
          {(() => {
            const panes: Record<
              SectionKeysOn<typeof MAP_LAYERS, "web">,
              () => ReactNode
            > = {
              basemap: () => (
                <div className={classes.galleryPane}>
                  <BasemapGallery
                    label={t`Map`}
                    layers={baseLayers}
                    activeLayerId={activeLayerId}
                    onChange={onActiveLayerChange}
                    mapView={mapView}
                    unavailable={unavailableBasemaps}
                    onHealth={onBasemapHealth}
                  />
                </div>
              ),
              terrain: () => (
                <TerrainPane
                  layers={terrainLayers}
                  region={region}
                  onChange={onTerrainLayerChange}
                  activeLayerId={activeLayerId}
                  onOpenSlopeBands={() => setView("slopeBands")}
                  slopeBands={slopeBands}
                  hasVegetation={hasVegetation}
                  sharpenedCount={
                    sharpenedLoaded ? completedTopoJobs.length : null
                  }
                  onOpenSharpened={() => setView("sharpened")}
                />
              ),
              overlays: () => (
                <div className={classes.body}>
                  {/* TWO overlays for the user's own data, and they divide it by
                            WHAT A THING IS: a pin is a place, a line is a way. Nothing
                            belongs to both, so no toggle overlaps another and there is
                            nothing to explain.

                            Ownership deliberately does NOT split them. It was tried
                            (Your places / Shared with you, then Ways / Shared ways) and
                            it splits the wrong axis: "mine" and "shared with me" are the
                            same KIND of thing drawn the same way, so two rows say one
                            thing twice — while any three-row arrangement that keeps a
                            "Shared with you" row makes a shared place answer to two
                            toggles at once. Whose a thing is is already on the thing
                            itself: on the map FILL is the type and the RING is sharing
                            (shared/DESIGN.md), and every list marks a shared row. A legend
                            says what kind; the pin says whose (operator, 2026-09-17). */}
                  <OverlayRow
                    icon="place"
                    hue={PLACE_TYPE_COLORS[0]}
                    title={copy.places}
                    subtitle={plural(placeCount, "# place", "# places")}
                    toggleLabel={t`Show places`}
                    checked={switches.places}
                    onToggle={switches.setPlaces}
                    // With no place there is nothing under it.
                    onOpen={placeCount ? () => setView("places") : undefined}
                    openLabel={t`Choose which places show`}
                    autoFocusOpen={leftView === "places"}
                  />
                  {/* "Ways" rather than "Routes": it draws every line there is —
                            routes drawn here, files imported or recorded, and the tracks
                            on places friends shared. Those files used to be drawn by a
                            per-item switch buried on each one's detail page, which is a
                            control you had to open a page to find. */}
                  <OverlayRow
                    icon="route"
                    hue="var(--hue-route)"
                    title={copy.ways}
                    subtitle={
                      wayCount == null
                        ? t`Every line you have`
                        : plural(wayCount, "# way", "# ways")
                    }
                    toggleLabel={t`Show ways`}
                    checked={switches.ways}
                    onToggle={switches.setWays}
                    onOpen={() => setView("ways")}
                    openLabel={t`Choose which ways show`}
                    autoFocusOpen={leftView === "ways"}
                  />
                  {contractSectionKeys(MAP_OVERLAYS, "web")
                    // Weather has a tab, so the list holds the other three.
                    .filter(
                      (key): key is Extract<typeof key, OverlayTerrainKey> =>
                        isOverlayTerrainKey(key),
                    )
                    .map((key) => {
                      const legend = legends[key];
                      const toggleLabel = SHOW_OVERLAY_TERRAIN_LABEL[key];
                      return legend ? (
                        <OverlayLegendRow
                          key={key}
                          legend={legend}
                          toggleLabel={toggleLabel}
                          checked={terrainLayers[key]}
                          onToggle={(on) => onTerrainLayerChange(key, on)}
                          {...(key === "coverage"
                            ? {
                                choice: {
                                  value: carrierHere,
                                  onChange: (value: string) => {
                                    const next = coverageCarrierHere(
                                      region,
                                      value,
                                    );
                                    if (next) onCoverageCarrierChange(next);
                                  },
                                },
                              }
                            : {})}
                        />
                      ) : (
                        <OverlayRow
                          key={key}
                          icon="layers"
                          hue="var(--color-neutral)"
                          title={terrainCopy[key]}
                          subtitle={terrainCopy.notHere}
                          toggleLabel={toggleLabel}
                          checked={false}
                          disabled
                          onToggle={() => {}}
                        />
                      );
                    })}
                  <OverlayRow
                    icon="gauge"
                    hue="var(--color-accent)"
                    title={MAP_OVERLAYS.copy.gauges}
                    subtitle={gaugesHere ? undefined : terrainCopy.notHere}
                    toggleLabel={t`Show river gauges`}
                    checked={showGauges && gaugesHere}
                    disabled={!gaugesHere}
                    onToggle={setShowGauges}
                  />
                  <OverlayRow
                    icon="mgaGrid"
                    hue="var(--color-neutral)"
                    title={gridOverlayTitle(mapBounds && boxCentre(mapBounds))}
                    toggleLabel={
                      SHOW_GRID_LABEL[
                        gridNamedAt(mapBounds && boxCentre(mapBounds))
                      ]
                    }
                    checked={showMgaGrid}
                    onToggle={setShowMgaGrid}
                  />
                  {/* The list ends with the way to add to it: the same
                      import the Ways list offers. */}
                  <Row
                    leading={
                      <IconTile icon="upload" hue="var(--color-neutral)" />
                    }
                    title={copy.importFile}
                    onOpen={() => {
                      onClose();
                      onImportFile();
                    }}
                  />
                </div>
              ),
              weather: () => (
                <WeatherPane
                  legend={legends.weather}
                  checked={terrainLayers.weather}
                  onToggle={(on) => onTerrainLayerChange("weather", on)}
                  layer={weatherLayerKey}
                  totals={weatherTotals}
                  onLayerChange={(value) =>
                    onWeatherLayerChange(weatherLayer(value).key)
                  }
                />
              ),
            };
            return panes[view as keyof typeof panes]();
          })()}
        </>
      )}
    </Popover>
  );
}

/** The Terrain group: one switch per layer, in `MAP_TERRAIN`'s order. */
export function TerrainPane({
  layers,
  region,
  onChange,
  activeLayerId,
  onOpenSlopeBands,
  slopeBands,
  hasVegetation,
  sharpenedCount,
  onOpenSharpened,
}: {
  layers: Readonly<Record<TerrainSwitchKey, boolean>>;
  /** The region the map shows: a layer it has no archive for is off. */
  region: Region | null;
  onChange: (key: TerrainSwitchKey, on: boolean) => void;
  activeLayerId: string;
  onOpenSlopeBands: () => void;
  /** The account's bands: the slope key shows them as the map paints them. */
  slopeBands: readonly SlopeBand[];
  /** Whether any sharpened area has a vegetation layer to switch. */
  hasVegetation: boolean;
  /** Null until the first fetch settles. */
  sharpenedCount: number | null;
  onOpenSharpened: () => void;
}) {
  const [legendOpen, setLegendOpen] = useState(false);
  const [slopeLegendOpen, setSlopeLegendOpen] = useState(false);
  const [sharpenedAboutOpen, setSharpenedAboutOpen] = useState(false);
  // One shape for all three, so the Slope row's chevron is the only difference.
  const row = (key: TerrainSwitchKey, extra: ReactNode = null) => {
    const title = terrainCopy[key];
    // The region's missing archive outranks the basemap's reasons.
    const absent =
      layerIn(region, key as "contours" | "slope" | "hillshade") === null;
    const printed = key === "contours" && !takesContours(activeLayerId);
    const shadowed = key === "hillshade" && !takesHillshade(activeLayerId);
    const off = absent || printed || shadowed;
    const reason = absent
      ? terrainCopy.notHere
      : printed
        ? terrainCopy.contoursPrinted
        : shadowed
          ? terrainCopy.hillshadeImagery
          : terrainHint(
              key as "contours" | "slope" | "hillshade",
              contourSpecOf(region),
            );
    return (
      <Row
        key={key}
        title={title}
        subtitle={reason}
        onPress={off ? undefined : () => onChange(key, !layers[key])}
        trailing={
          <>
            {extra}
            <Toggle
              // Off while nothing can draw it; the stored choice returns with
              // the basemap or region that can.
              checked={layers[key] && !off}
              onChange={(on) => onChange(key, on)}
              label={
                SHOW_TERRAIN_LABEL[key as "contours" | "slope" | "hillshade"]
              }
              disabled={off}
            />
          </>
        }
      />
    );
  };
  const panes: Record<
    SectionKeysOn<typeof MAP_TERRAIN, "web">,
    () => ReactNode
  > = {
    contours: () => row("contours"),
    slope: () =>
      row(
        "slope",
        <>
          <IconButton
            icon="help"
            label={terrainCopy.slopeAbout}
            onClick={() => setSlopeLegendOpen(true)}
          />
          <IconButton
            icon="disclosure"
            label={terrainCopy.slopeBands}
            onClick={onOpenSlopeBands}
          />
        </>,
      ),
    hillshade: () => row("hillshade"),
    vegetation: () =>
      hasVegetation ? (
        <Row
          key="vegetation"
          title={terrainCopy.vegetation}
          subtitle={terrainCopy.vegetationHint}
          onPress={() => onChange("vegetation", !layers.vegetation)}
          trailing={
            <>
              <IconButton
                icon="help"
                label={terrainCopy.vegetationAbout}
                onClick={() => setLegendOpen(true)}
              />
              <Toggle
                checked={layers.vegetation}
                onChange={(on) => onChange("vegetation", on)}
                label={t`Show vegetation`}
              />
            </>
          }
        />
      ) : null,
    sharpenedAreas: () => (
      <Row
        key="sharpenedAreas"
        title={
          sharpenedCount === null
            ? terrainCopy.sharpenedAreas
            : `${terrainCopy.sharpenedAreas} · ${sharpenedCount}`
        }
        onOpen={onOpenSharpened}
        trailing={
          <>
            <IconButton
              icon="help"
              label={terrainCopy.sharpenedAreasAbout}
              onClick={() => setSharpenedAboutOpen(true)}
            />
            <Icon idea="disclosure" size={18} aria-hidden />
          </>
        }
      />
    ),
    // Opened from the Slope row's chevron, as a view of its own.
    slopeBands: () => null,
  };
  return (
    <div className={classes.body}>
      {contractSectionKeys(MAP_TERRAIN, "web").map((key) => panes[key]())}
      <Dialog
        open={slopeLegendOpen}
        title={terrainCopy.slope}
        onClose={() => setSlopeLegendOpen(false)}
      >
        <p>{terrainCopy.slopeLegend}</p>
        <ul className={classes.legendList}>
          {slopeLegendRows(slopeBands).map(({ label, colour }) => (
            <li key={label}>
              <IconTile icon="layers" hue={colour} />
              {label}
            </li>
          ))}
        </ul>
      </Dialog>
      <Dialog
        open={legendOpen}
        title={terrainCopy.vegetation}
        onClose={() => setLegendOpen(false)}
      >
        <p>{terrainCopy.vegetationLegend}</p>
      </Dialog>
      <Dialog
        open={sharpenedAboutOpen}
        title={terrainCopy.sharpenedAreas}
        onClose={() => setSharpenedAboutOpen(false)}
      >
        <p>{terrainCopy.sharpenedAreasLegend}</p>
      </Dialog>
    </div>
  );
}

/** The bands the statewide slope is drawn in, edited while the map redraws. */
function SlopeBandsView({
  onBack,
  onClose,
  bands,
  onChange,
}: {
  onBack: () => void;
  onClose: () => void;
  bands: SlopeBand[];
  onChange: (bands: SlopeBand[]) => void;
}) {
  return (
    <>
      <div className={classes.head}>
        <IconButton icon="back" label={t`Back to terrain`} onClick={onBack} />
        <div className={classes.titleBlock}>
          <span className={classes.title}>{terrainCopy.slopeBands}</span>
        </div>
        <IconButton icon="close" label={t`Close`} onClick={onClose} />
      </div>
      <div className={classes.body}>
        <SlopeSettings
          value={{ enabled: true, bands }}
          onChange={(next) => onChange(next.bands)}
        />
      </div>
    </>
  );
}

type SwitchRowSpec = {
  key: string;
  icon: Glyph;
  hue: string;
  title: string;
  count: number | null;
  checked: boolean;
  disabled?: boolean;
  onToggle: (next: boolean) => void;
};

/** The Places row and under it one per type that has places, then the points
 *  and the one axis that crosses every type, as on Logjam GPS. */
function placeRows(
  switches: OverlaySwitches,
  placeTypes: readonly TPlaceType[],
  places: readonly TPlace[],
  sharedPlaces: readonly TPlace[],
): SwitchRowSpec[] {
  const all = [...places, ...sharedPlaces];
  const pointCount = all.reduce(
    (n, place) => n + (place.points?.length ?? 0),
    0,
  );
  // Under a Places switch that is off, nothing is drawn whatever these say.
  const under = (row: Omit<SwitchRowSpec, "disabled">): SwitchRowSpec => ({
    ...row,
    checked: switches.places && row.checked,
    disabled: !switches.places,
  });
  return [
    {
      key: "places",
      icon: "place",
      hue: PLACE_TYPE_COLORS[0],
      title: copy.places,
      count: all.length,
      checked: switches.places,
      onToggle: switches.setPlaces,
    },
    ...placeTypes.flatMap((type) => {
      const count = all.filter((place) => place.placeTypeId === type.id).length;
      return count
        ? [
            under({
              key: type.id,
              icon: "place",
              hue: type.color,
              title: type.name,
              count,
              checked: !switches.hiddenTypes.includes(type.id),
              onToggle: (on) => switches.setTypeShown(type.id, on),
            }),
          ]
        : [];
    }),
    ...(pointCount
      ? [
          under({
            key: "points",
            icon: "place",
            hue: PLACE_TYPE_COLORS[0],
            title: MAP_OVERLAY_REFINEMENTS.places.points,
            count: pointCount,
            checked: switches.points,
            onToggle: switches.setPoints,
          }),
        ]
      : []),
    ...(sharedPlaces.length
      ? [
          under({
            key: "shared",
            icon: "place",
            hue: "var(--hue-shared)",
            title: MAP_OVERLAY_REFINEMENTS.places.sharedWithMe,
            count: sharedPlaces.length,
            checked: switches.shared,
            onToggle: switches.setShared,
          }),
        ]
      : []),
  ];
}

const WAY_ROW_LOOK: Record<WayOverlay, { icon: Glyph; hue: string }> = {
  routes: { icon: "route", hue: "var(--hue-route)" },
  placeRoutes: { icon: "route", hue: PLACE_TYPE_COLORS[0] },
  importedWays: { icon: "importedFile", hue: "var(--hue-import)" },
  tracks: { icon: "track", hue: "var(--hue-track)" },
};

/** The Ways row and under it one per kind of line. */
function wayRows(
  switches: OverlaySwitches,
  allWays: readonly WayItem[] | null,
): SwitchRowSpec[] {
  return [
    {
      key: "ways",
      icon: "route",
      hue: "var(--hue-route)",
      title: copy.ways,
      count: allWays?.length ?? null,
      checked: switches.ways,
      onToggle: switches.setWays,
    },
    ...WAY_OVERLAYS.map((kind) => ({
      key: kind,
      ...WAY_ROW_LOOK[kind],
      title: MAP_OVERLAY_REFINEMENTS.ways[kind],
      count:
        allWays?.filter((way) => wayOverlayOf(way.kind, way.placeId) === kind)
          .length ?? null,
      checked: switches.wayShown(kind),
      onToggle: (on: boolean) => switches.setWayShown(kind, on),
    })),
  ];
}

/** A row's sub-switches, its own switch first. */
function OverlaySubView({
  title,
  rows,
  onBack,
  onClose,
}: {
  title: string;
  rows: SwitchRowSpec[];
  onBack: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className={classes.head}>
        <IconButton
          icon="back"
          label={t`Back to overlays`}
          onClick={onBack}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
        />
        <div className={classes.titleBlock}>
          <span className={classes.title}>{title}</span>
        </div>
        <IconButton icon="close" label={t`Close`} onClick={onClose} />
      </div>
      <div className={classes.body}>
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            <OverlayRow
              icon={row.icon}
              hue={row.hue}
              title={row.title}
              subtitle={
                row.disabled
                  ? t`Places are hidden`
                  : row.count === null
                    ? undefined
                    : String(row.count)
              }
              toggleLabel={t`Show ${row.title}`}
              checked={row.checked}
              disabled={row.disabled}
              onToggle={row.onToggle}
            />
            {/* The first is the whole layer's, set apart from its parts. */}
            {index === 0 && <hr className={classes.divider} />}
          </Fragment>
        ))}
      </div>
    </>
  );
}

/**
 * A statewide overlay's row, with the legend its help button opens: what the
 * colours mean, the key, the source's caveat and its credit
 * (`overlayLegends`).
 */
export function OverlayLegendRow({
  legend,
  toggleLabel,
  checked,
  onToggle,
  choice,
}: {
  legend: OverlayLegend;
  toggleLabel: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
  /** The value of `legend.choice`, for an overlay that has one: null until
   *  one is picked, when the row offers the legend's choice in place of its
   *  switch. */
  choice?: {
    value: string | null;
    onChange: (value: string) => void;
    /** What the source has now, for a choice whose pick depends on it. */
    available?: readonly string[] | null;
  };
}) {
  const [legendOpen, setLegendOpen] = useState(false);
  const openLegend = () => setLegendOpen(true);
  const helpRef = useRef<HTMLButtonElement>(null);
  // The first pick swaps the button that opened the legend for the switch and
  // help, so the Dialog has no opener to hand focus back to: help takes it.
  const closeLegend = () => {
    setLegendOpen(false);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) helpRef.current?.focus();
    });
  };
  return (
    <>
      {legend.choice && overlayAwaitsChoice(legend, choice?.value) ? (
        <Row
          leading={<IconTile icon="layers" hue={legend.hue} />}
          title={legend.title}
          onPress={openLegend}
          trailing={
            <Button compact variant="outline" onClick={openLegend}>
              {legend.choice.choose}
            </Button>
          }
        />
      ) : (
        <OverlayRow
          icon="layers"
          hue={legend.hue}
          title={legend.title}
          subtitle={overlayChoiceLabel(legend, choice?.value ?? undefined)}
          toggleLabel={toggleLabel}
          checked={checked}
          onToggle={onToggle}
          help={{ label: legend.about, onClick: openLegend }}
          helpRef={helpRef}
        />
      )}
      <Dialog open={legendOpen} title={legend.title} onClose={closeLegend}>
        <OverlayLegendBody
          legend={legend}
          choice={choice}
          onToggle={onToggle}
        />
      </Dialog>
    </>
  );
}

/** What a legend holds: its choice (if any), the intro, the key, the caveat and
 *  the credit. In a dialog behind a row's help button, or inline in a tab. */
function OverlayLegendBody({
  legend,
  choice,
  onToggle,
}: {
  legend: OverlayLegend;
  choice?: {
    value: string | null;
    onChange: (value: string) => void;
    /** What the source has now, for a choice whose pick depends on it. */
    available?: readonly string[] | null;
  };
  onToggle: (next: boolean) => void;
}) {
  return (
    <div className={classes.legend}>
      {legend.choice && choice && (
        <ChipRail
          label={legend.choice.label}
          options={legend.choice.options}
          value={overlayChoiceOption(legend, choice.value)}
          onChange={(option) => {
            // The first pick comes from the row's button: the overlay was
            // asked for, so it comes on.
            if (overlayAwaitsChoice(legend, choice.value)) onToggle(true);
            choice.onChange(
              overlayChoicePick(legend, option, choice.value, choice.available),
            );
          }}
          wrap
        />
      )}
      <p className={classes.legendText}>{legend.intro}</p>
      {legend.rows.length > 0 && (
        <ul className={classes.legendList}>
          {legend.rows.map(({ label, colour, pattern }) => (
            <li key={label}>
              {pattern ? (
                <IconTile pattern={pattern} hue={colour} />
              ) : (
                <IconTile icon="layers" hue={colour} />
              )}
              {label}
            </li>
          ))}
        </ul>
      )}
      <p className={classes.legendText}>{legend.caveat}</p>
      <p className={classes.legendText}>{legend.credit}</p>
    </div>
  );
}

/**
 * The Weather tab: its switch, and the legend inline (the layer picker, the
 * caveat and the credit), since the layer is what the
 * tab is for. Its words and look are the overlays' own (`overlayLegends`).
 */
export function WeatherPane({
  legend,
  checked,
  onToggle,
  layer,
  totals,
  onLayerChange,
}: {
  /** The region's Weather legend, or undefined where it has no forecast: the tab reads "Not available here". */
  legend: OverlayLegend | undefined;
  checked: boolean;
  onToggle: (next: boolean) => void;
  layer: string;
  /** The totals the run has: the totals chip picks one of them. */
  totals?: readonly string[] | null;
  onLayerChange: (value: string) => void;
}) {
  if (!legend)
    return (
      <div className={classes.body}>
        <Row
          leading={<IconTile icon="layers" hue="var(--color-neutral)" />}
          title={copy.showWeather}
          subtitle={terrainCopy.notHere}
          trailing={
            <Toggle
              checked={false}
              disabled
              onChange={() => {}}
              label={copy.showWeather}
            />
          }
        />
      </div>
    );
  return (
    <div className={classes.body}>
      <Row
        leading={<IconTile icon="layers" hue={legend.hue} />}
        title={copy.showWeather}
        onPress={() => onToggle(!checked)}
        trailing={
          <Toggle
            checked={checked}
            onChange={onToggle}
            label={copy.showWeather}
          />
        }
      />
      <OverlayLegendBody
        legend={legend}
        choice={{ value: layer, onChange: onLayerChange, available: totals }}
        onToggle={onToggle}
      />
    </div>
  );
}

function OverlayRow({
  icon,
  hue,
  title,
  subtitle,
  toggleLabel,
  checked,
  onToggle,
  onOpen,
  openLabel,
  help,
  helpRef,
  disabled,
  autoFocusOpen,
}: {
  icon: Glyph;
  hue: string;
  title: string;
  subtitle?: string;
  toggleLabel: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
  onOpen?: () => void;
  openLabel?: string;
  autoFocusOpen?: boolean;
  help?: { label: string; onClick: () => void };
  helpRef?: RefObject<HTMLButtonElement | null>;
  /** The switch is off and does nothing; `subtitle` says why. */
  disabled?: boolean;
}) {
  return (
    <Row
      leading={<IconTile icon={icon} hue={hue} />}
      title={title}
      subtitle={subtitle}
      onPress={disabled ? undefined : () => onToggle(!checked)}
      trailing={
        <>
          {help && (
            <IconButton
              icon="help"
              label={help.label}
              onClick={help.onClick}
              ref={helpRef}
            />
          )}
          {onOpen && (
            <IconButton
              icon="disclosure"
              label={openLabel ?? title}
              onClick={onOpen}
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={autoFocusOpen}
            />
          )}
          <Toggle
            checked={checked}
            onChange={onToggle}
            label={toggleLabel}
            disabled={disabled}
          />
        </>
      }
    />
  );
}
