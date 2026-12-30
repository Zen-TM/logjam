import { useCallback, useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { type LidarBlock, t } from "@logjam/shared";

import {
  heldLidarBlocks,
  lidarIndexState,
  refreshLidarBlocks,
  subscribeLidar,
} from "./lidarFeed";

/** The public LiDAR blocks, read while online: when the map opens, when the
 *  signal returns and when the app returns to the front (lidarFeed.ts
 *  throttles the reads). No timer (ADR 0013). */
export function useLidarBlocks(online: boolean): readonly LidarBlock[] {
  const blocks = useSyncExternalStore(subscribeLidar, heldLidarBlocks);
  useEffect(() => {
    if (!online) return;
    const load = () => void refreshLidarBlocks({ retry: true });
    load();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") load();
    });
    return () => app.remove();
  }, [online]);
  return blocks;
}

/**
 * The blocks as the save screen waits for them: the shape of the area list, so
 * `areasForSave` reads both. Guests too.
 */
export function useLidarForSave(online: boolean): {
  data: readonly LidarBlock[] | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
} {
  const state = useSyncExternalStore(subscribeLidar, lidarIndexState);
  const blocks = useSyncExternalStore(subscribeLidar, heldLidarBlocks);
  const refetch = useCallback(
    () => void refreshLidarBlocks({ retry: true }),
    [],
  );
  useEffect(() => {
    if (online) refetch();
  }, [online, refetch]);
  return {
    data: state === "ready" ? blocks : null,
    loading: state === "loading",
    error:
      state === "failed" ? t`Couldn't check for more detailed heights.` : null,
    refetch,
  };
}
