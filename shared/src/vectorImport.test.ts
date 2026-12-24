import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  SOURCE_LABEL_MAX,
  SOURCE_URL_MAX,
  sourceRowsError,
  SOURCES_MAX,
} from "./placeSources";
import {
  IMPORT_ERRORS,
  readRouteFile,
  IMPORT_SENTENCES,
  importFailureMessage,
  parseGeoJson,
  parseGpx,
  parseKml,
  parseVectorImport,
  plainText,
} from "./vectorImport";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "__fixtures__", name), "utf8");

describe("parseGpx", () => {
  const result = parseGpx(fixture("sample-track.gpx"));

  it("maps wpt → Point, trkseg → LineString each, rte → LineString", () => {
    const types = result.features.map((f) => f.geometry.type);
    expect(types).toEqual(["Point", "LineString", "LineString", "LineString"]);
    expect(result.stats).toEqual({
      points: 1,
      lines: 3,
      polygons: 0,
      positions: 8,
    });
  });

  it("carries names and elevations", () => {
    expect(result.features[0].properties.name).toBe("Car park");
    expect(result.features[1].properties.name).toBe("Track 20260101-000000");
    expect(result.features[3].properties.name).toBe("Exit route");
    // trkpt ele rides as the third coordinate; rtept without ele stays 2D.
    expect(result.features[1].geometry.coordinates).toEqual([
      [150.002, -33.002, 410],
      [150.0035, -33.003, 408],
      [150.004, -33.0045, 402],
    ]);
    expect(result.features[3].geometry.coordinates).toEqual([
      [150.008, -33.008],
      [150.01, -33.01],
    ]);
  });

  it("leaves coordTimes off a track whose points carry no <time>", () => {
    expect(result.features[1].properties.coordTimes).toBeUndefined();
  });

  it("carries per-vertex times, normalised to UTC, when every trkpt has one", () => {
    const timed = parseGpx(`<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Timed</name><trkseg>
    <trkpt lat="-33.002" lon="150.002"><time>2026-08-17T09:14:03+10:00</time></trkpt>
    <trkpt lat="-33.003" lon="150.003"><time>2026-08-17T09:15:03+10:00</time></trkpt>
  </trkseg></trk>
</gpx>`);
    expect(timed.features[0].properties.coordTimes).toEqual([
      "2026-08-16T23:14:03.000Z",
      "2026-08-16T23:15:03.000Z",
    ]);
  });

  it("drops the whole line's times when one trkpt is missing or unparseable", () => {
    // Part-timed is worse than untimed: a duration over the timed stretch and
    // a distance over all of it produce a speed belonging to neither.
    const partial = parseGpx(`<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><trkseg>
    <trkpt lat="-33.002" lon="150.002"><time>2026-08-17T09:14:03Z</time></trkpt>
    <trkpt lat="-33.003" lon="150.003"/>
    <trkpt lat="-33.004" lon="150.004"><time>not a date</time></trkpt>
  </trkseg></trk>
</gpx>`);
    expect(partial.features[0].properties.coordTimes).toBeUndefined();
    // The geometry is untouched — an unusable clock is not an unusable track.
    expect(partial.features[0].geometry.coordinates).toHaveLength(3);
  });

  it("computes the bbox over every position", () => {
    expect(result.bbox).toEqual([150.001, -33.01, 150.01, -33.001]);
  });

  it("prefers the track name over a waypoint label for the document name", () => {
    expect(result.name).toBe("Track 20260101-000000");
  });

  it("rejects out-of-range coordinates with a static message", () => {
    const bad = fixture("sample-track.gpx").replace(
      'lat="-33.001000000"',
      'lat="-91.000000000"',
    );
    expect(() => parseGpx(bad)).toThrowError(IMPORT_ERRORS.invalidCoordinates);
  });

  it("rejects non-GPX XML", () => {
    expect(() => parseGpx("<html></html>")).toThrowError(
      IMPORT_ERRORS.unparseable,
    );
  });
});

