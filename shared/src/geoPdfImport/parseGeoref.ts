// GeoPDF georeferencing parser.
//
// Walks the ISO 32000-2 §12.9 viewport chain — page /VP → /Measure (Subtype
// /GEO) → /GCS — and returns every georeferenced viewport with its control
// points mapped into PDF page space. Backed by @cantoo/pdf-lib (pure JS; xref
// streams, object streams and Flate predictors handled by its parser layer).
//
// NOT exported from the shared barrel (shared/src/index.ts): pdf-lib must not
// ride into the web frontend bundle (src/index.test.ts). Consumers import the
// subpath (shared/dist/geoPdfImport/…).
//
// Fail-loud policy: every anomaly is either a named quirk (parse proceeds,
// quirk recorded on the viewport) or a typed GeoPdfParseError. No silent
// nulls. Error `detail` may contain file-derived strings, so it is kept out of
// the error's message, which is what a log or crash report prints
// (parseGeoref.test.ts).
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PDFContext, PDFObject } from "@cantoo/pdf-lib";

import { wrapLon } from "../placeGeo.js";
import { installFastStreamScan } from "./fastStreamScan.js";

export interface GeoPdfControlPoint {
  /** PDF user space, points, origin bottom-left. */
  pagePt: { x: number; y: number };
  /** Degrees. GPTS pairs are (lat, lon) in the file — swapped here, once. */
  lonLat: { lon: number; lat: number };
}

export type GeoPdfCrs =
  | { kind: "GEOGCS" | "PROJCS"; wkt: string; epsg?: number }
  | { kind: "EPSG_ONLY"; epsg: number };

export interface GeoPdfViewport {
  /** Normalised so x0 < x1, y0 < y1. PDF points. */
  bboxPt: { x0: number; y0: number; x1: number; y1: number };
  controlPoints: GeoPdfControlPoint[];
  /** Optional /Bounds neatline mapped to page points; absent ⇒ clip to BBox. */
  boundsPolygonPt?: { x: number; y: number }[];
  crs: GeoPdfCrs;
  quirks: string[];
}

export interface GeoPdfPageGeoref {
  pageIndex: number;
  /** MediaBox dimensions — the sheet the georeference is defined against. */
  pageWidthPt: number;
  pageHeightPt: number;
  /**
   * The rectangle a renderer actually rasterises: CropBox ∩ MediaBox, in user
   * space. Usually `{x: 0, y: 0}` with the page's full size, but neither the
   * origin nor the size is guaranteed — and a renderer's own pixel (0,0) is
   * THIS box's corner, not user-space (0,0). Anything converting page points
   * to renderer pixels has to rebase onto it (see rebaseViewportToRenderBox).
   */
  renderBoxPt: { x: number; y: number; width: number; height: number };
  /** Page /Rotate, normalised to 0 | 90 | 180 | 270. */
  rotationDeg: number;
  /** File order. Only GEO viewports that passed all invariants. */
  viewports: GeoPdfViewport[];
}

export interface GeoPdfParseResult {
  pageCount: number;
  producer?: string;
  /** Only pages that have ≥ 1 GEO viewport. */
  pages: GeoPdfPageGeoref[];
}

export type GeoPdfParseErrorCode =
  | "NOT_A_PDF"
  | "ENCRYPTED"
  | "NO_GEOREF"
  | "LGIDICT_ONLY"
  | "MALFORMED_GEOREF"
  | "UNSUPPORTED_CRS"
  /** The plan wants more tiles than one import may render — see MAX_GEOPDF_TILES. */
  | "TOO_MANY_TILES";

export class GeoPdfParseError extends Error {
  code: GeoPdfParseErrorCode;
  detail?: string;

  constructor(code: GeoPdfParseErrorCode, detail?: string) {
    super(code);
    this.name = "GeoPdfParseError";
    this.code = code;
    this.detail = detail;
  }
}

export const LOGJAM_PRODUCER = "Logjam GeoPDF Generator";

/** GPTS lat/lon out-of-range beyond this is MALFORMED_GEOREF; within it, clamp + quirk. */
const GPTS_CLAMP_EPSILON_DEG = 1e-6;
/** A longitude's reach: a sheet across 180° is written to 360 either way round. */
const MAX_GPTS_LON_DEG = 360;

const name = PDFName.of.bind(PDFName);

