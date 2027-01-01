// The snap wiring in Logjam GPS's screens, read as text: neither has a render
// test, and each line holds a fix the pure tests (snapToPath.test.ts,
// mapMeasure.test.ts) can't see dropped.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

describe("the draw tool's snap wiring", () => {
  // Mutation: put `MAP_MEASURE.copy.snap` back on the button, and a returning
  // user sees no sign the remembered choice survived.
  it("names the remembered snap choice on the folded picker's button", () => {
    expect(read("DraftToolPanel.tsx")).toMatch(
      /label=\{mapSnapButtonLabel\(snapMode\)\}/,
    );
  });

  // Mutation: drop `setSnapOpen(false)` from the picker's onChange, and the
  // chip row stays open over the map after the choice is made.
  it("folds the picker once a mode is picked", () => {
    expect(read("DraftToolPanel.tsx")).toMatch(
      /onSnapModeChange\(mode\);[\s\S]{0,120}setSnapOpen\(false\);/,
    );
  });

  // Mutation: strip the run's ends again (`slice(1, -1)`) or skip a short run
  // in `snapBetween`: the run's ends are where the taps meet the way, so
  // stripping them leaves a straight way undrawn and a bend cut diagonally.
  it("applies the snapped run whole", () => {
    const source = read("MapScreen.tsx");
    expect(source).toMatch(
      /if \(snapped\) handle\.applySnap\(from, to, snapped\);/,
    );
    expect(source).not.toMatch(/snapped\.slice\(/);
  });

  // Mutation: pass a fixed distance (`snapSegment(lines, from, to, 120)`), and
  // the reach stops following the zoom the tap was made at.
  it("snaps within the reach at the map's zoom", () => {
    const source = read("MapScreen.tsx");
    expect(source).toMatch(/snapReachM\(to\[1\], zoomRef\.current\)/);
    expect(source).toMatch(/snapSegment\(lines, from, to, reachM\)/);
  });
});

describe("picking a point beside your own location", () => {
  // Mutation: use the finger's own position in any one of these, and that way
  // of picking a point misses the marker it was aimed at.
  it("snaps every way of picking a point to the marker", () => {
    const map = read("MapScreen.tsx");
    expect(map).toContain(
      "const tapped = snapToOwnFix([longitude, latitude]);",
    );
    expect(map).toContain(
      "insertAnchorAt(near.index, snapToOwnFix([lon, lat]))",
    );
    const hold = map.slice(map.indexOf("const handleMapLongPress"));
    expect(hold.slice(0, hold.indexOf("switch (longPressAction)"))).toContain(
      "snapToOwnFix([lon, lat])",
    );
    expect(read("PickPointScreen.tsx")).toMatch(
      /snapToFix\(\s*ownCoord,\s*event\.nativeEvent\.lngLat,/,
    );
  });
});
