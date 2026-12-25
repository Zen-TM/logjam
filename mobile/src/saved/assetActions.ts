// The three verbs every saved asset supports — *show on map*, *rename*,
// *delete* — as one descriptor per kind (DESIGN.md: uniformity is the
// feature).
//
// This exists because SEVERAL surfaces offer them, and two copies of "what does
// Delete mean for a GeoPDF" is how the wording on one of them goes stale.
//
// THE RENDER SITES, all of which must be checked when a verb is added here:
// routes in Saved open RouteOptionsSheet, not SavedScreen's inline sheet, so
// wiring a verb into only SavedScreen leaves it invisible in Logjam GPS.
//
//   routes/RouteOptionsSheet.tsx   — routes,   from BOTH Saved and the map
//   tracks/TrackOptionsSheet.tsx   — tracks,   from BOTH Saved and the map
//   imports/ImportOptionsSheet.tsx — imports,  from BOTH Saved and the map

//   places/AddWaySheet.tsx        — a place's route slot, which renders a
//                                    TRACK's and an IMPORT's attachToPlace
//                                    from the place's side
//   saved/SavedScreen.tsx          — regions, GeoPDFs and LiDAR overlays (its
//                                    inline sheet). These are the kinds with
//                                    no map tap surface of their own;
//                                    everything that CAN be tapped on the map
//                                    has one sheet, above.
//
// A verb whose panel needs a surface (Share, Send a copy, "Link to a place")
// is rendered INSIDE the sheet that owns the verb, never handed to the caller
// as a callback: a callback is only as good as the caller that remembers to
// pass it, which is the same asymmetry in a different shape. The place picker
// behind the last of those is `places/usePlacePicker.tsx`, a sub-mode of the
// route, track and import sheets alike, and of SavedScreen's inline sheet for
// a recording made on another device.
//
// Regions and topo overlays are NOT here: they are registry artifacts with no
// per-item row in the layer sheet, and their verbs stay inline in SavedScreen.
import { deleteGeoPdfImport } from "../geopdf/importPipeline";
import {
  updateGeoPdfImport,
  type GeoPdfImport,
} from "../geopdf/geoPdfImportsDb";
import { type VectorImport } from "../imports/importsDb";
import { deleteVectorImport } from "../imports/vectorImports";
import {
  deleteMediaLocal,
  linkStandaloneMediaLocal,
  recolourStandaloneMediaLocal,
  renameStandaloneMediaLocal,
} from "../sync/mediaUpload";
import {
  getMediaById,
  type MirrorMedia,
  type MirrorRoute,
} from "../sync/mirrorStore";
import { deleteSensorLog } from "../tracks/sensorLog";
import {
  deleteTrack,
  listTrackPoints,
  updateTrack,
  type Track,
} from "../tracks/tracksDb";
import {
  createRouteLocal,
  deleteRouteLocal,
  updateRouteLocal,
} from "../sync/outbox";
import {
  type FileSendSourceKind,
  type SharableEntityType,
  type SharePromiseKind,
  MIN_ROUTE_POINTS,
  ROUTE_NAME_MAX_LENGTH,
  exportFilename,
  mediaDisplayName,
  recordedFileLabel,
  removeShareConfirm,
  sharedRowVisibility,
  trackPointsToGpx,
  simplifyToFit,
  type RoutePoint,
  wayVerbLabel,
  t,
  withRouteLost,
} from "@logjam/shared";
import { removeSharedEntity } from "../sharing/removeShare";
import { exportStoredFile, exportTrack } from "../fileExport";
import {
  recordedTrackSource,
  syncedTrackSource,
  type TripTrackSource,
} from "../tracks/tripTrackSource";
import {
  ensureRecordingFile,
  linkRecordingToPlace,
} from "../tracks/trackBackup";
import { exportRecordingFile } from "../tracks/recordingFile";
import { bboxOfPoints, type Bbox } from "./bboxOfPoints";
// Narrow imports rather than the namespace: this module is pure descriptors
// and the only filesystem work in it is the track scratch file below.
import { deleteAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { scratchFileUri } from "../offline/localStores";

// `sharedWithYou` is the descriptor's own statement of ownership — surfaces
// read it directly; rows show ownership in subtitles and the Shared pill.

/**
 * The one wording for "remove this shared thing", in the field names this
 * file's confirms already use. The words themselves live in
 * `removeShareConfirm` (shared/src/sharing.ts), with the web.
 *
 * No owner name: a mirrored route carries an `ownerId` and no
 * username, and the copy falls back to "The owner" rather than this file
 * inventing a lookup for one line.
 */
function removeConfirmFields(
  kindLabel: string,
  itemName: string,
): { confirmTitle: string; confirmBody: string } {
  const { title, body } = removeShareConfirm({ kindLabel, itemName });
  return { confirmTitle: title, confirmBody: body };
}

/**
 * The words on a delete row, by what the delete reaches. A row that also
 * removes the account's copy says "Delete"; "from device" is only true of a
 * file that lives on this phone alone.
 */
export function deleteLabel(
  removal: { synced: boolean },
  memberCount = 1,
): string {
  if (removal.synced) return t`Delete`;
  return memberCount > 1 ? t`Delete all from device` : t`Delete from device`;
}

export type AssetActions = {
  /**
   * Someone else owns this — the reason every write verb below is absent.
   *
   * An explicit statement rather than testing whether a delete descriptor is
   * absent (which fails for handset-local assets like LiDAR topos where delete
   * is preserved for sharees).
   */
  sharedWithYou?: true;
  /** When a recording made on another phone started (`recordedFileLabel`):
   *  its sheet has no stats to carry the date. */
  recorded?: string | null;
  /**
   * Stop seeing something shared WITH you — the recipient's own revoke, and the
   * one verb a shared row does get.
   *
   * Present only where the share is DIRECT. A route that is on this
   * phone because it is linked to a shared PLACE has no share row of its own,
   * so the server would answer 404 and, worse, a Remove that appeared to work
   * would bring the row back on the next pull — those carry
   * `sharedViaPlaceIds` instead, and the sheets point at the place.
   * `sharedRowVisibility` (shared/src/sharing.ts) is the one place that decides
   * which of the two it is.
   *
   * NOT a `delete`: nothing is destroyed, the owner keeps their row, and the
   * confirm below comes from `removeShareConfirm` so no surface can word that
   * promise its own way.
   */
  removeShare?: {
    confirmTitle: string;
    confirmBody: string;
    run: () => Promise<unknown>;
  };
  /**
   * The shared places this row arrived WITH, when that is why it is here.
   * Non-empty means there is nothing to remove on this row — the surfaces name
   * the place and offer to open it, which is where its share ends.
   */
  sharedViaPlaceIds?: string[];
  /** False when the asset has no geographic extent to fly to. */
  locatable: boolean;
  /** Resolved on tap — a track's extent needs its points read back. */
  resolveBbox: () => Promise<Bbox | null>;
  /**
   * Display-only rename; resolution still keys off ids. ABSENT for the same
   * reason `delete` is: a shared route is read-only, and the API
   * refuses the write rather than accepting a rename that cannot be persisted.
   */
  rename?: (name: string) => Promise<unknown>;
  /** Change the asset's display colour. */
  setColor?: (color: string) => Promise<unknown>;
  /**
   * ABSENT where the user may not delete this asset — today, a route shared
   * with them through someone else's place. The API's delete is owner-only
   * (`requireOwnedRoute`), so offering
   * the verb removes the row from this phone, parks the push in the outbox as
   * `blocked`, and the next delta pull brings the row back: a destructive
   * action that fails loudly in Sync issues and quietly does nothing.
   *
   * Optional rather than a `readOnly` flag beside it, because the type prevents
   * any surface from rendering the verb without checking.
   */
  delete?: {
    confirmTitle: string;
    confirmBody: string;
    /**
     * Whether the delete reaches the account (and so Logjam Web and other
     * devices), not only this phone. Required, so no kind defaults into the
     * "from device" wording; `assetActions.test.ts` holds each descriptor's.
     */
    synced: boolean;
    /** The place left without a route, for a confirm that covers several. */
    routeOf?: string;
    run: () => Promise<unknown>;
  };
  /**
   * Set on an editable route: the id the map's draw tool reopens. The action
   * itself is navigation, which lives with the screen, not here.
   */
  editableRouteId?: string;
  /**
   * Turn a recording into an editable route. Non-destructive — the recording
   * is untouched — and simplifying is unavoidable: a real recording is
   * thousands of fixes and the cap is MAX_ROUTE_POINTS. Resolves with the
   * point count kept so the caller can say what happened.
   */
  createRouteFrom?: () => Promise<{ name: string; pointCount: number }>;
  /**
   * Link this asset to a place's route slot.
   *
   * An import or a recording is TRACK media (which the API requires for place
   * route attachments) and linking connects the existing standalone media row
   * without duplicating the underlying file.
   */
  attachToPlace?: (placeId: string, replaces?: string) => Promise<unknown>;
  /** What `attachToPlace` needs first: a recording's file, registered. */
  prepareAttach?: () => Promise<unknown>;
  /**
   * Present on a track that can be attached to a trip: "Log a trip" opens the
   * trip form on the track's day, and the track goes with the trip. The track
   * and how to attach it, not a callback, for the reason `editableRouteId` is
   * an id: the form is a sheet of the screen's, not this descriptor's. Absent
   * on a recording with fewer than two points.
   */
  logTrip?: TripTrackSource;
  /**
   * Ways to write this asset out as a file the user keeps, in menu order.
   *
   * A list rather than a single format function, because choices differ by kind:
   * a recording serialises to GPX or KML, while an import hands back the ORIGINAL file
   * it was made from (whatever format that was) plus its derived GeoJSON. The
   * surfaces render whatever is here, so neither has to know which kind it is
   * looking at.
   *
   * Each `run` resolves with the filename written, or NULL when the user backed
   * out of the folder picker — a cancel is not a failure. Routes have their own
   * sheet and do not go through here.
   */
  exports?: { title: string; run: () => Promise<string | null> }[];
  /**
   * The item this asset IS, for the share sheet — present only when the user
   * owns it, absent on anything shared with them (the API refuses, so offering
   * the verb would be a lie, exactly as with `delete` and `rename`).
   *
   * Identity rather than a callback, for the same reason `editableRouteId` is:
   * opening a picker is navigation, and navigation lives with the screen. The
   * two IDs together are what `/shares` needs.
   *
   * Only for kinds the API can share — a device-local file (import, GeoPDF
   * import, region) has nothing on the server to grant access TO, and gets
   * "Send a copy" instead, which is a different and non-revocable promise.
   */
  share?: {
    entityType: SharableEntityType;
    entityId: string;
    /** What the share promises a friend, when the entity type alone can't say. */
    promise?: SharePromiseKind;
  };
  /**
   * Hand this asset to a friend as a FILE, for the kinds that have no server
   * record to grant access to. A different promise from `share` and not a
   * weaker version of it: the recipient keeps the copy, can edit it, and the
   * sender cannot take it back. The two verbs sit next to each other in the
   * same sheet, so neither may borrow the other's words.
   *
   * `resolveFile` yields a file:// URI to upload. A track has no file on disk
   * — it is serialised on demand — so the temporary it writes comes back with
   * a `cleanup`; an import's stored original does not, and must not be
   * deleted.
   */
  sendCopy?: {
    sourceKind: FileSendSourceKind;
    /** What the recipient sees, extension included. */
    filename: string;
    resolveFile: () => Promise<{ uri: string; cleanup?: () => Promise<void> }>;
  };
};

/** The places this phone can see, for a delete confirm to name the one whose
 *  route it takes. */
type SeenPlaces = readonly { id: string; name: string }[];

function placeNameOf(
  places: SeenPlaces | undefined,
  placeId: string | null | undefined,
): string | undefined {
  return places?.find((place) => place.id === placeId)?.name;
}

export function geoPdfActions(geoPdf: GeoPdfImport): AssetActions {
  return {
    locatable: geoPdf.bbox != null,
    resolveBbox: async () => geoPdf.bbox,
    rename: (name) => updateGeoPdfImport(geoPdf.id, { label: name }),
    // The source PDF, not the MBTiles rendered from it: the recipient's own
    // import re-derives tiles on their device, and a tile pyramid is not a
    // thing another app can open. Only once the import finished — a
    // half-written source.pdf is not a file to hand anyone.
    ...(geoPdf.state === "ready"
      ? {
          sendCopy: {
            sourceKind: "import" as const,
            filename: exportFilename(geoPdf.label, "pdf", "import"),
            resolveFile: async () => ({
              uri: `file://${geoPdf.dirPath}/source.pdf`,
            }),
          },
        }
      : {}),
    delete: {
      confirmTitle: t`Delete ${geoPdf.label}?`,
      synced: false,
      confirmBody: t`The imported map is removed from the device.`,
      run: () => deleteGeoPdfImport(geoPdf.id),
    },
  };
}

/** A delete's body and the place it names, from one lookup. */
function losingRouteOf(
  body: string,
  places: SeenPlaces | undefined,
  placeId: string | null | undefined,
): { confirmBody: string; routeOf?: string } {
  const routeOf = placeNameOf(places, placeId);
  return { confirmBody: withRouteLost(body, routeOf), routeOf };
}

/** Extension of the file the user picked, or null on a row with no original. */
function sourceFormatOf(
  imported: VectorImport,
): "gpx" | "kml" | "geojson" | null {
  const lower = imported.sourcePath?.toLowerCase();
  if (!lower) return null;
  if (lower.endsWith(".gpx")) return "gpx";
  if (lower.endsWith(".kml")) return "kml";
  return "geojson";
}

/** The bytes an "Export as GeoJSON" would ship, or null if none are here. */
function geoJsonSource(
  imported: VectorImport,
  sourceFormat: "gpx" | "kml" | "geojson" | null,
): string | null {
  if (sourceFormat === "geojson" && imported.sourcePath)
    return imported.sourcePath;
  return imported.path;
}

export function vectorImportActions(
  imported: VectorImport,
  places?: SeenPlaces,
): AssetActions {
  const sourceFormat = sourceFormatOf(imported);
  // The original, when it is not already GeoJSON. A GeoJSON source collapses
  // into the row below rather than offering the same file twice under two
  // names — and it is the ORIGINAL that survives the collapse, since the
  // derived collection is a re-serialisation of it.
  const originalRow =
    imported.sourcePath && sourceFormat && sourceFormat !== "geojson"
      ? [
          {
            title: t`Export original (${sourceFormat.toUpperCase()})`,
            run: () =>
              exportStoredFile(
                imported.sourcePath!,
                exportFilename(imported.name, sourceFormat, "import"),
              ),
          },
        ]
      : [];
  return {
    locatable: true,
    resolveBbox: async () => imported.bbox,
    // Renaming an import is a change to the FILE, not to this phone's view of
    // it, so it goes through the media row and reaches every device.
    rename: (name) => renameStandaloneMediaLocal(imported.id, name),
    setColor: (color) => recolourStandaloneMediaLocal(imported.id, color),
    exports: [
      ...originalRow,
      // A GeoJSON source ships its own bytes; anything else ships the derived
      // collection, which is all the GeoJSON there is. Withheld entirely when
      // NEITHER is on this phone — a file that synced as a row but has not been
      // downloaded here has nothing to export, and the row that can only fail
      // is absent rather than offered (DESIGN.md).
      ...(geoJsonSource(imported, sourceFormat)
        ? [
            {
              title: t`Export as GeoJSON`,
              run: () =>
                exportStoredFile(
                  geoJsonSource(imported, sourceFormat)!,
                  exportFilename(imported.name, "geojson", "import"),
                ),
            },
          ]
        : []),
    ],
    // The ORIGINAL bytes, never the derived GeoJSON — the derivation is lossy
    // (shared/src/vectorImport.ts keeps only `name` and `coordTimes`), which is
    // the reason originals are kept. A row with no stored original can only
    // offer what it has.
    ...(imported.sourcePath && sourceFormat
      ? {
          sendCopy: {
            sourceKind: "import" as const,
            filename: exportFilename(imported.name, sourceFormat, "import"),
            resolveFile: async () => ({ uri: `file://${imported.sourcePath}` }),
          },
        }
      : {}),
    // Attaching LINKS this file to the place; it does not upload a copy of it.
    // The import stays in Saved, keeps its identity, and survives both being
    // replaced and the place being deleted (see IMPORT_TO_PLACE_PROMISE in
    // routeSlot.ts).
    attachToPlace: (placeId: string, replaces?: string) =>
      linkStandaloneMediaLocal(imported.id, placeId, replaces),
    delete: {
      confirmTitle: t`Delete ${imported.name}?`,
      // Imports sync across devices, so deletion removes the file from the
      // account and therefore from every device.
      synced: true,
      ...losingRouteOf(
        t`This deletes the file from your account, so it goes from Logjam Web and your other devices too.`,
        places,
        imported.linkedPlaceId,
      ),
      run: () => deleteVectorImport(imported.id),
    },
  };
}

/**
 * A recording made on ANOTHER device: a standalone media row with no local
 * track behind it. What needs its points reads them from the file
 * (`tracks/recordingFile.ts`); resuming it needs the phone that made it.
 */
export function remoteTrackActions(
  file: MirrorMedia,
  /** The recordings a trip has been logged from (`useMirrorLoggedTrackIds`). */
  loggedTrackIds?: ReadonlySet<string>,
  places?: SeenPlaces,
): AssetActions {
  const bbox = file.metadata.bbox ?? null;
  const { pointCount } = file.metadata;
  return {
    recorded: recordedFileLabel(file),
    locatable: bbox !== null,
    resolveBbox: async () => bbox,
    rename: (name) => renameStandaloneMediaLocal(file.id, name),
    setColor: (color) => recolourStandaloneMediaLocal(file.id, color),
    exports: (["gpx", "kml"] as const).map((format) => ({
      title: wayVerbLabel(format === "gpx" ? "exportGpx" : "exportKml", "gps"),
      run: () => exportRecordingFile(file, mediaDisplayName(file), format),
    })),
    // The file is already in the account, so linking needs no download. The
    // same floor as a recording made here (`trackActions`).
    ...(pointCount === undefined || pointCount >= MIN_ROUTE_POINTS
      ? {
          attachToPlace: (placeId: string, replaces?: string) =>
            linkStandaloneMediaLocal(file.id, placeId, replaces),
        }
      : {}),
    // The file is a recording of the account's own, so it can go into a trip
    // like one made here: its bytes are fetched once if they are not on the
    // phone (`needsConnection` says so, for the sheet that offers it).
    ...(loggedTrackIds?.has(file.id)
      ? {}
      : {
          logTrip: syncedTrackSource({
            ...file,
            title: mediaDisplayName(file),
          }),
        }),
    delete: {
      confirmTitle: t`Delete ${mediaDisplayName(file)}?`,
      synced: true,
      ...losingRouteOf(
        t`This deletes it from your account, so it goes from Logjam Web and the phone that recorded it too.`,
        places,
        file.linkedType === "place" ? file.linkedId : null,
      ),
      run: () => deleteMediaLocal(file),
    },
  };
}

/**
 * A drawn route. Unlike every other asset here it is a SYNCED record, not a
 * file on this device, so deleting it deletes it everywhere — which the confirm
 * has to say plainly.
 *
 * A route arriving through a place share is read-only: the API refuses the
 * write, so the UI must not offer it.
 */
export function routeActions(
  route: MirrorRoute,
  /**
   * The places this phone can actually see. A route carries its
   * `placeId` raw, so this is what separates "linked to a place shared with
   * me" (removed at the place) from "linked to a place I cannot see, and here
   * on a share of its own" (removable). Omitted — by the surfaces that only
   * need a bbox or an export — means neither Remove nor the place hint is
   * offered.
   */
  places?: SeenPlaces,
): AssetActions {
  const readOnly = route.syncRole === "shared";
  const viaPlaceIds =
    route.placeId && places?.some((place) => place.id === route.placeId)
      ? [route.placeId]
      : [];
  const shareVisibility =
    places === undefined
      ? "owned"
      : sharedRowVisibility({
          syncRole: route.syncRole,
          visibleLinkedPlaceIds: viaPlaceIds,
        });
  return {
    ...(readOnly ? { sharedWithYou: true as const } : {}),
    ...(shareVisibility === "via-place"
      ? { sharedViaPlaceIds: viaPlaceIds }
      : {}),
    ...(shareVisibility === "direct"
      ? {
          removeShare: {
            ...removeConfirmFields("route", route.name),
            run: () => removeSharedEntity("route", route.id),
          },
        }
      : {}),
    locatable: route.points.length > 0,
    resolveBbox: async () =>
      bboxOfPoints(route.points.map(([lon, lat]) => ({ lon, lat }))),
    // One gate for every write verb: a shared route is read-only, so rename,
    // edit and delete are all ABSENT rather than present and refused (see
    // AssetActions.delete). Direction and colour are not verbs here at all —
    // they are controls in the draw tool, reached through `editableRouteId`,
    // and they act on the DRAFT so the open editor and the stored route can
    // never disagree.
    ...(readOnly
      ? {}
      : {
          rename: (name: string) => updateRouteLocal(route.id, { name }),
          editableRouteId: route.id,
          delete: {
            confirmTitle: t`Delete ${route.name}?`,
            synced: true,
            ...losingRouteOf(
              t`The route is removed from every device on your account. This can't be undone.`,
              places,
              route.placeId,
            ),
            run: () => deleteRouteLocal(route.id),
          },
          share: { entityType: "route", entityId: route.id },
        }),
  };
}

export function trackActions(
  track: Track,
  /** The recordings a trip has been logged from (`useMirrorLoggedTrackIds`). */
  loggedTrackIds?: ReadonlySet<string>,
  places?: SeenPlaces,
  /** The account's recording files: a place links the backup, not the track. */
  trackFiles: readonly MirrorMedia[] = [],
): AssetActions {
  const backup = trackFiles.find((file) => file.id === track.mediaId);
  return {
    locatable: track.pointCount > 0,
    // A track's extent isn't stored; derive it from its points on demand.
    resolveBbox: async () => bboxOfPoints(await listTrackPoints(track.id)),
    rename: async (name) => {
      await updateTrack(track.id, { name });
      // The backup carries the name to Logjam Web and other phones.
      if (track.mediaId) await renameStandaloneMediaLocal(track.mediaId, name);
    },
    setColor: async (color) => {
      await updateTrack(track.id, { color });
      if (track.mediaId)
        await recolourStandaloneMediaLocal(track.mediaId, color);
    },
    // Attaching writes the points out as a GPX, which needs a line to write.
    // Not offered again once a trip has been logged from it.
    ...(track.pointCount >= 2 &&
    !(track.mediaId && loggedTrackIds?.has(track.mediaId))
      ? { logTrip: recordedTrackSource(track) }
      : {}),
    // A recording is an observation and stays immutable. It goes on a place as
    // its own file, as on Logjam Web; "Create route from this" makes a
    // SEPARATE, editable route.
    ...(track.pointCount >= MIN_ROUTE_POINTS
      ? {
          prepareAttach: () => ensureRecordingFile(track.id),
          attachToPlace: (placeId: string, replaces?: string) =>
            linkRecordingToPlace(track.id, placeId, replaces),
          createRouteFrom: async () => {
            const fixes = await listTrackPoints(track.id);
            const { points } = simplifyToFit(
              fixes.map(({ lon, lat }): RoutePoint => [lon, lat]),
            );
            const name = t`${track.name} (route)`.slice(
              0,
              ROUTE_NAME_MAX_LENGTH,
            );
            // No anchors: every vertex came from RDP, not from a finger, so
            // there is no "the user placed these" subset to record.
            await createRouteLocal({ name, points, color: track.color });
            return { name, pointCount: points.length };
          },
        }
      : {}),
    // Exported from the STORED fixes, not the cached stats: the file is the
    // recording, gaps and timestamps included, with nothing simplified away.
    // Unlike createRouteFrom this needs no minimum — a one-point GPX is a
    // legal, if dull, file.
    ...(track.pointCount > 0
      ? {
          exports: (["gpx", "kml"] as const).map((format) => ({
            title: wayVerbLabel(
              format === "gpx" ? "exportGpx" : "exportKml",
              "gps",
            ),
            run: async () =>
              exportTrack(
                { name: track.name, points: await listTrackPoints(track.id) },
                format,
              ),
          })),
        }
      : {}),
    // Serialised on demand and NOT filed in the sender's own Imports tab: the
    // GPX exists for this send and nothing else. GPX rather than a choice,
    // because a recording's timestamps are the point and this is the format
    // that carries them everywhere.
    ...(track.pointCount > 0
      ? {
          sendCopy: {
            sourceKind: "track" as const,
            filename: exportFilename(track.name, "gpx", "track"),
            resolveFile: async () => {
              const points = await listTrackPoints(track.id);
              // SCRATCH_DIR, so the file joins the wipe: a serialised
              // recording is precise location history (offline/localStores.ts).
              const uri = await scratchFileUri(`send-${track.id}.gpx`);
              await writeAsStringAsync(
                uri,
                trackPointsToGpx(track.name, points),
              );
              return {
                uri,
                cleanup: () => deleteAsync(uri, { idempotent: true }),
              };
            },
          },
        }
      : {}),
    delete: {
      confirmTitle: t`Delete ${track.name}?`,
      synced: true,
      // A finished recording is backed up to the account as a file; leaving
      // the backup behind would put the same trip straight back in this list as a
      // recorded-elsewhere row, which reads as the delete having failed.
      ...losingRouteOf(
        t`The recorded points and the copy in your account are both deleted, so it goes from Logjam Web and your other devices too. This can't be undone.`,
        places,
        backup?.linkedType === "place" ? backup.linkedId : null,
      ),
      run: () => deleteRecordedTrack(track),
    },
  };
}

/**
 * Delete a recording and its backup together.
 *
 * Order matters: the media row goes FIRST. If that fails the local track
 * survives with its `mediaId` intact and the delete can be retried; the other
 * way round loses the points and leaves an orphan file in the account that
 * nothing on this phone still points at (assetActions.test.ts).
 */
async function deleteRecordedTrack(track: Track): Promise<void> {
  if (track.mediaId) {
    const backup = await getMediaById(track.mediaId);
    if (backup) await deleteMediaLocal(backup);
  }
  await deleteTrack(track.id);
  await deleteSensorLog(track.id);
}
