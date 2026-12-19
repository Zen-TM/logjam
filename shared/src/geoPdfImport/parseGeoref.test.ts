import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";

import { buildTestPdf, pdfName, validVp } from "./__fixtures__/buildTestPdf";
import {
  GeoPdfParseError,
  chooseMainViewport,
  parseGeoPdfGeoref,
  rebaseViewportToRenderBox,
  type GeoPdfViewport,
} from "./parseGeoref";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(__dirname, "__fixtures__", name)));

const expectCode = async (
  bytes: Uint8Array,
  code: GeoPdfParseError["code"],
) => {
  const err = await parseGeoPdfGeoref(bytes).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(GeoPdfParseError);
  expect((err as GeoPdfParseError).code).toBe(code);
};

describe("parseGeoPdfGeoref — tier 1: current Logjam export", () => {
  it("extracts the single GEO viewport with spec LPTS mapping", async () => {
    const result = await parseGeoPdfGeoref(fixture("logjam-a5.pdf"));
    expect(result.pageCount).toBe(1);
    expect(result.producer).toBe("Logjam GeoPDF Generator");
    expect(result.pages).toHaveLength(1);
    const [page] = result.pages;
    expect(page.pageWidthPt).toBe(421);
    expect(page.pageHeightPt).toBe(298);
    expect(page.viewports).toHaveLength(1);

    const vp = page.viewports[0];
    expect(vp.bboxPt).toEqual({ x0: 28, y0: 28, x1: 393, y1: 270 });
    expect(vp.quirks).toEqual([]);
    expect(vp.crs).toEqual({
      kind: "GEOGCS",
      wkt: expect.stringContaining("GEOGCS["),
      epsg: 4326,
    });
    // GPTS (lat, lon) swapped to lonLat; LPTS unit corners → BBox corners.
    expect(vp.controlPoints).toEqual([
      { pagePt: { x: 28, y: 28 }, lonLat: { lon: 150.2, lat: -33.7 } },
      { pagePt: { x: 393, y: 28 }, lonLat: { lon: 150.3, lat: -33.7 } },
      { pagePt: { x: 393, y: 270 }, lonLat: { lon: 150.3, lat: -33.6 } },
      { pagePt: { x: 28, y: 270 }, lonLat: { lon: 150.2, lat: -33.6 } },
    ]);
    expect(vp.boundsPolygonPt).toBeUndefined();
  });
});

describe("parseGeoPdfGeoref — tier 1b: legacy Logjam export (pre-fix)", () => {
  it("recovers georef via the Q0 + Q1 quirks", async () => {
    const result = await parseGeoPdfGeoref(fixture("logjam-legacy-a5.pdf"));
    const vp = result.pages[0].viewports[0];
    // Q0: WKT was a malformed PDF name — GCS unreadable, assume EPSG:4326.
    expect(vp.quirks).toContain("logjam-legacy-wkt-as-name");
    expect(vp.crs).toEqual({ kind: "EPSG_ONLY", epsg: 4326 });
    // Q1: LPTS were page fractions; control points land on the BBox corners.
    expect(vp.quirks).toContain("logjam-legacy-lpts");
    for (const [i, expected] of [
      { x: 28, y: 28 },
      { x: 393, y: 28 },
      { x: 393, y: 270 },
      { x: 28, y: 270 },
    ].entries()) {
      expect(vp.controlPoints[i].pagePt.x).toBeCloseTo(expected.x, 3);
      expect(vp.controlPoints[i].pagePt.y).toBeCloseTo(expected.y, 3);
    }
    expect(vp.controlPoints.map((cp) => cp.lonLat)).toEqual([
      { lon: 150.2, lat: -33.7 },
      { lon: 150.3, lat: -33.7 },
      { lon: 150.3, lat: -33.6 },
      { lon: 150.2, lat: -33.6 },
    ]);
  });
});

