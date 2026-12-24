// Takes the embedded metadata out of a photo before it leaves the device: a
// camera writes the coordinates it was taken at into the file, and whoever can
// open the photo can read them.
//
// Works on the container, never the pixels, so nothing is re-encoded. Each
// format keeps a list of the parts that affect how the picture LOOKS and drops
// the rest, so a kind of metadata nobody here has heard of goes too. The one
// value carried over is the EXIF orientation: without it a portrait photo
// displays on its side.
//
// Formats are told apart by their bytes, not the declared MIME type, which a
// picker can get wrong. Guard: photoMetadata.test.ts.

/** The file is not a JPEG, PNG or WebP this can read. Uploading it anyway
 *  could publish a location, so callers refuse the photo. */
export class UnreadablePhotoError extends Error {}

const unreadable = () => new UnreadablePhotoError("photo could not be parsed");

export function stripPhotoMetadata(
  bytes: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
  if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte))
    return stripPng(bytes);
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP")
    return stripWebp(bytes);
  throw unreadable();
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ── EXIF orientation ───────────────────────────────────────────

const ORIENTATION_TAG = 0x0112;

/** The orientation (2 to 8) in a TIFF block, or null for upright or unknown. */
function readOrientation(tiff: Uint8Array): number | null {
  const order = ascii(tiff, 0, 2);
  if (tiff.length < 8 || (order !== "II" && order !== "MM")) return null;
  const little = order === "II";
  const data = view(tiff);
  const ifd = data.getUint32(4, little);
  if (ifd + 2 > tiff.length) return null;
  const count = data.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (data.getUint16(entry, little) !== ORIENTATION_TAG) continue;
    const value = data.getUint16(entry + 8, little);
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
}

/** A TIFF block holding the orientation and nothing else. */
function orientationTiff(orientation: number): Uint8Array {
  // "MM", 42, IFD at 8; one entry: the tag, SHORT, count 1, value; no next IFD.
  return Uint8Array.of(
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8],
    ...[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
    ...[0, 0, 0, 0],
  );
}

const EXIF_HEADER = Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0); // "Exif\0\0"

const hasExifHeader = (bytes: Uint8Array) =>
  EXIF_HEADER.every((byte, i) => bytes[i] === byte);

// ── JPEG ───────────────────────────────────────────────────────

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;

function keepsJpegSegment(marker: number, body: Uint8Array): boolean {
  if (marker === APP0) return ascii(body, 0, 5) === "JFIF\0";
  if (marker === APP2) return ascii(body, 0, 12) === "ICC_PROFILE\0";
  // Says how the colours are encoded; without it some photos turn pink.
  if (marker === APP14) return ascii(body, 0, 5) === "Adobe";
  // Frame headers, tables and scans.
  return marker >= 0xc0 && marker <= 0xdf;
}

/** Where a scan's compressed data ends: the next real marker, or the end. */
function scanEnd(bytes: Uint8Array, from: number): number {
  // indexOf rather than a byte loop: it is native, and a phone's JS engine
  // would spend most of a second stepping through a full-size photo.
  let at = bytes.indexOf(0xff, from);
  while (at !== -1 && at + 1 < bytes.length) {
    const next = bytes[at + 1];
    // A stuffed 0xff, a restart marker and a fill byte are all scan data.
    const inScan =
      next === 0 || (next >= 0xd0 && next <= 0xd7) || next === 0xff;
    if (!inScan) return at;
    at = bytes.indexOf(0xff, at + (next === 0xff ? 1 : 2));
  }
  return bytes.length;
}

function stripJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [];
  let orientation: number | null = null;
  let scanned = false;
  let at = 2;
  // Ends at the image's own end marker: a phone appends a motion photo's
  // video, or a second image with its own EXIF, after it.
  while (at < bytes.length) {
    // Stray bytes between segments are skipped, as browsers skip them, and
    // never copied.
    at = bytes.indexOf(0xff, at);
    if (at === -1) throw unreadable();
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === EOI) break;
    // These carry no length: a stuffed byte, a restart, a second start.
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= SOI)) {
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) throw unreadable();
    const length = view(bytes).getUint16(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) throw unreadable();
    const body = bytes.subarray(at + 4, end);
    if (marker === APP1 && hasExifHeader(body))
      orientation ??= readOrientation(body.subarray(EXIF_HEADER.length));
    if (marker === SOS) {
      scanned = true;
      const stop = scanEnd(bytes, end);
      kept.push(bytes.subarray(at, stop));
      at = stop;
      continue;
    }
    if (keepsJpegSegment(marker, body)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (!scanned) throw unreadable();
  const head = [Uint8Array.of(0xff, SOI)];
  if (orientation !== null) {
    const body = concat([EXIF_HEADER, orientationTiff(orientation)]);
    head.push(Uint8Array.of(0xff, APP1, 0, body.length + 2), body);
  }
  // A cut-off photo has no end marker; it still displays, so it gets one.
  return concat([...head, ...kept, Uint8Array.of(0xff, EOI)]);
}

// ── PNG ────────────────────────────────────────────────────────

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// Pixels and palette, colour and transparency, pixel shape, animation.
const PNG_KEPT = new Set([
  ...["IHDR", "PLTE", "IDAT", "IEND"],
  ...["cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "cICP", "mDCV", "cLLI"],
  ...["bKGD", "hIST", "tRNS", "sPLT", "pHYs"],
  ...["acTL", "fcTL", "fdAT"],
]);

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function pngChunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  view(out).setUint32(0, body.length);
  out.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  );
  out.set(body, 8);
  view(out).setUint32(body.length + 8, crc32(out.subarray(4, body.length + 8)));
  return out;
}

function stripPng(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [bytes.subarray(0, PNG_SIGNATURE.length)];
  let at = PNG_SIGNATURE.length;
  while (at + 12 <= bytes.length) {
    const length = view(bytes).getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) throw unreadable();
    const type = ascii(bytes, at + 4, 4);
    if (PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end));
    if (type === "eXIf") {
      const orientation = readOrientation(bytes.subarray(at + 8, end - 4));
      if (orientation !== null)
        kept.push(pngChunk("eXIf", orientationTiff(orientation)));
    }
    if (type === "IEND") return concat(kept);
    at = end;
  }
  throw unreadable();
}

// ── WebP ───────────────────────────────────────────────────────

const WEBP_KEPT = new Set([
  "VP8 ",
  "VP8L",
  "VP8X",
  "ALPH",
  "ANIM",
  "ANMF",
  "ICCP",
]);
const VP8X_EXIF_FLAG = 0x08;
const VP8X_XMP_FLAG = 0x04;

function webpChunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length + (body.length % 2));
  out.set(
    [...type].map((c) => c.charCodeAt(0)),
    0,
  );
  view(out).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

function stripWebp(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [];
  let header: Uint8Array | null = null;
  let orientation: number | null = null;
  const end = Math.min(bytes.length, view(bytes).getUint32(4, true) + 8);
  let at = 12;
  while (at + 8 <= end) {
    const type = ascii(bytes, at, 4);
    const length = view(bytes).getUint32(at + 4, true);
    const bodyEnd = at + 8 + length;
    if (bodyEnd > end) throw unreadable();
    const body = bytes.subarray(at + 8, bodyEnd);
    if (WEBP_KEPT.has(type)) {
      // Rebuilt, so the flag edit below never writes to the caller's bytes and
      // an odd chunk always has its padding byte.
      const chunk = webpChunk(type, body);
      if (type === "VP8X" && length > 0) header = chunk;
      kept.push(chunk);
    }
    if (type === "EXIF")
      orientation ??= readOrientation(
        // Some writers put the JPEG header in front.
        hasExifHeader(body) ? body.subarray(EXIF_HEADER.length) : body,
      );
    at = bodyEnd + (length % 2);
  }
  if (kept.length === 0) throw unreadable();
  if (header) {
    header[8] &= ~(VP8X_EXIF_FLAG | VP8X_XMP_FLAG);
    if (orientation !== null) {
      header[8] |= VP8X_EXIF_FLAG;
      kept.push(webpChunk("EXIF", orientationTiff(orientation)));
    }
  }
  const out = concat([bytes.subarray(0, 12), ...kept]);
  view(out).setUint32(4, out.length - 8, true);
  return out;
}
