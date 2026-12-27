import { afterEach, describe, expect, it, vi } from "vitest";
import { geoPdfFileName } from "./client";
import { pmtiles } from "../../e2e/__fixtures__/geoPdfTiles";
import type { TileCache } from "./cache";
import { parseNswTileIndex } from "@logjam/shared";
import { PbfWriter } from "pbf";
import {
  cacheableArchive,
  fetchBytes,
  hostClassOf,
  HOST_LIMITS,
  limitFor,
  openArchive,
  Scheduler,
  TileFetcher,
  nswTileReader,
} from "./tiles";

const ORIGIN = "https://app.example";

describe("hostClassOf / limitFor", () => {
  it("tells same-origin archives, presigned S3 and a tile host apart", () => {
    expect(hostClassOf(`${ORIGIN}/master/dem/x.pmtiles`, ORIGIN)).toBe(
      "statewide",
    );
    expect(
      hostClassOf(
        "https://b.s3.ap-southeast-2.amazonaws.com/k?X-Amz=1",
        ORIGIN,
      ),
    ).toBe("presigned");
    expect(
      hostClassOf("https://tile.openstreetmap.org/1/2/3.png", ORIGIN),
    ).toBe("tile.openstreetmap.org");
  });

  // Mutation: raise a third-party number past its policy, or drop the default.
  it("keeps third parties modest and unknown hosts at the default", () => {
    expect(limitFor("statewide")).toBe(HOST_LIMITS.statewide);
    expect(limitFor("presigned")).toBe(HOST_LIMITS.presigned);
    expect(limitFor("a.tile.opentopomap.org")).toBeLessThanOrEqual(
      HOST_LIMITS.other,
    );
    expect(limitFor("tile.openstreetmap.org")).toBeLessThanOrEqual(
      HOST_LIMITS.other,
    );
    expect(limitFor("tiles.example")).toBe(HOST_LIMITS.other);
  });
});

