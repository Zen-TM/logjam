// The one file the offline NSW vector map is drawn from. Its style has some 400
// layers, so a stack per saved area would be thousands of layers at five areas:
// the areas are drawn as one source instead. With one saved area that is its
// own file; with more, their tiles are copied into one, rebuilt when the set
// changes. The copy holds no area of its own (its name is a hash of the file
// ids) and lives beside the saves, so the sign-out wipe takes it.
//
// This module alone owns that file: one queue for builds and sweeps, one
// generation that a newer request or the wipe moves on, one sweep timer, and
// one published value saying which file is drawn and which saves it holds.
// Guard: `nswStore.test.ts`.
import * as FileSystem from "expo-file-system/legacy";
import * as SQLite from "expo-sqlite";
import { NSW_STYLE } from "@logjam/shared";

import { hashKey, type MapArtifact } from "../map/sourceResolver";

import { hasSpaceFor } from "./freeSpace";
import { REGION_DIR } from "./localStores";

// A statement with no keyword the copy rule knows is read as words without it.
const sql = String.raw;

export const NSW_MERGED_PREFIX = "nsw-merged-";
const DIR = REGION_DIR.replace(/^file:\/\//, "");

// Long enough for every map to have taken the new path up.
const SWEEP_DELAY_MS = 5000;

export type NswStore = {
  /** The file to draw; null with nothing to draw. */
  path: string | null;
  /** The saves whose tiles that file holds: no other save's ground is drawn
   *  from the phone. */
  ids: readonly string[];
  /** What the merged copy takes on disk, 0 where one save is drawn as it is. */
  copyBytes: number;
};

const NOTHING: NswStore = { path: null, ids: [], copyBytes: 0 };

const isNswSave = (a: MapArtifact) =>
  a.kind === "basemap-region" && a.logicalKey === NSW_STYLE.sourceId;

/** The saved NSW areas, newest first: where two hold a tile, the first wins. */
function nswSaves(artifacts: readonly MapArtifact[]): MapArtifact[] {
  return artifacts
    .filter(isNswSave)
    .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
}

/** `artifacts` without the NSW saves the drawn file does not hold: what the map
 *  may call saved. */
export function nswDrawnArtifacts(
  artifacts: readonly MapArtifact[],
  ids: readonly string[],
): MapArtifact[] {
  return artifacts.filter((a) => !isNswSave(a) || ids.includes(a.id));
}

const mergedName = (saves: readonly MapArtifact[]) =>
  `${NSW_MERGED_PREFIX}${hashKey(
    saves
      .map((a) => a.id)
      .sort()
      .join(),
  )}.mbtiles`;

let published = NOTHING;
const listeners = new Set<() => void>();

export const nswStoreNow = (): NswStore => published;

export function onNswStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: NswStore): void {
  if (
    next.path === published.path &&
    next.copyBytes === published.copyBytes &&
    next.ids.join() === published.ids.join()
  )
    return;
  published = next;
  for (const listener of listeners) listener();
}

const alone = (save: MapArtifact | undefined): NswStore =>
  save ? { path: save.path, ids: [save.id], copyBytes: 0 } : NOTHING;

// A file is looked for before it is opened or attached: SQLite creates a
// missing one, empty.
async function sizeOf(path: string): Promise<number> {
  const info = await FileSystem.getInfoAsync(`file://${path}`);
  return info.exists ? info.size : 0;
}

