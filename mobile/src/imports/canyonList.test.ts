import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, messageFromError, NSW_REGION } from "@logjam/shared";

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
const answer = (status: number, body: string) => {
  const fetch = vi.fn().mockResolvedValue(new Response(body, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchCanyonList", () => {
  // Mutation: send another header, or anything of the phone's in the URL.
  it("sends the region and the language, nothing else", async () => {
    const fetch = answer(200, list);
    const { contents } = await fetchCanyonList(NSW_REGION);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.test/ropewiki/canyons?region=nsw");
    expect(Object.keys(init).sort()).toEqual(["headers", "signal"]);
    expect(Object.keys(init.headers)).toEqual(["Accept-Language"]);
    expect(contents.waypoints).toEqual([
      {
        name: "Example Canyon",
        position: [150.4, -33.5],
        details: { fields: { v_grade: 3 } },
      },
    ]);
  });

  // Mutation: drop the `response.ok` check, or the API's own sentence (ADR
  // 0033), and the first case reads "fallback".
  it("says a refusal in the API's words when it sent some", async () => {
    const said = async (status: number, body: string) => {
      answer(status, body);
      const err: unknown = await fetchCanyonList(NSW_REGION).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      return messageFromError(err, "fallback");
    };
    expect(await said(503, JSON.stringify({ error: "Not right now." }))).toBe(
      "Not right now.",
    );
    expect(await said(404, "<html>")).toBe("fallback");
  });
});
