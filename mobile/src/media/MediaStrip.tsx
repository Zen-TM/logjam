import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  attachSummary,
  categoryHasThumbnail,
  mediaCategory,
  type MediaCategory,
  t,
} from "@logjam/shared";

import {
  radius,
  ON_SCRIM,
  scrim,
  spacing,
  withAlpha,
  makeStyles,
  useTheme,
  muted,
  wash,
} from "../theme";
import {
  attachMediaLocal,
  deleteMediaLocal,
  type PickedFile,
} from "../sync/mediaUpload";
import type { MirrorMedia } from "../sync/mirrorStore";
import { ADD_PHOTO_LABEL, PHOTO_SOURCES, pickMedia } from "./pickMedia";
import { attachBatch } from "./attachBatch";
import { stripOffers } from "./stripOffers";
import { BottomSheet, confirm, Row, Icon, type Glyph } from "../ui";
import { MediaViewer } from "./MediaViewer";

/**
 * Attachment strip for a place or a trip — the one media surface, used by both
 * detail screens.
 *
 * Not in `src/ui`: it owns picker permissions, file copying and outbox writes,
 * so it is a feature component that happens to be shared, not a kit primitive.
 *
 * Offline-first: a pendingUpload row renders immediately from its
 * local copy and carries an "Uploading…" badge; synced thumbs come from the
 * eager offline cache. Tapping opens it, long-press deletes after a confirm.
 * Adding queues through the outbox, so every source works with no signal.
 *
 * Photo sources live in a sheet rather than an Alert: there are more than
 * Android's three buttons. A way is added from `AddWaySheet` (`onAddWay`).
 *
 * PRIVACY: a photo and a route file are location evidence. Nothing here leaves the device except through the outbox's
 * authed upload; the error paths carry no filenames, place names or
 * coordinates. Guard: mobile/src/sentry/scrubEvent.test.ts.
 */

