// The verb list for one recorded track, rendered from `trackActions` — the
// sheet the map opens when a track line is tapped AND the sheet behind Saved's
// three-dots.
//
// ONE component for both, same shape and same reason as RouteOptionsSheet: the
// actions have one definition in saved/assetActions.ts, and a track reached
// from the map must not be a lesser object than one reached from Saved
// (DESIGN.md). Rename, Send a copy and the stats are sub-modes of THIS
// sheet rather than second sheets (§6: never open a second sheet — swap the
// content), so no caller can be the surface that forgot one.
//
// `onShowOnMap` is the ONE row that is Saved-only: on the map you are already
// looking at the line you tapped.
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  abandonConfirm,
  climbFromProfile,
  messageFromError,
  TRACK_COLORS,
  trackColorName,
  wayVerbIcon,
  wayVerbLabel,
  type TrackPass,
  ELEVATION_TRACK_MAX_SAMPLES,
  plural,
  t,
  recordedLabel,
} from "@logjam/shared";

import { spacing, makeStyles, useTheme, useHues, muted } from "../theme";
import {
  BottomSheet,
  closedSheet,
  confirm,
  RenameForm,
  Row,
  ColourField,
} from "../ui";
import { trackActions } from "../saved/assetActions";
import { useMirrorLoggedTrackIds } from "../sync/useSyncQueries";
import { usePlacePicker } from "../places/usePlacePicker";
import type { Bbox } from "../saved/bboxOfPoints";
import { ExportUnsupportedError, savedMessage } from "../fileExport";
import { type Track } from "./tracksDb";
import type { TripTrackSource } from "./tripTrackSource";
import { useSharePanel, useShareRowProps } from "../sharing/SharePanel";
import { useConnectivity } from "../map/connectivity";
import { useElevationProfile } from "../map/useElevationProfile";
import { passedHereText } from "./passedHere";
import { storeTrackClimb } from "./trackClimb";
import { TrackStatsBody } from "./TrackStatsBody";
import { useTrackDetail } from "./useTrackDetail";

