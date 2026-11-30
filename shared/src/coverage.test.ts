import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { MAP_INK } from "./designTokens.js";
import {
  OVERLAY_LEGENDS,
  overlayAwaitsChoice,
  overlayChoiceLabel,
} from "./overlayLegends.js";
import {
  COVERAGE_HATCH_IMAGE,
  COVERAGE_HATCH_URIS,
  coverageNameOf,
  coverageOpacity,
  drawsCoverage,
  carriersOf,
  coverageCarrierHere,
  coverageFilter,
  normalizeCarrier,
} from "./coverage.js";
import { NSW_REGION } from "./regions.js";
import { SIM_NZ, SIM_REGIONS, SIM_UTAH } from "./simRegions.js";

const NSW_COVERAGE = NSW_REGION.terrain.coverage;
const CARRIERS = NSW_COVERAGE.carriers;

const here = dirname(fileURLToPath(import.meta.url));

/** The 8-bit RGBA, filter-0 PNG the generator writes, as rows of pixels. */
function decode(uri: string) {
  const png = Buffer.from(uri.split(",")[1]!, "base64");
  let at = 8;
  let width = 0;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.subarray(at + 4, at + 8).toString("ascii");
    if (type === "IHDR") width = png.readUInt32BE(at + 8);
    if (type === "IDAT") idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const px = (x: number, y: number) => {
    const o = y * (width * 4 + 1) + 1 + x * 4;
    return [raw[o]!, raw[o + 1]!, raw[o + 2]!, raw[o + 3]!];
  };
  return { width, px };
}

const at = (level: string) => ({
  properties: { [NSW_COVERAGE.levelProperty]: level },
});

/** A square ring [lng, lat] from (x0, y0) to (x1, y1). */
const square = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const TAP = [150.5, -33.5] as const;

