// What a route layer reads when its files change: only the new ones.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MirrorMedia } from "../sync/mirrorStore";

const GPX = `<gpx version="1.1"><trk><trkseg><trkpt lat="-33.7" lon="150.3"/><trkpt lat="-33.71" lon="150.31"/></trkseg></trk></gpx>`;
const read = vi.fn((_uri: string) => Promise.resolve(GPX));
const fetchFile = vi.fn((id: string) =>
  Promise.resolve(id === "offline" ? null : `file:///${id}`),
);
const app = {
  currentState: "active",
  listeners: new Set<(state: string) => void>(),
};
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.currentState;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  readAsStringAsync: (uri: string) => read(uri),
}));
vi.mock("../sync/mediaCache", () => ({
  ensureDisplayCached: (id: string) => fetchFile(id),
}));

const { readRouteFiles, PUBLISH_EVERY } = await import("./readRouteFiles");

const row = (id: string, color: string | null = null) =>
  ({
    id,
    color,
    filename: "a.gpx",
    localDisplayPath: null,
  }) as MirrorMedia;

const parsedFiles = new Map<string, GeoJSON.Feature[]>();
const run = async (rows: MirrorMedia[]) => {
  const publish = vi.fn();
  await readRouteFiles({
    rows,
    parsedFiles,
    fallbackColor: "#000",
    cancelled: () => false,
    publish,
  });
  return publish.mock.calls as [
    GeoJSON.Feature[],
    { drawn: number; unavailable: number },
  ][];
};

beforeEach(() => {
  app.currentState = "active";
  app.listeners.clear();
  parsedFiles.clear();
  read.mockClear();
  fetchFile.mockClear();
});

describe("readRouteFiles", () => {
  // Mutation: drop the `parsedFiles.get` lookup, and every file is read again.
  it("reads only the file that was added", async () => {
    await run([row("a"), row("b")]);
    read.mockClear();
    const calls = await run([row("a"), row("b"), row("c", "#f00")]);
    expect(read.mock.calls).toEqual([["file:///c"]]);
    const [features, status] = calls.at(-1)!;
    expect(features.map((f) => f.properties!.routeColor)).toEqual([
      "#000",
      "#000",
      "#f00",
    ]);
    expect(status).toEqual({ drawn: 3, unavailable: 0 });
  });

  // Mutation: push the parsed features without their `gap`, and the layer draws
  // a straight line nobody walked as a recorded one.
  it("marks the stretch of a recording with no points", async () => {
    read.mockResolvedValueOnce(
      `<gpx version="1.1"><trk><trkseg><trkpt lat="-33.700" lon="150.3"><time>2026-01-01T00:00:00Z</time></trkpt><trkpt lat="-33.701" lon="150.3"><time>2026-01-01T00:01:00Z</time></trkpt><trkpt lat="-33.704" lon="150.3"><time>2026-01-01T00:14:00Z</time></trkpt></trkseg></trk></gpx>`,
    );
    const [features] = (await run([row("a", "#f00")])).at(-1)!;
    expect(features.map((f) => f.properties)).toEqual([
      { routeColor: "#f00", gap: false },
      { routeColor: "#f00", gap: true },
    ]);
  });

  // Mutation: cache a file that could not be fetched, and it is never retried.
  it("counts a file it cannot fetch, and asks for it again", async () => {
    const [[, status]] = await run([row("offline")]);
    expect(status).toEqual({ drawn: 0, unavailable: 1 });
    await run([row("offline")]);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  // Mutation: read the rows in the order given. A route just tapped is on the
  // phone, and would wait behind every older file still to fetch.
  it("draws the files on the phone before it fetches any", async () => {
    const calls = await run([
      row("offline"),
      row("old"),
      { ...row("tapped", "#f00"), localDisplayPath: "file:///tapped" },
    ]);
    expect(calls[0][0].map((f) => f.properties!.routeColor)).toEqual(["#f00"]);
    expect(calls.at(-1)![1]).toEqual({ drawn: 2, unavailable: 1 });
  });

  // Mutation: drop the `waitForFront` await, and the fetches carry on behind a
  // dark screen; publish `unavailable` alone before it, and the paused layer
  // says nothing is missing.
  it("fetches nothing in the background, and carries on in front", async () => {
    app.currentState = "background";
    const publish = vi.fn();
    const reading = readRouteFiles({
      rows: [
        { ...row("here"), localDisplayPath: "file:///here" },
        row("a"),
        row("b"),
      ],
      parsedFiles,
      fallbackColor: "#000",
      cancelled: () => false,
      publish,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchFile).not.toHaveBeenCalled();
    expect(publish.mock.calls.at(-1)![1]).toEqual({
      drawn: 1,
      unavailable: 2,
    });

    read.mockClear();
    app.currentState = "active";
    app.listeners.forEach((listener) => listener("active"));
    await reading;
    expect(read.mock.calls).toEqual([["file:///a"], ["file:///b"]]);
    expect(publish.mock.calls.at(-1)![1]).toEqual({
      drawn: 3,
      unavailable: 0,
    });
    expect(app.listeners.size).toBe(0);
  });

  // Mutation: drop the cancel check after the fetch, and a run whose files
  // can't be fetched asks for every one of them after its layer is gone.
  it("stops once cancelled, though the fetch came back empty", async () => {
    let cancelled = false;
    fetchFile.mockImplementationOnce(() => {
      cancelled = true;
      return Promise.resolve(null);
    });
    const publish = vi.fn();
    await readRouteFiles({
      rows: [row("a"), row("b")],
      parsedFiles,
      fallbackColor: "#000",
      cancelled: () => cancelled,
      publish,
    });
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  // Mutation: drop the publish inside the loop, and hundreds of files draw
  // nothing until the last has arrived; drop `batch *= 2`, and each draw of a
  // long run comes as soon after the last as the first.
  it("draws as it goes, less often as the collection grows", async () => {
    const rows = Array.from({ length: PUBLISH_EVERY * 4 }, (_, i) =>
      row(`r${i}`),
    );
    const calls = await run(rows);
    expect(calls.map(([features]) => features.length)).toEqual([
      PUBLISH_EVERY,
      PUBLISH_EVERY * 3,
      PUBLISH_EVERY * 4,
    ]);
  });
});
