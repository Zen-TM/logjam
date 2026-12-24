// The one file the offline NSW vector map is drawn from. Its style has some 400
// layers, so a stack per saved area would be thousands of layers at five areas:
// the areas are drawn as one source instead. With one saved area that is its
// own file; with more, their tiles are copied into one, rebuilt when the set
// changes. The copy holds no area of its own (its name is a hash of the file
// ids) and lives beside the saves, so the sign-out wipe takes it.
import * as FileSystem from "expo-file-system/legacy";
import * as SQLite from "expo-sqlite";
import { NSW_STYLE } from "@logjam/shared";

import { hashKey, type MapArtifact } from "../map/sourceResolver";

import { REGION_DIR } from "./localStores";

// A statement with no keyword the copy rule knows is read as words without it.
const sql = String.raw;

const PREFIX = "nsw-merged-";
const DIR = REGION_DIR.replace(/^file:\/\//, "");

/** The saved NSW areas, newest first: where two hold a tile, the first wins. */
export function nswSaves(artifacts: readonly MapArtifact[]): MapArtifact[] {
  return artifacts
    .filter(
      (a) => a.kind === "basemap-region" && a.logicalKey === NSW_STYLE.sourceId,
    )
    .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
}

const mergedName = (saves: readonly MapArtifact[]) =>
  `${PREFIX}${hashKey(
    saves
      .map((a) => a.id)
      .sort()
      .join(),
  )}.mbtiles`;

async function build(name: string, saves: readonly MapArtifact[]) {
  // Under a temporary name, so a kill mid-copy leaves nothing that looks whole.
  const partial = `${name}.partial`;
  await FileSystem.deleteAsync(`${REGION_DIR}${partial}`, { idempotent: true });
  const db = await SQLite.openDatabaseAsync(partial, {}, DIR);
  try {
    await db.execAsync(`
      CREATE TABLE metadata (name TEXT, value TEXT);
      CREATE TABLE tiles (
        zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB
      );
      CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
      INSERT INTO metadata VALUES ('format', 'pbf');
    `);
    for (const save of saves) {
      await db.runAsync(sql`ATTACH DATABASE ? AS saved`, save.path);
      await db.execAsync(`
        INSERT OR IGNORE INTO tiles
          SELECT zoom_level, tile_column, tile_row, tile_data FROM saved.tiles;
        DETACH DATABASE saved;
      `);
    }
  } finally {
    await db.closeAsync();
  }
  await FileSystem.moveAsync({
    from: `${REGION_DIR}${partial}`,
    to: `${REGION_DIR}${name}`,
  });
}

/** Drop every merged file but `keep`. */
async function sweep(keep: string | null) {
  const names = await FileSystem.readDirectoryAsync(REGION_DIR).catch(() => []);
  for (const name of names) {
    if (name.startsWith(PREFIX) && name !== keep) {
      await FileSystem.deleteAsync(`${REGION_DIR}${name}`, {
        idempotent: true,
      });
    }
  }
}

// Every mounted map asks on every registry change; one build at a time.
let last: Promise<unknown> = Promise.resolve();

/** The path of the file to draw, building it if need be; null with no saves. */
export function ensureNswStore(
  artifacts: readonly MapArtifact[],
): Promise<string | null> {
  const run = last.then(async () => {
    const saves = nswSaves(artifacts);
    if (saves.length < 2) {
      await sweep(null);
      return saves[0]?.path ?? null;
    }
    const name = mergedName(saves);
    const info = await FileSystem.getInfoAsync(`${REGION_DIR}${name}`);
    if (!info.exists) await build(name, saves);
    await sweep(name);
    return `${DIR}${name}`;
  });
  last = run.catch(() => {});
  return run;
}
