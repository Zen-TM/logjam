import { describe, expect, it } from "vitest";

import { MAX_PLACE_POINTS, type PlacePoint } from "../placePoints.js";
import {
  appendPoints,
  movePoint,
  placePointVerbs,
  withoutPoints,
  withPoint,
} from "./placePoints.js";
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
