// scripts/sim-regions/boxes.json says where the build writes each simulated
// region's archives; simRegions.ts says where the clients read them. Two lists
// that must agree, held equal here, so a path renamed on one side does not
// leave the dev stack serving a 404 for a layer that was built.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PMTiles, type Source } from "pmtiles";
import { describe, expect, it } from "vitest";
import { lonLatToTile } from "./mapRegionEstimate.js";
import { regionAt } from "./regions.js";
import { RING_MARGIN, SIM_REGIONS, SIM_WORLD } from "./simRegions.js";
import { CLAIM_ZOOM, contourClaim } from "./terrainTiers.js";
import { TERRARIUM } from "./terrarium.js";

type Box = [number, number, number, number];
type Shape = { path: string; fixtureZooms: [number, number] };
interface Built {
  boxes: Box[];
  heights?: Shape & { zmax: number; zmin: number; credit: string };
  margin?: { world: string };
  slope?: Shape;
  contours?: Shape;
  vector: Shape & { maxzoom: number; margin: number };
  fixture: { bbox: Box };
}

/** Every archive a region builds into master/, by kind: whatever object in the
 *  region has a `path` there (the point cloud's lies under lidar/). */
const archivesOf = (region: object) =>
  Object.entries(region).filter(
    (entry): entry is [string, Shape] =>
      typeof entry[1]?.path === "string" && entry[1].path.startsWith("master/"),
  );

const boxes = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../scripts/sim-regions/boxes.json"),
    "utf8",
  ),
).regions as Record<string, Built>;

const DECLARED: Record<
  string,
  Record<string, string | undefined>
> = Object.fromEntries(
  [...SIM_REGIONS, SIM_WORLD].map((r) => [
    r.id,
    {
      // The world's heights are not built: clients read the public tiles
      // (terrarium.ts), and it has no slope.
      ...(r.id !== "world" && {
        heights: r.terrain.heights?.archivePath ?? undefined,
        slope: r.terrain.slope?.archivePath,
      }),
      contours: r.terrain.contours?.archivePath,
      vector: r.vector?.archivePath,
    },
  ]),
);

