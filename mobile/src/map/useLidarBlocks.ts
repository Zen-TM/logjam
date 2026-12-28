import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { LidarBlock } from "@logjam/shared";

import { heldLidarBlocks, refreshLidarBlocks } from "./lidarFeed";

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
