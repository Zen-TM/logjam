import { useEffect, useRef, useState } from "react";
import { t, type MediaItem } from "@logjam/shared";
import { messageFromError } from "../../errors/messageFromError";
import { fetchTrackGeoJSON, lineBounds } from "./trackGeo";

/**
 * The one route file drawn on the map, asked for from its trip's or its place's
 * page. It lasts as long as that page is up, or under the Map at phone width,
 * and is held nowhere else.
 */
export function useRouteFileOnMap({
  pageId,
  fit,
  busy,
  onError,
}: {
  /** The trip or place whose page is up or under the Map; null for neither. */
  pageId: string | null;
  fit: (bounds: [number, number, number, number]) => void;
  /** Says the wait on screen; returns what ends it. */
  busy: (message: string) => () => void;
  onError: (message: string) => void;
}) {
  const [drawn, setDrawn] = useState<{
    pageId: string;
    mediaId: string;
    features: GeoJSON.FeatureCollection;
  } | null>(null);
  if (drawn && drawn.pageId !== pageId) setDrawn(null);

  // A download answers late: the last row pressed wins, and only while its
  // page is still the one on screen and its file still on it.
  const asked = useRef<{ pageId: string; mediaId: string } | null>(null);
  // Its busy toast, ended before another opens: a second toast with the same
  // words is dropped, so the wait would go by the first press.
  const endWait = useRef<() => void>(undefined);
  const forget = () => {
    asked.current = null;
    endWait.current?.();
  };
  useEffect(() => forget, [pageId]);

  async function draw(forPage: string, file: MediaItem) {
    forget();
    const mine = { pageId: forPage, mediaId: file.id };
    asked.current = mine;
    const stale = () => mine !== asked.current;
    const done = busy(t`Opening the route…`);
    endWait.current = done;
    try {
      const features = await fetchTrackGeoJSON(
        file.id,
        file.displayUrl,
        file.color,
        {},
      );
      const bounds = lineBounds(features);
      if (!bounds) throw new Error("no line");
      if (stale()) return;
      setDrawn({ pageId: forPage, mediaId: file.id, features });
      fit(bounds);
    } catch (err) {
      // Nothing logged: a parse error can quote the file.
      // Guard: useRouteFileOnMap.test.ts.
      if (stale()) return;
      setDrawn(null);
      onError(messageFromError(err, t`Couldn't read that file.`));
    } finally {
      done();
    }
  }

  /** Drop the line, or the one on its way, when its file leaves the trip or place. */
  function keepOnly(forPage: string, mediaIds: string[]) {
    const gone = (route: { pageId: string; mediaId: string } | null) =>
      route?.pageId === forPage && !mediaIds.includes(route.mediaId);
    if (gone(asked.current)) forget();
    setDrawn((was) => (gone(was) ? null : was));
  }

  return { features: drawn?.features ?? null, draw, keepOnly };
}
