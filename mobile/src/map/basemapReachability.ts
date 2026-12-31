// Whether each online basemap's tile server answers. Logjam GPS's swatches are
// bundled pictures (BasemapThumb), so a swatch load proves nothing; instead
// the Basemap tab asks each server for one tile when it opens. MapLibre RN
// does not hand tile errors to JS, so an outage is found only by asking. A weak
// signal is not one: our own server has to answer where theirs does not
// (`serverVerdict`).
import { useCallback, useEffect, useRef, useState } from "react";
import {
  basemapHere,
  basemapToShow,
  BASEMAP_CATALOG,
  basemapProbeUrl,
  NSW_STYLE,
  serverVerdict,
  vectorBasemapIn,
  withBasemapDown,
  type LonLatBox,
} from "@logjam/shared";

import { config } from "../config";
import { mobileBasemaps } from "./basemapMeta";
import {
  holdsBasemap,
  outOfDateSave,
  type BasemapId,
  type MapArtifact,
} from "./sourceResolver";

/** The fetched basemaps the view offers. The drawn one is read from our own
 *  archive and has no third-party server to probe. */
export const probedBasemaps = (view: LonLatBox): BasemapId[] =>
  mobileBasemaps(view).filter(
    (id) => BASEMAP_CATALOG.find((e) => e.id === id)?.kind !== "vector",
  );

/** How a basemap's row in the Layers sheet reads: `down` is its server not
 *  answering with nothing saved of it (disabled, `Not available right now`);
 *  `saved-down` the same with saved clips, which the map draws over the
 *  fallback (NSW's draws its own file instead, inside its saves:
 *  `shownBasemap`), so it stays pickable; `offline` an online-only source with no
 *  connection. Guard: basemapReachability.test.ts ("a basemap's row"). */
export type BasemapRowState = "ok" | "saved-down" | "down" | "offline";

export function basemapRowState({
  id,
  down,
  artifacts,
  offline,
}: {
  id: BasemapId;
  down: ReadonlySet<BasemapId>;
  artifacts: readonly MapArtifact[];
  /** An online-only source while the phone has no connection. */
  offline: boolean;
}): BasemapRowState {
  // The same `holdsBasemap` the resolver asks which clips to draw. An
  // out-of-date NSW save never stands in for its server.
  const hasSaved = artifacts.some(
    (a) => holdsBasemap(a, id, null) && !outOfDateSave(a),
  );
  if (down.has(id) && !hasSaved) return "down";
  if (offline) return "offline";
  return down.has(id) ? "saved-down" : "ok";
}

/** What stands in for `picked` while its server is down: the default of the
 *  region in view, or the drawn basemap when the pick is the default or the
 *  default is down too. The drawn basemap stands in only where the view offers
 *  it; elsewhere the pick stays, as there is nothing to draw instead. */
export function basemapFallbackFor(
  picked: BasemapId,
  down: ReadonlySet<BasemapId>,
  view: LonLatBox,
): BasemapId {
  const fallback = basemapHere("", view);
  const drawn = vectorBasemapIn(mobileBasemaps(view)) ?? picked;
  return picked === fallback || down.has(fallback) ? drawn : fallback;
}

/** The basemap the map draws for `picked`. NSW's stays where its saved file is
 *  drawn (`viewInSavedNsw`), server down or not; else a pick whose server is
 *  down gives way to `basemapFallbackFor`. Guard: basemapReachability.test.ts
 *  ("keeps the NSW map inside its saves"). */
export function shownBasemap(
  picked: BasemapId,
  down: ReadonlySet<BasemapId>,
  view: LonLatBox,
  viewInSaves: boolean,
): { basemapId: string; nswFromSave: boolean } {
  const nswFromSave = viewInSaves && picked === NSW_STYLE.sourceId;
  return {
    nswFromSave,
    basemapId: nswFromSave
      ? picked
      : basemapToShow(picked, down, basemapFallbackFor(picked, down, view)),
  };
}

/** The basemaps whose server is down, and `probe`, which asks them all again
 *  (the Layers sheet opening). Probes on mount and whenever the phone comes
 *  online; an offline phone marks nothing down. `reprobe` asks only the ones
 *  marked down that the view offers, and `downHere` says there are some. */
export function useDownBasemaps(
  online: boolean,
  view: LonLatBox,
): {
  down: ReadonlySet<BasemapId>;
  probe: () => void;
  reprobe: () => void;
  downHere: boolean;
} {
  const [down, setDown] = useState<ReadonlySet<string>>(() => new Set());
  // The verdict so far, so an answer that changes nothing never reaches
  // setDown: React calls the component for a same-value set while a render is
  // pending, and here that component is MapScreen.
  const verdict = useRef<ReadonlySet<string>>(down);
  // The latest probe's number. An older probe that answers late would put its
  // stale verdict over a newer one, so only the latest may write.
  const latest = useRef(0);
  // The ids as a string, so a pan within ground that offers the same
  // basemaps does not re-probe their servers.
  const probing = probedBasemaps(view).join(",");
  const ask = useCallback((id: string) => {
    const mine = latest.current;
    const wanted = () => latest.current === mine;
    void serverVerdict(basemapProbeUrl(id), config.topoCdnBaseUrl, wanted).then(
      (said) => {
        // No verdict keeps the last one: a weak signal clears no outage.
        if (said === null || !wanted()) return;
        const next = withBasemapDown(verdict.current, id, said === "down");
        if (next === verdict.current) return;
        verdict.current = next;
        setDown(next);
      },
    );
  }, []);
  const probe = useCallback(() => {
    if (!online) return;
    latest.current += 1;
    for (const id of probing === "" ? [] : probing.split(",")) ask(id);
  }, [online, probing, ask]);
  // Within the latest probe's turn, so it never drops an answer still to come.
  const reprobe = useCallback(() => {
    if (!online) return;
    for (const id of probing.split(",")) if (verdict.current.has(id)) ask(id);
  }, [online, probing, ask]);
  useEffect(() => {
    probe();
    return () => {
      latest.current += 1;
    };
  }, [probe]);
  return {
    down: online ? (down as ReadonlySet<BasemapId>) : EMPTY,
    probe,
    reprobe,
    downHere: online && probing.split(",").some((id) => down.has(id)),
  };
}

const EMPTY: ReadonlySet<BasemapId> = new Set();

/** How often a server marked down is asked again. */
export const REPROBE_MS = 30_000;

/** Asks again while `active`: a server is marked down, and the map is on
 *  screen. Guards: `basemapReachability.test.ts` ("asking a down server
 *  again"), `batteryRules.test.ts` ("asks a down tile server again only under
 *  the same gate"). */
export function useReprobe(active: boolean, reprobe: () => void): void {
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(reprobe, REPROBE_MS);
    return () => clearInterval(timer);
  }, [active, reprobe]);
}