describe("scripts/sim-regions/boxes.json", () => {
  it("names the regions simRegions.ts declares, and no others", () => {
    // Mutation: add a fourth region to boxes.json, or drop "world" from it.
    expect(Object.keys(boxes).sort()).toEqual(Object.keys(DECLARED).sort());
  });

  it.each(Object.keys(DECLARED))(
    "builds %s's archives at the paths simRegions.ts declares",
    (id) => {
      // Mutation: rename "master/dem/simnz-slope.pmtiles" in boxes.json (or in
      // simRegions.ts) so the two differ.
      const built = boxes[id] as unknown as Record<string, { path: string }>;
      const checked = Object.entries(DECLARED[id]).map(([kind, declared]) => {
        expect(built[kind]?.path, `${id} ${kind}`).toBe(declared);
        return kind;
      });
      // A floor: a region with no archive to compare checks nothing.
      expect(checked.length).toBeGreaterThanOrEqual(2);
      // Every archive boxes.json builds is one the region declares.
      expect(
        archivesOf(built)
          .map(([kind]) => kind)
          .sort(),
      ).toEqual(checked.sort());
    },
  );

  it.each(SIM_REGIONS.map((r) => [r.id, r] as const))(
    "draws %s's borders round the boxes it builds, and reads heights to the zoom it builds",
    (id, region) => {
      // Mutation: move a box in boxes.json (or NZ_NORTH_BOX / UTAH_BOX in
      // simRegions.ts), set the `topZoom` that `simTerrain` gets for
      // "simnz" back to 15, or set `vector.margin` in boxes.json to 0.01.
      const { boxes: bs, heights, vector } = boxes[id];
      expect(vector.margin).toBe(RING_MARGIN);
      expect(region.borders).toHaveLength(bs.length);
      region.borders.forEach((ring, i) => {
        const lons = ring.map(([lon]) => lon);
        const lats = ring.map(([, lat]) => lat);
        const got = [
          Math.min(...lons),
          Math.min(...lats),
          Math.max(...lons),
          Math.max(...lats),
        ];
        const [w, s, e, n] = bs[i];
        [
          w - RING_MARGIN,
          s - RING_MARGIN,
          e + RING_MARGIN,
          n + RING_MARGIN,
        ].forEach((v, k) =>
          expect(got[k], `${id} border ${i}`).toBeCloseTo(v, 6),
        );
      });
      expect(region.terrain.heights?.sampleZoom).toBe(heights!.zmax);
      expect(regionAt(...region.view.center, [region])).toBe(region);
    },
  );

  // Mutations: drop the world's box round the north island from boxes.json (a
  // simulated region's margin then runs past the world's contours, and its
  // strip meets no lines), point a region's `margin` `world` at other tiles, or
  // drop a region's `margin` (its heights and contours keep no margin).
  it.each(SIM_REGIONS.map((r) => [r.id, r] as const))(
    "fills %s's margin from the tiles clients draw, inside the world's boxes",
    (id, region) => {
      expect(boxes[id].margin?.world).toBe(TERRARIUM.urlTemplate);
      const n = 2 ** CLAIM_ZOOM;
      const lon = (x: number) => (x / n) * 360 - 180;
      const lat = (y: number) =>
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
      const claim = contourClaim(region, SIM_WORLD) ?? [];
      expect(claim.length).toBeGreaterThanOrEqual(1);
      for (const [x0, y0, x1, y1] of claim) {
        const [west, north, east, south] = [
          lon(x0),
          lat(y0),
          lon(x1 + 1),
          lat(y1 + 1),
        ];
        expect(
          boxes.world.boxes.some(
            ([w, s, e, nn]) =>
              w <= west && s <= south && e >= east && nn >= north,
          ),
          `${id} ${west},${south},${east},${north}`,
        ).toBe(true);
      }
    },
  );

  // Mutation: add [-112.4, 36.8, -112.0, 37.8] to the world's boxes.
  it("cuts the world's contours from boxes that share no zoom-8 block", () => {
    const blocks = boxes.world.boxes.flatMap(([w, s, e, n]) => {
      const nw = lonLatToTile(w, n, 8);
      const se = lonLatToTile(e, s, 8);
      const found = new Set<string>();
      for (let x = nw.x; x <= se.x; x++)
        for (let y = nw.y; y <= se.y; y++) found.add(`${x}/${y}`);
      return [...found];
    });
    expect(blocks.length).toBeGreaterThanOrEqual(boxes.world.boxes.length);
    expect(new Set(blocks).size).toBe(blocks.length);
  });

  // Mutation: drop `margin: true` from one simulated region's heights or contours
  // in simRegions.ts (the clients then read its margin as blank), or the
  // `margin` from one box in boxes.json (the build then leaves it unfilled).
  it("declares a margin where boxes.json builds one, and only there", () => {
    // A floor: a loop over nothing checks nothing.
    expect(SIM_REGIONS.length).toBeGreaterThanOrEqual(2);
    for (const region of [...SIM_REGIONS, SIM_WORLD]) {
      const { heights, slope, contours } = region.terrain;
      const built = boxes[region.id].margin !== undefined;
      expect(heights?.margin === true, `${region.id} heights`).toBe(built);
      expect(contours?.margin === true, `${region.id} contours`).toBe(built);
      // The world has no slope, so no slope is filled.
      if (slope) expect(slope.margin, `${region.id} slope`).toBeUndefined();
      if (built)
        expect(boxes[region.id].margin?.world, region.id).toBe(
          TERRARIUM.urlTemplate,
        );
    }
  });

  it.each(Object.keys(DECLARED))("has well-formed boxes for %s", (id) => {
    // Mutation: swap a box's west and east, give a heights credit of "", move
    // the fixture box outside the boxes, or widen it across a tile edge.
    const { boxes: bs, heights } = boxes[id];
    expect(bs.length).toBeGreaterThan(0);
    for (const [west, south, east, north] of bs) {
      expect(west).toBeLessThan(east);
      expect(south).toBeLessThan(north);
      expect(Math.abs(west)).toBeLessThanOrEqual(180);
      expect(Math.abs(south)).toBeLessThanOrEqual(85);
    }
    // The fixture box lies inside one of the boxes it is cut from.
    const [fw, fs, fe, fn] = boxes[id].fixture.bbox;
    expect(
      bs.some(([w, s, e, n]) => w <= fw && fe <= e && s <= fs && fn <= n),
    ).toBe(true);
    // One tile at every zoom it names: the box lies inside one tile of the
    // deepest zoom of any archive, and so inside one tile of each coarser.
    const deepest = Math.max(
      ...archivesOf(boxes[id]).flatMap(([, { fixtureZooms }]) =>
        fixtureZooms.slice(1),
      ),
    );
    const tileAt = (lon: number, lat: number) => {
      const n = 2 ** deepest;
      const rad = (lat * Math.PI) / 180;
      return [
        Math.floor(((lon + 180) / 360) * n),
        Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n),
      ];
    };
    expect(tileAt(fw, fn), `${id} fixture box corners`).toEqual(tileAt(fe, fs));
    for (const [kind, { fixtureZooms: zooms }] of archivesOf(boxes[id]))
      expect(zooms[0], `${id} ${kind}`).toBeLessThanOrEqual(zooms[1]);
    // The world builds no heights.
    expect(heights === undefined).toBe(id === "world");
    if (!heights) return;
    expect(heights.zmax).toBeGreaterThan(heights.zmin);
    expect(heights.fixtureZooms[1]).toBeLessThanOrEqual(heights.zmax);
    expect(heights.fixtureZooms[0]).toBeGreaterThanOrEqual(heights.zmin);
    expect(heights.credit.length).toBeGreaterThan(40);
  });

  it("sends a user agent that names no project or person", () => {
    // Mutation: set BROWSER_AGENT in build.py to "logjam-sim-regions/1".
    const script = readFileSync(
      join(import.meta.dirname, "../../scripts/sim-regions/build.py"),
      "utf8",
    );
    const agent = /^BROWSER_AGENT = "(.*)"$/m.exec(script)?.[1];
    expect(agent, "no BROWSER_AGENT line in build.py").toBeDefined();
    expect(agent).toMatch(/^Mozilla\/5\.0 /);
    expect(agent).not.toMatch(/logjam|zen/i);
    // Both requests build.py makes itself send it; a third header with another
    // value would go unchecked.
    expect(script.match(/User-Agent/g)).toHaveLength(2);
  });

  it("has one small PMTiles fixture for every archive it builds, and no other", () => {
    // Mutation: delete one file from __fixtures__/sim-regions/, add a stray
    // one, or overwrite one with text.
    const dir = join(import.meta.dirname, "__fixtures__/sim-regions");
    const wanted = Object.values(boxes).flatMap((region) =>
      archivesOf(region).map(([, { path }]) => path.split("/").pop() as string),
    );
    // A floor: ten archives are built, so ten fixtures are expected.
    expect(wanted.length).toBeGreaterThanOrEqual(10);
    expect(readdirSync(dir).sort()).toEqual(wanted.sort());
    for (const name of wanted) {
      const bytes = readFileSync(join(dir, name));
      expect(bytes.subarray(0, 7).toString("latin1"), name).toBe("PMTiles");
      expect(bytes.length, name).toBeLessThan(300_000);
    }
  });

  it("keeps each fixture's metadata to what its header says, and its credit", async () => {
    // Mutation: `pmtiles edit` a fixture's metadata to maxzoom 17 (its header
    // says 15), or to a description that is empty, or that names no source.
    const dir = join(import.meta.dirname, "__fixtures__/sim-regions");
    // A region's contours, not the world's, whose builder is another.
    const contours = new Set(
      SIM_REGIONS.map((r) => boxes[r.id].contours?.path.split("/").pop()),
    );
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const name of files) {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const source: Source = {
        getKey: () => name,
        getBytes: async (offset, length) => ({
          data: bytes.slice(offset, offset + length).buffer,
        }),
      };
      const archive = new PMTiles(source);
      const header = await archive.getHeader();
      const meta = (await archive.getMetadata()) as Record<string, string>;
      expect(Number(meta.minzoom), `${name} minzoom`).toBe(header.minZoom);
      expect(Number(meta.maxzoom), `${name} maxzoom`).toBe(header.maxZoom);
      const bounds = meta.bounds.split(",").map(Number);
      const fromHeader = [
        header.minLon,
        header.minLat,
        header.maxLon,
        header.maxLat,
      ];
      fromHeader.forEach((v, i) =>
        expect(bounds[i], `${name} bounds`).toBeCloseTo(v, 5),
      );
      // The credit travels with the fixture: contours keep it in `description`
      // (as the region contours builder writes it), every other archive in
      // `attribution`, and it names where the data is from.
      const credit = contours.has(name) ? meta.description : meta.attribution;
      expect(credit, `${name} credit`).toMatch(
        /OpenStreetMap|Land Information New Zealand|Geological Survey|COPERNICUS|Terrain Tiles/,
      );
    }
  });
});

