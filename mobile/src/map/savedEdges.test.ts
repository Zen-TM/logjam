import { describe, expect, it } from "vitest";

import { NSW_REGION, SIM_REGIONS } from "@logjam/shared";

import {
  savedGroundBoxes,
  savedOutline,
  unsavedShade,
  type SavedBox,
} from "./savedEdges";
import {
  localArtifactUri,
  type MapArtifact,
  type ResolvedTileSource,
} from "./sourceResolver";

type ArtifactBox = [number, number, number, number];

type Ring = GeoJSON.Position[];
const rings = (shade: GeoJSON.Feature): Ring[] =>
  (shade.geometry as GeoJSON.MultiPolygon).coordinates.map(([ring]) => ring);
const bounds = (ring: Ring) => ({
  west: Math.min(...ring.map(([x]) => x)),
  east: Math.max(...ring.map(([x]) => x)),
  south: Math.min(...ring.map(([, y]) => y)),
  north: Math.max(...ring.map(([, y]) => y)),
});

/** Is this point inside any piece of the shade? */
function shaded(shade: GeoJSON.Feature, lon: number, lat: number): boolean {
  return rings(shade).some((ring) => {
    const b = bounds(ring);
    return lon > b.west && lon < b.east && lat > b.south && lat < b.north;
  });
}

const area = (ring: Ring) => {
  const b = bounds(ring);
  return (b.east - b.west) * (b.north - b.south);
};

describe("unsavedShade", () => {
  // Mutation: return null for no boxes, and offline with nothing saved nearby
  // looks like saved ground.
  it("is the whole world when nothing is saved", () => {
    const shade = unsavedShade([]);
    expect(shaded(shade, 150.3, -33.7)).toBe(true);
    expect(shaded(shade, -100.3, 40.2)).toBe(true);
    const total = rings(shade).reduce((sum, ring) => sum + area(ring), 0);
    expect(total).toBeCloseTo(360 * 2 * 85.06, 6);
  });

  it("covers everything outside the one saved region and nothing inside it", () => {
    const shade = unsavedShade([[150, -34, 151, -33]]);
    expect(shaded(shade, 150.5, -33.5)).toBe(false);
    expect(shaded(shade, 149, -33.5)).toBe(true); // west of it
    expect(shaded(shade, 152, -33.5)).toBe(true); // east of it
    expect(shaded(shade, 150.5, -35)).toBe(true); // south of it
    expect(shaded(shade, 150.5, -32)).toBe(true); // north of it
    // Far past where the old mask's 2 degree pad stopped.
    expect(shaded(shade, 160, -33.5)).toBe(true);
    expect(shaded(shade, 100, 20)).toBe(true);
  });

  // Mutation: drop the SHADE_PIECE cut and one polygon spans 360 degrees.
  it("is cut into pieces, none of them wide", () => {
    const pieceList = rings(unsavedShade([[150, -34, 151, -33]]));
    expect(pieceList.length).toBeGreaterThan(10);
    for (const ring of pieceList) {
      const b = bounds(ring);
      expect(b.east - b.west).toBeLessThanOrEqual(30);
      expect(b.north - b.south).toBeLessThanOrEqual(30);
    }
  });

  it("leaves both regions clear when they are far apart", () => {
    const shade = unsavedShade([
      [150, -34, 151, -33],
      [148, -30, 149, -29],
    ]);
    expect(shaded(shade, 150.5, -33.5)).toBe(false);
    expect(shaded(shade, 148.5, -29.5)).toBe(false);
    expect(shaded(shade, 149.5, -31.5)).toBe(true);
  });

  it("does not re-shade ground where two regions OVERLAP", () => {
    // The case a world-polygon-with-holes gets wrong: earcut turns two
    // overlapping holes into a visible wedge of unshaded map.
    const overlapping: SavedBox[] = [
      [150, -34, 151, -33],
      [150.5, -33.5, 151.5, -32.5],
    ];
    const shade = unsavedShade(overlapping);
    expect(shaded(shade, 150.75, -33.25)).toBe(false); // the shared corner
    expect(shaded(shade, 150.25, -33.75)).toBe(false); // only the first
    expect(shaded(shade, 151.25, -32.75)).toBe(false); // only the second
    expect(shaded(shade, 150.25, -32.75)).toBe(true); // in neither
  });

  // Mutation: let two rectangles overlap and a translucent shade doubles up
  // there: a darker band that reads as a different kind of ground.
  it("emits no overlapping rectangles, and the shade and the saved ground add up to the world", () => {
    const boxes: SavedBox[] = [
      [150, -34, 151, -33],
      [150.5, -33.5, 151.5, -32.5],
      [148, -30, 149, -29],
    ];
    const pieceList = rings(unsavedShade(boxes)).map(bounds);
    for (let i = 0; i < pieceList.length; i++) {
      for (let j = i + 1; j < pieceList.length; j++) {
        const a = pieceList[i];
        const b = pieceList[j];
        const overlaps =
          a.west < b.east &&
          b.west < a.east &&
          a.south < b.north &&
          b.south < a.north;
        expect(overlaps).toBe(false);
      }
    }
    const shadedArea = rings(unsavedShade(boxes)).reduce(
      (sum, ring) => sum + area(ring),
      0,
    );
    // Two overlapping boxes cover 1 + 1 - 0.25, the third 1.
    expect(shadedArea).toBeCloseTo(360 * 2 * 85.06 - 2.75, 6);
  });
});

