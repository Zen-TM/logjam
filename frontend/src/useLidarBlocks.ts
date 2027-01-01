// The public LiDAR blocks Logjam Web draws, from the one public index
// (`parseLidarIndex`, shared/src/lidarBlocks.ts). Read once signed in, and
// again when the tab is returned to an hour or more later. A failed or
// unreadable read keeps the last good index, else there are no blocks.
//
// PRIVACY: a plain request for one file, the same for everyone: no header, no
// query, nothing logged. Guard: useLidarBlocks.test.ts.
import {
  LIDAR_INDEX_PATH,
  type LidarBlock,
  type LidarIndex,
  lidarBlockAreas,
  parseLidarIndex,
  type SharpenedOverlay,
} from "@logjam/shared";
import { useEffect, useMemo, useState } from "react";
import { masterBase } from "./masterBase";

/** A block with its archives' URLs, as the tile router and a print read one. */
export type LidarOverlay = LidarBlock & SharpenedOverlay;

const REFETCH_AFTER_MS = 60 * 60 * 1000;
const NONE: LidarOverlay[] = [];

export function useLidarBlocks(enabled: boolean) {
  const [index, setIndex] = useState<LidarIndex | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let readAt = 0;
    const read = () => {
      readAt = Date.now();
      fetch(`${masterBase()}/${LIDAR_INDEX_PATH}`, {
        credentials: "omit",
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((raw) => {
          const next = parseLidarIndex(raw);
          // The same build keeps the same object, so nothing is rebuilt.
          if (next && !controller.signal.aborted)
            setIndex((last) => (last?.built === next.built ? last : next));
        })
        // No index is an ordinary answer: the map draws without blocks.
        .catch(() => {});
    };
    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - readAt >= REFETCH_AFTER_MS
      )
        read();
    };
    read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  const blocks = useMemo(() => {
    if (!index) return NONE;
    const url = (path: string) => `${masterBase()}/${path}`;
    return lidarBlockAreas(index).map((block) => ({
      ...block,
      heightsUrl: url(block.paths.heights),
      slopeUrl: url(block.paths.slope),
      contoursUrl: block.paths.contours && url(block.paths.contours),
    }));
  }, [index]);

  return { blocks, built: index?.built ?? null };
}