describe("the Coverage hatches", () => {
  // Mutation: edit coverageHatchImages.ts by hand, or change the generator
  // without rerunning it, and the committed hatch drifts from its source.
  it("are exactly what the generator produces", () => {
    const file = join(here, "coverageHatchImages.ts");
    // `--stdout`: compared, never rewritten, so a drifted file stays drifted
    // for the next run to report too.
    const generated = execFileSync(
      "node",
      [join(here, "../scripts/generate-coverage-hatch-images.mjs"), "--stdout"],
      { encoding: "utf8" },
    );
    expect(generated).toBe(readFileSync(file, "utf8"));
  });

  // Mutation: change the generator's inks alone, and the hatch stops being a
  // dark core edged in light, which reads on light ground and on imagery.
  it("draw a casing-coloured core edged in the map's label colour", () => {
    const rgb = (hex: string) =>
      [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (const uri of Object.values(COVERAGE_HATCH_URIS)) {
      const { px } = decode(uri);
      expect(px(0, 0).slice(0, 3)).toEqual(rgb(MAP_INK.casing)); // on a line
      expect(px(3, 0).slice(0, 3)).toEqual(rgb(MAP_INK.label)); // beside it
    }
  });

  // Mutation: let a line run off one edge and not come in at the opposite one
  // (a spacing that doesn't divide the tile), and the map draws a grid.
  it("tile without a seam", () => {
    for (const uri of Object.values(COVERAGE_HATCH_URIS)) {
      const { width, px } = decode(uri);
      for (let i = 0; i < width; i++) {
        expect(px(0, i)).toEqual(px(width - 1, (i + 1) % width));
        expect(px(i, 0)).toEqual(px((i + 1) % width, width - 1));
      }
    }
  });
});

describe("the Coverage layer's paint", () => {
  // Mutation: hatch the "outdoor" level, and the whole state is hatched where
  // a phone works; leave "external" clear, and an antenna's reach reads as
  // reception for a phone in the hand.
  it("hatches every level but a handset's and leaves that clear", () => {
    expect(coverageOpacity(NSW_COVERAGE)).toEqual([
      "match",
      ["get", "level"],
      "outdoor",
      0,
      1,
    ]);
  });
});

describe("drawsCoverage", () => {
  // Mutation: ignore the carrier, and a stored "on" from before the pick
  // draws a layer with no network to filter to.
  it("draws only when on and a carrier is picked", () => {
    expect(drawsCoverage(true, "tpg")).toBe(true);
    expect(drawsCoverage(true, null)).toBe(false);
    expect(drawsCoverage(false, "tpg")).toBe(false);
  });
});

describe("coverageNameOf", () => {
  // Mutation: name "external" as reception, or take the first feature found,
  // and a tap on a hatched spot says there is reception.
  it("names the carrier, and reception only where every level found has it", () => {
    expect(coverageNameOf(NSW_COVERAGE, [at("outdoor")], "telstra", TAP)).toBe(
      "Telstra: mobile reception",
    );
    expect(coverageNameOf(NSW_COVERAGE, [at("external")], "tpg", TAP)).toBe(
      "TPG: no mobile reception",
    );
    expect(
      coverageNameOf(NSW_COVERAGE, [at("outdoor"), at("none")], "optus", TAP),
    ).toBe("Optus: no mobile reception");
  });

  // Mutation: drop the polygonHolds filter, and a tap in a clear patch that
  // is a hole in an "external" area answers "no mobile reception": MapLibre
  // Native returns the holed polygon too (the S9 at -33.38428, 150.31676).
  it("counts only polygons that hold the tap, holes excluded", () => {
    const holed = {
      ...at("external"),
      geometry: {
        type: "Polygon",
        coordinates: [
          square(150, -34, 151, -33),
          square(150.4, -33.6, 150.6, -33.4),
        ],
      },
    };
    // Two polygons, the second far off: a tap there is in the patch alone.
    const patch = {
      ...at("outdoor"),
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [square(150.4, -33.6, 150.6, -33.4)],
          [square(152, -35, 152.1, -34.9)],
        ],
      },
    };
    expect(coverageNameOf(NSW_COVERAGE, [holed, patch], "telstra", TAP)).toBe(
      "Telstra: mobile reception",
    );
    // Outside the hole the area holds the tap, and the patch doesn't.
    expect(
      coverageNameOf(NSW_COVERAGE, [holed, patch], "telstra", [150.2, -33.2]),
    ).toBe("Telstra: no mobile reception");
    // Mutation: ask every polygon of a MultiPolygon to hold the tap, and a
    // tap on the patch's second polygon answers nothing.
    expect(
      coverageNameOf(NSW_COVERAGE, [holed, patch], "telstra", [152.05, -34.95]),
    ).toBe("Telstra: mobile reception");
  });

  // Mutation: fall back to every feature found when none holds the tap, or
  // take a MultiPolygon as holding whatever it is asked, and a tap on water
  // inside the land (a hole nothing fills) answers "no mobile reception".
  it("says nothing for a tap in a hole nothing fills", () => {
    const lake = {
      ...at("external"),
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [square(150, -34, 151, -33), square(150.4, -33.6, 150.6, -33.4)],
        ],
      },
    };
    expect(coverageNameOf(NSW_COVERAGE, [lake], "telstra", TAP)).toBeNull();
  });

  // Mutation: answer with a level for nothing found, and a tap at sea says
  // there is reception.
  it("says nothing where nothing was found", () => {
    expect(coverageNameOf(NSW_COVERAGE, [], "telstra", TAP)).toBeNull();
    expect(
      coverageNameOf(NSW_COVERAGE, [at("unknown")], "telstra", TAP),
    ).toBeNull();
  });
});

describe("coverageCarrierHere", () => {
  // Mutation: return the stored carrier whatever the region lists, and the
  // Coverage row names a network the region in view has no data for.
  it("keeps a stored carrier only where the region lists it", () => {
    expect(coverageCarrierHere(NSW_REGION, "optus")).toBe("optus");
    expect(coverageCarrierHere(SIM_NZ, "optus")).toBeNull();
    expect(coverageCarrierHere(SIM_NZ, "simtwo")).toBe("simtwo");
    expect(coverageCarrierHere(SIM_UTAH, "simtwo")).toBeNull();
    expect(coverageCarrierHere(null, "optus")).toBeNull();
    expect(coverageCarrierHere(NSW_REGION, null)).toBeNull();
  });
});

