import {
  demMetresFromRgb,
  NSW_REGION,
  type SharpenedOverlay,
} from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A tile here is one height for the whole square, `hole` for none, written as
// text: jsdom decodes no image. The archives answer by url, then `x/y`.
const held = vi.hoisted(() => new Map<string, Map<string, string>>());
const reads = vi.hoisted(() => [] as string[]);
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
    async getZxy(_z: number, x: number, y: number, signal?: AbortSignal) {
      reads.push(signal ? "cancellable" : `${x}/${y}`);
      const tile = held.get(this.url)?.get(`${x}/${y}`);
      return tile && { data: new TextEncoder().encode(tile).buffer };
    }
  },
}));

import {
  BLEND_METRES,
  blendHeights,
  blendPixels,
  blendTile,
  blendTileTemplate,
  forgetTiles,
} from "./terrainBlend";
import { isAbsentTerrainTile, setRoutedAreas } from "./terrainRouter";

const SIZE = 256;
const NONE = -32768;
const NSW = `${window.location.origin}/${NSW_REGION.terrain.heights.archivePath}`;

/** A grid `pad` round one tile, from a height for each tile pixel (x, y). */
const grid = (pad: number, at: (x: number, y: number) => number) => {
  const wide = SIZE + 2 * pad;
  return Float32Array.from({ length: wide * wide }, (_, i) =>
    at((i % wide) - pad, Math.floor(i / wide) - pad),
  );
};

describe("blendHeights", () => {
  // Mutations: return the world's height past the edge (the step is back), or
  // drop the fade (the whole tile is 20 m high of the public heights).
  it("eases from the region's heights to the world's across the band", () => {
    const pad = 100;
    const out = blendHeights(
      grid(pad, (x) => (x < 50 ? 120 : NONE)),
      grid(pad, () => 100),
      pad,
    );
    const row = [...out.subarray(SIZE * 128, SIZE * 129)];
    expect(row.slice(0, 50)).toEqual(new Array(50).fill(120));
    expect(row[50]).toBeCloseTo(120, 1);
    expect(row[49 + pad / 2]).toBeCloseTo(110, 1);
    expect(row.slice(50 + pad)).toEqual(new Array(SIZE - 50 - pad).fill(100));
    for (let x = 51; x < SIZE; x++)
      expect(row[x]).toBeLessThanOrEqual(row[x - 1]!);
  });

  // Mutation: read the nearest pixel from the tile alone, not the grid round
  // it, and the tile beside the region's edge starts at the world's height.
  it("eases a tile whose region pixels are all in the tile beside it", () => {
    const pad = 100;
    const out = blendHeights(
      grid(pad, (x) => (x < 0 ? 120 : NONE)),
      grid(pad, () => 100),
      pad,
    );
    expect(out[0]).toBeCloseTo(120, 1);
    expect(out[pad / 2 - 1]).toBeCloseTo(110, 1);
    expect(out[pad]).toBe(100);
  });

  // Mutation: sweep the nearest pixel one way only, and the fill to the left
  // of the region's data, or above it, is the bare world.
  it("eases on every side of the region's data", () => {
    const pad = 40;
    const box = (x: number, y: number) =>
      x >= 100 && x < 150 && y >= 100 && y < 150;
    const out = blendHeights(
      grid(pad, (x, y) => (box(x, y) ? 120 : NONE)),
      grid(pad, () => 100),
      pad,
    );
    const at = (x: number, y: number) => out[y * SIZE + x]!;
    for (const [x, y] of [
      [80, 125],
      [169, 125],
      [125, 80],
      [125, 169],
    ] as const)
      expect(at(x, y), `${x},${y}`).toBeCloseTo(110, 0);
  });

  // Mutation: leave a pixel neither has as it is, and it is drawn 32 km down.
  it("holds the region's nearest height where the world has none", () => {
    const out = blendHeights(
      grid(20, (x) => (x < 50 ? 120 : NONE)),
      grid(20, () => NONE),
      20,
    );
    expect(Math.min(...out)).toBe(120);
  });
});

describe("blendPixels", () => {
  it("is the band's width on the ground, and nothing where it is under a pixel", () => {
    // A z15 pixel is about 4 m at 33.7 degrees south.
    const metres = (40_075_017 * Math.cos((33.7 * Math.PI) / 180)) / 2 ** 23;
    expect(blendPixels(15, 19654)).toBe(Math.floor(BLEND_METRES / metres));
    expect(blendPixels(6, 38)).toBe(0);
  });
});

