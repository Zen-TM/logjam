import { describe, expect, it } from "vitest";

import { wrapPages } from "./wrapPages";

describe("wrapPages", () => {
  // Red when the viewer opens on the first or last copy, where a step past the
  // end has nowhere to go: set `startPage` to `startIndex`.
  it.each([
    [2, 0],
    [2, 1],
    [3, 2],
    [150, 149],
  ])("%i items opened at %i wrap both ways", (count, startIndex) => {
    const { pageCount, startPage } = wrapPages(count, startIndex);
    expect(startPage % count).toBe(startIndex);
    expect(startPage).toBeGreaterThanOrEqual(100);
    expect(pageCount - 1 - startPage).toBeGreaterThanOrEqual(100);
    expect(pageCount % count).toBe(0);
  });

  // Red when a lone photo can be swiped to itself: drop the `count < 2` line.
  it("one item is one page", () => {
    expect(wrapPages(1, 0)).toEqual({ pageCount: 1, startPage: 0 });
  });
});
