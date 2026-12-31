import { describe, expect, it, vi } from "vitest";
import { NSW_REGION, NSW_STYLE, type SharpenedOverlay } from "@logjam/shared";

import {
  resolveMapSource,
  type MapArtifact,
  type ResolveContext,
} from "../map/sourceResolver";
import {
  coveredByOfflineMaps,
  heldBasemapIn,
  routeCoveredByOfflineMaps,
  staleNswInView,
  savedClipOver,
  savedTerrainCtx,
  savedTerrainOver,
  viewInSavedNsw,
} from "./coveredByOfflineMaps";

type Point = [lon: number, lat: number];
const region = (bbox: [number, number, number, number] | null) => ({
  kind: "basemap-region" as const,
  bbox,
});

describe("coveredByOfflineMaps", () => {
  const saved = [region([150, -34, 151, -33])];

  it("holds a box inside the region", () => {
    expect(coveredByOfflineMaps([150.2, -33.8, 150.3, -33.7], saved)).toBe(
      true,
    );
  });

  // Mutation: compare an edge with < instead of <=, or move one edge by a
  // step. A place on the region's very edge flips, and so does one a step out.
  it("counts the region's own edge as inside, and a step past it as outside", () => {
    expect(coveredByOfflineMaps([150, -34, 151, -33], saved)).toBe(true);
    expect(coveredByOfflineMaps([149.999, -34, 151, -33], saved)).toBe(false);
    expect(coveredByOfflineMaps([150, -34.001, 151, -33], saved)).toBe(false);
    expect(coveredByOfflineMaps([150, -34, 151.001, -33], saved)).toBe(false);
    expect(coveredByOfflineMaps([150, -34, 151, -32.999], saved)).toBe(false);
  });

  it("is not covered by a box that only overlaps", () => {
    expect(coveredByOfflineMaps([150.9, -33.5, 151.5, -33.4], saved)).toBe(
      false,
    );
  });

  it("ignores anything that is not a saved basemap region", () => {
    expect(
      coveredByOfflineMaps(
        [150.2, -33.8, 150.3, -33.7],
        [{ kind: "geopdf" as never, bbox: [150, -34, 151, -33] }, region(null)],
      ),
    ).toBe(false);
    expect(coveredByOfflineMaps([150.2, -33.8, 150.3, -33.7], [])).toBe(false);
  });
});

describe("coveredByOfflineMaps across regions", () => {
  const west = region([150, -34, 150.5, -33]);
  const east = region([150.5, -34, 151, -33]);

  // Mutation: drop the corners-and-centre branch, and a place on the seam of
  // two saved regions reads "No offline map".
  it("holds a frame that sits across two regions that meet", () => {
    expect(
      coveredByOfflineMaps([150.4, -33.6, 150.6, -33.4], [west, east]),
    ).toBe(true);
  });

  // Mutation: test the centre alone, and a frame whose far corner is off the
  // saved ground passes.
  it("does not hold a frame with a corner on no region", () => {
    expect(
      coveredByOfflineMaps([150.4, -33.6, 151.2, -33.4], [west, east]),
    ).toBe(false);
  });
});

describe("routeCoveredByOfflineMaps", () => {
  const west = region([150, -34, 150.5, -33]);
  const east = region([150.5, -34, 151, -33]);

  it("holds a way across two regions that meet", () => {
    expect(
      routeCoveredByOfflineMaps(
        [
          [150.1, -33.5],
          [150.9, -33.5],
        ],
        [west, east],
      ),
    ).toBe(true);
  });

  // Mutation: check the vertices only. This way's two ends are saved but the
  // ground between them, over a gap, is not.
  it("is not held when the ground between two saved ends is missing", () => {
    const left = region([150, -34, 150.2, -33]);
    const right = region([150.8, -34, 151, -33]);
    expect(
      routeCoveredByOfflineMaps(
        [
          [150.1, -33.5],
          [150.9, -33.5],
        ],
        [left, right],
      ),
    ).toBe(false);
  });

  it("is not held when one vertex is outside every region", () => {
    expect(
      routeCoveredByOfflineMaps(
        [
          [150.1, -33.5],
          [151.5, -33.5],
        ],
        [west, east],
      ),
    ).toBe(false);
  });

  it("holds nothing for a way with no points", () => {
    expect(routeCoveredByOfflineMaps([], [west])).toBe(false);
  });
});

