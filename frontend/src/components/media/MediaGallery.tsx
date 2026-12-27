import { useState } from "react";
import {
  mediaCategory,
  trackDisplayName,
  type MediaItem,
  t,
} from "@logjam/shared";
import { deleteMedia } from "../../placeUtils";
import { messageFromError } from "../../errors/messageFromError";
import ConfirmDialog from "../dialogs/ConfirmDialog";
import { triggerDownload } from "../../download";
import { deleteFileConfirm } from "./mediaFiles";
import Lightbox from "./Lightbox";
import TrackIcon from "./TrackIcon";
import classes from "./MediaGallery.module.css";
import { ErrorBanner, Icon, IconButton, Menu, Row } from "../../ui";

// `variant` selects which media this gallery surfaces:
//   all     → visual grid + track list (default; legacy behaviour)
//   visual  → photos/videos only
//   tracks  → GPX/KML only
export default function MediaGallery({
  media,
  canDelete,
  onDeleted,
  emptyText,
  variant = "all",
  onShowTrack,
}: {
  media: MediaItem[];
  canDelete: boolean;
  onDeleted: (id: string) => void;
  emptyText?: string;
  variant?: "all" | "visual" | "tracks";
  /** Draws a track on the map: a press on its row does this. Absent where the
   *  map can't be seen (a form), and the row is then a link to the file. */
  onShowTrack?: (file: MediaItem) => void;
}) {
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One-tap Trash2 permanently deletes the S3 object with no
  // recovery. Route through the same ConfirmDialog every other destructive
  // surface uses (e.g. the track-card delete in PlaceDetailPanel).
  const [pendingDelete, setPendingDelete] = useState<MediaItem | null>(null);
  // Thumbnails that failed to load (e.g. a 404'd S3 object). Tracked
  // by id so a broken thumb shows a labelled fallback instead of the browser's
  // broken-image glyph.
  const [failedThumbIds, setFailedThumbIds] = useState<Set<string>>(new Set());

  const tracks = media.filter((m) => mediaCategory(m.mediaType) === "track");
  const visual = media.filter((m) => mediaCategory(m.mediaType) !== "track");
  const showVisual = variant !== "tracks";
  const showTracks = variant !== "visual";

  async function handleDelete(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      await deleteMedia(id);
      onDeleted(id);
      // Only close the confirm on success — an error leaves it open (with the
      // banner inside) so the user sees why and can retry, matching the
      // track-card delete in PlaceDetailPanel (MediaGallery.test.tsx).
      setPendingDelete(null);
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't delete file.`));
    } finally {
      setDeletingId(null);
    }
  }

  // Empty when nothing relevant to this variant is present.
  const relevant =
    variant === "visual" ? visual : variant === "tracks" ? tracks : media;
  if (relevant.length === 0) {
    return <div className={classes.empty}>{emptyText ?? t`No files yet.`}</div>;
  }

  return (
    <div className={classes.root}>
      {showVisual && visual.length > 0 && (
        <div className={classes.grid}>
          {visual.map((m) => {
            const isVideo = mediaCategory(m.mediaType) === "video";
            return (
              <div key={m.id} className={classes.tile}>
                <button
                  type="button"
                  className={classes.tileButton}
                  onClick={() => setLightboxId(m.id)}
                  aria-label={
                    isVideo
                      ? t`Play video ${m.filename}`
                      : t`View ${m.filename}`
                  }
                >
                  {m.thumbnailUrl && !failedThumbIds.has(m.id) ? (
                    <img
                      className={classes.thumb}
                      src={m.thumbnailUrl}
                      alt={m.filename}
                      loading="lazy"
                      onError={() =>
                        setFailedThumbIds((prev) => new Set(prev).add(m.id))
                      }
                    />
                  ) : (
                    <div className={classes.thumbFallback}>
                      <Icon idea="missingMedia" size={18} />
                      <span>{m.filename}</span>
                    </div>
                  )}
                  {isVideo && (
                    <span className={classes.playBadge}>
                      <Icon idea="play" size={16} />
                    </span>
                  )}
                </button>
                {canDelete && (
                  <button
                    type="button"
                    className={classes.deleteBtn}
                    onClick={() => setPendingDelete(m)}
                    disabled={deletingId === m.id}
                    aria-label={t`Delete ${m.filename}`}
                  >
                    <Icon idea="delete" size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showTracks && tracks.length > 0 && (
        <div className={classes.trackList}>
          {/* A row's press draws the track where it can; otherwise it is a
              link to the file (frontend/DESIGN.md §3). Download is behind the
              ⋯ either way, like any other verb of a row's. */}
          {tracks.map((m) => (
            <Row
              key={m.id}
              leading={
                m.color ? (
                  <TrackIcon color={m.color} />
                ) : (
                  <Icon idea="export" size={16} />
                )
              }
              title={trackDisplayName(m.filename)}
              {...(onShowTrack
                ? { onOpen: () => onShowTrack(m) }
                : { href: m.displayUrl, download: m.filename })}
              trailing={
                <Menu
                  label={t`Actions for ${trackDisplayName(m.filename)}`}
                  title={trackDisplayName(m.filename)}
                  placement="right-start"
                  entries={[
                    {
                      id: "download",
                      label: t`Download`,
                      icon: "download",
                      onSelect: () => triggerDownload(m.displayUrl, m.filename),
                    },
                    ...(canDelete
                      ? [
                          {
                            id: "delete",
                            label: t`Delete`,
                            icon: "delete" as const,
                            danger: true,
                            onSelect: () => setPendingDelete(m),
                          },
                        ]
                      : []),
                  ]}
                  trigger={(props) => (
                    <IconButton
                      {...props}
                      icon="overflow"
                      label={t`Actions for ${trackDisplayName(m.filename)}`}
                    />
                  )}
                />
              }
            />
          ))}
        </div>
      )}

      {lightboxId && (
        <Lightbox
          items={visual}
          startId={lightboxId}
          onClose={() => setLightboxId(null)}
        />
      )}

      <ConfirmDialog
        open={pendingDelete != null}
        copy={pendingDelete && deleteFileConfirm(pendingDelete.filename)}
        busy={deletingId === pendingDelete?.id}
        onConfirm={() => pendingDelete && void handleDelete(pendingDelete.id)}
        onClose={() => setPendingDelete(null)}
      >
        {/* Rendered inside the dialog (not the page behind it) — the
            modal backdrop would otherwise hide a page-level ErrorBanner. */}
        {error && (
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        )}
      </ConfirmDialog>
    </div>
  );
}
