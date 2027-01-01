import {
  drawnMaxzoom,
  lat2tileY,
  lidarBlockAreas,
  lon2tileX,
  NSW_REGION,
  REGIONS,
  type Region,
  SIM_UTAH,
  type SharpenedOverlay,
  SIM_NZ,
  SIM_WORLD,
  terrainTileArchive,
  WORLD,
  withLidarBlocks,
} from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each archive the router opens answers from this table: url → zoom → tile.
// One in `failing` rejects instead, as an expired or deleted URL does.
const held = vi.hoisted(() => new Map<string, Set<number>>());
const failing = vi.hoisted(() => new Map<string, Error>());
vi.mock("pmtiles", () => ({
  FetchSource: class {
    url: string;
    constructor(url: string) {
      this.url = url;
    }
  },
  PMTiles: class {
    url: string;
    constructor(source: { url: string }) {
      this.url = source.url;
    }
    async getZxy(z: number) {
      const failure = failing.get(this.url);
      if (failure) throw failure;
      return held.get(this.url)?.has(z)
        ? { data: new TextEncoder().encode(`${this.url}@${z}`).buffer }
        : undefined;
    }
  },
}));

import {
  areasKey,
  isAbsentTerrainTile,
  setRoutedAreas,
  terrainTile,
  terrainTileTemplate,
} from "./terrainRouter";
import { terrainEntries } from "./terrainEntries";

// A made-up area: z15 tiles 30100–30103 × 19654–19657, to z16.
const area: SharpenedOverlay = {
  id: "a1",
  zmax: 16,
  tiles15: [30100, 19654, 30103, 19657],
  coverage: [150.7, -33.8, 150.72, -33.78],
  contours: true,
  credit: "Elevation: a survey <made up> & credited.",
  createdAt: "2026-10-24T00:00:00.000Z",
  heightsUrl: "https://bucket.test/h?sig",
  slopeUrl: "https://bucket.test/s?sig",
  contoursUrl: "https://bucket.test/c?sig",
};
const statewide = (path: string) => `${window.location.origin}/${path}`;
const SLOPE = statewide("master/dem/nsw-5m-slope.pmtiles");

const read = async (
  layer: string,
  z: number,
  x: number,
  y: number,
  region: Region = NSW_REGION,
  areas: readonly SharpenedOverlay[] = [area],
) => {
  const { data } = await terrainTile(
    {
      url: terrainTileTemplate(region, layer as "slope", areas).replace(
        "{z}/{x}/{y}",
        `${z}/${x}/${y}`,
      ),
    },
    new AbortController(),
  );
  return new TextDecoder().decode(data);
};

const route = (areas: readonly SharpenedOverlay[]) => setRoutedAreas(areas);

afterEach(() => {
  held.clear();
  failing.clear();
  setRoutedAreas([]);
});

