// "Add a way" — every way of adding one to ONE place, in one panel with all
// five sources. "Way" is this codebase's umbrella word for route-or-track in
// prose and labels — the `Route` and `Track` TYPES stay distinct
// (mobile/AGENTS.md).
//
//   a route you drew   → the Route row is linked (Route.placeId)
//   an import          → the stored import is linked to the place
//   a recorded track   → its account file is linked, registered first if it
//                        has none yet (`linkRecordingToPlace`)
//   a route file       → parsed, then imported and linked
//   draw on the map    → hands over to the map's pen; the save writes the link
//
// Every one of them may displace the place's route file, and NONE of them decides what
// that costs: `routeSlot.ts` owns the occupant, the sentence and the write
// order, and `fillRouteSlot.ts` is the only thing that acts on them. The
// confirm happens at the moment of the WRITE, not when the source is picked —
// three of the five have not chosen a file yet at that point, and confirming a
// deletion the user can still back out of is how a file goes missing.
//
// Each list is a SUB-MODE of this sheet, never a second sheet (DESIGN.md),
// and every sub-mode resets on the sheet's OPEN edge, because the place screen
// closes it from outside.
//
// PRIVACY: nothing here logs a filename, a place name or a coordinate; the
// error paths carry our own copy.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import {
  ADD_WAY,
  mediaDisplayName,
  addWayFileRow,
  addWayImportSubtitle,
  addWayNoImports,
  addWayNoTracks,
  attachableRoutes,
  MAX_ROUTES_PER_PLACE,
  importFailureMessage,
  isWayOnTrip,
  mediaCategory,
  recordedFileLabel,
  routeTripFile,
  formatDistanceM,
  formatDurationMs,
  routeLengthM,
  routesMatching,
  TRIP_FORM,
  wayFailureMessage,
  t,
} from "@logjam/shared";

import { spacing, makeStyles, useTheme, useHues, muted } from "../theme";
import { BottomSheet, Row, SectionHeader, TextField } from "../ui";
import {
  discardPickedFile,
  linkStandaloneMediaLocal,
} from "../sync/mediaUpload";
import { readPickedRouteFile } from "./pickedRouteFile";
import { importVectorSource } from "../imports/vectorImports";
import { updateRouteLocal } from "../sync/outbox";
import { useMirrorRoutes } from "../sync/useSyncQueries";
import { listStandaloneMedia, type MirrorMedia } from "../sync/mirrorStore";
import { listVectorImports, type VectorImport } from "../imports/importsDb";
import { listTrackPoints, listTracks, type Track } from "../tracks/tracksDb";
import { recordedTripFile } from "../tracks/attachRecordedTrack";
import {
  remoteTrackActions,
  trackActions,
  vectorImportActions,
} from "../saved/assetActions";
import {
  recordedTrackSource,
  syncedTrackSource,
} from "../tracks/tripTrackSource";
import {
  recordingCopy,
  trackSourceWay,
  tripFileWay,
  tripImportWay,
  tripRecordingWay,
  tripRouteWay,
  type TripCopy,
} from "../logs/tripWays";
import { fillRouteSlot } from "./fillRouteSlot";
import {
  IMPORT_TO_PLACE_PROMISE,
  canTakeFile,
  offersRecording,
  routeSlotOccupant,
  type WaySource,
} from "./routeSlot";

type Mode = "sources" | "routes" | "imports" | "tracks";

/**
 * A way chosen for a place that does not exist yet: the Add-a-place form holds
 * it and runs `write` with the new place's id once the place is queued, so
 * cancelling the form leaves nothing behind.
 */
export type StagedWay = {
  /** What the form shows for it: a route, recording or file name. */
  label: string;
  write: (placeId: string) => Promise<string>;
  /** Frees what the pick holds until it is written (a picker's cache file).
   *  Called when the way is removed, swapped or the form is cancelled. */
  discard?: () => Promise<void>;
  /** A trip's way: what its copy will be, so it is not picked twice. */
  copy?: TripCopy;
  /** A drawn route's id; absent for a file way. */
  routeId?: string;
};

const NONE_STAGED: readonly StagedWay[] = [];