/** Each side as "west,south>east,north", so a test names it either way round. */
const sides = (outline: GeoJSON.Feature | null): string[] =>
  (outline!.geometry as GeoJSON.MultiLineString).coordinates
    .map((line) =>
      line
        .map((p) => p.join(","))
        .sort()
        .join(">"),
    )
    .sort();
const side = (a: string, b: string) => [a, b].sort().join(">");

describe("savedOutline", () => {
  it("is nothing when nothing is saved", () => {
    expect(savedOutline([])).toBeNull();
  });

  it("is the box's four sides", () => {
    expect(sides(savedOutline([[150, -34, 151, -33]]))).toEqual(
      [
        side("150,-34", "151,-34"),
        side("151,-34", "151,-33"),
        side("150,-33", "151,-33"),
        side("150,-34", "150,-33"),
      ].sort(),
    );
  });

  // Mutation: outline each box on its own and the edges of the one inside the
  // other show as lines across saved ground.
  it("has no line inside ground two boxes share or across a seam between them", () => {
    // Side by side, sharing the edge at 151: one box to the eye.
    expect(
      sides(
        savedOutline([
          [150, -34, 151, -33],
          [151, -34, 152, -33],
        ]),
      ),
    ).toEqual(
      [
        side("150,-34", "152,-34"),
        side("150,-33", "152,-33"),
        side("150,-34", "150,-33"),
        side("152,-34", "152,-33"),
      ].sort(),
    );
    // One inside the other: only the outer box's sides.
    expect(
      sides(
        savedOutline([
          [150, -34, 152, -32],
          [150.5, -33.5, 151, -33],
        ]),
      ),
    ).toHaveLength(4);
  });

  it("goes round the corner of two overlapping boxes, not through them", () => {
    const lines = sides(
      savedOutline([
        [150, -34, 151, -33],
        [150.5, -33.5, 151.5, -32.5],
      ]),
    );
    // Eight sides of the staircase; none of the edges that lie inside it.
    expect(lines).toHaveLength(8);
    expect(lines).toContain(side("150,-33", "150.5,-33"));
    expect(lines).toContain(side("150.5,-33", "150.5,-32.5"));
    expect(lines).not.toContain(side("150.5,-33", "151,-33"));
    expect(lines).not.toContain(side("150.5,-33.5", "151,-33.5"));
    expect(lines).not.toContain(side("151,-33.5", "151,-33"));
  });
});

