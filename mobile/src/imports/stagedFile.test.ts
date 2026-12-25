import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FileTooLargeError,
  fileSizeBytes,
  stageIncomingFile,
  withIncomingFile,
} from "./stagedFile";

// Guard against measuring file size after an expensive step: import paths must
// check size before copying a large file or reading an unbounded stream into
// memory. The assertions that matter are "did it throw" AND "was copyAsync
// called".

const getInfoAsync = vi.fn();
const copyAsync = vi.fn(async (_options: unknown) => {});
const deleteAsync = vi.fn(
  async (_uri: string, _options?: unknown): Promise<void> => {},
);
// As the native module does (expo-file-system
// android/.../legacy/FileSystemLegacyModule.kt, `getInputStream`): a content://
// URI is readable only from external storage. `copyAsync` takes any.
const readAsStringAsync = vi.fn(async (uri: string, _options?: unknown) => {
  if (
    uri.startsWith("content://") &&
    !uri.startsWith("content://com.android.externalstorage")
  )
    throw new Error(`Unsupported scheme for location '${uri}'.`);
  return btoa("%PDF-1.7\n");
});
vi.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  deleteAsync: (uri: string, options?: unknown) => deleteAsync(uri, options),
  readAsStringAsync: (uri: string, options?: unknown) =>
    readAsStringAsync(uri, options),
  getInfoAsync: (uri: string, options?: unknown) => getInfoAsync(uri, options),
  copyAsync: (options: unknown) => copyAsync(options),
}));
const copyIncomingFile = vi.fn(
  async (_uri: string, _to: string, _max: number): Promise<void> => {},
);
vi.mock(
  "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule",
  () => ({
    default: {
      copyIncomingFile: (uri: string, to: string, max: number) =>
        copyIncomingFile(uri, to, max),
    },
  }),
);
vi.mock("../offline/localStores", () => ({
  scratchFileUri: vi.fn(async (name: string) => `file:///scratch/${name}`),
}));

const MB = 1024 * 1024;
const stage = (uri: string) =>
  stageIncomingFile({
    uri,
    maxBytes: 30 * MB,
    tooLargeMessage: "too big",
    scratchName: "incoming.bin",
  });

beforeEach(() => {
  getInfoAsync.mockReset();
  copyAsync.mockReset();
  copyIncomingFile.mockReset();
  deleteAsync.mockClear();
});

describe("stageIncomingFile", () => {
  it("refuses an oversized content:// file BEFORE copying it", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 900 * MB });
    // Named, so its caller can say why: a message is never shown.
    await expect(stage("content://provider/big.pdf")).rejects.toBeInstanceOf(
      FileTooLargeError,
    );
    expect(copyIncomingFile).not.toHaveBeenCalled();
  });

  it("refuses an oversized file:// one without reading it", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 31 * MB });
    await expect(stage("file:///docs/huge.geojson")).rejects.toThrow("too big");
  });

  it("passes a file:// URI straight through, with nothing to clean up", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 2 * MB });
    await expect(stage("file:///docs/ok.gpx")).resolves.toEqual({
      uri: "file:///docs/ok.gpx",
      scratch: null,
    });
    expect(copyAsync).not.toHaveBeenCalled();
  });

  // Red if a content:// URI is copied without the cap.
  it("stages a content:// URI into scratch, bounded, and reports it for cleanup", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 0 });
    const staged = await stage("content://provider/ok.kmz");
    expect(staged).toEqual({
      uri: "file:///scratch/incoming.bin",
      scratch: "file:///scratch/incoming.bin",
    });
    expect(copyIncomingFile).toHaveBeenCalledWith(
      "content://provider/ok.kmz",
      "file:///scratch/incoming.bin",
      30 * MB,
    );
    expect(copyAsync).not.toHaveBeenCalled();
  });

  it("throws on a file it cannot even open", async () => {
    getInfoAsync.mockResolvedValue({ exists: false });
    await expect(fileSizeBytes("content://gone")).rejects.toThrow();
  });
});

describe("a failed copy", () => {
  it("deletes the partial scratch file", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 2 * MB });
    copyIncomingFile.mockRejectedValue(new Error("stream died"));
    await expect(stage("content://provider/ok.gpx")).rejects.toThrow(
      "stream died",
    );
    expect(deleteAsync).toHaveBeenCalledWith("file:///scratch/incoming.bin", {
      idempotent: true,
    });
  });
});

// Mutation: rethrow the native ERR_TOO_LARGE as it came, and the user is told
// only that the file couldn't be imported.
it("says a file is too large when only the copy finds out", async () => {
  getInfoAsync.mockResolvedValue({ exists: true, size: 0 });
  copyIncomingFile.mockRejectedValueOnce(
    Object.assign(new Error("Copy failed"), { code: "ERR_TOO_LARGE" }),
  );
  const staged = stage("content://provider/endless.pdf");
  await expect(staged).rejects.toBeInstanceOf(FileTooLargeError);
  await expect(staged).rejects.toThrow("too big");
});

// The native module has no JVM tests, so its source is read. Any app can send
// Logjam GPS a URI of its own provider, which reaches its private files.
// Mutation: open or query `Uri.parse(uri)` in either function, or drop the
// owner check from `incomingUri`.
it("the native module refuses our own providers before it opens a URI", () => {
  const kotlin = readFileSync(
    join(
      __dirname,
      "../../modules/logjam-pdf-renderer/android/src/main/java/expo/modules/logjampdfrenderer/LogjamPdfRendererModule.kt",
    ),
    "utf8",
  );
  const between = (from: string, to: string) => {
    const start = kotlin.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    return kotlin.slice(start, kotlin.indexOf(to, start + from.length));
  };
  expect(between("fun incomingUri(", "return parsed")).toMatch(
    /if \(parsed\.scheme != "content" \|\| owner == context\.packageName\) \{\s*throw /,
  );
  for (const name of ["incomingFileName", "copyIncomingFile"]) {
    const body = between(`AsyncFunction("${name}")`, "AsyncFunction(");
    expect(body).toContain("incomingUri(context, uri)");
    expect(body).not.toContain("Uri.parse(uri)");
  }
});

describe("withIncomingFile", () => {
  const open = (uri: string, use: Parameters<typeof withIncomingFile>[2]) =>
    withIncomingFile(
      uri,
      {
        maxBytes: 64 * MB,
        tooLargeMessage: "too big",
        scratchName: "incoming.bin",
      },
      use,
    );

  // Red if the head is read from the URI the other app sent.
  it("opens a content:// file from any app, through one scratch copy", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 2 * MB });
    const use = vi.fn(async () => {});
    await open("content://com.google.android.gm.sapi/att/1", use);
    expect(use).toHaveBeenCalledWith("file:///scratch/incoming.bin", "pdf");
    expect(copyIncomingFile).toHaveBeenCalledTimes(1);
    expect(deleteAsync).toHaveBeenCalledWith("file:///scratch/incoming.bin", {
      idempotent: true,
    });
  });

  it("deletes the scratch file when the import throws", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 2 * MB });
    await expect(
      open("content://provider/x.gpx", async () => {
        throw new Error("bad file");
      }),
    ).rejects.toThrow("bad file");
    expect(deleteAsync).toHaveBeenCalledTimes(1);
  });

  it("never deletes a file it did not copy", async () => {
    getInfoAsync.mockResolvedValue({ exists: true, size: 2 * MB });
    await open("file:///docs/ok.pdf", async () => {});
    expect(deleteAsync).not.toHaveBeenCalled();
  });
});
