import { useEffect, useState } from "react";
import {
  coverageAtPoint,
  fireAtPoint,
  landAtPoint,
  layerIn,
  regionAt,
  terrainPointZoom,
  type CarrierId,
  type MapPointCoord,
} from "@logjam/shared";

export type TerrainPointFacts = {
  land: string | null;
  fire: string | null;
  coverage: string | null;
};

/**
 * What Land tenure, Fire history and Coverage say at the point, whichever
 * overlays are drawn: each is read from its own archive at the point
 * (`terrainPoint.ts`, a byte range of our own origin, like the map's tiles),
 * not from a mounted layer. The region is the one holding the point. A layer
 * the region lacks, a carrier not yet picked, an archive that cannot be read
 * or a point it has nothing at all read as null, and a failure is neither shown
 * nor logged: the point panel's rows are extras.
 */
export function useTerrainPointFacts(
  point: MapPointCoord,
  carrier: CarrierId | null,
): TerrainPointFacts {
  const [facts, setFacts] = useState<TerrainPointFacts>({
    land: null,
    fire: null,
    coverage: null,
  });
  const { latitude, longitude } = point;
  useEffect(() => {
    let live = true;
    const at: [number, number] = [longitude, latitude];
    const region = regionAt(longitude, latitude);
    const url = (archivePath: string) =>
      `${window.location.origin}/${archivePath}`;
    const land = layerIn(region, "land");
    const fire = layerIn(region, "fire");
    const coverage = layerIn(region, "coverage");
    const keep =
      <K extends keyof TerrainPointFacts>(key: K) =>
      (value: string | null) => {
        if (live) setFacts((was) => ({ ...was, [key]: value }));
      };
    if (land)
      void landAtPoint(
        land,
        url(land.archivePath),
        terrainPointZoom(land),
        at,
      ).then(keep("land"));
    if (fire)
      void fireAtPoint(
        fire,
        url(fire.archivePath),
        terrainPointZoom(fire),
        at,
      ).then(keep("fire"));
    if (coverage && carrier)
      void coverageAtPoint(
        coverage,
        carrier,
        url(coverage.archivePath),
        terrainPointZoom(coverage),
        at,
      ).then(keep("coverage"));
    return () => {
      live = false;
    };
  }, [latitude, longitude, carrier]);
  return facts;
}
