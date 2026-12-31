import { expect, test, type Page, type Route } from "./__fixtures__/test";
import { NSW_MISSING_TILE_BODY, NSW_REGION } from "@logjam/shared";
// Deliberate subpath imports: the import parser is kept out of the shared
// barrel so pdf-lib never rides into the web bundle.
import {
  parseGeoPdfGeoref,
  chooseMainViewport,
} from "@logjam/shared/dist/geoPdfImport/parseGeoref.js";
import { buildGeoTransform } from "@logjam/shared/dist/geoPdfImport/transform.js";
import {
  baseTilePng,
  nswIndex,
  nswMvt,
  statewideArchives,
  unreadableHeights,
} from "./__fixtures__/geoPdfTiles";

// The in-browser GeoPDF renderer, driven through the dev-only bench page
// (geopdf-bench.html) with every network read stubbed: made-up base tiles and
// PMTiles archives, so it needs no API and no tile server.
//
// Mutations, each turning a test below red (checked by hand when written):
//  - seams, at a DEM tile edge: set DEM_HALO_TILE_ROWS and DEM_READ_MARGIN_PX
//    in terrain.ts both to 0 (each alone is covered by the other, so only
//    the pair is red here; terrain.test.ts is red on the halo alone)
//  - seams: resample the terrain from the wrong source row (render.ts, the
//    `block.r0 * TILE_SIZE` argument to resampleGrid)
//  - refusal: drop the `checkPlan` call in render.ts
//  - pixel check: drop the `opaque(...)` test in render.ts's strip loop
//  - vector labels: draw a label only in the strip holding its anchor
//    (`label.y < top || label.y >= bottom` in drawBasemapLabels)
//  - cancel: have the client wait for the worker instead of terminating it

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
test.skip(
  !baseURL.startsWith("http://localhost"),
  "needs the local dev server",
);

const archives = statewideArchives();
const PROTOMAPS_ARCHIVE = NSW_REGION.vector!.archivePath;
const ARCHIVE_PATHS: Record<string, Buffer> = {
  [NSW_REGION.terrain.hillshade.archivePath]: archives.heights,
  [NSW_REGION.terrain.slope.archivePath]: archives.slope,
  [NSW_REGION.terrain.contours.archivePath]: archives.contours,
  [NSW_REGION.terrain.land.archivePath]: archives.land,
  [PROTOMAPS_ARCHIVE]: archives.basemap,
};

type Seen = { tiles: number; archives: number; zooms: Set<number> };

/** Answer every read the renderer makes from the fixtures, counting them. */
async function stubNetwork(
  page: Page,
  opts: { delayMs?: number; unreadableHeights?: boolean } = {},
) {
  const broken = opts.unreadableHeights ? unreadableHeights() : null;
  const seen: Seen = { tiles: 0, archives: 0, zooms: new Set() };
  const delay = () =>
    opts.delayMs ? new Promise((r) => setTimeout(r, opts.delayMs)) : null;
  await page.route("https://maps.six.nsw.gov.au/**", async (route: Route) => {
    seen.tiles++;
    await delay();
    // .../tile/{z}/{y}/{x}
    const [z, y, x] = new URL(route.request().url()).pathname
      .split("/")
      .slice(-3)
      .map(Number) as [number, number, number];
    seen.zooms.add(z);
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      headers: { "access-control-allow-origin": "*" },
      body: baseTilePng(z, x, y),
    });
  });
  await page.route("**/master/**", async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const body =
      broken && path === NSW_REGION.terrain.hillshade.archivePath
        ? broken
        : ARCHIVE_PATHS[path];
    if (!body) return route.fulfill({ status: 404 });
    seen.archives++;
    await delay();
    const m = /bytes=(\d+)-(\d+)/.exec(
      route.request().headers()["range"] ?? "",
    );
    // A version, as CloudFront serves one: the persistent cache files tiles under it.
    const etag = `"fixture-${body.length}"`;
    if (!m) return route.fulfill({ status: 200, headers: { etag }, body });
    const a = Number(m[1]);
    const b = Math.min(Number(m[2]), body.length - 1);
    await route.fulfill({
      status: 206,
      headers: { "content-range": `bytes ${a}-${b}/${body.length}`, etag },
      body: body.subarray(a, b + 1),
    });
  });
  return seen;
}