describe("parseGeoPdfGeoref — tier 1d: object-stream re-save", () => {
  it("parses the tier-1 fixture after an ObjStm/xref-stream rewrite", async () => {
    const doc = await PDFDocument.load(fixture("logjam-a5.pdf"), {
      updateMetadata: false,
    });
    const resaved = await doc.save({ useObjectStreams: true });
    const result = await parseGeoPdfGeoref(resaved);
    expect(result.pages[0].viewports[0].controlPoints[0]).toEqual({
      pagePt: { x: 28, y: 28 },
      lonLat: { lon: 150.2, lat: -33.7 },
    });
  });
});

describe("parseGeoPdfGeoref — tier 2: GDAL ISO32000 (MGA zone 56)", () => {
  it("extracts PROJCS WKT, EPSG and the Bounds neatline", async () => {
    const result = await parseGeoPdfGeoref(fixture("gdal-mga56.pdf"));
    const vp = result.pages[0].viewports[0];
    expect(vp.crs).toEqual({
      kind: "PROJCS",
      wkt: expect.stringContaining('PROJCS["GDA_1994_MGA_Zone_56"'),
      epsg: 28356,
    });
    expect(vp.bboxPt).toEqual({ x0: 0, y0: 0, x1: 64, y1: 48 });
    expect(vp.controlPoints).toHaveLength(4);
    // GDAL writes Bounds on the Measure dict (no quirk — that is the ISO spot).
    expect(vp.boundsPolygonPt).toHaveLength(4);
    expect(vp.quirks).toEqual([]);
    // TL control point: LPTS (0,1) → page (0, 48).
    const tl = vp.controlPoints[0];
    expect(tl.pagePt).toEqual({ x: 0, y: 48 });
    expect(tl.lonLat.lat).toBeCloseTo(-33.68054070517501, 10);
    expect(tl.lonLat.lon).toBeCloseTo(150.30328463812572, 10);
  });
});

