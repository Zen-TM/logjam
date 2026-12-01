// "Map layers" — everything that decides what the map draws, in one sheet of
// tabs.
//
// The tabs answer distinct questions without scrolling through a
// stack of unrelated sections:
//
//   Basemap  — what is the map made of?
//   Terrain  — what shape is the ground?
//   Layers   — what is drawn on top of it?
//   Weather  — what is the weather doing, and which quantity is drawn?
//   Offline  — what works with no signal?
//
// Tabs rather than a second sheet, per DESIGN.md: one sheet, content swapped
// in place. The rail is pinned, so switching tabs never scrolls the list you are
// working in out of reach (DESIGN.md).
//
// The Layers tab is one row PER KIND, not per file: listing every track and
// GeoPDF individually would produce a scroll of near-identical switches with no
// way to turn a whole kind off.
//
// EVERY KIND IS ALWAYS LISTED, including the ones with nothing in them, and the
// row's only trailing text is HOW MANY there are. A tab whose rows appeared and
// disappeared with the contents of the phone had no stable shape to learn — the
// switch you reached for last trip was somewhere else this trip, or gone. A
// zero is also an answer ("Tracks 0" says the record button has never been
// used), which is why it is rendered rather than hidden.
//
// NO PER-ITEM SWITCHES, and no disclosure — with one exception. Item visibility
// answers a question nobody asks on the map ("this GeoPDF but not that one"),
// and would cost every kind a chevron plus a stack of near-identical rows.
// Per-item verbs (rename, delete, show on map) live in Saved, which is where an
// inventory belongs. The exception is TOPO OVERLAYS: its
// "items" are five different LAYER TYPES (hillshade, vegetation, slope,
// contours, features) over an area, and drawing all five at once is three
// stacked rasters under a vector stack — a mess, not a map. So it keeps its
// disclosure, and sits LAST because it is the only row that opens.
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import {
  coverageCarrierHere,
  BASEMAP_CATALOG,
  BASEMAP_UNAVAILABLE_LABEL,
  basemapFallbackNotice,
  basemapToShow,
  contractSectionKeys,
  isOverlayTerrainKey,
  MAP_LAYERS,
  MAP_OVERLAYS,
  MAP_TERRAIN,
  contourSpecOf,
  terrainHint,
  OVERLAY_LEGENDS,
  OVERLAY_TERRAIN_KEYS,
  overlayAwaitsChoice,
  overlayChoiceLabel,
  overlayChoiceOption,
  overlayChoicePick,
  overlayLegendRows,
  overlayLegends,
  type CarrierId,
  type LonLatBox,
  type Region,
  slopeLegendRows,
  TERRAIN_LAYER_KEYS,
  type OverlayLegend,
  type OverlayTerrainKey,
  type SectionKeysOn,
  type TerrainSwitchKey,
  plural,
  t,
} from "@logjam/shared";

import { type LayersOpen, type LayersTab as OpenTab } from "./layersOpen";
import {
  spacing,
  makeStyles,
  useTheme,
  useHues,
  controlSize,
  opacity,
} from "../theme";
import {
  BottomSheet,
  Button,
  ChipRail,
  Field,
  Icon,
  Row,
  SectionHeader,
  SwitchRow,
  Toggle,
  type Glyph,
} from "../ui";
import { BasemapThumb } from "./BasemapThumb";
import { mobileBasemaps } from "./basemapMeta";
import { basemapFallbackFor } from "./basemapReachability";
import type { Connectivity } from "./connectivity";
import { useSlopeBands } from "./slopeBandsPreference";
import { SlopeBandsEditor } from "./SlopeBandsEditor";
import { pickCoverageCarrier } from "./coverageLayers";
import { terrainSwitch, type TerrainSwitchState } from "./terrainSwitches";
import type { BasemapId, MapArtifact } from "./sourceResolver";
import { savedAreaTotals } from "../offline/artifactGroups";

type Tab = OpenTab;

const copy = MAP_LAYERS.copy;

