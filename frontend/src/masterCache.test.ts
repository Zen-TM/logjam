// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { masterCache } from "../../scripts/master-cache.mjs";

const TILES = "/master/dem/made-up.pmtiles";
const CDN = "https://cdn.test";

/** One read through a server running `handler`. Node's client: the suite's
 *  setup refuses every `fetch`, and the CDN here is a stub of that. */
async function read(
  handler: ReturnType<typeof masterCache>,
  url: string,
  range?: string,
  method = "GET",
): Promise<{
  status?: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  let handled: Promise<void> | undefined;
  const server = http.createServer((req, res) => {
    handled = handler(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise((done, fail) => {
      http
        .request(
          {
            host: "127.0.0.1",
            port,
            path: url,
            method,
            headers: range ? { range } : {},
          },
          (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () =>
              done({ status: res.statusCode, headers: res.headers, body }),
            );
          },
        )
        .on("error", fail)
        .end();
    });
  } finally {
    // The answer goes out before the copy is written.
    await handled;
    server.close();
  }
}

describe("masterCache", () => {
  let build: string;
  let gets: string[];
  let dir: string;

  beforeEach(() => {
    build = "one";
    gets = [];
    dir = mkdtempSync(path.join(tmpdir(), "master-cache-"));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const { range } = init.headers as Record<string, string>;
      const file = url.slice(CDN.length);
      if (init.method === "GET") gets.push(`${file} ${range ?? "whole"}`);
      if (file === "/master/missing")
        return new Response(null, { status: 404 });
      return new Response(init.method === "HEAD" ? null : `${build}:${range}`, {
        status: range ? 206 : 200,
        headers: {
          etag: `"${build}"`,
          ...(range ? { "content-range": "bytes 0-3/99" } : {}),
        },
      });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  const cache = () => masterCache({ cdn: CDN, dir });
  const builds = () =>
    readdirSync(dir).flatMap((a) => readdirSync(path.join(dir, a)));

  // Mutation: drop the `keep` call → a second GET reaches the CDN.
  it("fetches a range once, for this server and the next", async () => {
    const dev = cache();
    expect((await read(dev, TILES, "bytes=0-3")).body).toBe("one:bytes=0-3");
    for (const server of [dev, cache()]) {
      const again = await read(server, TILES, "bytes=0-3");
      expect(again.status).toBe(206);
      expect(again.headers["content-range"]).toBe("bytes 0-3/99");
      expect(again.headers.etag).toBe('"one"');
      expect(again.body).toBe("one:bytes=0-3");
    }
    expect(gets).toEqual([`${TILES} bytes=0-3`]);
    await read(dev, TILES, "bytes=4-7");
    expect(gets).toHaveLength(2);
  });

  // Mutation: key the ranges by path alone, without the ETag → "one" again.
  it("drops an archive's ranges once it is republished", async () => {
    const dev = cache();
    await read(dev, TILES, "bytes=0-3");
    const [old] = builds();
    build = "two";
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60 * 1000 });
    expect((await read(dev, TILES, "bytes=0-3")).body).toBe("two:bytes=0-3");
    expect(builds()).toHaveLength(1);
    expect(builds()).not.toContain(old);
  });

  // Mutation: keep a 200 as well as a 206 → a folder appears for the weather.
  it("keeps no whole file and no 404", async () => {
    const dev = cache();
    await read(dev, "/master/weather/v1/latest.json");
    await read(dev, "/master/weather/v1/latest.json");
    expect(gets).toHaveLength(2);
    expect((await read(dev, "/master/missing", "bytes=0-3")).status).toBe(404);
    expect(readdirSync(dir)).toEqual([]);
  });

  // Mutation: drop the method check on the write → the GET reads an empty copy.
  it("keeps nothing from a HEAD", async () => {
    const dev = cache();
    await read(dev, TILES, "bytes=0-3", "HEAD");
    expect((await read(dev, TILES, "bytes=0-3")).body).toBe("one:bytes=0-3");
  });

  // The weather, gauges and place registry are stored gzipped, and fetch unzips
  // them but still reports the zipped length. Mutation: pass that length on →
  // the client gets the first bytes only.
  it("answers a gzipped file whole", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response('{"unzipped":"longer than it was"}', {
          headers: { "content-encoding": "gzip", "content-length": "5" },
        }),
    );
    const { body } = await read(cache(), "/master/weather/v1/latest.json");
    expect(body).toBe('{"unzipped":"longer than it was"}');
  });

  it("answers 502 with no network, and stays up", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const dev = cache();
    expect((await read(dev, TILES)).status).toBe(502);
    expect((await read(dev, TILES, "bytes=0-3")).status).toBe(502);
  });
});
