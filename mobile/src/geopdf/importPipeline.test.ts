import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GeoPdfImport } from "./geoPdfImportsDb";

vi.mock("expo-document-picker", () => ({ getDocumentAsync: vi.fn() }));
vi.mock("expo-file-system/legacy", () => ({ deleteAsync: vi.fn() }));
// Cancelling during the copy stops the import before the renderer runs.
const run = vi.hoisted(() => ({
  token: { cancelled: false },
  deleteFails: false,
}));
vi.mock("expo-file-system", () => ({
  File: class {
    size = 1;
    exists = false;
    copy() {
      run.token.cancelled = true;
    }
  },
  Directory: class {
    uri: string;
    exists = true;
    constructor(parent: string | { uri: string }, name?: string) {
      const base = typeof parent === "string" ? parent : parent.uri;
      this.uri = name ? `${base.replace(/\/$/, "")}/${name}` : base;
    }
    delete() {
      if (run.deleteFails) throw new Error("EBUSY");
    }
  },
}));
vi.mock(
  "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule",
  () => ({ default: { sha256File: vi.fn(async () => "same-bytes") } }),
);
vi.mock("../offline/localStores", () => ({ IMPORTS_DIR: "file:///imports/" }));
vi.mock("../offline/freeSpace", () => ({
  NotEnoughSpaceError: class extends Error {},
  assertSpaceFor: vi.fn(),
}));
vi.mock("../offline/registryDb", () => ({
  insertArtifact: vi.fn(),
  deleteArtifact: vi.fn(async () => null),
}));
const ids = vi.hoisted(() => ({ next: 0 }));
vi.mock("../imports/vectorImports", () => ({
  randomId: () => `id-${++ids.next}`,
}));
vi.mock("../imports/stagedFile", () => ({
  FileTooLargeError: class extends Error {},
  stageIncomingFile: vi.fn(async ({ uri }: { uri: string }) => ({
    uri,
    scratch: null,
  })),
}));
const db = vi.hoisted(() => ({ inserted: [] as GeoPdfImport[] }));
vi.mock("./geoPdfImportsDb", () => ({
  deleteGeoPdfImportRow: vi.fn(),
  findGeoPdfImportBySha256: vi.fn(async () => null),
  insertGeoPdfImport: vi.fn(async (record: GeoPdfImport) => {
    db.inserted.push(record);
  }),
  listGeoPdfImports: vi.fn(async () => db.inserted),
  updateGeoPdfImport: vi.fn(),
}));

const { importGeoPdfFile, deleteGeoPdfImport } = await import(
  "./importPipeline"
);
const { deleteGeoPdfImportRow } = await import("./geoPdfImportsDb");
const { deleteArtifact } = await import("../offline/registryDb");

describe("importGeoPdfFile", () => {
  beforeEach(() => {
    db.inserted = [];
  });

  // Mutation: name the import's folder after the PDF's hash, and the second
  // import writes where the first was deleted from: MapLibre, which keeps
  // drawing what it read from a path, shows the deleted import's tiles until
  // the app is closed.
  it("gives a re-import of the same PDF its own folder", async () => {
    for (let i = 0; i < 2; i++) {
      run.token = { cancelled: false };
      const outcome = await importGeoPdfFile(
        "Sheet.pdf",
        "file:///in/sheet.pdf",
        () => {},
        run.token,
      );
      expect(outcome.status).toBe("paused");
    }
    const [first, second] = db.inserted;
    expect(first.sha256).toBe(second.sha256);
    expect(second.dirPath).not.toBe(first.dirPath);
  });
});

describe("deleteGeoPdfImport", () => {
  beforeEach(() => {
    db.inserted = [];
    run.deleteFails = false;
  });

  // Mutation: delete the row before the folder, and a folder that fails to
  // delete is left on the phone with nothing that lists it or can delete it;
  // delete the artifact after the folder, and the map layer draws from
  // deleted tiles.
  it("drops the layer and keeps the row when its folder fails to delete", async () => {
    run.token = { cancelled: false };
    await importGeoPdfFile(
      "Sheet.pdf",
      "file:///in/sheet.pdf",
      () => {},
      run.token,
    );
    run.deleteFails = true;
    await expect(deleteGeoPdfImport(db.inserted[0].id)).rejects.toThrow(
      "EBUSY",
    );
    expect(deleteArtifact).toHaveBeenCalledWith(`geopdf-${db.inserted[0].id}`);
    expect(deleteGeoPdfImportRow).not.toHaveBeenCalled();
  });
});