export function MediaStrip({
  kind,
  online = true,
  linkedType,
  linkedId,
  media,
  emptyHint,
  limit,
  onFailed,
  onAdded,
  onShowRoute,
  onAddWay,
  readOnly,
}: {
  /**
   * Which family of attachment this strip owns. Photos/videos and route files
   * are separate strips (as on the web) because they answer different questions
   * — "what did it look like" vs "where did we go" — and mixing them makes a
   * photo roll you have to visually filter.
   */
  kind: "media" | "track";
  /**
   * Whether uploads can actually move. A queued attachment says "Uploading…"
   * when that is true and "Waiting" when it isn't — a spinner-flavoured label
   * that never finishes reads as a bug rather than as a queue.
   */
  online?: boolean;
  linkedType: "place" | "tripLog";
  linkedId: string;
  /** All attachments for the row; this strip shows only its own `kind`. */
  media: MirrorMedia[];
  /** Shown after the add tile when there are no attachments yet. */
  emptyHint?: string;
  /**
   * How many attachments this strip accepts. At the limit the add tile is
   * replaced by a line saying so, rather than left there to fail on upload.
   *
   * A place takes exactly ONE route: the API rejects a second with 409 "This
   * place already has a track" (`api/src/routes/media.ts`), and a rejected
   * upload would sit in the outbox as a dead push. Photos are uncapped.
   */
  limit?: number;
  /** Routed to the screen's toast channel. */
  onFailed: (message: string) => void;
  /** Routed to the same channel, for the one line a successful pick leaves. */
  onAdded: (message: string) => void;
  /**
   * Show a route attachment on the map. Given for `kind="track"`, a tap opens
   * the map rather than the viewer — a line on a basemap is the only useful way
   * to read a GPX, and a full-screen "open it elsewhere" page is a dead end.
   */
  onShowRoute?: (item: MirrorMedia) => void;
  /**
   * The "Add a way" panel (`AddWaySheet`), owned by the screen: what a
   * `kind="track"` strip's add tile opens, as most of its sources are not
   * media at all. A place's one slot keeps the tile past the limit as
   * "Replace".
   */
  onAddWay?: () => void;
  /** Someone else owns the row: no Add, no press-and-hold delete. */
  readOnly?: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  /**
   * Work deferred until the source sheet has fully closed.
   *
   * Every system picker AND every permission request has to run with no Modal
   * on screen. `requestCameraPermissionsAsync()` called from inside the open
   * sheet never resolves at all — the dialog has no window to attach to, so the
   * promise simply hangs and the button looks dead. Closing first and running
   * the job from the sheet's `onClosed` is the only ordering that works.
   */
  const [pending, setPending] = useState<null | (() => void | Promise<void>)>(
    null,
  );
  const runAfterSheet = useCallback((job: () => void | Promise<void>) => {
    setPending(() => job);
    setChoosing(false);
  }, []);

  const attach = useCallback(
    async (files: PickedFile[]) => {
      setBusy(true);
      try {
        const { added, failed } = await attachBatch(files, (file) =>
          attachMediaLocal(linkedType, linkedId, file),
        );
        const summary = attachSummary(
          added.map((file) => mediaCategory(file.mimeType ?? "image/jpeg")),
          failed,
        );
        if (summary?.tone === "error") onFailed(summary.message);
        else if (summary) onAdded(summary.message);
      } finally {
        setBusy(false);
      }
    },
    [onAdded, onFailed, linkedId, linkedType],
  );

  const captureFrom = useCallback(
    async (source: "camera" | "library", kind: "photo" | "video") => {
      const files = await pickMedia(source, kind);
      if (files.length > 0) await attach(files);
    },
    [attach],
  );

  const shown = media.filter((item) => {
    const category = mediaCategory(item.mediaType);
    return kind === "track"
      ? category === "track"
      : category === "image" || category === "video";
  });

  const confirmDelete = useCallback(async (item: MirrorMedia) => {
    if (
      await confirm({
        confirmTitle: t`Delete this attachment?`,
        confirmBody: t`It goes from your account and your other devices. This can't be undone.`,
        confirmLabel: t`Delete`,
        tone: "destructive",
      })
    )
      void deleteMediaLocal(item).catch(console.error);
  }, []);

  const atLimit = limit != null && shown.length >= limit;
  const offers = stripOffers({ readOnly, atLimit, hasAddWay: !!onAddWay });

  return (
    <View>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        <View style={styles.row}>
          {/* The slot's panel can REPLACE what is in it, so its tile outlives
              the limit; a strip with no such panel still stops offering "Add"
              at the limit rather than failing on upload. */}
          {offers.add ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                kind !== "track"
                  ? ADD_PHOTO_LABEL
                  : atLimit
                    ? t`Replace this place's route`
                    : t`Add a way`
              }
              accessibilityState={{ busy }}
              // A second batch would run beside the first.
              onPress={() => {
                if (busy) return;
                if (kind === "track") onAddWay?.();
                else setChoosing(true);
              }}
              style={({ pressed }) => [
                styles.tile,
                styles.addTile,
                pressed && styles.addTilePressed,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={theme.accent} />
              ) : (
                <Icon
                  idea={atLimit ? "replace" : "add"}
                  size={20}
                  color={theme.accent}
                />
              )}
              <Text style={styles.addTileLabel}>
                {busy ? t`Adding…` : atLimit ? t`Replace` : t`Add`}
              </Text>
            </Pressable>
          ) : null}

          {shown.map((item, itemIndex) => (
            <AttachmentTile
              key={item.id}
              item={item}
              onPress={() =>
                kind === "track" && onShowRoute
                  ? onShowRoute(item)
                  : setViewerIndex(itemIndex)
              }
              onLongPress={
                offers.remove ? () => void confirmDelete(item) : undefined
              }
              online={online}
            />
          ))}

          {shown.length === 0 && emptyHint ? (
            <Text style={styles.emptyHint}>{emptyHint}</Text>
          ) : null}
          {atLimit && !readOnly ? (
            <Text style={styles.emptyHint}>
              {limit !== 1
                ? t`This holds up to ${limit ?? 0} attachments.`
                : t`One route per place.`}
            </Text>
          ) : null}
        </View>
      </ScrollView>

      <BottomSheet
        visible={choosing}
        onClose={() => setChoosing(false)}
        onClosed={() => {
          const job = pending;
          if (!job) return;
          setPending(null);
          // The job is a picker flow that can reject (a denied camera, a
          // document picker that failed): unhandled, a rejection would leave
          // the button unresponsive.
          void Promise.resolve(job()).catch((err: unknown) => {
            console.error(err);
            onFailed(t`Couldn't finish that. Try again.`);
          });
        }}
        title={ADD_PHOTO_LABEL}
      >
        <View style={styles.sheetBody}>
          {PHOTO_SOURCES.map((entry) => (
            <Row
              key={entry.title}
              icon={entry.icon}
              title={entry.title}
              onPress={() =>
                runAfterSheet(() => captureFrom(entry.source, entry.kind))
              }
            />
          ))}
          {busy ? <ActivityIndicator color={theme.accent} /> : null}
        </View>
      </BottomSheet>

      {viewerIndex !== null && shown.length > 0 ? (
        <MediaViewer
          items={shown}
          startIndex={Math.min(viewerIndex, shown.length - 1)}
          onClose={() => setViewerIndex(null)}
        />
      ) : null}
    </View>
  );
}

