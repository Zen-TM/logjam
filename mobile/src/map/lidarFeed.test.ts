import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lidarBlockAreas, parseLidarIndex } from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  blocksInWindow,
  lidarBlocks,
  lidarWindow,
  refreshLidarBlocks,
  resetLidarFeed,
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
  serve.mockClear();
  vi.stubGlobal("fetch", serve);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the LiDAR block feed", () => {
  // Mutation: add a header or a query to the request, or log the URL.
  it("asks for the one public file with nothing else sent, at most hourly", async () => {
    const first = await lidarBlocks();
    expect(first).toHaveLength(3);
    expect(serve.mock.calls[0]![0]).toBe(
      "https://cdn.test/master/lidar/v1/index.json",
    );
    expect(Object.keys(serve.mock.calls[0]![1])).toEqual(["signal"]);
    expect(await refreshLidarBlocks({ retry: true })).toBe(first);
    expect(serve).toHaveBeenCalledTimes(1);
  });

  // Mutation: replace the held list with nothing on a bad or missing file.
  it("keeps the last good blocks, and has none where there never were any", async () => {
    serve.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await lidarBlocks()).toEqual([]);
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
