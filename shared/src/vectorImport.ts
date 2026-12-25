// Vector file import parsers: GPX / KML / GeoJSON → GeoJSON
// features for a MapLibre ShapeSource. Pure text-in → features-out; all file
// and picker I/O (and KMZ unzipping) lives in the caller.
//
// PRIVACY: imported files are the user's own track/waypoint data — parse
// errors are STATIC strings and must never echo file content or coordinate
// values (test: shared/src/vectorImport.test.ts).
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { messageFromError } from "./apiErrors.js";
import {
  MEDIA_SIZE_CAPS,
  MEDIA_EXTENSION_BY_MIME,
  TRACK_MIME_TYPES,
} from "./media.js";
import { t } from "./i18n.js";
import {
  PLACE_MAX_ALT_NAMES,
  PLACE_NAME_MAX_LENGTH,
} from "./placeValidation.js";
import { fitSources, isHttpUrl, type SourcePair } from "./placeSources.js";
import { isInternalFieldValueKey } from "./placeTypes.js";

export type ImportedPosition = number[]; // [lon, lat] or [lon, lat, ele]

export type ImportedGeometry =
  | { type: "Point"; coordinates: ImportedPosition }
  | { type: "MultiPoint"; coordinates: ImportedPosition[] }
  | { type: "LineString"; coordinates: ImportedPosition[] }
  | { type: "MultiLineString"; coordinates: ImportedPosition[][] }
  | { type: "Polygon"; coordinates: ImportedPosition[][] }
  | { type: "MultiPolygon"; coordinates: ImportedPosition[][][] };

/** What a point says about itself besides its name. Untrusted text from a file. */
export type ImportedPointDetails = {
  notes?: string;
  /** These three are what Logjam's own GeoJSON export holds (placeExport.ts). */
  altNames?: string[];
  sources?: SourcePair[];
  /** Attribute values by key, not yet checked against any place type. */
  fields?: Record<string, string | number | boolean>;
};

export type ImportedFeature = {
  type: "Feature";
  geometry: ImportedGeometry;
  properties: {
    name?: string;
    /** Points only. */
    details?: ImportedPointDetails;
    /**
     * Per-vertex times, ISO 8601, parallel to a line's `coordinates`. The
     * `coordTimes` name is the togeojson/Mapbox convention rather than
     * anything in the GeoJSON spec — the spec has no place for them, and
     * inventing a third name would only make the file less readable elsewhere.
     *
     * Present ONLY when every vertex of the line carried a `<time>`. A
     * part-timed line is worse than an untimed one: it yields a duration over
     * the timed stretch and a distance over all of it, and any speed derived
     * from the pair belongs to neither (see computeTrackDetail).
     */
    coordTimes?: string[];
    /**
     * Which track of the file a line or area came from, counted from 0: a GPX
     * `<trk>` or `<rte>`, a KML Placemark, a GeoJSON Feature. A GPX track
     * paused into several `<trkseg>`s is several lines with one `track`, so
     * "one Way per track" never splits a walk at its pauses. Absent on points.
     */
    track?: number;
  };
};

export type VectorImportResult = {
  /** Document/track-level name when the file carries one. */
  name: string | null;
  features: ImportedFeature[];
  /** [west, south, east, north] over every position in the file. */
  bbox: [number, number, number, number];
  stats: { points: number; lines: number; polygons: number; positions: number };
};

// Guardrail against pathological files locking up a phone. A dense all-day
// GPS track is ~10-100k points; half a million positions is nowhere near a
// legitimate personal-track import.
export const MAX_IMPORT_POSITIONS = 500_000;

export const IMPORT_ERRORS = {
  unparseable: "File could not be parsed",
  invalidCoordinates: "File contains invalid coordinates",
  noFeatures: "No mappable features found in the file",
  tooManyPositions: "File has too many points to import",
  // Checked before the file is read, not after: the whole file goes into one JS
  // string, so "too big" has to be answerable from a stat.
  tooLarge: "File is too large to import",
  unsupportedExtension: "Unsupported file type — use GPX, KML, or GeoJSON",
  // A route file only (`readRouteFile`).
  kmzNotAttachable: "A KMZ is not attachable",
  noLine: "No line found in the file",
} as const;