export function TrackOptionsSheet({
  track,
  visible,
  onClose,
  onShowOnMap,
  passes,
  onContinueRecording,
  onLogTrip,
  onInfo,
  onError,
}: {
  track: Track | null;
  visible: boolean;
  onClose: () => void;
  /**
   * Fly the map to this track. Saved-only — the map surface omits it, because
   * the user got here by tapping the line and is already looking at it
   * (DESIGN.md: "View on map" is the one row the two surfaces differ by).
   */
  onShowOnMap?: (bbox: Bbox) => void;
  /**
   * When this track was at the spot tapped to open the sheet. Map-only, for
   * the same reason: Saved opens a track without pointing at any part of it.
   */
  passes?: readonly TrackPass[];
  /**
   * Pick this recording back up. Owned by the MAP rather than by this sheet
   * because starting a recorder needs the location permission prompt, which
   * cannot be raised from an open sheet (DESIGN.md — the bug that made
   * "Take photo" look dead), and because the map is what has to enter
   * recording mode afterwards.
   */
  onContinueRecording: (track: Track) => void;
  /**
   * Open the trip form with this track in it. The caller's, as a place's
   * "Log a trip here" is: the form is a sheet of its own, so this one closes
   * and the screen opens that one. Required, so a surface cannot forget it.
   */
  onLogTrip: (track: TripTrackSource) => void;
  onInfo: (message: string) => void;
  onError: (message: string) => void;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  const [renaming, setRenaming] = useState(false);
  const [renameDirty, setRenameDirty] = useState(false);
  const [showingStats, setShowingStats] = useState(false);
  const [attaching, setAttaching] = useState(false);
  // Rendered in this sheet rather than handed to the caller: this component is
  // the map's track options as well as Saved's, and a callback would have
  // given the verb only to whichever surface remembered to pass it.
  const [sending, setSending] = useState(false);
  const online = useConnectivity() === "online";
  const [busy, setBusy] = useState(false);

  // EVERY sub-mode resets when the sheet closes. This component stays mounted
  // between openings — `visible` is a prop, not a remount — so a sub-mode left
  // set would make the NEXT open land inside it (a rename form carrying the
  // last track's name) instead of on the verb list.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) {
      setRenaming(false);
      setSending(false);
      setShowingStats(false);
      setAttaching(false);
    }
  }

  // The stats read the whole series back, so they run only while that sub-mode
  // is actually open — the same `enabled` gate `useTrackDetail` exists for
  // (mobile/AGENTS.md, Privacy and battery).
  const { detail, loading, line, gpsFixes } = useTrackDetail(
    track?.id ?? null,
    visible && showingStats && track != null,
    track?.durationMs,
  );
  const { profile: demProfile, loading: demLoading } = useElevationProfile(
    line,
    {
      gpsFixes,
      maxSamples: ELEVATION_TRACK_MAX_SAMPLES,
    },
  );

  // The profile this panel has just read is the same reading the upgrade pass
  // would make, already paid for: store it if it beats what the row holds, so
  // the figure below and every other screen move together.
  const trackId = track?.id ?? null;
  useEffect(() => {
    if (trackId == null || !showingStats) return;
    void storeTrackClimb(trackId, climbFromProfile(demProfile)).catch(() => {});
  }, [trackId, showingStats, demProfile]);

  const recorded = recordedLabel(track?.startedAt);

  const passedHere =
    passes && track
      ? passedHereText(passes, {
          startMs: Date.parse(track.startedAt),
          endMs: Date.parse(track.endedAt ?? track.updatedAt),
        })
      : null;

  const shareRowProps = useShareRowProps(online);
  const loggedTrackIds = useMirrorLoggedTrackIds().data ?? undefined;
  const actions = track ? trackActions(track, loggedTrackIds) : null;
  // THE sharing panel, in its "send a copy" mode — the same component every
  // other surface renders, with the wording the one non-revocable verb needs.
  const share = useSharePanel({
    target: actions?.sendCopy
      ? { kind: "copy", sendCopy: actions.sendCopy }
      : null,
    itemLabel: track?.name ?? "",
    online,
    active: sending,
    onSent: (count) => {
      setSending(false);
      onClose();
      onInfo(
        plural(count, "Sent a copy to # friend.", "Sent a copy to # friends."),
      );
    },
  });

  // THE place picker, as a sub-mode of this sheet — the same panel a route's
  // and an import's options render. Called unconditionally, like the share
  // panel above it; with the sub-mode closed it issues nothing.
  const placePicker = usePlacePicker({
    source: "track",
    active: attaching,
    attach: async (placeId, placeName) => {
      if (!actions?.createRouteFrom)
        throw new Error("This track can't become a route.");
      // RDP always throws points away; saying how many survived is what stops
      // the user concluding Logjam GPS lost their recording.
      const { name, pointCount } = await actions.createRouteFrom(placeId);
      onInfo(
        t`Saved “${name}” — ${pointCount} points — as ${placeName}'s route.`,
      );
    },
    onDone: () => {
      setAttaching(false);
      onClose();
    },
    onError,
  });

  if (!track || !actions) return closedSheet;

  const close = () => {
    setRenaming(false);
    setSending(false);
    setShowingStats(false);
    setAttaching(false);
    onClose();
  };

  const save = (option: { run: () => Promise<string | null> }) => {
    close();
    option.run().then(
      (filename) => {
        // Null = the user backed out of the folder picker. Not a failure, and a
        // toast claiming success would be a lie.
        if (filename) onInfo(savedMessage(filename));
      },
      (err: unknown) => {
        if (err instanceof ExportUnsupportedError) {
          onError(err.message);
          return;
        }
        console.error(err);
        onError(t`Couldn't save that file.`);
      },
    );
  };

  // Every sub-mode backs out to the verb list; only the list itself closes the
  // sheet (DESIGN.md — a sub-mode swaps the content, it never stacks).
  const leaveSubMode = renaming
    ? () => setRenaming(false)
    : sending
      ? () => setSending(false)
      : showingStats
        ? () => setShowingStats(false)
        : attaching
          ? () => setAttaching(false)
          : null;

  return (
    <BottomSheet
      visible={visible}
      // A rename is the one typed thing here; the verbs are choices.
      discard={renaming && renameDirty ? abandonConfirm("name", false) : null}
      // A sub-mode backs out to its parent, not out of the sheet (DESIGN.md).
      onClose={leaveSubMode ?? close}
      // The stats sub-mode keeps the track's own name: it is the same subject,
      // seen as numbers.
      title={
        renaming
          ? t`Rename track`
          : sending
            ? share.title
            : attaching
              ? t`Link to a place`
              : track.name
      }
      onBack={leaveSubMode ?? undefined}
      footer={sending ? share.footer : undefined}
      header={attaching ? placePicker.header : undefined}
    >
      {/* Send a copy REPLACES the verb list, like Rename does and like the
          route and waypoint sheets' Share — a picker rendered between the
          verbs pushes "Delete track" into the middle of the flow. */}
      {sending && actions.sendCopy ? (
        share.body
      ) : attaching ? (
        placePicker.body
      ) : renaming ? (
        <View style={styles.body}>
          <RenameForm
            onDirtyChange={setRenameDirty}
            initialName={track.name}
            onSubmit={(changed) => {
              if (!changed.name) {
                close();
                return;
              }
              setBusy(true);
              // A recording is always this device's own, so both verbs are
              // present; the descriptor types them optional because it also
              // describes assets shared from another account.
              (actions.rename ?? (async () => undefined))(changed.name)
                .then(() => close())
                .catch((err: unknown) => {
                  console.error(err);
                  onError(messageFromError(err, t`Couldn't rename that.`));
                })
                .finally(() => setBusy(false));
            }}
          />
        </View>
      ) : showingStats ? (
        <View style={styles.body}>
          {/* The stored duration, not the series': a track's recording time is
              wall-clock minus pauses, and the point-derived span stops at the
              last accepted fix (see `recordedDurationMs`). */}
          <Text style={styles.note}>{recorded}</Text>
          <TrackStatsBody
            color={track.color}
            detail={detail}
            loading={loading}
            elapsedMs={track.durationMs}
            demProfile={demProfile}
            demLoading={demLoading}
            storedClimb={{
              gainM: track.elevationGainM,
              lossM: track.elevationLossM,
              source: track.elevationSource,
            }}
          />
        </View>
      ) : (
        <View style={styles.body}>
          <Text style={styles.note}>{recorded}</Text>
          {passedHere ? <Text style={styles.note}>{passedHere}</Text> : null}
          {/* The one row the two surfaces differ by, and it leads the list. */}
          {onShowOnMap && actions.locatable ? (
            <Row
              title={wayVerbLabel("show", "gps")}
              icon={wayVerbIcon("show")}
              hue={assetHue.track}
              disabled={busy}
              onPress={() => {
                close();
                actions.resolveBbox().then(
                  (bbox) => {
                    if (bbox) onShowOnMap(bbox);
                  },
                  (err: unknown) => console.error(err),
                );
              }}
            />
          ) : null}
          {/* The same verb, word and glyph as Logjam Web's, first among the
              verbs after the one that goes to the line. */}
          {actions.logTrip ? (
            <Row
              title={wayVerbLabel("logTrip", "gps")}
              icon={wayVerbIcon("logTrip")}
              hue={assetHue.track}
              disabled={busy}
              onPress={() => {
                close();
                if (actions.logTrip) onLogTrip(actions.logTrip);
              }}
            />
          ) : null}
          <ColourField
            icon="colour"
            hue={assetHue.track}
            disabled={busy}
            label={t`Colour`}
            palette={TRACK_COLORS}
            value={track.color}
            nameOf={trackColorName}
            onChange={(swatch) => {
              actions.setColor?.(swatch).catch((err: unknown) => {
                console.error(err);
                onError(
                  messageFromError(err, t`Couldn't update track colour.`),
                );
              });
            }}
          />
          {/* What this track IS, one tap in — a tapped line opens the verbs
              now, and the numbers are behind this row (DESIGN.md). */}
          <Row
            title={t`View stats`}
            subtitle={t`Distance, climb, pace and profiles`}
            icon="stats"
            hue={assetHue.track}
            disabled={busy}
            onPress={() => setShowingStats(true)}
          />
          {/* The one verb that changes what the phone is DOING rather than
              what it is showing. */}
          <Row
            title={t`Continue recording`}
            icon="play"
            hue={assetHue.track}
            disabled={busy}
            onPress={() => {
              close();
              onContinueRecording(track);
            }}
          />
          {actions.createRouteFrom ? (
            <Row
              title={t`Create route from this`}
              icon="draw"
              hue={assetHue.route}
              disabled={busy}
              onPress={() => {
                close();
                actions.createRouteFrom?.().then(
                  // RDP always throws points away; saying how many survived is
                  // what stops the user concluding Logjam GPS lost their track.
                  ({ name, pointCount }) =>
                    onInfo(t`Saved “${name}” — ${pointCount} points.`),
                  (err: unknown) => {
                    console.error(err);
                    onError(
                      messageFromError(
                        err,
                        t`Couldn't make a route from that.`,
                      ),
                    );
                  },
                );
              }}
            />
          ) : null}
          {/* The track is never linked itself — it is an observation, and stays
              one. This creates a route from it and links THAT, which the
              picker says before the fact (routeSlot.ts's promise). */}
          {actions.createRouteFrom ? (
            <Row
              title={t`Link to a place`}
              subtitle={t`As that place's route`}
              icon="link"
              hue={assetHue.route}
              disabled={busy}
              onPress={() => setAttaching(true)}
            />
          ) : null}
          {actions.exports?.map((option) => (
            <Row
              key={option.title}
              title={option.title}
              icon="export"
              hue={theme.neutral}
              disabled={busy}
              onPress={() => save(option)}
            />
          ))}
          {/* NOT "Share": a recording leaves as a GPX the friend keeps, and
              there is no taking it back. The verb list on a route offers the
              revocable one; these two must never read alike. */}
          {actions.sendCopy ? (
            <Row
              title={t`Send a copy`}
              icon="send"
              hue={theme.neutral}
              {...shareRowProps}
              disabled={busy || shareRowProps.disabled}
              onPress={() => setSending((open) => !open)}
            />
          ) : null}
          <Row
            title={t`Rename`}
            icon="edit"
            hue={theme.neutral}
            disabled={busy}
            onPress={() => setRenaming(true)}
          />
          <Row
            title={t`Delete track`}
            icon="delete"
            hue={theme.warning}
            disabled={busy}
            onPress={async () => {
              close();
              if (!actions.delete) return;
              const removal = actions.delete;
              if (
                !(await confirm({
                  confirmTitle: removal.confirmTitle,
                  confirmBody: removal.confirmBody,
                  confirmLabel: t`Delete`,
                  tone: "destructive",
                }))
              )
                return;
              removal.run().catch((err: unknown) => {
                console.error(err);
                onError(t`Couldn't delete that track.`);
              });
            }}
          />
        </View>
      )}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  note: { ...muted(theme, textRole.detail) },
}));
