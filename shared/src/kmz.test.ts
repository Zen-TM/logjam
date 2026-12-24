import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { kmlFromKmz } from "./kmz.js";

const KML = `<?xml version="1.0"?><kml><Document><Placemark><Point>
  <coordinates>150.4,-33.5,0</coordinates></Point></Placemark></Document></kml>`;

describe("kmlFromKmz", () => {
  it("returns doc.kml in preference to another .kml", () => {
    const zip = zipSync({
      "other.kml": strToU8("<kml>other</kml>"),
      "doc.kml": strToU8(KML),
    });
    expect(kmlFromKmz(zip)).toEqual({ fileName: "doc.kml", text: KML });
  });

  it("falls back to any .kml entry", () => {
    const zip = zipSync({ "nested/route.kml": strToU8(KML) });
    expect(kmlFromKmz(zip).fileName).toBe("nested/route.kml");
  });

  // THE ZIP BOMB. The 30 MB import ceiling is checked against the COMPRESSED
  // file, so without a cap on the declared uncompressed size this entry alone
  // inflates past it — and a real hostile archive scales that to gigabytes on
  // the one input path an outside party controls (share sheet, "Open in
  // Logjam", a friend's file-send).
  it("refuses a .kml that declares more than the import ceiling", () => {
    const zip = zipSync(
      { "doc.kml": new Uint8Array(31 * 1024 * 1024) },
      { level: 9 },
    );
    expect(zip.length).toBeLessThan(1024 * 1024); // it IS a bomb: ~1000:1
    expect(() => kmlFromKmz(zip)).toThrow(/too (big|large)/i);
  });

  // Mutation: let the second pass inflate every record of the chosen name, and
  // the unchecked one is inflated too, and wins.
  it("inflates only the record it checked when a name is used twice", () => {
    const zip = zipSync(
      {
        "doc.kml": strToU8(KML),
        "dob.kml": new Uint8Array(31 * 1024 * 1024),
      },
      { level: 9 },
    );
    // zipSync takes unique names, so rename the second in its two headers.
    const name = strToU8("dob.kml");
    let renamed = 0;
    for (let i = 0; i <= zip.length - name.length; i++) {
      if (name.every((byte, j) => zip[i + j] === byte)) {
        zip[i + 2] = "c".charCodeAt(0);
        renamed++;
      }
    }
    expect(renamed).toBe(2);
    expect(kmlFromKmz(zip)).toEqual({ fileName: "doc.kml", text: KML });
  });

  it("refuses an archive with no .kml in it", () => {
    const zip = zipSync({ "overlay.png": new Uint8Array(16) });
    expect(() => kmlFromKmz(zip)).toThrow();
  });

  it("refuses bytes that are not a zip at all", () => {
    expect(() => kmlFromKmz(strToU8("not a zip"))).toThrow();
  });
});
