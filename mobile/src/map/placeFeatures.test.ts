import { describe, expect, it } from "vitest";

import {
  OWNED_PLACE_COLOR,
  toPlaceFeatureCollection,
  toPointFeatures,
} from "./placeFeatures";

const places = ["a", "b"].map((id) => ({
  id,
  name: id,
  latitude: -33.7,
  longitude: 150.3,
}));
const visitedOf = (fc: ReturnType<typeof toPlaceFeatureCollection>) =>
  fc.features.map((f) => f.properties.visited);

describe("toPlaceFeatureCollection visited stamp", () => {
  // Mutation: stamp every feature true (or none), and the visited badge
  // draws on the wrong places.
  it("is true only for ids in the set", () => {
    expect(
      visitedOf(toPlaceFeatureCollection(places, {}, new Set(["a"]))),
    ).toEqual([true, false]);
  });

  it("is false for all when no set is given", () => {
    expect(visitedOf(toPlaceFeatureCollection(places))).toEqual([false, false]);
  });
});

describe("toPointFeatures", () => {
  const point = {
    id: "p",
    name: "Abseil 1",
    latitude: -33.5,
    longitude: 150.4,
  };
  const pins = toPlaceFeatureCollection(
    [{ id: "a", name: "A", latitude: -33.5, longitude: 150.4 }],
    {},
  );

  // Mutation: build the points from `places` without looking at the pins, and a
  // hidden or filtered-out place keeps its points on the map.
  it("draws only the points of places that have a pin, in the pin's ink", () => {
    const places = [
      { id: "a", points: [point] },
      { id: "hidden", points: [point] },
    ];
    expect(
      toPointFeatures([pins], places).features.map((f) => f.properties),
    ).toEqual([
      expect.objectContaining({
        placeId: "a",
        id: "p",
        name: "Abseil 1",
        color: OWNED_PLACE_COLOR,
      }),
    ]);
    expect(toPointFeatures([], places).features).toEqual([]);
  });
});
