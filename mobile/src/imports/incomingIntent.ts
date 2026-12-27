// A file another app opens with or shares to Logjam GPS. The OS hands over a
// content:// URI with no reliable filename or MIME, so the file KIND is classified by sniffing the leading
// bytes, never by extension (Guard: incomingIntent.test.ts).
//
// PRIVACY: the flow is identical to the picker imports — entirely
// device-local, no coordinates leave the device, errors are static strings.

import { t } from "@logjam/shared";

export type IncomingFileKind = "pdf" | "gpx" | "kml" | "kmz" | "geojson";

/** Sniff the file kind from its leading bytes. Null ⇒ unsupported. */
export function classifyIncomingBytes(
  bytes: Uint8Array,
): IncomingFileKind | null {
  if (bytes.length < 4) return null;
  // %PDF
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return "pdf";
  }
  // PK\x03\x04 — zip container; the vector importer digs the KML out.
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return "kmz";
  }
  const head = new TextDecoder()
    .decode(bytes.slice(0, 2048))
    .replace(/^﻿/, "")
    .trimStart();
  if (head.startsWith("{")) return "geojson";
  if (head.startsWith("<")) {
    // XML: root element decides. Search past the prolog/comments.
    if (/<gpx[\s>]/i.test(head)) return "gpx";
    if (/<kml[\s>]/i.test(head)) return "kml";
  }
  return null;
}

/**
 * The sender's name for the file, safe to show and to store as an import's
 * name: no path, control or direction characters, no leading dot, no file
 * extension, at most 100 characters. Null when nothing is left.
 */
export function cleanDisplayName(raw: string | null): string | null {
  const last = raw?.split(/[/\\]/).pop() ?? "";
  const name = Array.from(
    last.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim(),
  )
    .slice(0, 100)
    .join("")
    .replace(/\.(pdf|gpx|kml|kmz|geojson|json|xml|txt)$/i, "")
    .replace(/^\.+/, "")
    .trim();
  return name || null;
}

/** Filename for the extension-dispatching vector parser. */
export function syntheticNameFor(
  kind: Exclude<IncomingFileKind, "pdf">,
  name: string | null = null,
): string {
  // `.${kind}` is what the parser dispatches on: it follows the sniffed
  // contents, whatever extension the sender gave.
  const words = name ?? t`Shared file`;
  return `${words}.${kind}`;
}

/**
 * True for URIs that carry another app's document. Never `file://`: a sender
 * could point one at Logjam GPS's own private files (guard:
 * incomingIntent.test.ts, "takes content:// only"). Its own content providers
 * are refused natively, for the name and the copy alike (`incomingUri`).
 */
export function isFileIntentUrl(url: string): boolean {
  return url.startsWith("content://");
}
