import { useEffect, useRef, useState } from "react";
import { mediaCategory, type MediaItem, t } from "@logjam/shared";
import classes from "./Lightbox.module.css";
import { Icon } from "../../ui";
import { useBackLayer } from "../../ui/backLayers";

// Full-res image/video overlay with a focus trap (WCAG 2.1.2 / 4.1.2). Shared
// by MediaGallery (grid thumbnails) and PlaceSlideshow so the close/Esc/focus
// behaviour lives in one place. Mounts only while an item is selected.
export default function Lightbox({
  item,
  onClose,
}: {
  item: MediaItem;
  onClose: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerBeforeRef = useRef<HTMLElement | null>(null);
  // Failed to load (e.g. a 404'd S3 object). Without this the
  // browser's broken-image glyph sits alone on the black backdrop.
  const [failed, setFailed] = useState(false);
  // A phone's Back closes the photo, not the page under it (`Dialog` does the
  // same for the kit's dialogs).
  useBackLayer(true, "overlay", onClose);

  useEffect(() => {
    triggerBeforeRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef.current?.focus();

    const container = containerRef.current;
    if (!container) return;
    // On the overlay itself, not the document: opened from a kit Dialog, the
    // dialog hears a document-bound Escape first and would close under it. The
    // overlay takes focus on any press inside it (tabIndex -1), so its keys
    // start here.
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !container) return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, video[controls], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute("disabled"));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }

    container.addEventListener("keydown", handleKeyDown);
    return () => {
      container.removeEventListener("keydown", handleKeyDown);
      triggerBeforeRef.current?.focus();
    };
  }, [onClose]);

  return (
    // Backdrop click-to-dismiss. Keyboard users close via Escape (handler above)
    // or the labelled button; focus is trapped, so the pointer-only backdrop is
    // an enhancement, not the sole control.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
    <div
      ref={containerRef}
      className={classes.lightbox}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t`Media preview`}
      tabIndex={-1}
    >
      <button
        ref={closeRef}
        className={classes.lightboxClose}
        onClick={onClose}
        aria-label={t`Close`}
      >
        <Icon idea="close" size={22} />
      </button>
      <div className={classes.lightboxContent}>
        {failed ? (
          <div className={classes.lightboxFallback}>
            <Icon idea="missingMedia" size={32} />
            <span>{t`Couldn't load ${item.filename}.`}</span>
          </div>
        ) : mediaCategory(item.mediaType) === "video" ? (
          <video
            className={classes.lightboxMedia}
            src={item.displayUrl}
            controls
            autoPlay
            onError={() => setFailed(true)}
          />
        ) : (
          <img
            className={classes.lightboxMedia}
            src={item.displayUrl}
            alt={item.filename}
            onError={() => setFailed(true)}
          />
        )}
      </div>
    </div>
  );
}