describe("Scheduler", () => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };

  // Mutation: start tasks in arrival order, or ignore the limit.
  it("starts the lowest priority first and never more than the limit at once", async () => {
    const s = new Scheduler(new AbortController().signal, () => 2);
    const started: string[] = [];
    let live = 0;
    let peak = 0;
    const gates = ["a", "b", "c", "d"].map(() => gate());
    const run = (name: string, priority: number, i: number) =>
      s.run("h", priority, async () => {
        started.push(name);
        peak = Math.max(peak, ++live);
        await gates[i]!.p;
        live--;
      });
    const all = [
      run("late", 9, 0),
      run("early", 1, 1),
      run("mid", 5, 2),
      run("tie", 5, 3),
    ];
    // "late" started at once (nothing queued yet), and so did "early".
    await Promise.resolve();
    expect(started).toEqual(["late", "early"]);
    gates[0]!.open();
    await Promise.resolve();
    await Promise.resolve();
    gates[1]!.open();
    gates[2]!.open();
    gates[3]!.open();
    await Promise.all(all);
    expect(started).toEqual(["late", "early", "mid", "tie"]);
    expect(peak).toBe(2);
  });

  it("rejects what is still waiting when it aborts, and starts nothing more", async () => {
    const ctl = new AbortController();
    const s = new Scheduler(ctl.signal, () => 1);
    const g = gate();
    const first = s.run("h", 0, () => g.p);
    const waiting = s.run("h", 1, async () => "ran");
    ctl.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    g.open();
    await first;
    await expect(s.run("h", 0, async () => 1)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

describe("fetchBytes", () => {
  afterEach(() => vi.unstubAllGlobals());
  const response = (status: number, body = "x") =>
    new Response(body, {
      status,
      headers: { "content-length": String(body.length) },
    });

  // Mutation: no retry, or retry a 404.
  it("retries a 503 once and returns the second answer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(503))
      .mockResolvedValueOnce(response(200, "ok"));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchBytes(
      "https://t.example/1",
      new AbortController().signal,
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a network error once, then gives up", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("net"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      fetchBytes("https://t.example/1", new AbortController().signal),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(404));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchBytes(
      "https://t.example/1",
      new AbortController().signal,
    );
    expect(res.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses to read a whole archive from a server that ignores Range", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(200, "x".repeat(100))),
    );
    await expect(
      fetchBytes("https://t.example/a.pmtiles", new AbortController().signal, {
        offset: 0,
        length: 10,
      }),
    ).rejects.toThrow();
  });
});

describe("geoPdfFileName", () => {
  it("names the file from the title, with a default", () => {
    expect(geoPdfFileName("My trip / 2026!")).toBe("My trip 2026!.pdf");
    expect(geoPdfFileName(undefined)).toBe("logjam-geopdf.pdf");
    expect(geoPdfFileName("???")).toBe("logjam-geopdf.pdf");
    expect(geoPdfFileName("a".repeat(200))).toBe(`${"a".repeat(80)}.pdf`);
  });

  // Mutation: strip every character outside [a-zA-Z0-9 _-], as the first
  // version did, or append .pdf without checking for one.
  it("keeps dots and letters of any script, and does not double .pdf", () => {
    expect(geoPdfFileName("trip.pdf")).toBe("trip.pdf");
    expect(geoPdfFileName("Trip.PDF")).toBe("Trip.pdf");
    expect(geoPdfFileName("v1.2")).toBe("v1.2.pdf");
    expect(geoPdfFileName("Lézard 蜥蜴")).toBe("Lézard 蜥蜴.pdf");
  });

  it("drops what a path or a file system rejects", () => {
    expect(geoPdfFileName('a/b\\c<d>e:f"g|h?i*j\u0007k')).toBe(
      "abcdefghijk.pdf",
    );
    expect(geoPdfFileName("../.hidden. ")).toBe("hidden.pdf");
    expect(geoPdfFileName(".pdf")).toBe("logjam-geopdf.pdf");
  });
});

// ── Merged range reads, and what the persistent cache may keep ──────────────

/** An archive of five z15 tiles side by side (x 0..4 on one row) and one far off. */
function archiveBytes() {
  const tile = (x: number, y: number) => ({
    z: 15,
    x,
    y,
    data: Buffer.alloc(40 + x, x + 1),
  });
  return pmtiles([0, 1, 2, 3, 4].map((x) => tile(x, 0)).concat(tile(9, 9)), 2);
}

/** A fetch over `body` that honours Range, counting the ranges it was asked for. */
function serve(
  body: Buffer,
  opts: { etag?: string | (() => string); failMerged?: boolean } = {},
) {
  const asked: [number, number][] = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range")!;
    const [a, b] = /bytes=(\d+)-(\d+)/.exec(range)!.slice(1).map(Number) as [
      number,
      number,
    ];
    asked.push([a, b - a + 1]);
    if (opts.failMerged && b - a + 1 > 50 && a > 0)
      return new Response("no", { status: 404 });
    const slice = body.subarray(a, Math.min(b + 1, body.length));
    return new Response(
      slice.buffer.slice(
        slice.byteOffset,
        slice.byteOffset + slice.length,
      ) as ArrayBuffer,
      {
        status: 206,
        headers: {
          "content-length": String(slice.length),
          ...(opts.etag
            ? {
                etag: typeof opts.etag === "function" ? opts.etag() : opts.etag,
              }
            : {}),
        },
      },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return asked;
}

const tileLen = (x: number) => 40 + x;
const pending = () => new AbortController().signal;

describe("openArchive range merging", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Mutation: drop the etag comparison in RangeSource.getBytes: a tile read
  // from a replaced archive is decoded through the old directory.
  it("reads again from the header when the archive changes mid-render", async () => {
    let answers = 0;
    // The header read is the first answer; the archive is replaced after it.
    const asked = serve(archiveBytes(), {
      etag: () => (answers++ === 0 ? '"v1"' : '"v2"'),
    });
    const archive = openArchive(`${ORIGIN}/master/a.pmtiles`, pending());
    const tile = await archive.getZxy(15, 0, 0);
    expect(tile!.data.byteLength).toBe(40);
    // header, the tile under a stale etag, then the header again and the tile.
    expect(asked.filter(([offset]) => offset === 0)).toHaveLength(2);
  });

  // Mutation: send each read on its own (drop the merge in RangeSource.flush)
  // and the tiles take five requests.
  it("reads tiles that sit end to end as one request, and gives each its own bytes", async () => {
    const asked = serve(archiveBytes());
    const archive = openArchive(`${ORIGIN}/master/a.pmtiles`, pending());
    await archive.getHeader();
    const tiles = await Promise.all(
      [0, 1, 2, 3, 4].map((x) => archive.getZxy(15, x, 0)),
    );
    tiles.forEach((t, x) => {
      expect(t!.data.byteLength).toBe(tileLen(x));
      expect(new Uint8Array(t!.data)[0]).toBe(x + 1);
    });
    // header (and with it the directory) once, then one read for the five tiles.
    expect(asked).toHaveLength(2);
    expect(asked[1]![1]).toBe(40 + 41 + 42 + 43 + 44);
  });

  // Mutation: join every read in a tick whatever lies between them (drop the
  // `w.offset !== end` test in RangeSource.flush): the gap is fetched too.
  it("does not join tiles with something between them", async () => {
    const asked = serve(archiveBytes());
    const archive = openArchive(`${ORIGIN}/master/a.pmtiles`, pending());
    await archive.getHeader();
    await Promise.all([archive.getZxy(15, 0, 0), archive.getZxy(15, 9, 9)]);
    expect(asked).toHaveLength(3);
  });

  it("asks for each tile on its own when the merged read fails", async () => {
    const asked = serve(archiveBytes(), { failMerged: true });
    const archive = openArchive(`${ORIGIN}/master/a.pmtiles`, pending());
    await archive.getHeader();
    const tiles = await Promise.all(
      [0, 1, 2].map((x) => archive.getZxy(15, x, 0)),
    );
    expect(tiles.map((t) => t!.data.byteLength)).toEqual([40, 41, 42]);
    // header, the failed merged read, then three single reads.
    expect(asked).toHaveLength(5);
  });
});

describe("TileFetcher.archive across the 180° line", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Mutation: drop the `wrapTileX` call in `TileFetcher.archive`, and a tile
  // of a sheet laid out past the line is asked for at a column the archive
  // does not hold: it reads as a miss and the far side prints grey.
  it("wraps the tile column it reads", async () => {
    serve(archiveBytes());
    const url = `${ORIGIN}/master/a.pmtiles`;
    const fetcher = new TileFetcher(pending(), ORIGIN);
    const archive = openArchive(url, pending());
    const read = async (x: number) => {
      const bytes = await fetcher.archive(archive, url, 15, x, 0, 0);
      return bytes && new Uint8Array(bytes)[0];
    };
    expect(await read(2 ** 15 + 2)).toBe(3);
    expect(await read(2)).toBe(3);
    expect(await read(-(2 ** 15) + 1)).toBe(2);
    expect(await read(2 ** 15 + 5)).toBeNull();
  });
});

describe("cacheableArchive", () => {
  it("accepts a same-origin statewide archive and nothing else", () => {
    expect(cacheableArchive(`${ORIGIN}/master/dem/x.pmtiles`, ORIGIN)).toBe(
      "master/dem/x.pmtiles",
    );
    expect(
      cacheableArchive(
        "https://b.s3.ap-southeast-2.amazonaws.com/k.pmtiles?X-Amz-Signature=1",
        ORIGIN,
      ),
    ).toBeNull();
    expect(
      cacheableArchive("https://tile.openstreetmap.org/1/2/3.png", ORIGIN),
    ).toBeNull();
    expect(
      cacheableArchive(`${ORIGIN}/master/dem/x.pmtiles?sig=abc`, ORIGIN),
    ).toBeNull();
    // A host that merely starts like the origin.
    expect(
      cacheableArchive(`${ORIGIN}.evil.example/x.pmtiles`, ORIGIN),
    ).toBeNull();
  });
});

describe("the persistent cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  const fakeStore = () => {
    const calls: string[] = [];
    const kept = new Map<string, ArrayBuffer>();
    const store = {
      kept,
      open: async (a: string) => void calls.push(`open ${a}`),
      get: async (a: string, v: string, o: number, l: number) => {
        calls.push(`get ${a}`);
        return kept.get(`${a}|${v}|${o}|${l}`) ?? null;
      },
      put: async (
        a: string,
        v: string,
        o: number,
        l: number,
        b: ArrayBuffer,
      ) => {
        calls.push(`put ${a}`);
        kept.set(`${a}|${v}|${o}|${l}`, b);
      },
    } as unknown as TileCache;
    return { store, calls };
  };
  const read = async (url: string, store: TileCache) => {
    const archive = openArchive(url, pending(), { store, origin: ORIGIN });
    await archive.getZxy(15, 0, 0);
    // The write is not waited for by the read.
    await new Promise((r) => setTimeout(r, 5));
  };

  // Mutation: delete the `cacheableArchive` test from openArchive, and the
  // presigned and third-party reads below reach the store.
  it("never keeps a presigned, third-party or signed URL", async () => {
    serve(archiveBytes(), { etag: '"v1"' });
    for (const url of [
      "https://b.s3.ap-southeast-2.amazonaws.com/k.pmtiles",
      "https://b.s3.ap-southeast-2.amazonaws.com/k.pmtiles?X-Amz-Signature=1",
      "https://tiles.example/a.pmtiles",
      `${ORIGIN}/master/a.pmtiles?token=1`,
    ]) {
      const { store, calls } = fakeStore();
      await read(url, store);
      expect(calls).toEqual([]);
    }
  });

  it("keeps a statewide archive's tiles under its etag, and serves a repeat from the store", async () => {
    const asked = serve(archiveBytes(), { etag: '"v1"' });
    const { store, calls } = fakeStore();
    await read(`${ORIGIN}/master/a.pmtiles`, store);
    expect(calls).toContain("put master/a.pmtiles");
    const before = asked.length;
    await read(`${ORIGIN}/master/a.pmtiles`, store);
    // Only the header is asked of the network again.
    expect(asked.length - before).toBe(1);
  });

  // Mutation: drop the etag comparison in RangeSource.getBytes: the replaced
  // archive's tile is filed under the old version.
  it("never files a tile under a version it was not read at", async () => {
    let answers = 0;
    serve(archiveBytes(), { etag: () => (answers++ === 0 ? '"v1"' : '"v2"') });
    const { store, calls } = fakeStore();
    await read(`${ORIGIN}/master/a.pmtiles`, store);
    expect(calls.filter((c) => c === "put master/a.pmtiles")).toHaveLength(1);
    expect(answers).toBeGreaterThan(2);
    const kept = (store as unknown as { kept: Map<string, unknown> }).kept;
    expect([...kept.keys()].every((k) => k.includes('|"v2"|'))).toBe(true);
  });

  it("keeps nothing from a server that sends no etag: it cannot say what version it read", async () => {
    serve(archiveBytes());
    const { store, calls } = fakeStore();
    await read(`${ORIGIN}/master/a.pmtiles`, store);
    expect(calls).toEqual([]);
  });
});