/**
 * What each `IMPORT_ERRORS` message says to the user. The constants are for
 * code and the corpus goldens; these are the sentences a client shows.
 */
export const IMPORT_SENTENCES: Record<keyof typeof IMPORT_ERRORS, string> = {
  unparseable: t`We couldn't read that file. Check that it opens in another app.`,
  invalidCoordinates: t`That file has a point in an impossible place. Try exporting it again.`,
  noFeatures: t`There's no line or point in that file to show on the map.`,
  tooManyPositions: t`That file has too many points. Try saving a shorter section.`,
  tooLarge: t`That file is over ${MEDIA_SIZE_CAPS.track / 1024 / 1024} MB. Try saving a shorter section.`,
  unsupportedExtension: t`That file isn't a GPX, KML, KMZ or GeoJSON file.`,
  kmzNotAttachable: t`A KMZ can't be attached here. Use a GPX, KML or GeoJSON file.`,
  noLine: t`There's no line in that file to draw on the map.`,
};

/**
 * What to tell the user when an import failed: the parser's own failures in
 * `IMPORT_SENTENCES`, anything else through `messageFromError`.
 */
export function importFailureMessage(err: unknown, fallback: string): string {
  const key = (
    Object.keys(IMPORT_ERRORS) as (keyof typeof IMPORT_ERRORS)[]
  ).find((each) => err instanceof Error && err.message === IMPORT_ERRORS[each]);
  return key ? IMPORT_SENTENCES[key] : messageFromError(err, fallback);
}

// ── shared helpers ──────────────────────────────────────────────────────────

function assertValidPosition(position: ImportedPosition): void {
  // Guard against structurally bad GeoJSON (e.g. non-array coordinates) escaping
  // as a raw TypeError; errors out of this module are static IMPORT_ERRORS.
  if (!Array.isArray(position))
    throw new Error(IMPORT_ERRORS.invalidCoordinates);
  const [lon, lat] = position;
  if (
    typeof lon !== "number" ||
    typeof lat !== "number" ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    throw new Error(IMPORT_ERRORS.invalidCoordinates);
  }
}

/** Nesting depth is part of a GeoJSON geometry's validity: prevents a Polygon
 * whose coordinates are a bare position from iterating a number and escaping
 * as a raw TypeError. */
function asNested<T>(value: T[]): T[] {
  if (!Array.isArray(value)) throw new Error(IMPORT_ERRORS.invalidCoordinates);
  return value;
}

function* positionsOf(geometry: ImportedGeometry): Generator<ImportedPosition> {
  switch (geometry.type) {
    case "Point":
      yield geometry.coordinates;
      break;
    case "MultiPoint":
    case "LineString":
      yield* asNested(geometry.coordinates);
      break;
    case "MultiLineString":
    case "Polygon":
      for (const ring of asNested(geometry.coordinates)) yield* asNested(ring);
      break;
    case "MultiPolygon":
      for (const polygon of asNested(geometry.coordinates))
        for (const ring of asNested(polygon)) yield* asNested(ring);
      break;
  }
}

