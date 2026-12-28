import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  chooseImport,
  defaultImportChoice,
  importContents,
  importOptions,
  isImportChoiceAllowed,
  needsImportChoice,
  planImport,
  plannedPlaceDetails,
  writeImportFile,
  type ImportChoice,
  type ImportFileFormat,
} from "./importSplit";
import { IMPORT_PREVIEW } from "./contracts/ways";
import { mergeAdditions } from "./mergePlace";
import {
  IMPORT_ERRORS,
  parseGeoJson,
  parseGpx,
  parseVectorImport,
} from "./vectorImport";

const GPX_HEAD = '<?xml version="1.0"?><gpx version="1.1" creator="test">';
const trkpt = (lon: number, lat: number) =>
  `<trkpt lat="${lat}" lon="${lon}"></trkpt>`;
const wpt = (name: string) =>
  `<wpt lat="-33.5" lon="150.5"><name>${name}</name></wpt>`;

/** A GPX with `tracks` tracks (two segments each) and `points` waypoints. */
function gpx(tracks: number, points: number): string {
  let body = "";
  for (let i = 0; i < points; i++) body += wpt(`Anchor ${i}`);
  for (let i = 0; i < tracks; i++)
    body +=
      `<trk><name>Leg ${i}</name>` +
      `<trkseg>${trkpt(150, -33)}${trkpt(150.01, -33.01)}</trkseg>` +
      `<trkseg>${trkpt(150.02, -33.02)}${trkpt(150.03, -33.03)}</trkseg></trk>`;
  return `${GPX_HEAD}${body}</gpx>`;
}

const contentsOf = (tracks: number, points: number) =>
  importContents(parseGpx(gpx(tracks, points)));

describe("importContents", () => {
  // Mutation that turns it red: count a track per <trkseg> in parseGpx.
  it("keeps a track's segments together and counts each point once", () => {
    const contents = contentsOf(2, 3);
    expect(contents.tracks.map((track) => track.length)).toEqual([2, 2]);
    expect(contents.waypoints.map((w) => w.name)).toEqual([
      "Anchor 0",
      "Anchor 1",
      "Anchor 2",
    ]);
  });
});

describe("importOptions", () => {
  // Mutation that turns it red: offer "perTrack" whenever there are lines.
  it.each([
    [1, 0, false, ["one"], []],
    [2, 0, true, ["one", "perTrack"], []],
    [0, 4, true, [], ["places"]],
    [1, 4, true, ["one", "none"], ["places", "onWay", "none"]],
    [3, 4, true, ["one", "perTrack", "none"], ["places", "onWay", "none"]],
  ])(
    "%i tracks and %i waypoints: dialog %s, ways %j, waypoints %j",
    (tracks, points, dialog, ways, waypoints) => {
      const contents = contentsOf(tracks, points);
      expect(needsImportChoice(contents)).toBe(dialog);
      expect(importOptions(contents)).toEqual({ ways, waypoints });
    },
  );
});

describe("choosing", () => {
  const options = importOptions(contentsOf(2, 2));

  // Mutation that turns it red: drop the both-"none" check.
  it("never drops both, and keeps waypoints on the Way only with one Way", () => {
    const start = defaultImportChoice(options);
    expect(start).toEqual({ ways: "one", waypoints: "onWay" });
    const noWays = chooseImport(options, start, "ways", "none");
    expect(noWays).toEqual({ ways: "none", waypoints: "places" });
    expect(isImportChoiceAllowed(options, noWays, "waypoints", "none")).toBe(
      false,
    );
    expect(chooseImport(options, noWays, "waypoints", "none")).toBe(noWays);
    expect(isImportChoiceAllowed(options, noWays, "waypoints", "onWay")).toBe(
      false,
    );
    const split = chooseImport(options, start, "ways", "perTrack");
    expect(split.waypoints).toBe("places");
  });

  // Mutation that turns it red: ignore `pointsAsPlaces`.
  it("starts the points on Places for an import begun from Places", () => {
    expect(defaultImportChoice(options, true)).toEqual({
      ways: "one",
      waypoints: "places",
    });
    expect(defaultImportChoice(importOptions(contentsOf(1, 0)), true)).toEqual({
      ways: "one",
      waypoints: "none",
    });
  });

  it("starts a points-only file on Places", () => {
    expect(defaultImportChoice(importOptions(contentsOf(0, 2)))).toEqual({
      ways: "none",
      waypoints: "places",
    });
  });
});

