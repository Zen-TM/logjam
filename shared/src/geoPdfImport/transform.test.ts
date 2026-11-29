import { readFileSync } from "node:fs";
import { join } from "node:path";
import proj4 from "proj4";
import { describe, expect, it } from "vitest";

import {
  ATLANTIC_LAEA_SHEET,
  buildTestPdf,
  NZTM_SHEET,
  pdfName,
  UTM12N_SHEET,
  validVp,
  type TestPdfValue,
} from "./__fixtures__/buildTestPdf";
import { wrapLon } from "../placeGeo";
import { parseGeoPdfGeoref, type GeoPdfViewport } from "./parseGeoref";
import { buildGeoTransform } from "./transform";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(__dirname, "__fixtures__", name)));

const EXTENT = { north: -33.6, south: -33.7, east: 150.3, west: 150.2 };
const MGA56 = "+proj=utm +zone=56 +south +ellps=GRS80 +units=m +no_defs";
const WGS84 = "+proj=longlat +datum=WGS84 +no_defs";

describe("buildGeoTransform — Logjam fixture (GEOGCS → Web Mercator plane)", () => {
  const load = async () => {
    const parsed = await parseGeoPdfGeoref(fixture("logjam-a5.pdf"));
    return buildGeoTransform(parsed.pages[0].viewports[0]);
  };

  it("is an exact affine in the Web Mercator plane", async () => {
    const t = await load();
    expect(t.kind).toBe("affine");
    expect(t.planeIsWebMercator).toBe(true);
    expect(t.planeCrs).toBe("EPSG:3857");
    expect(t.maxResidualFractionOfWidth).toBeLessThan(1e-9);
  });

  it("reproduces the generator extent at the BBox corners", async () => {
    const t = await load();
    const corners: [{ x: number; y: number }, { lon: number; lat: number }][] =
      [
        [
          { x: 28, y: 28 },
          { lon: EXTENT.west, lat: EXTENT.south },
        ],
        [
          { x: 393, y: 28 },
          { lon: EXTENT.east, lat: EXTENT.south },
        ],
        [
          { x: 393, y: 270 },
          { lon: EXTENT.east, lat: EXTENT.north },
        ],
        [
          { x: 28, y: 270 },
          { lon: EXTENT.west, lat: EXTENT.north },
        ],
      ];
    for (const [pagePt, lonLat] of corners) {
      const g = t.pageToLonLat(pagePt);
      expect(Math.abs(g.lon - lonLat.lon)).toBeLessThan(1e-9);
      expect(Math.abs(g.lat - lonLat.lat)).toBeLessThan(1e-9);
      const back = t.lonLatToPage(lonLat);
      expect(Math.abs(back.x - pagePt.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - pagePt.y)).toBeLessThan(1e-6);
    }
  });

  it("interior points are exact too (page raster is affine in 3857)", async () => {
    const t = await load();
    // Mercator midpoint of the extent, not the lat midpoint.
    const centre = t.pageToLonLat({ x: (28 + 393) / 2, y: (28 + 270) / 2 });
    expect(Math.abs(centre.lon - 150.25)).toBeLessThan(1e-9);
    const [, expectedMercMidLat] = proj4(
      "EPSG:3857",
      WGS84,
      proj4(WGS84, "EPSG:3857", [150.25, EXTENT.south]).map(
        (v, i) =>
          (v + proj4(WGS84, "EPSG:3857", [150.25, EXTENT.north])[i]) / 2,
      ),
    );
    expect(Math.abs(centre.lat - expectedMercMidLat)).toBeLessThan(1e-9);
  });

  it("wgs84Bounds equals the extent", async () => {
    const t = await load();
    expect(t.wgs84Bounds.north).toBeCloseTo(EXTENT.north, 9);
    expect(t.wgs84Bounds.south).toBeCloseTo(EXTENT.south, 9);
    expect(t.wgs84Bounds.east).toBeCloseTo(EXTENT.east, 9);
    expect(t.wgs84Bounds.west).toBeCloseTo(EXTENT.west, 9);
  });
});