describe("parseGeoPdfGeoref — synthetic cases (tier 1c)", () => {
  it("defaults LPTS to the BBox unit square when absent", async () => {
    const bytes = buildTestPdf({ vp: [validVp({}, { LPTS: undefined })] });
    const result = await parseGeoPdfGeoref(bytes);
    const vp = result.pages[0].viewports[0];
    expect(vp.quirks).toContain("lpts-defaulted");
    // ISO default pair order: (0,0) (0,1) (1,1) (1,0) — positional with GPTS.
    expect(vp.controlPoints.map((cp) => cp.pagePt)).toEqual([
      { x: 28, y: 28 },
      { x: 28, y: 270 },
      { x: 393, y: 270 },
      { x: 393, y: 28 },
    ]);
  });

  // Mutation: map LPTS through the min/max-sorted BBox instead of the BBox as
  // written, and the south-west corner lands at the top: the sheet draws
  // upside down.
  it("measures LPTS from the BBox corner written first, as ArcMap writes it top-first", async () => {
    // NSW Spatial Services sheets: BBox top edge first, so v = 1 is the bottom.
    const bytes = buildTestPdf({
      vp: [
        validVp(
          { BBox: [28, 270, 393, 28] },
          {
            LPTS: [0, 1, 1, 1, 1, 0, 0, 0],
            Bounds: [0, 1, 1, 1, 1, 0, 0, 0],
          },
        ),
      ],
    });
    const vp = (await parseGeoPdfGeoref(bytes)).pages[0].viewports[0];
    // GPTS is BL, BR, TR, TL: the same page corners as a bottom-first sheet.
    const corners = [
      { x: 28, y: 28 },
      { x: 393, y: 28 },
      { x: 393, y: 270 },
      { x: 28, y: 270 },
    ];
    expect(vp.controlPoints.map((cp) => cp.pagePt)).toEqual(corners);
    expect(vp.boundsPolygonPt).toEqual(corners);
    expect(vp.bboxPt).toEqual({ x0: 28, y0: 28, x1: 393, y1: 270 });
  });

  // Mutation: keep /Bounds as written, and the corners past the BBox (off the
  // page on an NSW sheet) are imported as a white band beside the map.
  it("clips Bounds to the viewport BBox, as ArcMap's lat/lon box overshoots it", async () => {
    // Mount Wilson 8930-1N: Bounds v runs from -0.045 to 1.045 of the BBox.
    const bytes = buildTestPdf({
      vp: [
        validVp(
          { BBox: [100, 100, 300, 200] },
          { Bounds: [0, -0.5, 1, 0.5, 1, 1, 0, 1] },
        ),
      ],
    });
    const vp = (await parseGeoPdfGeoref(bytes)).pages[0].viewports[0];
    // One corner reached y = 50, below the BBox: cut where its two edges
    // cross y = 100.
    expect(vp.boundsPolygonPt).toEqual([
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 300, y: 150 },
      { x: 300, y: 200 },
      { x: 100, y: 200 },
    ]);
    // Bounds wholly past the BBox leaves nothing to clip to: the BBox is used.
    const outside = buildTestPdf({
      vp: [
        validVp(
          { BBox: [100, 100, 300, 200] },
          { Bounds: [2, 2, 3, 2, 3, 3, 2, 3] },
        ),
      ],
    });
    expect(
      (await parseGeoPdfGeoref(outside)).pages[0].viewports[0].boundsPolygonPt,
    ).toBeUndefined();
  });

  it("accepts VP as a bare dict with the vp-not-array quirk", async () => {
    const result = await parseGeoPdfGeoref(buildTestPdf({ vp: validVp() }));
    expect(result.pages[0].viewports[0].quirks).toContain("vp-not-array");
  });

  it("accepts an EPSG-only GCS", async () => {
    const bytes = buildTestPdf({
      vp: [validVp({}, { GCS: { EPSG: 28356 } })],
    });
    const result = await parseGeoPdfGeoref(bytes);
    expect(result.pages[0].viewports[0].crs).toEqual({
      kind: "EPSG_ONLY",
      epsg: 28356,
    });
  });

  it("accepts a 3-point GPTS", async () => {
    const bytes = buildTestPdf({
      vp: [
        validVp(
          {},
          {
            GPTS: [-33.7, 150.2, -33.7, 150.3, -33.6, 150.3],
            LPTS: [0, 0, 1, 0, 1, 1],
          },
        ),
      ],
    });
    const result = await parseGeoPdfGeoref(bytes);
    expect(result.pages[0].viewports[0].controlPoints).toHaveLength(3);
  });

  it("skips non-GEO measure viewports without error", async () => {
    const bytes = buildTestPdf({
      vp: [
        validVp({}, { Subtype: pdfName("RL") }), // rectilinear measure scale
        validVp(),
      ],
    });
    const result = await parseGeoPdfGeoref(bytes);
    expect(result.pages[0].viewports).toHaveLength(1);
  });

  it("records the projcs-type-geogcs-wkt quirk and trusts the WKT", async () => {
    const bytes = buildTestPdf({
      vp: [
        validVp(
          {},
          {
            GCS: {
              Type: pdfName("PROJCS"),
              WKT: 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]]',
            },
          },
        ),
      ],
    });
    const result = await parseGeoPdfGeoref(bytes);
    const vp = result.pages[0].viewports[0];
    expect(vp.quirks).toContain("projcs-type-geogcs-wkt");
    expect(vp.crs.kind).toBe("GEOGCS");
  });

  it("clamps sub-epsilon GPTS overshoot with a quirk", async () => {
    const bytes = buildTestPdf({
      vp: [
        validVp(
          {},
          {
            GPTS: [
              -90.0000000005, 150.2, -33.7, 150.3, -33.6, 150.3, -33.6, 150.2,
            ],
          },
        ),
      ],
    });
    const result = await parseGeoPdfGeoref(bytes);
    const vp = result.pages[0].viewports[0];
    expect(vp.quirks).toContain("gpts-out-of-range");
    expect(vp.controlPoints[0].lonLat.lat).toBe(-90);
  });

  it("chooseMainViewport picks the largest-area viewport", async () => {
    const bytes = buildTestPdf({
      vp: [
        validVp({ BBox: [300, 200, 380, 260] }), // small locator
        validVp(),
      ],
    });
    const result = await parseGeoPdfGeoref(bytes);
    expect(chooseMainViewport(result.pages[0])).toBe(1);
  });
});

