import { afterEach, describe, expect, it } from "vitest";
import { setDisplayUnits, type GeoPdfConfig } from "@logjam/shared";
import { SIM_REGIONS } from "@logjam/shared/dist/simRegions.js";
import type { Ctx } from "./common";
import {
  drawCompass,
  drawGridLabel,
  drawGridLines,
  drawPlaceMarkers,
  drawScaleBar,
} from "./elements";

type Op = {
  op: "line" | "stroke" | "fill";
  text: string;
  x: number;
  y: number;
  colour: string;
  width: number;
  /** A line's points, in canvas pixels. */
  points: [number, number][];
};

// Records what is drawn, with the colour and width in force, and a restore
// that undoes what a save kept, as a canvas does.
function recorder() {
  const ops: Op[] = [];
  const saved: { strokeStyle: string; lineWidth: number }[] = [];
  let path: [number, number][] = [];
  const ctx = {
    font: "",
    strokeStyle: "black",
    fillStyle: "black",
    lineWidth: 1,
    lineJoin: "miter",
    save() {
      saved.push({ strokeStyle: this.strokeStyle, lineWidth: this.lineWidth });
    },
    restore() {
      Object.assign(this, saved.pop());
    },
    measureText: (text: string) => ({ width: text.length * 5 }),
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push([x, y]);
    },
    lineTo(x: number, y: number) {
      path.push([x, y]);
    },
    stroke() {
      ops.push({
        op: "line",
        text: "",
        x: 0,
        y: 0,
        colour: this.strokeStyle,
        width: this.lineWidth,
        points: path,
      });
    },
    strokeText(text: string, x: number, y: number) {
      ops.push({
        op: "stroke",
        text,
        x,
        y,
        colour: this.strokeStyle,
        width: this.lineWidth,
        points: [],
      });
    },
    fillText(text: string, x: number, y: number) {
      ops.push({
        op: "fill",
        text,
        x,
        y,
        colour: this.fillStyle,
        width: 0,
        points: [],
      });
    },
  };
  return { ctx: ctx as unknown as Ctx, ops };
}

/** The labels drawn: each run of text between two grid lines. */
function labels(ops: Op[]): Op[][] {
  const runs: Op[][] = [];
  let open = false;
  for (const op of ops) {
    if (op.op === "line") open = false;
    else {
      if (!open) runs.push([]);
      runs[runs.length - 1]!.push(op);
      open = true;
    }
  }
  return runs;
}

// One label: every piece's halo goes down before any piece's fill (or a halo
// covers its neighbour), and each fill has its own white halo at its place.
// Mutations: halo only the first label; stroke and fill piece by piece; a
// halo of another colour or no width; a fill moved off its halo.
function expectHaloed(label: Op[]) {
  const strokes = label.filter((o) => o.op === "stroke");
  const fills = label.filter((o) => o.op === "fill");
  expect(fills.length).toBeGreaterThan(0);
  expect(strokes).toHaveLength(fills.length);
  const lastStroke = label.map((o) => o.op).lastIndexOf("stroke");
  const firstFill = label.findIndex((o) => o.op === "fill");
  expect(lastStroke).toBeLessThan(firstFill);
  fills.forEach((fill, i) => {
    const halo = strokes[i]!;
    expect([halo.text, halo.x, halo.y]).toEqual([fill.text, fill.x, fill.y]);
    expect(halo.colour).toBe("white");
    expect(halo.width).toBeGreaterThan(0);
  });
}

const extent = { north: -33.6, south: -33.7, east: 150.4, west: 150.3 };
const config = (gridLines: "latlon" | "enNorthing") =>
  ({ extent, scale: 25000, elements: { gridLines } }) as GeoPdfConfig;