describe("the terrain router", () => {
  // Mutations: answer an absent tile with null data (MapLibre 6.14 then draws
  // an empty tile, not the parent), or with the statewide tile (the halo
  // returns).
  it("throws for a tile no archive holds, so the parent is drawn", async () => {
    route([area]);
    held.set(area.slopeUrl, new Set([15, 16]));
    // The statewide archive has this z16 tile: a router that answered it
    // would draw it, so only the throw passes.
    held.set(SLOPE, new Set([15, 16]));
    const absent = read("slope", 16, 30099 * 2, 19654 * 2);
    await expect(absent).rejects.toSatisfy(isAbsentTerrainTile);
    // As MapLibre may hand it on: a copy with the message alone.
    expect(isAbsentTerrainTile({ message: "absent terrain tile" })).toBe(true);
    expect(isAbsentTerrainTile(new Error("Bad response code: 404"))).toBe(
      false,
    );
  });

  // Mutations: read an area's tile from the statewide archive, or the
  // hillshade from the slope archive.
  it("reads each tile from the one archive the rule names", async () => {
    route([area]);
    held.set(area.slopeUrl, new Set([15, 16]));
    held.set(area.heightsUrl, new Set([16]));
    held.set(SLOPE, new Set([14, 15]));
    expect(await read("slope", 14, 15050, 9827)).toBe(`${SLOPE}@14`);
    expect(await read("slope", 15, 30100, 19654)).toBe(`${area.slopeUrl}@15`);
    expect(await read("slope", 15, 30099, 19654)).toBe(`${SLOPE}@15`);
    expect(await read("hillshade", 16, 60200, 39308)).toBe(
      `${area.heightsUrl}@16`,
    );
  });

  // Mutation: an empty raster tile handed back as data, which MapLibre
  // cannot decode; a missing contour tile thrown, which draws the parent's
  // lines over a place the area says has none.
  it("leaves a missing raster tile to its parent and empties a vector one", async () => {
    route([area]);
    held.set(area.contoursUrl!, new Set());
    await expect(read("slope", 15, 30100, 19654)).rejects.toSatisfy(
      isAbsentTerrainTile,
    );
    expect(await read("contours", 14, 15050, 9827)).toBe("");
  });

  // Mutation: let an area archive's failure through, and the map's handler
  // reads "Bad response code: 403" as a dead source: it tears down the whole
  // statewide Terrain layer it shares an id with, for the session.
  it("draws past an area archive that fails, but lets an abort through", async () => {
    route([area]);
    failing.set(area.slopeUrl, new Error("Bad response code: 403"));
    await expect(read("slope", 15, 30100, 19654)).rejects.toSatisfy(
      isAbsentTerrainTile,
    );
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    failing.set(area.slopeUrl, abort);
    await expect(read("slope", 15, 30100, 19654)).rejects.toBe(abort);
  });

  // Mutation: a statewide path in the router that differs from the entry's,
  // and a user who gains an area sees another statewide archive below z15.
  it("reads the statewide archive the entries do", async () => {
    route([area]);
    for (const key of ["contours", "slope", "hillshade"] as const) {
      const url = terrainEntries(NSW_REGION, [])[key]!.pmtilesUrl;
      held.set(url, new Set([13]));
      expect(await read(key, 13, 7525, 4913)).toBe(`${url}@13`);
    }
  });

  // Mutation: swallow a statewide archive's failure too, and a statewide
  // archive that is gone draws a blank layer the map never flags.
  it("lets a statewide archive's failure through", async () => {
    route([area]);
    failing.set(SLOPE, new Error("Bad response code: 404"));
    await expect(read("slope", 14, 15050, 9827)).rejects.toThrow(
      "Bad response code: 404",
    );
  });

  // Mutation: log the URL or the tile on any path, and a coarse location or
  // a bearer credential reaches the console.
  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const noContours = { ...area, id: "a9", contoursUrl: null };
    const quiet = (tile: Promise<unknown>) => tile.catch(() => {});
    // Read: an area's tile and a statewide one, both holding data.
    route([area]);
    held.set(area.slopeUrl, new Set([15]));
    held.set(SLOPE, new Set([14]));
    await read("slope", 15, 30100, 19654);
    await read("slope", 14, 15050, 9827);
    // Absent: past zmax, a missing raster tile, an empty contour tile.
    held.set(area.contoursUrl!, new Set());
    await quiet(read("slope", 17, 120400, 78616));
    await quiet(read("hillshade", 16, 60200, 39308));
    await read("contours", 14, 15050, 9827);
    // An area with contours and no URL for them.
    route([noContours]);
    await quiet(read("contours", 14, 15050, 9827));
    // Failures: an area's, a statewide one, an abort.
    route([area]);
    failing.set(area.slopeUrl, new Error("Bad response code: 404"));
    await quiet(read("slope", 15, 30100, 19654));
    failing.set(SLOPE, new Error("Bad response code: 403"));
    await quiet(read("slope", 14, 15050, 9827));
    failing.set(
      area.slopeUrl,
      Object.assign(new Error("aborted"), { name: "AbortError" }),
    );
    await quiet(read("slope", 15, 30100, 19654));
    // A URL that is not the router's.
    await quiet(
      terrainTile(
        { url: "logjam-terrain://nope/1/2/3" },
        new AbortController(),
      ),
    );
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    for (const spy of spies) spy.mockRestore();
  });

  // Mutation: key the set on the URLs, and every 24 h refresh of them
  // rebuilds the map's terrain sources.
  it("keys a set of areas on what changes the tiles, not on its URLs", () => {
    const fresh = { ...area, slopeUrl: "https://bucket.test/s?new" };
    expect(areasKey([fresh])).toBe(areasKey([area]));
    expect(areasKey([area, { ...area, id: "a2" }])).toBe(
      areasKey([{ ...area, id: "a2" }, area]),
    );
    expect(areasKey([{ ...area, zmax: 17 }])).not.toBe(areasKey([area]));
  });
});