function finalize(
  name: string | null,
  parsed: ImportedFeature[],
): VectorImportResult {
  // A GeoJSON geometry may hold no position at all. Dropped here rather than
  // drawn as nothing: a track with no positions would become an empty Way
  // when the file is split (importSplit.ts), which the parser then refuses.
  const features = parsed.filter((feature) => {
    for (const _ of positionsOf(feature.geometry)) return true;
    return false;
  });
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let positions = 0;
  let points = 0;
  let lines = 0;
  let polygons = 0;
  for (const feature of features) {
    const t = feature.geometry.type;
    if (t === "Point" || t === "MultiPoint") points++;
    else if (t === "LineString" || t === "MultiLineString") lines++;
    else polygons++;
    for (const position of positionsOf(feature.geometry)) {
      assertValidPosition(position);
      positions++;
      if (positions > MAX_IMPORT_POSITIONS) {
        throw new Error(IMPORT_ERRORS.tooManyPositions);
      }
      const [lon, lat] = position;
      if (lon < west) west = lon;
      if (lat < south) south = lat;
      if (lon > east) east = lon;
      if (lat > north) north = lat;
    }
  }
  if (positions === 0) throw new Error(IMPORT_ERRORS.noFeatures);
  return {
    name,
    features,
    bbox: [west, south, east, north],
    stats: { points, lines, polygons, positions },
  };
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value: unknown): string | null {
  // An element with attributes parses to an object holding its text as #text.
  if (value && typeof value === "object" && "#text" in value)
    value = (value as Record<string, unknown>)["#text"];
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

const HTML_TAG =
  /<\/?(?:a|b|i|u|p|br|hr|div|span|em|strong|font|center|img|table|tbody|tr|td|th|ul|ol|li|h[1-6]|html|head|body)\b[^<>]*>/i;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * A description as plain text: KML ones are often HTML. Text with no HTML tag
 * is returned as it is. A link keeps its address. No DOM, so Hermes runs it.
 * Every step is linear: the text is a stranger's file.
 */
export function plainText(text: string): string {
  if (!HTML_TAG.test(text)) return text;
  return (
    keepLinkAddresses(
      text
        // An unclosed one runs to the end, as in a browser.
        .replace(/<(script|style)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
        .replace(/\s+/g, " "),
    )
      .replace(
        /<(?:br|hr)\b[^<>]*>|<\/(?:p|div|tr|li|table|h[1-6])\s*>/gi,
        "\n",
      )
      .replace(/<\/t[dh]\s*>/gi, " ")
      .replace(/<\/?[a-z!][^<>]*>/gi, "")
      .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
        if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
        const code =
          name[1].toLowerCase() === "x"
            ? parseInt(name.slice(2), 16)
            : Number(name.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      })
      // Runs of spaces go first, or the line-end pattern is quadratic on one.
      .replace(/ {2,}/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/** Each link's http(s) address written after its label, whatever it holds. */
function keepLinkAddresses(html: string): string {
  let url = "";
  let labelStart = 0;
  return html.replace(
    /<(\/?)a\b([^<>]*)>/gi,
    (tag, close: string, attributes: string, at: number) => {
      if (!close) {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i.exec(
          attributes,
        );
        url = href?.[1] ?? href?.[2] ?? href?.[3] ?? "";
        labelStart = at + tag.length;
        return "";
      }
      const link = url;
      url = "";
      if (!isHttpUrl(link)) return "";
      const label = html
        .slice(labelStart, at)
        .replace(/<[^<>]*>/g, "")
        .trim();
      if (label === link) return "";
      return label ? ` (${link})` : ` ${link} `;
    },
  );
}

/** `details` as a feature's properties hold it: absent when it says nothing. */
function withDetails(details: ImportedPointDetails): {
  details?: ImportedPointDetails;
} {
  return Object.keys(details).length > 0 ? { details } : {};
}

/** A point's notes from its description elements, each said once. */
function xmlNotes(...elements: unknown[]): { details?: ImportedPointDetails } {
  const texts = elements
    .map((element) => plainText(textOf(element) ?? ""))
    .filter((text) => text !== "");
  return withDetails(
    texts.length > 0 ? { notes: [...new Set(texts)].join("\n") } : {},
  );
}

function makeXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    removeNSPrefix: true,
    // Keep every leaf as string — trkpt lat/lon parse to number explicitly.
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
  });
}

// ── GPX ─────────────────────────────────────────────────────────────────────

type GpxPoint = {
  "@_lat"?: string;
  "@_lon"?: string;
  ele?: string;
  time?: string;
  desc?: unknown;
  cmt?: unknown;
};

function gpxPosition(pt: GpxPoint): ImportedPosition {
  const lon = Number(pt["@_lon"]);
  const lat = Number(pt["@_lat"]);
  const ele = pt.ele != null ? Number(pt.ele) : null;
  const position =
    ele != null && Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat];
  assertValidPosition(position);
  return position;
}

/**
 * A trkpt's `<time>`, normalised to ISO 8601, or null.
 *
 * Round-tripped through Date rather than passed along verbatim: GPX in the
 * wild carries local-offset stamps ("2026-08-17T09:14:03+10:00") and the
 * occasional unparseable one, and a consumer that does `Date.parse` on the
 * stored string should never be the first thing to discover that. A bad or
 * missing stamp drops the whole line's times (see `gpxCoordTimes`) rather
 * than producing a series with a hole in it.
 */
