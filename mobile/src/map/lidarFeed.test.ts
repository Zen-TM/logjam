import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lidarBlockAreas, parseLidarIndex } from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  blocksInWindow,
  lidarBlocks,
  lidarIndexState,
  lidarWindow,
  refreshLidarBlocks,
  resetLidarFeed,
  subscribeLidar,
} from "./lidarFeed";

vi.mock("../config", () => ({
  config: { topoCdnBaseUrl: "https://cdn.test" },
}));

const body = readFileSync(
  join(__dirname, "../../../shared/src/__fixtures__/lidar-index.json"),
  "utf8",
);
const serve = vi.fn(
  async (_url: string, _init: RequestInit) => new Response(body),
);

beforeEach(() => {
  resetLidarFeed();
  serve.mockReset();
  vi.stubGlobal("fetch", serve);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the LiDAR block feed", () => {
  // Mutation: add a header or a query to the request.
  it("asks for the one public file with nothing else sent, at most hourly", async () => {
    const first = await refreshLidarBlocks();
    expect(first).toHaveLength(3);
    expect(lidarBlocks()).toBe(first);
    expect(serve.mock.calls[0]![0]).toBe(
      "https://cdn.test/master/lidar/v1/index.json",
    );
    expect(Object.keys(serve.mock.calls[0]![1])).toEqual(["signal"]);
    expect(await refreshLidarBlocks({ retry: true })).toBe(first);
    expect(serve).toHaveBeenCalledTimes(1);
  });

  // Mutation: reset the hourly wait on `retry` whatever the CDN answered.
  it("keeps an answer that none is published", async () => {
    serve.mockResolvedValueOnce(new Response("", { status: 404 }));
    await refreshLidarBlocks();
    serve.mockRejectedValueOnce(new Error("offline"));
    await refreshLidarBlocks({ retry: true });
    expect(serve).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    serve.mockRejectedValueOnce(new Error("offline"));
    await refreshLidarBlocks();
    expect(lidarIndexState()).toBe("ready");
  });

  // Mutation: report "failed" while the next read runs, or tell no subscriber.
  it("is loading while a failed read is tried again, and says each change", async () => {
    const seen: string[] = [];
    const stop = subscribeLidar(() => seen.push(lidarIndexState()));
    serve.mockRejectedValueOnce(new Error("offline"));
    await refreshLidarBlocks();
    await refreshLidarBlocks({ retry: true });
    stop();
    expect(seen).toEqual(["loading", "failed", "loading", "ready"]);
  });

  // Mutation: count an index that could not be read as none published, and a
  // save goes ahead with 5 m heights without a word.
  it("tells no index published from one that could not be read", async () => {
    expect(lidarIndexState()).toBe("loading");
    serve.mockRejectedValueOnce(new Error("offline"));
    await refreshLidarBlocks();
    expect(lidarIndexState()).toBe("failed");
    serve.mockResolvedValueOnce(new Response("", { status: 503 }));
    await refreshLidarBlocks({ retry: true });
    expect(lidarIndexState()).toBe("failed");
    serve.mockResolvedValueOnce(new Response("", { status: 404 }));
    await refreshLidarBlocks({ retry: true });
    expect(lidarIndexState()).toBe("ready");
  });

  // Mutation: replace the held list with nothing on a bad or missing file, or
  // log the URL or the error on any of the three.
  it("keeps the last good blocks, and has none where there never were any", async () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) => vi.spyOn(console, level),
    );
    serve.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await refreshLidarBlocks()).toEqual([]);
    vi.advanceTimersByTime(3_600_000);
    const held = await refreshLidarBlocks();
    expect(held).toHaveLength(3);
    for (const answer of [
      () => Promise.resolve(new Response("junk")),
      () => Promise.reject(new Error("offline")),
    ]) {
      vi.advanceTimersByTime(3_600_000);
      serve.mockImplementationOnce(answer);
      expect(await refreshLidarBlocks()).toBe(held);
    }
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  // Mutation: hand the map every block, however wide the view.
  it("draws only the blocks near the view, and none in a wide one", () => {
    const blocks = lidarBlockAreas(parseLidarIndex(JSON.parse(body))!);
    const [west, south, east, north] = blocks[0]!.coverage;
    const inside = {
      west: west + 0.01,
      south: south + 0.01,
      east: west + 0.02,
      north: south + 0.02,
    };
    const near = blocksInWindow(blocks, lidarWindow(inside));
    expect(near.length).toBeGreaterThan(0);
    expect(lidarWindow({ ...inside, east: west + 0.03 })).toBe(
      lidarWindow(inside),
    );
    // The next block is mounted before the view reaches it.
    const beside = { ...inside, west: west - 0.03, east: west - 0.02 };
    expect(blocksInWindow(blocks, lidarWindow(beside))).toContainEqual(
      blocks[0],
    );
    expect(
      blocksInWindow(
        blocks,
        lidarWindow({ west: 140, south: -40, east: 141, north: -39 }),
      ),
    ).toEqual([]);
    expect(lidarWindow({ west, south, east: east + 1, north })).toBeNull();
    expect(lidarWindow(null)).toBeNull();
  });
});