describe("buildGeoTransform — legacy Logjam fixture", () => {
  it("recovers the same georef through the quirk path", async () => {
    const parsed = await parseGeoPdfGeoref(fixture("logjam-legacy-a5.pdf"));
    const t = buildGeoTransform(parsed.pages[0].viewports[0]);
    const g = t.pageToLonLat({ x: 28, y: 270 });
    expect(Math.abs(g.lon - EXTENT.west)).toBeLessThan(1e-6);
    expect(Math.abs(g.lat - EXTENT.north)).toBeLessThan(1e-6);
  });
});

describe("buildGeoTransform — GDAL MGA fixture (PROJCS plane)", () => {
  const load = async () => {
    const parsed = await parseGeoPdfGeoref(fixture("gdal-mga56.pdf"));
    return buildGeoTransform(parsed.pages[0].viewports[0]);
  };

  it("fits an affine in the MGA plane with negligible residual", async () => {
    const t = await load();
    expect(t.kind).toBe("affine");
    expect(t.planeIsWebMercator).toBe(false);
    expect(t.planeCrs).toBe("EPSG:28356");
    // GPTS precision limits exactness; the GeoTIFF grid was exact metres.
    expect(t.maxResidualPlaneUnits).toBeLessThan(0.01); // < 1 cm
  });

  it("maps page corners to the GeoTIFF's MGA corners", async () => {
    const t = await load();
    // 64×48 px at 10 m/px, top-left E 250000 N 6270000 (fixture README).
    const cases: [{ x: number; y: number }, [number, number]][] = [
      [{ x: 0, y: 48 }, [250000, 6270000]],
      [{ x: 64, y: 48 }, [250640, 6270000]],
      [{ x: 64, y: 0 }, [250640, 6269520]],
      [{ x: 0, y: 0 }, [250000, 6269520]],
    ];
    for (const [pagePt, [east, north]] of cases) {
      const q = t.pageToPlane(pagePt);
      expect(Math.abs(q.x - east)).toBeLessThan(0.02);
      expect(Math.abs(q.y - north)).toBeLessThan(0.02);
    }
  });

  it("pageToLonLat cross-checks against direct proj4 MGA→WGS84", async () => {
    const t = await load();
    const q = { x: 250320, y: 6269760 }; // centre of the raster in MGA
    const [lon, lat] = proj4(MGA56, WGS84, [q.x, q.y]);
    const g = t.pageToLonLat(t.planeToPage(q));
    expect(Math.abs(g.lon - lon)).toBeLessThan(1e-9);
    expect(Math.abs(g.lat - lat)).toBeLessThan(1e-9);
  });

  it("pageToMercator composes MGA → WGS84 → 3857", async () => {
    const t = await load();
    const pagePt = { x: 32, y: 24 };
    const g = t.pageToLonLat(pagePt);
    const [mx, my] = proj4(WGS84, "EPSG:3857", [g.lon, g.lat]);
    const m = t.pageToMercator(pagePt);
    expect(Math.abs(m.x - mx)).toBeLessThan(1e-6);
    expect(Math.abs(m.y - my)).toBeLessThan(1e-6);
    const back = t.mercatorToPage(m);
    expect(Math.abs(back.x - pagePt.x)).toBeLessThan(1e-6);
    expect(Math.abs(back.y - pagePt.y)).toBeLessThan(1e-6);
  });
});

