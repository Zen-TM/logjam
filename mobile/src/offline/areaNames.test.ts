import { beforeEach, describe, expect, it, vi } from "vitest";
import { AREA_NAMES_FORMAT, NameRows, searchPlaces } from "@logjam/shared";

// When a saved area's names are indexed, kept and deleted. The filesystem and
// the registry are fakes; the tile reading is stubbed (shared's
// areaNames.test.ts has it) and the rest is the real module.

vi.hoisted(() => {
  (globalThis as { LOGJAM_SIM_REGIONS?: boolean }).LOGJAM_SIM_REGIONS = true;
});

const DIR = "file:///docs/offline/regions/";

const files = new Map<string, string>();
const rows: ReturnType<typeof clip>[] = [];
const app = { state: "active" };
const reader = vi.hoisted(() => vi.fn());
/** Whether the world declares no vector basemap, as prod's does. */
const prodWorld = { on: false };

vi.mock("@logjam/shared", async (original) => {
  const real = await original<typeof import("@logjam/shared")>();
  return {
    ...real,
    readAreaNames: reader,
    get WORLD() {
      return prodWorld.on ? { ...real.WORLD, vector: null } : real.WORLD;
    },
  };
});
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: () => ({ remove: () => {} }),
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  writeAsStringAsync: async (uri: string, text: string) => {
    files.set(uri, text);
  },
  moveAsync: async ({ from, to }: { from: string; to: string }) => {
    files.set(to, files.get(from)!);
    files.delete(from);
  },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    get exists() {
      return files.has(this.uri);
    }
    async text() {
      return files.get(this.uri)!;
    }
  },
}));
vi.mock("../map/snapLines", () => ({ fileSource: (path: string) => path }));
vi.mock("./localStores", () => ({
  REGION_DIR: "file:///docs/offline/regions/",
}));
vi.mock("./registryDb", () => ({
  listArtifacts: async () => rows,
  onRegistryChanged: () => () => {},
  sweepOrphanFiles: async (dir: string, suffix: string) => {
    for (const uri of [...files.keys()]) {
      if (!uri.startsWith(dir) || !uri.endsWith(suffix)) continue;
      const id = uri.slice(dir.length, -suffix.length);
      if (!rows.some((r) => r.id === id)) files.delete(uri);
    }
  },
}));

async function load() {
  vi.resetModules();
  return import("./areaNames");
}

function clip(id: string) {
  return {
    id,
    kind: "basemap-region",
    logicalKey: "protomaps",
    format: "pmtiles",
    path: `/docs/offline/regions/${id}.pmtiles`,
    bbox: [160, -37, 160.1, -36.9],
  };
}

async function namesFile(...names: string[]) {
  const out = new NameRows();
  names.forEach((name, i) => out.add(name, "natural=peak", 160 + i / 10, -37));
  return out.file(async () => {});
}

const uriOf = (id: string) => `${DIR}${id}.names.json`;

beforeEach(() => {
  files.clear();
  rows.length = 0;
  app.state = "active";
  prodWorld.on = false;
  reader.mockReset().mockImplementation(async () => namesFile("Mount Pretend"));
  vi.restoreAllMocks();
});

