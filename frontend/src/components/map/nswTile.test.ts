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
    // Asked once: the children cut from one ancestor climb through it.
    await expect(ask(`15/${status}/1.pbf`)).rejects.toMatchObject({
      status: 404,
    });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  // Mutation: remember any failure as a missing tile, and a server that comes
  // back stays blank.
  it("keeps a server fault a fault, and asks again", async () => {
    const fetched = answer(503);
    vi.stubGlobal("fetch", fetched);
    await expect(ask("15/2/2.pbf")).rejects.toMatchObject({ status: 503 });
    await expect(ask("15/2/2.pbf")).rejects.toMatchObject({ status: 503 });
    expect(fetched).toHaveBeenCalledTimes(2);
  });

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