describe("buildGeoTransform — homography fallback on a keystone georef", () => {
  // Synthetic viewport whose 4 control points are NOT an affine image:
  // a trapezoid in the plane against a rectangle in page space.
  const keystoneVp = (): GeoPdfViewport => {
    const pagePts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    // Plane (3857) targets: bottom edge wider than top — pure keystone.
    const planePts = [
      { x: 16720000, y: -3990000 },
      { x: 16730000, y: -3990000 },
      { x: 16729000, y: -3980000 },
      { x: 16721000, y: -3980000 },
    ];
    const controlPoints = pagePts.map((pagePt, i) => {
      const [lon, lat] = proj4("EPSG:3857", WGS84, [
        planePts[i].x,
        planePts[i].y,
      ]);
      return { pagePt, lonLat: { lon, lat } };
    });
    return {
      bboxPt: { x0: 0, y0: 0, x1: 100, y1: 100 },
      controlPoints,
      crs: { kind: "EPSG_ONLY", epsg: 4326 },
      quirks: [],
    };
  };

  it("upgrades to a homography and nails all four corners", () => {
    const t = buildGeoTransform(keystoneVp());
    expect(t.kind).toBe("homography");
    expect(t.maxResidualPlaneUnits).toBeLessThan(1e-4);
    const vp = keystoneVp();
    for (const cp of vp.controlPoints) {
      const g = t.pageToLonLat(cp.pagePt);
      expect(Math.abs(g.lon - cp.lonLat.lon)).toBeLessThan(1e-9);
      expect(Math.abs(g.lat - cp.lonLat.lat)).toBeLessThan(1e-9);
      const back = t.lonLatToPage(cp.lonLat);
      expect(Math.abs(back.x - cp.pagePt.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - cp.pagePt.y)).toBeLessThan(1e-6);
    }
  });
});

describe("buildGeoTransform — projections that do not cover Sydney", () => {
  // GPTS is (lat, lon) in BL, BR, TR, TL order; the BBox corners are
  // (28,28), (393,28), (393,270), (28,270).
  const bboxCorners = [
    { x: 28, y: 28 },
    { x: 393, y: 28 },
    { x: 393, y: 270 },
    { x: 28, y: 270 },
  ];

  const cases: [string, Record<string, TestPdfValue>, string][] = [
    ["NZTM2000", NZTM_SHEET, "EPSG:2193"],
    ["UTM zone 12N", UTM12N_SHEET, "EPSG:32612"],
    ["mid-Atlantic LAEA, WKT only", ATLANTIC_LAEA_SHEET, "WKT"],
  ];

  for (const [label, sheet, planeCrs] of cases) {
    it(`reads a ${label} sheet and places its corners`, async () => {
      const parsed = await parseGeoPdfGeoref(
        buildTestPdf({ vp: [validVp({}, sheet)] }),
      );
      const t = buildGeoTransform(parsed.pages[0].viewports[0]);
      expect(t.planeCrs).toBe(planeCrs);
      const gpts = sheet.GPTS as number[];
      bboxCorners.forEach((pagePt, i) => {
        const g = t.pageToLonLat(pagePt);
        expect(Math.abs(g.lat - gpts[i * 2]!)).toBeLessThan(1e-3);
        expect(Math.abs(g.lon - gpts[i * 2 + 1]!)).toBeLessThan(1e-3);
      });
    });
  }

  // Centred on the date line, so its antipode is lon 0: a probe that averaged
  // longitudes without wrapping would land there and proj4 would throw.
  it("probes a sheet across 180° on the sheet", async () => {
    const wkt = (NZTM_SHEET.GCS as { WKT: string }).WKT.replace(
      /PROJCS\["[^"]*"/,
      'PROJCS["Date line LAEA"',
    ).replace(
      /PROJECTION\["Transverse_Mercator"\].*\],UNIT\["metre",1\]\]$/,
      'PROJECTION["Lambert_Azimuthal_Equal_Area"],PARAMETER["latitude_of_center",0],PARAMETER["longitude_of_center",180],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1]]',
    );
    const sheet = {
      GPTS: [-0.05, 179.95, -0.05, -179.95, 0.05, -179.95, 0.05, 179.95],
      GCS: { Type: pdfName("PROJCS"), WKT: wkt },
    };
    const parsed = await parseGeoPdfGeoref(
      buildTestPdf({ vp: [validVp({}, sheet)] }),
    );
    expect(buildGeoTransform(parsed.pages[0].viewports[0]).planeCrs).toBe(
      "WKT",
    );
  });
});

