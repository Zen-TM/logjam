import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { stripPhotoMetadata, UnreadablePhotoError } from "./photoMetadata.js";

// Made-up files: every piece of metadata is the word SECRET.
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const be16 = (n: number) => [n >> 8, n & 255];
const be32 = (n: number) => [...be16(n >>> 16), ...be16(n & 0xffff)];
const le32 = (n: number) => be32(n).reverse();
const bytes = (...parts: number[][]) => Uint8Array.from(parts.flat());
const text = (out: Uint8Array) => String.fromCharCode(...out);
const SECRET = ascii("SECRET");

/** A little-endian TIFF block: the orientation, then SECRET after the IFD. */
const tiff = (orientation: number) => [
  ...[...ascii("II"), 42, 0, ...le32(8), 1, 0],
  ...[0x12, 0x01, 3, 0, ...le32(1), orientation, 0, 0, 0],
  ...[...le32(0), ...SECRET],
];
/** What is left of it: big-endian, the orientation and nothing else. */
const cleanTiff = (orientation: number) => [
  ...[...ascii("MM"), 0, 42, ...be32(8), 0, 1],
  ...[0x01, 0x12, 0, 3, ...be32(1), 0, orientation, 0, 0, ...be32(0)],
];

// ── JPEG ──
const segment = (marker: number, body: number[]) => [
  ...[0xff, marker, ...be16(body.length + 2), ...body],
];
const EXIF = ascii("Exif\0\0");
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const JFIF = segment(0xe0, ascii("JFIF\0rest"));
const ICC = segment(0xe2, ascii("ICC_PROFILE\0profile"));
const ADOBE = segment(0xee, ascii("Adobe rest"));
const TABLE = segment(0xdb, [1, 2, 3]);
// Scan data holding a stuffed 0xff, a restart marker and a fill byte.
const SCAN = [...segment(0xda, [1]), 9, 0xff, 0, 8, 0xff, 0xd3, 7, 0xff];

const jpeg = (orientation: number) =>
  bytes(
    SOI,
    JFIF,
    segment(0xe1, [...EXIF, ...tiff(orientation)]),
    segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0SECRET")),
    ICC,
    segment(0xe2, ascii("MPF\0SECRET")),
    segment(0xed, SECRET),
    ADOBE,
    segment(0xfe, SECRET),
    segment(0xf0, SECRET), // a marker reserved for extensions
    TABLE,
    SCAN,
    segment(0xfe, SECRET), // between two scans of a progressive photo
    SCAN,
    EOI,
    SECRET, // a motion photo's video sits here
  );

// ── PNG ──
const chunk = (type: string, body: number[]) => [
  ...[...be32(body.length), ...ascii(type), ...body, 0, 0, 0, 0],
];
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
const IHDR = chunk("IHDR", [1, 2, 3]);
const PROFILE = chunk("iCCP", ascii("profile"));
const IDAT = chunk("IDAT", [...deflateSync(Uint8Array.of(0, 0))]);
const IEND = chunk("IEND", []);
const png = (orientation: number) =>
  bytes(
    PNG_START,
    IHDR,
    PROFILE,
    chunk("eXIf", tiff(orientation)),
    ...["tEXt", "zTXt", "iTXt", "tIME", "prVt"].map((t) => chunk(t, SECRET)),
    IDAT,
    IEND,
    SECRET,
  );