describe("the router's regions", () => {
  // Mutation: read NSW's archive whatever the id, and a tile of a region the
  // router was never given is answered from NSW's.
  it("answers a tile asked for under a region it does not know as absent", async () => {
    setRoutedAreas([area], [NSW_REGION]);
    held.set(SLOPE, new Set([14]));
    await expect(read("slope", 14, 15050, 9827, SIM_NZ)).rejects.toSatisfy(
      isAbsentTerrainTile,
    );
  });

  // Mutation: read NSW's archive path whatever the region, and a map over
  // another region draws NSW's slope.
  it("reads the region's own archive below the areas", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ]);
    const own = statewide(SIM_NZ.terrain.slope!.archivePath);
    held.set(own, new Set([14]));
    expect(await read("slope", 14, 15050, 9827, SIM_NZ)).toBe(`${own}@14`);
  });

  // Mutation: hand `terrainTileArchive` every area (drop the `areasInRegion`
  // filter in `terrainTile`), and a tile of the simulated region that lies in
  // an NSW area's range is read from that NSW area.
  it("routes an area only inside the region that holds it", async () => {
    setRoutedAreas([area], [NSW_REGION, SIM_NZ]);
    const own = statewide(SIM_NZ.terrain.slope!.archivePath);
    held.set(own, new Set([15]));
    held.set(area.slopeUrl, new Set([15]));
    expect(await read("slope", 15, 30100, 19654, SIM_NZ)).toBe(`${own}@15`);
  });

  // Mutation: have `areasInRegion` test the survey box's centre in place of its
  // overlap with the border (rebuild shared first), and an area centred in the
  // sea off NSW's coast, whose box reaches inland, stops being routed.
  it("routes an area centred outside the border whose box touches it", async () => {
    const coastal: SharpenedOverlay = {
      ...area,
      id: "c1",
      tiles15: [30410, 19654, 30413, 19657],
      coverage: [154.0, -33.9, 155.0, -33.5],
    };
    route([coastal]);
    held.set(coastal.slopeUrl, new Set([15]));
    expect(await read("slope", 15, 30410, 19654)).toBe(
      `${coastal.slopeUrl}@15`,
    );
  });
});

describe("a region whose archive goes deeper than z15", () => {
  const top = SIM_NZ.terrain.slope!.maxzoom;
  const own = statewide(SIM_NZ.terrain.slope!.archivePath);
  // A made-up area 100 m west of the box's centre, to z16, in the region.
  const lon = 169.2;
  const lat = -44.05;
  const x15 = lon2tileX(lon, 15);
  const y15 = lat2tileY(lat, 15);
  const nzArea: SharpenedOverlay = {
    ...area,
    id: "nz1",
    tiles15: [x15, y15, x15 + 1, y15 + 1],
    coverage: [lon, lat - 0.01, lon + 0.01, lat],
  };
  // The z15 tile beside the area's range, and a z`z` descendant of it.
  const beside = (z: number) => ({
    x: (x15 + 5) * 2 ** (z - 15),
    y: y15 * 2 ** (z - 15),
  });

  // Mutation: pass 15 to `terrainTileArchive` in place of `archive.maxzoom`
  // in `terrainTile`, and the region's z16 and z17 tiles beside an area are
  // answered as absent, so a map stretches z15.
  it("reads the region's archive to its own top zoom beside an area", async () => {
    expect(top).toBe(17);
    setRoutedAreas([nzArea], [NSW_REGION, SIM_NZ]);
    held.set(own, new Set([15, 16, 17, 18]));
    for (const z of [15, 16, 17]) {
      const { x, y } = beside(z);
      expect(await read("slope", z, x, y, SIM_NZ)).toBe(`${own}@${z}`);
    }
    const deeper = beside(18);
    await expect(
      read("slope", 18, deeper.x, deeper.y, SIM_NZ),
    ).rejects.toSatisfy(isAbsentTerrainTile);
  });

  // Mutation: the same literal 15, and a router asked for z16 or z17 with no
  // area held (a plain source never asks it) answers them as absent.
  it("reads it to its top zoom with no area held", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ]);
    held.set(own, new Set([16, 17]));
    for (const z of [16, 17])
      expect(
        await read(
          "slope",
          z,
          x15 * 2 ** (z - 15),
          y15 * 2 ** (z - 15),
          SIM_NZ,
        ),
      ).toBe(`${own}@${z}`);
  });
});

