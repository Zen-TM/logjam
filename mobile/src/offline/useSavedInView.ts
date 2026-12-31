// Which saved ground the map's settled view lies in, remembering the last
// answer: leaving a save is judged more leniently than entering it
// (`SWITCH_MARGIN`).
import { useState } from "react";
import type { LonLatBox, Region } from "@logjam/shared";

import {
  holdsBasemap,
  type MapArtifact,
  type ResolveContext,
} from "../map/sourceResolver";

import {
  savedClipOver,
  savedTerrainOver,
  viewInSavedNsw,
  type SavedTerrainLayer,
} from "./coveredByOfflineMaps";

function useRemembered<T>(first: T, answer: (was: T) => T): T {
  const [was, setWas] = useState(first);
  const now = answer(was);
  if (now !== was) setWas(now);
  return now;
}

/** `viewInSavedNsw`; false before the first settle. */
export function useViewInSavedNsw(
  artifacts: readonly MapArtifact[],
  view: LonLatBox | null,
): boolean {
  return useRemembered(
    false,
    (was) => view !== null && viewInSavedNsw(artifacts, view, was),
  );
}

/** The saved clip our vector map is drawn from online
 *  (`ResolveContext.vectorFromSave`); null before the first settle. */
export function useVectorFromSave(
  artifacts: readonly MapArtifact[],
  region: Region | null,
  view: LonLatBox | null,
): string | null {
  return useRemembered<string | null>(null, (was) =>
    view === null
      ? null
      : savedClipOver(
          artifacts,
          (a) => holdsBasemap(a, "protomaps", region),
          view,
          was,
        ),
  );
}

/** `savedTerrainOver`; always null where `on` is false. */
export function useTerrainFromSave(
  layer: SavedTerrainLayer,
  region: Region | null,
  ctx: ResolveContext,
  view: LonLatBox | null,
  on: boolean,
): string | null {
  return useRemembered<string | null>(null, (was) =>
    on ? savedTerrainOver(layer, region, ctx, view, was) : null,
  );
}