describe("a saved region that runs past 180°", () => {
  // Made-up ground either side of the line.
  const across = region([178, -18, 182, -16]);

  // Mutation: compare plain in both `holds` (`region[0] <= lon && region[2] >=
  // lon`) and the whole-box test (`box[0] <= west && box[2] >= east`). The
  // -179.5 box reads uncovered.
  it("holds a place's box on either side of the line", () => {
    expect(coveredByOfflineMaps([179.4, -17.1, 179.6, -16.9], [across])).toBe(
      true,
    );
    expect(coveredByOfflineMaps([-179.6, -17.1, -179.4, -16.9], [across])).toBe(
      true,
    );
    expect(coveredByOfflineMaps([176.9, -17.1, 177.1, -16.9], [across])).toBe(
      false,
    );
  });

  // Mutation: the same direct comparison in `holds`; the -179.5 way reads uncovered.
  it("holds a way on either side of the line", () => {
    expect(
      routeCoveredByOfflineMaps(
        [
          [179.5, -17],
          [179.9, -17],
        ],
        [across],
      ),
    ).toBe(true);
    expect(
      routeCoveredByOfflineMaps(
        [
          [-179.5, -17],
          [-179.9, -17],
        ],
        [across],
      ),
    ).toBe(true);
    expect(
      routeCoveredByOfflineMaps(
        [
          [179.5, -17],
          [177, -17],
        ],
        [across],
      ),
    ).toBe(false);
  });

  // Mutation: in `routeCoveredByOfflineMaps`, take the leg's end as
  // `points[i][0]` and not `lonNear(points[i][0], lon0)`, and a way whose
  // consecutive vertices straddle 180 is walked the long way round, through
  // ground no region holds.
  it("holds a way whose consecutive vertices straddle the line", () => {
    const vertices: Point[] = [
      [179.9, -17],
      [-179.9, -17],
      [-179.5, -17.2],
    ];
    expect(routeCoveredByOfflineMaps(vertices, [across])).toBe(true);
    expect(routeCoveredByOfflineMaps([...vertices].reverse(), [across])).toBe(
      true,
    );
  });

  // Mutation: check only a leg's vertices in `routeCoveredByOfflineMaps` (set
  // `parts` to 1), and the hole at the line itself is stepped over.
  it("does not hold a way across the line where the ground between is missing", () => {
    const eastSide = region([178, -18, 179.99, -16]);
    const westSide = region([-179.99, -18, -178, -16]);
    expect(
      routeCoveredByOfflineMaps(
        [
          [179.9, -17],
          [-179.9, -17],
        ],
        [eastSide, westSide],
      ),
    ).toBe(false);
    expect(
      routeCoveredByOfflineMaps(
        [
          [179.5, -17],
          [179.9, -17],
        ],
        [eastSide, westSide],
      ),
    ).toBe(true);
  });

  // Mutation: in `coveredByOfflineMaps` compare the whole box as plain numbers
  // (`box[0] <= west && box[2] >= east`), and a box saved wrapped (west above
  // east) is held by any region west of it, 150 to 151 included.
  it("does not hold a box across the line over ground no region holds there", () => {
    const elsewhere = region([150, -18, 151, -16]);
    expect(
      coveredByOfflineMaps([179.4, -17.1, -179.4, -16.9], [elsewhere]),
    ).toBe(false);
    expect(
      coveredByOfflineMaps([179.4, -17.1, 180.6, -16.9], [elsewhere]),
    ).toBe(false);
    expect(
      coveredByOfflineMaps([539.4, -17.1, 540.6, -16.9], [elsewhere]),
    ).toBe(false);
  });

  // Mutation: take the centre sample as `(west + east) / 2` in
  // `coveredByOfflineMaps` (in place of `lonMid`), and a box saved wrapped, held by two regions that
  // meet at the line, has its centre at 0 and is not held.
  it("holds a box that two regions meeting at the line cover between them", () => {
    const eastSide = region([178, -18, 180, -16]);
    const westSide = region([-180, -18, -178, -16]);
    for (const box of [
      [179.4, -17.1, 180.6, -16.9],
      [179.4, -17.1, -179.4, -16.9],
    ] as const)
      expect(coveredByOfflineMaps([...box], [eastSide, westSide])).toBe(true);
  });
});