describe("the world tier under a region", () => {
  const NZ = statewide(SIM_NZ.terrain.hillshade!.archivePath!);
  const WORLD_URL = SIM_WORLD.terrain.hillshade!.urlTemplate!;
  const tile = (lon: number, lat: number, z: number) => ({
    x: lon2tileX(lon, z),
    y: lat2tileY(lat, z),
  });
  const at = async (lon: number, lat: number, z: number, areas = []) => {
    const { x, y } = tile(lon, lat, z);
    return read("hillshade", z, x, y, SIM_NZ, areas);
  };
  // The world's tiles are a public set, fetched by their own address: answered
  // from the same tables, under the template.
  const asked: string[] = [];
  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      const failure = failing.get(WORLD_URL);
      if (failure) throw failure;
      const z = Number(url.split("/terrarium/")[1]!.split("/")[0]);
      return held.get(WORLD_URL)?.has(z)
        ? new Response(new TextEncoder().encode(`${WORLD_URL}@${z}`))
        : new Response(null, { status: 404 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  // The Makarora box, and the sea between New Zealand's two islands.
  const INSIDE = [169.25, -44.05] as const;
  const OUTSIDE = [172.5, -40.5] as const;

  // Mutations: ask `terrainTileSource` with no world in `terrainTile` (the
  // world tier round the region disappears), or read the world's tile from the
  // region's archive path.
  it("reads a tile inside the region from the region and one outside from the world", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    held.set(NZ, new Set([9, 12]));
    held.set(WORLD_URL, new Set([9, 12]));
    expect(await at(...INSIDE, 12)).toBe(`${NZ}@12`);
    expect(await at(...OUTSIDE, 9)).toBe(`${WORLD_URL}@9`);
    // The region's archive holds this tile too, and the sea is not its ground.
    held.set(NZ, new Set([9]));
    expect(await at(...OUTSIDE, 9)).toBe(`${WORLD_URL}@9`);
  });

  // Mutation: hold a tile only where it lies wholly inside a range (the inward
  // rounding in `claimAt`), and a world tile only partly over a region 0.1
  // degrees across is read from the world, though the region's archive holds
  // that tile whole, the margin filled from the world.
  it("reads a tile only partly over the region from the region, at every zoom", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    held.set(NZ, new Set([8, 9, 10, 11, 12]));
    held.set(WORLD_URL, new Set([8, 9, 10, 11, 12]));
    for (const z of [8, 9, 10, 11, 12])
      expect(await at(...INSIDE, z), `z${z}`).toBe(`${NZ}@${z}`);
  });

  // Mutation: grow the claim to z15 tiles only (drop `theirs.maxzoom` from the
  // `regionClaim` call in `terrainTileSource`), and the margin the region's
  // archive holds, one z15 tile south of its data, is read from the world's
  // z13 tile at z13 and from nothing at z15.
  it("reads the margin the region's archive holds from the region, and the ground past it from the world", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    held.set(NZ, new Set([13, 15]));
    held.set(WORLD_URL, new Set([13]));
    // Past the data's box (it ends at -44.1) and inside the claim's world tile.
    const MARGIN = [169.25, -44.115] as const;
    expect(await at(...MARGIN, 15)).toBe(`${NZ}@15`);
    expect(await at(...MARGIN, 13)).toBe(`${NZ}@13`);
    // One whole world tile further south is the world's.
    const PAST = [169.25, -44.17] as const;
    expect(await at(...PAST, 13)).toBe(`${WORLD_URL}@13`);
  });

  // Mutation: hand `terrainTileSource` no areas in `terrainTile`, and a tile
  // in an area is read from the region and shaded twice.
  it("reads a tile an area holds from the area, inside the region", async () => {
    const { x, y } = tile(...INSIDE, 15);
    const nzArea: SharpenedOverlay = {
      ...area,
      id: "nz1",
      tiles15: [x, y, x + 1, y + 1],
      coverage: [169.24, -44.06, 169.26, -44.04],
    };
    setRoutedAreas([nzArea], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    held.set(nzArea.heightsUrl, new Set([15]));
    held.set(NZ, new Set([15]));
    held.set(WORLD_URL, new Set([15]));
    expect(await at(...INSIDE, 15)).toBe(`${nzArea.heightsUrl}@15`);
  });

  // Mutation: ask `terrainTileSource` with no world in `terrainTile`, and a
  // tile outside the region past the world's zooms is answered from the
  // region's archive, not left to its parent.
  it("leaves a tile past the world's zooms to its parent outside the region", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    const top = drawnMaxzoom(SIM_WORLD.terrain.hillshade!);
    held.set(WORLD_URL, new Set([top, top + 1]));
    expect(await at(...OUTSIDE, top)).toBe(`${WORLD_URL}@${top}`);
    await expect(at(...OUTSIDE, top + 1)).rejects.toSatisfy(
      isAbsentTerrainTile,
    );
  });

  // Mutation: replace `own` in `terrainTile`'s catch with `true` (every
  // archive's failure goes through), and a missing world archive tears down
  // the region's layer with it.
  it("draws past a world archive that fails, and lets the region's through", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    failing.set(WORLD_URL, new Error("Bad response code: 404"));
    await expect(at(...OUTSIDE, 9)).rejects.toSatisfy(isAbsentTerrainTile);
    failing.set(NZ, new Error("Bad response code: 404"));
    await expect(at(...INSIDE, 12)).rejects.toThrow("Bad response code: 404");
  });

  // Mutations: take `!template` out of the rethrow test in `terrainTile`, or
  // hand a refused response's body back as a tile: a public tile that fails
  // over ground no region covers then drops the world's hillshade, or draws
  // the refusal.
  it("leaves a public tile that fails or is missing to its parent", async () => {
    setRoutedAreas([], [NSW_REGION, SIM_NZ, SIM_WORLD]);
    const { x, y } = tile(...OUTSIDE, 9);
    const world = () => read("hillshade", 9, x, y, SIM_WORLD, []);
    held.set(WORLD_URL, new Set([9]));
    expect(await world()).toBe(`${WORLD_URL}@9`);
    expect(asked[asked.length - 1]).toBe(
      WORLD_URL.replace("{z}", "9")
        .replace("{x}", `${x}`)
        .replace("{y}", `${y}`),
    );
    held.set(WORLD_URL, new Set());
    await expect(world()).rejects.toSatisfy(isAbsentTerrainTile);
    failing.set(WORLD_URL, new TypeError("Failed to fetch"));
    await expect(world()).rejects.toSatisfy(isAbsentTerrainTile);
  });

  // Mutation: take the claim path of `terrainTileSource` whenever a world is
  // given (`!theirs && !world`), and a tile asked of NSW's archive in prod is
  // answered from another file, or absent where NSW's own is not.
  it("asks NSW's archive for every tile exactly as before, where the world declares nothing", async () => {
    let checked = 0;
    for (const regions of [[...REGIONS], [...REGIONS, WORLD]]) {
      setRoutedAreas([area], regions);
      for (const z of [6, 8, 11, 14, 15, 16, 17])
        for (const [lon, lat] of [
          [150.31, -33.71],
          [115.86, -31.95],
          [0, 20],
        ] as const) {
          const { x, y } = tile(lon, lat, z);
          const archive = NSW_REGION.terrain.hillshade!;
          const answer = terrainTileArchive(
            [area],
            "heights",
            z,
            x,
            y,
            archive.maxzoom,
          );
          held.set(statewide(archive.archivePath), new Set([z]));
          held.set(area.heightsUrl, new Set([z]));
          const got = read("hillshade", z, x, y, NSW_REGION);
          if (answer === "absent")
            await expect(got).rejects.toSatisfy(isAbsentTerrainTile);
          else
            expect(await got).toBe(
              `${answer === "statewide" ? statewide(archive.archivePath) : area.heightsUrl}@${z}`,
            );
          checked++;
        }
    }
    expect(checked).toBe(2 * 7 * 3);
  });
});

