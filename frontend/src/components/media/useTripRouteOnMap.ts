import { useEffect, useRef, useState } from "react";
import { t, type MediaItem } from "@logjam/shared";
import { fetchTrackGeoJSON, lineBounds } from "./trackGeo";

/**
 * The one trip route drawn on the map. It lasts as long as that trip's page is
 * up, or under the Map at phone width, and is held nowhere else.
 */
export function useTripRouteOnMap({
  tripId,
  fit,
  onError,
}: {
  /** The trip whose page is up or under the Map; null when there is none. */
  tripId: string | null;
  fit: (bounds: [number, number, number, number]) => void;
  onError: (message: string) => void;
}) {
  const [drawn, setDrawn] = useState<{
    tripId: string;
    mediaId: string;
    features: GeoJSON.FeatureCollection;
  } | null>(null);
  if (drawn && drawn.tripId !== tripId) setDrawn(null);

  // A download answers late: the last row pressed wins, and only while its
  // trip is still the one on screen.
  const asked = useRef(0);
  const tripRef = useRef(tripId);
  useEffect(() => {
    tripRef.current = tripId;
    if (tripId === null) asked.current++;
  }, [tripId]);

  async function draw(forTrip: string, file: MediaItem) {
    const mine = ++asked.current;
    const stale = () => mine !== asked.current || tripRef.current !== forTrip;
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
    } catch {
      // Nothing logged: a parse error can quote the file.
      if (stale()) return;
      setDrawn(null);
      onError(t`Couldn't read that file.`);
    }
  }

  /** Drop the line when its file is no longer on the trip. */
  function keepOnly(forTrip: string, mediaIds: string[]) {
    setDrawn((was) =>
      was?.tripId === forTrip && !mediaIds.includes(was.mediaId) ? null : was,
    );
  }

  return { features: drawn?.features ?? null, draw, keepOnly };
}
