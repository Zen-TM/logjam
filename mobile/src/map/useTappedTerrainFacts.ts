import { useCallback, useRef, useState } from "react";
import { coverageCarrierHere, regionAt, type CarrierId } from "@logjam/shared";

import type { MapArtifact } from "./sourceResolver";
import { terrainPointFacts, type TerrainPointFacts } from "./terrainPointFacts";

const NONE: TerrainPointFacts = { land: null, fire: null, coverage: null };

/**
 * The Land tenure, Fire history and Coverage figures of the point the sheet is
 * open on, and `ask` to read them for a new one (`terrainPointFacts`). The
 * figures clear at once, and an answer for a point the sheet has since left is
 * dropped. Never a failure to show: the sheet just has no such figures.
 * `storedCarrier` is the user's pick, read against the region holding the point.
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
      terrainPointFacts(
        at,
        coverageCarrierHere(regionAt(at[0], at[1]), storedCarrier),
        artifacts,
        allowNetwork,
      )
        .then((found) => {
          if (asked.current === read) setFacts(found);
        })
        .catch(() => undefined);
    },
    [artifacts, storedCarrier, allowNetwork],
  );
  return [facts, ask];
}