describe("parseGeoPdfGeoref — error codes", () => {
  it("NOT_A_PDF on junk bytes", async () => {
    await expectCode(new TextEncoder().encode("not a pdf at all"), "NOT_A_PDF");
  });

  it("NO_GEOREF when no page has a VP", async () => {
    await expectCode(buildTestPdf({}), "NO_GEOREF");
  });

  it("LGIDICT_ONLY when TerraGo georef exists but no ISO VP", async () => {
    await expectCode(buildTestPdf({ lgiDict: true }), "LGIDICT_ONLY");
  });

  it("MALFORMED_GEOREF on GPTS/LPTS length mismatch", async () => {
    await expectCode(
      buildTestPdf({ vp: [validVp({}, { LPTS: [0, 0, 1, 0] })] }),
      "MALFORMED_GEOREF",
    );
  });

  it("MALFORMED_GEOREF on odd-length GPTS", async () => {
    await expectCode(
      buildTestPdf({
        vp: [validVp({}, { GPTS: [-33.7, 150.2, -33.7, 150.3, -33.6] })],
      }),
      "MALFORMED_GEOREF",
    );
  });

  it("MALFORMED_GEOREF on far out-of-range GPTS", async () => {
    await expectCode(
      buildTestPdf({
        vp: [
          validVp(
            {},
            { GPTS: [-91.5, 150.2, -33.7, 150.3, -33.6, 150.3, -33.6, 150.2] },
          ),
        ],
      }),
      "MALFORMED_GEOREF",
    );
  });

  // A made-up sheet over the 180° line, 0.1° wide. GPTS is (lat, lon) in
  // BL, BR, TR, TL order.
  const acrossLine = (west: number, east: number) => [
    -17.1,
    west,
    -17.1,
    east,
    -17,
    east,
    -17,
    west,
  ];
  const lons = async (gpts: number[]) => {
    const result = await parseGeoPdfGeoref(
      buildTestPdf({ vp: [validVp({}, { GPTS: gpts })] }),
    );
    const vp = result.pages[0].viewports[0];
    return { vp, lons: vp.controlPoints.map((cp) => cp.lonLat.lon) };
  };

  // Mutation: restore the old `Math.abs(lon) > 180 + GPTS_CLAMP_EPSILON_DEG`
  // refusal, and the first sheet throws; drop the `wrapLon` unwrap, and the
  // second keeps -179.95 on its east edge.
  it("reads a sheet across the 180° line written either way, continuous", async () => {
    const past = await lons(acrossLine(179.95, 180.05));
    const wrapped = await lons(acrossLine(179.95, -179.95));
    expect(past.lons).toEqual([179.95, 180.05, 180.05, 179.95]);
    expect(wrapped.lons.map((l) => Math.round(l * 1e6) / 1e6)).toEqual(
      past.lons,
    );
    expect(past.vp.quirks).toEqual([]);
    expect(wrapped.vp.quirks).toEqual([]);
  });

  it("keeps a sheet written west of -180 as it is", async () => {
    const { lons: got } = await lons(acrossLine(-180.05, -179.95));
    expect(got).toEqual([-180.05, -179.95, -179.95, -180.05]);
  });

  // A sheet wider than 180° is not a crossing: its longitudes already grow with
  // the page, so unwrapping would mirror it into a 20° box. Mutation: unwrap
  // every point further than 180° from the first (the `crossing` test dropped
  // to its first clause), and both sheets change.
  it.each([
    ["wider than half the world", -170, 170],
    ["the whole world", -180, 180],
  ])("keeps a sheet %s as written", async (_name, west, east) => {
    const { vp, lons: got } = await lons(acrossLine(west, east));
    expect(got).toEqual([west, east, east, west]);
    expect(vp.quirks).toEqual([]);
  });

  // Only one corner written across the line (a UTM sheet's grid convergence
  // puts one corner a hair past 180°): the one triangle of the first three
  // corners still turns the page's way, so a check of it alone keeps +179.99.
  // Mutation: test only the base triangle in `geoOrientation`, not each other
  // point against its edges.
  it("reads a sheet with only one corner written across the line", async () => {
    const { lons: got } = await lons([
      -17.1, -179.99, -17.105, -179.89, -17.005, -179.91, -17, 179.99,
    ]);
    expect(got.map((l) => Math.round(l * 1e6) / 1e6)).toEqual([
      -179.99, -179.89, -179.91, -180.01,
    ]);
  });

  // A GPTS of any length: a 12 × 12 grid of points over the line, the east
  // half written wrapped. Mutation: check every triangle of the points (O(n³),
  // and a spread of 280,000 turns throws RangeError) instead of the base and
  // each point against it.
  it("reads a long GPTS across the line", async () => {
    const lpts: number[] = [];
    const gpts: number[] = [];
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 12; j++) {
        const [u, v] = [j / 11, i / 11];
        const lon = 179.95 + 0.1 * u;
        lpts.push(u, v);
        gpts.push(-17.1 + 0.1 * v, lon > 180 ? lon - 360 : lon);
      }
    const result = await parseGeoPdfGeoref(
      buildTestPdf({ vp: [validVp({}, { GPTS: gpts, LPTS: lpts })] }),
    );
    const got = result.pages[0].viewports[0].controlPoints.map(
      (cp) => cp.lonLat.lon,
    );
    expect(got).toHaveLength(144);
    expect(Math.max(...got)).toBeCloseTo(180.05, 6);
    expect(Math.min(...got)).toBeCloseTo(179.95, 6);
  });

  // Mutation: lower MAX_GPTS_LON_DEG to 180 + GPTS_CLAMP_EPSILON_DEG and the
  // sheets above are refused; raise it past 400 and this one is read.
  it("MALFORMED_GEOREF on a longitude beyond a turn", async () => {
    await expectCode(
      buildTestPdf({
        vp: [validVp({}, { GPTS: acrossLine(179.95, 400) })],
      }),
      "MALFORMED_GEOREF",
    );
  });

  it("MALFORMED_GEOREF on collinear control points", async () => {
    await expectCode(
      buildTestPdf({
        vp: [
          validVp(
            {},
            {
              GPTS: [-33.7, 150.2, -33.65, 150.25, -33.6, 150.3],
              LPTS: [0, 0, 0.5, 0.5, 1, 1],
            },
          ),
        ],
      }),
      "MALFORMED_GEOREF",
    );
  });

  it("MALFORMED_GEOREF on degenerate BBox", async () => {
    await expectCode(
      buildTestPdf({ vp: [validVp({ BBox: [28, 28, 28, 270] })] }),
      "MALFORMED_GEOREF",
    );
  });

  it("MALFORMED_GEOREF when a non-Logjam GCS has neither WKT nor EPSG", async () => {
    await expectCode(
      buildTestPdf({ vp: [validVp({}, { GCS: { Type: pdfName("GEOGCS") } })] }),
      "MALFORMED_GEOREF",
    );
  });
});

