// "Add a way" — every way of adding one to ONE place, in one panel with all
// five sources. "Way" is this codebase's umbrella word for route-or-track in
// prose and labels — the `Route` and `Track` TYPES stay distinct
// (mobile/AGENTS.md).
//
//   a route you drew   → the Route row is linked (Route.placeId)
//   an import          → routes made from its file
//   a recorded track   → routes made from its points, or from its file when it
//                        was made on another device
//   a route file       → parsed, routes made from it; never imported or sent
//   draw on the map    → hands over to the map's pen; the save writes the link
//
// A place takes routes and never a file (`placeRoutes.ts`). On a trip every
// source but the pen is a copy of its file (`logs/tripWays.ts`).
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
  addPlaceRoutes,
  fileRoutes,
  IMPORT_TO_PLACE_PROMISE,
  parseVectorImport,
  routesAdded,
  type NewPlaceRoute,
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
import { discardPickedFile } from "../sync/mediaUpload";
import { readPickedRouteFile } from "./pickedRouteFile";
import { addRoutesToPlace } from "./placeRoutes";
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
  /** How many routes it puts on the place; absent on a trip's. */
  routeCount?: number;
};

const NONE_STAGED: readonly StagedWay[] = [];
const NONE_MEDIA: MirrorMedia[] = [];

