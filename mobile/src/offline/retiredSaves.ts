// Deletes this phone's offline saves of SIX Maps Base Map, which the catalogue
// does not have: finished files, unfinished ones and their registry rows.
// Nothing else in a saved area is touched, and the area is remembered so its
// card can ask for another save.
//
// Run on every launch: with nothing to delete it reads the registry, lists the
// directory and opens only the files no finished save owns. A launch killed partway finishes on the next, because
// each step leaves something the next run still recognises.
import * as FileSystem from "expo-file-system/legacy";
import * as SQLite from "expo-sqlite";
import { NSW_STYLE, SIX_BASE_ID } from "@logjam/shared";

import type { MapArtifact } from "../map/sourceResolver";
import { readPref, writePref } from "../prefsDb";
import {
  isBundledRegionMember,
  regionGroupKey,
  type ArtifactGroup,
} from "./artifactGroups";
import { coveredByOfflineMaps, heldBasemapIn } from "./coveredByOfflineMaps";
import { REGION_DIR } from "./localStores";
import { NSW_MERGED_PREFIX } from "./nswStore";
import { dropKeptWeatherWithoutAreas } from "./regionDownloads";
import { deleteRegionFile, readRegionMetadata } from "./regionMbtiles";
import { deleteArtifact, listArtifacts } from "./registryDb";

const AREAS_KEY = "mapAreasThatLostBaseMap";

/** The areas (group ids) a save was deleted from. */
export function areasThatLostBaseMap(): string[] {
  try {
    const stored: unknown = JSON.parse(readPref(AREAS_KEY) ?? "[]");
    return Array.isArray(stored) ? (stored as string[]) : [];
  } catch {
    return [];
  }
}

function remember(groupId: string): boolean {
  const areas = areasThatLostBaseMap();
  return (
    areas.includes(groupId) ||
    writePref(AREAS_KEY, JSON.stringify([...areas, groupId]))
  );
}

/**
 * Whether an area's card asks for its base map: one was deleted from it, it has
 * no other, and no later save (which gets a card of its own) covers the ground.
 */
export function needsBaseMap(
  group: Pick<ArtifactGroup, "key" | "members" | "bbox">,
  saves: readonly MapArtifact[],
  lost: readonly string[] = areasThatLostBaseMap(),
): boolean {
  if (!lost.includes(group.key) || !group.members.every(isBundledRegionMember))
    return false;
  return !(
    group.bbox &&
    coveredByOfflineMaps(
      group.bbox,
      heldBasemapIn(saves, NSW_STYLE.sourceId, group.bbox),
    )
  );
}

const isSixBaseSave = (a: MapArtifact) =>
  a.kind === "basemap-region" && a.logicalKey === SIX_BASE_ID;

/** Finished saves. The row goes last, so a kill before it leaves it to be found. */
async function dropSaved(): Promise<number> {
  let dropped = 0;
  for (const artifact of (await listArtifacts()).filter(isSixBaseSave)) {
    // Not deleted until the area is remembered: its card must be able to say why.
    if (!remember(regionGroupKey(artifact))) continue;
    await deleteRegionFile(artifact.id);
    await deleteArtifact(artifact.id);
    dropped += 1;
  }
  return dropped;
}

/** Unfinished downloads, known only by what their file says it is. */
async function dropUnfinished(): Promise<number> {
  const info = await FileSystem.getInfoAsync(REGION_DIR);
  if (!info.exists) return 0;
  const dir = REGION_DIR.replace(/^file:\/\//, "");
  const finished = new Set((await listArtifacts()).map((a) => a.id));
  let dropped = 0;
  for (const name of await FileSystem.readDirectoryAsync(REGION_DIR)) {
    // The merged NSW copy is nobody's save, and its own sweep may delete it
    // under us: opening a name that has gone would create an empty file.
    if (!name.endsWith(".mbtiles") || name.startsWith(NSW_MERGED_PREFIX))
      continue;
    const id = name.slice(0, -".mbtiles".length);
    if (finished.has(id)) continue;
    // Gone since the listing: opening it would create it again, empty.
    if (!(await FileSystem.getInfoAsync(`${REGION_DIR}${name}`)).exists)
      continue;
    try {
      const db = await SQLite.openDatabaseAsync(name, {}, dir);
      let ours = false;
      try {
        await db.execAsync("PRAGMA busy_timeout = 5000;");
        ours =
          (await readRegionMetadata(db, "logjam:source")) === SIX_BASE_ID &&
          remember((await readRegionMetadata(db, "logjam:group")) ?? id);
      } finally {
        // Also folds any -wal into the file, so no kill strands a sidecar.
        await db.closeAsync();
      }
      if (!ours) continue;
      await deleteRegionFile(id);
      dropped += 1;
    } catch (err) {
      // A file that cannot be read is not known to be one of these.
      console.error(err);
    }
  }
  return dropped;
}

async function drop(): Promise<void> {
  const saved = await dropSaved();
  const unfinished = await dropUnfinished();
  // An area with nothing else is gone, and the weather kept for it goes too.
  if (saved + unfinished > 0) await dropKeptWeatherWithoutAreas();
}

let run: Promise<void> | null = null;

/** Once per process; never rejects. Whoever lists unfinished downloads waits on it. */
export function dropRetiredSaves(): Promise<void> {
  return (run ??= drop().catch(console.error));
}
