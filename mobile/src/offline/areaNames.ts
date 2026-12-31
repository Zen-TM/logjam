// Offline place search over ground no place registry covers (ADR 0034): the
// names in each saved vector basemap clip, kept in a small index beside it
// (`<clip id>.names.json`, the registry's own file shape) and searched with the
// registry's `searchPlaces`. What is read and what is left out: shared's
// areaNames.ts. The basemap's tiles hold no waterfalls, gorges, valleys or
// ridges, so a search here cannot find one.
//
// DERIVED DATA: a pass over the saved areas runs at app start, on return to the
// foreground and on every registry change. It builds the index a clip lacks (a
// new save, one saved before this existed, or an old format), one tile at a
// time off the save's path, and deletes the one whose clip has gone. It builds
// nothing until the world declares a vector basemap (prod's does not), and
// stops while the app is in the background (ADR 0013). An index is written
// whole or not at all. Guard: areaNames.test.ts.
//
// PRIVACY: the files hold the names of where the user saved maps, so they live
// in REGION_DIR, which the wipe deletes. Nothing is fetched, and no log line
// carries a name, a coordinate or an error's message.
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import { File } from "expo-file-system";
import {
  indexPlaceRegistryInSlices,
  isAreaNamesFile,
  NameRows,
  readAreaNames,
  WORLD,
  type AreaNamesFile,
  type PlaceIndex,
} from "@logjam/shared";

import { fileSource } from "../map/snapLines";
import type { MapArtifact } from "../map/sourceResolver";
import { REGION_DIR } from "./localStores";
import {
  listArtifacts,
  onRegistryChanged,
  sweepOrphanFiles,
} from "./registryDb";

const SUFFIX = ".names.json";
const PARTIAL_SUFFIX = ".names.tmp";
const namesUri = (id: string) => `${REGION_DIR}${id}${SUFFIX}`;

export type AreaNames = {
  /** Some saved area has names to search. */
  any: boolean;
  /** All of them together, once a search has asked for it. */
  index: PlaceIndex | null;
  loadFailed: boolean;
};

const NONE: AreaNames = { any: false, index: null, loadFailed: false };

let status = NONE;
const listeners = new Set<() => void>();
/** How many names each saved clip's index holds, as far as this session knows. */
const counts = new Map<string, number>();
/** Bumped when `counts` changes: an index built from the old set is dropped. */
let revision = 0;
let loading: number | null = null;
let running: Promise<void> | null = null;
let again = false;
/** A load found an index gone: the next pass publishes even if it finds no change. */
let stale = false;
let wiping = false;

function publish(next: AreaNames): void {
  status = next;
  for (const listener of listeners) listener();
}

export function areaNames(): AreaNames {
  return status;
}

export function useAreaNames(): AreaNames {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, areaNames);
}

class Stopped extends Error {}

/** A timer, not a microtask: the map's touches and frames run between steps. */
const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

async function pause(): Promise<void> {
  await yieldToEventLoop();
  // `=== "background"`, as `offline/placeRegistry.ts`: Android reports
  // "unknown" until the first AppState event.
  if (wiping || AppState.currentState === "background") throw new Stopped();
}

function logFailure(error: unknown): void {
  console.error("Area names failed", error instanceof Error ? error.name : "");
}

async function readIndexFile(id: string): Promise<AreaNamesFile | null> {
  try {
    const file = new File(namesUri(id));
    if (!file.exists) return null;
    const parsed: unknown = JSON.parse(await file.text());
    return isAreaNamesFile(parsed) ? parsed : null;
  } catch {
    // Unreadable is absent: it is built again from the clip.
    return null;
  }
}

/** The names one clip's index holds, building the index if it has none. */
async function ensureIndex(clip: MapArtifact): Promise<number> {
  const stored = await readIndexFile(clip.id);
  if (stored) return stored.names.length;
  const built = await readAreaNames(fileSource(clip.path), clip.bbox!, pause);
  if (!built) return 0; // A registry covers the whole area.
  const partial = `${REGION_DIR}${clip.id}${PARTIAL_SUFFIX}`;
  await FileSystem.writeAsStringAsync(partial, JSON.stringify(built));
  await FileSystem.moveAsync({ from: partial, to: namesUri(clip.id) });
  return built.names.length;
}

async function pass(): Promise<void> {
  await sweepOrphanFiles(REGION_DIR, SUFFIX);
  await sweepOrphanFiles(REGION_DIR, PARTIAL_SUFFIX);
  if (WORLD.vector === null) return;
  const clips = (await listArtifacts()).filter(
    (a) =>
      a.kind === "basemap-region" &&
      a.logicalKey === "protomaps" &&
      a.format === "pmtiles" &&
      a.bbox,
  );
  let changed = stale;
  stale = false;
  for (const id of counts.keys()) {
    if (clips.some((clip) => clip.id === id)) continue;
    changed = counts.get(id)! > 0 || changed;
    counts.delete(id);
  }
  try {
    for (const clip of clips) {
      if (counts.has(clip.id)) continue;
      await pause();
      let count = 0;
      try {
        count = await ensureIndex(clip);
      } catch (error) {
        if (error instanceof Stopped) throw error;
        // Not tried again until the app restarts.
        logFailure(error);
      }
      counts.set(clip.id, count);
      changed = count > 0 || changed;
    }
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
  }
  if (!changed) return;
  revision += 1;
  publish({ ...NONE, any: [...counts.values()].some((count) => count > 0) });
}

/** Run a pass, or another after the one in flight. */
export function refreshAreaNames(): Promise<void> {
  again = true;
  running ??= (async () => {
    // So `running` is assigned before the loop can finish and clear it.
    await null;
    while (again && !wiping) {
      again = false;
      await pass().catch(logFailure);
    }
    running = null;
  })();
  return running;
}

/**
 * Index every area's names together, for the search box, with one ranking over
 * them all. Built on the first search, not at startup. A place two areas hold
 * is shown once; a long creek or road in both may show once for each.
 */
export async function loadAreaNamesIndex(): Promise<void> {
  const of = revision;
  if (status.index || loading === of) return;
  loading = of;
  if (status.loadFailed) publish({ ...status, loadFailed: false });
  try {
    const rows = new NameRows();
    for (const [id, count] of counts) {
      if (count === 0) continue;
      const file = await readIndexFile(id);
      if (!file) {
        // Built again by the next pass.
        counts.delete(id);
        stale = true;
        throw new Error("Missing area names");
      }
      rows.addFile(file);
      await yieldToEventLoop();
    }
    const index = await indexPlaceRegistryInSlices(
      await rows.file(yieldToEventLoop),
      yieldToEventLoop,
    );
    if (of === revision) publish({ ...status, index });
  } catch (error) {
    logFailure(error);
    if (of === revision) publish({ ...status, loadFailed: true });
    void refreshAreaNames();
  } finally {
    if (loading === of) loading = null;
  }
}

/**
 * First among a wipe's producers: the pass in flight stops at its next step,
 * so it writes nothing after the files go, and the names leave memory.
 */
export async function stopAreaNamesForWipe(): Promise<void> {
  wiping = true;
  revision += 1;
  counts.clear();
  publish(NONE);
  await running;
  counts.clear();
  publish(NONE);
}

export function resumeAreaNamesAfterWipe(): void {
  wiping = false;
}

/** Wire the pass to its three moments. Returns the cleanup. */
export function registerAreaNames(): () => void {
  const unsubscribe = onRegistryChanged(() => void refreshAreaNames());
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") void refreshAreaNames();
  });
  void refreshAreaNames();
  return () => {
    unsubscribe();
    appStateSub.remove();
  };
}