describe("scripts/sim-regions/build.sh up", () => {
  const script = join(
    import.meta.dirname,
    "../../scripts/sim-regions/build.sh",
  );

  /** Runs `build.sh up` over `files` (paths under OUT) against a bucket that
   *  answers each PUT with `status`; resolves with what the bucket received.
   *  `bucket` replaces the URL of that fake bucket; `PORT` in it is
   *  the fake bucket's port. */
  async function up(files: string[], status = 200, bucket?: string) {
    const out = mkdtempSync(join(tmpdir(), "sim-up-"));
    for (const f of files) {
      mkdirSync(join(out, f, ".."), { recursive: true });
      writeFileSync(join(out, f), `bytes of ${f}`);
    }
    const got: string[] = [];
    const server = createServer((req, res) => {
      const body: Buffer[] = [];
      req.on("data", (c) => body.push(c));
      req.on("end", () => {
        got.push(`${req.method} ${req.url} ${Buffer.concat(body)}`);
        res.writeHead(status).end();
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const { port } = server.address() as AddressInfo;
    try {
      const run = await promisify(execFile)("bash", [script, "up"], {
        env: {
          ...process.env,
          OUT: out,
          BUCKET_URL: (
            bucket ?? "http://127.0.0.1:PORT/logjam-topo-local"
          ).replace("PORT", String(port)),
        },
      }).then(
        () => ({ ok: true }),
        (e: { code: number }) => ({ ok: false, code: e.code }),
      );
      return { ...run, got };
    } finally {
      server.close();
      rmSync(out, { recursive: true, force: true });
    }
  }

  it("uploads each archive under master/ to its own key, and nothing else", async () => {
    // Mutation: find under "$out" instead of "$out/master" (the scratch
    // archive in work/ goes up too), or drop `${file#"$out"/}` so the key is the full local path.
    const result = await up([
      "master/dem/simnz-heights.pmtiles",
      "master/basemap/protomaps-simnz.pmtiles",
      "places/simnz-0.osm",
      "work/simnz-heights-169.2_-44.1_169.3_-44.01.pmtiles",
    ]);
    expect(result.ok).toBe(true);
    expect(result.got).toEqual([
      "PUT /logjam-topo-local/master/basemap/protomaps-simnz.pmtiles bytes of master/basemap/protomaps-simnz.pmtiles",
      "PUT /logjam-topo-local/master/dem/simnz-heights.pmtiles bytes of master/dem/simnz-heights.pmtiles",
    ]);
  });

  it("uploads a filled region's heights as built to the key a sharpen reads", async () => {
    // Mutation: drop the as-built loop from build.sh up, or key it as
    // "master/dem/..." (it would then overwrite the filled archive), or glob
    // "*-slope.pmtiles" (the contours are cut from the heights alone).
    const result = await up([
      "master/dem/simnz-heights.pmtiles",
      "work/simnz-raw/simnz-heights.pmtiles",
      "work/simnz-raw/simnz-slope.pmtiles",
      "work/simnz-heights-169.2_-44.1_169.3_-44.01.pmtiles",
    ]);
    expect(result.ok).toBe(true);
    expect(result.got).toEqual([
      "PUT /logjam-topo-local/master/dem/simnz-heights.pmtiles bytes of master/dem/simnz-heights.pmtiles",
      `PUT /logjam-topo-local/as-built/${boxes.simnz.heights!.path} bytes of work/simnz-raw/simnz-heights.pmtiles`,
    ]);
  });

  it("writes the same keys to a bucket URL with a trailing slash", async () => {
    // Mutation: drop the `%/` from `${bucket%/}` in build.sh up.
    const result = await up(
      ["master/dem/simnz-heights.pmtiles"],
      200,
      "http://127.0.0.1:PORT/logjam-topo-local/",
    );
    expect(result.ok).toBe(true);
    expect(result.got).toEqual([
      "PUT /logjam-topo-local/master/dem/simnz-heights.pmtiles bytes of master/dem/simnz-heights.pmtiles",
    ]);
  });

  it("fails when the bucket refuses a file", async () => {
    // Mutation: drop `-f` from the curl call in build.sh up.
    const result = await up(["master/dem/simnz-heights.pmtiles"], 500);
    expect(result.ok).toBe(false);
  });

  it("refuses a bucket that is not on this machine, before any upload", async () => {
    // Mutation: drop the `=~` loopback check from build.sh up.
    // The last URL reaches the fake bucket if the check is dropped: curl reads
    // "localhost:1" as a user name and connects to the host after the "@".
    for (const bucket of [
      "http://bucket.example.invalid:4566/logjam-topo-local",
      "https://127.0.0.1:4566/logjam-topo-local",
      "http://127.0.0.1.example.invalid:4566/logjam-topo-local",
      "http://localhost:1@127.0.0.1:PORT/logjam-topo-local",
    ]) {
      const result = await up(
        ["master/dem/simnz-heights.pmtiles"],
        200,
        bucket,
      );
      expect(result.ok, bucket).toBe(false);
      expect(result.got, bucket).toEqual([]);
    }
  });

  it("fails when there is nothing to upload", async () => {
    // Mutation: drop the `[ "$count" -gt 0 ]` line from build.sh up.
    const result = await up(["places/simnz-0.osm", "master/readme.txt"]);
    expect(result.ok).toBe(false);
    expect(result.got).toEqual([]);
  });
});
