import { act, cleanup, renderHook } from "@testing-library/react";
import type { MediaItem } from "@logjam/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTrackTexts } from "./trackGeo";
import { useTripRouteOnMap } from "./useTripRouteOnMap";

const file = {
  id: "m1",
  displayUrl: "https://files.test/a.gpx",
  color: null,
} as MediaItem;
const gpx = `<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
<trkpt lat="-33.5" lon="150.1"/><trkpt lat="-33.4" lon="150.3"/>
</trkseg></trk></gpx>`;

const fit = vi.fn();
const onError = vi.fn();
const done = vi.fn();
const busy = vi.fn(() => done);
const hook = () =>
  renderHook(
    ({ tripId }: { tripId: string | null }) =>
      useTripRouteOnMap({ tripId, fit, busy, onError }),
    { initialProps: { tripId: "t1" as string | null } },
  );
const serve = (body: string) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body)),
  );

beforeEach(() => serve(gpx));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  clearTrackTexts();
});

// Mutations that turn these red: drop the `setDrawn(null)` on another trip,
// drop the `stale()` check after the download, or fit without a bounds check.
describe("a trip's route on the map", () => {
  it("draws and fits the file, until its trip's page is left", async () => {
    const { result, rerender } = hook();
    await act(() => result.current.draw("t1", file));
    expect(result.current.features?.features).toHaveLength(1);
    expect(fit).toHaveBeenCalledWith([150.1, -33.5, 150.3, -33.4]);
    rerender({ tripId: null });
    expect(result.current.features).toBeNull();
    rerender({ tripId: "t1" });
    expect(result.current.features).toBeNull();
  });

  // Mutations: let `lineBounds` pass a latitude over 90 or a missing one, log
  // the error in the catch, or send its own message to `onError`.
  it.each([
    "not a track",
    '{"type": -33.71, 150.31',
    `<gpx><wpt lat="-33" lon="150"/></gpx>`,
    '{"type":"LineString","coordinates":[[150.1,-33.5],[-33.4,150.3]]}',
    '{"type":"LineString","coordinates":[[150.1],[150.3]]}',
  ])(
    "says so, logs nothing and draws nothing for a file it can't use: %s",
    async (body) => {
      serve(body);
      const logged = (["log", "info", "warn", "error", "debug"] as const).map(
        (level) => vi.spyOn(console, level).mockImplementation(() => {}),
      );
      const { result } = hook();
      await act(() => result.current.draw("t1", file));
      expect(result.current.features).toBeNull();
      expect(fit).not.toHaveBeenCalled();
      expect(onError.mock.calls).toEqual([["Couldn't read that file."]]);
      expect(done).toHaveBeenCalledOnce();
      for (const spy of logged) {
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
      }
    },
  );

  // Mutation: have `keepOnly` look at the drawn route alone.
  it.each<[string, (h: ReturnType<typeof hook>) => void]>([
    ["the page was left", ({ rerender }) => rerender({ tripId: null })],
    ["the file was deleted", ({ result }) => result.current.keepOnly("t1", [])],
  ])("drops a download that lands after %s", async (_when, leave) => {
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const mounted = hook();
    const { result } = mounted;
    const drawing = result.current.draw("t1", file);
    await vi.waitFor(() => expect(answer).toBeDefined());
    act(() => leave(mounted));
    expect(done).toHaveBeenCalled();
    await act(async () => {
      answer?.(new Response(gpx));
      await drawing;
    });
    expect(result.current.features).toBeNull();
    expect(fit).not.toHaveBeenCalled();
  });

  // Mutation: open the second toast without ending the first.
  it("says the wait for the last row pressed", async () => {
    const waits: string[] = [];
    busy.mockImplementation(() => {
      const id = `wait ${busy.mock.calls.length}`;
      waits.push(`${id} opens`);
      return done.mockImplementation(() => waits.push(`${id} ends`));
    });
    const { result } = hook();
    await act(async () => {
      const first = result.current.draw("t1", file);
      await result.current.draw("t1", { ...file, id: "m2" });
      await first;
    });
    expect(waits.slice(0, 3)).toEqual([
      "wait 1 opens",
      "wait 1 ends",
      "wait 2 opens",
    ]);
  });

  it("drops the line when its file leaves the trip", async () => {
    const { result } = hook();
    await act(() => result.current.draw("t1", file));
    act(() => result.current.keepOnly("t1", ["m1"]));
    expect(result.current.features).not.toBeNull();
    act(() => result.current.keepOnly("t1", []));
    expect(result.current.features).toBeNull();
  });
});