/**
 * How the points map page to (lon, lat): `mirrored` when any triangle of them
 * turns the other way in (lon, lat) than on the page, `map` when every one
 * turns the same way (a map is never mirrored). Slivers on the page are
 * skipped. The triangles are a wide base (the first point, the farthest from
 * it, the farthest off that line) and each other point with each base edge,
 * O(n) for a GPTS of any length. That sees a single corner across 180° on a
 * rectangle or a grid at any rotation; a scatter of five or more points with
 * one wrapped inside the base can turn every tested triangle the page's way,
 * and is then read as written.
 */
function geoOrientation(
  pts: readonly {
    pagePt: { x: number; y: number };
    lat: number;
    lon: number;
  }[],
  lonOf: (lon: number) => number,
): { mirrored: boolean; map: boolean } {
  type P = (typeof pts)[number];
  const page = (a: P, b: P, c: P) =>
    (b.pagePt.x - a.pagePt.x) * (c.pagePt.y - a.pagePt.y) -
    (b.pagePt.y - a.pagePt.y) * (c.pagePt.x - a.pagePt.x);
  const geo = (a: P, b: P, c: P) =>
    (lonOf(b.lon) - lonOf(a.lon)) * (c.lat - a.lat) -
    (b.lat - a.lat) * (lonOf(c.lon) - lonOf(a.lon));
  const farthest = (score: (p: P) => number) =>
    pts.reduce((best, p) => (score(p) > score(best) ? p : best));
  const a = pts[0];
  const b = farthest((p) =>
    Math.hypot(p.pagePt.x - a.pagePt.x, p.pagePt.y - a.pagePt.y),
  );
  const c = farthest((p) => Math.abs(page(a, b, p)));
  const triangles: [P, P, P][] = [[a, b, c]];
  for (const p of pts)
    if (p !== a && p !== b && p !== c)
      triangles.push([a, b, p], [b, c, p], [c, a, p]);
  const base = Math.abs(page(a, b, c));
  let mirrored = false;
  let map = base > 1e-9;
  for (const [x, y, z] of triangles) {
    const turn = page(x, y, z);
    if (Math.abs(turn) <= base * 1e-6) continue;
    const s = Math.sign(turn) * Math.sign(geo(x, y, z));
    if (s < 0) mirrored = true;
    if (s <= 0) map = false;
  }
  return { mirrored, map };
}

function resolve(
  ctx: PDFContext,
  obj: PDFObject | undefined,
): PDFObject | undefined {
  if (obj instanceof PDFRef) return ctx.lookup(obj);
  return obj;
}

function asNumberArray(
  ctx: PDFContext,
  obj: PDFObject | undefined,
): number[] | undefined {
  const resolved = resolve(ctx, obj);
  if (!(resolved instanceof PDFArray)) return undefined;
  const out: number[] = [];
  for (const item of resolved.asArray()) {
    const n = resolve(ctx, item);
    if (!(n instanceof PDFNumber)) return undefined;
    out.push(n.asNumber());
  }
  return out;
}

function asString(
  ctx: PDFContext,
  obj: PDFObject | undefined,
): string | undefined {
  const resolved = resolve(ctx, obj);
  if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
    return resolved.decodeText();
  }
  return undefined;
}

function asDict(
  ctx: PDFContext,
  obj: PDFObject | undefined,
): PDFDict | undefined {
  const resolved = resolve(ctx, obj);
  return resolved instanceof PDFDict ? resolved : undefined;
}

function nameValue(
  ctx: PDFContext,
  obj: PDFObject | undefined,
): string | undefined {
  const resolved = resolve(ctx, obj);
  // PDFName.toString() renders "/GEOGCS" — strip the slash.
  return resolved instanceof PDFName ? resolved.toString().slice(1) : undefined;
}

interface QuirkContext {
  producer?: string;
  pageWidthPt: number;
  pageHeightPt: number;
}