describe("saved ground across the 180° line", () => {
  // Mutation: drop `withinTheWorld` and the shade drops the box's far side
  // (east 182 is past its edge) while the outline runs out to 182.
  it("shades and outlines the same ground either side of the line", () => {
    const box: ArtifactBox = [178, -19, 182, -16];
    const artifact = {
      kind: "contours-region",
      logicalKey: NSW_REGION.terrain.contours.id,
      minzoom: 11,
      bbox: box,
    } as unknown as MapArtifact;
    const boxes = savedGroundBoxes([], [artifact]);
    expect(boxes).toEqual([
      [178, -19, 180, -16],
      [-180, -19, -178, -16],
    ]);
    const shade = unsavedShade(boxes);
    expect(shaded(shade, 179, -17.5)).toBe(false);
    expect(shaded(shade, -179, -17.5)).toBe(false);
    expect(shaded(shade, 177, -17.5)).toBe(true);
    expect(shaded(shade, -177, -17.5)).toBe(true);
    const lines = (savedOutline(boxes)!.geometry as GeoJSON.MultiLineString)
      .coordinates;
    expect(lines.length).toBeGreaterThan(0);
    // Mutation: drop the `Math.abs(xs[i]) === 180` skip in `savedOutline` and a
    // line runs down the cut through ground saved on both sides.
    for (const [[x1], [x2]] of lines) {
      expect(Math.abs(x1) === 180 && x1 === x2).toBe(false);
    }
  });

  // Mutation: drop the turn shift in `withinTheWorld` and a box a whole turn
  // out becomes [-180, 182], almost the whole band.
  it("brings a box more than one turn out into the world", () => {
    const artifact = {
      kind: "contours-region",
      logicalKey: NSW_REGION.terrain.contours.id,
      minzoom: 11,
      bbox: [538, -19, 542, -16],
    } as unknown as MapArtifact;
    expect(savedGroundBoxes([], [artifact])).toEqual([
      [178, -19, 180, -16],
      [-180, -19, -178, -16],
    ]);
  });

  const dateLineClip = (path: string, format: "pmtiles" | "mbtiles") =>
    ({
      kind: "basemap-region",
      format,
      path,
      bbox: path.includes("other") ? [10, 10, 11, 11] : [178, -19, 182, -16],
    }) as unknown as MapArtifact;
  const dateLineSource = (
    uri: string,
    format: "pmtiles" | "mbtiles",
  ): ResolvedTileSource => ({
    status: "ok",
    key: "basemap:protomaps:local:b",
    sourceType: "vector",
    ...(format === "pmtiles" ? { url: uri } : { tiles: [uri] }),
    origin: "local",
  });

  // Mutation: read only `r.bounds` and a clip across the line (no bounds)
  // leaves the whole world washed, its own ground included. Mutation: find the
  // clip with `artifacts.find(() => true)` and the other clip's box is taken.
  it.each(["pmtiles", "mbtiles"] as const)(
    "takes the box of its own saved %s clip when the source has no bounds",
    (format) => {
      const artifacts = [
        dateLineClip("/regions/other.x", format),
        dateLineClip("/regions/dateline.x", format),
      ];
      const uri = localArtifactUri(artifacts[1]);
      expect(
        savedGroundBoxes([dateLineSource(uri, format)], artifacts),
      ).toEqual([
        [178, -19, 180, -16],
        [-180, -19, -178, -16],
      ]);
    },
  );

  // Mutation: match the clip by a path suffix and a source for a file no
  // artifact holds borrows a box.
  it("takes no box for a source no saved clip matches", () => {
    const artifacts = [dateLineClip("/regions/dateline.x", "pmtiles")];
    expect(
      savedGroundBoxes(
        [
          dateLineSource(
            "pmtiles://file:///other/regions/dateline.x",
            "pmtiles",
          ),
        ],
        artifacts,
      ),
    ).toEqual([]);
  });
});