describe("heldBasemapIn", () => {
  const BOX: [number, number, number, number] = [150.2, -33.8, 150.3, -33.7];
  const file = (id: string, key: string, archivePath: string | null) =>
    ({
      id,
      kind: "basemap-region",
      logicalKey: key,
      archivePath,
      bbox: BOX,
    }) as MapArtifact;
  const files = [
    file("a", "protomaps", NSW_REGION.vector!.archivePath),
    file("other", "protomaps", "master/basemap/protomaps-other.pmtiles"),
    file("old", "protomaps", null),
    file("topo", "six-topo", null),
  ];

  // Mutation: filter by `logicalKey` alone, and a vector clip of another
  // archive, or one with none, reads the place as covered and hides the Save
  // action though the map draws nothing there.
  it("holds the vector map only by a clip of the archive of the region the box is in", () => {
    expect(heldBasemapIn(files, "protomaps", BOX).map((f) => f.id)).toEqual([
      "a",
    ]);
    expect(heldBasemapIn(files, "six-topo", BOX).map((f) => f.id)).toEqual([
      "topo",
    ]);
  });

  // Mutation: look up the region of a fixed box in place of `bbox`, and a box
  // outside every region counts vector clips as held.
  it("holds no vector clip for a box outside every region", () => {
    expect(heldBasemapIn(files, "protomaps", [160, -40, 160.1, -39.9])).toEqual(
      [],
    );
  });
});

const nsw = (
  bbox: [number, number, number, number],
  styleVersion: string = NSW_STYLE.version,
) =>
  ({
    kind: "basemap-region",
    logicalKey: "nsw-base",
    bbox,
    styleVersion,
  }) as MapArtifact;
const box = (west: number, south: number, east: number, north: number) => ({
  west,
  south,
  east,
  north,
});

describe("viewInSavedNsw", () => {
  const saved = [nsw([150, -34, 151, -33])];

  // Mutation: drop the margin (a pan of a metre over an edge and back swaps
  // the source each time), or ask it of staying too (the source flips while
  // the view is still wholly saved).
  it("takes a margin to switch to the saved file, and none to stay on it", () => {
    const wellInside = box(150.4, -33.6, 150.6, -33.4);
    const atTheEdge = box(150.79, -33.6, 150.99, -33.4);
    expect(viewInSavedNsw(saved, wellInside, false)).toBe(true);
    expect(viewInSavedNsw(saved, atTheEdge, false)).toBe(false);
    expect(viewInSavedNsw(saved, atTheEdge, true)).toBe(true);
    expect(viewInSavedNsw(saved, box(150.9, -33.6, 151.1, -33.4), true)).toBe(
      false,
    );
    expect(viewInSavedNsw([], wellInside, true)).toBe(false);
  });

  // Mutation: compare the raw view with the unsaved rectangles, which are all
  // in [-180, 180]: a map panned once round finds no gap between saves.
  it("reads a view panned round the world as the same ground", () => {
    const apart = [nsw([150, -34, 150.3, -33]), nsw([150.32, -34, 151, -33])];
    const gap = box(150.2 + 360, -33.6, 150.8 + 360, -33.4);
    expect(viewInSavedNsw(apart, gap, true)).toBe(false);
    const inside = box(150.4 - 360, -33.6, 150.6 - 360, -33.4);
    expect(viewInSavedNsw(apart, inside, true)).toBe(true);
  });

  // Mutation: count out-of-date saves, or any basemap's.
  it("counts only up-to-date NSW saves", () => {
    const view = box(150.4, -33.6, 150.6, -33.4);
    expect(
      viewInSavedNsw([nsw([150, -34, 151, -33], "older")], view, true),
    ).toBe(false);
    expect(
      viewInSavedNsw(
        [{ ...saved[0]!, logicalKey: "six-topo" } as MapArtifact],
        view,
        true,
      ),
    ).toBe(false);
  });

  // Mutation: trust the five sample points alone: a gap between saves that
  // misses them is drawn blank online.
  it("is not inside where a gap between saves misses every corner", () => {
    const apart = [nsw([150, -34, 150.3, -33]), nsw([150.32, -34, 151, -33])];
    expect(viewInSavedNsw(apart, box(150.2, -33.6, 150.8, -33.4), true)).toBe(
      false,
    );
  });
});