// Mutations: drop the `!cut` test (a detail tile is cut), the `reads` memo, or
// the empty-layers test in `nswTileReader`.
describe("nswTileReader", () => {
  // One layer, one point in the north-west quarter.
  const tile = () => {
    const out = new PbfWriter();
    out.writeMessage(
      3,
      (_, layer) => {
        layer.writeStringField(1, "Spot");
        layer.writeMessage(
          2,
          (_f, pbf) => {
            pbf.writeVarintField(3, 1);
            pbf.writePackedVarint(4, [9, 200, 200]);
          },
          null,
        );
        layer.writeVarintField(5, 4096);
        layer.writeVarintField(15, 2);
      },
      null,
    );
    return out.finish().slice().buffer;
  };
  // z0 and its north-west child exist; nothing else does.
  const index = parseNswTileIndex({ index: [1, 0, 0, 0] });
  const url = "{z}/{x}/{y}";
  const reader = (answer: ArrayBuffer | "empty" | null = tile()) => {
    const read = vi.fn<(url: string) => Promise<ArrayBuffer | "empty" | null>>(
      async () => answer,
    );
    return { read, get: nswTileReader(index, read) };
  };

  it("reads a tile the index holds, and a failure of it stays one", async () => {
    const { read, get } = reader(null);
    expect(await get(url, { z: 1, x: 0, y: 0 }, true)).toBeNull();
    expect(read).toHaveBeenCalledWith("1/0/0");
  });

  it("cuts a missing tile from its ancestor, read once", async () => {
    const { read, get } = reader();
    const cut = await Promise.all([
      get(url, { z: 2, x: 0, y: 0 }, true),
      get(url, { z: 2, x: 1, y: 0 }, true),
    ]);
    expect(cut[0]).toBeInstanceOf(ArrayBuffer);
    expect(read.mock.calls).toEqual([["1/0/0"]]);
  });

  it("is empty, not drawn, where the cut holds nothing", async () => {
    const { get } = reader();
    expect(await get(url, { z: 1, x: 1, y: 1 }, true)).toBe("empty");
  });

  it("asks for nothing when it may not cut", async () => {
    const { read, get } = reader();
    expect(await get(url, { z: 2, x: 0, y: 0 }, false)).toBe("empty");
    expect(read).not.toHaveBeenCalled();
  });

  it("is empty with no ancestor at all", async () => {
    const read = vi.fn();
    const get = nswTileReader(parseNswTileIndex({ index: [0, 0, 0, 0] }), read);
    expect(await get(url, { z: 1, x: 0, y: 0 }, false)).toBe("empty");
    expect(read).not.toHaveBeenCalled();
  });

  it("passes on an ancestor that failed", async () => {
    const { get } = reader(null);
    expect(await get(url, { z: 2, x: 0, y: 0 }, true)).toBeNull();
  });
});