/**
 * One attachment. Images and videos show their thumbnail; a track file has none
 * by design, so it gets a glyph tile in its assigned track colour — the colour
 * the map draws it in.
 */
function AttachmentTile({
  item,
  online,
  onPress,
  onLongPress,
}: {
  item: MirrorMedia;
  online: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const category = mediaCategory(item.mediaType);
  const hasThumb = category !== null && categoryHasThumbnail(category);
  const tint = item.color ?? theme.neutral;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={item.filename ?? t`Attachment`}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.tileWrap}
    >
      {hasThumb && item.localThumbPath ? (
        <Image source={{ uri: item.localThumbPath }} style={styles.tile} />
      ) : (
        <View
          style={[
            styles.tile,
            styles.glyphTile,
            {
              backgroundColor: tint,
              borderColor: tint,
            },
          ]}
        >
          <Icon idea={glyphFor(category)} size={22} color={theme.onFill} />
          <Text
            style={[styles.glyphLabel, { color: theme.onFill }]}
            numberOfLines={2}
          >
            {item.filename ?? t`Attachment`}
          </Text>
        </View>
      )}
      {category === "video" ? (
        <View style={styles.playBadge}>
          <Icon idea="play" size={12} color={ON_SCRIM} />
        </View>
      ) : null}
      {item.syncState === "pendingUpload" ? (
        <View style={styles.pendingBadge}>
          <Text style={styles.pendingBadgeText}>
            {online ? t`Uploading…` : t`Waiting`}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function glyphFor(category: MediaCategory | null): Glyph {
  if (category === "track") return "route";
  if (category === "video") return "video";
  return "photo";
}

const TILE_SIZE = 96;

const useStyles = makeStyles((theme, textRole) => ({
  row: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  emptyHint: { ...muted(theme, textRole.detail), maxWidth: 200 },
  tileWrap: { position: "relative" },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radius.lg,
    backgroundColor: theme.card,
  },
  glyphTile: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    gap: spacing(0.25),
    padding: spacing(0.5),
  },
  glyphLabel: { ...muted(theme, textRole.meta), textAlign: "center" },
  playBadge: {
    position: "absolute",
    top: spacing(0.5),
    right: spacing(0.5),
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.light,
  },
  pendingBadge: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: scrim.heavy,
    paddingVertical: spacing(0.25),
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  },
  // Words on a scrim are white in every scheme (shared/DESIGN.md §7).
  pendingBadgeText: {
    ...textRole.caption,
    color: ON_SCRIM,
    textAlign: "center",
  },
  addTile: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.accent,
    backgroundColor: withAlpha(theme.accent, wash.selected),
    gap: spacing(0.25),
  },
  addTilePressed: { backgroundColor: withAlpha(theme.accent, wash.strong) },
  addTileLabel: { ...textRole.caption, color: theme.text },
  tileLoading: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.light,
    borderRadius: radius.lg,
  },
  sheetBody: { gap: spacing(1) },
  viewerBackdrop: {
    flex: 1,
    backgroundColor: scrim.photo,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing(2),
  },
  viewerImage: { width: "100%", height: "100%" },
  viewerUnavailable: {
    ...textRole.body,
    color: theme.textMuted,
    textAlign: "center",
  },
}));
