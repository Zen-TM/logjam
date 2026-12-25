import { useCallback, useEffect, useRef, useState } from "react";

import {
  weatherFields,
  weatherShownField,
  type WeatherField,
} from "./weatherLayersUtils";

/** A frame drawn this soon after a field mounts may be from before it did. */
const MOUNT_MS = 100;
/** Held this long, the last step gives way to `wanted` however much of it is
 *  in: the bar already names it. */
const GIVE_UP_MS = 5000;

/**
 * Which weather field the map shows while steps change. A step is a new source
 * (`weatherSource`), blank until its tiles are in, so `wanted` and `next`
 * mount unseen and the last step stays until `wanted` has loaded.
 *
 * MapLibre says so only for the whole map: a frame drawn "fully" has every
 * source's tiles. `onFrame` takes both kinds of frame, and is undefined while
 * nothing is loading, so a settled map calls nothing.
 */
export function useWeatherSwap(
  wanted: WeatherField | null,
  next: WeatherField | null,
) {
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState(wanted);
  const shown = weatherShownField(last, wanted, loaded);
  if (shown !== last) setLast(shown);

  const fields = weatherFields(shown, wanted, next);
  const keys = fields.map((f) => f.source.key).join("|");
  // An unmounted field has to load again when Play loops back to it.
  const stillLoaded = fields
    .map((f) => f.source.key)
    .filter((key) => loaded.has(key));
  if (stillLoaded.length < loaded.size) setLoaded(new Set(stillLoaded));
  // The mounted fields a full frame speaks for: up for `MOUNT_MS`.
  const up = useRef<readonly string[]>([]);
  const full = useRef(false);

  const markUp = useCallback(
    () =>
      setLoaded((prev) =>
        up.current.every((key) => prev.has(key))
          ? prev
          : new Set([...prev, ...up.current]),
      ),
    [],
  );

  useEffect(() => {
    const mounted = keys ? keys.split("|") : [];
    up.current = up.current.filter((key) => mounted.includes(key));
    full.current = false;
    if (!mounted.length) return;
    const early = setTimeout(() => {
      up.current = mounted;
      // Loaded already, and no other frame may follow.
      if (full.current) markUp();
    }, MOUNT_MS);
    return () => clearTimeout(early);
  }, [keys, markUp]);

  // One clock for the whole hold, so steps pressed in a row don't restart it.
  // Only `wanted` gives up waiting: `next` still has to load before its turn.
  const wantedKey = wanted?.source.key;
  const latestWanted = useRef(wantedKey);
  useEffect(() => {
    latestWanted.current = wantedKey;
  }, [wantedKey]);
  const holding = shown?.source.key !== wantedKey;
  useEffect(() => {
    if (!holding) return;
    const late = setTimeout(() => {
      const key = latestWanted.current;
      if (key) setLoaded((prev) => new Set([...prev, key]));
    }, GIVE_UP_MS);
    return () => clearTimeout(late);
  }, [holding]);

  const onFrame = useCallback(
    (fully: boolean) => {
      full.current = fully;
      if (fully) markUp();
    },
    [markUp],
  );
  const loading = fields.some((f) => !loaded.has(f.source.key));
  return { shown, fields, onFrame: loading ? onFrame : undefined };
}
