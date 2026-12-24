import { describe, expect, it } from "vitest";

import { BASEMAP_CATALOG } from "./geoPdfBaseLayers.js";
import {
  contourLabelField,
  contourLabelHalo,
  contourMajorFilter,
  contourMinorFilter,
  contourSpecOf,
  drawsNswContours,
  isMajorContour,
  drawsNswHillshade,
  takesContours,
  takesHillshade,
  nswContourStyle,
} from "./contourRules.js";
import { VECTOR_STYLE_DEFAULTS } from "./topoSettings.js";
import { NSW_REGION, WORLD } from "./regions.js";
import { SIM_UTAH } from "./simRegions.js";

describe("drawsNswContours", () => {
  it("draws over the vector basemap and imagery while the switch is on", () => {
    expect(drawsNswContours("protomaps", true)).toBe(true);
    expect(drawsNswContours("six-imagery", true)).toBe(true);
  });

  // Mutation: drop `on` from the vector arm, and the switch cannot hide them.
  it("draws nowhere while the switch is off", () => {
    expect(drawsNswContours("protomaps", false)).toBe(false);
    expect(drawsNswContours("six-imagery", false)).toBe(false);
  });

  // Mutation: drop the `printsContours` test, and the sheets that print their
  // own contours get a second set on top.
  it("never draws over a basemap that prints its own", () => {
    const printing = BASEMAP_CATALOG.filter((entry) => entry.printsContours);
    expect(printing.map((entry) => entry.id)).toEqual([
      "osm-topo",
      "osm-cycle",
      "six-topo",
      "six-base",
      "nsw-base",
    ]);
    for (const { id } of printing) {
      expect(drawsNswContours(id, true)).toBe(false);
      expect(takesContours(id)).toBe(false);
    }
  });

  // Mutation: let an unknown id through, and a basemap the catalogue does not
  // hold is drawn under contours nobody checked fit it.
  it("takes none for an id the catalogue does not hold", () => {
    expect(takesContours("no-such-basemap")).toBe(false);
  });

  it("credits the contours, not the elevation", () => {
    expect(NSW_REGION.terrain.contours.credit).toMatch(
      /^Contours: derived from the NSW 5 m/,
    );
  });
});

describe("drawsNswHillshade", () => {
  // Mutation: drop the `photo` test, and the shading doubles the photographs'.
  it("draws over every basemap but photographs while the switch is on", () => {
    for (const { id } of BASEMAP_CATALOG)
      expect(drawsNswHillshade(id, true)).toBe(id !== "six-imagery");
    expect(takesHillshade("six-imagery")).toBe(false);
    expect(takesHillshade("protomaps")).toBe(true);
  });

  it("draws nowhere while the switch is off", () => {
    expect(drawsNswHillshade("protomaps", false)).toBe(false);
  });
});

describe("nswContourStyle", () => {
  it("is the default topo look on the vector basemap", () => {
    expect(nswContourStyle("protomaps")).toBe(VECTOR_STYLE_DEFAULTS);
  });

  // Mutation: return the same style over imagery, and the brown lines and
  // their white-haloed labels are lost on dark ground.
  it("draws light lines, with a dark label halo, over imagery", () => {
    const style = nswContourStyle("six-imagery");
    expect(style.contours.majorColour).toMatch(/^#ffffff/);
    expect(style.contours.majorWidthM).toBe(
      VECTOR_STYLE_DEFAULTS.contours.majorWidthM,
    );
    expect(contourLabelHalo(style.contours.majorColour)).toMatch(
      /^rgba\(0, 0, 0/,
    );
    expect(
      contourLabelHalo(VECTOR_STYLE_DEFAULTS.contours.majorColour),
    ).toMatch(/^rgba\(255, 255, 255/);
  });
});

describe("a region's contour lines", () => {
  const nsw = NSW_REGION.contourSpec;
  const utah = SIM_UTAH.contourSpec;

  // Mutation: `contourSpecOf` returns NSW's spec whatever the region: a foot
  // region's lines are filtered on metre multiples.
  it("reads the spec of the region it is given, and the worldwide one's with none", () => {
    expect(contourSpecOf(NSW_REGION)).toBe(nsw);
    expect(contourSpecOf(SIM_UTAH)).toBe(utah);
    expect(contourSpecOf(null)).toBe(WORLD.contourSpec);
  });

  // Mutation: write 50 into `modMajor` again: Utah's lines are majors on
  // multiples of 50 ft, not the 200 its spec declares.
  it("filters major and minor lines by the spec's majorEvery", () => {
    const mod = (n: number) => ["%", ["to-number", ["get", "elev"]], n];
    expect(contourMajorFilter(nsw)).toEqual(["==", mod(50), 0]);
    expect(contourMinorFilter(nsw)).toEqual(["!=", mod(50), 0]);
    expect(contourMajorFilter(utah)).toEqual(["==", mod(200), 0]);
    expect(contourMinorFilter(utah)).toEqual(["!=", mod(200), 0]);
  });

  // Mutation: write "m" after the height again: a foot region's labels read
  // "1000m" on a line at 1000 ft.
  it("writes the label in the spec's unit", () => {
    expect(contourLabelField(nsw)).toEqual([
      "concat",
      ["to-string", ["get", "elev"]],
      "m",
    ]);
    expect(contourLabelField(utah)).toEqual([
      "concat",
      ["to-string", ["get", "elev"]],
      "ft",
    ]);
  });

  // The two shapes the filter helpers emit, evaluated the way MapLibre does:
  // `["==" | "!=", ["%", ["to-number", ["get", "elev"]], n], 0]`.
  const passes = (filter: unknown[], elev: number): boolean => {
    const [op, mod, zero] = filter as [string, unknown[], number];
    const [percent, toNumber, n] = mod as [string, unknown[], number];
    const [convert, get] = toNumber as [string, unknown[]];
    expect([percent, convert, get, zero]).toEqual([
      "%",
      "to-number",
      ["get", "elev"],
      0,
    ]);
    return op === "==" ? elev % n === zero : elev % n !== zero;
  };

  // Mutation: test `elev % 50` in `isMajorContour`: a 1000 ft line in Utah is
  // major, a 1050 ft one is not (50 ft is no multiple of 200). Or test
  // `elev % interval`: Utah's 40 ft line is major in the print while the map's
  // filter leaves it minor. Or add `&& elev > 0` to `isMajorContour`: the print
  // leaves 0 and -50 minor while the map's filter draws them major.
  it("picks a drawn print's major lines the way the map's filter does", () => {
    expect(isMajorContour(1000, utah)).toBe(true);
    expect(isMajorContour(1050, utah)).toBe(false);
    expect(isMajorContour(1050, nsw)).toBe(true);
    expect(isMajorContour(1040, nsw)).toBe(false);
    let compared = 0;
    for (const spec of [nsw, utah]) {
      for (const elev of [-50, 0, 40, 50, 200, 1000, 1050]) {
        const major = isMajorContour(elev, spec);
        expect(passes(contourMajorFilter(spec), elev), `${elev}`).toBe(major);
        expect(passes(contourMinorFilter(spec), elev), `${elev}`).toBe(!major);
        compared += 1;
      }
    }
    expect(compared).toBe(14);
  });
});