describe("points on a place", () => {
  const contents = contentsOf(1, 2);

  // Mutation that turns it red: offer "onPlace" without being asked, or past
  // the cap.
  it("is offered only to a preview that can do it, and only if they fit", () => {
    expect(importOptions(contents).waypoints).not.toContain("onPlace");
    expect(importOptions(contents, { onPlace: true }).waypoints).toEqual([
      "places",
      "onWay",
      "onPlace",
      "none",
    ]);
    expect(
      importOptions(contentsOf(0, 1), { onPlace: true }).waypoints,
    ).toEqual(["places", "onPlace"]);
    expect(
      importOptions(contentsOf(1, 51), { onPlace: true }).waypoints,
    ).not.toContain("onPlace");
  });

  // Mutation that turns it red: plan Places for "onPlace" too, or keep the
  // picked file (which holds the points) as the Way.
  it("plans points, no Places, and leaves them out of the Way", () => {
    const plan = planImport(
      contents,
      { ways: "one", waypoints: "onPlace" },
      "Trip",
    );
    expect(plan.places).toEqual([]);
    expect(plan.ways[0].features).toHaveLength(2);
    expect(plan.points).toEqual([
      { name: "Anchor 0", latitude: -33.5, longitude: 150.5 },
      { name: "Anchor 1", latitude: -33.5, longitude: 150.5 },
    ]);
  });
});

describe("planImport", () => {
  const contents = contentsOf(2, 2);
  const plan = (choice: ImportChoice) => planImport(contents, choice, "Trip");

  // Mutation that turns it red: keep the original whenever ways is "one".
  it("keeps the picked file only when the one Way holds all of it", () => {
    expect(plan({ ways: "one", waypoints: "onWay" }).ways).toEqual([
      { name: "Trip", features: null },
    ]);
    const dropped = plan({ ways: "one", waypoints: "none" });
    expect(dropped.ways[0].features).toHaveLength(4);
    expect(dropped.places).toEqual([]);
  });

  it("names each track's Way, and numbers untitled waypoints", () => {
    const split = plan({ ways: "perTrack", waypoints: "places" });
    expect(split.ways.map((way) => way.name)).toEqual(["Leg 0", "Leg 1"]);
    const untitled = planImport(
      importContents(
        parseGeoJson(
          JSON.stringify({
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [150, -33] },
                properties: {},
              },
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [150, -33],
                    [151, -34],
                  ],
                },
                properties: {},
              },
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [150, -33],
                    [151, -34],
                  ],
                },
                properties: {},
              },
            ],
          }),
        ),
      ),
      { ways: "perTrack", waypoints: "places" },
      "Trip",
    );
    expect(untitled.ways.map((way) => way.name)).toEqual(["Trip 1", "Trip 2"]);
    expect(untitled.places).toEqual([
      { name: "Point 1", latitude: -33, longitude: 150 },
    ]);
  });
});

describe("writeImportFile", () => {
  const dir = join(__dirname, "__fixtures__", "vector-corpus");
  const corpus = readdirSync(dir).filter(
    (f) => /\.(gpx|kml|geojson)$/i.test(f) && !f.startsWith("refuse-"),
  );
  const formatOf = (file: string) => file.split(".").pop() as ImportFileFormat;
  /** What the parser keeps of a feature, without the track index. */
  const kept = (features: ReturnType<typeof parseGpx>["features"]) =>
    features.map(({ geometry, properties: { name, coordTimes } }) => ({
      geometry,
      name,
      coordTimes,
    }));

  it("has a corpus", () => {
    expect(corpus.length).toBeGreaterThan(10);
  });

  // Mutation that turns it red: write <ele> before the position's longitude in
  // writeGpx, or drop the gx:Track branch in kmlGeometry.
  it.each(corpus)("%s reads back the same, track by track", (file) => {
    const format = formatOf(file);
    const contents = importContents(
      parseVectorImport(file, readFileSync(join(dir, file), "utf8")),
    );
    for (const track of contents.tracks) {
      const written = writeImportFile(format, "Way", track);
      const back = parseVectorImport(`way.${format}`, written);
      expect(back.name).toBe("Way");
      expect(kept(back.features)).toEqual(kept(track));
      expect(importContents(back).tracks).toHaveLength(1);
    }
    if (contents.tracks.length > 1) {
      const all = contents.tracks.flat();
      const back = parseVectorImport(
        `way.${format}`,
        writeImportFile(format, "Way", all),
      );
      expect(importContents(back).tracks).toHaveLength(contents.tracks.length);
    }
  });
});

describe("parseGeoJson times", () => {
  // Mutation that turns it red: drop coordTimes in normalizeGeoJsonFeature.
  it("keeps one time per vertex and refuses a part-timed line", () => {
    const line = (coordTimes: unknown) =>
      parseGeoJson(
        JSON.stringify({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [150, -33],
              [151, -34],
            ],
          },
          properties: { coordTimes },
        }),
      ).features[0].properties.coordTimes;
    expect(line(["2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z"])).toEqual([
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:01:00.000Z",
    ]);
    expect(line(["2026-01-01T00:00:00Z"])).toBeUndefined();
    expect(line(["2026-01-01T00:00:00Z", "soon"])).toBeUndefined();
  });
});

