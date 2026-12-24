// One way: what it is as numbers, and what can be done with it.
//
// Every kind gets this page, not just routes: recorded tracks and imported
// files also need inspection without drawing them on the map.
//
// What each kind can say for itself differs, and the page says only what it
// knows. A ROUTE carries its geometry inline, so it gets measured figures and a
// real elevation profile. A FILE's figures are the stats its own row already
// carries — a recording's distance, climb and descent were computed by the
// recorder — and its charts are drawn from the file itself, downloaded when
// the page opens (`TrackProfiles`). Neither guesses: a figure that is not
// known is absent rather than zero.
//
// Which verbs appear, and which controls are inline rather than in the ⋯, is
// `wayActions.ts` — not this file's judgement.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import {
  removeShareConfirm,
  densifyLine,
  elevationSeries,
  formatBytes,
  formatDistanceM,
  formatElevationM,
  formatHeight,
  formatHeightRange,
  routeLengthM,
  recordedFileLabel,
  exportFilename,
  mediaDisplayName,
  routeToGpx,
  routeToKml,
  trackColorName,
  GPX_MIME_TYPE,
  KML_MIME_TYPE,
  TRACK_COLORS,
  TRACK_PROFILE_COPY,
  type StandaloneFile,
  PAIRED_STAT_LABELS,
  pairedStatLayout,
  MAP_MEASURE,
  sharedWayNote,
  plural,
  t,
  withRouteLost,
} from "@logjam/shared";
import {
  copyRoute,
  deleteRoute,
  getMediaDownloadUrls,
  updateRoute,
  useElevationProfile,
  getEntityShares,
  ownerUsername,
  shareEntityWith,
  unshareEntityWith,
  recolourMedia,
  reclimbMedia,
  renameMedia,
  sendCopyOfMedia,
  type TRoute,
  type TPlace,
  type TFriend,
  type PlaceTrack,
} from "../../../placeUtils";
import { messageFromError } from "../../../errors/messageFromError";
import { useToast } from "../../feedback/ToastProvider";
import ConfirmDialog from "../../dialogs/ConfirmDialog";
import ShareDialog from "../../dialogs/ShareDialog";
import SendCopyDialog from "../../dialogs/SendCopyDialog";
import PlacePicker from "../../common/PlacePicker";
import type { RouteHoverChannel } from "../../map/routeHover";
import {
  Button,
  Hero,
  IconButton,
  Menu,
  SectionHeader,
  StatGrid,
  ProfileChart,
  ColourField,
  TextField,
  Dialog,
  type MenuEntry,
  type Stat,
} from "../../../ui";
import type { TripLogTrack } from "../../dialogs/TripLogDialog";
import {
  WAY_VERB_ICON,
  wayProperties,
  wayVerbs,
  type WayVerbId,
} from "./wayActions";
import { useShowOnMap } from "../showOnMap";
import type { WayItem } from "./waysModel";
import TrackProfiles from "./TrackProfiles";
import classes from "./WayDetailPanel.module.css";

