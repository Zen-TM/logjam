import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { inlineNumberLists, topoRegionsFile } from "./topoRegions.js";

const FILE = new URL("../../topo/regions.json", import.meta.url);
type Entry = {
  id: string;
  sim?: true;
  borders: unknown[];
  terrain: Record<string, { archivePath: string }>;
};
const parsed = (text: string) =>
  (JSON.parse(text) as { regions: Entry[] }).regions;

describe("topo/regions.json", () => {
  // Mutation: change an archive path (or add a region) in regions.ts or
  // simRegions.ts and do not run `npm run topo-regions`.
  it("is what the script writes", () => {
    expect(
      readFileSync(FILE, "utf8"),
      "topo/regions.json is written from the regions declared in shared/src/regions.ts and simRegions.ts, never edited: run `npm run build && npm run topo-regions` in shared/",
    ).toBe(topoRegionsFile());
  });

  // Mutation: drop the `sim` mark from the entry, and topo/regions.py reads
  // the made-up regions in prod.
  it("marks the simulated regions and no other", () => {
    const regions = parsed(topoRegionsFile());
    expect(regions.map((r) => [r.id, r.sim === true])).toEqual([
      ["nsw", false],
      ["simnz", true],
      ["simutah", true],
    ]);
  });

  // Mutation: skip a member of `terrain` in the entry (a layer a region has
  // would vanish from the file), or leave `borders` out. Weather's box is the
  // member that is no archive, and is not in the file (the next test).
  it("carries each region's rings and every archive it declares", async () => {
    const { NSW_REGION } = await import("./regions.js");
    const nsw = parsed(topoRegionsFile())[0]!;
    expect(nsw.borders).toEqual(NSW_REGION.borders);
    expect(
      Object.fromEntries(
        Object.entries(nsw.terrain).map(([k, a]) => [k, a.archivePath]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(NSW_REGION.terrain)
          .filter(([k]) => k !== "weather")
          .map(([k, a]) => [k, (a as { archivePath: string }).archivePath]),
      ),
    );
    expect(Object.keys(nsw.terrain).length).toBeGreaterThanOrEqual(5);
  });

  // Mutation: drop `margin` from `archive()`, and a worker fills a region
  // whose declaration says nothing is filled, or refuses every one.
  it("carries which archives are declared filled", () => {
    const file = JSON.parse(topoRegionsFile()) as {
      regions: {
        id: string;
        terrain: Record<string, { margin?: true }>;
      }[];
    };
    const margins = Object.fromEntries(
      file.regions.map((r) => [
        r.id,
        ["heights", "slope"].map((k) => r.terrain[k]?.margin === true),
      ]),
    );
    expect(margins).toEqual({
      nsw: [false, false],
      simnz: [true, false],
      simutah: [true, false],
    });
  });

  // Mutation: write only one world, or the simulated one without its `sim`
  // mark: a prod worker then checks a fill against a made-up world.
  it("lists the world each setting draws under its regions", () => {
    const { worlds } = JSON.parse(topoRegionsFile()) as {
      worlds: {
        id: string;
        sim?: true;
        terrain: Record<string, { sampleZoom?: number; maxzoom?: number }>;
      }[];
    };
    expect(worlds.map((w) => [w.id, w.sim === true])).toEqual([
      ["world", false],
      ["world", true],
    ]);
    expect(worlds[0]!.terrain).toEqual({});
    expect(worlds[1]!.terrain.heights!.sampleZoom).toBe(13);
    expect(worlds[1]!.terrain.hillshade!.maxzoom).toBe(13);
  });

  // Mutation: leave `contourSpec` out of the entry: topo/ cuts every region's
  // contours in metres, whatever the declaration says.
  it("carries each region's contour spec", async () => {
    const { REGIONS_WITH_SIMULATED } = await import("./regions.js");
    const file = parsed(topoRegionsFile()) as unknown as {
      id: string;
      contourSpec: unknown;
    }[];
    expect(file.map((r) => [r.id, r.contourSpec])).toEqual(
      REGIONS_WITH_SIMULATED.map((r) => [r.id, r.contourSpec]),
    );
    expect(file.length).toBeGreaterThanOrEqual(3);
  });

  // Mutation: stop skipping `weather` in `topoRegionsFile`, and the file gets
  // an entry with no archive path, which topo/regions.py would read as one.
  it("leaves Weather's box out: no worker reads it from here", async () => {
    const { NSW_REGION } = await import("./regions.js");
    expect(NSW_REGION.terrain.weather).toBeDefined();
    expect(parsed(topoRegionsFile())[0]!.terrain).not.toHaveProperty("weather");
  });

  // Mutation: give `REGIONS` with the switch on a list of its own (in
  // regions.ts) instead of `REGIONS_WITH_SIMULATED`, and add a region to one.
  it("lists the regions the declaration holds with the simulated ones on", async () => {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    try {
      const { REGIONS } = await import("./regions.js");
      expect(parsed(topoRegionsFile()).map((r) => r.id)).toEqual(
        REGIONS.map((r) => r.id),
      );
    } finally {
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  });
});

describe("inlineNumberLists", () => {
  // Mutation: match string values too (drop the `"(?:[^"\\]|\\.)*"|` branch),
  // and a credit holding `[ 2020 ]` is respaced.
  it("leaves a string that looks like a list alone", () => {
    const json = JSON.stringify(
      { credit: 'Survey [ 2020,  2021 ] \\" [ 1 ]' },
      null,
      1,
    );
    expect(inlineNumberLists(json)).toBe(json);
  });

  // Mutation: return the text unchanged.
  it("puts an array of numbers on one line, and no other array", () => {
    const json = JSON.stringify(
      {
        a: [
          [1, 2],
          [3, 4],
        ],
        b: [-1.5, 2],
      },
      null,
      1,
    );
    expect(inlineNumberLists(json)).toBe(
      '{\n "a": [\n  [1, 2],\n  [3, 4]\n ],\n "b": [-1.5, 2]\n}',
    );
  });
});