describe("the terrain router over public LiDAR blocks", () => {
  // The z12 block the made-up area sits in, and its neighbour to the east.
  const blocks = lidarBlockAreas({
    v: 1,
    built: "2026-12-30T00:00:00Z",
    credit: "made up",
    surveysPath: "",
    blocks: [3762, 3763].map((x) => ({
      x,
      y: 2456,
      rev: "0a1b2c3d",
      zmax: 16,
      captured: "201804",
      contours: true,
    })),
  }).map((b) => ({
    ...b,
    heightsUrl: statewide(b.paths.heights),
    slopeUrl: statewide(b.paths.slope),
    contoursUrl: statewide(b.paths.contours!),
  }));

  // Mutations: route from `areas` without the blocks, or rank a block over the
  // user's area.
  it("reads a block's ground from the block, under the user's own area", async () => {
    const all = withLidarBlocks([area], blocks);
    route(all);
    for (const url of [area, ...blocks]) held.set(url.slopeUrl, new Set([16]));
    const tile = (x15: number) =>
      read("slope", 16, x15 * 2, 19654 * 2, NSW_REGION, all);
    expect(await tile(30100)).toBe(`${area.slopeUrl}@16`);
    expect(await tile(30096)).toBe(`${blocks[0]!.slopeUrl}@16`);
    expect(await tile(30104)).toBe(`${blocks[1]!.slopeUrl}@16`);
  });

  // Mutation: keep the list `areasInRegion` gave before `setRoutedAreas`.
  it("forgets the last set's blocks when the set changes", async () => {
    route(blocks);
    held.set(blocks[0]!.slopeUrl, new Set([16]));
    const tile = () =>
      read("slope", 16, 30096 * 2, 19654 * 2, NSW_REGION, blocks);
    expect(await tile()).toBe(`${blocks[0]!.slopeUrl}@16`);
    route([]);
    await expect(tile()).rejects.toSatisfy(isAbsentTerrainTile);
  });
});