const TAB_LABEL: Record<Tab, string> = {
  basemap: copy.tabBasemap,
  terrain: copy.tabTerrain,
  overlays: copy.tabOverlays,
  weather: copy.tabWeather,
  offline: copy.tabOffline,
};

/**
 * One switchable kind of thing drawn over the basemap.
 *
 * Composed by `MapScreen`, which is where every one of these counts and
 * switches already lives — passing eight kinds as twenty-four separate props
 * was most of this component's signature, and every new layer added three more.
 */
export type LayerToggleEntry = {
  key: string;
  icon: Glyph;
  hue: string;
  title: string;
  /** How many of this kind exist — NOT how many are visible. Left out where
   *  the number is no one's: the same 279 river gauges for everybody. */
  count?: number;
  /**
   * Live state worth a second line, and ONLY that: "2 not downloaded yet" on a
   * layer that is drawing less than its count. Never a description of what the
   * layer is (DESIGN.md).
   */
  note?: string;
  value: boolean;
  onChange: (next: boolean) => void;
  /** Dimmed and untappable, with `note` as the reason (shared/DESIGN.md §5):
   *  a row whose switch moves while the map draws nothing is a lie. */
  disabled?: boolean;
  /**
   * Sub-rows under a master, for a layer whose contents are a vocabulary
   * rather than one thing — the place TYPES. Same master-plus-children shape
   * the topo band already uses, so this is not a new pattern: the master row
   * opens, its switch is "this layer at all", and each child is one type.
   *
   * Absent on a layer with nothing to break down, which is most of them.
   */
  children?: {
    key: string;
    title: string;
    hue: string;
    count: number;
    value: boolean;
    onChange: (next: boolean) => void;
  }[];
};

/** The sheet, subscribed to `open` itself so MapScreen need not be. */
export function MapLayersSheetHost({
  open,
  onOpened,
  ...rest
}: Omit<
  ComponentProps<typeof MapLayersSheet>,
  "visible" | "startTab" | "onClose"
> & {
  open: LayersOpen;
  /** Runs each time the sheet opens (the basemap reachability probe). */
  onOpened: () => void;
}) {
  const visible = useSyncExternalStore(open.subscribe, open.get);
  const startTab = useSyncExternalStore(open.subscribe, open.tab);
  useEffect(() => {
    if (visible) onOpened();
  }, [visible, onOpened]);
  return (
    <MapLayersSheet
      {...rest}
      visible={visible}
      startTab={startTab}
      onClose={() => open.set(false)}
    />
  );
}

