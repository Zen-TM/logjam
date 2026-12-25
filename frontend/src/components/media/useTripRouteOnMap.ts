import { useEffect, useRef, useState } from "react";
import { t, type MediaItem } from "@logjam/shared";
import { messageFromError } from "../../errors/messageFromError";
import { fetchTrackGeoJSON, lineBounds } from "./trackGeo";

/**
 * The one trip route drawn on the map. It lasts as long as that trip's page is
 * up, or under the Map at phone width, and is held nowhere else.
 */
export function useTripRouteOnMap({
  tripId,
  fit,
  busy,
  onError,
}: {
  /** The trip whose page is up or under the Map; null when there is none. */
  tripId: string | null;
  fit: (bounds: [number, number, number, number]) => void;
  /** Says the wait on screen; returns what ends it. */
  busy: (message: string) => () => void;
  onError: (message: string) => void;
}) {
  const [drawn, setDrawn] = useState<{
    tripId: string;
    mediaId: string;
    features: GeoJSON.FeatureCollection;
  } | null>(null);
  if (drawn && drawn.tripId !== tripId) setDrawn(null);

  // A download answers late: the last row pressed wins, and only while its
  // trip is still the one on screen and its file still on the trip.
  const asked = useRef<{ tripId: string; mediaId: string } | null>(null);
  // Its busy toast, ended before another opens: a second toast with the same
  // words is dropped, so the wait would go by the first press.
  const endWait = useRef<() => void>(undefined);
  const forget = () => {
    asked.current = null;
    endWait.current?.();
  };
  useEffect(() => forget, [tripId]);

  async function draw(forTrip: string, file: MediaItem) {
    forget();
    const mine = { tripId: forTrip, mediaId: file.id };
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
      setDrawn({ tripId: forTrip, mediaId: file.id, features });
      fit(bounds);
    } catch (err) {
      // Nothing logged: a parse error can quote the file.
      // Guard: useTripRouteOnMap.test.ts.
      if (stale()) return;
      setDrawn(null);
      onError(messageFromError(err, t`Couldn't read that file.`));
    } finally {
      done();
    }
  }

  /** Drop the line, or the one on its way, when its file leaves the trip. */
  function keepOnly(forTrip: string, mediaIds: string[]) {
    const gone = (route: { tripId: string; mediaId: string } | null) =>
      route?.tripId === forTrip && !mediaIds.includes(route.mediaId);
    if (gone(asked.current)) forget();
    setDrawn((was) => (gone(was) ? null : was));
  }

  return { features: drawn?.features ?? null, draw, keepOnly };
}
