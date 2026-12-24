// The verb list for one place — the sheet the Places list opens from its
// three-dots AND the sheet the map opens when a place pin is tapped.
//
// ONE component for both, on the model of TrackOptionsSheet and for the same
// reason (DESIGN.md): a place reached by tapping its pin must not be a
// lesser object than one reached from the list.
//
// WHICH verbs, in what order and under what words is `PLACE_VERBS` in
// `@logjam/shared`, the declaration Logjam Web's menus render from too. This
// sheet only says how each one runs here. "Show on map" is the one row the
// list has and the pin does not: on the map you are already looking at it.
//
// Share and Export are SUB-MODES of this sheet rather than second sheets (§6 —
// swap the content, never stack), so no caller can be the surface that forgot it. The
// two verbs that need a FORM (a trip, an edit) are the caller's, because a
// form is a sheet of its own: the caller closes this one and opens that one.
//
// PRIVACY: sharing a place is owner-only and username-only. `syncRole` is the
// single gate here — a place shared WITH this user shows the read-only hint
// and no Edit, Share or Delete, on BOTH surfaces, because the gate lives in
// this component rather than in its callers.
import { Fragment, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  abandonConfirm,
  BLOCK,
  blockConfirm,
  blockedMessage,
  messageFromError,
  PLACE_EXPORT_FORMATS,
  REPORT,
  placeDeleteConfirm,
  placeDeleteDone,
  placeVerbs,
  removeShareConfirm,
  type PlaceVerbIdOn,
  type TExportFormat,
  copyAndRemoveOutcomeMessage,
  copyOutcomeMessage,
  t,
} from "@logjam/shared";

import { spacing, makeStyles, useTheme } from "../theme";
import { BottomSheet, closedSheet, confirm, Row } from "../ui";
import { blockUser, getFriends } from "../api/friends";
import { useApiQuery } from "../api/queries";
import { ReportForm } from "../safety/ReportForm";
import {
  dropSharedPlaceLocally,
  removeSharedPlace,
} from "../sharing/removeShare";
import { useCopyPanel } from "../sharing/CopySheet";
import {
  copyShared,
  runCopyAndRemove,
  type CopyAndRemoveTarget,
} from "../sharing/copyAndRemove";
import { useSharePanel, useShareRowProps } from "../sharing/SharePanel";
import { requestSync } from "../sync/syncEngine";
import { useConnectivity } from "../map/connectivity";
import { useMirrorPlaceTypes, useMirrorTrips } from "../sync/useSyncQueries";
import type { MirrorPlace } from "../sync/mirrorStore";
import { deletePlaceLocal } from "../sync/outbox";
import { useFieldDefs } from "../customFields/useFieldDefs";
import {
  exportPlace,
  ExportUnsupportedError,
  savedMessage,
} from "../fileExport";

type GpsPlaceVerbId = PlaceVerbIdOn<"gps">;

/** The verbs that reach the server, so they dim with the reason offline. */
const NEEDS_CONNECTION: ReadonlySet<GpsPlaceVerbId> = new Set([
  "share",
  "copy",
  "copyAndRemove",
  "remove",
  "report",
  "blockOwner",
]);

