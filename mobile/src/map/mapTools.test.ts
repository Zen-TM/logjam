import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { mapTools } from "@logjam/shared";

// Logjam GPS's tray is the shared declaration, drawn with its words.
// Mutation: hand-write the tool list or a label in `MapToolGroup.tsx`, or draw
// the glyph alone (drop the `tool.label` Text), and this goes red.
describe("MapToolGroup", () => {
  const source = readFileSync(
    new URL("./MapToolGroup.tsx", import.meta.url),
    "utf8",
  );
  it("holds exactly the tools MAP_TOOLS gives Logjam GPS", () => {
    expect(source).toContain('export const TOOLS = mapTools("gps");');
  });
  it("shows each tool's label, not a glyph alone", () => {
    expect(source).toContain("{tool.label}");
  });
  // Mutation: draw a second line under the label.
  it("shows no description line under a tool", () => {
    expect(source).not.toMatch(/\bdescription\b\s*[:=}]|\.description\b/);
  });
  it("moves with native-driver timings that reduced motion zeroes", () => {
    expect(source).toContain("useNativeDriver: true");
    // Mutation: drop `reduceMotion` from the duration OR from the delay (the
    // stagger then still waits). Only an early open, before
    // `useReduceMotion` has read the setting, can still animate.
    expect(source).toMatch(/duration: reduceMotion \? 0 :/);
    expect(source).toMatch(/delay: reduceMotion \|\|/);
  });
});

// Mutation: drop `onTouchStart={handleRootTouchStart}`, the focus effect, or
// the `ignoreMapPress` line in one of the press handlers; or put a backdrop back
// over the map (a pan with the tray open is then swallowed whole). The decision
// itself is `toolsTouch.test.ts`.
describe("MapScreen's tools tray and a touch outside it", () => {
  const source = readFileSync(
    new URL("./MapScreen.tsx", import.meta.url),
    "utf8",
  );
  it("closes on a touch start, and shuts when the map loses focus", () => {
    expect(source).toContain("onTouchStart={handleRootTouchStart}");
    expect(source).toContain("<View onTouchStart={markToolsTouch}>");
    expect(source).toContain("onTouchStart={markToolsTouch}");
    expect(source).toContain(
      "useFocusEffect(useCallback(() => () => setToolsOpen(false), []));",
    );
  });
  it("ignores the press and long-press that started with the tray open", () => {
    const handlers = [
      "const handleMapPress = useCallback(",
      "const handleMapLongPress = useCallback(",
      "const handlePlacePress = useCallback(",
      "const handleGaugePress = useCallback(",
      "const handleImportPress = useCallback(",
      "const pressRoute = useCallback(",
    ];
    for (const handler of handlers) {
      const at = source.indexOf(handler);
      expect(at, handler).toBeGreaterThan(-1);
      expect(source.slice(at, at + 400), handler).toContain(
        "if (ignoreMapPress.current) return;",
      );
    }
  });
  it("has no backdrop over the map", () => {
    expect(source).not.toContain("StyleSheet.absoluteFill");
  });
});

// The open tray's lower pills reach the instruments' corner on every phone.
// Mutation: drop `toolsOpen && styles.instrumentsHidden` from the instruments
// View (the pills then cover the speed and elevation chip), or `!toolsOpen`
// from the map's `compass` prop (the needle is left alone under the tray).
describe("the instruments under an open tools tray", () => {
  it("hide while it is open", () => {
    const source = readFileSync(
      new URL("./MapScreen.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(
      /styles\.instruments,\s*instrumentsEdge,\s*toolsOpen && styles\.instrumentsHidden,/,
    );
    expect(source).toContain("instrumentsHidden: { opacity: 0 }");
    expect(source).toContain(
      'compass={followMode !== "course-up" && !toolsOpen}',
    );
  });
});

// Saving an offline map is a tool of the tray, not a tab of the layers sheet.
// Mutation: call `onSaveMapsOffline` from a layers-sheet row again, drop the
// `saveMap` branch of `handlePickTool`, or drop `unavailable` from the tray's
// press (an offline tap then opens a download that cannot start).
describe("Save an offline map", () => {
  const read = (name: string) =>
    readFileSync(new URL(name, import.meta.url), "utf8");
  const screen = read("./MapScreen.tsx");
  const tray = read("./MapToolGroup.tsx");
  const sheet = read("./MapLayersSheet.tsx");

  it("is a tool that opens the download screen on the map in view", () => {
    expect(mapTools("gps").map((tool) => tool.id)).toContain("saveMap");
    const at = screen.indexOf('if (tool === "saveMap") {');
    expect(at).toBeGreaterThan(-1);
    const branch = screen.slice(at, at + 400);
    expect(branch).toContain("onSaveMapsOffline?.({");
    expect(branch).toContain("center: [camera.longitude, camera.latitude]");
    expect(branch).toContain("zoom: camera.zoom");
  });
  it("dims offline, and a press says why instead of picking it", () => {
    expect(screen).toContain(
      'saveMap: unavailableReasonText("needs-connection")',
    );
    expect(screen).toContain('unavailableReasonText("needs-connection")');
    expect(screen).toContain("unavailable={toolsUnavailable}");
    expect(tray).toMatch(
      /reason != null\s*\? showDisabledReason\(reason\)\s*: onPickTool\(tool\.id\)/,
    );
  });
  it("leaves the layers sheet with four tabs and no offline tab", () => {
    expect(sheet).not.toContain("OfflineTab");
    expect(sheet).not.toContain("onSaveArea");
  });
  // Mutation: draw a bare "Offline" Notice again.
  it("has no bare Offline notice: being offline is not a warning", () => {
    expect(screen).not.toContain("t`Offline`");
    expect(screen).toContain("t`No saved map here.`");
  });
});