/** Export is made in the browser, from the route's geometry already here. */
function downloadText(filename: string, text: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function WayDetailPanel({
  way,
  route,
  file,
  placeTrack,
  initialVerb,
  onVerbConsumed,
  friends,
  ownedPlaces,
  sharedPlaces,
  allRoutes,
  onBack,
  backLabel = t`Back to Ways`,
  onEdit,
  onCopied,
  onRenaming,
  onChanged,
  onOpenPlace,
  onLogTrip,
  onDeleteFile,
  routeHover,
}: {
  /** The row this page was opened from — the one description every kind has. */
  way: WayItem;
  /** Set when the way is a route: its geometry is inline. */
  route: TRoute | null;
  /** Set when the way is one of the user's OWN files. A file on someone else's
   *  place is not among them, so the page shows what the row knows and no
   *  write controls. */
  file: StandaloneFile | null;
  /** Set when the way is a file the map draws as a place's track, a friend's
   *  included: the download the map already has is what its charts read. */
  placeTrack: PlaceTrack | null;
  /**
   * A verb a ROW asked for, run once this page mounts. It is how one verb list
   * serves both surfaces: a row shows Share, Rename and Delete without hosting
   * a second copy of each form (wayActions.ts). CONSUMED, never counted — a
   * request that stays set fires again on every re-render (DESIGN.md).
   */
  initialVerb: WayVerbId | null;
  onVerbConsumed: () => void;
  friends: TFriend[];
  ownedPlaces: TPlace[];
  sharedPlaces: TPlace[];
  /** To warn before displacing a place's existing route. */
  allRoutes: TRoute[];
  /** Back to Ways — the list this page is one step inside of. */
  onBack: () => void;
  /** What the arrow says when the page was opened from elsewhere: "Back to <where>". */
  backLabel?: string;
  onEdit: (route: TRoute) => void;
  /** A copy of a shared route has just been made and is the user's own now —
   *  go and show it to them. The copying itself happens here, because it is
   *  half of "save it and remove the share" and the two halves must not be
   *  able to drift apart. */
  onCopied: (copy: TRoute) => void;
  /** The new name is being written: show it now, not after the refetch. */
  onRenaming: (name: string) => void;
  onChanged: () => void;
  onOpenPlace: (placeId: string) => void;
  /** Open the trip form with this track in it. The form is App's, as the
   *  place pages' is theirs: a dialog over the map, not part of this page. */
  onLogTrip: (track: TripLogTrack) => void;
  onDeleteFile: (file: StandaloneFile) => Promise<void>;
  /** Where along a route the elevation cursor sits, so the map marks it. A
   *  channel rather than a callback into App state: it changes many times a
   *  second (`map/routeHover.ts`). */
  routeHover: RouteHoverChannel;
}): React.JSX.Element {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showSendCopy, setShowSendCopy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  /** Which share-ending verb is waiting on its confirmation, if any. */
  const [ending, setEnding] = useState<"remove" | "copyAndRemove" | null>(null);
  const [pendingLink, setPendingLink] = useState<{
    placeId: string;
    placeName: string;
    incumbentName: string;
  } | null>(null);

  // Only a route has geometry here; null points mean no request is made at all.
  const {
    profile,
    loading: profileLoading,
    error: profileError,
  } = useElevationProfile(route?.points ?? null);

  // The colour as the user last PICKED it, not as the server has confirmed it.
  // A pick is a round trip plus a refetch, and showing the old swatch until
  // both land makes the palette feel slow when it should feel instant.
  // Cleared once the refetched route agrees.
  const [pendingColour, setPendingColour] = useState<string | null>(null);
  const colour = route?.color ?? file?.color ?? way.color;
  if (pendingColour !== null && colour === pendingColour)
    setPendingColour(null);
  const shownColour = pendingColour ?? colour;

  // The SAME densification the server profiled, so a sample index maps straight
  // back to a coordinate on the line — no second interpolation to drift.
  const samplePositions = useMemo(
    () => (route ? densifyLine(route.points) : []),
    [route],
  );
  const handleHoverSample = useCallback(
    (index: number | null) => {
      const position = index == null ? null : samplePositions[index];
      routeHover.set(
        position
          ? { position: [position.lon, position.lat], color: shownColour }
          : null,
      );
    },
    [samplePositions, routeHover, shownColour],
  );
  // Closing the panel mid-hover would otherwise strand the map marker.
  useEffect(() => () => routeHover.set(null), [routeHover]);

  // A file's charts are read from the file. The user's own is downloaded
  // from a URL minted for it; a track on a friend's place has only the URL the
  // map draws it from, so without one there are no charts.
  const trackFile = route ? null : (file ?? placeTrack);
  const trackSource = trackFile && {
    mediaId: way.id,
    filename: trackFile.filename,
    displayUrl: async () => {
      if (placeTrack) return placeTrack.displayUrl;
      const { items } = await getMediaDownloadUrls([way.id]);
      const url = items[0]?.displayUrl;
      if (!url) throw new Error("The file could not be fetched.");
      return url;
    },
    recordedMs:
      trackFile.origin === "track" ? trackFile.metadata.durationMs : null,
  };

  const recorded = trackFile ? recordedFileLabel(trackFile) : null;

  const owned = !way.shared;
  // WHICH PLACE, from the live row rather than from `way`.
  //
  // `way` is the snapshot taken when the page was opened and App never replaces
  // it. The route and the file ARE refetched, so they are the authority on
  // where this way lives; `way` is the fallback for a kind that has neither in
  // hand (a friend's place's track).
  const placeId = route?.placeId ?? file?.linkedPlaceId ?? way.placeId;
  const live = { ...way, placeId };
  const showOnMap = useShowOnMap();
  const properties = wayProperties(live);
  const linkedPlace = ownedPlaces.find((place) => place.id === placeId) ?? null;
  /** The shared place this way arrived through, where it arrived through one.
   *  Whether it DID is `way.viaPlace`, decided once in `waysModel` — this is
   *  only how to name it. */
  const sharingPlace =
    sharedPlaces.find((place) => place.id === placeId) ?? null;
  const ownerName = route ? ownerUsername(friends, route.ownerId) : null;
  const removeShare = removeShareConfirm({
    kindLabel: "route",
    itemName: way.title,
    ownerName,
  });

  const run = async (action: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, failure));
    } finally {
      setBusy(false);
    }
  };

  // ── Figures ───────────────────────────────────────────────────────────
  // A route's are measured from the geometry in hand; a file's are the ones its
  // own row carries. "—" where the terrain read has not landed, never a zero.
  const stats: Stat[] = route
    ? [
        // Distance takes the row and climb/descent pair beneath it: those two
        // are one fact about the line, and side by side is what makes them
        // comparable.
        {
          label: PAIRED_STAT_LABELS.distance,
          value: formatDistanceM(routeLengthM(route.points)),
          span: true,
        },
        {
          label: PAIRED_STAT_LABELS.ascent,
          value: profile ? `↑ ${formatHeight(profile.gainM)}` : "—",
        },
        {
          label: PAIRED_STAT_LABELS.descent,
          value: profile ? `↓ ${formatHeight(profile.lossM)}` : "—",
        },
      ]
    : [
        ...(way.distanceM != null
          ? [
              {
                label: PAIRED_STAT_LABELS.distance,
                value: formatDistanceM(way.distanceM),
                span: true,
              },
            ]
          : []),
        ...(file?.metadata.elevationGainM != null
          ? [
              {
                label: PAIRED_STAT_LABELS.ascent,
                value: `↑ ${formatHeight(file.metadata.elevationGainM)}`,
              },
            ]
          : []),
        ...(file?.metadata.elevationLossM != null
          ? [
              {
                label: PAIRED_STAT_LABELS.descent,
                value: `↓ ${formatHeight(file.metadata.elevationLossM)}`,
              },
            ]
          : []),
        ...(file?.metadata.featureCount != null
          ? [{ label: t`Features`, value: String(file.metadata.featureCount) }]
          : []),
        ...(file != null
          ? [{ label: t`Size`, value: formatBytes(file.fileSizeBytes) }]
          : []),
      ];

  // ── Verbs ─────────────────────────────────────────────────────────────
  const exportRoute = (format: "gpx" | "kml") => {
    if (!route) return;
    downloadText(
      exportFilename(route.name, format),
      format === "gpx"
        ? routeToGpx(route.name, route.points)
        : routeToKml(route.name, route.points),
      format === "gpx" ? GPX_MIME_TYPE : KML_MIME_TYPE,
    );
  };

  /**
   * Take your own copy, optionally dropping the share in the same breath.
   *
   * THE ORDER IS THE GUARANTEE: copy first, unshare second. Reversed, a failure
   * between the two steps leaves the user with neither the share nor a copy —
   * this way the worst case is that they still have both, which they can see
   * and act on (WayDetailPanel.test.tsx).
   */
  const handleCopy = (alsoRemove: boolean) => {
    if (!route) return;
    setEnding(null);
    void run(async () => {
      const copy = await copyRoute(route.id);
      if (alsoRemove) await unshareEntityWith("route", route.id, "me");
      toast.done(
        alsoRemove
          ? ownerName
            ? t`"${copy.name}" is yours now, and ${ownerName} share is removed.`
            : t`"${copy.name}" is yours now, and their share is removed.`
          : t`"${copy.name}" is yours now.`,
      );
      onCopied(copy);
    }, t`Couldn't save that route to your Ways.`);
  };

  /**
   * Hand back the file the user brought or recorded, byte for byte.
   *
   * An anchor rather than `window.open`: the URL is minted asynchronously, so
   * by the time it arrives the click is no longer a user gesture and a popup
   * would be blocked. A cross-origin `download` attribute is ignored by the
   * browser, but a GPX or KML is not something it can render, so following the
   * link saves it — which is the whole of what this verb promises.
   */
  const handleDownload = () => {
    if (!file) return;
    setBusy(true);
    void (async () => {
      try {
        const { items } = await getMediaDownloadUrls([file.id]);
        const url = items[0]?.displayUrl;
        if (!url) throw new Error("The file could not be fetched.");
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = mediaDisplayName(file);
        anchor.rel = "noopener";
        anchor.click();
      } catch (err) {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't download that file.`));
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleRemoveShare = () => {
    if (!route) return;
    setEnding(null);
    void run(async () => {
      await unshareEntityWith("route", route.id, "me");
      toast.done(t`${way.title} removed.`);
      onBack();
    }, t`Couldn't remove that route.`);
  };

  const runVerb = (id: WayVerbId) => {
    switch (id) {
      case "show":
        if (way.bounds) showOnMap?.({ kind: "bounds", bounds: way.bounds });
        return;
      case "openPlace":
        if (way.placeId) onOpenPlace(way.placeId);
        return;
      case "logTrip":
        if (file) {
          onLogTrip({
            mediaId: file.id,
            filename: file.filename,
            startedAt: file.metadata.startedAt ?? null,
            // Only a place the user owns: a trip links nobody else's.
            placeId: linkedPlace?.id ?? null,
          });
        }
        return;
      case "edit":
        if (route) onEdit(route);
        return;
      case "copy":
        handleCopy(false);
        return;
      // Both of these end the share, so both ask first.
      case "copyAndRemove":
        setEnding("copyAndRemove");
        return;
      case "removeShare":
        setEnding("remove");
        return;
      case "share":
        setShowShare(true);
        return;
      case "sendCopy":
        setShowSendCopy(true);
        return;
      case "exportGpx":
        exportRoute("gpx");
        return;
      case "exportKml":
        exportRoute("kml");
        return;
      case "download":
        handleDownload();
        return;
      case "rename":
        setRenaming(true);
        return;
      case "delete":
        setConfirmDelete(true);
        return;
      case "open":
        return;
    }
  };

  // Run what the row asked for, once. `runVerb` is an effect event so the
  // effect depends on the REQUEST and not on every render's new closure.
  const runRequestedVerb = useEffectEvent(runVerb);
  useEffect(() => {
    if (!initialVerb) return;
    // The verb was asked for before this page mounted, and most verbs act
    // outside React (clipboard, download, the parent's navigation), so it runs
    // here rather than in render; some of them open a dialog, which is state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runRequestedVerb(initialVerb);
    onVerbConsumed();
  }, [initialVerb, onVerbConsumed]);

  const entries: MenuEntry[] = wayVerbs(
    live,
    "detail",
    showOnMap != null,
  ).flatMap((verb, index, all) => {
    const item: MenuEntry = {
      id: verb.id,
      label: verb.label,
      ...(WAY_VERB_ICON[verb.id] ? { icon: WAY_VERB_ICON[verb.id] } : {}),
      ...(verb.danger ? { danger: true } : {}),
      disabled: busy,
      onSelect: () => runVerb(verb.id),
    };
    // A rule sits above the verbs that end the user's relationship with the
    // way, so the last step of parting with something is never adjacent to an
    // ordinary one. Not keyed on `danger`: Remove belongs below the rule and
    // destroys nothing (wayActions.ts).
    return verb.separated && index > 0 && !all[index - 1].separated
      ? [{ id: `${verb.id}-sep`, separator: true } as MenuEntry, item]
      : [item];
  });

  const handleUnlink = () => {
    if (!route) return;
    const from = linkedPlace?.name;
    void run(async () => {
      await updateRoute(route.id, { placeId: null });
      toast.done(from ? t`Unlinked from ${from}.` : t`Unlinked.`);
    }, t`Couldn't unlink the route.`);
  };

  const linkNow = (targetPlaceId: string) => {
    if (!route) return;
    const name = ownedPlaces.find((place) => place.id === targetPlaceId)?.name;
    void run(async () => {
      const result = await updateRoute(route.id, { placeId: targetPlaceId });
      // Say it worked. The panel showing the place afterwards is the real
      // confirmation, but it was silent even once that started working, and a
      // write with no acknowledgement reads as a write that did not happen.
      toast.done(name ? t`Linked to ${name}.` : t`Linked to a place.`);
      if (result.displacedRoute) {
        toast.done(
          t`"${result.displacedRoute.name}" was unlinked and kept as a standalone route.`,
        );
      }
    }, t`Couldn't link the route.`);
  };

  // A place holds at most one way. Linking to an occupied one displaces the
  // incumbent — it survives standalone, so this is not destructive, but it
  // still changes what a sharee of that place sees. Ask first.
  const handleLinkSelected = (targetPlaceId: string) => {
    if (!route) return;
    const incumbent = allRoutes.find(
      (other) => other.placeId === targetPlaceId && other.id !== route.id,
    );
    if (!incumbent) {
      linkNow(targetPlaceId);
      return;
    }
    setPendingLink({
      placeId: targetPlaceId,
      placeName:
        ownedPlaces.find((place) => place.id === targetPlaceId)?.name ??
        t`That place`,
      incumbentName: incumbent.name,
    });
  };

  const handleDelete = () => {
    if (route) {
      void run(async () => {
        await deleteRoute(route.id);
        onBack();
      }, t`Couldn't delete the route.`);
      return;
    }
    if (file) {
      setBusy(true);
      void onDeleteFile(file)
        .then(() => onBack())
        .finally(() => setBusy(false));
    }
  };

  return (
    <div className={classes.root}>
      <Hero
        title={way.title}
        onBack={onBack}
        backLabel={backLabel}
        actions={
          <>
            <Menu
              label={t`Actions for ${way.title}`}
              title={way.title}
              placement="bottom-end"
              entries={entries}
              trigger={(props) => (
                <IconButton
                  {...props}
                  icon="overflow"
                  label={t`Actions for ${way.title}`}
                />
              )}
            />
          </>
        }
      />

      {/* Focusable because it scrolls: a track's charts make the page taller
          than a phone's sheet, and a keyboard must be able to scroll to them
          (`e2e/a11y.spec.ts`, "a recording's page"). */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region is the case the rule's own docs exempt */}
      <div className={classes.body} tabIndex={0}>
        {recorded && <p className={classes.note}>{recorded}</p>}

        {/* A file's page hands its figures to `TrackProfiles`, which lists
            them among the ones it reads from the file. */}
        {!trackSource && stats.length > 0 && (
          <StatGrid stats={pairedStatLayout(stats)} />
        )}

        {trackSource && (
          <TrackProfiles
            source={trackSource}
            stored={stats}
            climb={
              file?.origin === "track"
                ? {
                    source: file.metadata.elevationSource,
                    // Quiet either way: nobody asked for this, and a reading
                    // that could not be stored is offered again next time.
                    save: (read) =>
                      void reclimbMedia(file.id, read).then(
                        onChanged,
                        () => {},
                      ),
                  }
                : null
            }
            color={shownColour}
            routeHover={routeHover}
          />
        )}

        {route && (
          <section className={classes.section}>
            {profileLoading && (
              <p className={classes.note}>{MAP_MEASURE.copy.readingTerrain}</p>
            )}
            {profileError && <p className={classes.note}>{profileError}</p>}
            {profile && (
              <>
                {profile.minM != null && profile.maxM != null && (
                  <p
                    className={classes.band}
                  >{t`${formatHeightRange(profile.minM, profile.maxM)} above sea level`}</p>
                )}
                {/* The chart's axes named: an unlabelled height profile reads as
                    height over time to anyone not told otherwise.
                    This is the section's heading — a second "Elevation" above it
                    would say the same thing twice. */}
                <SectionHeader title={t`Elevation vs distance`} />
                <ProfileChart
                  series={elevationSeries(profile)}
                  formatValue={formatElevationM}
                  formatX={formatDistanceM}
                  label={TRACK_PROFILE_COPY.elevationLabel}
                  color={shownColour ?? "currentColor"}
                  onHoverPointChange={handleHoverSample}
                />
                <p className={classes.attribution}>{profile.attribution}</p>
              </>
            )}
          </section>
        )}

        {/* ── Properties: changed in place, never in the ⋯ (wayActions.ts) ── */}
        {properties.colour && (route || file) && (
          <section className={classes.section}>
            <ColourField
              label={t`Colour`}
              palette={TRACK_COLORS}
              value={shownColour ?? undefined}
              nameOf={trackColorName}
              // NOT disabled while the write is in flight: the swatch already
              // shows the new colour, so greying the control out would be the
              // one visible sign that anything is pending.
              onChange={(next) => {
                setPendingColour(next);
                void run(
                  () =>
                    route
                      ? updateRoute(route.id, { color: next })
                      : recolourMedia(file!.id, next),
                  t`Couldn't change the colour.`,
                );
              }}
            />
          </section>
        )}

        <section className={classes.section}>
          <SectionHeader title={t`Place`} />
          {linkedPlace ? (
            <div className={classes.linkRow}>
              <span className={classes.linkName}>{linkedPlace.name}</span>
              {owned && route && (
                <Button
                  compact
                  icon="unlink"
                  disabled={busy}
                  disabledReason={t`Working…`}
                  onClick={handleUnlink}
                >{t`Unlink`}</Button>
              )}
            </div>
          ) : owned && route ? (
            // Typed, not scrolled. A dropdown of every place the user has is
            // hundreds of options deep, and the platform's own type-to-find
            // matches the START of the primary name only — so a place known by
            // an alternative name would be unreachable.
            <PlacePicker
              label={t`Link to a place`}
              places={ownedPlaces}
              disabled={busy}
              onSelect={(place) => handleLinkSelected(place.id)}
            />
          ) : sharingPlace ? (
            // The place whose share brought this way. Removing THAT is the only
            // way to stop seeing it — it carries no share row of its own.
            <div className={classes.linkRow}>
              <span className={classes.linkName}>{sharingPlace.name}</span>
              <Button
                compact
                icon="place"
                onClick={() => onOpenPlace(sharingPlace.id)}
              >{t`Open`}</Button>
            </div>
          ) : (
            <p className={classes.note}>{t`Not linked to a place.`}</p>
          )}
        </section>

        {/* What this way IS to the reader, and nothing to press. Removing it
            is a verb and lives in the ⋯ with the others — an inline button
            here would be an isolated action outside the menu. */}
        {!owned && (
          <section className={classes.section}>
            <p className={classes.note}>
              {sharedWayNote(
                way.viaPlace ? { place: sharingPlace?.name ?? null } : null,
              )}
            </p>
          </section>
        )}
      </div>

      {owned && route && (
        <ShareDialog
          title={t`Share ${way.title}`}
          kind="route"
          friends={friends}
          open={showShare}
          onClose={() => setShowShare(false)}
          listShares={() => getEntityShares("route", route.id)}
          share={(userId) => shareEntityWith("route", route.id, userId)}
          unshare={(userId) => unshareEntityWith("route", route.id, userId)}
        />
      )}
      {file && (
        <SendCopyDialog
          title={t`Send a copy of ${way.title}`}
          friends={friends}
          open={showSendCopy}
          onClose={() => setShowSendCopy(false)}
          send={async (recipientIds) => {
            const { filename } = await sendCopyOfMedia(file.id, recipientIds);
            setShowSendCopy(false);
            toast.done(
              plural(
                recipientIds.length,
                "Sent {0}.",
                "Sent {0} to # friends.",
                filename,
              ),
            );
          }}
        />
      )}

      {renaming && (route || file) && (
        <RenameWayDialog
          noun={route ? "route" : "file"}
          currentName={route ? route.name : mediaDisplayName(file!)}
          busy={busy}
          onSave={(name) => {
            setRenaming(false);
            const previous = route ? route.name : mediaDisplayName(file!);
            onRenaming(name);
            void run(
              () =>
                (route
                  ? updateRoute(route.id, { name })
                  : renameMedia(file!.id, name)
                ).catch((err: unknown) => {
                  // Both: offline, the refetch fails too and keeps the rows.
                  onRenaming(previous);
                  onChanged();
                  throw err;
                }),
              route
                ? t`Couldn't rename that route.`
                : t`Couldn't rename that file.`,
            );
          }}
          onClose={() => setRenaming(false)}
        />
      )}

      <ConfirmDialog
        open={pendingLink !== null}
        copy={
          pendingLink && {
            confirmTitle: t`Replace this place's route?`,
            confirmBody: t`${pendingLink.placeName} already has the route "${pendingLink.incumbentName}". It will be unlinked and kept as a standalone route — nothing is deleted.`,
            confirmLabel: t`Replace`,
            tone: "filled",
          }
        }
        busy={busy}
        onConfirm={() => {
          const target = pendingLink;
          setPendingLink(null);
          if (target) linkNow(target.placeId);
        }}
        onClose={() => setPendingLink(null)}
      />

      {/* Removing a share destroys nothing — the owner keeps their row — so the
          wording comes from `removeShareConfirm` (the promise every surface
          makes) and the button is not the red one a delete uses. */}
      <ConfirmDialog
        open={ending === "remove"}
        copy={{
          confirmTitle: removeShare.title,
          confirmBody: removeShare.body,
          confirmLabel: t`Remove`,
          tone: "filled",
        }}
        busy={busy}
        onConfirm={handleRemoveShare}
        onClose={() => setEnding(null)}
      />

      <ConfirmDialog
        open={ending === "copyAndRemove"}
        copy={{
          confirmTitle: t`Save a copy and remove?`,
          confirmBody: ownerName
            ? t`A copy of "${way.title}" is saved to your Ways first, then ${ownerName}'s share is removed from your account. The copy is yours to keep and edit — nothing of theirs is deleted.`
            : t`A copy of "${way.title}" is saved to your Ways first, then the owner's share is removed from your account. The copy is yours to keep and edit — nothing of theirs is deleted.`,
          confirmLabel: t`Save and remove`,
          tone: "filled",
        }}
        busy={busy}
        onConfirm={() => handleCopy(true)}
        onClose={() => setEnding(null)}
      />

      <ConfirmDialog
        open={confirmDelete}
        copy={{
          confirmTitle: t`Delete ${way.title}?`,
          confirmBody: withRouteLost(
            t`It is removed from your account, so it goes from Logjam GPS and your other devices too. This can't be undone.`,
            // The live row's place only: `way.placeId` outlives an unlink.
            [...ownedPlaces, ...sharedPlaces].find(
              (place) =>
                place.id === (route ? route.placeId : file?.linkedPlaceId),
            )?.name,
          ),
          confirmLabel: t`Delete`,
          tone: "destructive",
        }}
        busy={busy}
        onConfirm={() => {
          setConfirmDelete(false);
          handleDelete();
        }}
        onClose={() => setConfirmDelete(false)}
      />
    </div>
  );
}

/** Renaming a file or a route, as a form with a Cancel — never a live field
 *  that commits on blur (DESIGN.md). */
function RenameWayDialog({
  noun,
  currentName,
  busy,
  onSave,
  onClose,
}: {
  noun: "file" | "route";
  currentName: string;
  busy: boolean;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const current = currentName;
  const label = noun === "route" ? t`Route name` : t`File name`;
  const [name, setName] = useState(current);
  const [error, setError] = useState<string | null>(null);

  function save() {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError(
        noun === "route" ? t`Route name is required` : t`File name is required`,
      );
      return;
    }
    if (trimmed === current) {
      onClose();
      return;
    }
    onSave(trimmed);
  }

  return (
    <Dialog
      open
      title={noun === "route" ? t`Rename this route` : t`Rename this file`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button
            onClick={onClose}
            disabled={busy}
            disabledReason={t`Saving…`}
          >{t`Cancel`}</Button>
          <Button variant="filled" busy={busy} onClick={save}>{t`Save`}</Button>
        </>
      }
    >
      <TextField
        label={label}
        value={name}
        error={error}
        onChange={(event) => {
          setName(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          save();
        }}
        data-autofocus
      />
    </Dialog>
  );
}