function gpxTime(pt: GpxPoint): string | null {
  if (pt.time == null) return null;
  const parsed = Date.parse(String(pt.time));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** The line's per-vertex times, or undefined unless EVERY vertex had one. */
function gpxCoordTimes(pts: GpxPoint[]): string[] | undefined {
  if (pts.length === 0) return undefined;
  const times: string[] = [];
  for (const pt of pts) {
    const time = gpxTime(pt);
    if (time == null) return undefined;
    times.push(time);
  }
  return times;
}

/**
 * fast-xml-parser's XMLParser does NOT validate — it never throws on a
 * mismatched, unclosed or crossed tag. Without explicit validation, a GPX
 * truncated mid-download would parse as a shorter track: a route that stops
 * in the middle of a place, with nothing on screen to say so.
 */
function parseXmlStrict(text: string): Record<string, unknown> {
  if (XMLValidator.validate(text) !== true) {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  try {
    return makeXmlParser().parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
}

/** Parse GPX 1.0/1.1: wpt → Point, trk/trkseg → LineString, rte → LineString. */
export function parseGpx(text: string): VectorImportResult {
  const root = parseXmlStrict(text);
  const gpx = root.gpx as Record<string, unknown> | undefined;
  if (gpx == null) throw new Error(IMPORT_ERRORS.unparseable);

  const features: ImportedFeature[] = [];

  for (const wpt of asArray(gpx.wpt as GpxPoint | GpxPoint[])) {
    const name = textOf((wpt as Record<string, unknown>).name);
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: gpxPosition(wpt) },
      properties: {
        ...(name ? { name } : {}),
        ...xmlNotes(wpt.desc, wpt.cmt),
      },
    });
  }

  let track = 0;
  type GpxTrk = { name?: string; trkseg?: unknown };
  for (const trk of asArray(gpx.trk as GpxTrk | GpxTrk[])) {
    const name = textOf(trk.name);
    let drew = false;
    for (const seg of asArray(trk.trkseg as Record<string, unknown>[])) {
      const trkpts = asArray(seg?.trkpt as GpxPoint | GpxPoint[]);
      const pts = trkpts.map(gpxPosition);
      if (pts.length === 0) continue;
      // A recorded track is the one import that can carry a clock, so it is
      // the one that keeps it: with times the importer's stats gain moving
      // time and pace, without them it still has distance and climb.
      const coordTimes = gpxCoordTimes(trkpts);
      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: pts },
        properties: {
          ...(name ? { name } : {}),
          ...(coordTimes ? { coordTimes } : {}),
          track,
        },
      });
      drew = true;
    }
    if (drew) track++;
  }

  type GpxRte = { name?: string; rtept?: unknown };
  for (const rte of asArray(gpx.rte as GpxRte | GpxRte[])) {
    const name = textOf(rte.name);
    const pts = asArray(rte.rtept as GpxPoint | GpxPoint[]).map(gpxPosition);
    if (pts.length === 0) continue;
    features.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: pts },
      properties: { ...(name ? { name } : {}), track: track++ },
    });
  }

  const meta = gpx.metadata as Record<string, unknown> | undefined;
  // Document name: metadata, else the first track's name (a lone waypoint
  // label like "Car park" is a bad title for a track file), else anything.
  const docName =
    textOf(meta?.name) ??
    features.find((f) => f.geometry.type === "LineString")?.properties.name ??
    features[0]?.properties.name ??
    null;
  return finalize(docName, features);
}

// ── KML ─────────────────────────────────────────────────────────────────────

