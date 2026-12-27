// Registry-backed artifact list for the map resolver + downloads UI.
// Refreshes on registry mutations via onRegistryChanged.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { MapArtifact } from "../map/sourceResolver";
import {
  nswDrawnArtifacts,
  nswStoreNow,
  onNswStore,
  requestNswStore,
  type NswStore,
} from "./nswStore";
import { listArtifacts, onRegistryChanged } from "./registryDb";

export type MapArtifactsState = {
  artifacts: MapArtifact[];
  /** What the offline NSW vector map is drawn from (nswStore.ts). */
  nswStore: NswStore;
  /** `artifacts` less the NSW saves that file does not hold: what a map may
   *  call saved. */
  drawnArtifacts: MapArtifact[];
  /**
   * True once the first registry read has completed. Lets AppLockGate tell a
   * cold start with existing artifacts (rows arrive WITH the first load →
   * lock) apart from the first artifact landing mid-session (load completed
   * empty earlier → arm for the next background, don't slam the gate now).
   */
  loaded: boolean;
};

export function useMapArtifacts(): MapArtifactsState {
  const [state, setState] = useState<{
    artifacts: MapArtifact[];
    loaded: boolean;
  }>({ artifacts: [], loaded: false });
  const nswStore = useSyncExternalStore(onNswStore, nswStoreNow);
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      listArtifacts()
        .then((artifacts) => {
          if (!mounted) return;
          setState({ artifacts, loaded: true });
          // Not awaited: a merge copy can take seconds.
          void requestNswStore(artifacts);
        })
        // Best-effort: an unreadable registry renders as "no offline data"
        // (loaded stays false — never treated as a confirmed-empty session);
        // the downloads screen surfaces persistent failures.
        .catch(console.error);
    };
    refresh();
    const unsubscribe = onRegistryChanged(refresh);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);
  const drawnArtifacts = useMemo(
    () => nswDrawnArtifacts(state.artifacts, nswStore.ids),
    [state.artifacts, nswStore.ids],
  );
  return { ...state, nswStore, drawnArtifacts };
}
