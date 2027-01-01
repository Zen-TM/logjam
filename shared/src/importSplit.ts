// What a picked GPX, KML or GeoJSON file becomes: Ways, Places, or both.
//
// One rule for both clients (ADR 0056): the import preview in Logjam Web and
// Logjam GPS asks only what this module offers, and saves what `planImport`
// returns. Guard: importSplit.test.ts.
//
// PRIVACY: everything here is the user's own location data. Nothing in this
// module logs, and its errors are static strings.
import { escapeXml } from "./escapeXml.js";
import { t } from "./i18n.js";
import { setFieldValues } from "./fieldValues.js";
import { SOURCES_FIELD_KEY } from "./placeTypes.js";
import { invalidFieldValueKeys } from "./placeValidation.js";
import { MEDIA_DISPLAY_NAME_MAX } from "./media.js";
import {
  MAX_PLACE_POINTS,
  PLACE_POINT_NAME_MAX,
  PLACE_POINT_NOTE_MAX,
  type PlacePoint,
} from "./placePoints.js";
import type {
  ImportedFeature,
  ImportedPointDetails,
  ImportedPosition,
  VectorImportResult,
} from "./vectorImport.js";

/** A point in the file, a MultiPoint's positions one each. */
export type ImportedWaypoint = {
  name: string | null;
  position: ImportedPosition;
  details?: ImportedPointDetails;
};

export type ImportContents = {
  /** Lines and areas, one entry per track of the file, in file order. */
  tracks: ImportedFeature[][];
  waypoints: ImportedWaypoint[];
};

export function importContents(parsed: VectorImportResult): ImportContents {
  const byTrack = new Map<number, ImportedFeature[]>();
  const waypoints: ImportedWaypoint[] = [];
  for (const feature of parsed.features) {
    const { geometry } = feature;
    const name = feature.properties.name ?? null;
    const { details } = feature.properties;
    const extra = details ? { details } : {};
    if (geometry.type === "Point") {
      waypoints.push({ name, position: geometry.coordinates, ...extra });
    } else if (geometry.type === "MultiPoint") {
      for (const position of geometry.coordinates)
        waypoints.push({ name, position, ...extra });
    } else {
      const key = feature.properties.track ?? -1;
      const group = byTrack.get(key);
      if (group) group.push(feature);
      else byTrack.set(key, [feature]);
    }
  }
  return { tracks: [...byTrack.values()], waypoints };
}

// ── The choices ──────────────────────────────────────────────────────────────

export type WaysChoice = "one" | "perTrack" | "none";
export type WaypointsChoice = "places" | "onWay" | "onPlace" | "none";
export type ImportChoice = { ways: WaysChoice; waypoints: WaypointsChoice };

/** What the preview offers. A list of one or none is a section the preview leaves out: there is nothing to choose. */
export type ImportOptions = {
  ways: WaysChoice[];
  waypoints: WaypointsChoice[];
};

/**
 * `onPlace`: the preview can put the points on a place the user picks. Off, as
 * a preview that can't would offer a choice that saves nothing.
 */
export function importOptions(
  contents: ImportContents,
  { onPlace = false }: { onPlace?: boolean } = {},
): ImportOptions {
  const hasWays = contents.tracks.length > 0;
  const hasWaypoints = contents.waypoints.length > 0;
  const ways: WaysChoice[] = [];
  if (hasWays) {
    ways.push("one");
    if (contents.tracks.length > 1) ways.push("perTrack");
    // Dropping the lines only makes sense when something else is left.
    if (hasWaypoints) ways.push("none");
  }
  const fitsOnPlace = onPlace && contents.waypoints.length <= MAX_PLACE_POINTS;
  const waypoints: WaypointsChoice[] = !hasWaypoints
    ? []
    : [
        "places",
        ...(hasWays ? (["onWay"] as const) : []),
        ...(fitsOnPlace ? (["onPlace"] as const) : []),
        ...(hasWays ? (["none"] as const) : []),
      ];
  return { ways, waypoints };
}

/**
 * False only for a file with one track and no waypoints: there is nothing to
 * choose, so it imports as one Way, as it always has.
 */
export function needsImportChoice(contents: ImportContents): boolean {
  return contents.tracks.length > 1 || contents.waypoints.length > 0;
}

/**
 * What a file imports as when the user changes nothing: what it always did.
 * `pointsAsPlaces` is for an import started from Places, where the points are
 * what the user came for.
 */
export function defaultImportChoice(
  options: ImportOptions,
  pointsAsPlaces = false,
): ImportChoice {
  return {
    ways: options.ways.length > 0 ? "one" : "none",
    waypoints:
      options.waypoints.length === 0
        ? "none"
        : options.waypoints.includes("onWay") && !pointsAsPlaces
          ? "onWay"
          : "places",
  };
}