describe("render box and page rotation", () => {
  it("reports the full page as the render box for an ordinary sheet", async () => {
    const result = await parseGeoPdfGeoref(buildTestPdf({ vp: [validVp()] }));
    const page = result.pages[0];
    expect(page.renderBoxPt).toEqual({ x: 0, y: 0, width: 421, height: 298 });
    expect(page.rotationDeg).toBe(0);
  });

  it("reports a MediaBox origin that isn't at (0,0)", async () => {
    const result = await parseGeoPdfGeoref(
      buildTestPdf({ vp: [validVp()], mediaBoxOrigin: { x: 20, y: 20 } }),
    );
    // Same 421×298 sheet — only the origin moved, which is exactly the case a
    // width/height comparison cannot see.
    expect(result.pages[0].renderBoxPt).toEqual({
      x: 20,
      y: 20,
      width: 421,
      height: 298,
    });
  });

  it("intersects the CropBox with the MediaBox", async () => {
    const result = await parseGeoPdfGeoref(
      buildTestPdf({
        vp: [validVp()],
        cropBox: { x0: 18, y0: 18, x1: 500, y1: 280 },
      }),
    );
    expect(result.pages[0].renderBoxPt).toEqual({
      x: 18,
      y: 18,
      // Clipped to the MediaBox's right edge at 421, not the CropBox's 500.
      width: 403,
      height: 262,
    });
  });

  it("normalises /Rotate, including the value dimensions can't reveal", async () => {
    for (const [rotate, expected] of [
      [90, 90],
      [180, 180],
      [-90, 270],
    ] as const) {
      const result = await parseGeoPdfGeoref(
        buildTestPdf({ vp: [validVp()], rotate }),
      );
      expect(result.pages[0].rotationDeg).toBe(expected);
    }
  });
});

