// "Place routes" — every route attachment on the account, drawn at once.
//
// Logjam Web parity (its map has a place-tracks layer): this standing layer
// version lives behind a toggle in the layers sheet because it is a lot of
// ink to add to a map unasked.
//
// ONE GeoJSONSource, not one per route: each parsed file's features are merged into
// a single collection carrying a `routeColor` property, and the line layers read
// that with a data-driven style. Fifty sources would be fifty native layer
// commits every time the collection changed.
//
// It reads the MIRROR and the media cache, so it works with no signal — but only
// for files this phone has actually fetched. It reports how many it could not
// read rather than quietly drawing a partial picture.
import { memo, useEffect, useState } from "react";
import * as FileSystem from "expo-file-system/legacy";
import { GeoJSONSource, Layer } from "@maplibre/maplibre-react-native";
import {
  ASSET_HUES,
  MAP_INK,
  TRACK_MIME_TYPES,
  parseVectorImport,
} from "@logjam/shared";

import { PLAN_DIM } from "../plans/planMap";
import { ROUTES_FLOOR } from "./layerOrder";
import { ensureDisplayCached } from "../sync/mediaCache";
import { useMirrorPlaceTracks } from "../sync/useSyncQueries";

export type PlaceRoutesStatus = { drawn: number; unavailable: number };

/** Default colour for a place's route attachment when it has none of its
 *  own: the route hue, which is not in the recorded-track palette, so a route
 *  reads as "not mine to edit" rather than as another live recording. */
const ROUTE_COLOR = ASSET_HUES.route;

export const PlaceRoutesLayer = memo(function PlaceRoutesLayer({
  onStatus,
  dim = false,
}: {
  /** Drawn/unavailable counts, so the map can say when it is showing less than
   *  everything (shared/DESIGN.md §11: a map that hides things says so). */
  onStatus: (status: PlaceRoutesStatus) => void;
  /** Faint, under a plan on the map. */
  dim?: boolean;
}) {
  const tracks = useMirrorPlaceTracks(TRACK_MIME_TYPES);
  const [collection, setCollection] =
    useState<GeoJSON.FeatureCollection | null>(null);

  const filesKey = tracks.data
    ?.map((row) => `${row.id}${row.localDisplayPath ? "+" : ""}`)
    .join(",");

  useEffect(() => {
    const rows = tracks.data;
    if (!rows) return;
    let cancelled = false;

    (async () => {
      const features: GeoJSON.Feature[] = [];
      let unavailable = 0;
      let drawn = 0;
      for (const row of rows) {
        try {
          const uri =
            row.localDisplayPath ?? (await ensureDisplayCached(row.id));
          if (uri === null) {
            unavailable += 1;
            continue;
          }
          const text = await FileSystem.readAsStringAsync(uri);
          const parsed = parseVectorImport(row.filename ?? "route.gpx", text);
          for (const feature of parsed.features) {
            features.push({
              ...(feature as GeoJSON.Feature),
              properties: {
                // The place's own attachment colour when it has one, so a route
                // matches the strip it came from.
                routeColor: row.color ?? ROUTE_COLOR,
              },
            });
          }
          drawn += 1;
        } catch (err) {
          // Counted and skipped: the rest of the layer still draws.
          console.error(err);
          unavailable += 1;
        }
        if (cancelled) return;
      }
      if (cancelled) return;
      setCollection({ type: "FeatureCollection", features });
      onStatus({ drawn, unavailable });
    })().catch(console.error);

    return () => {
      cancelled = true;
    };
    // Keyed on the set of route ids and which are on the phone: re-running on
    // every mirror change would restart the read for an unrelated place edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesKey]);

  if (!collection || collection.features.length === 0) return null;

  return (
    <GeoJSONSource id="place-routes" data={collection as never}>
      {/* Casing first: these lines cross both a pale topo basemap and dark
          imagery, and an uncased line disappears into one of them. */}
      <Layer
        key="place-routes-casing"
        type="line"
        id="place-routes-casing"
        beforeId={ROUTES_FLOOR}
        style={{
          lineColor: MAP_INK.casing,
          lineWidth: 5,
          lineOpacity: dim ? PLAN_DIM * 0.6 : 0.6,
          lineCap: "round",
          lineJoin: "round",
        }}
      />
      <Layer
        key="place-routes-line"
        type="line"
        id="place-routes-line"
        beforeId={ROUTES_FLOOR}
        style={{
          lineColor: ["get", "routeColor"] as unknown as string,
          lineWidth: 2.5,
          lineOpacity: dim ? PLAN_DIM : 0.95,
          lineCap: "round",
          lineJoin: "round",
        }}
      />
      <Layer
        key="place-routes-points"
        type="circle"
        id="place-routes-points"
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
