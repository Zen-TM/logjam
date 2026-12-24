// The photos and PDFs a plan holds beside its places and ways: track notes, a
// topo diagram, a permit. A plan takes them and nothing else does: a PDF has no
// `mediaCategory`, so every other upload refuses one. Guard:
// api/src/__tests__/planDocuments.test.ts.
import {
  IMAGE_MIME_TYPES,
  MEDIA_EXTENSION_BY_MIME,
  mediaCategory,
  PDF_MIME_TYPE,
} from "./media.js";
import { t } from "./i18n.js";

export type PlanDocumentKind = "photo" | "pdf";

/** The most one photo or PDF in a plan may be, checked by the API against what
 *  S3 holds. */
export const PLAN_DOCUMENT_MAX_BYTES = 30 * 1024 * 1024;

export const PLAN_DOCUMENT_MIME_TYPES: readonly string[] = [
  ...IMAGE_MIME_TYPES,
  PDF_MIME_TYPE,
];

/** Which of the two a plan's file is; null for a way's file. */
export function planDocumentKind(mediaType: string): PlanDocumentKind | null {
  if (mediaType === PDF_MIME_TYPE) return "pdf";
  return mediaCategory(mediaType) === "image" ? "photo" : null;
}

/** The type a picked file goes up as, or null when a plan doesn't take it. A
 *  picker that reports no useful type leaves the extension to say. */
export function planDocumentType(
  filename: string,
  reported: string | null | undefined,
): string | null {
  if (reported && planDocumentKind(reported)) return reported;
  // A type the picker is sure of outranks the name: a HEIC called .jpg is not one.
  if (reported && reported !== "application/octet-stream") return null;
  const dot = filename.lastIndexOf(".");
  const extension = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  return (
    PLAN_DOCUMENT_MIME_TYPES.find(
      (mime) =>
        MEDIA_EXTENSION_BY_MIME[mime] ===
        (extension === "jpeg" ? "jpg" : extension),
    ) ?? null
  );
}

const MAX_MB = PLAN_DOCUMENT_MAX_BYTES / 1024 / 1024;

/** The words for adding, opening and saving them, on both clients. */
export const PLAN_DOCUMENTS = {
  title: t`Files`,
  audience: t`Everyone in this plan, including people who join later, can see and download what you add to it.`,
  limits: t`JPEG, PNG or WebP photos and PDFs, up to ${MAX_MB} MB each. They count towards your storage.`,
  metadata: t`The location saved in a photo is removed. A PDF is added as it is.`,
  choose: t`Choose files`,
  choosePhotos: t`Choose photos`,
  choosePdf: t`Choose a PDF`,
  takePhoto: t`Take photo`,
  adding: t`Adding…`,
  wrongType: t`A plan takes JPEG, PNG and WebP photos, and PDFs.`,
  tooBig: t`That file is over ${MAX_MB} MB.`,
  unreadablePhoto: t`That photo couldn't be read, so it wasn't added.`,
  addFailed: t`Couldn't add that file.`,
  openHint: t`Click to open`,
  fetching: t`Downloading…`,
  openFailed: t`Couldn't open that file.`,
  pdfFailed: t`Logjam GPS can't show this PDF. Download it to open it in another app.`,
  downloadFailed: t`Couldn't download that file.`,
} as const;

/** Why a picked file can't be added, or null when it can. */
export function planDocumentProblem(
  mediaType: string | null,
  sizeBytes: number,
): string | null {
  if (mediaType === null) return PLAN_DOCUMENTS.wrongType;
  return sizeBytes > PLAN_DOCUMENT_MAX_BYTES ? PLAN_DOCUMENTS.tooBig : null;
}

/** A plan's stored files, parted into its ways' and its photos and PDFs. */
export function splitPlanFiles<T extends { item: { mediaType: string } }>(
  files: readonly T[],
): { ways: T[]; documents: T[] } {
  const isDocument = (file: T) => planDocumentKind(file.item.mediaType) != null;
  return {
    ways: files.filter((file) => !isDocument(file)),
    documents: files.filter(isDocument),
  };
}