/** "lon,lat[,alt] lon,lat[,alt] …" (whitespace-separated tuples). */
function kmlCoordinates(text: string): ImportedPosition[] {
  const positions: ImportedPosition[] = [];
  for (const tuple of text.trim().split(/\s+/)) {
    if (tuple === "") continue;
    const rawParts = tuple.split(",");
    // Number("") is 0; prevent a trailing comma from fabricating sea-level
    // altitude.
    if (rawParts.some((part) => part.trim() === "")) {
      throw new Error(IMPORT_ERRORS.invalidCoordinates);
    }
    const parts = rawParts.map(Number);
    if (parts.length < 2) throw new Error(IMPORT_ERRORS.invalidCoordinates);
    const position =
      parts.length >= 3 && Number.isFinite(parts[2])
        ? [parts[0], parts[1], parts[2]]
        : [parts[0], parts[1]];
    assertValidPosition(position);
    positions.push(position);
  }
  return positions;
}

type KmlShape = { geometry: ImportedGeometry; coordTimes?: string[] };

/** A gx:Track's `<gx:coord>` texts ("lon lat [alt]") as KML tuples. */
function gxCoordinates(coords: string[]): ImportedPosition[] {
  return kmlCoordinates(coords.map((c) => c.split(/\s+/).join(",")).join(" "));
}

function kmlShapes(node: Record<string, unknown>): KmlShape[] {
  const shapes: KmlShape[] = [];
  // An element that IS there and yields nothing is a dropped geometry, not an
  // absent one. Skipping it quietly would lose features while still reporting
  // success (`finalize` only fails when the whole file is empty).
  const required = (coords: ImportedPosition[]): ImportedPosition[] => {
    if (coords.length === 0) throw new Error(IMPORT_ERRORS.invalidCoordinates);
    return coords;
  };
  for (const point of asArray(node.Point as Record<string, unknown>[])) {
    const coords = required(kmlCoordinates(textOf(point?.coordinates) ?? ""));
    shapes.push({ geometry: { type: "Point", coordinates: coords[0] } });
  }
  for (const line of asArray(node.LineString as Record<string, unknown>[])) {
    const coords = required(kmlCoordinates(textOf(line?.coordinates) ?? ""));
    shapes.push({ geometry: { type: "LineString", coordinates: coords } });
  }
  for (const polygon of asArray(node.Polygon as Record<string, unknown>[])) {
    const rings: ImportedPosition[][] = [];
    const outer = (
      (polygon?.outerBoundaryIs as Record<string, unknown>)?.LinearRing as
        | Record<string, unknown>
        | undefined
    )?.coordinates;
    rings.push(required(kmlCoordinates(textOf(outer) ?? "")));
    for (const inner of asArray(
      polygon?.innerBoundaryIs as Record<string, unknown>[],
    )) {
      const ring = kmlCoordinates(
        textOf((inner?.LinearRing as Record<string, unknown>)?.coordinates) ??
          "",
      );
      if (ring.length > 0) rings.push(ring);
    }
    if (rings.length > 0)
      shapes.push({ geometry: { type: "Polygon", coordinates: rings } });
  }
  // Google Earth's recorded tracks (gx:Track, alone or in gx:MultiTrack; the
  // namespace prefix is stripped by the parser). Times are kept only when every
  // vertex has one, as for GPX.
  const tracks = [
    ...asArray(node.Track as Record<string, unknown>[]),
    ...asArray(node.MultiTrack as Record<string, unknown>[]).flatMap((m) =>
      asArray(m?.Track as Record<string, unknown>[]),
    ),
  ];
  for (const track of tracks) {
    // An empty <gx:coord/> is a <when> with no fix: drop the pair, so the
    // remaining times stay aligned with their vertices.
    const raw = asArray(track?.coord).map(textOf);
    const times = asArray(track?.when).map((w) => {
      const t = Date.parse(textOf(w) ?? "");
      return Number.isFinite(t) ? new Date(t).toISOString() : null;
    });
    const coordinates = required(
      gxCoordinates(raw.filter((c): c is string => c != null)),
    );
    const whens =
      times.length === raw.length ? times.filter((_, i) => raw[i] != null) : [];
    const timed =
      whens.length === coordinates.length && whens.every((w) => w != null);
    shapes.push({
      geometry: { type: "LineString", coordinates },
      ...(timed ? { coordTimes: whens as string[] } : {}),
    });
  }
  for (const multi of asArray(
    node.MultiGeometry as Record<string, unknown>[],
  )) {
    shapes.push(...kmlShapes(multi));
  }
  return shapes;
}