describe("grid labels", () => {
  for (const mode of ["latlon", "enNorthing"] as const) {
    it(`${mode}: each label has its own white halo, drawn before its fill`, () => {
      const { ctx, ops } = recorder();
      drawGridLines(ctx, config(mode), 1000, 1000, 150);
      const drawn = labels(ops);
      expect(drawn.length).toBeGreaterThan(2);
      drawn.forEach(expectHaloed);
    });
  }

  // A northern zone's northing is negative south of the equator, and a margin
  // prints no sign: the digits are those of the same line in the southern
  // zone, with its 10,000 km false northing. Mutation: revert to the
  // sign-keeping `%` and `Math.floor`, and -10 000 m draws "-1" then "-10";
  // restore `Math.abs` on the prefix and -10 km reads "1", as +100 km does.
  it.each([
    [-10000, ["99", "90"]],
    [-100000, ["99", "00"]],
    [-110000, ["98", "90"]],
  ])("draws %i m as unsigned digits", (metres, digits) => {
    const { ctx, ops } = recorder();
    drawGridLabel(ctx, metres, 10000, 5, 9, 10, 16);
    expect(ops.filter((o) => o.op === "fill").map((o) => o.text)).toEqual(
      digits,
    );
  });

  it("a label of several pieces strokes all of them before filling any", () => {
    for (const value of [312_000, 477_000]) {
      const { ctx, ops } = recorder();
      drawGridLabel(ctx, value, 1000, 5, 9, 10, 16);
      expect(ops).toHaveLength(6);
      expectHaloed(ops);
    }
  });
});

// A sheet's grid is one grid zone's, the one at its centre, whatever zones its
// corners fall in: read in two zones, the southwest and northeast corners
// differ by hundreds of kilometres (or a 10,000 km false northing) and no
// line falls between them.
// Mutation: read each corner with `toGridAt` (its own zone) and these draw no lines.
describe("a sheet across a grid zone edge", () => {
  const lines = (box: GeoPdfConfig["extent"]) => {
    const { ctx, ops } = recorder();
    drawGridLines(
      ctx,
      {
        extent: box,
        scale: 25000,
        elements: { gridLines: "enNorthing" },
      } as GeoPdfConfig,
      1000,
      1000,
      150,
    );
    return ops.filter((o) => o.op === "line").length;
  };

  it.each([
    [
      "MGA 55 and 56 at 150 E",
      { north: -33.6, south: -33.7, east: 150.05, west: 149.95 },
    ],
    [
      "UTM 32 and 33 at 12 E",
      { north: 46.05, south: 45.95, east: 12.05, west: 11.95 },
    ],
    [
      "the equator, a 10,000 km false northing on one side",
      { north: 0.05, south: -0.05, east: 12.1, west: 12.0 },
    ],
  ])("draws vertical and horizontal lines across %s", (_name, box) => {
    // About 9 km wide and 11 km tall at 1 km spacing.
    expect(lines(box)).toBeGreaterThan(15);
  });
});

// A sheet prints the grid of the ground it covers: NZTM over New Zealand's
// regions, the UTM zone elsewhere. Each label is the hundreds of kilometres,
// the two principal digits and "000" at this scale, as one string.
// Mutation: call `sheetGrid(config.extent)` in `drawGridLines` without its
// `regions`, and the NZ sheet prints UTM 59's numbers.
describe("a sheet's grid follows the ground it covers", () => {
  const printed = (box: GeoPdfConfig["extent"]) => {
    const { ctx, ops } = recorder();
    drawGridLines(
      ctx,
      {
        extent: box,
        scale: 25000,
        elements: { gridLines: "enNorthing" },
      } as GeoPdfConfig,
      1000,
      1000,
      150,
      SIM_REGIONS,
    );
    return labels(ops).map((run) =>
      run
        .filter((o) => o.op === "fill")
        .map((o) => o.text)
        .join(" "),
    );
  };
  const through = (first: number, last: number, pad = (n: number) => n) =>
    Array.from({ length: last - first + 1 }, (_, i) => pad(first + i));
  const label = (km: number) =>
    `${Math.floor(km / 100)} ${String(km % 100).padStart(2, "0")} 000`;

  it("prints NZTM's eastings and northings over New Zealand", () => {
    // Makarora in NZTM: the south-west corner is E 1 295 869, N 5 109 441 and
    // the north-east E 1 303 373, N 5 120 913, the two corners the lines run between.
    const box = { north: -44.005, south: -44.105, east: 169.3, west: 169.2 };
    expect(printed(box)).toEqual([
      ...through(1296, 1303).map(label),
      ...through(5110, 5120).map(label),
    ]);
  });

  // Mutation: hard-wire the zone in `sheetGrid` to `mgaZone(56)`, and Utah
  // prints MGA 56's numbers.
  it("prints UTM's over the northern hemisphere outside every region", () => {
    // Utah, UTM 13 north: E 230 197 to 239 393 and N 4 149 163 to 4 159 980.
    const box = { north: 37.55, south: 37.45, east: -107.95, west: -108.05 };
    expect(printed(box)).toEqual([
      ...through(231, 239).map(label),
      ...through(4150, 4159).map(label),
    ]);
  });
});