export function PlaceOptionsSheet({
  place,
  surface,
  visible,
  onClose,
  onGone,
  onOpenPlace,
  onShowOnMap,
  onNavigateTo,
  onLogTrip,
  onEdit,
  onInfo,
  onError,
  onTopChange,
}: {
  place: MirrorPlace | null;
  /** The sheet's top edge once laid out (`BottomSheet`), for a map behind it
   *  that keeps the pin clear. */
  onTopChange?: (top: number | null) => void;
  /** Where the sheet was opened from: a row in the list, a pin on the map, or
   *  the place's own page. */
  surface: "row" | "pin" | "page";
  visible: boolean;
  onClose: () => void;
  /** The place is no longer this account's (deleted, or removed from the
   *  share): the page showing it must leave. */
  onGone?: () => void;
  /** Its detail page — the first row, because it is what tapping a pin did. */
  onOpenPlace: (place: MirrorPlace) => void;
  /** Fly the map to this place. The list's; the pin's verbs leave it out. */
  onShowOnMap?: (place: MirrorPlace) => void;
  /** Point the map's distance and bearing at this place. */
  onNavigateTo: (place: MirrorPlace) => void;
  /**
   * Open the trip form with this place already linked. The caller's, not this
   * sheet's: a form is a sheet of its own and nothing may open a second sheet
   * over an open one (DESIGN.md), so the caller closes this and opens that.
   */
  onLogTrip: (place: MirrorPlace) => void;
  /** Open the place form. The caller's, for the same reason as `onLogTrip`. */
  onEdit: (place: MirrorPlace) => void;
  onInfo: (message: string) => void;
  onError: (message: string) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const [sharing, setSharing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { defs: fieldDefs } = useFieldDefs("place");
  const placeTypes = useMirrorPlaceTypes();
  const online = useConnectivity() === "online";
  const trips = useMirrorTrips();

  const isOwner = place?.syncRole === "owner";
  // The place's own id: one added in the field is not on the server until the
  // outbox flushes, and the live-share verb dims with the reason until it is.
  const shareRowProps = useShareRowProps(online, place?.id);
  // THE sharing panel, the same one the place's detail screen renders — and
  // withheld on a place shared WITH this user, because re-sharing is the
  // owner's to do and the API refuses it. Memoised on the id: an object literal
  // reloads the hook forever.
  const shareTarget = useMemo(
    () =>
      place && isOwner ? ({ kind: "place", placeId: place.id } as const) : null,
    [place, isOwner],
  );
  const share = useSharePanel({
    target: shareTarget,
    itemLabel: place?.name ?? "",
    online,
    enabled: place != null,
    active: sharing,
  });

  // THE RECIPIENT'S OTHER TWO VERBS, as a second sub-mode of this sheet for the
  // same reason sharing is one: the copy panel has a photos switch to draw and
  // §6 says swap the content, never stack a sheet on a sheet.
  //
  // A mirrored place carries an `ownerId` and no name
  // (`removeShareConfirm`'s own note), so the copy and remove confirms fall
  // back to "the owner" themselves; only Report and Block read the name, from
  // the friends list below, because they name the person they act on.
  const [copyMode, setCopyMode] = useState<"copy" | "copyAndRemove" | null>(
    null,
  );
  const [copyBusy, setCopyBusy] = useState(false);
  // Report is a third sub-mode, for a place shared with this user.
  const [reporting, setReporting] = useState(false);
  const [reportDirty, setReportDirty] = useState(false);
  // The owner's name, read from the friends list only when one of their two
  // verbs is on screen: a mirrored place carries the owner's id and no name.
  const friendsQuery = useApiQuery(
    getFriends,
    t`Couldn't load your friends.`,
    visible && place != null && !isOwner && online,
  );
  const ownerName =
    friendsQuery.data?.find((friend) => friend.id === place?.ownerId)
      ?.username ?? null;

  // The sub-modes reset when the sheet closes. This component stays mounted
  // between openings — `visible` is a prop, not a remount — so a sub-mode left
  // set means the NEXT open lands inside it instead of on the verb list.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) {
      setSharing(false);
      setExporting(false);
      setCopyMode(null);
      setReporting(false);
    }
  }

  const copyTargets = useMemo<CopyAndRemoveTarget[]>(
    () =>
      place
        ? [{ entityType: "place", entityId: place.id, title: place.name }]
        : [],
    [place],
  );

  const copy = useCopyPanel({
    active: copyMode !== null,
    targets: copyTargets,
    mode: copyMode ?? "copy",
    // The owner's name is read only for Report and Block (`ownerName`), so
    // these confirms spell their own fallback — in both sentence positions. Passing "the owner" here would
    // put a lowercase word at the start of a sentence on the device.
    friendName: null,
    busy: copyBusy,
    online,
    onConfirm: (options) => {
      const [target] = copyTargets;
      if (!target) return;
      const bundled = copyMode === "copyAndRemove";
      setCopyBusy(true);
      void (async () => {
        if (bundled) {
          const outcome = await runCopyAndRemove([target], options);
          const report = copyAndRemoveOutcomeMessage(outcome);
          (report.tone === "error" ? onError : onInfo)(report.text);
          if (outcome.done.length > 0) onGone?.();
        } else {
          try {
            const media = await copyShared(target, options);
            const report = copyOutcomeMessage({
              copied: 1,
              failed: [],
              mediaSkipped: media.skipped,
              mediaOutOfSpace: media.outOfSpace,
            });
            (report.tone === "error" ? onError : onInfo)(report.text);
          } catch (err) {
            // Our own copy, never the error's: it may carry the name.
            console.error(err);
            onError(t`Couldn't save a copy of this place.`);
          }
          // A plain copy leaves nothing locally to update, so the pull is what
          // brings the new row in. The bundled verb does its own pull mid-way.
          void requestSync().catch((syncErr: unknown) =>
            console.error(syncErr),
          );
        }
        setCopyBusy(false);
        setCopyMode(null);
        onClose();
      })();
    },
  });

  if (!place) return closedSheet;

  const close = () => {
    setSharing(false);
    setExporting(false);
    setCopyMode(null);
    setReporting(false);
    onClose();
  };

  // Block asks first: it ends the friendship and every share, both ways, this
  // place with them.
  const confirmBlockOwner = async () => {
    const owner = place.ownerId;
    close();
    if (!(await confirm(blockConfirm(ownerName)))) return;
    blockUser(owner)
      .then(() => {
        onInfo(blockedMessage(ownerName));
        onGone?.();
        // The server has ended every share between the two, so drop this
        // place now rather than leave it on screen until the next pull. Its
        // own catch: the block has happened, and the pull drops it anyway.
        dropSharedPlaceLocally(place.id).catch((err: unknown) =>
          console.error(err),
        );
        // The owner's other places leave on the pull.
        void requestSync().catch((err: unknown) => console.error(err));
      })
      .catch((err: unknown) => {
        console.error(err);
        onError(messageFromError(err, BLOCK.failed));
      });
  };

  // Same path as a route's export: the user picks a folder and the file is
  // written there. A shared place exports too, as the share promise says.
  const save = (format: TExportFormat) => {
    close();
    exportPlace(
      place,
      format,
      [...fieldDefs, ...(place.fieldDefsSnapshot ?? [])],
      placeTypes.data ?? [],
    )
      .then((filename) => {
        // Null = the user backed out of the folder picker, not a failure.
        if (filename) onInfo(savedMessage(filename));
      })
      .catch((err: unknown) => {
        if (err instanceof ExportUnsupportedError) {
          onError(err.message);
          return;
        }
        // Our own copy, never the error's: it may carry the name.
        console.error(err);
        onError(t`Couldn't save that file.`);
      });
  };

  const confirmRemoveShare = async () => {
    const copy = removeShareConfirm({
      kindLabel: "place",
      itemName: place.name,
    });
    close();
    if (
      !(await confirm({
        confirmTitle: copy.title,
        confirmBody: copy.body,
        confirmLabel: t`Remove`,
        // Not destructive: alice keeps her place, its notes and its photos.
        tone: "filled",
      }))
    )
      return;
    removeSharedPlace(place.id)
      .then(() => {
        onInfo(t`Removed.`);
        onGone?.();
      })
      .catch((err: unknown) => {
        // Our own copy, never the error's: it may carry the name.
        console.error(err);
        onError(t`Couldn't remove this shared place.`);
      });
  };

  const confirmDelete = async () => {
    // The sentence is per-instance — it counts the trips that lose their link —
    // and it is written once, in placeDeleteConfirm (DESIGN.md). The count
    // is derived HERE from the mirrored trips rather than passed in, so neither
    // surface can hand this dialog a number of its own.
    const linkedTrips = (trips.data ?? []).filter((trip) =>
      trip.places.some((link) => link.id === place.id),
    ).length;
    const copy = placeDeleteConfirm({ name: place.name }, linkedTrips);
    close();
    if (!(await confirm(copy))) return;
    deletePlaceLocal(place.id)
      .then(() => {
        onInfo(placeDeleteDone(1));
        onGone?.();
      })
      .catch((err: unknown) => {
        // Our own copy, never the error's: it may carry the name.
        console.error(err);
        onError(t`Couldn't delete this place.`);
      });
  };

  // Exhaustive by type: every verb the contract gives Logjam GPS runs here.
  // The two that need a FORM are the caller's: a form is a sheet of its own,
  // so this one closes and the caller opens that one.
  const leaveFor = (go: (place: MirrorPlace) => void) => () => {
    close();
    go(place);
  };
  const run: Record<GpsPlaceVerbId, () => void> = {
    open: leaveFor(onOpenPlace),
    show: leaveFor((target) => onShowOnMap?.(target)),
    navigate: leaveFor(onNavigateTo),
    logTrip: leaveFor(onLogTrip),
    edit: leaveFor(onEdit),
    exportPlace: () => setExporting(true),
    share: () => setSharing(true),
    copy: () => setCopyMode("copy"),
    copyAndRemove: () => setCopyMode("copyAndRemove"),
    remove: () => void confirmRemoveShare(),
    delete: () => void confirmDelete(),
    report: () => setReporting(true),
    blockOwner: () => void confirmBlockOwner(),
  };

  const leaveSubMode = reporting
    ? () => setReporting(false)
    : sharing
      ? () => setSharing(false)
      : exporting
        ? () => setExporting(false)
        : copyMode
          ? () => setCopyMode(null)
          : null;

  return (
    <BottomSheet
      visible={visible}
      // Any sub-mode backs out to the verb list; only the list closes the
      // sheet.
      onClose={leaveSubMode ?? close}
      onTopChange={onTopChange}
      discard={
        reporting && reportDirty ? abandonConfirm(t`report`, true) : null
      }
      title={
        reporting
          ? REPORT.title
          : sharing
            ? share.title
            : exporting
              ? t`Export place`
              : copyMode
                ? copy.title
                : place.name
      }
      onBack={leaveSubMode ?? undefined}
      footer={copyMode ? copy.footer : undefined}
    >
      {reporting ? (
        <ReportForm
          target={{
            userId: place.ownerId,
            username: ownerName,
            item: { type: "place", id: place.id },
          }}
          onDirtyChange={setReportDirty}
          onSent={() => {
            close();
            onInfo(REPORT.thanks);
          }}
        />
      ) : sharing ? (
        share.body
      ) : exporting ? (
        <View style={styles.body}>
          {PLACE_EXPORT_FORMATS.map(({ value, label }) => (
            <Row
              key={value}
              icon="export"
              title={label}
              onPress={() => save(value)}
            />
          ))}
        </View>
      ) : copyMode ? (
        copy.body
      ) : (
        <View style={styles.body}>
          {placeVerbs("gps", surface, isOwner).map((verb, index, all) => (
            <Fragment key={verb.id}>
              {/* A rule above the verbs that end the user's relationship with
                  the place, so parting is never next to an ordinary verb. */}
              {verb.separated && index > 0 && !all[index - 1].separated ? (
                <View style={styles.rule} />
              ) : null}
              <Row
                icon={verb.icon}
                // Delete and Block the owner wear the warning; removing a
                // share destroys nothing.
                hue={verb.danger ? theme.warning : undefined}
                title={verb.label}
                {...(NEEDS_CONNECTION.has(verb.id) ? shareRowProps : {})}
                onPress={run[verb.id]}
              />
            </Fragment>
          ))}
        </View>
      )}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme) => ({
  body: { gap: spacing(1) },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: theme.line },
}));