// Made-up sheets wider than half the world that do not cross 180°: no
// longitude is moved into a "sheet copy". Mutation: move them whenever the
// sheet is narrower than a whole turn (`copyMoves` reduced to its first
// clause), and the inset sheet's west margin folds east; move them whatever
// the sheet, and the west edge of -180..180 folds onto its east.
describe("buildGeoTransform — a sheet wider than half the world", () => {
  const corners = [
    { x: 28, y: 28 },
    { x: 393, y: 28 },
    { x: 393, y: 270 },
    { x: 28, y: 270 },
  ];
  it.each([
    [-170, 170],
    [-180, 180],
  ])("places the corners of a sheet %d..%d", async (west, east) => {
    const parsed = await parseGeoPdfGeoref(
      buildTestPdf({
        vp: [validVp({}, { GPTS: [-10, west, -10, east, 10, east, 10, west] })],
      }),
    );
    const vp = parsed.pages[0].viewports[0];
    const t = buildGeoTransform(vp);
    corners.forEach((pagePt, i) => {
      const want = vp.controlPoints[i].lonLat;
      const g = t.pageToLonLat(pagePt);
      expect(Math.abs(g.lon - want.lon)).toBeLessThan(1e-6);
      expect(Math.abs(g.lat - want.lat)).toBeLessThan(1e-6);
      const back = t.lonLatToPage(want);
      expect(Math.abs(back.x - pagePt.x)).toBeLessThan(0.1);
      expect(Math.abs(back.y - pagePt.y)).toBeLessThan(0.1);
    });
    expect(t.wgs84Bounds.east - t.wgs84Bounds.west).toBeCloseTo(east - west, 3);
  });

  // The neatline's west margin runs past the first control point, to about
  // -177°: still the sheet's own west, not a point near its east edge.
  it("keeps a wide sheet's margin on its own side", async () => {
    const parsed = await parseGeoPdfGeoref(
      buildTestPdf({
        vp: [
          validVp(
            {},
            {
              GPTS: [-10, -170, -10, 179, 10, 179, 10, -170],
              LPTS: [0.02, 0, 1, 0, 1, 1, 0.02, 1],
            },
          ),
        ],
      }),
    );
    const { west, east } = buildGeoTransform(
      parsed.pages[0].viewports[0],
    ).wgs84Bounds;
    expect(west).toBeLessThan(-175);
    expect(east - west).toBeGreaterThan(350);
  });
});

// A projected sheet that touches 180° without crossing it: a point a hair
// past its east edge comes back from the plane wrapped. Mutation: move a
// longitude into the sheet's copy only when a control point is past ±180,
// and it reads -179.99…, a world away.
it("keeps a point just past a projected sheet's 180° edge on the sheet's side", async () => {
  const wkt = (UTM12N_SHEET.GCS as { WKT: string }).WKT.replace(
    '"WGS 84 / UTM zone 12N"',
    '"WGS 84 / UTM zone 60N"',
  ).replace('"central_meridian",-111', '"central_meridian",177');
  const parsed = await parseGeoPdfGeoref(
    buildTestPdf({
      vp: [
        validVp(
          {},
          {
            GCS: { Type: pdfName("PROJCS"), EPSG: 32660, WKT: wkt },
            GPTS: [17, 179.9, 17, 180, 17.1, 180, 17.1, 179.9],
          },
        ),
      ],
    }),
  );
  const t = buildGeoTransform(parsed.pages[0].viewports[0]);
  expect(t.pageToLonLat({ x: 400, y: 150 }).lon).toBeGreaterThan(180);
  expect(t.wgs84Bounds.east - t.wgs84Bounds.west).toBeLessThan(0.2);
});

// A projection centred on 0° over a sheet written -170..170: the probe that
// checks the CRS reads the sheet's middle, 0°. Mutation: take the middle as
// the mean of longitudes wrapped about the first point (-180°, this
// projection's antipode, where proj4 fails) and the CRS is refused.
it("probes a sheet wider than half the world at its middle", async () => {
  const wkt = (NZTM_SHEET.GCS as { WKT: string }).WKT.replace(
    /PROJCS\["[^"]*"/,
    'PROJCS["Greenwich LAEA"',
  ).replace(
    /PROJECTION\["Transverse_Mercator"\].*\],UNIT\["metre",1\]\]$/,
    'PROJECTION["Lambert_Azimuthal_Equal_Area"],PARAMETER["latitude_of_center",0],PARAMETER["longitude_of_center",0],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1]]',
  );
  const parsed = await parseGeoPdfGeoref(
    buildTestPdf({
      vp: [
        validVp(
          {},
          {
            GCS: { Type: pdfName("PROJCS"), WKT: wkt },
            GPTS: [-10, -170, -10, 170, 10, 170, 10, -170],
          },
        ),
      ],
    }),
  );
  expect(buildGeoTransform(parsed.pages[0].viewports[0]).planeCrs).toBe("WKT");
});