// ── WebP ──
const riff = (type: string, body: number[]) => [
  ...[...ascii(type), ...le32(body.length), ...body],
  ...(body.length % 2 ? [0] : []),
];
const webpFile = (...chunks: number[][]) => {
  const body = [...ascii("WEBP"), ...chunks.flat()];
  return bytes(ascii("RIFF"), le32(body.length), body);
};
const ICC_ALPHA = 0x30;
const vp8x = (flags: number) =>
  riff("VP8X", [flags, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
const PIXELS = riff("VP8 ", [1, 2, 3]);
const webp = (orientation: number, exifHeader: number[] = []) =>
  webpFile(
    vp8x(ICC_ALPHA | 0x0c),
    riff("ICCP", ascii("profile")),
    PIXELS,
    riff("EXIF", [...exifHeader, ...tiff(orientation)]),
    riff("XMP ", SECRET),
    riff("prVt", SECRET),
  );

describe("stripPhotoMetadata", () => {
  // Mutation: keep any one of the metadata parts (add its marker, chunk or
  // FourCC to the kept list), or stop ending a JPEG or PNG at its end marker.
  it.each([
    ["JPEG", jpeg(6)],
    ["PNG", png(6)],
    ["WebP", webp(6)],
  ])("leaves no metadata in a %s", (_name, photo) => {
    expect(text(photo)).toContain("SECRET");
    expect(text(stripPhotoMetadata(photo))).not.toContain("SECRET");
  });

  // Mutation: drop the ICC, Adobe or JFIF case, or end the scan at a stuffed
  // byte, a restart marker or a fill byte.
  it("keeps every part of a JPEG that draws it, and its orientation", () => {
    expect(stripPhotoMetadata(jpeg(6))).toEqual(
      bytes(
        SOI,
        segment(0xe1, [...EXIF, ...cleanTiff(6)]),
        JFIF,
        ICC,
        ADOBE,
        TABLE,
        SCAN,
        SCAN,
        EOI,
      ),
    );
  });

  // Mutation: get the chunk's CRC wrong (Node's zlib is the reference below).
  it("keeps every part of a PNG that draws it, and its orientation", async () => {
    const { crc32 } = await import("node:zlib");
    const body = Uint8Array.from([...ascii("eXIf"), ...cleanTiff(6)]);
    expect(stripPhotoMetadata(png(6))).toEqual(
      bytes(
        PNG_START,
        IHDR,
        PROFILE,
        [...be32(body.length - 4), ...body, ...be32(crc32(body))],
        IDAT,
        IEND,
      ),
    );
  });

  // Mutation: leave the VP8X flags, or the RIFF size, as they were.
  it.each([
    ["bare", []],
    ["behind a JPEG header", EXIF],
  ])("keeps every part of a WebP that draws it (EXIF %s)", (_n, header) => {
    expect(stripPhotoMetadata(webp(6, header))).toEqual(
      webpFile(
        vp8x(ICC_ALPHA | 0x08),
        riff("ICCP", ascii("profile")),
        PIXELS,
        riff("EXIF", cleanTiff(6)),
      ),
    );
  });

  // Mutation: write the EXIF part whatever the orientation is.
  it.each([
    ["JPEG", jpeg(1), "Exif"],
    ["PNG", png(1), "eXIf"],
    ["WebP", webp(1), "EXIF"],
  ])("writes no EXIF into an upright %s", (_name, photo, marker) => {
    expect(text(stripPhotoMetadata(photo))).not.toContain(marker);
  });

  // Mutation: edit the VP8X flags in place.
  it("never writes to the bytes it is given", () => {
    const photo = webp(6);
    const before = photo.slice();
    stripPhotoMetadata(photo);
    expect(photo).toEqual(before);
  });

  // Mutation: throw when a scan runs off the end of the file.
  it("finishes a JPEG that was cut off mid-scan", () => {
    const cut = bytes(SOI, segment(0xfe, SECRET), SCAN);
    expect(stripPhotoMetadata(cut)).toEqual(bytes(SOI, SCAN, EOI));
  });

  // Mutation: throw at a byte that isn't a marker, or read a length after a
  // marker that has none.
  it("skips stray bytes between a JPEG's segments, without copying them", () => {
    const stray = [...SECRET, 0xff, 0, 0xff, 0xd0, ...SECRET];
    expect(stripPhotoMetadata(bytes(SOI, JFIF, stray, SCAN, EOI))).toEqual(
      bytes(SOI, JFIF, SCAN, EOI),
    );
  });

  // Mutation: return the input when it can't be parsed.
  it.each([
    ["empty", bytes()],
    ["another format", bytes(ascii("....ftypheic"), SECRET)],
    ["a JPEG with no picture", bytes(SOI, segment(0xe1, SECRET), EOI)],
    ["a JPEG segment past the end", bytes(SOI, [0xff, 0xe1, 0xff, 0xff])],
    ["a JPEG that never reaches a picture", bytes(SOI, JFIF, SECRET)],
    ["a PNG with no end", bytes(PNG_START, IHDR, IDAT)],
    ["a PNG chunk past the end", bytes(PNG_START, be32(999), IDAT)],
    ["a WebP chunk past the end", webpFile([...ascii("VP8 "), ...le32(99), 1])],
  ])("refuses %s", (_name, photo) => {
    expect(() => stripPhotoMetadata(photo)).toThrow(UnreadablePhotoError);
  });

  // Mutation: drop the bounds check in readOrientation that the row names.
  it.each([
    ["the header", [...ascii("II"), 42, 0]],
    ["the directory", [...ascii("II"), 42, 0, ...le32(999)]],
    ["an entry", [...ascii("II"), 42, 0, ...le32(8), 9, 0]],
  ])("drops an EXIF block that ends before %s", (_name, broken) => {
    const photo = bytes(SOI, segment(0xe1, [...EXIF, ...broken]), SCAN, EOI);
    expect(stripPhotoMetadata(photo)).toEqual(bytes(SOI, SCAN, EOI));
  });
});