describe("the saved areas' names", () => {
  // Mutation: drop the `readIndexFile` early return in `ensureIndex` (read
  // again every launch), or drop the sweep in `pass`.
  it("indexes a clip once, rebuilds an old one and deletes it with its area", async () => {
    rows.push(clip("a"), { ...clip("osm"), logicalKey: "osm-topo" });
    let names = await load();
    await names.refreshAreaNames();
    expect([...files.keys()]).toEqual([uriOf("a")]);
    expect(names.areaNames().any).toBe(true);

    names = await load();
    await names.refreshAreaNames();
    expect(reader).toHaveBeenCalledTimes(1);

    files.set(
      uriOf("a"),
      JSON.stringify({
        ...(await namesFile("Old Peak")),
        areaFormat: AREA_NAMES_FORMAT - 1,
      }),
    );
    names = await load();
    await names.refreshAreaNames();
    expect(reader).toHaveBeenCalledTimes(2);
    expect(files.get(uriOf("a"))).toContain("Mount Pretend");

    rows.length = 0;
    await names.refreshAreaNames();
    expect(files.size).toBe(0);
    expect(names.areaNames().any).toBe(false);
  });

  // Mutation: write `namesUri` directly instead of the partial and a move.
  it("leaves no half file when the move never happens", async () => {
    rows.push(clip("a"));
    const fs = await import("expo-file-system/legacy");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(fs, "moveAsync").mockRejectedValueOnce(new Error("killed"));
    const names = await load();
    await names.refreshAreaNames();
    expect(files.has(uriOf("a"))).toBe(false);
  });

  // Mutation: drop `if (!built) return 0;` in `ensureIndex`.
  it("writes nothing for an area a registry covers", async () => {
    rows.push(clip("a"));
    reader.mockResolvedValue(null);
    const names = await load();
    await names.refreshAreaNames();
    expect(files.size).toBe(0);
    expect(names.areaNames().any).toBe(false);
  });

  // Mutation: drop the `WORLD.vector === null` return in `pass`.
  it("reads nothing where the world declares no vector basemap", async () => {
    rows.push(clip("a"));
    prodWorld.on = true;
    const names = await load();
    await names.refreshAreaNames();
    expect(reader).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  // Mutation: drop `stale = true` from `loadAreaNamesIndex`.
  it("forgets an area a load finds deleted", async () => {
    rows.push(clip("a"));
    const names = await load();
    await names.refreshAreaNames();
    rows.length = 0;
    files.clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await names.loadAreaNamesIndex();
    await names.refreshAreaNames();
    expect(names.areaNames()).toMatchObject({ any: false, loadFailed: false });
  });

  // Mutation: drop the AppState test in `pause`.
  it("builds nothing in the background, and does on return", async () => {
    rows.push(clip("a"));
    app.state = "background";
    const names = await load();
    await names.refreshAreaNames();
    expect(reader).not.toHaveBeenCalled();
    app.state = "active";
    await names.refreshAreaNames();
    expect(files.has(uriOf("a"))).toBe(true);
  });

  // Mutation: drop `await running` from `stopAreaNamesForWipe`, or `wiping`
  // from `pause`.
  it("is stopped by a wipe before it writes, and held until resumed", async () => {
    rows.push(clip("a"));
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    reader.mockImplementationOnce(
      async (_s, _b, pause: () => Promise<void>) => {
        await gate;
        await pause();
        return namesFile("Mount Pretend");
      },
    );
    const names = await load();
    void names.refreshAreaNames();
    await vi.waitFor(() => expect(reader).toHaveBeenCalled());
    let stopped = false;
    const stop = names.stopAreaNamesForWipe().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(stopped).toBe(false);
    release();
    await stop;
    await names.refreshAreaNames();
    expect(files.size).toBe(0);
    names.resumeAreaNamesAfterWipe();
    await names.refreshAreaNames();
    expect(files.has(uriOf("a"))).toBe(true);
  });

  // Mutation: log the error itself in `logFailure`.
  it("logs no name, coordinate or message when a build fails", async () => {
    rows.push(clip("a"));
    reader.mockRejectedValue(new Error("Secret Canyon -33.5 150.4"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const names = await load();
    await names.refreshAreaNames();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0].map(String).join(" ")).not.toMatch(/Secret|150/);
  });

  // Mutation: drop `rows.addFile(file)` from `loadAreaNamesIndex`.
  it("searches every area together with the registry's ranking", async () => {
    rows.push(clip("a"), clip("b"));
    reader
      .mockImplementationOnce(async () => namesFile("Mount Pretend"))
      .mockImplementationOnce(async () => namesFile("Mount Invented"));
    const names = await load();
    await names.refreshAreaNames();
    await names.loadAreaNamesIndex();
    const found = searchPlaces(names.areaNames().index!, "mount", 8);
    expect(found.map((r) => r.name)).toEqual([
      "Mount Pretend",
      "Mount Invented",
    ]);
  });
});
