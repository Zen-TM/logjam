// Registry-backed artifact list for the map resolver + downloads UI.
// Refreshes on registry mutations via onRegistryChanged.
import { useEffect, useState } from "react";

import type { MapArtifact } from "../map/sourceResolver";
import { ensureNswStore, interimNswStore, sweepNswStores } from "./nswStore";
import { listArtifacts, onRegistryChanged } from "./registryDb";

export type MapArtifactsState = {
  artifacts: MapArtifact[];
  /** What the offline NSW vector map is drawn from (`ensureNswStore`). */
  nswStore: string | null;
  /** What its merged copy takes on disk, for Saved's total. */
  nswCopyBytes: number;
  /**
   * True once the first registry read has completed. Lets AppLockGate tell a
   * cold start with existing artifacts (rows arrive WITH the first load →
   * lock) apart from the first artifact landing mid-session (load completed
   * empty earlier → arm for the next background, don't slam the gate now).
   */
  loaded: boolean;
};

// Long enough for every map to have taken the new path up.
const SWEEP_DELAY_MS = 5000;

/**
 * Reads the registry into `publish`: the artifacts at once, the NSW file when
 * it is built (a merge copy can take seconds, and every saved map and the app
 * lock read this). A refresh overtaken by a newer one publishes nothing.
 * Guard: `useMapArtifacts.test.ts`.
 */
export function artifactsRefresher(
  publish: (next: (s: MapArtifactsState) => MapArtifactsState) => void,
): () => Promise<void> {
  let latest = 0;
  return async () => {
    const mine = ++latest;
    const rows = await listArtifacts();
    if (mine !== latest) return;
    publish((s) => ({
      ...s,
      artifacts: rows,
      nswStore: interimNswStore(s.nswStore, rows),
      loaded: true,
    }));
    const store = await ensureNswStore(rows);
    if (mine !== latest) return;
    publish((s) => ({
      ...s,
      nswStore: store.path,
      nswCopyBytes: store.copyBytes,
    }));
    setTimeout(
      () => void sweepNswStores().catch(console.error),
      SWEEP_DELAY_MS,
    );
  };
}

export function useMapArtifacts(): MapArtifactsState {
  const [state, setState] = useState<MapArtifactsState>({
    artifacts: [],
    nswStore: null,
    nswCopyBytes: 0,
    loaded: false,
  });
  useEffect(() => {
    let mounted = true;
    const read = artifactsRefresher((next) => {
      if (mounted) setState(next);
    });
    // Best-effort: an unreadable registry renders as "no offline data"
    // (loaded stays false — never treated as a confirmed-empty session);
    // the downloads screen surfaces persistent failures.
    const refresh = () => void read().catch(console.error);
    refresh();
    const unsubscribe = onRegistryChanged(refresh);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);
  return state;
}