/** Whether `value` can be picked for `field` with the rest of `choice` as is. */
export function isImportChoiceAllowed<F extends keyof ImportChoice>(
  options: ImportOptions,
  choice: ImportChoice,
  field: F,
  value: ImportChoice[F],
): boolean {
  if (!(options[field] as string[]).includes(value)) return false;
  if (field === "waypoints" && value === "onWay" && choice.ways !== "one")
    return false;
  // Never both dropped: that imports nothing.
  const other = field === "ways" ? choice.waypoints : choice.ways;
  return !(value === "none" && other === "none");
}

/**
 * `choice` with `field` set to `value`, or unchanged when that is not allowed.
 * Leaving "One" moves waypoints that were "On the Way" to Places, in front of
 * the user, rather than greying out the choice they had made.
 */
export function chooseImport<F extends keyof ImportChoice>(
  options: ImportOptions,
  choice: ImportChoice,
  field: F,
  value: ImportChoice[F],
): ImportChoice {
  if (field === "ways" && value !== "one" && choice.waypoints === "onWay") {
    const moved = { ...choice, waypoints: "places" as const };
    return isImportChoiceAllowed(options, moved, field, value)
      ? { ...moved, [field]: value }
      : choice;
  }
  return isImportChoiceAllowed(options, choice, field, value)
    ? { ...choice, [field]: value }
    : choice;
}

// ── The plan ─────────────────────────────────────────────────────────────────

export type PlannedWay = {
  name: string;
  /** The Way's lines and areas, written out by `writeImportFile`; null keeps the
   *  picked file as it is, which happens only when the Way holds all of it. */
  features: ImportedFeature[] | null;
};

export type PlannedPlace = {
  name: string;
  latitude: number;
  longitude: number;
} & ImportedPointDetails;

/** A point to put on a place; the saver gives it its id. */
export type PlannedPoint = Omit<PlacePoint, "id">;

export type ImportPlan = {
  ways: PlannedWay[];
  places: PlannedPlace[];
  points: PlannedPoint[];
};

/**
 * The Ways, Places and points on a place to save. `baseName` is what the file goes by as one Way
 * (`importDisplayName`); a track with no name of its own is numbered from it.
 */
export function planImport(
  contents: ImportContents,
  choice: ImportChoice,
  baseName: string,
): ImportPlan {
  const ways: PlannedWay[] = [];
  // A track's own name can be any length; a Way's name may not be (`MEDIA_DISPLAY_NAME_MAX`).
  const fit = (name: string) => name.slice(0, MEDIA_DISPLAY_NAME_MAX);
  baseName = fit(baseName);
  if (choice.ways === "one" && contents.tracks.length > 0) {
    const whole =
      choice.waypoints === "onWay" || contents.waypoints.length === 0;
    ways.push({
      name: baseName,
      features: whole ? null : contents.tracks.flat(),
    });
  } else if (choice.ways === "perTrack") {
    contents.tracks.forEach((features, i) => {
      ways.push({
        name: fit(
          features[0]?.properties.name ??
            t`${baseName.slice(0, MEDIA_DISPLAY_NAME_MAX - 8)} ${i + 1}`,
        ),
        features,
      });
    });
  }
  let untitled = 0;
  const places: PlannedPlace[] =
    choice.waypoints !== "places"
      ? []
      : contents.waypoints.map(({ name, position, details }) => ({
          name: name ?? t`Point ${++untitled}`,
          latitude: position[1],
          longitude: position[0],
          ...details,
        }));
  const points: PlannedPoint[] =
    choice.waypoints !== "onPlace"
      ? []
      : contents.waypoints.map(({ name, position, details }) => {
          const note = details?.notes?.trim().slice(0, PLACE_POINT_NOTE_MAX);
          return {
            name:
              name?.trim().slice(0, PLACE_POINT_NAME_MAX) ||
              t`Point ${++untitled}`,
            latitude: position[1],
            longitude: position[0],
            ...(note && { note }),
          };
        });
  return { ways, places, points };
}

/**
 * What a planned Place holds besides its name and position, as a Place of the
 * chosen type stores it. `defs` are that type's attributes: a value in the file
 * is kept only under an attribute with the same key that accepts it.
 */