// The extent follows the map into another world copy, past 180°, while the
// grid answers in [-180, 180]: a line unwrapped against the extent's centre
// lands on the page, and one that is not lands millions of pixels off it.
// Mutation: return `point.lon` as it is from `sheetGrid`'s `fromGrid`, and the
// lines of a sheet either side of 180° leave the page.
describe("a sheet over the date line", () => {
  it.each([
    ["in the copy east of 180", 179.95, 180.05],
    ["in the copy west of -180", -180.05, -179.95],
  ])("draws its grid lines on the page %s", (_name, west, east) => {
    const { ctx, ops } = recorder();
    drawGridLines(
      ctx,
      {
        extent: { north: -15.95, south: -16.05, east, west },
        scale: 25000,
        elements: { gridLines: "enNorthing" },
      } as GeoPdfConfig,
      1000,
      1000,
      150,
    );
    const lines = ops.filter((o) => o.op === "line");
    // UTM 1 south: 11 lines each way at 1 km over 10 by 11 km. Grid north is
    // 3° off the page's, so lines run a little past its edge.
    expect(lines).toHaveLength(22);
    for (const [x, y] of lines.flatMap((l) => l.points)) {
      expect(x).toBeGreaterThan(-200);
      expect(x).toBeLessThan(1200);
      expect(y).toBeGreaterThan(-200);
      expect(y).toBeLessThan(1200);
    }
  });

  // Mutation: print `lon.toFixed(4)` as it was, and the far half reads
  // 180.0167° and -180.0333° instead of the longitudes the world uses.
  it.each([
    ["in the copy east of 180", 179.95, 180.05],
    ["in the copy west of -180", -180.05, -179.95],
  ])("labels its longitudes in [-180, 180] %s", (_name, west, east) => {
    const { ctx, ops } = recorder();
    drawGridLines(
      ctx,
      {
        extent: { north: -17, south: -17.1, east, west },
        scale: 25000,
        elements: { gridLines: "latlon" },
      } as GeoPdfConfig,
      1000,
      1000,
      150,
    );
    const lonLabels = ops
      .filter((o) => o.op === "fill" && o.y < 100)
      .map((o) => o.text);
    for (const label of lonLabels) {
      expect(Math.abs(parseFloat(label))).toBeLessThanOrEqual(180);
    }
    expect(lonLabels).toContain("180.0000°");
    expect(lonLabels.length).toBeGreaterThanOrEqual(3);
  });

  // Mutation: take the `lonNear` out of `latLonToCanvasPx`, and the marker on
  // the far half of the line lands a world off the sheet and is skipped.
  it.each([
    ["in the copy east of 180", 179.95, 180.05],
    ["in the copy west of -180", -180.05, -179.95],
  ])("draws a place on each side of the line %s", (_name, west, east) => {
    const { ctx } = recorder();
    const arcs: [number, number][] = [];
    Object.assign(ctx, {
      arc: (x: number, y: number) => arcs.push([x, y]),
    });
    const marker = (lon: number) => ({
      lat: -17.05,
      lon,
      name: "Made-up",
      color: "owned" as const,
    });
    drawPlaceMarkers(
      ctx,
      {
        extent: { north: -17, south: -17.1, east, west },
        scale: 100000,
        placeMarkers: [marker(179.98), marker(-179.98), marker(0)],
      } as GeoPdfConfig,
      1000,
      1000,
      150,
    );
    expect(arcs).toHaveLength(2);
    const xs = arcs.map(([x]) => x).sort((a, b) => a - b);
    // 0.1° wide: 0.02° from the line is 200 px either side of the middle.
    expect(xs[0]).toBeCloseTo(300, 0);
    expect(xs[1]).toBeCloseTo(700, 0);
  });
});

