import { describe, expect, it } from "vitest";

import { MAX_PLACE_POINTS, type PlacePoint } from "../placePoints.js";
import {
  appendPoints,
  movePoint,
  placePointVerbs,
  withoutPoints,
  withPoint,
  FOCUS_RING,
  focusedPoints,
  focusRingRadius,
  PLACE_POINT_RADIUS,
  pointStyle,
} from "./placePoints.js";
import { pinHaloRadius } from "../mapPin.js";
import { IMPORT_PREVIEW } from "./ways.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const point = (n: number): PlacePoint => ({
  id: id(n),
  name: `Abseil ${n}`,
  latitude: -33.6,
  longitude: 150.3,
});
const names = (list: PlacePoint[]) =>
  list.map((p) => p.name.slice(-1)).join("");
const list = [point(1), point(2), point(3)];

describe("the points list's edits", () => {
  // Mutation: append an edited point instead of replacing it in place.
  it("replaces, inserts, removes and moves", () => {
    expect(names(withPoint(list, { ...point(2), name: "Exit 9" }))).toBe("193");
    expect(names(withPoint(list, point(4)))).toBe("1234");
    expect(names(withPoint(list, point(4), 1))).toBe("1423");
    expect(names(withoutPoints(list, [id(2)]))).toBe("13");
    expect(names(movePoint(list, id(2), -1))).toBe("213");
    expect(names(movePoint(list, id(2), 1))).toBe("132");
    expect(names(movePoint(list, id(1), -1))).toBe("123");
  });

  // Mutation: check the cap on the file's points alone.
  it("appends a file's points after the place's, refused over the cap", () => {
    let next = 10;
    const planned = [{ name: "A", latitude: 1, longitude: 2 }];
    const result = appendPoints(list, planned, () => id(next++));
    expect(result).toMatchObject({ added: [id(10)] });
    expect("points" in result && result.points).toHaveLength(4);
    const full = Array.from({ length: MAX_PLACE_POINTS }, (_, i) => point(i));
    expect(appendPoints(full, planned, () => id(99))).toHaveProperty("error");
  });

  // Mutation: give a sharee the verbs, or offer Move up on the first.
  it("offers verbs to the owner alone, and no move past an end", () => {
    const ids = (owned: boolean, index: number) =>
      placePointVerbs(owned, index, 3).map((verb) => verb.id);
    expect(ids(false, 1)).toEqual([]);
    expect(ids(true, 0)).toEqual(["edit", "moveDown", "delete"]);
    expect(ids(true, 2)).toEqual(["edit", "moveUp", "delete"]);
  });

  // Mutation: leave the points out of the Import button.
  it("counts points on the Import button", () => {
    expect(IMPORT_PREVIEW.button(1, 0, 2)).toBe("Import 1 Way and 2 points");
    expect(IMPORT_PREVIEW.button(0, 0, 1)).toBe("Import 1 point");
    expect(IMPORT_PREVIEW.button(0, 0, 0)).toBe("Done");
  });
});

describe("focus", () => {
  const drawn = {
    features: [{ properties: { placeId: "a" } }, { properties: null }],
  };
  const opacity = ["case", ["get", "muted"], 0.4, 1];

  // Mutation: return `focus` whatever the map holds, and a focused place with
  // no drawn points fades everyone else's.
  it("stands out only a focused place whose points are drawn", () => {
    expect(focusedPoints("a", drawn)).toBe("a");
    expect(focusedPoints("b", drawn)).toBeNull();
    expect(focusedPoints(null, drawn)).toBeNull();
  });

  // Mutation: quieten, rename or re-order anything with nothing in focus.
  it("draws every point as ever with nothing in focus", () => {
    expect(pointStyle(null, opacity)).toEqual({
      radius: PLACE_POINT_RADIUS,
      haloRadius: pinHaloRadius(PLACE_POINT_RADIUS),
      opacity,
      sortKey: 1,
      label: ["get", "name"],
    });
  });

  // Mutation: give another place's points a name, the full size or the upper
  // hand, or lose the plan's dimming under the quiet.
  it("shrinks, fades, unnames and lowers the other places' points", () => {
    const style = pointStyle("a", opacity);
    const other = (value: unknown) => (value as unknown[]).at(-1);
    const own = (value: unknown) => (value as unknown[]).at(-2);
    expect(other(style.radius)).toBeLessThan(own(style.radius) as number);
    expect(other(style.label)).toBe("");
    expect(other(style.sortKey)).toBeLessThan(own(style.sortKey) as number);
    const [times, dim, quiet] = style.opacity as unknown[];
    expect([times, dim]).toEqual(["*", opacity]);
    expect(other(quiet)).toBeLessThan(1);
  });

  // Mutation: draw the ring on the pin's own outline.
  it("holds the ring clear of the pin, its line inside its edge", () => {
    const { edge, line } = focusRingRadius(10);
    expect(edge).toBeGreaterThan(pinHaloRadius(10));
    expect(line + FOCUS_RING.width).toBeLessThan(
      edge + FOCUS_RING.width + 2 * FOCUS_RING.edge,
    );
  });
});