function parseViewport(
  ctx: PDFContext,
  viewportDict: PDFDict,
  quirkCtx: QuirkContext,
  extraQuirks: string[],
): GeoPdfViewport | null {
  const quirks = [...extraQuirks];

  const typeName = nameValue(ctx, viewportDict.get(name("Type")));
  if (typeName !== undefined && typeName !== "Viewport") {
    throw new GeoPdfParseError(
      "MALFORMED_GEOREF",
      `viewport Type is /${typeName}`,
    );
  }

  const bbox = asNumberArray(ctx, viewportDict.get(name("BBox")));
  if (!bbox || bbox.length !== 4) {
    throw new GeoPdfParseError(
      "MALFORMED_GEOREF",
      "viewport BBox missing or not 4 numbers",
    );
  }
  const bboxPt = {
    x0: Math.min(bbox[0], bbox[2]),
    y0: Math.min(bbox[1], bbox[3]),
    x1: Math.max(bbox[0], bbox[2]),
    y1: Math.max(bbox[1], bbox[3]),
  };
  if (bboxPt.x1 - bboxPt.x0 <= 0 || bboxPt.y1 - bboxPt.y0 <= 0) {
    throw new GeoPdfParseError(
      "MALFORMED_GEOREF",
      "viewport BBox is degenerate",
    );
  }
  // LPTS and Bounds are measured from the BBox corner written FIRST, not the
  // sorted one: ArcMap, which makes NSW Spatial Services sheets, can write the
  // top edge first (8930-1N Mount Wilson does), and then v = 1 is the bottom,
  // as GDAL reads it. Guard: parseGeoref.test.ts ("measures LPTS from the BBox
  // corner written first").
  const fromBbox = (u: number, v: number) => ({
    x: bbox[0] + u * (bbox[2] - bbox[0]),
    y: bbox[1] + v * (bbox[3] - bbox[1]),
  });

  const measure = asDict(ctx, viewportDict.get(name("Measure")));
  if (!measure) return null; // no Measure: not a geo viewport — skip, not an error
  const subtype = nameValue(ctx, measure.get(name("Subtype")));
  if (subtype !== "GEO") return null; // measurement-scale viewport — skip

  const gpts = asNumberArray(ctx, measure.get(name("GPTS")));
  if (!gpts || gpts.length < 6 || gpts.length % 2 !== 0) {
    throw new GeoPdfParseError(
      "MALFORMED_GEOREF",
      "GPTS missing, too short, or odd length",
    );
  }

  let lpts = asNumberArray(ctx, measure.get(name("LPTS")));
  if (lpts === undefined) {
    // ISO default: the unit square of the BBox. Correspondence with GPTS is
    // positional, so the default's own corner order needs no reconciliation.
    lpts = [0, 0, 0, 1, 1, 1, 1, 0].slice(0, gpts.length);
    quirks.push("lpts-defaulted");
  }
  if (lpts.length !== gpts.length) {
    throw new GeoPdfParseError("MALFORMED_GEOREF", "LPTS/GPTS length mismatch");
  }

  // Legacy Logjam quirk Q1: LPTS normalised to the PAGE, not the BBox. Detect
  // by matching each pair against (BBox corner ÷ page size); never key off
  // producer alone — post-fix Logjam exports are spec-conformant.
  const isLogjam = quirkCtx.producer === LOGJAM_PRODUCER;
  const unitSquareCorners = lpts.every((v) => v === 0 || v === 1);
  let legacyPageNormalised = false;
  if (isLogjam && !unitSquareCorners) {
    legacyPageNormalised = true;
    for (let i = 0; i < lpts.length; i += 2) {
      const px = lpts[i] * quirkCtx.pageWidthPt;
      const py = lpts[i + 1] * quirkCtx.pageHeightPt;
      const nearBboxCorner =
        (Math.abs(px - bboxPt.x0) < 1e-3 || Math.abs(px - bboxPt.x1) < 1e-3) &&
        (Math.abs(py - bboxPt.y0) < 1e-3 || Math.abs(py - bboxPt.y1) < 1e-3);
      if (!nearBboxCorner) {
        legacyPageNormalised = false;
        break;
      }
    }
    if (legacyPageNormalised) quirks.push("logjam-legacy-lpts");
  }

  const rawPoints: {
    pagePt: { x: number; y: number };
    lat: number;
    lon: number;
  }[] = [];
  for (let i = 0; i < gpts.length; i += 2) {
    const lat = gpts[i];
    const lon = gpts[i + 1];
    if (
      Math.abs(lat) > 90 + GPTS_CLAMP_EPSILON_DEG ||
      Math.abs(lon) > MAX_GPTS_LON_DEG
    ) {
      throw new GeoPdfParseError(
        "MALFORMED_GEOREF",
        "GPTS coordinate out of range",
      );
    }
    const u = lpts[i];
    const v = lpts[i + 1];
    const pagePt = legacyPageNormalised
      ? { x: u * quirkCtx.pageWidthPt, y: v * quirkCtx.pageHeightPt }
      : fromBbox(u, v);
    rawPoints.push({ pagePt, lat, lon });
  }

  // A sheet across the 180° line is written either way (east edge as 180.05 or
  // as -179.95); both come out continuous from the first point, the way Logjam
  // Web writes them. Longitudes far apart are the crossing only where the
  // points as written run against the page (a map's longitude grows with page
  // x) and unwrapping puts that right; a sheet written 340° wide stays as
  // written. Guard: "a sheet across the 180° line" in parseGeoref.test.ts.
  const lon0 = rawPoints[0].lon;
  const unwrap = (lon: number) => lon0 + wrapLon(lon - lon0);
  const crossing =
    rawPoints.some((pt) => Math.abs(pt.lon - lon0) > 180) &&
    geoOrientation(rawPoints, (lon) => lon).mirrored &&
    geoOrientation(rawPoints, unwrap).map;

  const controlPoints: GeoPdfControlPoint[] = rawPoints.map((pt) => {
    let { lat, lon } = pt;
    if (crossing) lon = unwrap(lon);
    // A longitude past 180 by more than the epsilon is a crossing, never an
    // overshoot to clamp.
    const lonOvershoot =
      Math.abs(lon) > 180 && Math.abs(lon) <= 180 + GPTS_CLAMP_EPSILON_DEG;
    if (Math.abs(lat) > 90 || lonOvershoot) {
      lat = Math.max(-90, Math.min(90, lat));
      if (lonOvershoot) lon = Math.max(-180, Math.min(180, lon));
      if (!quirks.includes("gpts-out-of-range"))
        quirks.push("gpts-out-of-range");
    }
    return { pagePt: pt.pagePt, lonLat: { lon, lat } };
  });

  // Collinear control points cannot anchor an affine fit.
  const [p0, p1] = [controlPoints[0].pagePt, controlPoints[1].pagePt];
  const collinear = controlPoints.every((cp) => {
    const cross =
      (p1.x - p0.x) * (cp.pagePt.y - p0.y) -
      (p1.y - p0.y) * (cp.pagePt.x - p0.x);
    return Math.abs(cross) < 1e-9;
  });
  if (collinear) {
    throw new GeoPdfParseError(
      "MALFORMED_GEOREF",
      "control points are collinear",
    );
  }

  // Neatline. ISO 32000 puts /Bounds on the Measure dict; some producers put
  // it on the viewport (quirk-recorded). Same normalised space as LPTS.
  let bounds = asNumberArray(ctx, measure.get(name("Bounds")));
  if (bounds === undefined) {
    bounds = asNumberArray(ctx, viewportDict.get(name("Bounds")));
    if (bounds !== undefined) quirks.push("bounds-on-viewport");
  }
  let boundsPolygonPt: { x: number; y: number }[] | undefined;
  if (bounds !== undefined) {
    if (bounds.length < 6 || bounds.length % 2 !== 0) {
      throw new GeoPdfParseError("MALFORMED_GEOREF", "Bounds is not a polygon");
    }
    boundsPolygonPt = [];
    for (let i = 0; i < bounds.length; i += 2) {
      const u = bounds[i];
      const v = bounds[i + 1];
      boundsPolygonPt.push(
        legacyPageNormalised
          ? { x: u * quirkCtx.pageWidthPt, y: v * quirkCtx.pageHeightPt }
          : fromBbox(u, v),
      );
    }
    const clipped = clipToRect(boundsPolygonPt, bboxPt);
    boundsPolygonPt = clipped.length >= 3 ? clipped : undefined;
  }

  // GCS. Any of WKT / EPSG suffices. The legacy Logjam writer emitted WKT as
  // a malformed PDF name (quirk Q0) — pdf-lib recovers the surrounding
  // structure but the GCS resolves to an invalid object, so for the Logjam
  // producer we recover with the known EPSG:4326 (every legacy export is
  // WGS84 geographic).
  const gcs = asDict(ctx, measure.get(name("GCS")));
  let crs: GeoPdfCrs;
  if (gcs) {
    const wkt = asString(ctx, gcs.get(name("WKT")));
    const epsgObj = resolve(ctx, gcs.get(name("EPSG")));
    const epsg = epsgObj instanceof PDFNumber ? epsgObj.asNumber() : undefined;
    const gcsType = nameValue(ctx, gcs.get(name("Type")));
    if (wkt !== undefined) {
      const wktKind = wkt.trimStart().startsWith("PROJCS")
        ? "PROJCS"
        : "GEOGCS";
      if (gcsType !== undefined && gcsType !== wktKind) {
        // Quirk Q2: Type says one thing, WKT says another. Trust the WKT.
        quirks.push("projcs-type-geogcs-wkt");
      }
      crs = { kind: wktKind, wkt, epsg };
    } else if (epsg !== undefined) {
      crs = { kind: "EPSG_ONLY", epsg };
    } else if (isLogjam) {
      quirks.push("logjam-legacy-wkt-as-name");
      crs = { kind: "EPSG_ONLY", epsg: 4326 };
    } else {
      throw new GeoPdfParseError(
        "MALFORMED_GEOREF",
        "GCS has neither WKT nor EPSG",
      );
    }
  } else if (isLogjam) {
    // Q0: pdf-lib could not even keep the GCS dict (WKT-as-name corrupted it).
    quirks.push("logjam-legacy-wkt-as-name");
    crs = { kind: "EPSG_ONLY", epsg: 4326 };
  } else {
    throw new GeoPdfParseError("MALFORMED_GEOREF", "Measure has no GCS dict");
  }

  return { bboxPt, controlPoints, boundsPolygonPt, crs, quirks };
}