/**
 * The NSW Base Map's tile server: `status` is what a tile of zoom `z` answers,
 * `deepest` the last zoom its tile index holds, and `seen` collects the zooms
 * asked for.
 */
async function stubNsw(
  page: Page,
  status: (z: number) => number = () => 200,
  deepest = 16,
) {
  const zooms = new Set<number>();
  const index = JSON.stringify({ index: nswIndex(deepest) });
  await page.route("https://portal.spatial.nsw.gov.au/**", async (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/tilemap"))
      return route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*" },
        body: index,
      });
    // .../tile/{z}/{y}/{x}.pbf
    const [z, y, x] = new URL(route.request().url()).pathname
      .replace(".pbf", "")
      .split("/")
      .slice(-3)
      .map(Number) as [number, number, number];
    zooms.add(z);
    const code = status(z);
    await route.fulfill({
      status: code,
      headers: { "access-control-allow-origin": "*" },
      body:
        code === 200 ? nswMvt(x, y) : code === 500 ? NSW_MISSING_TILE_BODY : "",
    });
  });
  return zooms;
}

async function openBench(page: Page) {
  await page.goto("/geopdf-bench.html");
  await page.waitForFunction(() => "geoPdfBench" in window);
}

test.describe("the in-browser GeoPDF renderer", () => {
  test.setTimeout(120_000);

  for (const scenario of ["shade", "contours", "land", "vector", "nsw"]) {
    // Every strip's rows must equal the same rows of a one-strip render, byte
    // for byte, at every layer: base tiles, terrain resampled from a DEM
    // block, contour lines and labels, the map elements.
    test(`strips seam to one-strip pixels: ${scenario}`, async ({ page }) => {
      await stubNetwork(page);
      await stubNsw(page);
      await openBench(page);
      const r = await page.evaluate(
        (name) => window.geoPdfBench.seamCheck(name, 700_000),
        scenario,
      );
      expect(r.strips).toBeGreaterThan(3);
      expect(r.oneStrip).toBe(1);
      expect(r).toMatchObject({ ok: true });
    });
  }

  // On the map Land's edges go over the base's water, the fire tint and the
  // slope (TERRAIN_BASEMAP_ANCHORS, TERRAIN_LAYER_KEYS), and the print stacks
  // them the same way. Mutation: in render.ts, draw Land before
  // `basemapBandsTo(2)`, and the water covers it.
  for (const overlays of [[], ["slope"]] as const) {
    test(`Land lies over a vector base's water, with [${overlays}]`, async ({
      page,
    }) => {
      await stubNetwork(page);
      await openBench(page);
      const r = await page.evaluate(
        (o) => window.geoPdfBench.landOnWater([...o]),
        overlays,
      );
      expect(r.water).toBeGreaterThan(1000);
      expect(r.restChanged).toBeGreaterThan(100);
      expect(r.waterChanged).toBeGreaterThan(1000);
    });
  }

  // Strict: the check above lets through a few thousand pixels, as much as a
  // label cut at a strip's edge.
  test("a vector base's labels cross a strip's edge whole", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.seamCheck("vector", 700_000, { overlays: [] }, true),
    );
    expect(r.strips).toBeGreaterThan(3);
    expect(r).toMatchObject({ ok: true });
  });

  // The terrain's helper workers cut a strip into bands. Mutation: pass
  // hillshadePixels a `rowOffset` of 0 in runTerrainBand (terrainJobs.ts, the
  // `job.gridRow0` argument), or read a DEM row fewer in `bandRows`: the
  // pixels differ from a render with no helpers. The pooled run starts two
  // helpers whatever the runner's cores, and must have used them.
  for (const scenario of ["shade", "contours"]) {
    test(`terrain helpers draw the same pixels as none: ${scenario}`, async ({
      page,
    }) => {
      await stubNetwork(page);
      await openBench(page);
      const r = await page.evaluate(
        (name) => window.geoPdfBench.poolCheck(name),
        scenario,
      );
      expect(r).toMatchObject({ ok: true, differing: 0 });
      expect(r.helperBands).toBeGreaterThan(0);
    });
  }

  // A helper that throws is not the render's failure. Mutation: drop
  // `e.preventDefault()` in terrainPool.ts: the error reaches the render
  // worker's scope and the render fails. Or make the `failHelper` hook do
  // nothing: no helper is lost.
  test("a helper that fails hands its band back and the render completes", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.poolCheck("shade", true),
    );
    expect(r).toMatchObject({ ok: true, differing: 0, helpersLost: 1 });
  });

  // A strip whose last rows fall on the last row of a DEM tile: with no halo
  // and no read margin its block ends there and the resample clamps where the
  // whole map's grid does not. Terrain alone, so the tolerance can be strict
  // (nothing but a fault is more than a level out), and every rendered row is
  // compared, the overlap under the next strip too.
  test("a strip ending on a DEM tile edge matches the one-strip render", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(async () => {
      const extent = await window.geoPdfBench.extentAtDemTileEdge(
        "shade",
        700_000,
      );
      return window.geoPdfBench.seamCheck(
        "shade",
        700_000,
        {
          extent,
          placeMarkers: [],
          elements: { compass: false, scaleText: false, scaleBar: false },
        },
        true,
      );
    });
    expect(r.strips).toBeGreaterThan(3);
    expect(r).toMatchObject({ ok: true, over3: 0 });
  });

  // A sheet across the 180° line is laid out on columns past the world's edge;
  // the tile server holds only the ones inside it. Mutation: drop the
  // `wrapTileX` call that builds the base tile URL in render.ts, and the
  // far half is asked for at column 2^z, which this stub (as a real server)
  // answers 404.
  test("a sheet across the 180° line asks for tiles that exist, on both sides", async ({
    page,
  }) => {
    const asked: [number, number][] = [];
    await stubNetwork(page);
    await page.route("https://maps.six.nsw.gov.au/**", async (route: Route) => {
      const [z, y, x] = new URL(route.request().url()).pathname
        .split("/")
        .slice(-3)
        .map(Number) as [number, number, number];
      asked.push([z, x]);
      if (x < 0 || x >= 2 ** z) return route.fulfill({ status: 404 });
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: baseTilePng(z, x, y),
      });
    });
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("plain", {
        config: {
          extent: { north: -16.98, south: -17.02, west: 179.98, east: 180.02 },
          placeMarkers: [],
        },
      }),
    );
    expect(r).toMatchObject({ ok: true });
    const z = asked[0]![0];
    const columns = new Set(asked.map(([, x]) => x));
    expect(columns).toContain(0);
    expect(columns).toContain(2 ** z - 1);
    expect([...columns].every((x) => x >= 0 && x < 2 ** z)).toBe(true);
  });

  test("refuses a map this browser cannot draw before it asks for a tile", async ({
    page,
  }) => {
    const seen = await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("shade", {
        // Far less than any strip of the map could be.
        debug: {
          limits: { maxCanvasPx: 10_000, maxTotalPx: 20_000, maxWidth: 100 },
        },
      }),
    );
    expect(r).toMatchObject({ ok: false, reason: "too-large" });
    expect(seen).toMatchObject({ tiles: 0, archives: 0 });
  });

  test("a strip that does not read back is a refusal, never a PDF", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("shade", {
        debug: { failPixelCheck: true },
        returnPdf: true,
      }),
    );
    expect(r).toMatchObject({ ok: false, reason: "too-large" });
    expect(r.pdfBase64).toBeUndefined();
  });

  test("cancel resolves within a second and the page keeps taking input", async ({
    page,
  }) => {
    // Slow tiles, so the render is mid-fetch when it is cancelled.
    await stubNetwork(page, { delayMs: 3000 });
    await openBench(page);
    await page.evaluate(() => {
      const controller = new AbortController();
      (
        window as unknown as { cancelAt: number; result: Promise<unknown> }
      ).result = window.geoPdfBench.run("shade", { signal: controller.signal });
      setTimeout(() => {
        (window as unknown as { cancelAt: number }).cancelAt =
          performance.now();
        controller.abort();
      }, 500);
    });
    const waited = await page.evaluate(async () => {
      const w = window as unknown as {
        cancelAt: number;
        result: Promise<{ ok: boolean; reason?: string }>;
      };
      const r = await w.result;
      return { ms: performance.now() - w.cancelAt, r };
    });
    expect(waited.r).toMatchObject({ ok: false, reason: "cancelled" });
    expect(waited.ms).toBeLessThan(1000);
    await page.getByRole("button", { name: "Ping" }).click();
    await expect(page.locator("#pings")).toHaveText("1");
  });

  test("cached canvas limits that are too small are probed again before a refusal", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const key = "logjam.geoPdf.canvasLimits.v1";
    const r = await page.evaluate(
      async ([key]) => {
        // A cache from a browser that could draw almost nothing.
        localStorage.setItem(
          key!,
          JSON.stringify({
            ua: navigator.userAgent,
            limits: { maxCanvasPx: 10_000, maxTotalPx: 20_000, maxWidth: 100 },
          }),
        );
        const run = await window.geoPdfBench.run("shade");
        return { run, cached: JSON.parse(localStorage.getItem(key!)!) };
      },
      [key],
    );
    expect(r.run.ok).toBe(true);
    // And what it found replaced the stale numbers.
    expect(r.cached.limits.maxCanvasPx).toBeGreaterThan(1_000_000);
  });

  // Mutation: credit a layer for arrived bytes, or skip the all-unreadable
  // check in render.ts: the map then prints without its shading and says so
  // in no way.
  test("a terrain layer whose every tile is unreadable is a failure, not a missing layer", async ({
    page,
  }) => {
    await stubNetwork(page, { unreadableHeights: true });
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("shade", { returnPdf: true }),
    );
    expect(r).toMatchObject({ ok: false, reason: "failed" });
    expect(r.pdfBase64).toBeUndefined();
  });

  // Walking tracks are only in the z16 tiles. Mutation: raise or drop
  // NSW_TRACKS_MAX_SCALE in plan.ts.
  test("the NSW map reads its z16 tiles for a sheet at 1:25 000 and finer", async ({
    page,
  }) => {
    await stubNetwork(page);
    const zooms = await stubNsw(page);
    await openBench(page);
    expect((await page.evaluate(() => window.geoPdfBench.run("nsw"))).ok).toBe(
      true,
    );
    expect([...zooms].sort()).toEqual([14, 16]);
    zooms.clear();
    const coarser = await page.evaluate(() =>
      window.geoPdfBench.run("nsw", { config: { scale: 30000 } }),
    );
    expect(coarser.ok).toBe(true);
    expect([...zooms]).toEqual([14]);
  });

  // Mutation: in render.ts, pass `false` as `readTile`'s `cut`, and a sheet
  // whose index ends at z13 has no base tile and fails.
  test("an NSW tile the index lacks is not asked for, and the sheet prints", async ({
    page,
  }) => {
    await stubNetwork(page);
    const zooms = await stubNsw(page, (z) => (z > 13 ? 500 : 200), 13);
    await openBench(page);
    expect((await page.evaluate(() => window.geoPdfBench.run("nsw"))).ok).toBe(
      true,
    );
    expect([...zooms]).toEqual([13]);
  });

  // A tile the server holds nothing for (204) is empty ground; one that fails
  // is not. Mutation: drop the `detail.some(...)` throw in render.ts, and the
  // sheet prints with its tracks silently missing.
  test("an NSW detail tile that fails fails the sheet, an empty one does not", async ({
    page,
  }) => {
    await stubNetwork(page);
    await stubNsw(page, (z) => (z === 16 ? 204 : 200));
    await openBench(page);
    expect((await page.evaluate(() => window.geoPdfBench.run("nsw"))).ok).toBe(
      true,
    );
    await page.unroute("https://portal.spatial.nsw.gov.au/**");
    await stubNsw(page, (z) => (z === 16 ? 500 : 200));
    const r = await page.evaluate(() => window.geoPdfBench.run("nsw"));
    expect(r).toMatchObject({ ok: false, reason: "failed" });
  });

  // Mutation: in render.ts, take every tile to exist when the index will not read.
  test("an NSW sheet with no tile index fails", async ({ page }) => {
    await stubNetwork(page);
    await stubNsw(page);
    await page.route("**/tilemap?f=json", (route) =>
      route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
      }),
    );
    await openBench(page);
    const r = await page.evaluate(() => window.geoPdfBench.run("nsw"));
    expect(r).toMatchObject({ ok: false, reason: "failed" });
  });

  // Mutation: in render.ts, change `!vectorBase && isVectorBase(config)` to
  // `vectorBase && isVectorBase(config)`, and a sheet outside every region
  // printed with the Vector base renders with no base map and no error.
  test("a vector base over ground with no vector archive is a failure, not a bare sheet", async ({
    page,
  }) => {
    const seen = await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("vectorElsewhere", { returnPdf: true }),
    );
    expect(r).toMatchObject({ ok: false, reason: "failed" });
    expect(r.pdfBase64).toBeUndefined();
    expect(seen).toMatchObject({ tiles: 0, archives: 0 });
  });

  // Mutation: draw the base from the map image's zoom in render.ts instead of
  // `rasterBaseTiles`, and the base's labels shrink to half with its tiles' reads
  // up fourfold, with every planning test still green.
  test("a base with fixed-size labels is read shallower than imagery", async ({
    page,
  }) => {
    const seen = await stubNetwork(page);
    await page.route("https://a.tile.opentopomap.org/**", async (route) => {
      // .../{z}/{x}/{y}.png
      const [z, x, y] = new URL(route.request().url()).pathname
        .split("/")
        .slice(-3)
        .map((part) => Number.parseInt(part, 10)) as [number, number, number];
      seen.zooms.add(z);
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: baseTilePng(z, x, y),
      });
    });
    await openBench(page);
    expect(
      (
        await page.evaluate(() =>
          window.geoPdfBench.run("plain", {
            config: { baseLayer: "osm-topo" },
          }),
        )
      ).ok,
    ).toBe(true);
    expect([...seen.zooms]).toEqual([15]);
    seen.zooms.clear();
    expect(
      (await page.evaluate(() => window.geoPdfBench.run("contours"))).ok,
    ).toBe(true);
    expect([...seen.zooms]).toEqual([16]);
  });

  test("progress never goes back and ends at 1", async ({ page }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("contours", { debug: { maxStripPx: 700_000 } }),
    );
    expect(r.ok).toBe(true);
    expect(r.progress.length).toBeGreaterThan(2);
    for (let i = 1; i < r.progress.length; i++)
      expect(r.progress[i]!).toBeGreaterThanOrEqual(r.progress[i - 1]!);
    expect(r.progress.at(-1)).toBe(1);
  });

  // The dialog's prefetch plans its reads with the renderer's own planning
  // code. Mutation: plan only the top rows of the map (the `whole` span in
  // plan.ts's `statewideReads`): the render then asks the network for tiles
  // the prefetch did not keep.
  test("a render after a prefetch asks the network for the archive headers only", async ({
    page,
  }) => {
    const seen = await stubNetwork(page);
    await openBench(page);
    await page.evaluate(() => window.geoPdfBench.prefetch("contours"));
    const afterPrefetch = seen.archives;
    // Heights are not in the contours scenario: slope and contours, each opened once.
    expect(afterPrefetch).toBeGreaterThan(3);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("contours", { debug: { maxStripPx: 700_000 } }),
    );
    expect(r.ok).toBe(true);
    expect(seen.archives - afterPrefetch).toBe(2);
  });

  test("the second render of the same area is warm: only headers cross the network", async ({
    page,
  }) => {
    const seen = await stubNetwork(page);
    await openBench(page);
    const first = await page.evaluate(() => window.geoPdfBench.run("shade"));
    expect(first.ok).toBe(true);
    const cold = seen.archives;
    const second = await page.evaluate(() => window.geoPdfBench.run("shade"));
    expect(second.ok).toBe(true);
    // Heights and slope, one header each.
    expect(seen.archives - cold).toBe(2);
  });

  test("the PDF parses as a GeoPDF with the extent that was asked for", async ({
    page,
  }) => {
    await stubNetwork(page);
    await openBench(page);
    const r = await page.evaluate(() =>
      window.geoPdfBench.run("shade", {
        returnPdf: true,
        debug: { maxStripPx: 700_000 },
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.fileName).toBe("Bench.pdf");
    const parsed = await parseGeoPdfGeoref(
      new Uint8Array(Buffer.from(r.pdfBase64!, "base64")),
    );
    expect(parsed.producer).toBe("Logjam GeoPDF Generator");
    const page0 = parsed.pages[0]!;
    const viewport = page0.viewports[chooseMainViewport(page0)]!;
    expect(viewport.quirks).toEqual([]);
    const bounds = buildGeoTransform(viewport).wgs84Bounds;
    for (const side of ["north", "south", "east", "west"] as const)
      expect(bounds[side]).toBeCloseTo(r.extent[side], 7);
  });
});