export function AddWaySheet({
  placeId,
  media = NONE_MEDIA,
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
   *  instead of written. */
  placeId: string | null;
  /** For a trip, the files it already has. */
  media?: MirrorMedia[];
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

  /** How many routes the place being made has staged. */
  const stagedRoutes = staged.reduce(
    (sum, way) => sum + (way.routeCount ?? 0),
    0,
  );

  // Close FIRST: a Toast is a plain view at the screen root and renders UNDER
  // an open sheet, so a failure reported with this one still up is a failure
  // the user never sees.
  const failed = useCallback(
    (err: unknown) => {
      console.error(err);
      close();
      onError(wayFailureMessage(err));
    },
    [close, onError],
  );

  /** THE write: now, or held for a place not made yet. */
  const fill = useCallback(
    async (way: StagedWay) => {
      if (placeId === null) {
        onStage?.(way);
        close();
        return;
      }
      setBusy(true);
      await way
        .write(placeId)
        .then((said) => {
          onInfo(said);
          close();
        })
        .catch(failed)
        .finally(() => setBusy(false));
    },
    [placeId, close, failed, onInfo, onStage],
  );

  /** Put on the place the routes `read` makes, all of them or none. */
  const fillRoutes = useCallback(
    (label: string, read: () => Promise<NewPlaceRoute[]>) => {
      setBusy(true);
      read()
        .then(async (drafts) => {
          // A place not made yet is counted here, while nothing is written.
          if (placeId === null)
            await addPlaceRoutes({
              drafts,
              held: stagedRoutes,
              create: async () => null,
              remove: async () => {},
            });
          await fill({
            label,
            routeCount: drafts.length,
            write: async (id) =>
              routesAdded(await addRoutesToPlace(id, drafts)),
          });
        })
        .catch(failed)
        .finally(() => setBusy(false));
    },
    [placeId, stagedRoutes, fill, failed],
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
    if (forTrip) {
      if (isWayOnTrip(route.copy, onTrip)) {
        await discardPickedFile(asset.uri);
        onError(ADD_WAY.copy.alreadyOnTrip);
        return;
      }
      // A trip's file is its own copy: nothing is imported into Saved.
      fill({
        label: asset.name,
        write: tripFileWay({
          uri: asset.uri,
          mimeType: route.mediaType,
          fileName: route.fileName,
        }),
        // The picker's cache copy, until Save hands it to the upload.
        discard: () => discardPickedFile(asset.uri),
        copy: route.copy,
      });
      return;
    }
    // Only its lines are kept: the file is read, then thrown away.
    const text = route.copy.text ?? "";
    await discardPickedFile(asset.uri);
    fillRoutes(asset.name, async () =>
      fileRoutes(
        parseVectorImport(route.fileName, text),
        asset.name.replace(/\.[^.]+$/, ""),
      ),
    );
  }, [fill, fillRoutes, forTrip, onError, onTrip]);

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
  // route file original, and a recording too short to make a line worth
  // having, both stay off their list.
  const attachableImports = (imports ?? []).filter((row) =>
    forTrip
      ? tripImportWay(row) != null
      : vectorImportActions(row).placeRoutes != null,
  );
  const localTracks = (tracks ?? []).filter(
    (track) =>
      track.state === "done" && trackActions(track).placeRoutes != null,
  );

  // The ones made here are in the list above, under their own name.
  const madeHere = new Set((tracks ?? []).map((track) => track.mediaId));
  const otherDeviceTracks = trackFiles.filter(
    (file) =>
      !madeHere.has(file.id) && remoteTrackActions(file).placeRoutes != null,
  );

  // A place not made yet holds what is staged for it.
  const routesFull =
    !forTrip &&
    (placeId === null
      ? stagedRoutes
      : (routes.data ?? []).filter((route) => route.placeId === placeId)
          .length) >= MAX_ROUTES_PER_PLACE;
  const drawBlocked = routesFull ? ADD_WAY.copy.routesFull : drawBlockedReason;

  /** A route already on the place, or a way already on the trip: shown done. */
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
            subtitle={
              routesFull ? ADD_WAY.copy.routesFull : ADD_WAY.copy.trackSubtitle
            }
            disabled={busy || routesFull}
            onPress={() => setMode("tracks")}
          />
          <Row
            icon="importedFile"
            hue={assetHue.import}
            title={ADD_WAY.copy.importTitle}
            subtitle={
              routesFull ? ADD_WAY.copy.routesFull : addWayImportSubtitle("gps")
            }
            disabled={busy || routesFull}
            onPress={() => setMode("imports")}
          />
          <Row
            icon="importedFile"
            hue={assetHue.import}
            title={addWayFileRow("gps").title}
            subtitle={
              routesFull
                ? ADD_WAY.copy.routesFull
                : addWayFileRow("gps").subtitle
            }
            disabled={busy || routesFull}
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
                      forTrip
                        ? {
                            label: route.name,
                            write: tripRouteWay(route),
                            copy,
                            routeId: route.id,
                          }
                        : {
                            label: route.name,
                            routeId: route.id,
                            routeCount: 1,
                            write: async (id) => {
                              await updateRouteLocal(route.id, { placeId: id });
                              return ADD_WAY.copy.routeDone;
                            },
                          },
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
              const done = doneWords(false, () => copy ?? null);
              return (
                <Row
                  key={row.id}
                  icon={done ? "done" : "importedFile"}
                  hue={done ? theme.accent : row.color}
                  title={row.name}
                  subtitle={done}
                  disabled={busy || routesFull || done !== undefined}
                  onPress={() =>
                    forTrip
                      ? fill({
                          label: row.name,
                          write: tripImportWay(row)!,
                          copy,
                        })
                      : fillRoutes(
                          row.name,
                          vectorImportActions(row).placeRoutes!,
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
                  doneWords(false, () => copy) ??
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
                      forTrip
                        ? fill({
                            label: track.name,
                            write: tripRecordingWay(track),
                            copy,
                          })
                        : fillRoutes(
                            track.name,
                            trackActions(track).placeRoutes!,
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
                    const done = doneWords(false, () => copy);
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
                            fillRoutes(
                              mediaDisplayName(file),
                              remoteTrackActions(file).placeRoutes!,
                            );
                            return;
                          }
                          const way = trackSourceWay(
                            syncedTrackSource({
                              ...file,
                              title: mediaDisplayName(file),
                            }),
                          );
                          fill(way);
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
