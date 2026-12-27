// The route layers' reading of their files, apart from the drawing
// (PlaceRoutesLayer.tsx).
import * as FileSystem from "expo-file-system/legacy";
import { AppState } from "react-native";
import { parseVectorImport, splitFeatureAtGaps } from "@logjam/shared";

import { ensureDisplayCached } from "../sync/mediaCache";
import type { MirrorMedia } from "../sync/mirrorStore";

/** Draw what has been read after this many new files, then after twice as many
 *  again, and so on: a first switch-on can have hundreds to fetch one at a time,
 *  and every draw hands the whole collection to the native map. */
export const PUBLISH_EVERY = 25;

/** Resolves when the app is next not in the background. */
const waitForFront = () =>
  new Promise<void>((resolve) => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") return;
      subscription.remove();
      resolve();
    });
  });

export async function readRouteFiles({
  rows,
  parsedFiles,
  fallbackColor,
  cancelled,
  publish,
}: {
  rows: readonly MirrorMedia[];
  /** By media id, whose bytes never change: one file added must not re-read and
   *  re-parse the hundreds already drawn. Guard: readRouteFiles.test.ts. */
  parsedFiles: Map<string, GeoJSON.Feature[]>;
  fallbackColor: string;
  cancelled: () => boolean;
  publish: (
    features: GeoJSON.Feature[],
    status: { drawn: number; unavailable: number },
  ) => void;
}): Promise<void> {
  const features: GeoJSON.Feature[] = [];
  let drawn = 0;
  let unavailable = 0;
  let fresh = 0;
  let batch = PUBLISH_EVERY;
  // What is on the phone first, drawn before anything is fetched: a route just
  // tapped is there, and must not wait behind hundreds that aren't. Guard:
  // readRouteFiles.test.ts.
  const onPhone = (row: MirrorMedia) =>
    parsedFiles.has(row.id) || row.localDisplayPath !== null;
  const here = rows.filter(onPhone);
  const ordered = [...here, ...rows.filter((row) => !onPhone(row))];
  for (const [index, row] of ordered.entries()) {
    if (index > 0 && index === here.length)
      publish([...features], { drawn, unavailable });
    try {
      let parsed = parsedFiles.get(row.id);
      if (!parsed) {
        // Nothing is fetched behind a dark screen (ADR 0013). Guard:
        // readRouteFiles.test.ts.
        if (
          row.localDisplayPath === null &&
          AppState.currentState === "background"
        ) {
          // Everything from here on is still to fetch.
          publish([...features], {
            drawn,
            unavailable: unavailable + ordered.length - index,
          });
          await waitForFront();
          if (cancelled()) return;
        }
        const uri = row.localDisplayPath ?? (await ensureDisplayCached(row.id));
        if (cancelled()) return;
        if (uri === null) {
          unavailable += 1;
          continue;
        }
        const text = await FileSystem.readAsStringAsync(uri);
        parsed = parseVectorImport(
          row.filename ?? "route.gpx",
          text,
        ).features.flatMap(splitFeatureAtGaps) as GeoJSON.Feature[];
        parsedFiles.set(row.id, parsed);
        fresh += 1;
      }
      // The attachment's own colour when it has one, so a route matches the
      // strip it came from.
      const routeColor = row.color ?? fallbackColor;
      for (const feature of parsed)
        features.push({
          ...feature,
          properties: { routeColor, gap: feature.properties?.gap === true },
        });
      drawn += 1;
    } catch (err) {
      // Counted and skipped: the rest of the layer still draws.
      console.error(err);
      unavailable += 1;
    }
    if (cancelled()) return;
    if (fresh === batch) {
      fresh = 0;
      batch *= 2;
      publish([...features], { drawn, unavailable });
    }
  }
  if (!cancelled()) publish(features, { drawn, unavailable });
}
