import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveMapSource, type MapArtifact } from "./sourceResolver";

import {
  DEFAULT_THEME_SCHEME_ID,
  drawsOverTerrain,
  terrainBeforeIds,
  THEME_SCHEMES,
} from "@logjam/shared";

import {
  PROTOMAPS_FLAVOR,
  protomapsBandMarkers,
  protomapsLayerDefs,
} from "./basemap/protomapsLayersUtils";
import { buildShellStyle } from "./basemap/shellStyle";
import {
  BAND_MARKERS,
  chainBeforeIds,
  PIN_FLOOR,
  ROUTES_FLOOR,
  sharedPinBeforeIds,
  savedClipBeforeIds,
  terrainBandMarker,
} from "./layerOrder";

const SRC = join(__dirname, "..");

function tsxFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return tsxFilesUnder(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

describe("chainBeforeIds", () => {
  it("puts each layer under the next and the last under the anchor", () => {
    expect(chainBeforeIds(["a", "b", "c"], "top")).toEqual({
      a: "b",
      b: "c",
      c: "top",
    });
    expect(chainBeforeIds([], "top")).toEqual({});
  });
});

// Mutation: put a band's marker out of order in the shell, or send a stack's
// water to the top band, and the roads of one saved area end up under the
// contours or the water of another over them.
describe("two saved areas and the Terrain group", () => {
  /** MLRN's `beforeId`: directly under the anchor, whatever is already there. */
  const under = (style: string[], id: string, beforeId: string) =>
    style.splice(style.indexOf(beforeId), 0, id);
  const mountStack = (style: string[], area: string) => {
    const markers = protomapsBandMarkers(PROTOMAPS_FLAVOR);
    protomapsLayerDefs(PROTOMAPS_FLAVOR).forEach((layer, i) =>
      under(style, `${area}/${layer.id}`, markers[i]),
    );
  };
  const mountTerrain = (style: string[]) => {
    const pairs = terrainBeforeIds(
      {
        hillshade: ["hillshade"],
        land: ["land"],
        fire: ["fire-fill", "fire-edge"],
        coverage: ["coverage"],
        weather: ["weather-field", "weather-arrows"],
        slope: ["slope"],
        contours: ["contours"],
      },
      terrainBandMarker,
    );
    for (const [id, beforeId] of pairs) under(style, id, beforeId);
  };
  const shell = () =>
    buildShellStyle(
      null,
      PROTOMAPS_FLAVOR,
      THEME_SCHEMES[DEFAULT_THEME_SCHEME_ID].tokens,
    ).layers.map((l) => l.id);

  it.each([
    ["a saved area joins after the Terrain group", ["older", "t", "newer"]],
    ["the map mounts them in one go", ["older", "newer", "t"]],
  ])("every road and label draws over all of it: %s", (_, order) => {
    const style = shell();
    for (const step of order) {
      if (step === "t") mountTerrain(style);
      else mountStack(style, step);
    }
    const at = (id: string) => style.indexOf(id);
    const layers = protomapsLayerDefs(PROTOMAPS_FLAVOR);
    const over = layers.filter(drawsOverTerrain);
    expect(over.length).toBeGreaterThan(0);
    for (const area of ["older", "newer"]) {
      expect(at(`${area}/earth`)).toBeLessThan(at("hillshade"));
      expect(at("hillshade")).toBeLessThan(at(`${area}/water`));
      expect(at(`${area}/water`)).toBeLessThan(at("slope"));
      for (const layer of over) {
        expect(at(`${area}/${layer.id}`)).toBeGreaterThan(at("contours"));
      }
    }
    expect(at("slope")).toBeLessThan(at("contours"));
    expect(at("slope")).toBeLessThan(at("fire-fill"));
    expect(at("fire-fill")).toBeLessThan(at("fire-edge"));
    expect(at("fire-edge")).toBeLessThan(at("contours"));
    expect(at("slope")).toBeLessThan(at("coverage"));
    expect(at("coverage")).toBeLessThan(at("contours"));
    // Weather's arrows over its field, both under the contours and the labels.
    expect(at("slope")).toBeLessThan(at("weather-field"));
    expect(at("weather-field")).toBeLessThan(at("weather-arrows"));
    expect(at("weather-arrows")).toBeLessThan(at("contours"));
    // Where saves overlap, the newest draws on top.
    expect(at("older/earth")).toBeLessThan(at("newer/earth"));
    expect(at("older/places_locality")).toBeLessThan(
      at("newer/places_locality"),
    );
  });
});

// Mutation: move `overview` after `land` in BAND_MARKERS, or mount the overview
// stack without `marker={BAND_MARKERS.overview}` (it then lands in the bands
// of a basemap), and the overview's water or labels draw over the saved map
// where the two meet.
describe("the overview map under every basemap", () => {
  const under = (style: string[], id: string, beforeId: string) =>
    style.splice(style.indexOf(beforeId), 0, id);
  const shell = () =>
    buildShellStyle(
      null,
      PROTOMAPS_FLAVOR,
      THEME_SCHEMES[DEFAULT_THEME_SCHEME_ID].tokens,
    ).layers.map((l) => l.id);

  it("mounts the overview stack under its own marker, not in the basemap's bands", () => {
    const read = (file: string) => readFileSync(join(SRC, file), "utf8");
    expect(read("map/MapScreen.tsx")).toMatch(
      /sourceID=\{sourceIdFor\(overviewResolved\.key\)\}\s+marker=\{BAND_MARKERS\.overview\}/,
    );
    expect(read("map/basemap/ProtomapsLayers.tsx")).toContain(
      "marker ?? markers[i]",
    );
  });

  it("keeps the overview's marker under every other band", () => {
    const [first, ...rest] = shell().filter((id) =>
      (Object.values(BAND_MARKERS) as string[]).includes(id),
    );
    expect(first).toBe(BAND_MARKERS.overview);
    expect(rest).toHaveLength(Object.keys(BAND_MARKERS).length - 1);
  });

  it.each([
    ["the overview mounts first", ["overview", "saved"]],
    ["a saved area mounts first", ["saved", "overview"]],
  ])(
    "draws all of it under a saved vector stack and a raster: %s",
    (_, order) => {
      const style = shell();
      const layers = protomapsLayerDefs(PROTOMAPS_FLAVOR);
      const markers = protomapsBandMarkers(PROTOMAPS_FLAVOR);
      for (const what of order) {
        if (what === "overview") {
          for (const layer of layers) {
            under(style, `overview/${layer.id}`, BAND_MARKERS.overview);
          }
        } else {
          layers.forEach((layer, i) =>
            under(style, `saved/${layer.id}`, markers[i]),
          );
          under(style, "saved/raster", BAND_MARKERS.land);
        }
      }
      const at = (id: string) => style.indexOf(id);
      const lastOverview = Math.max(
        ...layers.map((layer) => at(`overview/${layer.id}`)),
      );
      const firstSaved = Math.min(
        ...layers.map((layer) => at(`saved/${layer.id}`)),
        at("saved/raster"),
      );
      expect(lastOverview).toBeLessThan(firstSaved);
    },
  );
});

// The shade and the outline of saved ground are anchored by name into the
// ground chain, first in it: over the basemap bands (the markers) and the
// statewide contours, under every overlay, route, track and pin.
describe("the saved NSW file", () => {
  // Mutation: await the merge before `setState`, and every saved map and the
  // app lock wait on a copy; or never ask for it.
  it("is asked for after the saves are published, and not waited on", () => {
    expect(
      readFileSync(join(SRC, "offline/useMapArtifacts.ts"), "utf8"),
    ).toMatch(
      /setState\(\{ artifacts, loaded: true \}\);\s+(\/\/.*\s+)*void requestNswStore\(artifacts\);/,
    );
  });
});

// Mutation: list them after `groundBandIds` (the topo overlays) in `groundIds`, or mount either
// without a `beforeId`, and they wash over what the user draws.
describe("the shade of unsaved ground", () => {
  const mapScreen = readFileSync(join(SRC, "map/MapScreen.tsx"), "utf8");

  it("is the first of the ground band, ahead of the overlays", () => {
    const ids = mapScreen.match(/const groundIds = \[([\s\S]*?)\n  \];/);
    expect(ids).not.toBeNull();
    const list = ids![1];
    const shade = list.indexOf("UNSAVED_SHADE_LAYER");
    const outline = list.indexOf("SAVED_OUTLINE_LAYER");
    const overlays = list.indexOf("groundBandIds");
    expect(shade).toBeGreaterThanOrEqual(0);
    expect(shade).toBeLessThan(outline);
    expect(outline).toBeLessThan(overlays);
    const noData = list.indexOf("NO_MAP_DATA_LAYER");
    expect(noData).toBeGreaterThanOrEqual(0);
    expect(noData).toBeLessThan(overlays);
  });

  // Mutation: draw the no-map-data wash offline too, and unsaved ground outside
  // every region is washed twice, hiding the map under it.
  it("gives way to one wash at a time", () => {
    expect(mapScreen).toContain(
      'noMapDataShown = connectivity === "online" ? NO_MAP_DATA_SHADE : null',
    );
  });

  it.each(["UNSAVED_SHADE_LAYER", "SAVED_OUTLINE_LAYER", "NO_MAP_DATA_LAYER"])(
    "mounts %s anchored through the ground chain",
    (id) => {
      expect(mapScreen).toContain(`beforeId={groundBefore[${id}]}`);
    },
  );
});

// A basemap switch re-adds the pin sources in no set order. An anchored layer
// waits for its anchor; an unanchored one goes on top.
// Mutation: drop a `beforeId` from a shared-places layer in PlacePinsLayer, or
// end `sharedPinBeforeIds` anywhere but the owned halo, and after a switch the
// place points and routes draw over the user's own pins and take their taps.
describe("shared pins stay under owned pins", () => {
  // The focused pin's ring is in the chain: over the floor the points and lines
  // anchor to, under the pins, each line over its casing.
  const shared = [
    "shared-place-halo",
    "owned-focus-edge",
    "owned-focus-line",
    "shared-focus-edge",
    "shared-focus-line",
    "shared-place-circles",
    "shared-place-badges",
    "shared-place-labels",
  ];
  const owned = [
    "place-halo",
    "place-circles",
    "visited-place-badges",
    "place-labels",
  ];
  const anchors = sharedPinBeforeIds("");

  it.each([
    ["shared first", [...shared, ...owned]],
    ["owned first", [...owned, ...shared]],
  ])("whichever source is added first: %s", (_, order) => {
    const style: string[] = [];
    const waiting = new Map<string, (() => void)[]>();
    const add = (id: string, beforeId?: string) => {
      if (beforeId !== undefined && !style.includes(beforeId)) {
        waiting.set(beforeId, [
          ...(waiting.get(beforeId) ?? []),
          () => add(id, beforeId),
        ]);
        return;
      }
      style.splice(
        beforeId === undefined ? style.length : style.indexOf(beforeId),
        0,
        id,
      );
      waiting.get(id)?.forEach((resume) => resume());
      waiting.delete(id);
    };
    for (const id of order) add(id, anchors[id]);
    expect(style).toEqual([...shared, ...owned]);
    expect(style[0]).toBe(PIN_FLOOR);
  });

  it("is what PlacePinsLayer mounts them with", () => {
    const src = readFileSync(join(SRC, "map/PlacePinsLayer.tsx"), "utf8");
    // The four pin layers, and the one that mounts each of the ring's four.
    expect(src.match(/beforeId=\{sharedBefore\[/g)).toHaveLength(5);
  });
});

// The floors are ids hard-coded in layer files; renaming one there would make
// every anchored layer wait forever for a layer that never appears.
describe("the floor layers exist", () => {
  it.each([
    [PIN_FLOOR, "map/PlacePinsLayer.tsx"],
    [ROUTES_FLOOR, "map/RoutesLayer.tsx"],
  ])("%s is mounted by %s", (id, file) => {
    expect(readFileSync(join(SRC, file), "utf8")).toContain(id);
  });
});

// A layer mounted with neither an index nor an anchor goes on top of the stack
// when it mounts. That is right for the route being drawn and for the pins
// themselves; for anything else it buries the pins the first time it toggles
// on after them. A new layer file must anchor or be added here on purpose.
//
// Markers the user is pointing at (their own position, a tapped or picked
// point) are on top by design too, by id.
const TOP_MARKER = /user-location|tapped-point|pick-point/;
const TOP_OF_STACK_BY_DESIGN = new Set([
  "map/PlacePinsLayer.tsx",
  "map/RoutesLayer.tsx",
  "map/RouteDraftLayer.tsx",
  "map/FocusPulse.tsx",
  "map/layerOrder.test.ts",
  "map/layerKeys.test.ts",
]);

describe("no unanchored layer can bury the place pins", () => {
  const files = tsxFilesUnder(SRC)
    .map((path) => path.slice(SRC.length + 1))
    .filter((rel) => !TOP_OF_STACK_BY_DESIGN.has(rel))
    .filter((rel) => /<Layer\b/.test(readFileSync(join(SRC, rel), "utf8")));

  it("finds the layer files at all", () => {
    expect(files).toContain("map/TripRoutesLayer.tsx");
  });

  it.each(files)("%s", (rel) => {
    const elements = [
      ...readFileSync(join(SRC, rel), "utf8").matchAll(/<Layer\b[\s\S]*?\/>/g),
    ].map((m) => m[0]);
    const unanchored = elements.filter(
      (el) =>
        !/layerIndex|beforeId|\{\.\.\.props\}/.test(el) && !TOP_MARKER.test(el),
    );
    expect(unanchored).toEqual([]);
  });
});

// Mutation: put `savedBelow` after `land` in BAND_MARKERS, `savedAbove` before
// it, or hand a clip the wrong marker in `savedClipBefore`, and a stretched
// remote tile blurs a sharp saved one, or a down pick's download sinks under
// the fallback. Mount order must not matter: both orders are tried.
describe("saved clips and the remote basemap", () => {
  const under = (style: string[], id: string, beforeId: string) =>
    style.splice(style.indexOf(beforeId), 0, id);
  const shell = () =>
    buildShellStyle(
      null,
      PROTOMAPS_FLAVOR,
      THEME_SCHEMES[DEFAULT_THEME_SCHEME_ID].tokens,
    ).layers.map((l) => l.id);

  it("keeps the markers in the order below, land, above, hillshade", () => {
    const at = (marker: string) => shell().indexOf(marker);
    expect(at(BAND_MARKERS.overview)).toBeLessThan(at(BAND_MARKERS.savedBelow));
    expect(at(BAND_MARKERS.savedBelow)).toBeLessThan(at(BAND_MARKERS.land));
    expect(at(BAND_MARKERS.land)).toBeLessThan(at(BAND_MARKERS.savedAbove));
    expect(at(BAND_MARKERS.savedAbove)).toBeLessThan(at(BAND_MARKERS.shading));
  });

  it.each([
    ["the clips mount first", ["clip", "remote"]],
    ["the remote mounts first", ["remote", "clip"]],
  ])(
    "past a clip's detail, it draws under the pick's remote: %s",
    (_, order) => {
      const style = shell();
      for (const what of order)
        under(
          style,
          what,
          what === "clip" ? BAND_MARKERS.savedBelow : BAND_MARKERS.land,
        );
      expect(style.indexOf("clip")).toBeLessThan(style.indexOf("remote"));
      expect(style.indexOf("remote")).toBeLessThan(
        style.indexOf(BAND_MARKERS.shading),
      );
    },
  );

  it.each([
    ["the clips mount first", ["clip", "fallback", "vector"]],
    ["the fallback mounts first", ["fallback", "vector", "clip"]],
  ])(
    "a down pick's clips draw over a raster or a vector fallback, under the hillshade: %s",
    (_, order) => {
      const style = shell();
      const layers = protomapsLayerDefs(PROTOMAPS_FLAVOR);
      const markers = protomapsBandMarkers(PROTOMAPS_FLAVOR);
      for (const what of order) {
        if (what === "clip") under(style, "clip", BAND_MARKERS.savedAbove);
        else if (what === "fallback")
          under(style, "fallback", BAND_MARKERS.land);
        else
          layers.forEach((layer, i) =>
            under(style, `vector/${layer.id}`, markers[i]),
          );
      }
      const at = (id: string) => style.indexOf(id);
      expect(at("clip")).toBeGreaterThan(at("fallback"));
      expect(at("clip")).toBeGreaterThan(at("vector/earth"));
      expect(at("clip")).toBeLessThan(at(BAND_MARKERS.shading));
    },
  );

  // Mutation: leave offline clips out of the "above" chain. A layer is moved when
  // its anchor changes, each in turn, so on the way back online every clip but
  // the newest would stay under the remote.
  it("keeps every clip over the remote when the signal returns", () => {
    const layerId = (key: string) => key;
    const clip = (id: string) =>
      ({
        id,
        kind: "basemap-region",
        logicalKey: "six-topo",
        format: "pmtiles",
        sourceType: "raster",
        path: `/files/${id}.pmtiles`,
        bbox: [1, 2, 3, 4],
        minzoom: null,
        maxzoom: 16,
      }) as MapArtifact;
    const at = (connectivity: "online" | "offline") => {
      const resolved = resolveMapSource(
        { kind: "basemap", basemapId: "six-topo", region: null },
        {
          connectivity,
          artifacts: [clip("c"), clip("b"), clip("a")],
          cdnBaseUrl: "https://cdn.example",
        },
      );
      const before = savedClipBeforeIds(resolved, layerId);
      return resolved.map(({ key }) => ({
        key,
        before: before[key] ?? BAND_MARKERS.land,
      }));
    };
    const style = shell();
    const anchors = new Map<string, string>();
    for (const step of ["offline", "online", "offline", "online"] as const) {
      const layers = at(step);
      for (const key of [...anchors.keys()])
        if (!layers.some((l) => l.key === key)) {
          style.splice(style.indexOf(key), 1);
          anchors.delete(key);
        }
      // Mounts first, then the anchors that changed, as React commits them.
      for (const { key, before } of [...layers].reverse())
        if (!anchors.has(key)) under(style, key, before);
      for (const { key, before } of layers)
        if (anchors.has(key) && anchors.get(key) !== before) {
          style.splice(style.indexOf(key), 1);
          under(style, key, before);
        }
      for (const { key, before } of layers) anchors.set(key, before);
      const clips = layers.filter((l) => l.key.includes(":local:"));
      expect(clips).toHaveLength(3);
      const remote = layers.find((l) => l.key.includes(":remote:"));
      const floor = style.indexOf(remote?.key ?? BAND_MARKERS.land);
      for (const { key } of clips)
        expect(style.indexOf(key), step).toBeGreaterThan(floor);
    }
  });

  // Mutation: send a below clip to `savedAbove` (or the reverse), include the
  // remote (no placement), or leave an older clip out of the
  // chain, and a clip sits on the wrong side of the remote.
  it("gives a below clip savedBelow, an above clip savedAbove, and the rest the land band", () => {
    const raster = (key: string, placement?: "below" | "above") => ({
      status: "ok",
      key,
      sourceType: "raster",
      placement,
    });
    expect(
      savedClipBeforeIds(
        [
          raster("old", "below"),
          raster("new", "below"),
          raster("remote"),
          raster("fb", "above"),
          { ...raster("vec", "above"), sourceType: "vector" },
          { status: "unavailable", key: "gone", placement: "below" as const },
        ],
        (key) => `L-${key}`,
      ),
    ).toEqual({
      "L-old": "L-new",
      "L-new": BAND_MARKERS.savedBelow,
      "L-fb": BAND_MARKERS.savedAbove,
    });
  });

  // Mutation: mount a raster basemap layer with a plain `BAND_MARKERS.land` in
  // the map or either picker, feed `clipsOf` the shown basemap instead of the
  // pick, give the sheet its own idea of which basemaps hold clips, drop a
  // layer's zoom limit, or swap `savedFirst` between the map and the preview.
  it("is wired from the resolver's placement into named bands", () => {
    const read = (file: string) => readFileSync(join(SRC, file), "utf8");
    const screen = read("map/MapScreen.tsx");
    for (const file of [
      "map/MapScreen.tsx",
      "map/PickAreaScreen.tsx",
      "map/PickPointScreen.tsx",
    ]) {
      expect(read(file)).toMatch(/savedClipBeforeIds\(\s*basemapResolved/);
      expect(read(file)).toContain("minzoom={resolved.layerMinZoom ?? 0}");
      expect(read(file)).toContain(
        "maxzoom={resolved.layerMaxZoom ?? MAX_LAYER_ZOOM}",
      );
      expect(read(file)).toMatch(/nswFromSave[^}]*\n\s+vectorFromSave,/);
    }
    // The map draws saved terrain first; the save screen previews the CDN's.
    expect(screen).toContain("savedFirst: true,");
    expect(read("map/RegionDownloadScreen.tsx")).toContain(
      "savedFirst: false,",
    );
    expect(screen).toContain("clipsOf: renderedPickId");
    expect(screen).toContain("useDeferredValue(basemapId)");
    expect(screen).toMatch(/shownBasemap\(\s*basemapId,\s*downBasemaps,/);
    const sheet = read("map/MapLayersSheet.tsx");
    expect(sheet).toContain("basemapRowState({");
    // The sheet names the basemap the screen draws, never its own working out.
    expect(screen).toContain("shownBasemapId={shownBasemapId}");
    expect(sheet).not.toContain("basemapToShow");
    // What the screen calls saved leaves out the NSW saves the drawn file does
    // not hold.
    expect(screen).toMatch(/basemapsCoveringViewport\(\s*drawnArtifacts,/);
    expect(screen).toMatch(/staleNswInView\(drawnArtifacts,/);
  });
});