async function build(
  name: string,
  saves: readonly MapArtifact[],
  stale: () => boolean,
): Promise<void> {
  // Under a temporary name, so a kill mid-copy leaves nothing that looks whole.
  const partial = `${REGION_DIR}${name}.partial`;
  await FileSystem.deleteAsync(partial, { idempotent: true });
  const db = await SQLite.openDatabaseAsync(`${name}.partial`, {}, DIR);
  let whole = false;
  try {
    await db.execAsync(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE metadata (name TEXT, value TEXT);
      CREATE TABLE tiles (
        zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB
      );
      CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
      INSERT INTO metadata VALUES ('format', 'pbf');
    `);
    for (const save of saves) {
      if (stale()) return;
      if (!(await sizeOf(save.path))) {
        throw new Error("A saved map went while it was being copied.");
      }
      await db.runAsync(sql`ATTACH DATABASE ? AS saved`, save.path);
      await db.execAsync(`
        INSERT OR IGNORE INTO tiles
          SELECT zoom_level, tile_column, tile_row, tile_data FROM saved.tiles;
        DETACH DATABASE saved;
      `);
    }
    whole = true;
  } finally {
    await db.closeAsync();
    if (!whole) await FileSystem.deleteAsync(partial, { idempotent: true });
  }
  await FileSystem.moveAsync({ from: partial, to: `${REGION_DIR}${name}` });
}

async function show(
  saves: readonly MapArtifact[],
  stale: () => boolean,
): Promise<void> {
  const held: MapArtifact[] = [];
  for (const save of saves) if (await sizeOf(save.path)) held.push(save);
  if (stale()) return;
  if (held.length < 2) return publish(alone(held[0]));
  const name = mergedName(held);
  const path = `${DIR}${name}`;
  let size = await sizeOf(path);
  if (stale()) return;
  if (!size) {
    // Meanwhile: the file already drawn, else the newest save.
    if (published.ids.length === 0) publish(alone(held[0]));
    const bytes = held.reduce((sum, a) => sum + a.sizeBytes, 0);
    // No room for the copy: the newest save is drawn alone.
    if (!(await hasSpaceFor(bytes))) {
      if (!stale()) publish(alone(held[0]));
      return;
    }
    await build(name, held, stale);
    if (stale()) return;
    size = await sizeOf(path);
  }
  if (stale()) return;
  publish({ path, ids: held.map((a) => a.id), copyBytes: size });
}

let generation = 0;
/** The save ids of the request still being worked on. */
let wanted: string | null = null;
let queue: Promise<void> = Promise.resolve();
let sweepTimer: ReturnType<typeof setTimeout> | undefined;
let heldForWipe = false;

function inTurn(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch(console.error);
  return queue;
}

/** Delete every merged file but the one published. */
function sweep(): Promise<void> {
  return inTurn(async () => {
    // No folder until something is saved.
    const names = await FileSystem.readDirectoryAsync(REGION_DIR).catch(
      () => [],
    );
    for (const name of names) {
      if (
        name.startsWith(NSW_MERGED_PREFIX) &&
        `${DIR}${name}` !== published.path
      ) {
        await FileSystem.deleteAsync(`${REGION_DIR}${name}`, {
          idempotent: true,
        });
      }
    }
  });
}

/**
 * Publish the file to draw for these saves, building it if need be. Every
 * mounted map asks on every registry change: the same saves asked again while
 * they are being worked on join that work, and others overtake it.
 */
export function requestNswStore(
  artifacts: readonly MapArtifact[],
): Promise<void> {
  if (heldForWipe) return Promise.resolve();
  const saves = nswSaves(artifacts);
  const key = saves.map((a) => a.id).join();
  if (key === wanted) return queue;
  wanted = key;
  const mine = ++generation;
  const stale = () => mine !== generation;
  clearTimeout(sweepTimer);
  // At once, not in turn: a save that has gone is no longer called saved.
  publish({
    ...published,
    ids: published.ids.filter((id) => saves.some((a) => a.id === id)),
  });
  void inTurn(async () => {
    if (!stale()) await show(saves, stale);
  });
  return inTurn(async () => {
    if (stale()) return;
    wanted = null;
    sweepTimer = setTimeout(() => void sweep(), SWEEP_DELAY_MS);
  });
}

/** The sign-out wipe: publish nothing, give up any build, and take no request
 *  until `resumeNswStoreAfterWipe`. Resolves once nothing is writing. */
export function stopNswStoreForWipe(): Promise<void> {
  heldForWipe = true;
  generation += 1;
  wanted = null;
  clearTimeout(sweepTimer);
  publish(NOTHING);
  return queue;
}

export function resumeNswStoreAfterWipe(): void {
  heldForWipe = false;
}
