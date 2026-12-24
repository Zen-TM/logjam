import { useRef, useState } from "react";
import {
  attachSummary,
  UnreadablePhotoError,
  type MediaCategory,
  type MediaItem,
  type MediaLinkedType,
  plural,
  t,
} from "@logjam/shared";
import { uploadMedia } from "../../placeUtils";
import { resolveMediaType, generateThumbnail } from "./mediaFiles";
import { messageFromError } from "../../errors/messageFromError";
import classes from "./MediaUpload.module.css";
import { FieldError, Icon } from "../../ui";
import { useToast } from "../feedback/ToastProvider";

// One uploader serves both surfaces; the category narrows what's accepted.
//   visual → photos + videos      track → GPX/KML only      (undefined → all)
type UploadCategory = "visual" | "track";

const ACCEPT_BY_CATEGORY: Record<UploadCategory, string> = {
  visual:
    "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm",
  track: ".gpx,.kml",
};
const ACCEPT_ALL = `${ACCEPT_BY_CATEGORY.visual},${ACCEPT_BY_CATEGORY.track}`;

const HINT_BY_CATEGORY: Record<UploadCategory, string> = {
  visual: t`Photos & videos`,
  track: t`GPX or KML`,
};

export default function MediaUpload({
  linkedType,
  linkedId,
  onUploaded,
  onBusyChange,
  disabled,
  resolveLinkedId,
  category,
  maxFiles,
  disabledReason,
}: {
  linkedType: MediaLinkedType;
  linkedId: string;
  onUploaded: (item: MediaItem) => void;
  /** Called as an upload starts and ends, so a dialog can hold its exits. */
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  // When set, awaited once per upload batch to obtain the linkedId. Lets a
  // not-yet-saved entity (e.g. a draft trip log) be materialised on first
  // upload instead of requiring an existing id up front.
  resolveLinkedId?: () => Promise<string>;
  // Constrain accepted files. Mismatched files are rejected client-side; the
  // server still validates authoritatively.
  category?: UploadCategory;
  // Cap files per selection (e.g. 1 for a place's single track). When 1, the
  // native picker is single-select.
  maxFiles?: number;
  // When set, the dropzone is locked and shows this text instead of the hint
  // (e.g. "This place already has a track").
  disabledReason?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const toast = useToast();

  const accept = category ? ACCEPT_BY_CATEGORY[category] : ACCEPT_ALL;
  const subHint = category
    ? HINT_BY_CATEGORY[category]
    : t`Photos, videos, GPX/KML`;
  const locked = Boolean(disabled) || Boolean(disabledReason) || busy;

  function categoryAllowed(
    resolvedCategory: "image" | "video" | "track",
  ): boolean {
    if (!category) return true;
    if (category === "track") return resolvedCategory === "track";
    return resolvedCategory !== "track";
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    // Snapshot before any await: the caller resets the input value (emptying
    // the live FileList) immediately after invoking us.
    const selected = Array.from(files);
    setErrors([]);
    const failures: string[] = [];
    const added: MediaCategory[] = [];
    if (maxFiles != null && selected.length > maxFiles) {
      setErrors([
        plural(
          maxFiles,
          "You can upload at most # file here.",
          "You can upload at most # files here.",
        ),
      ]);
      return;
    }
    setBusy(true);
    onBusyChange?.(true);
    try {
      const targetId = resolveLinkedId ? await resolveLinkedId() : linkedId;
      for (const file of selected) {
        const resolved = resolveMediaType(file);
        if (!resolved) {
          failures.push(t`${file.name}: unsupported file type`);
          continue;
        }
        if (!categoryAllowed(resolved.category)) {
          failures.push(
            category === "track"
              ? t`${file.name}: expected a GPX or KML file`
              : t`${file.name}: expected a photo or video`,
          );
          continue;
        }
        try {
          const thumbnail = await generateThumbnail(file, resolved.category);
          const item = await uploadMedia({
            linkedType,
            linkedId: targetId,
            file,
            mediaType: resolved.mediaType,
            thumbnail,
          });
          onUploaded(item);
          added.push(resolved.category);
        } catch (err) {
          console.error(err);
          const detail =
            err instanceof UnreadablePhotoError
              ? t`this photo couldn't be read, so it wasn't uploaded`
              : messageFromError(err, "");
          failures.push(
            detail
              ? t`${file.name}: ${detail}`
              : t`${file.name}: upload failed`,
          );
        }
      }
    } catch (err) {
      console.error(err);
      failures.push(messageFromError(err, t`Couldn't prepare upload.`));
    }
    setErrors(failures);
    setBusy(false);
    onBusyChange?.(false);
    // A failure has one place: the list under the dropzone names each file, so
    // the toast says only what went in, and nothing when nothing did.
    const summary = attachSummary(added, failures.length, {
      failuresListed: true,
    });
    if (summary) toast.done(summary.message);
  }

  return (
    <div className={classes.root}>
      <div
        className={[
          classes.dropzone,
          dragging ? classes.dragging : "",
          locked ? classes.locked : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => {
          if (!locked) inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!locked) setDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!locked) void handleFiles(e.dataTransfer.files);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !locked)
            inputRef.current?.click();
        }}
      >
        {busy ? (
          <Icon idea="loading" size={20} className={classes.spinner} />
        ) : (
          <Icon idea="upload" size={20} />
        )}
        <span className={classes.hint}>
          {busy
            ? t`Uploading…`
            : disabledReason
              ? disabledReason
              : t`Drop files or click to upload`}
        </span>
        {!disabledReason && <span className={classes.sub}>{subHint}</span>}
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={maxFiles !== 1}
          hidden
          onChange={(e) => {
            const input = e.target;
            // handleFiles copies the FileList synchronously (Array.from) before
            // its first await, so resetting value afterwards is safe. Resetting
            // before would empty the live FileList and drop the selection.
            void handleFiles(input.files);
            input.value = "";
          }}
        />
      </div>
      {errors.map((message, i) => (
        <FieldError key={i} message={message} />
      ))}
    </div>
  );
}
