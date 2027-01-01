// The verb list for one imported file, rendered from `vectorImportActions` —
// the sheet the map opens when an import is tapped AND the sheet behind Saved's
// three-dots.
//
// ONE component for both, on the model of TrackOptionsSheet and for the same
// reason: the actions have a single definition in saved/assetActions.ts, and an
// import reached from the map must not be a lesser object than one reached from
// Saved (DESIGN.md).
//
// Rename, Send a copy and the stats are sub-modes of THIS sheet rather than
// second sheets (DESIGN.md: never open a second sheet — swap the content), so no
// caller can be the surface that forgot one.
//
// `onShowOnMap` is the ONE row that is Saved-only: on the map you are already
// looking at the file you tapped.
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  abandonConfirm,
  ELEVATION_TRACK_MAX_SAMPLES,
  messageFromError,
  TRACK_COLORS,
  trackColorName,
  plural,
  t,
  wayVerbIcon,
  wayVerbLabel,
  routesAdded,
} from "@logjam/shared";

import { spacing, useTheme, useHues } from "../theme";
import {
  BottomSheet,
  closedSheet,
  ColourField,
  confirm,
  RenameForm,
  Row,
} from "../ui";
import { deleteLabel, vectorImportActions } from "../saved/assetActions";
import { usePlacePicker } from "../places/usePlacePicker";
import { addRoutesToPlace } from "../places/placeRoutes";
import type { Bbox } from "../saved/bboxOfPoints";
import { ExportUnsupportedError, savedMessage } from "../fileExport";
import { useSharePanel, useShareRowProps } from "../sharing/SharePanel";
import { useConnectivity } from "../map/connectivity";
import { useElevationProfile } from "../map/useElevationProfile";
import { TrackStatsBody } from "../tracks/TrackStatsBody";
import { type VectorImport } from "./importsDb";
import { useImportedTrackDetail } from "./useImportedTrackDetail";