describe("IMPORT_PREVIEW", () => {
  // Mutation that turns it red: word a Way and Place import alike as "Import 2 Ways".
  it("says what the file holds and what Import will make", () => {
    expect(IMPORT_PREVIEW.holds(contentsOf(3, 28))).toBe(
      "3 tracks · 28 points",
    );
    expect(IMPORT_PREVIEW.holds(contentsOf(0, 1))).toBe("1 point");
    expect(IMPORT_PREVIEW.button(3, 28)).toBe("Import 3 Ways and 28 Places");
    expect(IMPORT_PREVIEW.button(1, 0)).toBe("Import 1 Way");
    expect(IMPORT_PREVIEW.button(0, 1)).toBe("Import 1 Place");
    expect(IMPORT_PREVIEW.button(0, 0)).toBe("Done");
  });
});

describe("empty geometry", () => {
  // Mutation that turns it red: drop the position filter in finalize.
  it("leaves a track with no positions out of the file", () => {
    const parsed = parseGeoJson(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "LineString", coordinates: [] },
            properties: {},
          },
          {
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: [
                [150, -33],
                [151, -34],
              ],
            },
            properties: {},
          },
        ],
      }),
    );
    expect(importContents(parsed).tracks).toHaveLength(1);
  });

  // Mutation that turns it red: drop the coordinates check in geoJsonCoordTimes.
  it("refuses a line with no coordinates in its own words", () => {
    expect(() =>
      parseGeoJson(
        JSON.stringify({
          type: "Feature",
          geometry: { type: "LineString", coordinates: null },
          properties: { coordTimes: ["2026-01-01T00:00:00Z"] },
        }),
      ),
    ).toThrow(IMPORT_ERRORS.invalidCoordinates);
  });
});

describe("planImport names", () => {
  // Mutation that turns it red: drop `fit` in planImport.
  it("keeps every Way name within MEDIA_DISPLAY_NAME_MAX", () => {
    const long = "x".repeat(300);
    const plan = planImport(
      contentsOf(2, 0),
      { ways: "one", waypoints: "none" },
      long,
    );
    expect(plan.ways[0].name.length).toBeLessThanOrEqual(200);
    const untitled = planImport(
      importContents(
        parseGpx(
          `${GPX_HEAD}<trk><trkseg>${trkpt(150, -33)}${trkpt(151, -34)}</trkseg></trk><trk><trkseg>${trkpt(150, -33)}${trkpt(151, -34)}</trkseg></trk></gpx>`,
        ),
      ),
      { ways: "perTrack", waypoints: "none" },
      long,
    );
    for (const way of untitled.ways)
      expect(way.name.length).toBeLessThanOrEqual(200);
    expect(untitled.ways[1].name.endsWith(" 2")).toBe(true);
  });
});

// Logjam GPS's "Same as", which must match the API's merge under its default
// policy: it adds what the Place lacks and changes nothing it has.
describe("mergeAdditions", () => {
  const existing = {
    name: "Made-up Falls",
    latitude: -33.4,
    longitude: 150.4,
    altNames: ["Pretend Falls"],
    notes: "Mine",
    fieldValues: { depth: 4, _sources: [["A", "https://example.com/a"]] },
  };

  // Mutation that turns it red: take the incoming notes when both have them.
  it("adds nothing over what the Place holds", () => {
    expect(
      mergeAdditions(existing, {
        notes: "Theirs",
        altNames: ["Pretend Falls"],
        fieldValues: { depth: 9 },
      }),
    ).toBeNull();
    expect(mergeAdditions(existing, {})).toBeNull();
  });

  // Mutation that turns it red: drop the notes branch of mergeAdditions.
  it("fills what the Place lacks", () => {
    expect(
      mergeAdditions(
        { ...existing, notes: null },
        {
          notes: "Theirs",
          altNames: ["Other"],
          fieldValues: { _sources: [["B", "https://example.com/b"]] },
        },
      ),
    ).toEqual({
      notes: "Theirs",
      altNames: ["Pretend Falls", "Other"],
      fieldValues: {
        depth: 4,
        _sources: [
          ["A", "https://example.com/a"],
          ["B", "https://example.com/b"],
        ],
      },
    });
  });
});

describe("plannedPlaceDetails", () => {
  // Mutation that turns it red: keep every field of the file.
  it("keeps only values an attribute of the type accepts", () => {
    const defs = [
      { key: "depth", label: "Depth", type: "integer", min: 1, max: 9 },
      { key: "rock", label: "Rock", type: "string" },
    ];
    expect(
      plannedPlaceDetails(
        {
          name: "x",
          latitude: 0,
          longitude: 0,
          fields: { depth: 40, rock: "granite", other: 1 },
        },
        defs,
      ),
    ).toEqual({ fieldValues: { rock: "granite" } });
  });
});
