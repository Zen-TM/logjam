import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NSW_REGION, terrainPointZoom } from "@logjam/shared";

const read = vi.hoisted(() => ({
  land: vi.fn(),
  fire: vi.fn(),
  coverage: vi.fn(),
}));
vi.mock("@logjam/shared", async (orig) => ({
  ...(await orig<typeof import("@logjam/shared")>()),
  landAtPoint: read.land,
  fireAtPoint: read.fire,
  coverageAtPoint: read.coverage,
}));

import { useTerrainPointFacts } from "./terrainPointFacts";

const { land, fire, coverage } = NSW_REGION.terrain;
// Made up, inside NSW.
const point = { latitude: -33.7, longitude: 150.3 };
const origin = window.location.origin;

afterEach(() => {
  vi.resetAllMocks();
});

describe("useTerrainPointFacts", () => {
  // Mutation: read the archive of another path or zoom, swap the lng/lat, or
  // forget the carrier, and a row names the wrong ground or network.
  it("reads each archive of the region holding the point, at its deepest zoom", async () => {
    read.land.mockResolvedValue("State forest");
    read.fire.mockResolvedValue("Wildfire, Dec 2019");
    read.coverage.mockResolvedValue("Optus: no mobile reception");
    const { result } = renderHook(() => useTerrainPointFacts(point, "optus"));
    await waitFor(() =>
      expect(result.current).toEqual({
        land: "State forest",
        fire: "Wildfire, Dec 2019",
        coverage: "Optus: no mobile reception",
      }),
    );
    const at = [150.3, -33.7];
    expect(read.land).toHaveBeenCalledWith(
      land,
      `${origin}/${land.archivePath}`,
      terrainPointZoom(land),
      at,
    );
    expect(read.fire).toHaveBeenCalledWith(
      fire,
      `${origin}/${fire.archivePath}`,
      terrainPointZoom(fire),
      at,
    );
    expect(read.coverage).toHaveBeenCalledWith(
      coverage,
      "optus",
      `${origin}/${coverage.archivePath}`,
      terrainPointZoom(coverage),
      at,
    );
  });

  // Mutation: read Coverage with no carrier picked, and the lookup answers
  // for a network nobody chose.
  it("reads no coverage until a carrier is picked", async () => {
    read.land.mockResolvedValue(null);
    read.fire.mockResolvedValue(null);
    renderHook(() => useTerrainPointFacts(point, null));
    await waitFor(() => expect(read.land).toHaveBeenCalled());
    expect(read.coverage).not.toHaveBeenCalled();
  });

  // Mutation: use the map's region in view (or NSW) instead of the point's,
  // and a point in another region is read against NSW's archives.
  it("reads nothing where no region holds the point", async () => {
    renderHook(() =>
      useTerrainPointFacts({ latitude: 0, longitude: -30 }, "optus"),
    );
    await new Promise((r) => setTimeout(r));
    expect(read.land).not.toHaveBeenCalled();
    expect(read.fire).not.toHaveBeenCalled();
    expect(read.coverage).not.toHaveBeenCalled();
  });

  // Mutation: drop the `live` flag, and a reply for a point the panel has left
  // lands on the next point's rows.
  it("drops an answer for a point it has moved off", async () => {
    let answer: (value: string) => void = () => {};
    read.land.mockReturnValueOnce(new Promise((r) => (answer = r)));
    read.land.mockResolvedValue(null);
    read.fire.mockResolvedValue(null);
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
});