/**
 * Sutherland–Hodgman against an axis-aligned rectangle. A viewport places only
 * what lies in its BBox, and ArcMap writes /Bounds as the lat/lon box around
 * the map, which reaches past the page: kept whole, the off-page part imported
 * as a white band. Guard: parseGeoref.test.ts ("clips Bounds to the viewport
 * BBox").
 */
function clipToRect(
  polygon: { x: number; y: number }[],
  rect: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number }[] {
  const sides = [
    ["x", rect.x0, 1],
    ["x", rect.x1, -1],
    ["y", rect.y0, 1],
    ["y", rect.y1, -1],
  ] as const;
  let out = polygon;
  for (const [axis, edge, sign] of sides) {
    // The tolerance keeps a corner computed onto the edge from being cut.
    const inside = (p: { x: number; y: number }) =>
      sign * (p[axis] - edge) >= -1e-6;
    const cross = (
      a: { x: number; y: number },
      b: { x: number; y: number },
    ) => {
      // Clamped: inside the tolerance band an edge nearly parallel to the
      // line would otherwise cross it far beyond its own ends.
      const t = Math.min(
        1,
        Math.max(0, (edge - a[axis]) / (b[axis] - a[axis])),
      );
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    };
    const input = out;
    out = [];
    input.forEach((cur, i) => {
      const prev = input[(i + input.length - 1) % input.length];
      if (inside(cur) !== inside(prev)) out.push(cross(prev, cur));
      if (inside(cur)) out.push(cur);
    });
  }
  return out;
}

