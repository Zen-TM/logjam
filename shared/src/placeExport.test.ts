import { describe, expect, it } from "vitest";

import type { TPlace } from "./apiTypes.js";
import {
  buildPlaceExport,
  PLACE_EXPORT_FORMATS,
  PLACE_TYPE_HEADER,
} from "./placeExport.js";
import {
  importContents,
  planImport,
  plannedPlaceDetails,
} from "./importSplit.js";
import { parseVectorImport } from "./vectorImport.js";

const place = {
  id: "p1",
  name: 'Made "up", Canyon',
  latitude: -33.5,
  longitude: 150.3,
  altNames: [],
  notes: "=1+1",
  fieldValues: { hours: 4 },
  updatedAt: "2026-06-01T00:00:00.000Z",
} as unknown as TPlace;

// The builder both clients write files from. Red when a format loses its
// mime type or its filename extension, or when the CSV stops quoting a cell
// that holds a quote or a comma (the cell would split into two columns).
describe("buildPlaceExport", () => {
  it("names each format's file after the place and gives it its mime type", () => {
    const files = PLACE_EXPORT_FORMATS.map(({ value }) =>
      buildPlaceExport([place], value),
    );
    expect(files.map((file) => file.filename)).toEqual([
      "logjam-made-up-canyon.gpx",
      "logjam-made-up-canyon.kml",
      "logjam-made-up-canyon.geojson",
      "logjam-made-up-canyon.csv",
    ]);
    expect(files.map((file) => file.mimeType)).toEqual([
      "application/gpx+xml",
      "application/vnd.google-earth.kml+xml",
      "application/geo+json",
      "text/csv",
    ]);
  });

  it("quotes a CSV cell with a quote or comma and defuses a formula", () => {
    const { content } = buildPlaceExport([place], "csv");
    const [header, row] = content.split("\r\n");
    expect(header.startsWith("name,latitude,longitude,altNames,notes")).toBe(
      true,
    );
    expect(row.startsWith('"Made ""up"", Canyon",-33.5,150.3,,\'=1+1')).toBe(
      true,
    );
  });

  // Mutation: write `String(value)` for every field in `placesToCsv`: the ACA
  // cells read 5 and 3 where the words are C2 and R, and a field with no
  // words (`hours`) is the one that must stay a number.
  it("writes a field that has words as its word and any other as its number", () => {
    const aca = {
      ...place,
      name: "Plain",
      fieldValues: { hours: 4, aca_water: 5, aca_risk: 3 },
    } as unknown as TPlace;
    const [header, row] = buildPlaceExport([aca], "csv").content.split("\r\n");
    const at = (key: string) => row.split(",")[header.split(",").indexOf(key)];
    expect(at("attr:aca_water")).toBe("C2");
    expect(at("attr:aca_risk")).toBe("R");
    expect(at("attr:hours")).toBe("4");
  });
});

// Mutation: write the grade as `Grade:` (a user field labelled "Grade" would
// then collide), stop skipping the three keys, or drop the partial case.
// Mutation that turns it red: drop a format's points.
describe("a place's points in an export", () => {
  const withPoints = {
    ...place,
    points: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Abseil <1>",
        latitude: -33.51,
        longitude: 150.31,
        note: "tree on the left",
      },
    ],
  };

  it.each([["gpx"], ["kml"], ["geojson"]] as const)("%s", (format) => {
    const { content } = buildPlaceExport([withPoints], format);
    expect(content).toContain("tree on the left");
    expect(content).toContain("150.31");
    // The point's own id stays home.
    expect(content).not.toContain(withPoints.points[0].id);
  });
});

describe.each([["gpx"], ["kml"]] as const)("%s description", (format) => {
  it.each([
    [{ v_grade: 3, a_grade: 4, commitment: 3 }, "Canyon grade: v3a4III"],
    [{ a_grade: 2 }, "Canyon grade: a2"],
  ])("writes %j as one line, not three", async (fieldValues, line) => {
    const { content } = buildPlaceExport(
      [{ ...place, fieldValues } as unknown as TPlace],
      format,
    );
    expect(content).toContain(line);
    for (const key of ["v_grade", "a_grade", "commitment"])
      expect(content).not.toContain(`${key}:`);
  });
});

// Mutation: drop PLACE_TYPE_HEADER from CSV_COLUMNS, or from CSV_TEXT_COLUMNS
// (a type named `=Hut` would then reach a spreadsheet unguarded).
describe("buildPlaceExport, CSV place type", () => {
  const types = [
    { id: "t-camp", name: "Campsite" },
    { id: "t-formula", name: "=Hut" },
  ];
  const typed = (placeTypeId: string) =>
    ({
      ...place,
      name: "Gully",
      notes: "",
      fieldValues: {},
      placeTypeId,
    }) as TPlace;

  it("names each place's type after the sources column, guarded, empty when unknown", () => {
    const { content } = buildPlaceExport(
      [typed("t-camp"), typed("t-formula"), typed("gone")],
      "csv",
      [],
      types,
    );
    const lines = content.split("\r\n");
    expect(lines[0].split(",").slice(0, 7)).toEqual([
      "name",
      "latitude",
      "longitude",
      "altNames",
      "notes",
      "sources",
      PLACE_TYPE_HEADER,
    ]);
    expect(lines.slice(1).map((line) => line.split(",").pop())).toEqual([
      "Campsite",
      "'=Hut",
      "",
    ]);
  });
});

describe("export then import", () => {
  const exported = {
    ...place,
    name: "Made-up Falls",
    altNames: ["Pretend Falls"],
    notes: 'Two anchors.\n<b>Kept as typed</b> ]]> & "quoted"',
    fieldValues: {
      hours: 4,
      _sources: [["Example", "https://example.com/a"]],
    },
  } as unknown as TPlace;
  const imported = (format: "gpx" | "kml" | "geojson") => {
    const { content, filename } = buildPlaceExport([exported], format);
    const parsed = parseVectorImport(filename, content);
    return planImport(
      importContents(parsed),
      { ways: "none", waypoints: "places" },
      "f",
    ).places[0];
  };

  // Mutation: drop any of altNames, notes, sources or fields from
  // geoJsonDetails.
  it("brings a GeoJSON export's place back whole", () => {
    expect(
      plannedPlaceDetails(imported("geojson"), [
        { key: "hours", label: "Hours", type: "float" },
      ]),
    ).toEqual({
      altNames: exported.altNames,
      notes: exported.notes,
      fieldValues: exported.fieldValues,
    });
  });

  // Mutation: drop `placemark.description` from collectPlacemarks.
  it.each(["gpx", "kml"] as const)("keeps a %s export's text as notes", (f) => {
    const { notes } = imported(f);
    expect(notes).toContain("Also known as: Pretend Falls");
    expect(notes).toContain("Sources: Example (https://example.com/a)");
  });
});
