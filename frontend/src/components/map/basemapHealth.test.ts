// @vitest-environment jsdom
import { BASEMAP_FAIL_AFTER, NSW_STYLE } from "@logjam/shared";
import { describe, expect, it, vi } from "vitest";

import { baseTileFailed, baseTileLoaded } from "./basemapHealth";

describe("a basemap's health from its sources' events", () => {
  // Mutation: match a source id against the basemaps' ids alone, and NSW's
  // z16 source's failures are printed, never counted and never cleared.
  it("counts every source of the NSW map as that basemap", () => {
    const sources = Object.keys(NSW_STYLE.sources);
    expect(sources.length).toBeGreaterThanOrEqual(2);
    for (const source of sources) {
      const fails = {};
      const onHealth = vi.fn();
      for (let i = 0; i < BASEMAP_FAIL_AFTER; i++)
        expect(baseTileFailed(fails, source, { status: 503 }, onHealth)).toBe(
          true,
        );
      expect(onHealth).toHaveBeenLastCalledWith(NSW_STYLE.sourceId, true);
      baseTileLoaded(fails, source, onHealth);
      expect(onHealth).toHaveBeenLastCalledWith(NSW_STYLE.sourceId, false);
    }
    expect(baseTileFailed({}, "topo-src-x", { status: 503 }, vi.fn())).toBe(
      false,
    );
  });
});