export async function parseGeoPdfGeoref(
  bytes: Uint8Array,
): Promise<GeoPdfParseResult> {
  // Before the first load, and the difference between a 35-second frozen app
  // and a responsive one on a phone. See fastStreamScan.ts.
  installFastStreamScan();
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: false,
      ignoreEncryption: true,
    });
  } catch (err) {
    throw new GeoPdfParseError(
      "NOT_A_PDF",
      err instanceof Error ? err.message : undefined,
    );
  }

  const ctx = doc.context;
  let producer: string | undefined;
  try {
    producer = doc.getProducer();
  } catch {
    producer = undefined; // malformed Info dict — quirk detection just won't fire
  }

  const encrypted = doc.isEncrypted;
  const pages: GeoPdfPageGeoref[] = [];
  let sawLgiDict = false;

  doc.getPages().forEach((page, pageIndex) => {
    // LGIDict (TerraGo) detection only — parsing it is deferred; the UX needs
    // to distinguish "older georef format" from "no georef".
    if (page.node.get(name("LGIDict")) !== undefined) sawLgiDict = true;

    // /VP is not inheritable — read on the page dict only. Per spec it is an
    // array of viewport dicts; accept a bare dict (quirk vp-not-array).
    const vpRaw = resolve(ctx, page.node.get(name("VP")));
    if (vpRaw === undefined) return;
    let viewportDicts: PDFDict[];
    let vpQuirks: string[] = [];
    if (vpRaw instanceof PDFArray) {
      viewportDicts = vpRaw
        .asArray()
        .map((v) => resolve(ctx, v))
        .filter((v): v is PDFDict => v instanceof PDFDict);
    } else if (vpRaw instanceof PDFDict) {
      viewportDicts = [vpRaw];
      vpQuirks = ["vp-not-array"];
    } else {
      throw new GeoPdfParseError(
        "MALFORMED_GEOREF",
        "VP is neither array nor dict",
      );
    }

    const quirkCtx: QuirkContext = {
      producer,
      pageWidthPt: page.getWidth(),
      pageHeightPt: page.getHeight(),
    };
    const mediaBox = page.getMediaBox();
    const cropBox = page.getCropBox();
    // A CropBox is only meaningful where it overlaps the MediaBox; renderers
    // rasterise the intersection.
    const boxX = Math.max(mediaBox.x, cropBox.x);
    const boxY = Math.max(mediaBox.y, cropBox.y);
    const renderBoxPt = {
      x: boxX,
      y: boxY,
      width:
        Math.min(mediaBox.x + mediaBox.width, cropBox.x + cropBox.width) - boxX,
      height:
        Math.min(mediaBox.y + mediaBox.height, cropBox.y + cropBox.height) -
        boxY,
    };
    const rotationDeg = ((page.getRotation().angle % 360) + 360) % 360;
    const viewports: GeoPdfViewport[] = [];
    for (const viewportDict of viewportDicts) {
      const parsed = parseViewport(ctx, viewportDict, quirkCtx, vpQuirks);
      if (parsed) {
        if (encrypted) parsed.quirks.push("encrypted-structure");
        viewports.push(parsed);
      }
    }
    if (viewports.length > 0) {
      pages.push({
        pageIndex,
        pageWidthPt: page.getWidth(),
        pageHeightPt: page.getHeight(),
        renderBoxPt,
        rotationDeg,
        viewports,
      });
    }
  });

  if (pages.length === 0) {
    if (sawLgiDict) throw new GeoPdfParseError("LGIDICT_ONLY");
    if (encrypted) {
      // Structure may simply have been unreadable because of encryption.
      throw new GeoPdfParseError("ENCRYPTED");
    }
    throw new GeoPdfParseError("NO_GEOREF");
  }

  return { pageCount: doc.getPageCount(), producer, pages };
}

