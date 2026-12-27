import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type TouchEvent,
} from "react";
import { createPortal } from "react-dom";
import { mediaCategory, type MediaItem, t } from "@logjam/shared";
import classes from "./Lightbox.module.css";
import { Icon, IconButton } from "../../ui";
import { useBackLayer } from "../../ui/backLayers";

/** A finger that travels less than this has pressed, not swiped. */
const SWIPE_MIN_PX = 48;
/** The foot of a playing video, where the browser draws its scrubber: a drag
 *  there seeks. */
const VIDEO_CONTROLS_PX = 80;

const isVideo = (item: MediaItem) => mediaCategory(item.mediaType) === "video";

// One photo or video. Keyed by item, so a step unmounts the last one: its video
// stops, and its failure is not the next one's.
function Slide({ item }: { item: MediaItem }) {
  // Failed to load (e.g. a 404'd S3 object). Without this the browser's
  // broken-image glyph sits alone on the black backdrop.
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <div className={classes.fallback}>
        <Icon idea="missingMedia" size={32} />
        <span>{t`Couldn't load ${item.filename}.`}</span>
      </div>
    );
  return isVideo(item) ? (
    <video
      className={classes.media}
      src={item.displayUrl}
      poster={item.thumbnailUrl ?? undefined}
      controls
      autoPlay
      playsInline
      onError={() => setFailed(true)}
    />
  ) : (
    <img
      className={classes.media}
      src={item.displayUrl}
      alt={item.filename}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * Full-size photos and videos, stepped through with the arrows, the arrow keys
 * or a swipe, wrapping at the ends as `PlaceSlideshow` does. Shared by it and
 * `MediaGallery`; mounts only while open.
 *
 * A native modal `<dialog>`, as the kit's `Dialog` is: the top layer puts it
 * over the nav rail and the map's buttons, which a z-index inside the panel
 * cannot, and the browser supplies the focus trap.
 */
export default function Lightbox({
  items,
  startId,
  onClose,
}: {
  /** Photos and videos only, in the order the caller shows them. */
  items: MediaItem[];
  startId: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const touchRef = useRef<{ x: number; y: number } | null>(null);
  // As they were on opening: a refetch behind the viewer signs new URLs, which
  // would restart a playing video.
  const [shown] = useState(items);
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      shown.findIndex((item) => item.id === startId),
    ),
  );
  const count = shown.length;
  const step = (delta: number) =>
    setIndex((prev) => (prev + delta + count) % count);

  // A phone's Back closes the photo, not the page under it (`Dialog` does the
  // same for the kit's dialogs).
  useBackLayer(true, "overlay", onClose);

  useEffect(() => {
    for (const delta of [1, -1]) {
      const near = shown[(index + delta + count) % count];
      const src = isVideo(near) ? near.thumbnailUrl : near.displayUrl;
      if (src) new Image().src = src;
    }
  }, [shown, index, count]);

  const close = useEffectEvent(onClose);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    // Nothing behind the viewer hears its keys (a list's arrows, a page's
    // Escape).
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    // Alt+Left is the browser's Back, and a focused video seeks with its arrows.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.target instanceof HTMLVideoElement) return;
    if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "ArrowRight") step(1);
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => onKey(event);
    // A step or a failed load takes a focused video off the page, and focus
    // falls to the body: the viewer is modal, so those keys are still its own.
    const onStrayKeyDown = (event: KeyboardEvent) => {
      if (!dialog.contains(event.target as Node)) onKey(event);
    };
    const onCancel = (event: Event) => {
      event.preventDefault();
      close();
    };
    // Chrome closes a dialog whose cancel was prevented twice; and StrictMode's
    // remount queues a `close` that lands once it is open again (`Dialog`).
    const onNativeClose = () => {
      if (!dialog.open) close();
    };
    dialog.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onStrayKeyDown, true);
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);
    return () => {
      dialog.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onStrayKeyDown, true);
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
      // Closed before focus moves: the opener is inert while this is modal.
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function onTouchStart(event: TouchEvent) {
    const touch = event.touches[0];
    const target = event.target as Element;
    const seeking =
      target instanceof HTMLVideoElement &&
      touch.clientY > target.getBoundingClientRect().bottom - VIDEO_CONTROLS_PX;
    // Two fingers zoom, and one finger on a zoomed photo pans it.
    const zooming =
      event.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1;
    touchRef.current =
      seeking || zooming ? null : { x: touch.clientX, y: touch.clientY };
  }

  function onTouchEnd(event: TouchEvent) {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start || count < 2) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy)) return;
    step(dx < 0 ? 1 : -1);
  }

  return createPortal(
    // Backdrop click-to-dismiss and swipe are pointer extras: Escape, the arrow
    // keys and the labelled buttons do the same.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
    <dialog
      ref={dialogRef}
      className={classes.lightbox}
      aria-label={t`Media preview`}
      onClick={(e) => {
        // The portal's events still bubble to the React parent.
        e.stopPropagation();
        if (!(e.target as Element).closest("button, img, video")) onClose();
      }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={() => {
        touchRef.current = null;
      }}
    >
      <IconButton
        ref={closeRef}
        tone="onPhoto"
        icon="close"
        size={22}
        className={classes.close}
        label={t`Close`}
        onClick={onClose}
      />
      {count > 1 && (
        <>
          <IconButton
            tone="onPhoto"
            icon="back"
            size={22}
            className={classes.previous}
            label={t`Previous attachment`}
            onClick={() => step(-1)}
          />
          <IconButton
            tone="onPhoto"
            icon="forward"
            size={22}
            className={classes.next}
            label={t`Next attachment`}
            onClick={() => step(1)}
          />
          <p className={classes.count} aria-live="polite">
            {`${index + 1} / ${count}`}
          </p>
        </>
      )}
      <div className={classes.stage}>
        <Slide key={shown[index].id} item={shown[index]} />
      </div>
    </dialog>,
    document.body,
  );
}
