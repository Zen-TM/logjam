import { useEffect, useState } from "react";
import {
  heightDetail,
  terrainPointFacts,
  terrainPointZoom,
  type CarrierId,
  type MapPointCoord,
  type SharpenedArea,
  type TerrainPointFacts,
} from "@logjam/shared";
import { masterBase } from "../../masterBase";

const NO_AREAS: readonly SharpenedArea[] = [];
const NONE: TerrainPointFacts = { land: null, fire: null, coverage: null };

/**
 * What Land tenure, Fire history and Coverage say at the point, whichever
 * overlays are drawn: each is read from its own archive at the point
 * (`terrainPointFacts` in `shared/`, a byte range of our own map host, like the
 * map's tiles), not from a mounted layer. `storedCarrier` is the user's pick,
 * which counts where the region holding the point lists it. A figure that
 * cannot be had reads as null, never shown or logged as a failure: the point
 * panel's rows are extras. Answers belong to the point and carrier they were
 * read for, so a changed carrier shows no old coverage while the new one loads.
 */
export function useTerrainPointFacts(
  point: MapPointCoord,
  storedCarrier: CarrierId | null,
): TerrainPointFacts {
  const { latitude, longitude } = point;
  const key = `${latitude},${longitude},${storedCarrier ?? ""}`;
  const [read, setRead] = useState({ key, facts: NONE });
  useEffect(() => {
    let live = true;
    const found = terrainPointFacts(
      [longitude, latitude],
      storedCarrier,
      (_layer, archive) => ({
        archive: `${masterBase()}/${archive.archivePath}`,
        zoom: terrainPointZoom(archive),
      }),
    );
    for (const row of ["land", "fire", "coverage"] as const)
      void found[row]
        .then((value) => {
          if (live)
            setRead((was) => ({
              key,
              facts: { ...(was.key === key ? was.facts : NONE), [row]: value },
            }));
        })
        .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [latitude, longitude, storedCarrier, key]);
  return read.key === key ? read.facts : NONE;
}

/**
 * The Detail row under the height (`heightDetail` in `shared/`), for the
 * source that answered it; null `sourceId` while there is none.
 */
export function useHeightDetail(
  point: MapPointCoord,
  sourceId: string | null,
  areas: readonly SharpenedArea[] = NO_AREAS,
): { value: string | null; pending: boolean } {
  const { latitude, longitude } = point;
  const key = `${latitude},${longitude},${sourceId}`;
  const [read, setRead] = useState<{ key: string; value: string | null }>();
  useEffect(() => {
    if (!sourceId) return;
    let live = true;
    void heightDetail(sourceId, areas, (path) => `${masterBase()}/${path}`, [
      longitude,
      latitude,
    ])
      .catch(() => null)
      .then((value) => {
        if (live) setRead({ key, value });
      });
    return () => {
      live = false;
    };
  }, [latitude, longitude, sourceId, areas, key]);
  const settled = read?.key === key;
  return {
    value: settled ? read.value : null,
    pending: sourceId !== null && !settled,
  };
}
