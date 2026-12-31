import { EtagMismatch } from "pmtiles";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WholeRangeSource } from "./wholeRangeSource";

const answer = (bytes: number) =>
  new Response(new Uint8Array(bytes), { status: 206 });

afterEach(() => vi.unstubAllGlobals());

describe("WholeRangeSource", () => {
  // Mutations: return the first answer whatever its length, or ask again
  // without `mustReload` (the cache gives the same part back).
  it("asks past the cache when a range arrives cut short", async () => {
    const fetched = vi
      .fn()
      .mockResolvedValueOnce(answer(40))
      .mockResolvedValueOnce(answer(100));
    vi.stubGlobal("fetch", fetched);
    const { data } = await new WholeRangeSource("https://a.test/x").getBytes(
      500,
      100,
    );
    expect(data.byteLength).toBe(100);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(fetched.mock.calls[1]![1].cache).toBe("reload");
    expect(fetched.mock.calls[1]![1].headers.get("range")).toBe(
      "bytes=500-599",
    );
  });

  // Mutation: let the mismatch pass without `mustReload`, and the header read
  // that follows a republished archive comes from the cache, stale.
  it("skips the cache from then on when the archive has changed", async () => {
    const fetched = vi
      .fn()
      .mockResolvedValueOnce(answer(40))
      .mockResolvedValueOnce(
        new Response(new Uint8Array(100), {
          status: 206,
          headers: { Etag: '"new"' },
        }),
      );
    vi.stubGlobal("fetch", fetched);
    const source = new WholeRangeSource("https://a.test/x");
    await expect(
      source.getBytes(500, 100, undefined, '"old"'),
    ).rejects.toBeInstanceOf(EtagMismatch);
    expect(source.mustReload).toBe(true);
  });

  // Mutation: ask twice always.
  it("asks once for a range that arrives whole", async () => {
    const fetched = vi.fn().mockResolvedValue(answer(100));
    vi.stubGlobal("fetch", fetched);
    await new WholeRangeSource("https://a.test/x").getBytes(0, 100);
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
