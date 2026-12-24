import { describe, expect, it, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";

// vectorImports.ts is a device module (picker, filesystem, registry DB); only
// the KMZ reader is pure, so the native edges are stubbed to get at it.
vi.mock(
  "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule",
  () => ({
    default: { copyIncomingFile: vi.fn() },
  }),
);
vi.mock("expo-document-picker", () => ({ getDocumentAsync: vi.fn() }));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: vi.fn(),
  readAsStringAsync: vi.fn(),
  writeAsStringAsync: vi.fn(),
  makeDirectoryAsync: vi.fn(),
  getInfoAsync: vi.fn(),
  copyAsync: vi.fn(),
}));
const kmz = vi.hoisted(() => ({ bytes: new Uint8Array() }));
vi.mock("expo-file-system", () => ({
  File: class {
    bytesSync() {
      return kmz.bytes;
    }
  },
}));
vi.mock("./importsDb", () => ({
  deleteImportViewState: vi.fn(),
  getVectorImport: vi.fn(async (id: string) => ({ id })),
  upsertImportViewState: vi.fn(),
}));
// An import is a standalone media row, so this module reaches the sync
// layer — which reaches react-native. Stubbed to the two calls it makes.
vi.mock("../sync/mediaUpload", () => ({
  createStandaloneMediaLocal: vi.fn(),
  deleteMediaLocal: vi.fn(),
}));
vi.mock("../sync/mirrorStore", () => ({
  getMediaById: vi.fn(),
  listStandaloneMedia: vi.fn(async () => []),
}));
vi.mock("../sync/mediaCache", () => ({ ensureDisplayCached: vi.fn() }));
const plan = vi.hoisted(() => ({ uploadPlanFile: vi.fn() }));
vi.mock("../plans/planFileUpload", () => ({
  uploadPlanFile: plan.uploadPlanFile,
}));
vi.mock("../offline/localStores", () => ({
  IMPORTS_DIR: "file:///imports/",
  scratchFileUri: vi.fn(async (name: string) => `file:///scratch/${name}`),
}));

const {
  kmlFromKmz,
  pickImportColor,
  importVectorFileIntoPlan,
  importVectorSource,
  readImportPreview,
  saveImportWays,
} = await import("./vectorImports");
const FileSystem = await import("expo-file-system/legacy");
const DocumentPicker = await import("expo-document-picker");
const mediaUpload = await import("../sync/mediaUpload");
const { TRACK_COLORS, parseVectorImport, planImport, writeImportFile } =
  await import("@logjam/shared");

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

  it("refuses an archive with no .kml in it", () => {
    const zip = zipSync({ "overlay.png": new Uint8Array(16) });
    expect(() => kmlFromKmz(zip)).toThrow();
  });

  it("refuses bytes that are not a zip at all", () => {
    expect(() => kmlFromKmz(strToU8("not a zip"))).toThrow();
  });
});

describe("pickImportColor", () => {
  // The server reassigns an import's colour at upload with
  // pickNextTrackColor over what the account already holds. A local guess made
  // by count would disagree once an import is deleted (two left, colours 0
  // and 2: count says 2, which is taken).
  it("is the colour the server will pick: the first one not in use", () => {
    expect(pickImportColor([TRACK_COLORS[0], TRACK_COLORS[2]])).toBe(
      TRACK_COLORS[1],
    );
  });

  it("ignores rows with no colour", () => {
    expect(pickImportColor([null, undefined])).toBe(TRACK_COLORS[0]);
  });
});