describe("blendTile", () => {
  const X = 30000;
  const Y = 19600;
  const world = vi.fn();
  /** The first pixel's height, or the bytes handed back untouched. */
  const ask = async (z = 15, areas: SharpenedOverlay[] = []) => {
    const { data } = await blendTile(
      {
        url: blendTileTemplate(NSW_REGION, areas).replace(
          "{z}/{x}/{y}",
          `${z}/${X}/${Y}`,
        ),
      },
      new AbortController(),
    );
    if (data instanceof Uint8Array) return new TextDecoder().decode(data);
    const [r, g, b] = (data as unknown as ImageData).data;
    return demMetresFromRgb(r!, g!, b!);
  };
  const region = (tiles: Record<string, string>) =>
    held.set(NSW, new Map(Object.entries(tiles)));

  beforeEach(() => {
    vi.stubGlobal("fetch", world);
    world.mockImplementation(async () => new Response("100"));
    vi.stubGlobal(
      "ImageData",
      class {
        data: Uint8ClampedArray;
        constructor(w: number, h: number) {
          this.data = new Uint8ClampedArray(w * h * 4);
        }
      },
    );
    vi.stubGlobal("createImageBitmap", async (from: Blob | ImageData) =>
      from instanceof Blob
        ? { text: await from.text(), close: () => {} }
        : from,
    );
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        text = "";
        getContext() {
          return {
            drawImage: (image: { text: string }) => (this.text = image.text),
            getImageData: () => {
              const value =
                this.text === "hole" ? 0 : (Number(this.text) + 32768) * 256;
              const data = new Uint8ClampedArray(SIZE * SIZE * 4);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = value >> 16;
                data[i + 1] = (value >> 8) & 255;
                data[i + 2] = value & 255;
              }
              return { data };
            },
          };
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    world.mockReset();
    held.clear();
    reads.length = 0;
    forgetTiles();
    setRoutedAreas([]);
  });

  // Mutation: ask for the public tile before looking at the region's, and
  // every 3D view of NSW tells AWS where it is.
  it("hands a tile the region fills back as it is, asking nobody else", async () => {
    region({ [`${X}/${Y}`]: "120" });
    expect(await ask()).toBe("120");
    expect(world).not.toHaveBeenCalled();
    expect(reads).toEqual([`${X}/${Y}`]);
  });

  // Mutation: throw where the region has no tile, and the map draws nothing
  // past the border.
  it("is the public tile away from the region's data", async () => {
    region({});
    expect(await ask()).toBe("100");
    expect(world).toHaveBeenCalledTimes(1);
    expect(world.mock.calls[0]![0]).toBe(
      `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/15/${X}/${Y}.png`,
    );
  });

  // Mutation: read no neighbours, and the tile past the border starts a step
  // away from the region's heights.
  it("starts from the region's height beside its data", async () => {
    region({ [`${X - 1}/${Y}`]: "120" });
    expect(await ask()).toBeCloseTo(120, 0);
  });

  // Mutation: throw or answer the holes when the public tile fails, and the
  // region's edge is lost, or drawn 32 km down.
  it("holds the region's height where the public tiles fail", async () => {
    world.mockRejectedValue(new TypeError("Failed to fetch"));
    region({ [`${X}/${Y}`]: "hole", [`${X - 1}/${Y}`]: "120" });
    expect(await ask()).toBe(120);
    forgetTiles();
    region({});
    await expect(ask()).rejects.toSatisfy(isAbsentTerrainTile);
  });

  // Mutations: hand the abort signal to the reads (one cancelled tile fails
  // the others that wait on the same read), or keep no cache.
  it("reads a tile once for all that need it, whichever is cancelled", async () => {
    region({ [`${X}/${Y}`]: "hole", [`${X - 1}/${Y}`]: "120" });
    const cancelled = new AbortController();
    const url = blendTileTemplate(NSW_REGION, []).replace(
      "{z}/{x}/{y}",
      `15/${X}/${Y}`,
    );
    const first = blendTile({ url }, cancelled);
    cancelled.abort();
    const second = ask();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(await second).toBeCloseTo(120, 0);
    expect(reads).not.toContain("cancellable");
    expect(new Set(reads).size).toBe(9);
    expect(reads).toHaveLength(9);
    for (const call of world.mock.calls) expect(call).toHaveLength(1);
  });

  // Mutation: keep a failed read, and a tile that failed once stays absent.
  it("asks again for a public tile that failed", async () => {
    region({});
    world.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(ask()).rejects.toSatisfy(isAbsentTerrainTile);
    expect(await ask()).toBe("100");
  });

  // Mutation: read the region's archive whatever the areas, and 3D ignores a
  // sharpened area.
  it("leaves a sharpened area's tile to the router", async () => {
    const area: SharpenedOverlay = {
      id: "a1",
      zmax: 16,
      tiles15: [X, Y, X, Y],
      coverage: [149.59, -33.3, 149.6, -33.29],
      contours: false,
      credit: "Elevation: a made-up survey.",
      createdAt: "2026-10-24T00:00:00.000Z",
      heightsUrl: "https://bucket.test/h?sig",
      slopeUrl: "https://bucket.test/s?sig",
      contoursUrl: null,
    };
    setRoutedAreas([area]);
    held.set(area.heightsUrl, new Map([[`${X}/${Y}`, "125"]]));
    region({ [`${X}/${Y}`]: "120" });
    expect(await ask(15, [area])).toBe("125");
    expect(world).not.toHaveBeenCalled();
  });

  // Mutation: log the tile's address on a failure.
  it("logs nothing", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    world.mockRejectedValue(new TypeError("Failed to fetch"));
    region({});
    await ask().catch(() => {});
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
