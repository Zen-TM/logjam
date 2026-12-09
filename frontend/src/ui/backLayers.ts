import { useEffect, useEffectEvent } from "react";
import { flushSync } from "react-dom";
import { useIsMobile } from "../useIsMobile";

/**
 * A phone's Back (the gesture, the browser's button) undoes one layer, the
 * layer Escape and × undo: a dialog, a docked sheet, a side sheet, a map mode, a
 * pushed page, a tab root. No URL changes: the browser's history is kept as
 * deep as the layers open, one entry each, so Back has something to pop and
 * the page behind never reloads.
 *
 * Lowest first: a page's own layer sits under the arrow inside it (`view`),
 * a side sheet over the page, a dialog over those, and a map flow (which
 * hides the page, sheet and all) over everything. Sorted by level, then by
 * registration, because React runs a child's effect before its parent's, so
 * registration alone would put a page's Hero under the page.
 *
 * Guard: backLayers.test.tsx.
 */
export type BackLevel = "page" | "view" | "sheet" | "overlay" | "mapMode";

const RANK: Record<BackLevel, number> = {
  page: 0,
  view: 1,
  sheet: 2,
  overlay: 3,
  mapMode: 4,
};

type Layer = { seq: number; level: BackLevel; onBack: () => void };

/** What `history.state` carries on an entry this module pushed. */
type Entry = { logjamDepth: number };
const depthOf = (state: unknown): number => {
  const depth = (state as Partial<Entry> | null)?.logjamDepth;
  return typeof depth === "number" && depth > 0 ? depth : 0;
};

/** How long a `history.go` may take to land before it is taken as lost (a
 *  go past the start of history fires nothing). */
const GO_TIMEOUT_MS = 500;

/**
 * The registry. A factory so a test can start from nothing; the app uses the
 * one below.
 */
export function createBackLayers() {
  let layers: Layer[] = [];
  let seq = 0;
  // History entries of ours above the one the page loaded on.
  let depth = 0;
  // A `history.go` of our own is in flight: the popstate it fires is the
  // browser catching up, not the user pressing Back. One call fires one event
  // however many entries it crosses.
  let going = false;
  let goingTimer: ReturnType<typeof setTimeout> | undefined;
  let reconcileQueued = false;
  let attached = false;

  const above = (a: Layer, b: Layer) =>
    RANK[a.level] - RANK[b.level] || a.seq - b.seq;
  const top = () =>
    layers.reduce<Layer | undefined>(
      (best, layer) => (!best || above(layer, best) > 0 ? layer : best),
      undefined,
    );

  const reconcile = () => {
    if (going) return;
    const want = layers.length;
    if (depth < want) {
      for (let next = depth + 1; next <= want; next++)
        history.pushState({ logjamDepth: next } satisfies Entry, "");
      depth = want;
    } else if (depth > want) {
      const by = depth - want;
      going = true;
      goingTimer = setTimeout(() => {
        // The go landed nowhere (it fired no popstate): what history holds is
        // not ours to count on. Start from what is there, or this asks again
        // for ever.
        going = false;
        depth = 0;
        if (depthOf(history.state) > 0) history.replaceState(null, "");
        reconcile();
      }, GO_TIMEOUT_MS);
      history.go(-by);
    }
  };

  // After every register or release, once the commit that caused it is done:
  // a page swapped for another releases and registers in one commit and nets
  // to nothing.
  const queueReconcile = () => {
    if (reconcileQueued) return;
    reconcileQueued = true;
    queueMicrotask(() => {
      reconcileQueued = false;
      reconcile();
    });
  };

  const onPopState = (event: PopStateEvent) => {
    const from = depth;
    depth = depthOf(event.state);
    if (going) {
      going = false;
      clearTimeout(goingTimer);
      reconcile();
      return;
    }
    // Back: undo the top layer. Forward (to an entry we popped) and a jump
    // onto someone else's entry undo nothing; the reconcile puts them right.
    const layer = depth < from ? top() : undefined;
    if (layer) flushSync(() => layer.onBack());
    // A timeout, not a microtask: a layer that declined (a discard confirm
    // that was kept) has not released, and gets its entry back; one that
    // closed has released by now and is already counted.
    setTimeout(reconcile, 0);
  };

  const attach = () => {
    if (attached) return;
    attached = true;
    window.addEventListener("popstate", onPopState);
    // A reload keeps the entries the old page pushed. They lead nowhere.
    const stale = depthOf(history.state);
    if (stale > 0) {
      depth = stale;
      reconcile();
    }
  };

  return {
    /** Start listening, once, at phone width. */
    attach,
    /** Add a layer; returns its release. */
    register(level: BackLevel, onBack: () => void) {
      const layer: Layer = { seq: ++seq, level, onBack };
      layers.push(layer);
      queueReconcile();
      return () => {
        layers = layers.filter((each) => each !== layer);
        queueReconcile();
      };
    },
    /** For tests: stop listening and forget everything. */
    dispose() {
      window.removeEventListener("popstate", onPopState);
      clearTimeout(goingTimer);
      layers = [];
      depth = 0;
      going = false;
      attached = false;
    },
  };
}

const backLayers = createBackLayers();

/**
 * While `active`, this is a layer Back undoes by calling `onBack`: the same
 * thing its × or Escape does, so it asks first where those ask first. Active
 * only at phone width; on a desk Back leaves, as it always has.
 */
export function useBackLayer(
  active: boolean,
  level: BackLevel,
  onBack: () => void,
) {
  const narrow = useIsMobile();
  const back = useEffectEvent(onBack);
  useEffect(() => {
    if (!narrow) return;
    backLayers.attach();
    if (!active) return;
    return backLayers.register(level, () => back());
  }, [narrow, active, level]);
}