export function MapLayersSheet({
  visible,
  startTab,
  onClose,
  connectivity,
  region,
  basemapId,
  onBasemapChange,
  view,
  downBasemaps,
  terrainLayers,
  onTerrainLayerChange,
  choices,
  onChoiceChange,
  weatherKept,
  weatherTotals,
  artifacts,
  layers,
  hasVegetation,
  offlineOnly,
  onOfflineOnlyChange,
  onSaveArea,
  onOpenSaved,
  onImportFile,
}: {
  visible: boolean;
  /** The tab the opening asked for, if any: the sheet moves to it, once per
   *  request (`LayersOpen.tab`). */
  startTab: Tab | null;
  onClose: () => void;
  connectivity: Connectivity;
  /** The region the map shows (`regionShown`): its archives decide which
   *  Terrain layers are here, and its legends and carriers are the ones listed. */
  region: Region | null;
  basemapId: BasemapId;
  onBasemapChange: (id: BasemapId) => void;
  /** The ground the map shows: it decides which basemaps are listed. */
  view: LonLatBox;
  /** Basemaps whose tile server did not answer (`useDownBasemaps`). */
  downBasemaps: ReadonlySet<BasemapId>;
  terrainLayers: Readonly<Record<TerrainSwitchKey, boolean>>;
  onTerrainLayerChange: (key: TerrainSwitchKey, on: boolean) => void;
  /** What each overlay with a `choice` draws, a per-device choice: Coverage's network, Weather's layer.
   *  Null until picked, for an overlay that waits on one. */
  choices: Partial<Record<OverlayTerrainKey, string | null>>;
  onChoiceChange: (key: OverlayTerrainKey, value: string) => void;
  /** A weather run is kept with a saved area, so Weather draws offline. */
  weatherKept: boolean;
  /** The totals the weather run on the map has, once it is known. */
  weatherTotals?: readonly string[] | null;
  artifacts: MapArtifact[];
  /** Every kind drawn over the basemap, in the order they are listed. */
  layers: LayerToggleEntry[];
  /** Whether a sharpened area has a vegetation layer to switch. */
  hasVegetation: boolean;
  offlineOnly: boolean;
  onOfflineOnlyChange: (next: boolean) => void;
  onSaveArea: () => void;
  onOpenSaved: (category: "region") => void;
  /** The overlays list ends with the way to add one: the existing importer. */
  onImportFile: () => void;
}) {
  const styles = useStyles();

  const [tab, setTab] = useState<Tab>("basemap");
  // A layer's legend: a sub-mode of this sheet, never a second one
  // (DESIGN.md), reset whenever the sheet opens or closes.
  const [legend, setLegend] = useState<
    "vegetation" | OverlayTerrainKey | "slope" | "slopeBands" | null
  >(null);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    setLegend(null);
  }
  const [seenStartTab, setSeenStartTab] = useState(startTab);
  if (seenStartTab !== startTab) {
    setSeenStartTab(startTab);
    if (startTab) setTab(startTab);
  }
  const online = connectivity === "online";
  const legends = useMemo(() => overlayLegends(region), [region]);
  // A stored pick is one carrier for every region; where the region in view
  // does not list it the row asks again, as if none were picked.
  const carrierHere = coverageCarrierHere(
    region,
    (choices.coverage ?? null) as CarrierId | null,
  );
  const choicesHere = { ...choices, coverage: carrierHere };
  const weatherSwitch = terrainSwitch(
    "weather",
    terrainLayers.weather,
    basemapId,
    online,
    artifacts,
    region,
    weatherKept,
  );

  // Exhaustive by type: a tab the contract names and this sheet does not
  // draw, or the reverse, fails `tsc` (`MAP_LAYERS`, shared/src/contracts).
  const panes: Record<Tab, () => ReactNode> = {
    basemap: () => (
      <BasemapTab
        basemapId={basemapId}
        onBasemapChange={onBasemapChange}
        view={view}
        down={downBasemaps}
        online={online}
      />
    ),
    terrain: () => (
      <TerrainTab
        layers={terrainLayers}
        onChange={onTerrainLayerChange}
        region={region}
        basemapId={basemapId}
        online={online}
        artifacts={artifacts}
        hasVegetation={hasVegetation}
        onOpenLegend={setLegend}
        onOpenSlopeBands={() => setLegend("slopeBands")}
      />
    ),
    overlays: () => (
      <LayersTab
        layers={layers}
        onImportFile={onImportFile}
        overlays={
          Object.fromEntries(
            OVERLAY_TERRAIN_KEYS.map((key) => [
              key,
              terrainSwitch(
                key,
                terrainLayers[key],
                basemapId,
                online,
                artifacts,
                region,
                weatherKept,
              ),
            ]),
          ) as Record<OverlayTerrainKey, TerrainSwitchState>
        }
        legends={legends}
        onOverlayChange={onTerrainLayerChange}
        onOpenOverlayLegend={setLegend}
        choices={choicesHere}
      />
    ),
    weather: () => (
      <WeatherTab
        legend={legends.weather}
        state={weatherSwitch}
        onChange={(on) => onTerrainLayerChange("weather", on)}
        layer={choices.weather}
        totals={weatherTotals}
        onLayerChange={(value) => onChoiceChange("weather", value)}
      />
    ),
    offline: () => (
      <OfflineTab
        online={online}
        offlineOnly={offlineOnly}
        onOfflineOnlyChange={onOfflineOnlyChange}
        onSaveArea={onSaveArea}
        onOpenSaved={onOpenSaved}
        artifacts={artifacts}
        visible={visible}
      />
    ),
  };

  return (
    <BottomSheet
      visible={visible}
      // The legend backs out to its tab, not out of the sheet.
      onClose={legend ? () => setLegend(null) : onClose}
      onBack={legend ? () => setLegend(null) : undefined}
      title={legend ? MAP_TERRAIN.copy[legend] : MAP_LAYERS.title}
      // Over the tab rather than in place of it, so the sheet keeps its height.
      // The slope bands editor is taller than any tab, so it takes the tab's
      // place instead.
      overlay={
        legend && isOverlayTerrainKey(legend) && legends[legend] ? (
          <OverlayLegendSheet
            legend={legends[legend]}
            {...(legends[legend]?.choice
              ? {
                  choice: {
                    value: choicesHere[legend],
                    available: legend === "weather" ? weatherTotals : null,
                    onChange: (value: string) =>
                      legend === "coverage"
                        ? pickCoverageCarrier(
                            value,
                            carrierHere,
                            terrainSwitch(
                              "coverage",
                              terrainLayers.coverage,
                              basemapId,
                              online,
                              artifacts,
                              region,
                            ).disabled,
                            {
                              choose: (id) => onChoiceChange("coverage", id),
                              turnOn: () =>
                                onTerrainLayerChange("coverage", true),
                            },
                          )
                        : onChoiceChange(legend, value),
                  },
                }
              : {})}
          />
        ) : legend === "slope" ? (
          <SlopeLegend />
        ) : legend === "vegetation" ? (
          <Text style={styles.legend}>{MAP_TERRAIN.copy.vegetationLegend}</Text>
        ) : null
      }
    >
      {legend === "slopeBands" ? (
        <SlopeBandsEditor />
      ) : (
        <>
          <View style={styles.rail}>
            <ChipRail
              options={contractSectionKeys(MAP_LAYERS, "gps").map((key) => ({
                value: key,
                label: TAB_LABEL[key],
              }))}
              value={tab}
              onChange={(next) => setTab(next as Tab)}
            />
          </View>

          {panes[tab]()}
        </>
      )}
    </BottomSheet>
  );
}