describe("parseKml", () => {
  const result = parseKml(fixture("sample.kml"));

  it("collects Placemarks through Document/Folder nesting and MultiGeometry", () => {
    // NOTE: source sibling order is not preserved (XML → object grouping is
    // per tag name — inherent to the parser); order is deterministic:
    // current node's placemarks (geometry-type grouped) before child folders.
    expect(
      result.features.map((f) => [f.geometry.type, f.properties.name]),
    ).toEqual([
      ["Point", "Camp area"],
      ["Polygon", "Camp area"],
      ["LineString", "Ridge line"],
      ["Point", "Lookout"],
    ]);
    expect(result.name).toBe("Sample walk via ridge");
  });

  it("parses coordinate tuples with and without altitude", () => {
    expect(result.features[2].geometry.coordinates).toEqual([
      [150.002, -33.002, 410],
      [150.0035, -33.003, 408],
      [150.004, -33.0045, 402],
    ]);
    expect(result.features[1].geometry.coordinates).toEqual([
      [
        [150.008, -33.008],
        [150.009, -33.008],
        [150.009, -33.009],
        [150.008, -33.009],
        [150.008, -33.008],
      ],
    ]);
  });

  it("rejects a KML with no mappable features", () => {
    expect(() =>
      parseKml(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Empty</name></Document></kml>`,
      ),
    ).toThrowError(IMPORT_ERRORS.noFeatures);
  });
});

describe("parseGeoJson", () => {
  it("accepts a FeatureCollection and keeps only supported members", () => {
    const result = parseGeoJson(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [150.5, -33.5] },
            properties: { name: "A", extraneous: "dropped" },
          },
          {
            type: "Feature",
            geometry: {
              type: "MultiLineString",
              coordinates: [
                [
                  [150.1, -33.1],
                  [150.2, -33.2],
                ],
              ],
            },
            properties: null,
          },
        ],
      }),
    );
    expect(result.stats).toEqual({
      points: 1,
      lines: 1,
      polygons: 0,
      positions: 3,
    });
    expect(result.features[0].properties).toEqual({ name: "A" });
  });

  it("accepts a bare geometry", () => {
    const result = parseGeoJson(
      JSON.stringify({
        type: "LineString",
        coordinates: [
          [150, -33],
          [151, -34],
        ],
      }),
    );
    expect(result.features).toHaveLength(1);
    expect(result.bbox).toEqual([150, -34, 151, -33]);
  });

  it("rejects lat/lon swapped out-of-range positions", () => {
    expect(() =>
      parseGeoJson(
        JSON.stringify({ type: "Point", coordinates: [-33.5, 150.5] }),
      ),
    ).toThrowError(IMPORT_ERRORS.invalidCoordinates);
  });

  it("rejects non-GeoJSON JSON and non-JSON text", () => {
    expect(() => parseGeoJson('{"hello":1}')).toThrowError(
      IMPORT_ERRORS.unparseable,
    );
    expect(() => parseGeoJson("not json")).toThrowError(
      IMPORT_ERRORS.unparseable,
    );
  });
});

describe("parseVectorImport dispatcher", () => {
  it("routes by extension, case-insensitively", () => {
    expect(
      parseVectorImport("Walk.GPX", fixture("sample-track.gpx")).stats.lines,
    ).toBe(3);
    expect(parseVectorImport("walk.kml", fixture("sample.kml")).name).toBe(
      "Sample walk via ridge",
    );
    expect(
      parseVectorImport(
        "area.geojson",
        JSON.stringify({ type: "Point", coordinates: [150, -33] }),
      ).stats.points,
    ).toBe(1);
  });

  it("rejects unknown extensions with a static message", () => {
    expect(() => parseVectorImport("track.fit", "")).toThrowError(
      IMPORT_ERRORS.unsupportedExtension,
    );
  });
});

// Fail loudly on malformed input rather than silently dropping or inventing
// data: a canyoner cannot tell a short track from a truncated one.
describe("malformed input fails loudly", () => {
  it("rejects a GPX truncated mid-download instead of importing a short track", () => {
    const truncated =
      "<gpx><trk><name>W</name><trkseg>" +
      '<trkpt lat="-33.00" lon="150.00"/><trkpt lat="-33.01" lon="150.01"/>';
    expect(() => parseGpx(truncated)).toThrow(IMPORT_ERRORS.unparseable);
  });

  it("rejects crossed close tags and trailing garbage", () => {
    expect(() =>
      parseGpx(
        '<gpx><trk><trkseg><trkpt lat="-33" lon="150"/></trk></trkseg></gpx>',
      ),
    ).toThrow(IMPORT_ERRORS.unparseable);
    expect(() => parseGpx('<gpx><wpt lat="-33" lon="150"/></gpx>JUNK')).toThrow(
      IMPORT_ERRORS.unparseable,
    );
  });

  it("rejects a KML whose geometry element carries no coordinates", () => {
    const kml =
      "<kml><Document>" +
      "<Placemark><Point><coordinates>150.0,-33.0</coordinates></Point></Placemark>" +
      "<Placemark><LineString><coordinates>   </coordinates></LineString></Placemark>" +
      "</Document></kml>";
    expect(() => parseKml(kml)).toThrow(IMPORT_ERRORS.invalidCoordinates);
  });

  it("does not invent a sea-level altitude from a trailing comma", () => {
    const kml =
      "<kml><Document><Placemark><Point>" +
      "<coordinates>150.0,-33.0,</coordinates>" +
      "</Point></Placemark></Document></kml>";
    expect(() => parseKml(kml)).toThrow(IMPORT_ERRORS.invalidCoordinates);
  });

  it("reports structurally bad GeoJSON coordinates as an import error", () => {
    // Prevents a raw "position is not iterable" TypeError from escaping to the user.
    for (const geometry of [
      '{"type":"LineString","coordinates":[150.1,-33.1]}',
      '{"type":"Polygon","coordinates":[150.1,-33.1]}',
      '{"type":"Point"}',
    ]) {
      expect(() => parseGeoJson(geometry)).toThrow(
        IMPORT_ERRORS.invalidCoordinates,
      );
    }
  });
});

describe("importFailureMessage", () => {
  // Mutation: return only `messageFromError(err, fallback)` and every parse
  // failure collapses to the fallback (a plain Error is not an ApiError).
  it("says the sentence for each parser failure, and the fallback for anything else", () => {
    for (const key of Object.keys(
      IMPORT_ERRORS,
    ) as (keyof typeof IMPORT_ERRORS)[]) {
      expect(
        importFailureMessage(new Error(IMPORT_ERRORS[key]), "Couldn't."),
      ).toBe(IMPORT_SENTENCES[key]);
    }
    expect(importFailureMessage(new Error("boom at 12,34"), "Couldn't.")).toBe(
      "Couldn't.",
    );
  });

  // Mutation: drop the full stop, or put a figure from the file in a sentence.
  it("keeps the sentences plain: whole, and carrying only the size cap", () => {
    for (const sentence of Object.values(IMPORT_SENTENCES)) {
      expect(sentence).toMatch(/\.$/);
      expect(sentence.replace(/20 MB/, "")).not.toMatch(/\d/);
    }
    expect(IMPORT_SENTENCES.tooLarge).toContain("20 MB");
  });
});

describe("readRouteFile", () => {
  const line = JSON.stringify({
    type: "LineString",
    coordinates: [
      [150.1, -33.1],
      [150.3, -33.2],
    ],
  });

  it("names a .json .geojson, which is what the API takes", () => {
    expect(readRouteFile("Ridge.JSON", line)).toEqual({
      fileName: "Ridge.geojson",
      mediaType: "application/geo+json",
    });
    expect(readRouteFile("ridge.geojson", line).fileName).toBe("ridge.geojson");
  });

  // Mutation: drop the line count, and a file of points fills a route slot.
  it.each([
    ["ridge.kmz", line, IMPORT_ERRORS.kmzNotAttachable],
    ["ridge.pdf", line, IMPORT_ERRORS.unsupportedExtension],
    ["ridge.json", "{}", IMPORT_ERRORS.unparseable],
    [
      "camp.geojson",
      JSON.stringify({ type: "Point", coordinates: [150.1, -33.1] }),
      IMPORT_ERRORS.noLine,
    ],
  ])("refuses %s", (name, text, error) => {
    expect(() => readRouteFile(name, text)).toThrow(error);
  });
});

describe("a point's details", () => {
  const points = (name: string, text: string) =>
    parseVectorImport(name, text).features.map((f) => f.properties.details);

  // Mutation that turns it red: drop `wpt.cmt` from xmlNotes in parseGpx.
  it("reads a GPX desc and cmt, each once", () => {
    const wpt = (body: string) => `<wpt lat="-33.5" lon="150.5">${body}</wpt>`;
    expect(
      points(
        "a.gpx",
        `<gpx>${wpt("<desc>Two anchors</desc><cmt>Two anchors</cmt>")}${wpt("<desc>A</desc><cmt>B &amp; C</cmt>")}${wpt("")}</gpx>`,
      ),
    ).toEqual([{ notes: "Two anchors" }, { notes: "A\nB & C" }, undefined]);
  });

  // Mutation that turns it red: return `text` unchanged from plainText.
  it("turns a KML HTML description into text, keeping links", () => {
    const description =
      "<![CDATA[<div>Deep <b>pool</b>&nbsp;below.</div><script>alert(1)</script>" +
      '<p><a href="https://example.com/x">Notes</a> <a href="javascript:alert(1)">no</a> &#60;3</p>]]>';
    expect(
      points(
        "a.kml",
        `<kml><Placemark><description>${description}</description><Point><coordinates>150.5,-33.5</coordinates></Point></Placemark></kml>`,
      ),
    ).toEqual([
      { notes: "Deep pool below.\nNotes (https://example.com/x) no <3" },
    ]);
  });

  // Mutation that turns it red: take only a quoted href in keepLinkAddresses, or
  // only a label with no tag in it.
  it.each([
    [
      '<a href="https://example.com/x"><b>Topo</b></a>',
      "Topo (https://example.com/x)",
    ],
    [
      '<a href="https://example.com/x"><img src="p.png"></a>',
      "https://example.com/x",
    ],
    ["<a href=https://example.com/x>Topo</a>", "Topo (https://example.com/x)"],
    ["<a href='javascript:alert(1)'><i>no</i></a>", "no"],
    [
      '<p><a href="https://example.com/x">https://example.com/x</a></p>',
      "https://example.com/x",
    ],
  ])("keeps the address of %s", (html, text) => {
    expect(plainText(html)).toBe(text);
  });

  // Mutation that turns it red: drop `|$` from the script pattern, or take
  // any run of spaces in the line-end pattern and collapse spaces after it.
  it.each([
    ['<a href="https://example.com">', 200_000],
    ["<script>", 200_000],
    ["<style>", 200_000],
    ["<a ", 200_000],
    // Stripped tags leave one long run of spaces: longer, to tell it apart.
    ["<b></b> ", 1_000_000],
  ])("takes linear time over many %s", (piece, length) => {
    const started = Date.now();
    plainText(`<p>${piece.repeat(length / piece.length)}`);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  // Mutation that turns it red: drop the HTML_TAG early return from plainText.
  it("leaves plain text with angle brackets as it is", () => {
    expect(plainText("depth <name> 2 < 3\nnext")).toBe(
      "depth <name> 2 < 3\nnext",
    );
  });

  // Mutation that turns it red: keep any url in geoJsonDetails.
  it("takes only well-shaped GeoJSON properties", () => {
    const feature = (properties: unknown) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [150.5, -33.5] },
      properties,
    });
    expect(
      points(
        "a.geojson",
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            feature({ description: "<p>Hi</p>" }),
            feature({
              notes: 7,
              altNames: [" A ", 3, null, "A"],
              sources: [
                null,
                "x",
                { label: "Bad", url: "javascript:alert(1)" },
                { label: "Bare", url: "example.com" },
              ],
              fields: { _sources: "x", ok: true, nested: {} },
            }),
            feature({ altNames: {}, sources: "x", fields: [1] }),
          ],
        }),
      ),
    ).toEqual([
      { notes: "Hi" },
      {
        notes: "7",
        altNames: ["A"],
        sources: [
          ["Bad", ""],
          ["Bare", "https://example.com"],
        ],
        fields: { ok: true },
      },
      undefined,
    ]);
  });

  // Mutation: keep a file's sources as they come, and the API refuses the whole
  // Place when Logjam GPS syncs it.
  it("cuts a file's sources to what the API takes", () => {
    const [details] = points(
      "a.geojson",
      JSON.stringify({
        type: "Feature",
        geometry: { type: "Point", coordinates: [150.5, -33.5] },
        properties: {
          sources: [
            { label: "L".repeat(SOURCE_LABEL_MAX + 1), url: "a.example/x" },
            {
              label: "Long",
              url: `https://a.example/${"x".repeat(SOURCE_URL_MAX)}`,
            },
            ...Array.from({ length: SOURCES_MAX }, (_, i) => ({
              label: `Source ${i}`,
              url: "",
            })),
          ],
        },
      }),
    );
    const sources = details?.sources ?? [];
    expect(sources).toHaveLength(SOURCES_MAX);
    expect(sources[0]).toEqual([
      "L".repeat(SOURCE_LABEL_MAX),
      "https://a.example/x",
    ]);
    expect(sources[1]).toEqual(["Long", ""]);
    expect(
      sourceRowsError(sources.map(([label, url]) => ({ label, url }))),
    ).toBeNull();
  });
});
