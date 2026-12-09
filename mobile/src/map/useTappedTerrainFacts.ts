import { useCallback, useRef, useState } from "react";
import {
  terrainPointFacts,
  type CarrierId,
  type TerrainPointFacts,
} from "@logjam/shared";

import type { MapArtifact } from "./sourceResolver";
import { terrainPointSources } from "./terrainPointFacts";

const NONE: TerrainPointFacts = { land: null, fire: null, coverage: null };

/**
 * The Land tenure, Fire history and Coverage figures of the point the sheet is
 * open on, and `ask` to read them for a new one (shared `terrainPointFacts`).
 * The figures clear at once, each arrives on its own, and an answer for a
 * point the sheet has since left is dropped. Never a failure to show: the
 * sheet just has no such figure. `storedCarrier` is the user's pick, read
 * against the region holding the point.
 */
export function useTappedTerrainFacts(
  artifacts: readonly MapArtifact[],
  storedCarrier: CarrierId | null,
  allowNetwork: boolean,
): [TerrainPointFacts, (at: [number, number]) => void] {
  const [facts, setFacts] = useState(NONE);
  /** The read a later tap's answer alone may settle. */
  const asked = useRef<object | null>(null);
  const ask = useCallback(
    (at: [number, number]) => {
      const read = {};
      asked.current = read;
      setFacts(NONE);
      const found = terrainPointFacts(
        at,
        storedCarrier,
        terrainPointSources(at, artifacts, allowNetwork),
      );
      for (const row of ["land", "fire", "coverage"] as const)
        found[row]
          .then((value) => {
            if (asked.current === read)
              setFacts((was) => ({ ...was, [row]: value }));
          })
          .catch(() => undefined);
    },
    [artifacts, storedCarrier, allowNetwork],
  );
  return [facts, ask];
}
