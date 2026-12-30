// "Update" on a saved area: download the same area again, at the same detail
// and with the same maps, into the same card. Each old file is deleted only
// when its new one is whole (`supersededBy`, run by the queue), so a failed or
// stopped update leaves the card as it was. An area whose base map this version
// deleted (`needsBaseMap`) gets NSW Base Map with it: its card says to update.
//
// A sharpened area's clips are not re-cut: their download links come from the
// account's list, which this does not ask for, and they stay as saved. The
// public LiDAR blocks over the area are cut again, or for the first time.
//
// PRIVACY: the bbox is read back from the card's own files and goes where a
// first save sends it: byte ranges to the CDN, never to Logjam's API.
import { randomUUID } from "expo-crypto";
import NetInfo from "@react-native-community/netinfo";
import {
  BASEMAP_CATALOG,
  NSW_STYLE,
  SHARPENED_SOURCE_PREFIX,
  type LidarBlock,
  checkRegionCaps,
  planRegionForBasemaps,
  saveClipArchive,
  vectorArchiveAt,
  type RegionBbox,
  t,
} from "@logjam/shared";

import type { MapArtifact } from "../map/sourceResolver";
import { askAllowCellular } from "./askMobileData";
import { NotEnoughSpaceError, assertSpaceFor } from "./freeSpace";
import {
  enqueueRegionDownloads,
  type RegionTaskSpec,
} from "./regionDownloadQueue";
import { regionGroupKey } from "./artifactGroups";
import { areaClipBytes, blockClipSpecs, blockOverlays } from "./sharpenedClips";
import { config } from "../config";
import {
  heldLidarBlocks,
  lidarIndexState,
  refreshLidarBlocks,
} from "../map/lidarFeed";
import type { RegionJobSpec } from "./regionTileDownload";

const ownFiles = (members: readonly MapArtifact[]) =>
  members.filter((a) => !a.logicalKey.startsWith(SHARPENED_SOURCE_PREFIX));

const baseMapName = () =>
  BASEMAP_CATALOG.find((e) => e.id === NSW_STYLE.sourceId)!.name;

/** What a save of NSW Base Map alone over this area is planned as. */
const baseMapPlan = (bbox: RegionBbox) =>
  planRegionForBasemaps(
    bbox,
    [NSW_STYLE.sourceId as "nsw-base"],
    NSW_STYLE.savedMaxZoom,
    () => NSW_STYLE.savedMaxZoom,
  ).perSource.find((s) => s.basemapId === NSW_STYLE.sourceId)!;

/** The area a card's own files cover, or null for one with no extent. */
function updateBox(members: readonly MapArtifact[]): RegionBbox | null {
  const box = ownFiles(members).find((a) => a.bbox)?.bbox;
  return box
    ? { west: box[0], south: box[1], east: box[2], north: box[3] }
    : null;
}

/**
 * The jobs that download a card's own files again, or null when the card holds
 * nothing to read an area from (a legacy row with no extent, or only a
 * sharpened area's clips) or nothing it can cut again. The card offers Update only when this is not null.
 * Guard: `regionUpdate.test.ts`.
 */
