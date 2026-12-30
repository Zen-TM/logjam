import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NSW_REGION, terrainPointZoom } from "@logjam/shared";

const lookup = vi.hoisted(() => vi.fn());
const detailLookup = vi.hoisted(() => vi.fn());
vi.mock("@logjam/shared", async (orig) => ({
  ...(await orig<typeof import("@logjam/shared")>()),
  terrainPointFacts: lookup,
  heightDetail: detailLookup,
}));

import { useHeightDetail, useTerrainPointFacts } from "./terrainPointFacts";

const { land, coverage } = NSW_REGION.terrain;
// Made up, inside NSW.
const point = { latitude: -33.7, longitude: 150.3 };

const rows = (
  land: string | null,
  fire: string | null,
  cover: string | null,
) => ({
  land: Promise.resolve(land),
  fire: Promise.resolve(fire),
  coverage: Promise.resolve(cover),
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("useTerrainPointFacts", () => {
  // Mutation: swap the lng/lat, drop the stored carrier, or read an archive of
  // another origin or zoom, and a row names the wrong ground or network.
  it("asks the shared lookup for the point, the stored carrier and our own origin's archives", async () => {
    lookup.mockReturnValue(
      rows("State forest", "Wildfire, Dec 2019", "Optus: no mobile reception"),
    );
    const { result } = renderHook(() => useTerrainPointFacts(point, "optus"));
    await waitFor(() =>
      expect(result.current).toEqual({
        land: "State forest",
        fire: "Wildfire, Dec 2019",
        coverage: "Optus: no mobile reception",
      }),
    );
    const [at, carrier, sourceOf] = lookup.mock.calls[0]!;
    expect(at).toEqual([150.3, -33.7]);
    expect(carrier).toBe("optus");
    expect(sourceOf("land", land)).toEqual({
      archive: `${window.location.origin}/${land.archivePath}`,
      zoom: terrainPointZoom(land),
    });
    expect(sourceOf("coverage", coverage).archive).toBe(
      `${window.location.origin}/${coverage.archivePath}`,
    );
  });

  // Mutation: drop the `live` flag, and a reply for a point the panel has left
  // lands on the next point's rows.
  it("drops an answer for a point it has moved off", async () => {
    let answer: (value: string) => void = () => {};
    lookup.mockReturnValueOnce({
      ...rows(null, null, null),
      land: new Promise((r) => (answer = r)),
    });
    lookup.mockReturnValue(rows(null, null, null));
    const { result, rerender } = renderHook(
      ({ latitude }) =>
        useTerrainPointFacts({ latitude, longitude: 150.3 }, null),
      { initialProps: { latitude: -33.7 } },
    );
    rerender({ latitude: -33.8 });
    answer("State forest");
    await new Promise((r) => setTimeout(r));
    expect(result.current.land).toBeNull();
  });

  // Mutation: key the answers by the point alone, and a carrier changed while
  // the panel stays open shows the old network's coverage until the new one
  // is read (or for good, if the new one has none).
  it("shows no old coverage once the carrier changes", async () => {
    lookup.mockReturnValueOnce(rows(null, null, "Optus: mobile reception"));
    lookup.mockReturnValue({
      ...rows(null, null, null),
      coverage: new Promise(() => undefined),
    });
    const { result, rerender } = renderHook(
      ({ carrier }) => useTerrainPointFacts(point, carrier),
      { initialProps: { carrier: "optus" as "optus" | "telstra" } },
    );
    await waitFor(() =>
      expect(result.current.coverage).toBe("Optus: mobile reception"),
    );
    rerender({ carrier: "telstra" });
    expect(result.current.coverage).toBeNull();
  });
});

describe("useHeightDetail", () => {
  // Mutation: report a new source as settled with the old source's answer, or
  // point the outlines anywhere but our own origin.
  it("is pending until the source asked about is answered, from our own origin", async () => {
    detailLookup.mockResolvedValueOnce("1 m LiDAR, surveyed 2018");
    detailLookup.mockReturnValue(new Promise(() => undefined));
    const { result, rerender } = renderHook(
      ({ id }) => useHeightDetail(point, id),
      { initialProps: { id: null as string | null } },
    );
    expect(result.current).toEqual({ value: null, pending: false });
    rerender({ id: "lidar-b-1" });
    await waitFor(() =>
      expect(result.current).toEqual({
        value: "1 m LiDAR, surveyed 2018",
        pending: false,
      }),
    );
    const [, , archiveOf, at] = detailLookup.mock.calls[0]!;
    expect(archiveOf("master/a.pmtiles")).toBe(
      `${window.location.origin}/master/a.pmtiles`,
    );
    expect(at).toEqual([150.3, -33.7]);
    rerender({ id: "nsw-5m" });
    expect(result.current).toEqual({ value: null, pending: true });
  });
});

describe("the stored carrier's way to the point panel", () => {
  const src = (file: string) => readFileSync(join(__dirname, file), "utf8");

  // Mutation: hand the panel the view-filtered `coverageCarrier` (App's
  // `carrierHere`) instead of the stored pick, and a point in another region
  // than the one in view is read for a carrier its region does not list.
  it("passes the stored pick App -> Map -> MapPointPopover, not the one filtered for the view", () => {
    const app = src("../App.tsx");
    const map = src("Map.tsx");
    expect(app).toContain("storedCoverageCarrier={coverageCarrier}");
    expect(map).toContain("coverageCarrier={storedCoverageCarrier}");
    expect(map).not.toMatch(
      /<MapPointPopover[^>]*coverageCarrier=\{coverageCarrier\}/s,
    );
  });
});
