import { afterEach, describe, expect, it, vi } from "vitest";
import { NSW_REGION } from "@logjam/shared";

vi.mock("../config", () => ({ config: { apiUrl: "https://api.test" } }));

const { fetchCanyonList } = await import("./canyonList");

const list = JSON.stringify({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [150.4, -33.5] },
      properties: { name: "Example Canyon", fields: { v_grade: 3 } },
    },
  ],
});
const answer = (ok: boolean) => {
  const fetch = vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 503,
    text: async () => list,
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchCanyonList", () => {
  // Mutation: send a header, or anything of the phone's in the URL.
  it("sends the region and nothing else", async () => {
    const fetch = answer(true);
    const { contents } = await fetchCanyonList(NSW_REGION);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.test/ropewiki/canyons?region=nsw");
    expect(Object.keys(init)).toEqual(["signal"]);
    expect(contents.waypoints).toEqual([
      {
        name: "Example Canyon",
        position: [150.4, -33.5],
        details: { fields: { v_grade: 3 } },
      },
    ]);
  });

  // Mutation: drop the `response.ok` check, and an error page is parsed.
  it("throws when the server refuses", async () => {
    answer(false);
    await expect(fetchCanyonList(NSW_REGION)).rejects.toThrow("HTTP 503");
  });
});
