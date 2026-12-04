import { NSW_REGION } from "@logjam/shared";
import { describe, expect, it } from "vitest";

import type { MapArtifact } from "./sourceResolver";
import { terrainPointSource } from "./terrainPointSource";

const land = NSW_REGION.terrain.land;
// Made up: a point in the Blue Mountains, and a saved box round it.
const AT: [number, number] = [150.3, -33.7];
const clip = (over: Partial<MapArtifact> = {}): MapArtifact => ({
  id: "clip-1",
  kind: "land-region",
  logicalKey: land.id,
  format: "pmtiles",
  sourceType: "vector",
  path: "/saved/land.pmtiles",
  bbox: [150, -34, 150.6, -33.4],
  minzoom: land.minzoom,
  maxzoom: land.maxzoom,
  sizeBytes: 1,
  downloadedAt: "2026-12-01T00:00:00Z",
  ...over,
});
const cdn = (path: string) => `https://cdn.example/${path}`;
const file = (path: string) => `file://${path}`;
const source = (
  artifacts: MapArtifact[],
  allowNetwork = true,
  at: [number, number] = AT,
) =>
  terrainPointSource(
    artifacts,
    "land-region",
    land,
    at,
    allowNetwork,
    cdn,
    file,
  );

describe("terrainPointSource", () => {
  // Mutation: prefer the CDN over a saved clip, and a point in a saved area
  // asks the network, so the row is missing offline.
  it("reads the saved clip that holds the point, at the zoom it holds", () => {
    expect(source([clip({ maxzoom: land.maxzoom - 1 })], false)).toEqual({
      archive: "file:///saved/land.pmtiles",
      zoom: land.maxzoom - 1,
    });
  });

  // Mutation: drop the box test, and a clip saved elsewhere answers for a point
  // it holds no tile of; drop the kind or key test, and another layer's or
  // archive's clip does.
  it("does not use a clip of another place, layer or archive", () => {
    const far: [number, number] = [151.5, -33.7];
    expect(source([clip()], false, far)).toBeNull();
    expect(source([clip({ kind: "fire-region" })], false)).toBeNull();
    expect(source([clip({ logicalKey: "somewhere-else" })], false)).toBeNull();
    expect(source([clip({ format: "mbtiles" })], false)).toBeNull();
    expect(source([clip({ bbox: null })], false)).toBeNull();
  });

  // Mutation: reach for the CDN with the network off, and "Simulating offline
  // mode" sends a request; drop the CDN fallback, and a point outside every
  // saved area never gets a row online.
  it("falls back to the CDN only where the network may be used", () => {
    expect(source([])).toEqual({
      archive: `https://cdn.example/${land.archivePath}`,
      zoom: land.maxzoom,
    });
    expect(source([], false)).toBeNull();
  });
});