describe("importVectorFileIntoPlan", () => {
  const GPX = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Ridge</name><trkseg>
    <trkpt lat="-33.5" lon="150.4"></trkpt><trkpt lat="-33.51" lon="150.41"></trkpt>
  </trkseg></trk></gpx>`;

  function pick(name: string) {
    vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///cache/pick.gpx", name }],
    } as never);
    vi.mocked(FileSystem.getInfoAsync).mockResolvedValue({
      exists: true,
      size: GPX.length,
    } as never);
    vi.mocked(FileSystem.readAsStringAsync).mockResolvedValue(GPX);
    vi.mocked(FileSystem.deleteAsync).mockResolvedValue(undefined);
  }

  // Mutation: leave the uploaded scratch copy out of the cleanup, and it stays
  // on the phone.
  it("uploads the file into the plan and keeps nothing in the account", async () => {
    vi.clearAllMocks();
    pick("ridge.gpx");
    expect(await importVectorFileIntoPlan("p")).toEqual({
      status: "added",
      name: "Ridge",
    });
    expect(plan.uploadPlanFile).toHaveBeenCalledTimes(1);
    expect(plan.uploadPlanFile).toHaveBeenCalledWith(
      "p",
      expect.objectContaining({
        filename: "Ridge.gpx",
        displayName: "Ridge",
        mediaType: "application/gpx+xml",
        metadata: expect.objectContaining({ featureCount: 1 }),
      }),
    );
    expect(mediaUpload.createStandaloneMediaLocal).not.toHaveBeenCalled();
    // The scratch copy that was uploaded is deleted.
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      expect.stringContaining("plan-import-"),
      { idempotent: true },
    );
  });

  // Mutation: as above, for the path that throws.
  it("deletes the scratch copy when the upload fails", async () => {
    vi.clearAllMocks();
    pick("ridge.gpx");
    plan.uploadPlanFile.mockRejectedValueOnce(new Error("offline"));
    await expect(importVectorFileIntoPlan("p")).rejects.toThrow("offline");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      expect.stringContaining("plan-import-"),
      { idempotent: true },
    );
  });

  it("uploads nothing when the picker is cancelled", async () => {
    vi.clearAllMocks();
    vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({
      canceled: true,
      assets: null,
    } as never);
    expect(await importVectorFileIntoPlan("p")).toEqual({
      status: "cancelled",
    });
    expect(plan.uploadPlanFile).not.toHaveBeenCalled();
  });
});

describe("saving an import's Ways", () => {
  const TWO_TRACKS_AND_A_POINT = `<?xml version="1.0"?><gpx version="1.1">
    <wpt lat="-33.5" lon="150.5"><name>Anchor</name></wpt>
    <trk><name>Day one</name><trkseg>
      <trkpt lat="-33.5" lon="150.4"></trkpt><trkpt lat="-33.51" lon="150.41"></trkpt>
    </trkseg></trk>
    <trk><name>Day two</name><trkseg>
      <trkpt lat="-33.6" lon="150.5"></trkpt><trkpt lat="-33.61" lon="150.51"></trkpt>
    </trkseg></trk></gpx>`;
  const mediaCalls = () =>
    vi
      .mocked(mediaUpload.createStandaloneMediaLocal)
      .mock.calls.map(([args]) => args);
  /** What was written to each stored original, by its path. */
  const originals = () =>
    new Map(
      vi
        .mocked(FileSystem.writeAsStringAsync)
        .mock.calls.filter(([path]) => String(path).includes("-source."))
        .map(([path, text]) => [String(path), text]),
    );

  async function previewOf(name: string, text: string) {
    vi.mocked(FileSystem.getInfoAsync).mockResolvedValue({
      exists: true,
      size: text.length,
    } as never);
    vi.mocked(FileSystem.readAsStringAsync).mockResolvedValue(text);
    vi.mocked(FileSystem.deleteAsync).mockResolvedValue(undefined);
    vi.mocked(mediaUpload.createStandaloneMediaLocal).mockImplementation(
      async () => `media-${mediaCalls().length}`,
    );
    return readImportPreview(`file:///cache/${name}`, name);
  }

  // Mutation: store the picked file for every Way, not the file written from
  // that Way's own features.
  it("stores a split Way's own file, and the picked file for a whole one", async () => {
    vi.clearAllMocks();
    const preview = await previewOf("trip.gpx", TWO_TRACKS_AND_A_POINT);
    const split = planImport(
      preview.contents,
      { ways: "perTrack", waypoints: "places" },
      preview.baseName,
    ).ways;
    await saveImportWays(preview, split);

    expect(mediaCalls().map((c) => [c.filename, c.displayName])).toEqual([
      ["Day one.gpx", "Day one"],
      ["Day two.gpx", "Day two"],
    ]);
    const [first, second] = mediaCalls().map((c) =>
      originals().get(String(c.filePath)),
    );
    expect(first).toBe(writeImportFile("gpx", "Day one", split[0].features!));
    expect(second).toBe(writeImportFile("gpx", "Day two", split[1].features!));
    expect(first).not.toContain("Day two");
    expect(first).not.toContain("Anchor");

    vi.clearAllMocks();
    await saveImportWays(preview, [{ name: "trip", features: null }]);
    expect([...originals().values()]).toEqual([TWO_TRACKS_AND_A_POINT]);
    expect(mediaCalls()[0].filename).toBe("trip.gpx");
  });

  // Mutation: derive a split Way's metadata from the whole file's parse.
  it("describes each Way by its own file", async () => {
    vi.clearAllMocks();
    const preview = await previewOf("trip.gpx", TWO_TRACKS_AND_A_POINT);
    const split = planImport(
      preview.contents,
      { ways: "perTrack", waypoints: "none" },
      preview.baseName,
    ).ways;
    await saveImportWays(preview, split);
    const [one, two] = mediaCalls().map((c) => c.metadata);
    expect(one).toMatchObject({ featureCount: 1, positionCount: 2 });
    expect(one.bbox?.[1]).toBeCloseTo(-33.51);
    expect(two.bbox?.[1]).toBeCloseTo(-33.61);
  });

  // Mutation: take the format from the planned Way's name rather than the
  // picked file.
  it("writes a KMZ's Ways as KML", async () => {
    vi.clearAllMocks();
    const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark><name>A</name><LineString><coordinates>150.4,-33.5 150.41,-33.51</coordinates></LineString></Placemark>
      <Placemark><name>B</name><LineString><coordinates>150.5,-33.6 150.51,-33.61</coordinates></LineString></Placemark>
    </Document></kml>`;
    kmz.bytes = zipSync({ "doc.kml": strToU8(kml) });
    const preview = await previewOf("trip.kmz", kml);
    expect(preview.format).toBe("kml");
    const split = planImport(
      preview.contents,
      { ways: "perTrack", waypoints: "none" },
      preview.baseName,
    ).ways;
    await saveImportWays(preview, split);
    expect(mediaCalls().map((c) => [c.filename, c.mediaType])).toEqual([
      ["A.kml", "application/vnd.google-earth.kml+xml"],
      ["B.kml", "application/vnd.google-earth.kml+xml"],
    ]);
    const written = originals().get(String(mediaCalls()[0].filePath));
    expect(written).toContain("<kml");
    expect(parseVectorImport("a.kml", written!).features).toHaveLength(1);
  });

  // Mutation: drop the rollback in saveImportWays' catch.
  it("removes the Ways already stored when a later one fails", async () => {
    vi.clearAllMocks();
    const preview = await previewOf("trip.gpx", TWO_TRACKS_AND_A_POINT);
    const split = planImport(
      preview.contents,
      { ways: "perTrack", waypoints: "none" },
      preview.baseName,
    ).ways;
    vi.mocked(mediaUpload.createStandaloneMediaLocal)
      .mockResolvedValueOnce("media-1")
      .mockRejectedValueOnce(new Error("disk full"));
    const { getMediaById } = await import("../sync/mirrorStore");
    vi.mocked(getMediaById).mockResolvedValueOnce({ id: "media-1" } as never);
    await expect(saveImportWays(preview, split)).rejects.toThrow("disk full");
    expect(vi.mocked(mediaUpload.deleteMediaLocal)).toHaveBeenCalledWith(
      expect.objectContaining({ id: "media-1" }),
    );
  });

  // Mutation: have importVectorSource open the preview's split.
  it("importVectorSource still stores the whole file as one Way", async () => {
    vi.clearAllMocks();
    vi.mocked(FileSystem.getInfoAsync).mockResolvedValue({
      exists: true,
      size: 10,
    } as never);
    vi.mocked(FileSystem.readAsStringAsync).mockResolvedValue(
      TWO_TRACKS_AND_A_POINT,
    );
    vi.mocked(FileSystem.deleteAsync).mockResolvedValue(undefined);
    vi.mocked(mediaUpload.createStandaloneMediaLocal).mockResolvedValue("m");
    await importVectorSource("file:///cache/trip.gpx", "trip.gpx");
    expect(mediaCalls()).toHaveLength(1);
    expect([...originals().values()]).toEqual([TWO_TRACKS_AND_A_POINT]);
  });
});