describe("staleNswInView", () => {
  const view = box(150.4, -33.6, 150.6, -33.4);
  const stale = nsw([150, -34, 151, -33], "older");

  // Mutation: ask whether ANY save is stale, or ignore the newer one over it.
  it("is true only where a stale save shows in the view", () => {
    expect(staleNswInView([stale], view)).toBe(true);
    expect(staleNswInView([nsw([152, -34, 153, -33], "older")], view)).toBe(
      false,
    );
    expect(staleNswInView([stale, nsw([150, -34, 151, -33])], view)).toBe(
      false,
    );
  });
});

describe("savedClipOver", () => {
  const clip = (id: string, bbox: [number, number, number, number]) =>
    ({ ...nsw(bbox), id }) as MapArtifact;
  const all = () => true;
  const view = box(150.4, -33.6, 150.6, -33.4);

  // Mutation: accept saves that hold the view only together (two vector clips
  // label their overlap twice), or ignore `holds`.
  it("is one save that wholly holds the view", () => {
    const halves = [
      clip("west", [150, -34, 150.5, -33]),
      clip("east", [150.5, -34, 151, -33]),
    ];
    expect(savedClipOver(halves, all, view, null)).toBeNull();
    const whole = clip("whole", [150, -34, 151, -33]);
    expect(savedClipOver([...halves, whole], all, view, null)).toBe("whole");
    expect(savedClipOver([whole], () => false, view, null)).toBeNull();
  });

  // Mutation: drop the margin, or ask it of staying; or take the newest each
  // time, and a pan inside two saves swaps the source for the same ground.
  it("takes a margin to enter, and keeps the one drawn while it holds the view", () => {
    const edge = box(150.79, -33.6, 150.99, -33.4);
    const a = clip("a", [150, -34, 151, -33]);
    expect(savedClipOver([a], all, edge, null)).toBeNull();
    expect(savedClipOver([a], all, edge, "a")).toBe("a");
    expect(savedClipOver([a], all, box(150.9, -33.6, 151.1, -33.4), "a")).toBe(
      null,
    );
    expect(savedClipOver([clip("new", a.bbox!), a], all, view, "a")).toBe("a");
  });
});

