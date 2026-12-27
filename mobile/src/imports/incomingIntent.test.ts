import { describe, expect, it } from "vitest";

import appJson from "../../app.json";
import {
  classifyIncomingBytes,
  cleanDisplayName,
  isFileIntentUrl,
  syntheticNameFor,
} from "./incomingIntent";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("classifyIncomingBytes", () => {
  it("detects PDF by magic", () => {
    expect(classifyIncomingBytes(bytes("%PDF-1.7\n…"))).toBe("pdf");
  });

  it("detects KMZ (zip) by magic", () => {
    expect(
      classifyIncomingBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0])),
    ).toBe("kmz");
  });

  it("detects GPX and KML by XML root element, past the prolog", () => {
    expect(
      classifyIncomingBytes(
        bytes('<?xml version="1.0"?>\n<!-- c -->\n<gpx version="1.1">'),
      ),
    ).toBe("gpx");
    expect(
      classifyIncomingBytes(
        bytes(
          '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2">',
        ),
      ),
    ).toBe("kml");
  });

  it("detects GeoJSON by leading brace", () => {
    expect(classifyIncomingBytes(bytes('  {"type":"FeatureCollection"}'))).toBe(
      "geojson",
    );
  });

  it("rejects unknown content and tiny buffers", () => {
    expect(classifyIncomingBytes(bytes("hello world"))).toBeNull();
    expect(
      classifyIncomingBytes(bytes("<html><body>no</body></html>")),
    ).toBeNull();
    expect(classifyIncomingBytes(new Uint8Array([1, 2]))).toBeNull();
  });

  it("synthetic names end in the parser-dispatching extension", () => {
    expect(syntheticNameFor("gpx")).toMatch(/\.gpx$/);
    expect(syntheticNameFor("kmz")).toMatch(/\.kmz$/);
  });

  it("keeps the sender's name, under the sniffed extension", () => {
    expect(syntheticNameFor("gpx", cleanDisplayName("Loop walk.xml"))).toBe(
      "Loop walk.gpx",
    );
  });
});

// Red if the name keeps a path, a control or direction character or a
// leading dot, or is not capped.
it("cleanDisplayName treats the sender's name as hostile", () => {
  expect(cleanDisplayName("../../databases/a\\b\u202e\n.Creek.gpx")).toBe(
    "b.Creek",
  );
  expect(cleanDisplayName("..hidden")).toBe("hidden");
  expect(cleanDisplayName("x".repeat(500))).toHaveLength(100);
  expect(cleanDisplayName("/.pdf")).toBeNull();
  expect(cleanDisplayName(null)).toBeNull();
});

// Red if `isFileIntentUrl` accepts file:// again.
it("takes content:// only", () => {
  expect(isFileIntentUrl("content://other.app/1")).toBe(true);
  expect(isFileIntentUrl("file:///data/data/earth.logjam.gps/x.gpx")).toBe(
    false,
  );
  expect(isFileIntentUrl("logjam://place/1")).toBe(false);
});

// Red if a type is added to VIEW or SEND alone, or one is added that would
// offer Logjam GPS for every photo or text share.
it("app.json offers the same file types to Open with and to Share", () => {
  const types = (action: string) =>
    appJson.expo.android.intentFilters
      .filter((filter) => filter.action === action)
      .flatMap((filter) => filter.data.map((d) => d.mimeType));
  expect(types("VIEW").length).toBeGreaterThan(5);
  expect(types("SEND")).toEqual(types("VIEW"));
  for (const type of types("SEND")) {
    expect(type).not.toMatch(/\*|^image\/|^video\/|^text\/plain$/);
  }
});
