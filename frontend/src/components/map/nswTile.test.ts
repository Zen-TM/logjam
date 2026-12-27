// @vitest-environment jsdom
import { NSW_MISSING_TILE_BODY } from "@logjam/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NSW_PROTOCOL, nswTile } from "./nswBasemap";

const ask = (path: string) =>
  nswTile(
    { url: `${NSW_PROTOCOL}://https://tiles.test/${path}` },
    new AbortController(),
  );

const answer = (status: number, body: string | null = null) =>
  vi.fn<typeof fetch>(async () => new Response(body, { status }));

afterEach(() => vi.unstubAllGlobals());

describe("a NSW tile request", () => {
  // Mutation: hand fetch the protocol's URL.
  it("is the server's tile", async () => {
    const fetched = answer(200, "abc");
    vi.stubGlobal("fetch", fetched);
    const { data } = await ask("14/1/1.pbf");
    expect(new TextDecoder().decode(data)).toBe("abc");
    expect(fetched.mock.calls[0]![0]).toBe("https://tiles.test/14/1/1.pbf");
  });

  // MapLibre reads a sparse source's 404 as "cut it from an ancestor", and
  // says nothing to the map's error handler, which counts an outage.
  // Mutation: return a 204's empty body, and the tile draws blank; throw the
  // 500 as it is, and panning the outback reports the server down.
  it.each([
    [204, null],
    [500, NSW_MISSING_TILE_BODY],
  ])("is a 404 for a tile that does not exist (%i)", async (status, body) => {
    const fetched = answer(status, body);
    vi.stubGlobal("fetch", fetched);
    await expect(ask(`15/${status}/1.pbf`)).rejects.toMatchObject({
      status: 404,
    });
  });

  // Mutation: remember an answer, and a tile that comes back stays missing.
  it("asks the server every time", async () => {
    vi.stubGlobal("fetch", answer(204));
    await expect(ask("15/4/4.pbf")).rejects.toMatchObject({ status: 404 });
    vi.stubGlobal("fetch", answer(200, "abc"));
    await expect(ask("15/4/4.pbf")).resolves.toBeDefined();
  });

  // Mutation: take every failure as a missing tile, and a fault goes unreported.
  it("keeps a server fault a fault", async () => {
    vi.stubGlobal("fetch", answer(503));
    await expect(ask("15/2/2.pbf")).rejects.toMatchObject({ status: 503 });
  });

  // Mutation: drop the rethrow, and every tile a pan cancels counts as the
  // server being unreachable.
  it("rethrows an abort as it is", async () => {
    const abort = new AbortController();
    const error = new DOMException("aborted", "AbortError");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        abort.abort();
        throw error;
      }),
    );
    await expect(
      nswTile({ url: `${NSW_PROTOCOL}://https://tiles.test/a.pbf` }, abort),
    ).rejects.toBe(error);
  });

  // Mutation: rethrow fetch's TypeError, which has no status to count.
  it("reads an unreachable server as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(ask("15/3/3.pbf")).rejects.toMatchObject({ status: 0 });
  });
});
