import { PLACE_POINTS_MIN_ZOOM } from "@logjam/shared";
import type * as maplibregl from "maplibre-gl";
import { describe, expect, it } from "vitest";

import {
  addPlacePointDots,
  addPlacePointLabels,
  PLACE_POINT_LAYERS,
  placePointFeatures,
  pressedPoint,
} from "./placePointLayers";

describe("the places' points on the map", () => {
  // Mutation: drop the minzoom from every place's layers, or give the open
  // place's one.
  it("holds every place's points to one zoom and the open place's to none", () => {
    const added: maplibregl.LayerSpecification[] = [];
    const map = {
      addSource: () => {},
      addLayer: (layer: maplibregl.LayerSpecification) => added.push(layer),
    } as unknown as maplibregl.Map;
    addPlacePointDots(map);
    addPlacePointLabels(map);
    expect(added.map((l) => l.id).sort()).toEqual(
      [...PLACE_POINT_LAYERS].sort(),
    );
    for (const layer of added)
      expect(layer.minzoom).toBe(
        layer.id.startsWith("open-") ? undefined : PLACE_POINTS_MIN_ZOOM,
      );
  });

  // Mutation: take the point's id for the place's.
  it("stamps each point with its place", () => {
    const features = placePointFeatures(
      [
        {
          id: "place",
          placeTypeId: "type",
          points: [{ id: "a", name: "Exit", latitude: -33, longitude: 150 }],
        },
        { id: "none", placeTypeId: "type" },
      ],
      new Map([["type", "#123456"]]),
      new Set(),
    );
    expect(features.features).toHaveLength(1);
    expect(features.features[0]).toMatchObject({
      geometry: { coordinates: [150, -33] },
      properties: { placeId: "place", pointId: "a", color: "#123456" },
    });
  });

  // Mutation: stop asking for a drawn pin first, and a press on a pin over its
  // own point opens the point.
  it("leaves a press on a drawn pin to the pin", () => {
    const feature = { properties: { placeId: "p", pointId: "q" } };
    const map = (pin: boolean) => ({
      getLayer: () => ({}),
      queryRenderedFeatures: (
        _: [number, number],
        { layers }: { layers: string[] },
      ) =>
        layers.includes("place-circles") ? (pin ? [feature] : []) : [feature],
    });
    expect(pressedPoint(map(true), [0, 0])).toBeNull();
    expect(pressedPoint(map(false), [0, 0])).toEqual({
      placeId: "p",
      pointId: "q",
    });
  });
});
