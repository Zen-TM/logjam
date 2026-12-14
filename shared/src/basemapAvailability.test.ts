import { afterEach, describe, expect, it, vi } from "vitest";
import {
  basemapsDownUnlessSaved,
  basemapToShow,
  isServerFault,
  serverAnswers,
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

describe("a saved basemap is never down", () => {
  // Mutation: return `down` unfiltered, and a basemap with saved ground is
  // swapped away and its row disabled on poor reception; filter by anything
  // but the saved set, and an unsaved basemap stops falling back.
  it("drops the saved basemaps from the down set and keeps the rest", () => {
    const down = new Set(["six-topo", "osm-topo"]);
    const effective = basemapsDownUnlessSaved(down, new Set(["six-topo"]));
    expect([...effective]).toEqual(["osm-topo"]);
    expect(basemapToShow("six-topo", effective, "protomaps")).toBe("six-topo");
    expect(basemapToShow("osm-topo", effective, "protomaps")).toBe("protomaps");
  });

  // Mutation: build a new set on a no-op, and every render re-renders the map.
  it("returns the same set when nothing is saved of a down basemap", () => {
    const down = new Set(["six-topo"]);
    expect(basemapsDownUnlessSaved(down, new Set(["osm-topo"]))).toBe(down);
    expect(basemapsDownUnlessSaved(down, new Set())).toBe(down);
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
