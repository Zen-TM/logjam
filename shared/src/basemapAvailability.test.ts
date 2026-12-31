import { afterEach, describe, expect, it, vi } from "vitest";
import {
  basemapProbeUrl,
  basemapToShow,
  isServerFault,
  serverAnswers,
  serverIsDown,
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

describe("serverIsDown", () => {
  const TILE = "https://tiles.example/t.png";
  const OURS = "https://ours.example/";
  /** Answers each server's requests from its list; null is no answer. */
  const net = (tile: (number | null)[], ours: (number | null)[] = []) => {
    const left = { [TILE]: [...tile], [OURS]: [...ours] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const status = left[url]!.shift();
        if (status === undefined) throw new Error(`Not expected: ${url}`);
        if (status === null) throw new TypeError("net");
        return { status };
      }),
    );
  };

  // Mutation: return `first !== "answer"` (a slow signal marks SIX Maps down),
  // skip the second ask (one dropped request does), or read a fault as silence.
  it.each([
    ["it answers", [200], [], false],
    ["it answers with a fault", [503], [], true],
    ["nothing answers, ours neither", [null], [null], false],
    ["it is silent once, on a patchy signal", [null, 200], [200], false],
    ["it is silent twice and ours answers", [null, null], [200], true],
    ["ours answers with a refusal", [null, null], [403], true],
  ])("%s", async (_, tile, ours, down) => {
    net(tile, ours);
    expect(await serverIsDown(TILE, OURS)).toBe(down);
  });
});
