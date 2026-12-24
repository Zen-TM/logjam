// "Add a way" — every way of filling ONE place's single route slot, in one
// panel.
//
// One panel, rendered from the empty slot AND from the replace path, with all
// five sources. "Way" is this codebase's umbrella word for route-or-track in
// prose and labels — the `Route` and `Track` TYPES stay distinct
// (mobile/AGENTS.md).
//
//   a route you drew   → the Route row is linked (Route.placeId)
//   an import          → the stored import is linked to the place
//   a recorded track   → a Route is CREATED from it and that is linked; the
//                        recording is an observation and is never linked
//   a route file       → parsed, then imported and linked
//   draw on the map    → hands over to the map's pen; the save writes the link
//
// Every one of them may displace an incumbent, and NONE of them decides what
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
import { useCallback, useEffect, useState } from "react";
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
  IMPORT_ERRORS,
  importFailureMessage,
  MEDIA_SIZE_CAPS,
  readRouteFile,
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
import { importVectorSource } from "../imports/vectorImports";
import { updateRouteLocal } from "../sync/outbox";
import { useMirrorRoutes } from "../sync/useSyncQueries";
import { listStandaloneMedia, type MirrorMedia } from "../sync/mirrorStore";
import { listVectorImports, type VectorImport } from "../imports/importsDb";
import { listTracks, type Track } from "../tracks/tracksDb";
import { trackActions, vectorImportActions } from "../saved/assetActions";
import { syncedTrackSource } from "../tracks/tripTrackSource";
import {
  trackSourceWay,
  tripFileWay,
  tripImportWay,
  tripRecordingWay,
  tripRouteWay,
} from "../logs/tripWays";
import { fillRouteSlot } from "./fillRouteSlot";
import {
  IMPORT_TO_PLACE_PROMISE,
  TRACK_TO_ROUTE_PROMISE,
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
};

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
  onInfo,
  onError,
}: {
  /** Null while the place is still being made: a pick is handed to `onStage`
   *  instead of written, and nothing in the slot can be displaced. */
  placeId: string | null;
  placeName: string;
  /** This place's attachments — half of what can be occupying the slot. */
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
  // A trip only: the account's recordings made on another device. A trip takes
  // a copy of the file, so these work like Logjam Web's list.
  const [remoteTracks, setRemoteTracks] = useState<MirrorMedia[]>([]);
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
    listTracks()
      .then((all) => {
        if (!cancelled)
          setTracks(all.filter((track) => track.state === "done"));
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
    if (mode !== "tracks" || !forTrip) return;
    let cancelled = false;
    listStandaloneMedia("track")
      .then((all) => {
        if (!cancelled) setRemoteTracks(all);
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [mode, forTrip]);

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
    ) => {
      if (placeId === null) {
        onStage?.({ label, write: (id) => write(id), discard });
        close();
        return;
      }
      setBusy(true);
      // The write's own sentence, said only once the swap has finished — a
      // toast fired before the incumbent is gone would describe a slot that
      // still holds two things.
      let message = "";
      fillRouteSlot({
        placeName,
        source,
        occupant: routeSlotOccupant(placeId, routes.data ?? [], media),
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
      // and let the extension decide (`readRouteFile`).
      type: "*/*",
      copyToCacheDirectory: true,
    });
    if (result.canceled || result.assets.length === 0) return;
    const asset = result.assets[0];
    // Read before anything is agreed to or written.
    let route;
    try {
      if ((asset.size ?? 0) > MEDIA_SIZE_CAPS.track)
        throw new Error(IMPORT_ERRORS.tooLarge);
      route = readRouteFile(
        asset.name,
        await FileSystem.readAsStringAsync(asset.uri),
      );
    } catch (err) {
      await discardPickedFile(asset.uri);
      onError(importFailureMessage(err, ADD_WAY.copy.failed));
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
      );
      return;
    }
    fill("file", asset.name, async (id, replaces) => {
      const record = await importVectorSource(asset.uri, asset.name);
      await linkStandaloneMediaLocal(record.id, id, replaces);
      return ADD_WAY.copy.fileDone;
    });
  }, [fill, forTrip, onError]);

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
  // .gpx/.kml original, and a recording too short to make a route from, both
  // withhold their descriptor, so neither reaches this list.
  const attachableImports = (imports ?? []).filter((row) =>
    forTrip
      ? tripImportWay(row) != null
      : vectorImportActions(row).attachToPlace != null,
  );
  const convertibleTracks = (tracks ?? []).filter(
    (track) => trackActions(track).createRouteFrom != null,
  );

  // The ones made here are in the list above, under their own name.
  const madeHere = new Set((tracks ?? []).map((track) => track.mediaId));
  const otherDeviceTracks = remoteTracks.filter(
    (file) => !madeHere.has(file.id),
  );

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
              what this slot is for.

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
            subtitle={ADD_WAY.copy.routeSubtitle}
            disabled={busy}
            onPress={() => setMode("routes")}
          />
          {onDrawRoute || drawBlockedReason ? (
            <Row
              icon="draw"
              hue={assetHue.route}
              title={ADD_WAY.copy.drawTitle}
              subtitle={drawBlockedReason ?? ADD_WAY.copy.drawSubtitle}
              disabled={busy || drawBlockedReason !== undefined}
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
              const here = placeId !== null && route.placeId === placeId;
              return (
                <Row
                  key={route.id}
                  title={route.name}
                  subtitle={
                    here
                      ? ADD_WAY.copy.alreadyHere
                      : formatDistanceM(routeLengthM(route.points))
                  }
                  icon={here ? "done" : "route"}
                  hue={here ? theme.accent : assetHue.route}
                  disabled={busy || here}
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
            attachableImports.map((row) => (
              <Row
                key={row.id}
                icon="importedFile"
                hue={row.color}
                title={row.name}
                disabled={busy}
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
                  )
                }
              />
            ))
          )}
        </View>
      ) : null}

      {mode === "tracks" ? (
        <View style={styles.body}>
          <Text style={styles.hint}>
            {forTrip ? TRIP_FORM.copy.wayCopiedHint : TRACK_TO_ROUTE_PROMISE}
          </Text>
          {tracks === null ? (
            <ActivityIndicator color={theme.accent} />
          ) : convertibleTracks.length === 0 &&
            otherDeviceTracks.length === 0 ? (
            <Text style={styles.hint}>{addWayNoTracks("gps")}</Text>
          ) : (
            <>
              {convertibleTracks.length > 0 ? (
                <SectionHeader
                  title={t`${convertibleTracks.length} finished`}
                />
              ) : null}
              {convertibleTracks.map((track) => (
                <Row
                  key={track.id}
                  icon="track"
                  hue={track.color}
                  title={track.name}
                  subtitle={trackSummary(track)}
                  disabled={busy}
                  onPress={() =>
                    fill(
                      "track",
                      track.name,
                      forTrip
                        ? tripRecordingWay(track)
                        : async (id) => {
                            const { name, pointCount } =
                              await trackActions(track).createRouteFrom!(id);
                            // RDP always throws points away; saying how many
                            // survived is what stops the user concluding Logjam
                            // GPS lost their recording.
                            return t`Saved “${name}” — ${pointCount} points — as this place's route.`;
                          },
                    )
                  }
                />
              ))}
              {forTrip && otherDeviceTracks.length > 0 ? (
                <>
                  <SectionHeader title={t`From your other devices`} />
                  {otherDeviceTracks.map((file) => (
                    <Row
                      key={file.id}
                      icon="track"
                      hue={file.color ?? assetHue.track}
                      title={mediaDisplayName(file)}
                      subtitle={
                        file.localDisplayPath === null
                          ? t`Needs a connection to copy`
                          : undefined
                      }
                      disabled={busy}
                      onPress={() => {
                        const way = trackSourceWay(
                          syncedTrackSource({
                            ...file,
                            title: mediaDisplayName(file),
                          }),
                        );
                        fill("track", way.label, way.write);
                      }}
                    />
                  ))}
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