export function plannedPlaceDetails(
  place: PlannedPlace,
  defs: Parameters<typeof invalidFieldValueKeys>[1],
): {
  altNames?: string[];
  notes?: string;
  fieldValues?: Record<string, unknown>;
} {
  const fields = place.fields ?? {};
  const invalid = new Set(invalidFieldValueKeys(fields, defs));
  const fieldValues = setFieldValues(
    {},
    Object.fromEntries(
      defs
        .filter(
          ({ key }) =>
            Object.prototype.hasOwnProperty.call(fields, key) &&
            !invalid.has(key),
        )
        .map(({ key }) => [key, fields[key]]),
    ),
  );
  if (place.sources) fieldValues[SOURCES_FIELD_KEY] = place.sources;
  return {
    ...(place.altNames ? { altNames: place.altNames } : {}),
    ...(place.notes ? { notes: place.notes } : {}),
    ...(Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
  };
}

// ── Writing a Way's file ─────────────────────────────────────────────────────

/** The formats a Way's file is written in: the format of the file it came from. */
export type ImportFileFormat = "gpx" | "kml" | "geojson";

const NOT_WRITABLE = "unwritable-geometry";

/**
 * One Way's file, in the format of the file it came from, so a split Way
 * downloads as what the user gave Logjam. Writes only what the parser reads
 * (geometry, name, per-vertex times), so `parseVectorImport` reads back the
 * same features. Guard: importSplit.test.ts.
 */
export function writeImportFile(
  format: ImportFileFormat,
  name: string,
  features: readonly ImportedFeature[],
): string {
  if (format === "geojson") return writeGeoJson(name, features);
  const tracks = new Map<number, ImportedFeature[]>();
  for (const feature of features) {
    const key = feature.properties.track ?? -1;
    tracks.set(key, [...(tracks.get(key) ?? []), feature]);
  }
  return format === "gpx"
    ? writeGpx(name, [...tracks.values()])
    : writeKml(name, [...tracks.values()]);
}

function writeGeoJson(
  name: string,
  features: readonly ImportedFeature[],
): string {
  return JSON.stringify({
    type: "FeatureCollection",
    name,
    features: features.map(({ geometry, properties }) => ({
      type: "Feature",
      geometry,
      properties: {
        ...(properties.name ? { name: properties.name } : {}),
        ...(properties.coordTimes ? { coordTimes: properties.coordTimes } : {}),
      },
    })),
  });
}

function nameTag(name: string | undefined): string {
  return name ? `<name>${escapeXml(name)}</name>` : "";
}

function writeGpx(name: string, tracks: ImportedFeature[][]): string {
  const trks = tracks.map((track) => {
    const segments = track.map(({ geometry, properties }) => {
      // A GPX file only ever parses to lines, so only lines come back to it.
      if (geometry.type !== "LineString") throw new Error(NOT_WRITABLE);
      const points = geometry.coordinates.map((position, i) => {
        const [lon, lat, ele] = position;
        const time = properties.coordTimes?.[i];
        return (
          `<trkpt lat="${lat}" lon="${lon}">` +
          (ele !== undefined ? `<ele>${ele}</ele>` : "") +
          (time ? `<time>${escapeXml(time)}</time>` : "") +
          "</trkpt>"
        );
      });
      return `<trkseg>${points.join("")}</trkseg>`;
    });
    return `<trk>${nameTag(track[0]?.properties.name)}${segments.join("")}</trk>`;
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="Logjam" xmlns="http://www.topografix.com/GPX/1/1">' +
    `<metadata>${nameTag(name)}</metadata>${trks.join("")}</gpx>\n`
  );
}

function kmlCoords(positions: readonly ImportedPosition[]): string {
  return positions.map((position) => position.join(",")).join(" ");
}

/**
 * `asTrack` writes a line as a gx:Track even without times: the parser reads a
 * Placemark's LineStrings before its gx:Tracks, so a timed and an untimed leg
 * of one track keep their order only if both are gx:Tracks.
 */
function kmlGeometry(feature: ImportedFeature, asTrack: boolean): string {
  const { geometry, properties } = feature;
  if (geometry.type === "LineString") {
    if (asTrack) {
      const whens = (properties.coordTimes ?? [])
        .map((time) => `<when>${escapeXml(time)}</when>`)
        .join("");
      const coords = geometry.coordinates
        .map((position) => `<gx:coord>${position.join(" ")}</gx:coord>`)
        .join("");
      return `<gx:Track>${whens}${coords}</gx:Track>`;
    }
    return `<LineString><coordinates>${kmlCoords(geometry.coordinates)}</coordinates></LineString>`;
  }
  if (geometry.type === "Polygon") {
    const [outer, ...inner] = geometry.coordinates;
    const ring = (positions: ImportedPosition[]) =>
      `<LinearRing><coordinates>${kmlCoords(positions)}</coordinates></LinearRing>`;
    return (
      `<Polygon><outerBoundaryIs>${ring(outer)}</outerBoundaryIs>` +
      inner
        .map((r) => `<innerBoundaryIs>${ring(r)}</innerBoundaryIs>`)
        .join("") +
      "</Polygon>"
    );
  }
  // A KML file parses to lines, areas and points only, and points are Places.
  throw new Error(NOT_WRITABLE);
}

function writeKml(name: string, tracks: ImportedFeature[][]): string {
  const placemarks = tracks.map((track) => {
    const asTrack = track.some((feature) => feature.properties.coordTimes);
    const shapes = track.map((feature) => kmlGeometry(feature, asTrack));
    const body =
      shapes.length === 1
        ? shapes[0]
        : `<MultiGeometry>${shapes.join("")}</MultiGeometry>`;
    return `<Placemark>${nameTag(track[0]?.properties.name)}${body}</Placemark>`;
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">' +
    `<Document>${nameTag(name)}${placemarks.join("")}</Document></kml>\n`
  );
}