// Made-up sheets 0.1° wide over the 180° line, written each way round.
describe("buildGeoTransform — a sheet across the 180° line", () => {
  const corners = [
    { x: 28, y: 28 },
    { x: 393, y: 28 },
    { x: 393, y: 270 },
    { x: 28, y: 270 },
  ];
  const gpts = (west: number, east: number) => [
    -17.1,
    west,
    -17.1,
    east,
    -17,
    east,
    -17,
    west,
  ];
  const UTM60N: Record<string, TestPdfValue> = {
    GCS: {
      Type: pdfName("PROJCS"),
      EPSG: 32660,
      WKT: (UTM12N_SHEET.GCS as { WKT: string }).WKT.replace(
        '"WGS 84 / UTM zone 12N"',
        '"WGS 84 / UTM zone 60N"',
      ).replace('"central_meridian",-111', '"central_meridian",177'),
    },
  };
  const cases: [string, Record<string, TestPdfValue>, string][] = [
    ["east edge as 180.05", { GPTS: gpts(179.95, 180.05) }, "EPSG:3857"],
    ["east edge as -179.95", { GPTS: gpts(179.95, -179.95) }, "EPSG:3857"],
    ["both edges below -180", { GPTS: gpts(-180.05, -179.95) }, "EPSG:3857"],
    [
      "in UTM zone 60N",
      { ...UTM60N, GPTS: gpts(179.95, -179.95) },
      "EPSG:32660",
    ],
  ];

  // Mutation: take `+over` off WEB_MERCATOR (the east edge lands a world
  // away and the corners miss by thousands of kilometres); drop the `lonNear`
  // in `planeToLonLat` and the UTM case reads its east edge as -179.95; drop it
  // in `lonLatToPlane` and a longitude wrapped into [-180, 180] lands a world
  // away from the page.
  for (const [label, sheet, planeCrs] of cases) {
    it(`places the corners and the centre of a sheet with its ${label}`, async () => {
      const parsed = await parseGeoPdfGeoref(
        buildTestPdf({ vp: [validVp({}, sheet)] }),
      );
      const vp = parsed.pages[0].viewports[0];
      const t = buildGeoTransform(vp);
      expect(t.planeCrs).toBe(planeCrs);
      // 1e-6° is about 0.1 m; a UTM plane is only near-affine for a sheet
      // drawn square in degrees, so it gets 1e-4° (about 10 m).
      const tol = planeCrs === "EPSG:3857" ? 1e-6 : 1e-4;
      corners.forEach((pagePt, i) => {
        const want = vp.controlPoints[i].lonLat;
        const g = t.pageToLonLat(pagePt);
        expect(Math.abs(g.lon - want.lon)).toBeLessThan(tol);
        expect(Math.abs(g.lat - want.lat)).toBeLessThan(tol);
        for (const lonLat of [want, { ...want, lon: wrapLon(want.lon) }]) {
          const back = t.lonLatToPage(lonLat);
          expect(Math.abs(back.x - pagePt.x)).toBeLessThan(0.1);
          expect(Math.abs(back.y - pagePt.y)).toBeLessThan(0.1);
        }
      });
      const centre = t.pageToLonLat({ x: (28 + 393) / 2, y: (28 + 270) / 2 });
      expect(Math.abs(Math.abs(centre.lon) - 180)).toBeLessThan(1e-6);
      expect(Math.abs(centre.lat + 17.05)).toBeLessThan(1e-3);
      const { west, east } = t.wgs84Bounds;
      expect(east - west).toBeCloseTo(0.1, 3);
      // The Mercator the tile planner reads is one piece too.
      const m0 = t.pageToMercator(corners[0]);
      const m1 = t.pageToMercator(corners[1]);
      expect(Math.abs(m1.x - m0.x)).toBeLessThan(15_000);
    });
  }
});
