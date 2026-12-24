import { describe, expect, it, vi } from "vitest";

import type { MapArtifact } from "../map/sourceResolver";

import { ensureNswStore, interimNswStore, sweepNswStores } from "./nswStore";

const files = vi.hoisted(() => new Set<string>());

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async (uri: string) => ({ exists: files.has(uri), size: 9 }),
  deleteAsync: async (uri: string) => {
    files.delete(uri);
  },
  moveAsync: async ({ to }: { to: string }) => {
    files.add(to);
  },
  readDirectoryAsync: async (dir: string) =>
    [...files].map((uri) => uri.slice(dir.length)),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    execAsync: async () => {},
    runAsync: async () => {},
    closeAsync: async () => {},
  }),
}));
vi.mock("./localStores", () => ({ REGION_DIR: "file:///r/" }));

const save = (id: string, downloadedAt: string) =>
  ({
    id,
    kind: "basemap-region",
    logicalKey: "nsw-base",
    path: `/r/${id}.mbtiles`,
    downloadedAt,
  }) as MapArtifact;
const a = save("a", "1");
const b = save("b", "2");
const c = save("c", "3");

describe("the merged NSW file", () => {
  // Mutation: sweep inside `ensureNswStore`: the file a map is still drawing
  // goes while it is being replaced.
  it("keeps the older merge until swept, then only the latest", async () => {
    const first = await ensureNswStore([a, b]);
    const second = await ensureNswStore([a, b, c]);
    expect(second.path).not.toBe(first.path);
    expect(second.copyBytes).toBe(9);
    expect([...files]).toEqual([
      `file://${first.path}`,
      `file://${second.path}`,
    ]);
    await sweepNswStores();
    expect([...files]).toEqual([`file://${second.path}`]);
    expect(await ensureNswStore([a])).toEqual({ path: a.path, copyBytes: 0 });
    await sweepNswStores();
    expect([...files]).toEqual([]);
  });

  // Mutation: keep whatever was drawn: a deleted save's path is handed to the
  // map.
  it("draws on with what it had, unless that save has gone", () => {
    expect(interimNswStore("/r/nsw-merged-x.mbtiles", [a, b])).toBe(
      "/r/nsw-merged-x.mbtiles",
    );
    expect(interimNswStore(a.path, [a, b])).toBe(a.path);
    expect(interimNswStore(a.path, [b, c])).toBe(c.path);
    expect(interimNswStore(null, [a, b])).toBe(b.path);
    expect(interimNswStore(a.path, [])).toBeNull();
  });
});