// The compass prints the sheet's grid convergence from the zone at its centre.
// A sheet near Sydney is 3 degrees west of MGA zone 56's meridian, so grid
// north is east of true: as before. In Utah (UTM 13) the same offset west of
// the meridian reads west, and south of the equator the sign flips back.
// Mutation: take the zone from the wrong grid (always NSW's) and the Utah and
// UTM 33 figures move; drop `regions` from the `sheetGrid` call in
// `drawCompass` and the Makarora figure reads 1.2° E.
describe("the compass's grid north", () => {
  const gn = (extent: GeoPdfConfig["extent"]) => {
    const { ctx, ops } = recorder();
    // The compass draws curves and shapes the recorder has no use for.
    const canvas = new Proxy(ctx as unknown as Record<string, unknown>, {
      get: (target, key) => (key in target ? target[key as string] : () => {}),
    }) as unknown as Ctx;
    drawCompass(canvas, { extent } as GeoPdfConfig, 0, 10, 150, SIM_REGIONS);
    const fills = ops.filter((o) => o.op === "fill").map((o) => o.text);
    // The readout's last row is "GN" and its figure.
    return fills[fills.length - 1];
  };

  it.each([
    [
      "near Sydney",
      { north: -33.6, south: -33.7, east: 150.1, west: 150.0 },
      "1.6° E",
    ],
    [
      "in Utah",
      { north: 37.55, south: 37.45, east: -107.95, west: -108.05 },
      "1.8° W",
    ],
    [
      "south of the equator in UTM 33",
      { north: -10.0, south: -10.1, east: 12.05, west: 11.95 },
      "0.5° E",
    ],
    [
      "near Makarora, in NZTM (UTM 59 would read 1.2° E)",
      { north: -44.005, south: -44.105, east: 169.3, west: 169.2 },
      "2.6° E",
    ],
  ])("prints the figure for a sheet %s", (_name, extent, text) => {
    expect(gn(extent)).toBe(text);
  });
});

afterEach(() => setDisplayUnits("metric"));

// The printed bar spans a round distance in the display units: the largest of
// its steps that fits a quarter of the sheet's width. This sheet is about
// 9.2 km wide, so a quarter is 2.3 km: the bar is 2 km, or 1 mi in imperial
// (the next step, 2 mi, is longer).
describe("the printed scale bar", () => {
  const bar = () => {
    const { ctx, ops } = recorder();
    drawScaleBar(ctx, config("latlon"), 1000, 900, 20, 10, 8, 150);
    return ops.filter((o) => o.op === "fill").map((o) => o.text);
  };

  // Mutation: drop 2000 from the `print` metric steps in units.ts, and this
  // reads "1 km".
  it("is 2 km on a sheet about 9 km wide, in metric", () => {
    expect(bar()).toEqual(["0", "2 km"]);
  });

  // Mutation: put the metric list back in `drawScaleBar`
  // (`const steps = [100, 250, 500, 1000, 2000, 5000, 10000]`).
  it("is 1 mi on the same sheet in imperial", () => {
    setDisplayUnits("imperial");
    expect(bar()).toEqual(["0", "1 mi"]);
  });
});