export function regionUpdateSpecs(
  members: readonly MapArtifact[],
  groupLabel: string,
  allowCellular: boolean,
  newId: () => string,
  addBaseMap = false,
  blocks: readonly LidarBlock[] = [],
): RegionTaskSpec[] | null {
  const files = ownFiles(members);
  const bbox = updateBox(members);
  if (!bbox) return null;
  const groupId = regionGroupKey(files[0]);
  const run = { bbox, groupId, groupLabel, allowCellular };
  const specs = files.flatMap((a): RegionTaskSpec[] => {
    const base = {
      id: newId(),
      label: a.label ?? groupLabel,
      update: true as const,
      ...run,
    };
    if (a.format === "mbtiles") {
      return [
        {
          taskKind: "tile-pyramid",
          ...base,
          basemapId: a.logicalKey as RegionJobSpec["basemapId"],
          zMin: a.minzoom ?? undefined,
          zMax: a.maxzoom ?? 0,
        },
      ];
    }
    // A clip of an archive no region declares now (a simulated region's, with
    // the switch off) stays as saved: with no archive to read, it would be cut
    // as the vector map and filed under that key. Guard: `regionUpdate.test.ts`
    // ("leaves a clip of an archive no region declares as it was saved").
    // Nor is a vector clip cut again whose archive is not declared, or that
    // was saved before clips kept theirs: nothing says which archive it came
    // from. Guard: `regionUpdate.test.ts` ("leaves a vector clip with no
    // declared archive as it was saved").
    if (a.logicalKey === "protomaps") {
      const vector = a.archivePath && vectorArchiveAt(a.archivePath);
      return vector
        ? [
            {
              taskKind: "clip",
              ...base,
              basemapId: a.logicalKey,
              vectorPath: vector.archivePath,
            },
          ]
        : [];
    }
    const archiveId = saveClipArchive(a.logicalKey) ? a.logicalKey : undefined;
    if (!archiveId) return [];
    return [{ taskKind: "clip", ...base, basemapId: a.logicalKey, archiveId }];
  });
  if (specs.length > 0) {
    specs.push(
      ...blockClipSpecs(run, blocks, newId, config.topoCdnBaseUrl).map(
        (spec) => ({ ...spec, update: true as const }),
      ),
    );
  }
  if (addBaseMap) {
    const { zMin, zMax } = baseMapPlan(bbox);
    specs.push({
      taskKind: "tile-pyramid",
      id: newId(),
      label: baseMapName(),
      update: true,
      ...run,
      basemapId: NSW_STYLE.sourceId as RegionJobSpec["basemapId"],
      zMin,
      zMax,
    });
  }
  return specs.length > 0 ? specs : null;
}

export const canUpdateRegion = (
  members: readonly MapArtifact[],
  addBaseMap = false,
) => regionUpdateSpecs(members, "", false, () => "", addBaseMap) !== null;

/**
 * Ask what an update needs the user to decide, then queue it. Resolves to why
 * it was not queued when the caller should say so (offline, no room, or a base
 * map too big to add, which leaves the rest updating), or null when all of it
 * was queued, there was nothing to update or the user said no.
 */
export async function startRegionUpdate(
  members: readonly MapArtifact[],
  groupLabel: string,
  wantsBaseMap = false,
): Promise<string | null> {
  const bbox = updateBox(members);
  const baseMap = wantsBaseMap && bbox ? baseMapPlan(bbox) : null;
  // The limit a first save has: an area saved at coarse detail can pass it here.
  const addBaseMap =
    baseMap !== null && checkRegionCaps(bbox!, baseMap.plan.totalTiles).ok;
  // Before any question: a card with nothing to update would answer them all
  // and then do nothing.
  if (!canUpdateRegion(members, addBaseMap)) return null;
  const state = await NetInfo.fetch();
  if (state.isConnected === false) {
    return t`Updating a map needs a connection. Try again when you have one.`;
  }
  // As a first save: never without the finer heights unless the index says
  // there are none.
  await refreshLidarBlocks({ retry: true });
  if (lidarIndexState() === "failed") {
    return t`Couldn't check for more detailed heights. Try again.`;
  }
  const allowCellular = await askAllowCellular();
  if (allowCellular === null) return null;
  const blocks = heldLidarBlocks();
  const specs = regionUpdateSpecs(
    members,
    groupLabel,
    allowCellular,
    randomUUID,
    addBaseMap,
    blocks,
  )!;
  try {
    // The new copy is whole beside the old one before the old one goes.
    await assertSpaceFor(
      ownFiles(members).reduce((sum, a) => sum + a.sizeBytes, 0) +
        (addBaseMap ? baseMap.size.p90Bytes : 0) +
        areaClipBytes(blockOverlays(blocks, ""), bbox!),
    );
  } catch (err) {
    if (!(err instanceof NotEnoughSpaceError)) throw err;
    return [t`Not enough space.`, err.message].join(" ");
  }
  enqueueRegionDownloads(specs);
  return baseMap && !addBaseMap
    ? t`This area is too big for the ${baseMapName()}. Save it as smaller areas.`
    : null;
}
