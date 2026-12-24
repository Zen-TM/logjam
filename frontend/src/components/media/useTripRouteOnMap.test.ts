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
const hook = () =>
  renderHook(
    ({ tripId }: { tripId: string | null }) =>
      useTripRouteOnMap({ tripId, fit, onError }),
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

  it.each(["not a track", `<gpx><wpt lat="-33" lon="150"/></gpx>`])(
    "says so and draws nothing for a file with no line: %s",
    async (body) => {
      serve(body);
      const { result } = hook();
      await act(() => result.current.draw("t1", file));
      expect(result.current.features).toBeNull();
      expect(fit).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledOnce();
    },
  );

  it("drops a download that lands after the page was left", async () => {
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const { result, rerender } = hook();
    const drawing = result.current.draw("t1", file);
    await vi.waitFor(() => expect(answer).toBeDefined());
    rerender({ tripId: null });
    await act(async () => {
      answer?.(new Response(gpx));
      await drawing;
    });
    expect(result.current.features).toBeNull();
    expect(fit).not.toHaveBeenCalled();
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