function collectPlacemarks(
  node: Record<string, unknown>,
  features: ImportedFeature[],
  next: { track: number },
): void {
  for (const placemark of asArray(
    node.Placemark as Record<string, unknown>[],
  )) {
    const name = textOf(placemark.name);
    let drew = false;
    for (const { geometry, coordTimes } of kmlShapes(placemark)) {
      const isPoint = geometry.type === "Point";
      features.push({
        type: "Feature",
        geometry,
        properties: {
          ...(name ? { name } : {}),
          ...(coordTimes ? { coordTimes } : {}),
          ...(isPoint
            ? xmlNotes(placemark.description)
            : { track: next.track }),
        },
      });
      if (!isPoint) drew = true;
    }
    if (drew) next.track++;
  }
  // Placemarks nest under Document and arbitrarily deep Folder trees.
  for (const child of [
    ...asArray(node.Document as Record<string, unknown>[]),
    ...asArray(node.Folder as Record<string, unknown>[]),
  ]) {
    collectPlacemarks(child, features, next);
  }
}

/** Parse KML 2.2: Placemark Point/LineString/Polygon/MultiGeometry. */
export function parseKml(text: string): VectorImportResult {
  const root = parseXmlStrict(text);
  const kml = root.kml as Record<string, unknown> | undefined;
  if (kml == null) throw new Error(IMPORT_ERRORS.unparseable);
  const features: ImportedFeature[] = [];
  collectPlacemarks(kml, features, { track: 0 });
  const doc = asArray(kml.Document as Record<string, unknown>[])[0];
  return finalize(textOf(doc?.name), features);
}

// ── GeoJSON ─────────────────────────────────────────────────────────────────

const GEOMETRY_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
]);

/**
 * A line's `coordTimes`, kept only when there is one parseable time per vertex:
 * the same rule as GPX and KML, so a file Logjam wrote back out (one Way per
 * track) keeps its clock.
 */
function geoJsonCoordTimes(
  geometry: ImportedGeometry,
  raw: unknown,
): string[] | undefined {
  if (
    geometry.type !== "LineString" ||
    !Array.isArray(geometry.coordinates) ||
    !Array.isArray(raw)
  )
    return undefined;
  if (raw.length !== geometry.coordinates.length || raw.length === 0)
    return undefined;
  const times: string[] = [];
  for (const value of raw) {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(parsed)) return undefined;
    times.push(new Date(parsed).toISOString());
  }
  return times;
}

/**
 * A point's properties as details. `notes`, `altNames`, `sources` and `fields`
 * are the shape Logjam exports; `description` and `desc` are other apps'.
 */
function geoJsonDetails(
  properties: Record<string, unknown>,
): ImportedPointDetails {
  const details: ImportedPointDetails = {};
  const notes =
    textOf(properties.notes) ??
    plainText(textOf(properties.description) ?? textOf(properties.desc) ?? "");
  if (notes) details.notes = notes;

  const altNames = asArray(properties.altNames)
    .map((name) =>
      typeof name === "string"
        ? name.trim().slice(0, PLACE_NAME_MAX_LENGTH)
        : "",
    )
    .filter((name) => name !== "");
  if (altNames.length > 0)
    details.altNames = [...new Set(altNames)].slice(0, PLACE_MAX_ALT_NAMES);

  const pairs = asArray(properties.sources).map((source): SourcePair => {
    const { label, url } = (source ?? {}) as Record<string, unknown>;
    return [label, url].map((part) =>
      typeof part === "string" ? part.trim() : "",
    ) as SourcePair;
  });
  // Nothing is said of what this cuts: only a hand-made file holds more than
  // Logjam's own limits let an export write.
  const { sources } = fitSources(pairs);
  if (sources.length > 0) details.sources = sources;

  const { fields } = properties;
  if (fields && typeof fields === "object" && !Array.isArray(fields)) {
    const values = Object.entries(fields).filter(
      ([key, value]) =>
        !isInternalFieldValueKey(key) &&
        ["string", "number", "boolean"].includes(typeof value),
    );
    if (values.length > 0) details.fields = Object.fromEntries(values);
  }
  return details;
}

