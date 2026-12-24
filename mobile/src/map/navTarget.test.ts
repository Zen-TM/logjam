import { expect, it } from "vitest";

import { liveNavTarget, MAP_POINT_ID } from "./navTarget";

// Mutation: return `target` whatever `places` holds, and a place whose share
// ended keeps its name and position on the map.
it("stops navigating to a place the account no longer has", () => {
  const place = { id: "p1" };
  expect(liveNavTarget(place, [{ id: "p1" }])).toBe(place);
  expect(liveNavTarget(place, [{ id: "p2" }])).toBeNull();
  expect(liveNavTarget(place, undefined)).toBe(place);
  const point = { id: `${MAP_POINT_ID}1` };
  expect(liveNavTarget(point, [])).toBe(point);
});
