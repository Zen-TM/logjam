// "Place routes" and "Trip routes" — every route file attached to a place, or
// to a trip, drawn at once. One layer, mounted once per switch.
//
// Logjam Web parity for places (its map has a place-tracks layer): the standing
// layers live behind toggles in the layers sheet because they are a lot of ink
// to add to a map unasked.
//
// ONE GeoJSONSource, not one per route: each parsed file's features are merged into
// a single collection carrying a `routeColor` property, and the line layers read
// that with a data-driven style. Fifty sources would be fifty native layer
// commits every time the collection changed.
//
// It reads the MIRROR and the media cache, so it works with no signal — but only
// for files this phone has actually fetched. It reports how many it could not
// read rather than quietly drawing a partial picture.
import { memo, useEffect, useRef, useState } from "react";
import { GeoJSONSource, Layer } from "@maplibre/maplibre-react-native";
import {
  ASSET_HUES,
  MAP_INK,
  TRACK_GAP_DASH,
  TRACK_MIME_TYPES,
} from "@logjam/shared";

import { PLAN_DIM } from "../plans/planMap";
import { ROUTES_FLOOR } from "./layerOrder";
import { readRouteFiles } from "./readRouteFiles";
import { useMirrorLinkedTracks } from "../sync/useSyncQueries";

export type PlaceRoutesStatus = { drawn: number; unavailable: number };

/** Default colour for a route attachment when it has none of its
 *  own: the route hue, which is not in the recorded-track palette, so a route
 *  reads as "not mine to edit" rather than as another live recording. */
const ROUTE_COLOR = ASSET_HUES.route;

export const PlaceRoutesLayer = memo(function PlaceRoutesLayer({
  linkedType,
  onStatus,
  dim = false,
}: {
  /** Whose files: the places' or the trips'. */
  linkedType: "place" | "tripLog";
  /** Drawn/unavailable counts, so the map can say when it is showing less than
   *  everything (shared/DESIGN.md §11: a map that hides things says so). */
  onStatus: (status: PlaceRoutesStatus) => void;
  /** Faint, under a plan on the map. */
  dim?: boolean;
}) {
  const id = linkedType === "place" ? "place-routes" : "trip-routes";
  const tracks = useMirrorLinkedTracks(linkedType, TRACK_MIME_TYPES);
  const parsedFiles = useRef(new Map<string, GeoJSON.Feature[]>());
  const [collection, setCollection] =
    useState<GeoJSON.FeatureCollection | null>(null);

  const filesKey = tracks.data
    ?.map((row) => `${row.id}${row.localDisplayPath ? "+" : ""}`)
    .join(",");

  useEffect(() => {
    const rows = tracks.data;
    if (!rows) return;
    let cancelled = false;

    readRouteFiles({
      rows,
      parsedFiles: parsedFiles.current,
      fallbackColor: ROUTE_COLOR,
      cancelled: () => cancelled,
      publish: (features, status) => {
        setCollection({ type: "FeatureCollection", features });
        onStatus(status);
      },
    }).catch(console.error);

    return () => {
      cancelled = true;
    };
    // Keyed on the set of route ids and which are on the phone: re-running on
    // every mirror change would restart the read for an unrelated place edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesKey]);

  if (!collection || collection.features.length === 0) return null;

  return (
    <GeoJSONSource id={id} data={collection as never}>
      {/* Casing first: these lines cross both a pale topo basemap and dark
          imagery, and an uncased line disappears into one of them. */}
      <Layer
        key={`${id}-casing`}
        type="line"
        id={`${id}-casing`}
        beforeId={ROUTES_FLOOR}
        filter={["!", ["get", "gap"]] as never}
        style={{
          lineColor: MAP_INK.casing,
          lineWidth: 5,
          lineOpacity: dim ? PLAN_DIM * 0.6 : 0.6,
          lineCap: "round",
          lineJoin: "round",
        }}
      />
      <Layer
        key={`${id}-line`}
        type="line"
        id={`${id}-line`}
        beforeId={ROUTES_FLOOR}
        filter={["!", ["get", "gap"]] as never}
        style={{
          lineColor: ["get", "routeColor"] as unknown as string,
          lineWidth: 2.5,
          lineOpacity: dim ? PLAN_DIM : 0.95,
          lineCap: "round",
          lineJoin: "round",
        }}
      />
      {/* No points here though the phone moved (shared trackGaps.ts). */}
      <Layer
        key={`${id}-gaps`}
        type="line"
        id={`${id}-gaps`}
        beforeId={ROUTES_FLOOR}
        filter={["get", "gap"] as never}
        style={{
          lineColor: ["get", "routeColor"] as unknown as string,
          lineWidth: 2.5,
          lineOpacity: dim ? PLAN_DIM : 0.95,
          lineCap: "round",
          lineDasharray: [...TRACK_GAP_DASH],
        }}
      />
      <Layer
        key={`${id}-points`}
        type="circle"
        id={`${id}-points`}
        beforeId={ROUTES_FLOOR}
        filter={["==", ["geometry-type"], "Point"] as never}
        style={{
          circleRadius: 3.5,
          circleColor: ["get", "routeColor"] as unknown as string,
          circleStrokeWidth: 1,
          circleStrokeColor: MAP_INK.casing,
          circleOpacity: dim ? PLAN_DIM : 1,
          circleStrokeOpacity: dim ? PLAN_DIM : 1,
        }}
      />
    </GeoJSONSource>
  );
});