describe("savedTerrainOver", () => {
  const view = box(150.4, -33.6, 150.6, -33.4);
  const slope = {
    id: "s",
    kind: "slope-region",
    logicalKey: NSW_REGION.terrain.slope!.id,
    bbox: [150, -34, 151, -33],
    path: "/files/s.pmtiles",
    format: "pmtiles",
    sourceType: "raster",
  } as unknown as MapArtifact;
  const area = {
    id: "mine",
    coverage: [150.45, -33.55, 150.5, -33.5],
    contours: false,
  } as unknown as SharpenedOverlay;
  const over = (
    artifacts: MapArtifact[],
    sharpenedAreas: SharpenedOverlay[] = [],
  ) =>
    savedTerrainOver(
      "slope",
      NSW_REGION,
      { artifacts, sharpenedAreas },
      view,
      null,
    );

  // Mutation: read another layer's clips, or skip the sharpened areas: one the
  // user has just made is hidden under an older save.
  it("is the layer's save, unless it would hide a sharpened area not saved", () => {
    expect(over([slope])).toBe("s");
    expect(over([{ ...slope, kind: "contours-region" }])).toBeNull();
    expect(over([slope], [area])).toBeNull();
    const saved = { ...slope, id: "m", logicalKey: "lidar-mine" };
    expect(over([slope, saved], [area])).toBe("s");
    expect(over([slope], [{ ...area, tier: 2 }])).toBe("s");
    expect(
      over([slope], [{ ...area, coverage: [148, -33.5, 148.1, -33.4] }]),
    ).toBe("s");
  });

  // Mutation: count an area as saved when any part of it is: the rest of it,
  // on screen, is hidden under the older save.
  it("stays online while an area on screen is saved only in part", () => {
    const part = (bbox: [number, number, number, number]) => ({
      ...slope,
      id: "m",
      logicalKey: "lidar-mine",
      bbox,
    });
    expect(over([slope, part([150.44, -33.56, 150.47, -33.49])], [area])).toBe(
      null,
    );
    expect(over([slope, part([150.44, -33.56, 150.51, -33.49])], [area])).toBe(
      "s",
    );
  });

  // Mutation: ask only the five sample points, and a strip between two clips
  // of the area that misses them is hidden.
  it("stays online where a gap between an area's clips misses the samples", () => {
    const clip = (id: string, west: number, east: number) => ({
      ...slope,
      id,
      logicalKey: "lidar-mine",
      bbox: [west, -33.56, east, -33.49] as [number, number, number, number],
    });
    const west = clip("w", 150.44, 150.465);
    expect(over([slope, west, clip("e", 150.47, 150.51)], [area])).toBeNull();
    expect(over([slope, west, clip("e", 150.465, 150.51)], [area])).toBe("s");
  });

  // Mutation: ask an area with no contours for its contour clip (the contours
  // never come from the save near it), or swap a layer's row of TERRAIN_SAVES.
  it("asks each layer for its own clips", () => {
    const at = (
      layer: "contours" | "hillshade",
      artifacts: MapArtifact[],
      areas: SharpenedOverlay[] = [],
    ) =>
      savedTerrainOver(
        layer,
        NSW_REGION,
        { artifacts, sharpenedAreas: areas },
        view,
        null,
      );
    const contours = {
      ...slope,
      id: "c",
      kind: "contours-region" as const,
      logicalKey: NSW_REGION.terrain.contours!.id,
    };
    expect(at("contours", [slope, contours])).toBe("c");
    expect(at("contours", [contours], [area])).toBe("c");
    expect(
      at("contours", [contours], [{ ...area, contours: true }]),
    ).toBeNull();
    const heights = {
      ...slope,
      id: "h",
      kind: "dem-region" as const,
      logicalKey: NSW_REGION.terrain.heights!.id,
      minzoom: NSW_REGION.terrain.hillshade!.minzoom,
    };
    const areaHeights = { ...heights, id: "m", logicalKey: "lidar-mine" };
    expect(at("hillshade", [slope, heights])).toBe("h");
    expect(at("hillshade", [heights], [area])).toBeNull();
    expect(at("hillshade", [heights, areaHeights], [area])).toBe("h");
  });

  // Mutation: leave `connectivity` online (the CDN is drawn), keep the region's
  // other clips (a pan then swaps between them), or drop the area clips.
  it("draws the layer from that save alone, with the areas saved", () => {
    const other = { ...slope, id: "other" };
    const mine = { ...slope, id: "m", logicalKey: "lidar-mine" };
    const ctx: ResolveContext = {
      connectivity: "online",
      cdnBaseUrl: "https://cdn.example",
      artifacts: [other, slope, mine],
    };
    expect(savedTerrainCtx(ctx, "slope", null)).toBe(ctx);
    const offline = { ...ctx, connectivity: "offline" as const };
    expect(savedTerrainCtx(offline, "slope", "s")).toBe(offline);
    const saved = savedTerrainCtx(ctx, "slope", "s");
    expect(saved.artifacts.map((a) => a.id)).toEqual(["s", "m"]);
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        saved,
      ),
    ).toMatchObject([
      { origin: "local", url: "pmtiles://file:///files/s.pmtiles" },
    ]);
  });
});

describe("the world's clip under a saved hillshade", () => {
  // Mutations: drop the world's clips with the others in `savedTerrainCtx`,
  // and a hillshade drawn from a region's save is blank past the region's
  // claim; keep them where the held clip is the world's own, and another
  // save's pyramid can be drawn in its place.
  it("stays in the context beside the region's held clip, and only there", async () => {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    const clip = (id: string, logicalKey: string): MapArtifact => ({
      id,
      kind: "dem-region",
      logicalKey,
      format: "mbtiles",
      sourceType: "raster",
      path: `/files/${id}`,
      bbox: [169, -45, 170, -44],
      minzoom: 8,
      maxzoom: 13,
      sizeBytes: 1,
      downloadedAt: "2026-07-23T00:00:00Z",
    });
    const ctx: ResolveContext = {
      connectivity: "online",
      cdnBaseUrl: "https://cdn.example",
      artifacts: [
        clip("r", "nsw-5m"),
        clip("r2", "nsw-5m"),
        clip("w", "terrarium"),
        clip("w2", "terrarium"),
      ],
    };
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    try {
      const on = await import("./coveredByOfflineMaps");
      const held = (id: string) =>
        on.savedTerrainCtx(ctx, "hillshade", id).artifacts.map((a) => a.id);
      expect(held("r")).toEqual(["r", "w", "w2"]);
      expect(held("w")).toEqual(["w"]);
    } finally {
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  });
});
