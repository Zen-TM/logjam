import { useState } from "react";
import type { LonLatBox } from "@logjam/shared";

import type { MapArtifact } from "../map/sourceResolver";

import { viewInSavedNsw } from "./coveredByOfflineMaps";

/** `viewInSavedNsw` for the map's settled view, remembering its last answer;
 *  false before the first settle. */
export function useViewInSavedNsw(
  artifacts: readonly MapArtifact[],
  view: LonLatBox | null,
): boolean {
  const [was, setWas] = useState(false);
  const now = view !== null && viewInSavedNsw(artifacts, view, was);
  if (now !== was) setWas(now);
  return now;
}
