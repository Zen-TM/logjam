import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { type LidarBlock, t } from "@logjam/shared";

import {
  heldLidarBlocks,
  lidarIndexState,
  refreshLidarBlocks,
} from "./lidarFeed";

/** The public LiDAR blocks, read while online: when the map opens, when the
 *  signal returns and when the app returns to the front (lidarFeed.ts
 *  throttles the reads). No timer (ADR 0013). */
export function useLidarBlocks(online: boolean): readonly LidarBlock[] {
  const [blocks, setBlocks] = useState(heldLidarBlocks);
  useEffect(() => {
    if (!online) return;
    let live = true;
    const load = () =>
      void refreshLidarBlocks({ retry: true }).then(
        (next) => live && setBlocks(next),
      );
    load();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") load();
    });
    return () => {
      live = false;
      app.remove();
    };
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
  const [state, setState] = useState(lidarIndexState);
  const refetch = useCallback(() => {
    setState((now) => (now === "ready" ? now : "loading"));
    void refreshLidarBlocks({ retry: true }).then(() =>
      setState(lidarIndexState()),
    );
  }, []);
  useEffect(() => {
    if (!online) return;
    let live = true;
    void refreshLidarBlocks({ retry: true }).then(
      () => live && setState(lidarIndexState()),
    );
    return () => {
      live = false;
    };
  }, [online]);
  return {
    data: state === "ready" ? heldLidarBlocks() : null,
    loading: state === "loading",
    error:
      state === "failed" ? t`Couldn't check for more detailed heights.` : null,
    refetch,
  };
}