describe("contours beside a region's", () => {
  const OWN = statewide(SIM_UTAH.terrain.contours!.archivePath);
  const WORLD_LINES = statewide(SIM_WORLD.terrain.contours!.archivePath);
  const INSIDE = [-112.945, 37.285] as const;
  const OUTSIDE = [-112.5, 37.285] as const;
  const at = async (
    key: string,
    [lon, lat]: readonly [number, number],
    z: number,
  ) => read(key, z, lon2tileX(lon, z), lat2tileY(lat, z), SIM_UTAH, []);

  // Mutations: drop the `claimed` test from the `beside` branch of
  // `terrainTile` (the world's lines draw over the region's), or the one on
  // the region's answer (the region's draw past its claim over the world's).
  it("draws each tile from one of the two, by the claim", async () => {
    setRoutedAreas([], [SIM_UTAH, SIM_WORLD]);
    held.set(OWN, new Set([12, 13]));
    held.set(WORLD_LINES, new Set([12]));
    expect(await at("contours", INSIDE, 12)).toBe(`${OWN}@12`);
    expect(await at("contours", INSIDE, 13)).toBe(`${OWN}@13`);
    expect(await at("worldcontours", INSIDE, 12)).toBe("");
    expect(await at("contours", OUTSIDE, 12)).toBe("");
    expect(await at("contours", OUTSIDE, 13)).toBe("");
    expect(await at("worldcontours", OUTSIDE, 12)).toBe(`${WORLD_LINES}@12`);
  });

  // Mutation: empty only the region's own answer past the claim
  // (`answer === "statewide"`), and an area's lines draw over the world's.
  it("draws no area's lines past the claim, where the world's are", async () => {
    // A survey box from inside simulated Utah out to ground past its claim.
    const [lon, lat] = OUTSIDE;
    const x15 = lon2tileX(lon, 15) & ~1;
    const y15 = lat2tileY(lat, 15) & ~1;
    const over: SharpenedOverlay = {
      ...area,
      coverage: [INSIDE[0], lat - 0.01, lon, lat + 0.01],
      tiles15: [x15, y15, x15 + 1, y15 + 1],
    };
    setRoutedAreas([over], [SIM_UTAH, SIM_WORLD]);
    held.set(over.contoursUrl!, new Set([14]));
    expect(
      await read("contours", 14, x15 >> 1, y15 >> 1, SIM_UTAH, [over]),
    ).toBe("");
  });
});