export function AddWaySheet({
  placeId,
  placeName,
  media,
  visible,
  onClose,
  onClosed,
  onDrawRoute,
  drawBlockedReason,
  onStage,
  forTrip = false,
  staged = NONE_STAGED,
  onInfo,
  onError,
}: {
  /** Null while the place is still being made: a pick is handed to `onStage`
   *  instead of written, and nothing on a place can be displaced. */
  placeId: string | null;
  placeName: string;
  /** This place's attachments — where its route file is — or,
   *  for a trip, what it already has. */
  media: MirrorMedia[];
  visible: boolean;
  onClose: () => void;
  /** The sheet has finished closing and any picker it parked has settled. */
  onClosed?: () => void;
  /** Arm the map's pen for this place. Absent when the host has no map. */
  onDrawRoute?: () => void;
  /** Why the pen cannot be taken up from here: the row stays, saying so. */
  drawBlockedReason?: string;
  onStage?: (way: StagedWay) => void;
  /** The way is for a trip being logged, not a place: every source stages a
   *  COPY of its file (`tripWays.ts`), and there is no pen. `placeId` is null. */
  forTrip?: boolean;
  /** The ways the trip form holds and has not saved yet. */
  staged?: readonly StagedWay[];
  onInfo: (message: string) => void;
  onError: (message: string) => void;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  const [mode, setMode] = useState<Mode>("sources");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [imports, setImports] = useState<VectorImport[] | null>(null);
  const [tracks, setTracks] = useState<Track[] | null>(null);
  // Every recording in the account, those made on other devices included: the
  // list Logjam Web offers.
  const [trackFiles, setTrackFiles] = useState<MirrorMedia[]>([]);
  // The trip's route files, with their content where this phone has it.
  const [copies, setCopies] = useState<TripCopy[]>([]);
  // A recording with no account file yet is copied without naming itself, so
  // the trip's copy of it is matched as the file it would be. By track id.
  const [unbacked, setUnbacked] = useState<ReadonlyMap<string, TripCopy>>(
    new Map(),
  );
  /**
   * Work deferred until this sheet has fully closed. A system picker launched
   * from inside an open Modal can never attach its own window, and its promise
   * simply never settles — the button looks dead (DESIGN.md).
   */
  const [pending, setPending] = useState<null | (() => Promise<void>)>(null);

  const routes = useMirrorRoutes();

  // Sub-modes reset on the OPEN edge, not only in this sheet's own close: the
  // place screen drops it from outside (a delete, a navigation), and none of
  // those run `close()`. Without this the next open lands in the last list.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setMode("sources");
      setQuery("");
    }
  }

  // Loaded when their list opens, not on mount — this sheet is mounted for the
  // whole life of the place screen and most visits never add a way.
  useEffect(() => {
    if (mode !== "imports") return;
    let cancelled = false;
    listVectorImports()
      .then((all) => {
        if (!cancelled) setImports(all);
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!cancelled) setImports([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== "tracks") return;
    let cancelled = false;
    // Together: a local row is filtered by where its file is linked.
    Promise.all([listTracks(), listStandaloneMedia("track")])
      .then(([local, files]) => {
        if (cancelled) return;
        setTracks(local);
        setTrackFiles(files);
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!cancelled) setTracks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (!forTrip || !tracks) return;
    let cancelled = false;
    Promise.all(
      tracks
        .filter((track) => !track.mediaId && track.state === "done")
        .map(
          async (track) =>
            [
              track.id,
              recordedTripFile(track.name, await listTrackPoints(track.id)),
            ] as const,
        ),
    )
      .then((next) => {
        if (!cancelled) setUnbacked(new Map(next));
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [forTrip, tracks]);

  useEffect(() => {
    if (!visible || !forTrip) return;
    let cancelled = false;
    Promise.all(
      media
        .filter((item) => mediaCategory(item.mediaType) === "track")
        .map(async (item) => ({
          filename: item.filename ?? "",
          sizeBytes: item.fileSizeBytes ?? 0,
          sourceMediaId: item.sourceMediaId,
          text: item.localDisplayPath
            ? await FileSystem.readAsStringAsync(item.localDisplayPath).catch(
                () => undefined,
              )
            : undefined,
        })),
    )
      .then((next) => {
        // Same state for none after none: a caller's `?? []` is a new array
        // each render, and a new state for it would run this again for ever.
        if (!cancelled)
          setCopies((held) => (held.length + next.length ? next : held));
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [visible, forTrip, media]);

  const onTrip = useMemo(
    () => [...copies, ...staged.flatMap((way) => way.copy ?? [])],
    [copies, staged],
  );

  const close = useCallback(() => {
    setMode("sources");
    onClose();
  }, [onClose]);

  /**
   * THE write. Confirm what the incumbent's displacement costs, swap in the
   * documented order, then say what happened — once, for every source.
   */
  const fill = useCallback(
    (
      source: WaySource,
      label: string,
      write: (placeId: string, replaces?: string) => Promise<string>,
      discard?: () => Promise<void>,
      copy?: TripCopy,
      prepare?: () => Promise<unknown>,
      routeId?: string,
    ) => {
      if (placeId === null) {
        onStage?.({ label, write: (id) => write(id), discard, copy, routeId });
        close();
        return;
      }
      setBusy(true);
      // The write's own sentence, said only once the swap has finished — a
      // toast fired before the incumbent is gone would describe a place that
      // still holds two files.
      let message = "";
      fillRouteSlot({
        placeName,
        source,
        occupant: routeSlotOccupant(placeId, media),
        routesHeld: (routes.data ?? []).filter(
          (route) => route.placeId === placeId,
        ).length,
        prepare,
        write: (replaces) =>
          write(placeId, replaces).then((said) => {
            message = said;
          }),
      })
        .then((filled) => {
          if (!filled) return;
          onInfo(message);
          close();
        })
        .catch((err: unknown) => {
          console.error(err);
          // Close FIRST: a Toast is a plain view at the screen root and renders
          // UNDER an open sheet, so a failure reported with this one still up
          // is a failure the user never sees.
          close();
          onError(wayFailureMessage(err));
        })
        .finally(() => setBusy(false));
    },
    [placeId, placeName, close, media, onError, onInfo, onStage, routes.data],
  );

  /** Close first, then run — every system picker needs a window of its own. */
  const runAfterSheet = useCallback(
    (job: () => Promise<void>) => {
      setPending(() => job);
      close();
    },
    [close],
  );

  const pickFile = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({
      // Android reports a route file's type inconsistently, so accept anything
      // and let the extension decide (`readPickedRouteFile`).
      type: "*/*",
      copyToCacheDirectory: true,
    });
    if (result.canceled || result.assets.length === 0) return;
    const asset = result.assets[0];
    // Read before anything is agreed to or written.
    let route;
    try {
      route = await readPickedRouteFile(asset);
    } catch (err) {
      await discardPickedFile(asset.uri);
      onError(
        importFailureMessage(
          err,
          forTrip ? ADD_WAY.copy.tripFailed : ADD_WAY.copy.failed,
        ),
      );
      return;
    }
    // The confirm comes AFTER the file is chosen: a user who backs out of the
    // picker must not have agreed to displace anything.
    //
    // A picked file becomes an IMPORT and is then linked, rather than being
    // uploaded straight onto the place. One kind of file, one row, one place
    // it lives — it appears in Saved like every other import, survives being
    // replaced here, and can be put on another place later.
    if (forTrip) {
      if (isWayOnTrip(route.copy, onTrip)) {
        await discardPickedFile(asset.uri);
        onError(ADD_WAY.copy.alreadyOnTrip);
        return;
      }
      // A trip's file is its own copy: nothing is imported into Saved.
      fill(
        "file",
        asset.name,
        tripFileWay({
          uri: asset.uri,
          mimeType: route.mediaType,
          fileName: route.fileName,
        }),
        // The picker's cache copy, until Save hands it to the upload.
        () => discardPickedFile(asset.uri),
        route.copy,
      );
      return;
    }
    fill("file", asset.name, async (id, replaces) => {
      const record = await importVectorSource(asset.uri, asset.name);
      await linkStandaloneMediaLocal(record.id, id, replaces);
      return ADD_WAY.copy.fileDone;
    });
  }, [fill, forTrip, onError, onTrip]);

  // A route shared with you belongs to someone else; the API refuses the
  // write, so it must not be offered. (A trip's copy of its line is fine, but
  // the place's sharee is not the trip's, so the same rule keeps it simple.)
  const ownRoutes = (routes.data ?? []).filter(
    (route) => route.syncRole !== "shared",
  );
  const drawnRoutes = forTrip
    ? routesMatching(ownRoutes, query)
    : attachableRoutes(ownRoutes, placeId ?? "", query);

  // A verb that can only refuse is absent (DESIGN.md): an import with no
  // route file original, and a recording with no file and too short to make one
  // worth having, both stay off their list.
  const attachableImports = (imports ?? []).filter((row) =>
    forTrip
      ? tripImportWay(row) != null
      : vectorImportActions(row).attachToPlace != null &&
        canTakeFile(row.linkedPlaceId, placeId),
  );
  const fileById = new Map(trackFiles.map((file) => [file.id, file]));
  const localTracks = (tracks ?? []).filter((track) => {
    if (track.state !== "done") return false;
    const canAttach = trackActions(track).attachToPlace != null;
    const file = track.mediaId ? fileById.get(track.mediaId) : undefined;
    return forTrip ? canAttach : offersRecording(canAttach, file, placeId);
  });

  // The ones made here are in the list above, under their own name.
  const madeHere = new Set((tracks ?? []).map((track) => track.mediaId));
  const otherDeviceTracks = trackFiles.filter(
    (file) =>
      !madeHere.has(file.id) &&
      remoteTrackActions(file).attachToPlace != null &&
      (forTrip || canTakeFile(file.linkedId, placeId)),
  );

  // A place not made yet holds what is staged for it.
  const routesFull =
    !forTrip &&
    (placeId === null
      ? staged.filter((way) => way.routeId !== undefined).length
      : (routes.data ?? []).filter((route) => route.placeId === placeId)
          .length) >= MAX_ROUTES_PER_PLACE;
  const drawBlocked = routesFull ? ADD_WAY.copy.routesFull : drawBlockedReason;

  /** A row already on the place, or already on the trip: shown done. */
  const doneWords = (linkedHere: boolean, copy: () => TripCopy | null) => {
    if (!forTrip) return linkedHere ? ADD_WAY.copy.alreadyHere : undefined;
    const way = copy();
    return way && isWayOnTrip(way, onTrip)
      ? ADD_WAY.copy.alreadyOnTrip
      : undefined;
  };

  return (
    <BottomSheet
      visible={visible}
      // Search only: nothing typed to lose.
      discard={null}
      // A sub-mode backs out to the source list, not out of the sheet.
      onClose={mode === "sources" ? close : () => setMode("sources")}
      onBack={mode === "sources" ? undefined : () => setMode("sources")}
      onClosed={() => {
        const job = pending;
        if (!job) {
          onClosed?.();
          return;
        }
        setPending(null);
        // A picker flow can reject (a cancelled folder grant, a failed read);
        // unhandled here it was an unhandled rejection and the row looked dead.
        void job()
          .catch((err: unknown) => {
            console.error(err);
            onError(t`Couldn't finish that. Try again.`);
          })
          .finally(() => onClosed?.());
      }}
      title={
        mode === "routes"
          ? ADD_WAY.copy.routeTitle
          : mode === "imports"
            ? ADD_WAY.copy.importTitle
            : mode === "tracks"
              ? ADD_WAY.copy.trackTitle
              : ADD_WAY.copy.title
      }
      header={
        mode === "routes" ? (
          <View style={styles.header}>
            <TextField
              label={ADD_WAY.copy.findRoute}
              value={query}
              onChangeText={setQuery}
            />
          </View>
        ) : undefined
      }
    >
      {mode === "sources" ? (
        <View style={styles.body}>
          {/* ORDER IS "what you already have", then "go and get one": the
              three things already on the phone, then the file picker, then the
              pen. Within the first three, most-likely-first — a drawn route is
              what this is for.

              The two FILE rows share one glyph and one hue on purpose: they
              are the same kind of object, and now that they sit together the
              repeated icon reads as a pair rather than as a mistake. The
              labels carry the whole difference — one picks from what is
              already in Saved, the other opens the system picker — so they
              have to stay plainly distinct. */}
          <Row
            icon="route"
            hue={assetHue.route}
            title={ADD_WAY.copy.routeTitle}
            subtitle={
              routesFull ? ADD_WAY.copy.routesFull : ADD_WAY.copy.routeSubtitle
            }
            disabled={busy || routesFull}
            onPress={() => setMode("routes")}
          />
          {onDrawRoute || drawBlocked ? (
            <Row
              icon="draw"
              hue={assetHue.route}
              title={ADD_WAY.copy.drawTitle}
              subtitle={drawBlocked ?? ADD_WAY.copy.drawSubtitle}
              disabled={busy || drawBlocked !== undefined}
              onPress={() => {
                close();
                onDrawRoute?.();
              }}
            />
          ) : null}
          <Row
            icon="track"
            hue={assetHue.track}
            title={ADD_WAY.copy.trackTitle}
            subtitle={ADD_WAY.copy.trackSubtitle}
            disabled={busy}
            onPress={() => setMode("tracks")}
          />
          <Row
            icon="importedFile"
            hue={assetHue.import}
            title={ADD_WAY.copy.importTitle}
            subtitle={addWayImportSubtitle("gps")}
            disabled={busy}
            onPress={() => setMode("imports")}
          />
          <Row
            icon="importedFile"
            hue={assetHue.import}
            title={addWayFileRow("gps", forTrip ? "trip" : "place").title}
            subtitle={addWayFileRow("gps", forTrip ? "trip" : "place").subtitle}
            disabled={busy}
            onPress={() => runAfterSheet(pickFile)}
          />
          {busy ? <ActivityIndicator color={theme.accent} /> : null}
        </View>
      ) : null}

      {mode === "routes" ? (
        <View style={styles.body}>
          {drawnRoutes.length === 0 ? (
            <Text style={styles.hint}>
              {query ? ADD_WAY.copy.noRouteMatch : ADD_WAY.copy.noRoutes}
            </Text>
          ) : (
            drawnRoutes.map((route) => {
              const copy = forTrip ? routeTripFile(route) : undefined;
              const done = doneWords(
                placeId !== null && route.placeId === placeId,
                () => copy ?? null,
              );
              return (
                <Row
                  key={route.id}
                  title={route.name}
                  subtitle={done ?? formatDistanceM(routeLengthM(route.points))}
                  icon={done ? "done" : "route"}
                  hue={done ? theme.accent : assetHue.route}
                  disabled={busy || done !== undefined}
                  onPress={() =>
                    fill(
                      "route",
                      route.name,
                      forTrip
                        ? tripRouteWay(route)
                        : async (id) => {
                            await updateRouteLocal(route.id, { placeId: id });
                            return ADD_WAY.copy.routeDone;
                          },
                      undefined,
                      copy,
                      undefined,
                      route.id,
                    )
                  }
                />
              );
            })
          )}
        </View>
      ) : null}

      {mode === "imports" ? (
        <View style={styles.body}>
          <Text style={styles.hint}>
            {forTrip ? TRIP_FORM.copy.wayCopiedHint : IMPORT_TO_PLACE_PROMISE}
          </Text>
          {imports === null ? (
            <ActivityIndicator color={theme.accent} />
          ) : attachableImports.length === 0 ? (
            <Text style={styles.hint}>{addWayNoImports("gps")}</Text>
          ) : (
            attachableImports.map((row) => {
              const original = forTrip
                ? vectorImportActions(row).sendCopy
                : undefined;
              const copy = original && {
                filename: original.filename,
                sizeBytes: row.sizeBytes,
              };
              const done = doneWords(
                placeId !== null && row.linkedPlaceId === placeId,
                () => copy ?? null,
              );
              return (
                <Row
                  key={row.id}
                  icon={done ? "done" : "importedFile"}
                  hue={done ? theme.accent : row.color}
                  title={row.name}
                  subtitle={done}
                  disabled={busy || done !== undefined}
                  onPress={() =>
                    fill(
                      "import",
                      row.name,
                      forTrip
                        ? tripImportWay(row)!
                        : async (id, replaces) => {
                            await vectorImportActions(row).attachToPlace!(
                              id,
                              replaces,
                            );
                            return ADD_WAY.copy.linkedDone;
                          },
                      undefined,
                      copy,
                    )
                  }
                />
              );
            })
          )}
        </View>
      ) : null}

      {mode === "tracks" ? (
        <View style={styles.body}>
          <Text style={styles.hint}>
            {forTrip ? TRIP_FORM.copy.wayCopiedHint : IMPORT_TO_PLACE_PROMISE}
          </Text>
          {tracks === null ? (
            <ActivityIndicator color={theme.accent} />
          ) : localTracks.length === 0 && otherDeviceTracks.length === 0 ? (
            <Text style={styles.hint}>{addWayNoTracks("gps")}</Text>
          ) : (
            <>
              {localTracks.length > 0 ? (
                <SectionHeader title={t`${localTracks.length} finished`} />
              ) : null}
              {localTracks.map((track) => {
                const copy = recordingCopy(
                  recordedTrackSource(track).sourceMediaId,
                );
                const file = unbacked.get(track.id);
                const done =
                  doneWords(
                    placeId !== null &&
                      fileById.get(track.mediaId ?? "")?.linkedId === placeId,
                    () => copy,
                  ) ??
                  (file && doneWords(false, () => file));
                return (
                  <Row
                    key={track.id}
                    icon={done ? "done" : "track"}
                    hue={done ? theme.accent : track.color}
                    title={track.name}
                    subtitle={done ?? trackSummary(track)}
                    disabled={busy || done !== undefined}
                    onPress={() =>
                      fill(
                        "track",
                        track.name,
                        forTrip
                          ? tripRecordingWay(track)
                          : async (id, replaces) => {
                              await trackActions(track).attachToPlace!(
                                id,
                                replaces,
                              );
                              return ADD_WAY.copy.linkedDone;
                            },
                        undefined,
                        copy,
                        forTrip ? undefined : trackActions(track).prepareAttach,
                      )
                    }
                  />
                );
              })}
              {otherDeviceTracks.length > 0 ? (
                <>
                  <SectionHeader title={t`From your other devices`} />
                  {otherDeviceTracks.map((file) => {
                    const copy = recordingCopy(file.id);
                    const done = doneWords(
                      placeId !== null && file.linkedId === placeId,
                      () => copy,
                    );
                    return (
                      <Row
                        key={file.id}
                        icon={done ? "done" : "track"}
                        hue={
                          done ? theme.accent : (file.color ?? assetHue.track)
                        }
                        title={mediaDisplayName(file)}
                        subtitle={
                          done ??
                          (forTrip && file.localDisplayPath === null
                            ? t`Needs a connection to copy`
                            : (recordedFileLabel(file) ?? undefined))
                        }
                        disabled={busy || done !== undefined}
                        onPress={() => {
                          if (!forTrip) {
                            fill(
                              "track",
                              mediaDisplayName(file),
                              async (id, replaces) => {
                                await remoteTrackActions(file).attachToPlace!(
                                  id,
                                  replaces,
                                );
                                return ADD_WAY.copy.linkedDone;
                              },
                            );
                            return;
                          }
                          const way = trackSourceWay(
                            syncedTrackSource({
                              ...file,
                              title: mediaDisplayName(file),
                            }),
                          );
                          fill(
                            "track",
                            way.label,
                            way.write,
                            undefined,
                            way.copy,
                          );
                        }}
                      />
                    );
                  })}
                </>
              ) : null}
            </>
          )}
        </View>
      ) : null}
    </BottomSheet>
  );
}

function trackSummary(track: Track): string {
  return `${formatDistanceM(track.distanceM)} · ${formatDurationMs(track.durationMs)}`;
}

const useStyles = makeStyles((theme, textRole) => ({
  header: { gap: spacing(1) },
  body: { gap: spacing(1) },
  hint: { ...muted(theme, textRole.meta) },
}));
