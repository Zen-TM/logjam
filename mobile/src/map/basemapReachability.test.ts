import { describe, expect, it, vi } from "vitest";

import { basemapToShow, pointBox, serverIsDown } from "@logjam/shared";

import type { BasemapId, MapArtifact } from "./sourceResolver";
import {
  basemapFallbackFor,
  basemapRowState,
  shownBasemap,
  probedBasemaps,
  REPROBE_MS,
  useDownBasemaps,
  useReprobe,
} from "./basemapReachability";

vi.mock("@logjam/shared", async (original) => ({
  ...(await original<typeof import("@logjam/shared")>()),
  serverIsDown: vi.fn(),
}));

vi.mock("../config", () => ({
  config: { topoCdnBaseUrl: "https://cdn.example" },
}));

// Just enough React to run the hook once and see what it hands setState.
const setState = vi.fn();
// What the hook handed `useCallback` as its dependencies, call by call.
const callbackDeps = vi.hoisted(() => [] as (readonly unknown[])[]);
const effects = vi.hoisted(() => [] as (() => void | (() => void))[]);
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (init: () => unknown) => [init(), setState],
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown, deps: readonly unknown[]) => {
    callbackDeps.push(deps);
    return fn;
  },
  useEffect: (fn: () => void | (() => void)) => {
    effects.push(fn);
  },
}));

const NSW = pointBox(150.3, -33.7);
// The Tasman Sea: outside every region, so no vector map is on offer.
const AT_SEA = pointBox(160, -40);
const PROBED_BASEMAPS = probedBasemaps(NSW);

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("the probed basemaps", () => {
  // Mutation: probe the drawn basemap, and an unreachable CDN marks the
  // default down on a phone that has the region saved.
  it("probes the fetched basemaps, not the drawn one", () => {
    expect(PROBED_BASEMAPS).not.toContain("protomaps");
    expect(PROBED_BASEMAPS).toContain("six-topo");
  });
});

describe("the basemap drawn", () => {
  // Mutation: fall back whatever the view holds (the stand-in draws over saved
  // ground), or keep any pick there.
  it("keeps the NSW map inside its saves, and stands in for it outside", () => {
    const down = new Set<BasemapId>(["nsw-base", "six-imagery"]);
    expect(shownBasemap("nsw-base", down, NSW, true)).toEqual({
      basemapId: "nsw-base",
      nswFromSave: true,
    });
    expect(shownBasemap("nsw-base", down, NSW, false).basemapId).not.toBe(
      "nsw-base",
    );
    expect(shownBasemap("six-imagery", down, NSW, true).nswFromSave).toBe(
      false,
    );
    expect(shownBasemap("six-imagery", down, NSW, true).basemapId).not.toBe(
      "six-imagery",
    );
  });
});

describe("a basemap's row in the Layers sheet", () => {
  const clip = (logicalKey: string) =>
    ({ kind: "basemap-region", logicalKey }) as MapArtifact;
  const state = (over: Partial<Parameters<typeof basemapRowState>[0]> = {}) =>
    basemapRowState({
      id: "six-topo",
      down: new Set<BasemapId>(["six-topo"]),
      artifacts: [],
      offline: false,
      ...over,
    });

  // Mutation: count an out-of-date NSW save as saved ground: the row stays
  // pickable and nothing of it is drawn.
  it("reads down where the only NSW save is out of date", () => {
    expect(
      state({
        id: "nsw-base",
        down: new Set<BasemapId>(["nsw-base"]),
        artifacts: [{ ...clip("nsw-base"), styleVersion: "older" }],
      }),
    ).toBe("down");
  });

  // Mutation: drop the saved-clips test from "down" (a down basemap with
  // saved ground is disabled and its download unreachable), ask only whether
  // ANY clip exists (another basemap's clip then keeps a dead row pickable),
  // or return "saved-down" for a basemap that is not down.
  it("is pickable when down with saved clips, disabled when down with none", () => {
    expect(state({ artifacts: [clip("six-topo")] })).toBe("saved-down");
    expect(state()).toBe("down");
    expect(state({ artifacts: [clip("six-imagery")] })).toBe("down");
    expect(state({ down: new Set(), artifacts: [clip("six-topo")] })).toBe(
      "ok",
    );
  });

  it("reads offline for an online-only source without a connection", () => {
    expect(state({ down: new Set(), offline: true })).toBe("offline");
  });
});