describe("rebaseViewportToRenderBox", () => {
  it("is a pure translation of every page-space value", async () => {
    const atOrigin = (
      await parseGeoPdfGeoref(buildTestPdf({ vp: [validVp()] }))
    ).pages[0];
    const offset = (
      await parseGeoPdfGeoref(
        buildTestPdf({ vp: [validVp()], mediaBoxOrigin: { x: 20, y: 35 } }),
      )
    ).pages[0];

    // The georeference is identical in user space; only the page's own origin
    // differs. Rebased onto their render boxes, the two must agree exactly —
    // that is what stops the offset sheet rendering ~176 m to one side.
    const rebasedOffset = rebaseViewportToRenderBox(
      // The VP is written in absolute user space, so shift it as a producer
      // targeting this MediaBox would have.
      shiftViewport(offset.viewports[0], 20, 35),
      offset.renderBoxPt,
    );
    expect(rebasedOffset.bboxPt).toEqual(atOrigin.viewports[0].bboxPt);
    expect(rebasedOffset.controlPoints.map((cp) => cp.pagePt)).toEqual(
      atOrigin.viewports[0].controlPoints.map((cp) => cp.pagePt),
    );
  });

  it("returns the viewport untouched when the box is already at the origin", async () => {
    const page = (await parseGeoPdfGeoref(buildTestPdf({ vp: [validVp()] })))
      .pages[0];
    expect(rebaseViewportToRenderBox(page.viewports[0], page.renderBoxPt)).toBe(
      page.viewports[0],
    );
  });
});

/** Move a parsed viewport's page coordinates, standing in for a producer that
 * wrote its /VP against a shifted MediaBox. */
function shiftViewport(
  viewport: GeoPdfViewport,
  dx: number,
  dy: number,
): GeoPdfViewport {
  return {
    ...viewport,
    bboxPt: {
      x0: viewport.bboxPt.x0 + dx,
      y0: viewport.bboxPt.y0 + dy,
      x1: viewport.bboxPt.x1 + dx,
      y1: viewport.bboxPt.y1 + dy,
    },
    controlPoints: viewport.controlPoints.map((cp) => ({
      ...cp,
      pagePt: { x: cp.pagePt.x + dx, y: cp.pagePt.y + dy },
    })),
  };
}

describe("GeoPdfParseError", () => {
  // Mutation: put `detail` back into the message.
  it("keeps the file-derived detail out of its message, which is what a log prints", () => {
    const err = new GeoPdfParseError("MALFORMED_GEOREF", "Secret Creek.pdf");
    expect(err.message).toBe("MALFORMED_GEOREF");
    expect(String(err)).not.toContain("Secret Creek");
    expect(err.detail).toBe("Secret Creek.pdf");
  });
});
