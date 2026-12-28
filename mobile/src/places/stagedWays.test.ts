import { describe, expect, it } from "vitest";
import { keptStagedWays } from "./stagedWays";

describe("keptStagedWays", () => {
  const route: { routeId?: string } = { routeId: "r1" };
  const other = { routeId: "r2" };
  const file: { routeId?: string } = {};

  // Mutation: keep only the new way on a place (a picked route is silently
  // dropped), or keep a file beside the next way.
  it("keeps a place's routes and drops its file", () => {
    expect(keptStagedWays([route, file], other, false)).toEqual([route]);
    expect(keptStagedWays([route], {}, false)).toEqual([route]);
    expect(keptStagedWays([route, other], { ...route }, false)).toEqual([
      other,
    ]);
  });

  it("keeps everything on a trip", () => {
    expect(keptStagedWays([route, file], other, true)).toEqual([route, file]);
  });
});