describe("the basemap shown while a server is down", () => {
  // Mutation: make basemapFallbackFor return the pick itself, and a down pick
  // is drawn anyway (a blank map).
  it("stands in a basemap that is up, and keeps the pick otherwise", () => {
    const PICKED: BasemapId = "six-topo";
    const down = new Set<BasemapId>([PICKED]);
    const shown = basemapToShow(
      PICKED,
      down,
      basemapFallbackFor(PICKED, down, NSW),
    );
    expect(shown).not.toBe(PICKED);
    expect(down.has(shown as never)).toBe(false);
    expect(
      basemapToShow(
        PICKED,
        new Set(),
        basemapFallbackFor(PICKED, new Set(), NSW),
      ),
    ).toBe(PICKED);
  });

  // Mutation: stand in the fetched topo sheet, and a SIX outage maps the
  // imagery pick to the also-down topo, which is drawn blank.
  it("falls to the drawn basemap in a SIX outage", () => {
    const down = new Set<BasemapId>(["six-topo", "six-imagery"]);
    expect(
      basemapToShow(
        "six-imagery",
        down,
        basemapFallbackFor("six-imagery", down, NSW),
      ),
    ).toBe("protomaps");
  });
});

describe("the basemap shown over ground the vector map does not cover", () => {
  // Mutation: return "protomaps" whatever the view, and a down pick outside
  // our archive is swapped for a map that draws nothing there.
  it("keeps the pick, as no drawn basemap is offered", () => {
    const down = new Set<BasemapId>(["osm-topo"]);
    expect(basemapFallbackFor("osm-topo", down, AT_SEA)).toBe("osm-topo");
  });

  // Mutation: ignore `down` in basemapFallbackFor, and a down pick is swapped
  // for the default whose server is down too.
  it("keeps the pick when the default is down as well", () => {
    const down = new Set<BasemapId>(["osm-topo", "osm-cycle"]);
    expect(basemapFallbackFor("osm-cycle", down, AT_SEA)).toBe("osm-cycle");
  });

  // Mutation: probe every catalogue entry, and a phone looking at the sea asks
  // SIX Maps' server for a tile.
  it("probes only what the view offers", () => {
    expect(probedBasemaps(AT_SEA)).toEqual(["osm-topo", "osm-cycle"]);
  });
});

describe("probing the basemaps when the Layers sheet opens", () => {
  // Mutation: call setDown for every answer again (drop the `next ===
  // verdict.current` check) and each open re-renders MapScreen once per
  // server, in the frames the sheet is sliding up.
  it("sets state only when a server's verdict changes", async () => {
    const isDown = vi.mocked(serverIsDown);
    const { probe } = useDownBasemaps(true, NSW);

    isDown.mockResolvedValue(false);
    probe();
    probe();
    await settle();
    expect(setState).not.toHaveBeenCalled();

    isDown.mockResolvedValue(true);
    probe();
    await settle();
    expect(setState).toHaveBeenCalledTimes(PROBED_BASEMAPS.length);

    probe();
    await settle();
    expect(setState).toHaveBeenCalledTimes(PROBED_BASEMAPS.length);
  });
});

describe("re-arming the probe", () => {
  const useDepsFor = (view: Parameters<typeof useDownBasemaps>[1]) => {
    callbackDeps.length = 0;
    useDownBasemaps(true, view);
    return callbackDeps[0];
  };

  // Mutation: put the view itself in the probe's dependencies
  // (`[online, view]`), and every pan re-probes each server behind the user's
  // back (ADR 0013).
  it("keeps the same dependencies while the offered basemaps are the same", () => {
    const inBlueMountains = useDepsFor(pointBox(150.3, -33.7));
    expect(inBlueMountains).toHaveLength(2);
    expect(useDepsFor(pointBox(151.2, -33.87))).toEqual(inBlueMountains);
  });

  // Mutation: leave the offered ids out of the dependencies, and a map panned
  // from NSW to the sea never probes the servers it now lists.
  it("changes them when the offered basemaps change", () => {
    expect(useDepsFor(AT_SEA)).not.toEqual(useDepsFor(NSW));
  });
});

describe("asking a down server again", () => {
  // Mutation: drop the interval (one bad moment sticks until Layers is
  // opened), or arm it whatever `active` says.
  it("probes on a timer while active, and stops with it", () => {
    vi.useFakeTimers();
    const probe = vi.fn();
    const useMount = (active: boolean) => {
      effects.length = 0;
      useReprobe(active, probe);
      return effects[0]!();
    };
    useMount(false);
    vi.advanceTimersByTime(REPROBE_MS * 3);
    expect(probe).not.toHaveBeenCalled();
    const stop = useMount(true) as () => void;
    vi.advanceTimersByTime(REPROBE_MS * 2);
    expect(probe).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(REPROBE_MS * 2);
    expect(probe).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
