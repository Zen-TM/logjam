import { readFileSync } from "node:fs";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useLidarBlocks } from "./useLidarBlocks";

const index = JSON.parse(
  readFileSync("../shared/src/__fixtures__/lidar-index.json", "utf8"),
) as { built: string; blocks: unknown[] };

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const fetched = vi.fn<typeof fetch>();
const later = (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  fetched.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Mutation: fetch with `headers`, or drop `enabled` from the effect, and the
// request checks turn red.
it("reads nothing until enabled, then one plain request for the index", async () => {
  fetched.mockImplementation(() => answer(index));
  const hook = renderHook(({ on }) => useLidarBlocks(on), {
    initialProps: { on: false },
  });
  expect(fetched).not.toHaveBeenCalled();
  expect(hook.result.current).toEqual({ blocks: [], built: null });

  hook.rerender({ on: true });
  await waitFor(() => expect(hook.result.current.built).toBe(index.built));
  expect(fetched).toHaveBeenCalledTimes(1);
  const [url, init] = fetched.mock.calls[0]!;
  expect(url).toBe(`${window.location.origin}/master/lidar/v1/index.json`);
  expect(init).toEqual({ credentials: "omit", signal: expect.anything() });
  const [block] = hook.result.current.blocks;
  expect(block!.heightsUrl).toBe(
    `${window.location.origin}/${block!.paths.heights}`,
  );
  expect(hook.result.current.blocks).toHaveLength(index.blocks.length);
});

// Mutation: set the index from any answer (drop `next &&`), and the blocks
// vanish on the failed reads.
it("reads again after an hour away, keeping the last good index", async () => {
  fetched.mockImplementation(() => answer(index));
  const hook = renderHook(() => useLidarBlocks(true));
  await waitFor(() => expect(hook.result.current.built).toBe(index.built));
  const first = hook.result.current.blocks;

  later(59 * 60 * 1000);
  expect(fetched).toHaveBeenCalledTimes(1);

  for (const failure of [
    () => answer("not found", 404),
    () => answer({ v: 2 }),
    () => Promise.reject(new TypeError("offline")),
  ]) {
    fetched.mockImplementation(failure);
    await act(async () => later(60 * 60 * 1000));
    expect(hook.result.current.blocks).toBe(first);
  }
  expect(fetched).toHaveBeenCalledTimes(4);

  fetched.mockImplementation(() =>
    answer({ ...index, built: "2027-01-01T00:00:00Z", blocks: [] }),
  );
  await act(async () => later(60 * 60 * 1000));
  await waitFor(() => expect(hook.result.current.blocks).toEqual([]));
});

it("has no blocks where there is no index", async () => {
  fetched.mockImplementation(() => answer("not found", 404));
  const hook = renderHook(() => useLidarBlocks(true));
  await act(async () => {});
  expect(fetched).toHaveBeenCalled();
  expect(hook.result.current).toEqual({ blocks: [], built: null });
});
