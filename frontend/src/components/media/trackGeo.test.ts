import { afterEach, describe, it, expect, vi } from "vitest";
import {
  clearTrackTexts,
  fetchTrackText,
  parseTrackGeoJSON,
  trackGeoCacheKey,
} from "./trackGeo";

const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test">
  <trk><name>Test</name><trkseg>
    <trkpt lat="-33.70" lon="150.30"></trkpt>
    <trkpt lat="-33.71" lon="150.31"></trkpt>
  </trkseg></trk>
</gpx>`;

const KML = `<?xml version="1.0"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
  <LineString><coordinates>150.30,-33.70 150.31,-33.71</coordinates></LineString>
</Placemark></Document></kml>`;

const GEOJSON = JSON.stringify({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name: "Imported" },
      geometry: {
        type: "LineString",
        coordinates: [
          [150.3, -33.7],
          [150.31, -33.71],
        ],
      },
    },
    { type: "Feature", properties: {}, geometry: null },
  ],
});

describe("parseTrackGeoJSON", () => {
  it("parses GPX into a LineString feature tagged with colour + placeId", () => {
    const fc = parseTrackGeoJSON(GPX, "#e6194b", { placeId: "place-1" });
    expect(fc.type).toBe("FeatureCollection");
    const line = fc.features.find((f) => f.geometry.type === "LineString");
    expect(line).toBeTruthy();
    expect(line?.properties?.color).toBe("#e6194b");
    expect(line?.properties?.placeId).toBe("place-1");
  });

  it("parses KML into a LineString feature tagged with colour + placeId", () => {
    const fc = parseTrackGeoJSON(KML, "#3cb44b", { placeId: "place-2" });
    const line = fc.features.find((f) => f.geometry.type === "LineString");
    expect(line).toBeTruthy();
    expect(line?.properties?.color).toBe("#3cb44b");
    expect(line?.properties?.placeId).toBe("place-2");
  });

  it("keeps every point of a GPX track whose points have times and some lack them", () => {
    // @tmcw/togeojson 7.1.4 pads per-point arrays (coordinateProperties.times)
    // with null; the map draws only the geometry, so the line must be whole.
    const timed = `<?xml version="1.0"?>
<gpx version="1.1" creator="test"><trk><name>Timed</name><trkseg>
  <trkpt lat="-33.70" lon="150.30"><time>2026-01-01T00:00:00Z</time></trkpt>
  <trkpt lat="-33.71" lon="150.31"></trkpt>
  <trkpt lat="-33.72" lon="150.32"><time>2026-01-01T00:02:00Z</time></trkpt>
</trkseg></trk></gpx>`;
    const fc = parseTrackGeoJSON(timed, "#e6194b", { placeId: "place-3" });
    const line = fc.features.find((f) => f.geometry.type === "LineString");
    expect(line?.geometry).toEqual({
      type: "LineString",
      coordinates: [
        [150.3, -33.7],
        [150.31, -33.71],
        [150.32, -33.72],
      ],
    });
    expect(line?.properties?.placeId).toBe("place-3");
  });

  // Mutation: drop `splitFeatureAtGaps` from `parseTrackGeoJSON`.
  it("marks the stretch of a recording with no points, colour and ids kept", () => {
    const recording = `<?xml version="1.0"?>
<gpx version="1.1" creator="Logjam"><trk><name>Slot</name><trkseg>
  <trkpt lat="-33.700" lon="150.30"><time>2026-01-01T00:00:00Z</time></trkpt>
  <trkpt lat="-33.701" lon="150.30"><time>2026-01-01T00:01:00Z</time></trkpt>
  <trkpt lat="-33.704" lon="150.30"><time>2026-01-01T00:14:00Z</time></trkpt>
  <trkpt lat="-33.705" lon="150.30"><time>2026-01-01T00:15:00Z</time></trkpt>
</trkseg></trk></gpx>`;
    const { features } = parseTrackGeoJSON(recording, "#e6194b", {
      mediaId: "media-1",
    });
    expect(features).toHaveLength(2);
    expect(features[0]!.properties).not.toHaveProperty("gap");
    expect(features[1]!.properties).toMatchObject({
      gap: true,
      color: "#e6194b",
      mediaId: "media-1",
    });
    expect(features[1]!.geometry).toEqual({
      type: "MultiLineString",
      coordinates: [
        [
          [150.3, -33.701],
          [150.3, -33.704],
        ],
      ],
    });
  });

  it("parses a GeoJSON FeatureCollection tagged with colour + mediaId", () => {
    const fc = parseTrackGeoJSON(GEOJSON, "#42d4f4", { mediaId: "media-1" });
    const line = fc.features.find((f) => f.geometry.type === "LineString");
    expect(line).toBeTruthy();
    expect(line?.properties?.color).toBe("#42d4f4");
    expect(line?.properties?.mediaId).toBe("media-1");
    // A feature with no geometry is dropped, not rendered as a hole.
    expect(fc.features).toHaveLength(1);
  });

  it("wraps a bare GeoJSON geometry into a stamped feature", () => {
    const fc = parseTrackGeoJSON(
      '{"type":"LineString","coordinates":[[150.3,-33.7],[150.31,-33.71]]}',
      null,
      { mediaId: "media-2" },
    );
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties?.mediaId).toBe("media-2");
  });

  it("throws on unparseable JSON rather than returning an empty collection", () => {
    expect(() =>
      parseTrackGeoJSON("{ not json", null, { mediaId: "m" }),
    ).toThrow(/not valid GeoJSON/);
    expect(() =>
      parseTrackGeoJSON('{"type":"Nope"}', null, { mediaId: "m" }),
    ).toThrow(/not valid GeoJSON/);
  });

  it("throws on JSON that is not GeoJSON at all", () => {
    expect(() =>
      parseTrackGeoJSON('{"hello":"world"}', null, { mediaId: "m" }),
    ).toThrow(/not valid GeoJSON/);
  });

  it("throws on an unrecognised root element", () => {
    expect(() =>
      parseTrackGeoJSON("<foo></foo>", null, { placeId: "c" }),
    ).toThrow(/Unrecognised track format/);
  });
});

describe("trackGeoCacheKey", () => {
  const entry = { mediaId: "m1", color: "#e6194b", stamp: { mediaId: "m1" } };

  // The colour is baked into the parsed features, so recolouring busts the cached entry.
  it("changes when the file's colour changes", () => {
    expect(trackGeoCacheKey(entry)).not.toBe(
      trackGeoCacheKey({ ...entry, color: "#469990" }),
    );
  });

  it("keeps a linked file's two layers apart", () => {
    expect(trackGeoCacheKey(entry)).not.toBe(
      trackGeoCacheKey({ ...entry, stamp: { placeId: "p1" } }),
    );
  });
});

describe("fetchTrackText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearTrackTexts();
  });

  // Map.tsx logs this error. Mutation: put the URL in the thrown message.
  it("fails with the status only, never the presigned URL or its filename", async () => {
    const url =
      "https://s3.example/media/Secret%20Creek.gpx?X-Amz-Signature=abc";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 403 })),
    );
    const err: Error = await fetchTrackText("m1", () => url).catch((e) => e);
    expect(err.message).toBe("Couldn't fetch track (403)");
  });
});
