import { beforeEach, describe, expect, it, vi } from "vitest";

// An app kill during a first save's clip leaves a `.pmtiles` that the sweep in
// `listUnfinishedRegions` deletes silently; the kept weather run that save
// began would then have no area left to go with.
const h = vi.hoisted(() => ({
  swept: 0,
  names: [] as string[],
  gone: new Set<string>(),
  opened: [] as string[],
}));
vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async (uri: string) => ({
    exists: !h.gone.has(uri.replace("file:///regions/", "")),
  }),
  readDirectoryAsync: async () => h.names,
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async (name: string) => {
    h.opened.push(name);
    return {
      execAsync: async () => {},
      getFirstAsync: async () => null,
      closeAsync: async () => {},
    };
  },
}));
vi.mock("./localStores", () => ({ REGION_DIR: "file:///regions/" }));
vi.mock("./registryDb", () => ({ sweepOrphanFiles: async () => h.swept }));
const reconcile = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./regionDownloads", () => ({
  dropKeptWeatherWithoutAreas: reconcile,
}));

const { listUnfinishedRegions } = await import("./regionMbtiles");

beforeEach(() => reconcile.mockClear());

describe("listUnfinishedRegions' sweep", () => {
  // Mutation: drop the reconcile after the sweep, and the run kept for a first
  // save an OS kill cut short stays, with no area and nothing in Saved to clear it.
  it("reconciles the kept weather run when it deleted a clip", async () => {
    h.swept = 1;
    await listUnfinishedRegions();
    expect(reconcile).toHaveBeenCalledOnce();
  });

  // Mutation: reconcile on every open, and each Saved-tab visit reads the
  // registry for nothing.
  it("leaves the run alone when it deleted nothing", async () => {
    h.swept = 0;
    await listUnfinishedRegions();
    expect(reconcile).not.toHaveBeenCalled();
  });
});

describe("listUnfinishedRegions' scan", () => {
  // Mutation: open every `.mbtiles` listed: a merged NSW file swept, or a save
  // deleted, between the listing and the open comes back as an empty file.
  it("opens no merged NSW file, nor a file that has gone", async () => {
    h.names = ["nsw-merged-abc.mbtiles", "gone.mbtiles", "here.mbtiles"];
    h.gone = new Set(["gone.mbtiles"]);
    await listUnfinishedRegions();
    expect(h.opened).toEqual(["here.mbtiles"]);
  });
});