/**
 * Import-time viewport choice: the largest-area valid GEO viewport on the
 * page (inset/locator maps are small). Returned index is recorded in the
 * import row for debuggability.
 */
export function chooseMainViewport(page: GeoPdfPageGeoref): number {
  let best = 0;
  let bestArea = -1;
  page.viewports.forEach((vp, i) => {
    const area = (vp.bboxPt.x1 - vp.bboxPt.x0) * (vp.bboxPt.y1 - vp.bboxPt.y0);
    if (area > bestArea) {
      bestArea = area;
      best = i;
    }
  });
  return best;
}

/**
 * Rebase a viewport's page coordinates onto the page's RENDER BOX.
 *
 * The georeference is defined in PDF user space, whose origin is wherever the
 * MediaBox says. A rasteriser's output, though, starts at the corner of the
 * CropBox ∩ MediaBox — so its pixel (0,0) is user-space `renderBoxPt.{x,y}`.
 * Where those differ, every page point handed to a renderer is off by the box
 * origin, and since the ground coordinates are untouched the whole overlay
 * comes out uniformly SHIFTED: at 1:25 000 one point is 8.8 m, so a routine
 * ¼-inch trim is about 159 m of displacement, on a map that otherwise looks
 * perfectly normal.
 *
 * Translation only — no scale, no rotation — so the affine fit, its residuals
 * and every derived ground coordinate are unchanged. Do this once, before
 * building the transform, and the tile plan, clip polygon and warp meshes are
 * all in renderer space for free.
 */
export function rebaseViewportToRenderBox(
  viewport: GeoPdfViewport,
  renderBoxPt: { x: number; y: number },
): GeoPdfViewport {
  const { x, y } = renderBoxPt;
  if (x === 0 && y === 0) return viewport;
  return {
    ...viewport,
    bboxPt: {
      x0: viewport.bboxPt.x0 - x,
      y0: viewport.bboxPt.y0 - y,
      x1: viewport.bboxPt.x1 - x,
      y1: viewport.bboxPt.y1 - y,
    },
    controlPoints: viewport.controlPoints.map((point) => ({
      ...point,
      pagePt: { x: point.pagePt.x - x, y: point.pagePt.y - y },
    })),
    ...(viewport.boundsPolygonPt && {
      boundsPolygonPt: viewport.boundsPolygonPt.map((point) => ({
        x: point.x - x,
        y: point.y - y,
      })),
    }),
  };
}