export function ImportOptionsSheet({
  imported,
  visible,
  onClose,
  onShowOnMap,
  onInfo,
  onError,
}: {
  imported: VectorImport | null;
  visible: boolean;
  onClose: () => void;
  /**
   * Fly the map to this import. Saved-only — the map surface omits it, because
   * the user got here by tapping the file's own features (DESIGN.md:
   * "View on map" is the one row the two surfaces differ by).
   */
  onShowOnMap?: (bbox: Bbox) => void;
  onInfo: (message: string) => void;
  onError: (message: string) => void;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();

  const [renaming, setRenaming] = useState(false);
  const [renameDirty, setRenameDirty] = useState(false);
  const [showingStats, setShowingStats] = useState(false);
  const [attaching, setAttaching] = useState(false);
  // Rendered in this sheet rather than handed to the caller: this component is
  // the map's import options as well as Saved's, and a callback would have
  // given the verb only to whichever surface remembered to pass it.
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const online = useConnectivity() === "online";

  // EVERY sub-mode resets when the sheet closes. This component stays mounted
  // between openings — `visible` is a prop, not a remount — so a sub-mode left
  // set means the NEXT open lands inside it instead of on the verb list.
  // Resetting ensures the next open lands on the verb list rather than inside
  // an orphaned sub-mode.
  if (!visible && (renaming || sending || showingStats || attaching)) {
    setRenaming(false);
    setSending(false);
    setShowingStats(false);
    setAttaching(false);
  }

  // Reading the stored GeoJSON back is the expensive part, so it runs only
  // while that sub-mode is actually open.
  const { detail, loading, error, line } = useImportedTrackDetail(
    imported,
    visible && showingStats && imported != null,
  );
  const { profile: demProfile, loading: demLoading } = useElevationProfile(
    line,
    {
      maxSamples: ELEVATION_TRACK_MAX_SAMPLES,
      // Times on its points are what tells a recording from a planned route.
      recorded: detail?.movingMs != null,
    },
  );

  const shareRowProps = useShareRowProps(online);
  const actions = imported ? vectorImportActions(imported) : null;
  // THE sharing panel, in its "send a copy" mode — the same component every
  // other surface renders, with the wording the one non-revocable verb needs.
  const share = useSharePanel({
    target: actions?.sendCopy
      ? { kind: "copy", sendCopy: actions.sendCopy }
      : null,
    itemLabel: imported?.name ?? "",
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

  // THE place picker, as a sub-mode of this sheet — the same panel the route
  // and track sheets render. Called unconditionally, like the share panel.
  const placePicker = usePlacePicker({
    source: "file",
    active: attaching,
    attach: async (placeId) => {
      if (!actions?.placeRoutes) throw new Error("This import has no file.");
      const drafts = await actions.placeRoutes();
      onInfo(routesAdded(await addRoutesToPlace(placeId, drafts)));
    },
    onDone: () => {
      setAttaching(false);
      onClose();
    },
    onError,
  });

  if (!imported || !actions) return closedSheet;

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
      onClose={leaveSubMode ?? close}
      // The stats sub-mode keeps the file's own name: it is the same subject,
      // seen as numbers.
      title={
        renaming
          ? t`Rename import`
          : sending
            ? share.title
            : attaching
              ? t`Link to a place`
              : imported.name
      }
      onBack={leaveSubMode ?? undefined}
      footer={sending ? share.footer : undefined}
      header={attaching ? placePicker.header : undefined}
    >
      {sending && actions.sendCopy ? (
        share.body
      ) : attaching ? (
        placePicker.body
      ) : renaming ? (
        <View style={styles.body}>
          <RenameForm
            onDirtyChange={setRenameDirty}
            initialName={imported.name}
            onSubmit={(changed) => {
              if (!changed.name || !actions.rename) {
                close();
                return;
              }
              setBusy(true);
              actions
                .rename(changed.name)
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
          {/* No `elapsedMs`: an import has no wall-clock recording time, only
              whatever span its own timestamps describe — and a file without
              `<time>` renders no time-derived cell at all. */}
          <TrackStatsBody
            color={imported.color}
            detail={detail}
            loading={loading}
            demProfile={demProfile}
            demLoading={demLoading}
            emptyMessage={
              error ?? t`This file has no track, so there are no stats to show.`
            }
          />
        </View>
      ) : (
        <View style={styles.body}>
          {actions.setColor ? (
            <ColourField
              icon="colour"
              hue={assetHue.import}
              disabled={busy}
              label={t`Colour`}
              palette={TRACK_COLORS}
              value={imported.color}
              nameOf={trackColorName}
              onChange={(swatch) => {
                actions.setColor?.(swatch).catch((err: unknown) => {
                  console.error(err);
                  onError(
                    messageFromError(err, t`Couldn't update the colour.`),
                  );
                });
              }}
            />
          ) : null}
          {/* The one row the two surfaces differ by, and it leads the list. */}
          {onShowOnMap && actions.locatable ? (
            <Row
              title={wayVerbLabel("show", "gps")}
              icon={wayVerbIcon("show")}
              hue={assetHue.import}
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
          <Row
            title={t`View stats`}
            subtitle={t`Distance, climb, pace and profiles`}
            icon="stats"
            hue={assetHue.import}
            disabled={busy}
            onPress={() => setShowingStats(true)}
          />
          {/* Absent on a row with no retained original, and on a GeoJSON one:
              a place route attachment is track media, so there would be
              nothing legal to upload (assetActions.ts withholds the verb). */}
          {actions.placeRoutes ? (
            <Row
              title={t`Link to a place`}
              subtitle={t`As a route on that place`}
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
          {/* NOT "Share": an import is a file on this handset with no server
              record to grant a view of, so the friend keeps the copy and there
              is no taking it back. The two verbs must never read alike. */}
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
          {actions.rename ? (
            <Row
              title={t`Rename`}
              icon="edit"
              hue={theme.neutral}
              disabled={busy}
              onPress={() => setRenaming(true)}
            />
          ) : null}
          {/* An import syncs, so deleting it reaches the account and every
              device: the label is just "Delete" (`deleteLabel`). */}
          {actions.delete ? (
            <Row
              title={deleteLabel(actions.delete)}
              icon="delete"
              hue={theme.warning}
              disabled={busy}
              onPress={() => {
                const removal = actions.delete!;
                close();
                void (async () => {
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
                    onError(t`Couldn't delete that import.`);
                  });
                })();
              }}
            />
          ) : null}
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing(1) },
});