describe("normalizeCarrier", () => {
  // Mutation: fall back to a carrier, and the overlay draws a network the
  // user never picked; return the stored value unchecked, and a corrupt one
  // filters the layer down to nothing.
  it("keeps a known carrier and nothing else", () => {
    expect(normalizeCarrier("tpg", CARRIERS)).toBe("tpg");
    expect(normalizeCarrier("vodafone", CARRIERS)).toBeNull();
    expect(normalizeCarrier(null, CARRIERS)).toBeNull();
  });

  // Mutation: check a stored pick against NSW's list alone, and a carrier a
  // second region lists is dropped, or take every region's out of `carriersOf`
  // and a corrupt value passes.
  it("checks a pick against the carriers of the regions it is given", () => {
    expect(carriersOf().map((c) => c.id)).toEqual(CARRIERS.map((c) => c.id));
    const all = carriersOf([NSW_REGION, ...SIM_REGIONS]);
    expect(all.map((c) => c.id)).toEqual([
      "telstra",
      "optus",
      "tpg",
      "simone",
      "simtwo",
    ]);
    expect(normalizeCarrier("simtwo", all)).toBe("simtwo");
    expect(normalizeCarrier("simtwo", CARRIERS)).toBeNull();
    expect(carriersOf([SIM_UTAH])).toEqual([]);
  });
});

describe("the Coverage legend", () => {
  const legend = OVERLAY_LEGENDS.coverage;

  // Mutation: list a row without the hatch, or a second state, and the
  // legend shows something the map never draws.
  it("keys the hatch the map draws, over the light land it is drawn on", () => {
    expect(legend.rows).toEqual([
      {
        label: "No mobile reception",
        colour: MAP_INK.label,
        pattern: COVERAGE_HATCH_URIS[COVERAGE_HATCH_IMAGE],
      },
    ]);
  });

  // Mutation: drop a carrier from the choice, and its users can't pick it;
  // name the row's subtitle from anything else, and it can name another.
  it("offers every carrier and names the chosen one", () => {
    expect(legend.choice?.options.map((o) => o.value)).toEqual(
      CARRIERS.map((c) => c.id),
    );
    expect(overlayChoiceLabel(legend, "tpg")).toBe("TPG");
    expect(overlayChoiceLabel(OVERLAY_LEGENDS.land, "tpg")).toBeUndefined();
  });

  // Mutation: answer true for a picked carrier, or false for none, and a
  // client draws the switch with no network to draw, or hides it after the
  // pick; answer true for an overlay with no choice, and Land loses its switch.
  it("asks for the carrier, in place of the switch, until one is picked", () => {
    expect(overlayAwaitsChoice(legend, null)).toBe(true);
    expect(overlayAwaitsChoice(legend, "tpg")).toBe(false);
    expect(overlayAwaitsChoice(OVERLAY_LEGENDS.land, null)).toBe(false);
    expect(legend.choice?.choose).toBe("Choose your carrier");
  });
});

describe("a region's own coverage vocabulary", () => {
  const nz = SIM_NZ.terrain.coverage!;

  // Mutation: read NSW's property names or carriers in the filter, the
  // opacity or the name, and a second region's hatch draws nothing or names
  // a carrier it doesn't have.
  it("draws and names from the archive it is given", () => {
    expect(coverageFilter(nz, "simone")).toEqual([
      "==",
      ["get", "network"],
      "simone",
    ]);
    expect(coverageOpacity(nz)).toEqual([
      "match",
      ["get", "reception"],
      "outdoor",
      0,
      1,
    ]);
    const none = { properties: { reception: "none" } };
    expect(coverageNameOf(nz, [none], "simtwo", TAP)).toBe(
      "Simulated Two: no mobile reception",
    );
    expect(coverageNameOf(NSW_COVERAGE, [none], "simtwo", TAP)).toBeNull();
  });
});
