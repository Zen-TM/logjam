import { afterEach, describe, expect, it, vi } from "vitest";
import {
  basemapProbeUrl,
  basemapToShow,
  isServerFault,
  serverAnswers,
  serverVerdict,
  withBasemapDown,
} from "./basemapAvailability.js";

describe("basemap availability", () => {
  // Mutation: count 404 as a fault, and every tile outside a provider's
  // coverage marks a healthy server down.
  it("a missing tile is not an outage; a dead or erroring server is", () => {
    expect(isServerFault(404)).toBe(false);
    expect(isServerFault(403)).toBe(false);
    expect(isServerFault(503)).toBe(true);
    expect(isServerFault(0)).toBe(true);
    expect(isServerFault(undefined)).toBe(true);
  });

  // Mutation: return a fresh Set on a no-op and every tile load re-renders.
  it("returns the same set when nothing changes", () => {
    const down = new Set(["a"]);
    expect(withBasemapDown(down, "a", true)).toBe(down);
    expect(withBasemapDown(down, "b", false)).toBe(down);
    expect([...withBasemapDown(down, "b", true)]).toEqual(["a", "b"]);
    expect([...withBasemapDown(down, "a", false)]).toEqual([]);
  });

  // Mutation: fall back when the fallback is down too, and the map shows a
  // second dead basemap instead of the pick.
  it("falls back only to a basemap that is up", () => {
    expect(basemapToShow("x", new Set(["x"]), "d")).toBe("d");
    expect(basemapToShow("x", new Set(), "d")).toBe("x");
    expect(basemapToShow("x", new Set(["x", "d"]), "d")).toBe("x");
    expect(basemapToShow("d", new Set(["d"]), "d")).toBe("d");
  });
});

describe("basemapProbeUrl", () => {
  // Mutation: fill `{x}` with the row, or leave a hosted-vector entry out, and
  // a healthy server is asked for a tile it does not hold.
  it("is the Katoomba tile of a raster and of the hosted-vector map", () => {
    expect(basemapProbeUrl("six-topo")).toBe(
      "https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Topo_Map/MapServer/tile/13/4911/7516",
    );
    expect(basemapProbeUrl("nsw-base")).toMatch(
      /^https:\/\/portal\.spatial\.nsw\.gov\.au\/.*\/tile\/13\/4911\/7516\.pbf$/,
    );
    expect(() => basemapProbeUrl("protomaps")).toThrow();
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("serverAnswers", () => {
  // Mutation: treat any non-2xx as down, and a provider that refuses an
  // unattributed client (403) or HEAD (405) is shown as an outage.
  it("a refusal is an answer; a 5xx or no connection is not", async () => {
    for (const [status, answers] of [
      [200, true],
      [403, true],
      [405, true],
      [503, false],
    ] as const) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status }));
      expect(await serverAnswers("https://x.example/t.png")).toBe(answers);
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("net")));
    expect(await serverAnswers("https://x.example/t.png")).toBe(false);
  });
});

describe("serverVerdict", () => {
  const TILE = "https://tiles.example/t.png";
  const OURS = "https://ours.example/";
  /** Answers each request from the script in order; null is no answer. */
  const net = (script: [url: string, status: number | null][]) => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const status = script[asked.length]?.[1] ?? null;
        asked.push(url);
        if (status === null) throw new TypeError("net");
        return { status };
      }),
    );
    return asked;
  };

  // Mutation: read the first silence as down (a slow signal marks SIX Maps
  // down), skip the second ask (one dropped request does), or read two silent
  // servers as up (a retry on a weak signal clears a real outage).
  it.each([
    ["up: it answers", [[TILE, 200]], "up"],
    ["down: it answers with a fault", [[TILE, 503]], "down"],
    [
      "no verdict: ours is silent too",
      [
        [TILE, null],
        [OURS, null],
      ],
      null,
    ],
    [
      "up: silent once, on a patchy signal",
      [
        [TILE, null],
        [OURS, 200],
        [TILE, 200],
      ],
      "up",
    ],
    [
      "down: silent twice while ours answers",
      [
        [TILE, null],
        [OURS, 403],
        [TILE, null],
      ],
      "down",
    ],
  ] as [string, [string, number | null][], "up" | "down" | null][])(
    "%s",
    async (_, script, verdict) => {
      const asked = net(script);
      expect(await serverVerdict(TILE, OURS)).toBe(verdict);
      expect(asked).toEqual(script.map(([url]) => url));
    },
  );

  // Mutation: drop either `wanted` check, and a check that was replaced keeps
  // sending requests on a weak signal.
  it("asks nothing more once it is not wanted", async () => {
    for (const requests of [1, 2]) {
      const asked = net([
        [TILE, null],
        [OURS, 200],
        [TILE, null],
      ]);
      const wanted = () => asked.length < requests;
      expect(await serverVerdict(TILE, OURS, wanted)).toBeNull();
      expect(asked).toHaveLength(requests);
    }
  });
});