describe("savedGroundBoxes", () => {
  const AREA_A: SavedBox = [150, -34, 151, -33];
  const AREA_B: SavedBox = [148, -30, 149, -29];
  const savedBasemap: ResolvedTileSource = {
    status: "ok",
    key: "basemap:protomaps:local:a",
    sourceType: "vector",
    bounds: AREA_A,
    origin: "local",
  };
  const clip = (
    kind: MapArtifact["kind"],
    logicalKey: string,
    minzoom = 8,
  ): MapArtifact => ({
    id: `${kind}-${logicalKey}`,
    kind,
    logicalKey,
    format: "pmtiles",
    sourceType: "vector",
    path: "/clip.pmtiles",
    bbox: AREA_B,
    minzoom,
    maxzoom: 15,
    sizeBytes: 1,
    downloadedAt: "2026-10-30T00:00:00.000Z",
  });

  // Mutation: drop the `savedBoxes` line, and the merged NSW map, which has no
  // `bounds`, is shaded as unsaved.
  it("takes the boxes of a source that lists its saves", () => {
    const merged: ResolvedTileSource = {
      status: "ok",
      key: "basemap:nsw-base:local:a",
      sourceType: "hosted-vector",
      savedBoxes: [AREA_A, AREA_B],
      origin: "local",
    };
    expect(savedGroundBoxes([merged], [])).toEqual([AREA_A, AREA_B]);
  });

  // Mutation: drop the artifacts line and a save whose basemap clip failed is
  // shaded as unsaved, Terrain group included.
  it.each([
    ["contours", clip("contours-region", NSW_REGION.terrain.contours.id)],
    ["slope", clip("slope-region", NSW_REGION.terrain.slope.id)],
    ["land", clip("land-region", NSW_REGION.terrain.land.id)],
    ["fire", clip("fire-region", NSW_REGION.terrain.fire.id)],
    ["coverage", clip("coverage-region", NSW_REGION.terrain.coverage.id)],
    ["hillshade", clip("dem-region", NSW_REGION.terrain.heights.id)],
  ])("counts a save's %s clip when its basemap clip failed", (_, terrain) => {
    const boxes = savedGroundBoxes([savedBasemap], [terrain]);
    expect(boxes).toEqual([AREA_A, AREA_B]);
    expect(shaded(unsavedShade(boxes), 148.5, -29.5)).toBe(false);
  });

  // Mutation: leave `regions` off the `drawsTerrain` call, and a clip saved
  // in a simulated region is shaded as unsaved, the Terrain group with it.
  it("counts a clip saved in any listed region", () => {
    const [nz] = SIM_REGIONS;
    const terrain = [
      clip("contours-region", nz!.terrain.contours!.id),
      clip("slope-region", nz!.terrain.slope!.id),
      clip("dem-region", nz!.terrain.heights!.id),
    ];
    expect(savedGroundBoxes([savedBasemap], terrain, SIM_REGIONS)).toEqual([
      AREA_A,
      AREA_B,
      AREA_B,
      AREA_B,
    ]);
    // With only NSW listed, they are no Terrain clips.
    expect(savedGroundBoxes([savedBasemap], terrain)).toEqual([AREA_A]);
  });

  it("does not count a clip that draws nothing", () => {
    expect(
      savedGroundBoxes(
        [savedBasemap],
        [
          clip("dem-region", "terrarium"),
          // Saved before the shallow zooms: the hillshade can't draw it.
          clip("dem-region", NSW_REGION.terrain.heights.id, 15),
          clip("basemap-region", "six-topo"),
        ],
      ),
    ).toEqual([AREA_A]);
  });

  it("counts no basemap that isn't drawn from saved tiles", () => {
    expect(
      savedGroundBoxes([{ ...savedBasemap, origin: "remote" }], []),
    ).toEqual([]);
    expect(
      savedGroundBoxes(
        [{ status: "unavailable", key: "k", reason: "offline-not-downloaded" }],
        [],
      ),
    ).toEqual([]);
  });
});