function BasemapTab({
  basemapId,
  onBasemapChange,
  view,
  down,
  online,
}: {
  basemapId: BasemapId;
  onBasemapChange: (id: BasemapId) => void;
  view: LonLatBox;
  down: ReadonlySet<BasemapId>;
  online: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();
  // The map draws the fallback while the pick's server is down (MapScreen);
  // the pick itself stays, so it comes back with the server.
  const shown = basemapToShow(
    basemapId,
    down,
    basemapFallbackFor(basemapId, down, view),
  );
  const name = (id: string) =>
    BASEMAP_CATALOG.find((e) => e.id === id)?.name ?? id;
  const notice =
    shown === basemapId
      ? null
      : basemapFallbackNotice(name(basemapId), name(shown));

  return (
    <View style={styles.body}>
      {notice != null && <Text style={styles.legend}>{notice}</Text>}
      {/* Order and membership are `mobileBasemaps`', not the catalog's — see
          basemapMeta.ts (the catalog also carries the Logjam Web-only "osm"
          raster). */}
      {mobileBasemaps(view).map((id) => {
        const entry = BASEMAP_CATALOG.find((candidate) => candidate.id === id);
        // Fail loudly: an id the catalog doesn't know is a programming error.
        if (!entry) throw new Error(`Unknown basemap id: ${id}`);
        // Online-only sources are unavailable offline BY POLICY (their tile
        // usage terms), which is a different thing from "not downloaded" — the
        // subtitle says which.
        const offline = !online && !entry.offlineCapable;
        const serverDown = down.has(id);
        const unavailable = offline || serverDown;
        const active = basemapId === id;
        return (
          <Fragment key={entry.id}>
            <Row
              leading={<BasemapThumb basemapId={id} unavailable={serverDown} />}
              title={entry.name}
              // Name + sample tile only. The thumbnail already shows what the
              // map looks like without long text blurbs. The subtitle carries
              // STATE and nothing else — the offline reason when unavailable
              // (DESIGN.md).
              subtitle={
                serverDown
                  ? BASEMAP_UNAVAILABLE_LABEL
                  : offline
                    ? t`Needs a connection`
                    : undefined
              }
              disabled={unavailable}
              onPress={() => onBasemapChange(id)}
              // No "Showing" pill: the selection is a state of the row, not a
              // label on it. A filled check on an accent-lit card says it at a
              // glance, avoiding an ambiguous "Offline" pill for a basemap of
              // which only one small area is on the phone.
              right={
                active ? (
                  <Icon idea="success" size={22} color={theme.accent} />
                ) : null
              }
              selected={active}
            />
          </Fragment>
        );
      })}
    </View>
  );
}

/**
 * The Terrain group: one switch per layer, in `MAP_TERRAIN`'s order. The
 * slope's bands are the account's, edited from the row under the Slope switch.
 */
function TerrainTab({
  layers,
  onChange,
  region,
  basemapId,
  online,
  artifacts,
  hasVegetation,
  onOpenLegend,
  onOpenSlopeBands,
}: {
  layers: Readonly<Record<TerrainSwitchKey, boolean>>;
  onChange: (key: TerrainSwitchKey, on: boolean) => void;
  region: Region | null;
  basemapId: BasemapId;
  online: boolean;
  /** What is saved on this phone: offline, a layer needs a clip of itself. */
  artifacts: readonly MapArtifact[];
  /** A sharpened area has a vegetation layer to switch. */
  hasVegetation: boolean;
  onOpenLegend: (legend: "vegetation" | "slope") => void;
  onOpenSlopeBands: () => void;
}) {
  const styles = useStyles();
  const rows = {
    ...Object.fromEntries(
      TERRAIN_LAYER_KEYS.map((key) => {
        const state = terrainSwitch(
          key,
          layers[key],
          basemapId,
          online,
          artifacts,
          region,
        );
        return [
          key,
          <SwitchRow
            key={key}
            title={MAP_TERRAIN.copy[key]}
            description={
              state.reason ??
              (isOverlayTerrainKey(key)
                ? undefined
                : terrainHint(key, contourSpecOf(region)))
            }
            disabled={state.disabled}
            style={styles.itemRow}
            checked={state.checked}
            onChange={(on) => onChange(key, on)}
            help={
              key === "slope"
                ? {
                    label: MAP_TERRAIN.copy.slopeAbout,
                    onPress: () => onOpenLegend("slope"),
                  }
                : undefined
            }
          />,
        ];
      }),
    ),
    // Under the Slope switch it colours (the contract's order).
    slopeBands: (
      <Row
        key="slopeBands"
        title={MAP_TERRAIN.copy.slopeBands}
        onPress={onOpenSlopeBands}
        chevron
      />
    ),
    vegetation: hasVegetation ? (
      <SwitchRow
        key="vegetation"
        title={MAP_TERRAIN.copy.vegetation}
        description={MAP_TERRAIN.copy.vegetationHint}
        style={styles.itemRow}
        checked={layers.vegetation}
        onChange={(on) => onChange("vegetation", on)}
        help={{
          label: MAP_TERRAIN.copy.vegetationAbout,
          onPress: () => onOpenLegend("vegetation"),
        }}
      />
    ) : null,
  } as Record<SectionKeysOn<typeof MAP_TERRAIN, "gps">, ReactNode>;
  return (
    <View style={styles.body}>
      {contractSectionKeys(MAP_TERRAIN, "gps").map((key) => rows[key])}
    </View>
  );
}

/**
 * The Weather tab: the switch, then what a legend holds (the layer picker, the
 * key, the caveat and the credit) inline, since the layer is the tab's whole
 * point. The switch follows the same rules the Overlays row's did
 * (`terrainSwitch`: offline only while a run is kept).
 */
function WeatherTab({
  legend: here,
  state,
  onChange,
  layer,
  totals,
  onLayerChange,
}: {
  /** The region's Weather legend, or undefined where it has no forecast: the
   *  switch is off and says "Not available here" (`terrainSwitch`). */
  legend: OverlayLegend | undefined;
  state: TerrainSwitchState;
  onChange: (on: boolean) => void;
  layer: string | null | undefined;
  /** The totals the run has: the totals chip picks one of them. */
  totals?: readonly string[] | null;
  onLayerChange: (value: string) => void;
}) {
  const styles = useStyles();
  const legend = here ?? OVERLAY_LEGENDS.weather;
  return (
    <View style={styles.body}>
      <SwitchRow
        icon="layers"
        hue={legend.hue}
        title={copy.showWeather}
        description={state.reason}
        disabled={state.disabled}
        checked={state.checked}
        onChange={onChange}
      />
      {here ? (
        <OverlayLegendSheet
          legend={here}
          choice={{ value: layer, onChange: onLayerChange, available: totals }}
        />
      ) : null}
    </View>
  );
}

/** What the slope's colours mean: the account's bands, chosen on Logjam Web. */
function SlopeLegend() {
  const styles = useStyles();
  return (
    <>
      <Text style={styles.legend}>{MAP_TERRAIN.copy.slopeLegend}</Text>
      {slopeLegendRows(useSlopeBands()).map(({ label, colour }) => (
        <View key={label} style={styles.legendRow}>
          <View style={[styles.slopeSwatch, { backgroundColor: colour }]} />
          <Text style={styles.legend}>{label}</Text>
        </View>
      ))}
    </>
  );
}

/**
 * What a statewide overlay's colours mean, and what they don't: the key, the
 * source's caveat and its credit (`OVERLAY_LEGENDS`).
 */
function OverlayLegendSheet({
  legend,
  choice,
}: {
  legend: OverlayLegend;
  /** The value of `legend.choice`, for an overlay that has one. */
  choice?: {
    value: string | null | undefined;
    onChange: (value: string) => void;
    /** What the source has now, for a choice whose pick depends on it. */
    available?: readonly string[] | null;
  };
}) {
  const styles = useStyles();
  return (
    <>
      {legend.choice && choice ? (
        <Field label={legend.choice.label}>
          <ChipRail
            options={[...legend.choice.options]}
            value={overlayChoiceOption(legend, choice.value)}
            onChange={(option) =>
              choice.onChange(
                overlayChoicePick(
                  legend,
                  option,
                  choice.value,
                  choice.available,
                ),
              )
            }
          />
        </Field>
      ) : null}
      <Text style={styles.legend}>{legend.intro}</Text>
      {overlayLegendRows(legend, choice?.value).map((row) => {
        const { label, colour } = row;
        const pattern = "pattern" in row ? row.pattern : undefined;
        return (
          <View key={label} style={styles.legendRow}>
            <View
              style={[
                styles.legendSwatch,
                pattern ? styles.patternSwatch : null,
                { backgroundColor: colour },
              ]}
            >
              {pattern ? (
                <Image
                  source={{ uri: pattern }}
                  resizeMode="repeat"
                  style={StyleSheet.absoluteFill}
                />
              ) : null}
            </View>
            <Text style={styles.legend}>{label}</Text>
          </View>
        );
      })}
      <Text style={styles.legend}>{legend.caveat}</Text>
      <Text style={styles.legend}>{legend.credit}</Text>
    </>
  );
}

/**
 * One kind of layer: its glyph, how many exist, and a switch. No subtitle — the
 * count IS the state, avoiding explaining things the user can see on the map
 * behind the sheet (DESIGN.md).
 */
function LayerRow({ entry }: { entry: LayerToggleEntry }) {
  const theme = useTheme();
  const styles = useStyles();

  const [expanded, setExpanded] = useState(false);
  const expandable = (entry.children?.length ?? 0) > 0;

  if (expandable) {
    return (
      <View style={styles.group}>
        <Row
          icon={entry.icon}
          hue={entry.hue}
          title={entry.title}
          subtitle={entry.note}
          onPress={() => setExpanded((current) => !current)}
          accessibilityLabel={
            expanded
              ? t`${entry.title} — hide the list`
              : t`${entry.title} — show the list`
          }
          right={
            <View style={styles.trailing}>
              <Text style={styles.count}>{entry.count}</Text>
              <Toggle
                checked={entry.value}
                onChange={entry.onChange}
                accessibilityLabel={t`Show ${entry.title}`}
              />
              <Icon
                idea={expanded ? "collapse" : "expand"}
                size={20}
                color={theme.textMuted}
              />
            </View>
          }
        />
        {expanded ? (
          <View style={styles.groupItems}>
            {entry.children?.map((child) => (
              <View
                key={child.key}
                style={entry.value ? undefined : styles.inert}
                pointerEvents={entry.value ? "auto" : "none"}
              >
                <ItemRow
                  hue={child.hue}
                  title={child.title}
                  count={child.count}
                  // A child of a switched-OFF master draws nothing whatever its
                  // own switch says, so it reads as off — the master is the
                  // stronger statement and the row must not contradict it. It
                  // is also untappable there: flipping hidden state behind a
                  // master that is already hiding everything is a control that
                  // answers a tap with nothing.
                  visible={child.value}
                  onVisibility={() => child.onChange(!child.value)}
                />
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <SwitchRow
      icon={entry.icon}
      hue={entry.hue}
      title={entry.title}
      description={entry.note}
      badge={
        entry.count === undefined ? undefined : (
          <Text style={styles.count}>{entry.count}</Text>
        )
      }
      disabled={entry.disabled}
      checked={entry.value}
      onChange={entry.onChange}
    />
  );
}

function LayersTab({
  layers,
  onImportFile,
  overlays,
  legends,
  onOverlayChange,
  onOpenOverlayLegend,
  choices,
}: {
  layers: LayerToggleEntry[];
  onImportFile: () => void;
  overlays: Record<OverlayTerrainKey, TerrainSwitchState>;
  /** The region in view's legends: a key is absent where it has no such layer. */
  legends: ReturnType<typeof overlayLegends>;
  onOverlayChange: (key: OverlayTerrainKey, on: boolean) => void;
  onOpenOverlayLegend: (key: OverlayTerrainKey) => void;
  /** Each overlay's `choice` value, which its row names: null until one is
   *  picked, when the row offers the choice in place of its switch. */
  choices: Partial<Record<OverlayTerrainKey, string | null>>;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const overlayRow = (key: OverlayTerrainKey) => {
    const here = legends[key];
    // A layer this region lacks keeps its row, named and tinted as the home
    // region's legend has it, with no help button: there is no legend to open.
    const legend = here ?? OVERLAY_LEGENDS[key];
    const state = overlays[key];
    const openLegend = () => onOpenOverlayLegend(key);
    const choose = here?.choice?.choose;
    if (here && choose !== undefined && overlayAwaitsChoice(here, choices[key]))
      return (
        <Row
          icon="layers"
          hue={legend.hue}
          title={legend.title}
          onPress={openLegend}
          right={
            <Button
              compact
              variant="outlineAccent"
              label={choose}
              onPress={openLegend}
            />
          }
        />
      );
    return (
      <SwitchRow
        icon="layers"
        hue={legend.hue}
        title={legend.title}
        description={
          state.reason ?? overlayChoiceLabel(legend, choices[key] ?? undefined)
        }
        disabled={state.disabled}
        checked={state.checked}
        onChange={(on) => onOverlayChange(key, on)}
        help={here ? { label: legend.about, onPress: openLegend } : undefined}
      />
    );
  };

  const entryRow = (key: string) => {
    const entry = layers.find((candidate) => candidate.key === key);
    return entry ? <LayerRow entry={entry} /> : null;
  };

  // Exhaustive by type: a row the contract names and this tab does not draw, or
  // the reverse, fails `tsc` (`MAP_OVERLAYS`, shared/src/contracts).
  const rows: Record<
    SectionKeysOn<typeof MAP_OVERLAYS, "gps">,
    () => ReactNode
  > = {
    places: () => entryRow("places"),
    ways: () => entryRow("ways"),
    land: () => overlayRow("land"),
    fire: () => overlayRow("fire"),
    coverage: () => overlayRow("coverage"),
    gauges: () => entryRow("gauges"),
    mgaGrid: () => entryRow("mgaGrid"),
    geoPdfs: () => entryRow("geoPdfs"),
    importFile: () => (
      <Row
        icon="upload"
        hue={theme.neutral}
        title={copy.importFile}
        onPress={onImportFile}
      />
    ),
  };

  return (
    <View style={styles.body}>
      {contractSectionKeys(MAP_OVERLAYS, "gps").map((key) => (
        <Fragment key={key}>{rows[key]()}</Fragment>
      ))}
    </View>
  );
}

/** One line inside a layer group: a colour dot, its name, its switch. */
function ItemRow({
  hue,
  title,
  count,
  visible,
  onVisibility,
}: {
  hue: string;
  title: string;
  /** How many of this kind exist. Absent on a topo layer, where the row is a
   *  layer TYPE over an area rather than a countable pile of things. */
  count?: number;
  visible: boolean;
  onVisibility: () => void;
}) {
  const styles = useStyles();

  return (
    <SwitchRow
      leading={<View style={[styles.dot, { backgroundColor: hue }]} />}
      title={title}
      style={styles.itemRow}
      badge={count != null ? <Text style={styles.count}>{count}</Text> : null}
      checked={visible}
      onChange={onVisibility}
    />
  );
}

function OfflineTab({
  online,
  offlineOnly,
  onOfflineOnlyChange,
  onSaveArea,
  onOpenSaved,
  artifacts,
  visible,
}: {
  online: boolean;
  offlineOnly: boolean;
  onOfflineOnlyChange: (next: boolean) => void;
  onSaveArea: () => void;
  onOpenSaved: (category: "region") => void;
  artifacts: MapArtifact[];
  visible: boolean;
}) {
  const { assetHue } = useHues();
  const styles = useStyles();

  const { areas: savedAreas, bytes: savedBytes } = savedAreaTotals(artifacts);

  return (
    <View style={styles.body}>
      <Row
        icon="saveOffline"
        hue={assetHue.region}
        title={t`Save an offline map`}
        subtitle={online ? t`Pick an area and the maps` : t`Needs a connection`}
        disabled={!online}
        onPress={onSaveArea}
      />
      <SwitchRow
        icon="offline"
        hue={assetHue.region}
        title={t`Use only saved maps`}
        description={t`Even when you have signal`}
        descriptionNumberOfLines={2}
        checked={offlineOnly}
        onChange={onOfflineOnlyChange}
      />

      <SectionHeader title={t`On this phone`} />
      <Row
        icon="device"
        hue={assetHue.region}
        title={plural(savedAreas, "# offline map", "# offline maps")}
        subtitle={
          savedAreas === 0
            ? t`Save an offline map to use maps with no signal`
            : t`${(savedBytes / 1024 / 1024).toFixed(0)} MB · rename or delete in Saved`
        }
        // Lands on Saved's Regions filter, not its everything-list: a pointer
        // that makes the user find the thing again is not a pointer.
        onPress={() => onOpenSaved("region")}
        chevron
      />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  // The gap the list scrolls against, exactly as a screen's pinned rail owns
  // (DESIGN.md).
  rail: { paddingBottom: spacing(0.5) },
  body: { gap: spacing(1) },
  group: { gap: spacing(0.5) },
  // A row something above it has already decided for.
  inert: { opacity: opacity.disabled },
  // Items hang off their group's row, indented so the hierarchy is visible
  // without a second card colour.
  groupItems: { gap: spacing(0.5), paddingLeft: spacing(2) },
  itemRow: { minHeight: controlSize.lg, paddingVertical: spacing(1) },
  dot: { width: 12, height: 12, borderRadius: 6 },
  trailing: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  grow: { flex: 1 },
  legend: { ...textRole.body, color: theme.text },
  legendRow: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  legendSwatch: { width: spacing(2), height: spacing(2), borderRadius: 4 },
  patternSwatch: { overflow: "hidden" },
  // The bands are translucent: the outline keeps a faint one visible.
  slopeSwatch: {
    width: spacing(2),
    height: spacing(2),
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.line,
  },
  // Tabular so a column of counts lines up down the tab rather than shuffling
  // by a digit's width.
  count: {
    ...textRole.control,
    color: theme.textMuted,
    fontVariant: ["tabular-nums"],
  },
}));
