// @vitest-environment node
import {
  NSW_REGION,
  SIM_NZ,
  type SharpenedArea,
  type TerrainLayerKey,
  type TopoLayerName,
} from "@logjam/shared";
import { describe, expect, it } from "vitest";
import { upperBoundTerrainLines } from "./credits";
import {
  attributionLines,
  attributionRows,
  type AttributionInput,
} from "./draw/elements";
import { terrainCreditLines } from "./terrain";

const HEIGHTS = NSW_REGION.terrain.heights.credit;
const LAYERS: TerrainLayerKey[] = ["hillshade", "slope", "contours"];
const area = (id: string, credit: string): SharpenedArea => ({
  id,
  zmax: 16,
  tiles15: [0, 0, 1, 1],
  coverage: [0, 0, 0, 0],
  contours: true,
  credit,
  createdAt: "2026-10-24T00:00:00.000Z",
});
// Long enough to wrap, made up.
const AREAS = [
  area(
    "a",
    "Elevation: derived from a made-up survey of the first area. CC BY 3.0 AU, with a long licence sentence besides.",
  ),
  area(
    "b",
    "Elevation: derived from a made-up survey of the second area. CC BY 4.0, also long enough to wrap onto lines.",
  ),
];
const ctx = {
  font: "",
  measureText: (text: string) => ({ width: text.length * 6 }),
} as unknown as OffscreenCanvasRenderingContext2D;

const subsets = <T>(items: readonly T[]): T[][] =>
  items.reduce<T[][]>(
    (all, item) => [...all, ...all.map((s) => [...s, item])],
    [[]],
  );

const input = (
  terrainLines: string[],
  overlays: TopoLayerName[],
): AttributionInput => ({
  baseLayer: "six-topo",
  renderedOverlays: overlays,
  terrainLines,
  landCredit: null,
  extractedAt: new Date("2026-10-24T00:00:00Z"),
});
const WIDTH = 1500;
const DPI = 300;
const top = (lines: string[]) =>
  attributionRows(lines.length, 2000, 60, DPI).top;

describe("the base map's credit", () => {
  // Mutation: read the credit from GEOPDF_BASE_LAYER_CONFIG, which holds raster
  // bases only, and a print of OSM Vector loses the ODbL credit.
  it("is printed for the vector base", () => {
    const lines = attributionLines(ctx, WIDTH, DPI, {
      ...input([], []),
      baseLayer: "protomaps",
    });
    expect(lines.join(" ")).toContain("OpenStreetMap contributors");
  });
});

describe("the credit block's upper bound", () => {
  // Mutation: build the bound without the areas (drop `upperAreas` in
  // upperBoundTerrainLines), and a page where areas credit a layer prints
  // lines the bound never counted, so a strip under them draws before the
  // last tile has settled.
  it("is never below the block of what really drew", () => {
    let compared = 0;
    for (const requested of subsets(LAYERS)) {
      const upper = attributionLines(
        ctx,
        WIDTH,
        DPI,
        input(upperBoundTerrainLines(new Set(requested), AREAS, HEIGHTS), [
          "vegetation",
        ]),
      );
      for (const drawn of subsets(requested)) {
        for (const onPage of subsets(AREAS)) {
          // Each area on the page supplied some subset of what was requested.
          for (const supplied of subsets(requested)) {
            const areas = new Map(
              onPage.map((a) => [a, new Set(supplied)] as const),
            );
            for (const overlays of [[], ["vegetation"]] as TopoLayerName[][]) {
              const real = attributionLines(
                ctx,
                WIDTH,
                DPI,
                input(
                  terrainCreditLines(new Set(drawn), areas, HEIGHTS),
                  overlays,
                ),
              );
              expect(real.length).toBeLessThanOrEqual(upper.length);
              // A smaller block starts lower on the map (a larger y).
              expect(top(real)).toBeGreaterThanOrEqual(top(upper));
              compared++;
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  // Mutation: drop `worldCredit` from the `terrainCreditLines` call in
  // `upperBoundTerrainLines`, and a page over a region whose archives hold the
  // world's heights prints the world's line, which the bound never counted, so
  // a strip under the block draws before the last tile has settled.
  it("is never below the block of what really drew, with the world's credit beside the region's", () => {
    const WORLD_CREDIT =
      "Elevation: the world's heights, a made-up model with a long licence sentence that wraps onto lines of its own.";
    let compared = 0;
    let longer = 0;
    for (const requested of subsets(LAYERS)) {
      const upper = attributionLines(
        ctx,
        WIDTH,
        DPI,
        input(
          upperBoundTerrainLines(
            new Set(requested),
            AREAS,
            HEIGHTS,
            WORLD_CREDIT,
            true,
          ),
          ["vegetation"],
        ),
      );
      for (const drawn of subsets(requested)) {
        for (const onPage of subsets(AREAS)) {
          const areas = new Map(
            onPage.map((a) => [a, new Set(requested)] as const),
          );
          const lines = terrainCreditLines(
            new Set(drawn),
            areas,
            HEIGHTS,
            WORLD_CREDIT,
            true,
          );
          const real = attributionLines(
            ctx,
            WIDTH,
            DPI,
            input(lines, ["vegetation"]),
          );
          expect(real.length).toBeLessThanOrEqual(upper.length);
          expect(top(real)).toBeGreaterThanOrEqual(top(upper));
          if (
            lines.length >
            terrainCreditLines(new Set(drawn), areas, HEIGHTS).length
          )
            longer++;
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(50);
    // The world's line is counted: some page prints it.
    expect(longer).toBeGreaterThan(0);
  });

  it("counts the areas: a page with them prints more lines than one without", () => {
    const requested = new Set(LAYERS);
    expect(
      upperBoundTerrainLines(requested, AREAS, HEIGHTS).length,
    ).toBeGreaterThan(upperBoundTerrainLines(requested, [], HEIGHTS).length);
    expect(
      upperBoundTerrainLines(new Set(["slope"]), [], HEIGHTS)[0],
    ).toContain(
      NSW_REGION.terrain.heights.credit.slice(
        NSW_REGION.terrain.heights.credit.indexOf(" "),
      ),
    );
  });
});

describe("Land's credit", () => {
  // Mutation: drop `input.landCredit` from the lines in attributionLines, and
  // a print of Land carries no credit for its CC BY data; or print
  // `NSW_REGION.terrain.land.credit` there in its place, and a print in
  // another region credits NSW's tenure data.
  it("is the credit of the archive that drew, and prints only then", () => {
    const text = (landCredit: string | null) =>
      attributionLines(ctx, WIDTH, DPI, {
        ...input([], []),
        landCredit,
      }).join(" ");
    const nz = SIM_NZ.terrain.land!.credit;
    expect(text(nz)).toContain(nz);
    expect(text(nz)).not.toContain(NSW_REGION.terrain.land.credit);
    expect(text(null)).not.toContain(nz);
  });
});