function normalizeGeoJsonFeature(raw: unknown, track: number): ImportedFeature {
  const feature = raw as {
    type?: unknown;
    geometry?: { type?: unknown } | null;
    properties?: Record<string, unknown> | null;
  };
  if (
    feature?.type !== "Feature" ||
    feature.geometry == null ||
    !GEOMETRY_TYPES.has(feature.geometry.type as string)
  ) {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  const geometry = feature.geometry as ImportedGeometry;
  const name = textOf(feature.properties?.name);
  const coordTimes = geoJsonCoordTimes(
    geometry,
    feature.properties?.coordTimes,
  );
  const isPoint = geometry.type === "Point" || geometry.type === "MultiPoint";
  return {
    type: "Feature",
    geometry,
    properties: {
      ...(name ? { name } : {}),
      ...(coordTimes ? { coordTimes } : {}),
      ...(isPoint
        ? withDetails(geoJsonDetails(feature.properties ?? {}))
        : { track }),
    },
  };
}

/** Parse GeoJSON: FeatureCollection, single Feature, or bare geometry. */
export function parseGeoJson(text: string): VectorImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  const value = raw as { type?: unknown; features?: unknown; name?: unknown };
  let features: ImportedFeature[];
  if (value?.type === "FeatureCollection") {
    if (!Array.isArray(value.features))
      throw new Error(IMPORT_ERRORS.unparseable);
    features = value.features.map(normalizeGeoJsonFeature);
  } else if (value?.type === "Feature") {
    features = [normalizeGeoJsonFeature(value, 0)];
  } else if (GEOMETRY_TYPES.has(value?.type as string)) {
    features = [
      normalizeGeoJsonFeature(
        { type: "Feature", geometry: value, properties: {} },
        0,
      ),
    ];
  } else {
    throw new Error(IMPORT_ERRORS.unparseable);
  }
  return finalize(textOf(value.name), features);
}

// ── dispatcher ──────────────────────────────────────────────────────────────

/** Route by file extension. KMZ must be unzipped to its doc.kml by the caller. */
export function parseVectorImport(
  fileName: string,
  text: string,
): VectorImportResult {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  switch (extension) {
    case "gpx":
      return parseGpx(text);
    case "kml":
      return parseKml(text);
    case "geojson":
    case "json":
      return parseGeoJson(text);
    default:
      throw new Error(IMPORT_ERRORS.unsupportedExtension);
  }
}

// ── a file as a route ───────────────────────────────────────────────────────

/** What a picker for a place's or trip's route offers. */
export const ROUTE_FILE_ACCEPT = ".gpx,.kml,.geojson,.json";

/** The type a route file of this name uploads as, by its extension; undefined
 *  for any other file. */
export function routeMediaType(fileName: string): string | undefined {
  const extension = fileName.toLowerCase().split(".").pop();
  return TRACK_MIME_TYPES.find(
    (mime) => MEDIA_EXTENSION_BY_MIME[mime] === extension,
  );
}

/**
 * The name and type a picked route file uploads under, a `.json` as `.geojson`
 * because the API takes no `.json`. Throws an `IMPORT_ERRORS` message for any
 * other file, from the name alone, so a caller can refuse it unread.
 */
export function routeFileUpload(fileName: string): {
  fileName: string;
  mediaType: string;
} {
  if (/\.kmz$/i.test(fileName)) throw new Error(IMPORT_ERRORS.kmzNotAttachable);
  const uploadName = fileName.replace(/\.json$/i, ".geojson");
  const mediaType = routeMediaType(uploadName);
  if (!mediaType) throw new Error(IMPORT_ERRORS.unsupportedExtension);
  return { fileName: uploadName, mediaType };
}

/**
 * A file picked as a place's or trip's route: `routeFileUpload`, and it also
 * throws when the file can't be read or has no line to draw.
 */
export function readRouteFile(
  fileName: string,
  text: string,
): { fileName: string; mediaType: string } {
  const upload = routeFileUpload(fileName);
  if (parseVectorImport(fileName, text).stats.lines === 0)
    throw new Error(IMPORT_ERRORS.noLine);
  return upload;
}
