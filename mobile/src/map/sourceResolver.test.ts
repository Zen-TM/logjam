import lidarIndex from "../../../shared/src/__fixtures__/lidar-index.json";
import { describe, it, expect, vi } from "vitest";
import {
  claimAt,
  contourClaim,
  layerIn,
  lidarBlockAreas,
  lonLatToTile,
  parseLidarIndex,
  NSW_REGION,
  SIM_NZ,
  SIM_REGIONS,
  SIM_UTAH,
  SIM_WORLD,
  regionClaim,
  terrainTileSource,
  type Region,
  type SharpenedOverlay,
  NSW_STYLE,
  type LidarBlock,
} from "@logjam/shared";
import { tileRectBounds, tileRectCovering } from "./terrainRoutes";
import {
  basemapsCoveringViewport,
  holdsBasemap,
  outOfDateSave,
  resolveMapSource,
  resolveOverview,
  hashKey,
  drawsTerrain,
  holdsContours,
  holdsHillshade,
  holdsSlope,
  type BasemapId,
  type LogicalLayerRef,
  type MapArtifact,
  type ResolveContext,
  type ResolvedTileSource,
  type Viewport,
} from "./sourceResolver";
import { ARCHIVE_WORLD } from "../../../shared/src/archiveWorld.testHelper";

const CDN = "https://logjam.earth";

// The simulated world reads public tiles and declares no slope. The band
// geometry is held over a world with archives of its own, and slope with them.
// EMPTY declares nothing, as prod's.
const WORLD_WITH_SLOPE: Region = {
  ...ARCHIVE_WORLD,
  terrain: {
    ...ARCHIVE_WORLD.terrain,
    slope: {
      ...ARCHIVE_WORLD.terrain.hillshade!,
      id: "simworld-slope",
      archivePath: "master/dem/simworld-slope.pmtiles",
    },
  },
};
const EMPTY: Region = { ...SIM_WORLD, terrain: {} };

function ctx(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return {
    connectivity: "online",
    artifacts: [],
    cdnBaseUrl: CDN,
    ...overrides,
  };
}

function artifact(overrides: Partial<MapArtifact>): MapArtifact {
  return {
    id: "a1",
    kind: "topo-overlay",
    logicalKey: "job1/hillshade",
    format: "pmtiles",
    sourceType: "raster",
    path: "/data/user/0/app/files/maps/a1.pmtiles",
    bbox: null,
    minzoom: null,
    maxzoom: null,
    sizeBytes: 1,
    downloadedAt: "2026-07-23T00:00:00Z",
    ...overrides,
  };
}

describe("basemap resolution", () => {
  it("online: catalog raster resolves to remote XYZ tiles with display cap", () => {
    const [r] = resolveMapSource(
      { kind: "basemap", basemapId: "six-topo", region: null },
      ctx(),
    );
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.sourceType).toBe("raster");
    expect(r.tiles![0]).toContain("maps.six.nsw.gov.au");
    expect(r.maxZoom).toBe(16);
    expect(r.origin).toBe("remote");
  });

  // Mutation: fall through to the raster branch, mount the saved file under the
  // remote source online, or one source per saved area offline.
  it("draws the NSW vector map remote online, and offline from one file", () => {
    const saved = (id: string, west: number) =>
      artifact({
        id,
        kind: "basemap-region",
        logicalKey: "nsw-base",
        format: "mbtiles",
        sourceType: "vector",
        bbox: [west, -34, west + 1, -33],
      });
    const artifacts = [saved("a", 150), saved("b", 151)];
    const resolve = (
      connectivity: "online" | "offline",
      path: string | null,
      ids: string[] = ["a", "b"],
    ) =>
      resolveMapSource(
        { kind: "basemap", basemapId: "nsw-base", region: null },
        ctx({ connectivity, artifacts, nswStore: { path, ids } }),
      );
    const online = resolve("online", "/files/merged.mbtiles");
    expect(online).toMatchObject([
      { status: "ok", sourceType: "hosted-vector", origin: "remote" },
    ]);
    expect(online[0]).not.toHaveProperty("tiles");
    expect(resolve("offline", "/files/merged.mbtiles")).toMatchObject([
      {
        status: "ok",
        sourceType: "hosted-vector",
        origin: "local",
        tiles: ["mbtiles:///files/merged.mbtiles"],
        savedBoxes: [
          [151, -34, 152, -33],
          [150, -34, 151, -33],
        ],
      },
    ]);
    expect(resolve("offline", null)).toMatchObject([
      { status: "unavailable", reason: "offline-not-downloaded" },
    ]);
    // A save the drawn file does not hold is not saved ground.
    expect(resolve("offline", "/maps/a.mbtiles", ["a"])[0]).toMatchObject({
      savedBoxes: [[150, -34, 151, -33]],
    });
    expect(resolve("offline", "/maps/a.mbtiles", [])).toMatchObject([
      { status: "unavailable" },
    ]);
  });

  // Mutation: ignore `nswFromSave` (a weak signal leaves saved ground blank),
  // or honour it with nothing saved.
  it("draws the NSW saves online where the view is inside them", () => {
    const resolve = (artifacts: MapArtifact[]) =>
      resolveMapSource(
        { kind: "basemap", basemapId: "nsw-base", region: null },
        ctx({
          artifacts,
          nswStore: { path: "/maps/a.mbtiles", ids: ["a1"] },
          nswFromSave: true,
        }),
      )[0];
    const saved = artifact({
      kind: "basemap-region",
      logicalKey: "nsw-base",
      format: "mbtiles",
      sourceType: "vector",
      bbox: [150, -34, 151, -33],
    });
    expect(resolve([saved])).toMatchObject({
      origin: "local",
      tiles: ["mbtiles:///maps/a.mbtiles"],
    });
    expect(resolve([])).toMatchObject({ origin: "remote" });
  });

  // Mutation: compare against nothing, or flag every basemap's save.
  it("an out of date NSW save is one made for another style", () => {
    const save = (logicalKey: string, styleVersion: string | null) =>
      outOfDateSave({ kind: "basemap-region", logicalKey, styleVersion });
    expect(save("nsw-base", NSW_STYLE.version)).toBe(false);
    expect(save("nsw-base", "older")).toBe(true);
    expect(save("six-topo", null)).toBe(false);
  });

  it("offline: OSM-family is online-only by policy", () => {
    const [r] = resolveMapSource(
      { kind: "basemap", basemapId: "osm-topo", region: null },
      ctx({ connectivity: "offline" }),
    );
    expect(r).toMatchObject({
      status: "unavailable",
      reason: "online-only-source",
    });
  });

  it("offline: offline-capable basemap without downloads is unavailable (no silent remote fallback)", () => {
    const [r] = resolveMapSource(
      { kind: "basemap", basemapId: "six-topo", region: null },
      ctx({ connectivity: "offline" }),
    );
    expect(r).toMatchObject({
      status: "unavailable",
      reason: "offline-not-downloaded",
    });
  });

  // Mutation: drop the `.reverse()`, and where two saves overlap the older one
  // draws on top. The registry lists the newest first.
  it("offline: lists saved regions oldest first, so the newest mounts on top", () => {
    const save = (id: string, path: string) =>
      artifact({
        id,
        kind: "basemap-region",
        logicalKey: "protomaps",
        archivePath: NSW_REGION.vector!.archivePath,
        path,
      });
    const newest = save("new", "/files/maps/new.pmtiles");
    const oldest = save("old", "/files/maps/old.pmtiles");
    const resolved = resolveMapSource(
      { kind: "basemap", basemapId: "protomaps", region: NSW_REGION },
      ctx({ connectivity: "offline", artifacts: [newest, oldest] }),
    );
    expect(resolved.map((r) => (r.status === "ok" ? r.url : null))).toEqual([
      "pmtiles://file:///files/maps/old.pmtiles",
      "pmtiles://file:///files/maps/new.pmtiles",
    ]);
  });

  // Mutation: read the archive from the catalogue entry (a fixed NSW path), and
  // the vector map in simulated New Zealand draws NSW's tiles; build the
  // URL differently over NSW, and every NSW map remounts on a new key.
  it("online: the vector basemap is read from the archive of the region shown", () => {
    const vector = (region: Region | null) =>
      resolveMapSource(
        { kind: "basemap", basemapId: "protomaps", region },
        ctx(),
      );
    const nsw = `pmtiles://${CDN}/master/basemap/protomaps-nsw.pmtiles`;
    expect(vector(NSW_REGION)).toEqual([
      {
        status: "ok",
        key: `basemap:protomaps:remote:${hashKey(nsw)}`,
        sourceType: "vector",
        url: nsw,
        attribution: "Base map © OpenStreetMap contributors (Protomaps build)",
        origin: "remote",
      },
    ]);
    expect(vector(SIM_NZ)).toMatchObject([
      {
        status: "ok",
        url: `pmtiles://${CDN}/${SIM_NZ.vector!.archivePath}`,
      },
    ]);
  });

  // Mutation: fall back to the first region's archive where the region shown
  // has none, and the map outside every region draws NSW's.
  it("the vector basemap is unavailable where the region shown has no archive of it", () => {
    for (const region of [null, { ...SIM_UTAH, vector: null }]) {
      for (const connectivity of ["online", "offline"] as const) {
        expect(
          resolveMapSource(
            { kind: "basemap", basemapId: "protomaps", region },
            ctx({ connectivity }),
          ),
        ).toEqual([
          {
            status: "unavailable",
            key: "basemap:protomaps",
            reason: "not-available-here",
          },
        ]);
      }
    }
  });

  // Mutation: drop the `archivePath` test, and the map over New Zealand draws a
  // clip of NSW's archive (which holds nothing there) beside its own; match a
  // clip with no archive, and one saved before clips kept theirs is drawn as
  // whichever region the map is over.
  it("offline: draws only the clips cut from the archive of the region shown", () => {
    const clip = (id: string, archivePath: string | null) =>
      artifact({
        id,
        kind: "basemap-region",
        logicalKey: "protomaps",
        path: `/files/maps/${id}.pmtiles`,
        archivePath,
      });
    const artifacts = [
      clip("nsw", NSW_REGION.vector!.archivePath),
      clip("nz", SIM_NZ.vector!.archivePath),
      clip("legacy", null),
    ];
    const drawn = (region: Region) =>
      resolveMapSource(
        { kind: "basemap", basemapId: "protomaps", region },
        ctx({ connectivity: "offline", artifacts }),
      ).map((r) => (r.status === "ok" ? r.url : r.reason));
    expect(drawn(NSW_REGION)).toEqual([
      "pmtiles://file:///files/maps/nsw.pmtiles",
    ]);
    expect(drawn(SIM_NZ)).toEqual(["pmtiles://file:///files/maps/nz.pmtiles"]);
    expect(drawn(SIM_UTAH)).toEqual(["offline-not-downloaded"]);
  });

  it("offline: resolves to ALL downloaded regions with bounds and zoom clamps", () => {
    const regions = [
      artifact({
        id: "r1",
        kind: "basemap-region",
        logicalKey: "six-topo",
        bbox: [150.1, -33.9, 150.5, -33.5],
        minzoom: 10,
        maxzoom: 16,
        path: "/files/maps/r1.pmtiles",
      }),
      artifact({
        id: "r2",
        kind: "basemap-region",
        logicalKey: "six-topo",
        bbox: [150.6, -33.9, 151.0, -33.5],
        minzoom: 10,
        maxzoom: 16,
        path: "/files/maps/r2.pmtiles",
      }),
    ];
    const resolved = resolveMapSource(
      { kind: "basemap", basemapId: "six-topo", region: null },
      ctx({ connectivity: "offline", artifacts: regions }),
    );
    expect(resolved).toHaveLength(2);
    for (const r of resolved) {
      expect(r.status).toBe("ok");
      if (r.status !== "ok") continue;
      expect(r.origin).toBe("local");
      expect(r.bounds).toBeDefined();
      expect(r.minZoom).toBe(10);
      expect(r.maxZoom).toBe(16);
      expect(r.url).toMatch(/^pmtiles:\/\/file:\/\//);
    }
  });

  describe("saved clips and the remote source", () => {
    const saved = (logicalKey: string, id = "c1") =>
      artifact({
        id,
        kind: "basemap-region",
        logicalKey,
        bbox: [1, 2, 3, 4],
        path: `/files/${id}.pmtiles`,
      });
    type BasemapRef = Omit<
      Extract<LogicalLayerRef, { kind: "basemap" }>,
      "kind"
    >;
    const resolve = (ref: BasemapRef, over: Partial<ResolveContext> = {}) =>
      resolveMapSource({ kind: "basemap", ...ref }, ctx(over));
    /** Origin, basemap and placement of each source, bottom to top. */
    const drawn = (ref: BasemapRef, over: Partial<ResolveContext> = {}) =>
      resolve(ref, over).map((r) =>
        r.status === "ok"
          ? `${r.origin}:${r.key.split(":")[1]}${r.placement ? `:${r.placement}` : ""}`
          : `unavailable:${r.reason}`,
      );

    // Mutation: put the clips under the remote (its coarse tiles, stretched
    // while the finer load, blur the saved ones), or return the remote alone.
    it("online, a picked basemap's clips sit over its remote, with no probe asked", () => {
      expect(
        drawn(
          { basemapId: "six-topo", region: null },
          { artifacts: [{ ...saved("six-topo"), maxzoom: 16 }] },
        ),
      ).toEqual(["remote:six-topo", "local:six-topo:above"]);
    });

    // Mutation: leave the limit off the clip over the remote (zoomed in on a
    // good signal, a stretched save hides the sharper map), cap one that
    // is as deep as the remote, or drop the source under the remote (a tile
    // that does not load is a hole).
    it("gives way to the remote past the detail it was saved at", () => {
      const at = (maxzoom: number) =>
        resolve(
          { basemapId: "six-topo", region: null },
          { artifacts: [{ ...saved("six-topo"), maxzoom }] },
        );
      const shallow = at(14);
      expect(shallow).toMatchObject([
        { origin: "local", placement: "below", layerMinZoom: 13.5 },
        { origin: "remote" },
        { origin: "local", placement: "above", layerMaxZoom: 13.5 },
      ]);
      expect(new Set(shallow.map((r) => r.key)).size).toBe(3);
      const full = at(16);
      expect(full).toHaveLength(2);
      expect(full[1]).not.toHaveProperty("layerMaxZoom");
    });

    // Mutation: ignore `vectorFromSave` (a weak signal leaves saved ground
    // without its detail), draw every clip (overlapping ones label twice), or
    // honour the id of a clip that is gone.
    it("draws our vector map online from the one save the view is inside", () => {
      const clip = (id: string) => ({
        ...saved("protomaps", id),
        sourceType: "vector" as const,
        archivePath: NSW_REGION.vector!.archivePath,
      });
      const ref = { basemapId: "protomaps", region: NSW_REGION } as const;
      const artifacts = [clip("a"), clip("b")];
      expect(resolve(ref, { artifacts, vectorFromSave: "b" })).toMatchObject([
        { origin: "local", url: "pmtiles://file:///files/b.pmtiles" },
      ]);
      expect(drawn(ref, { artifacts, vectorFromSave: "gone" })).toEqual([
        "remote:protomaps",
      ]);
    });

    // Mutation: take the clips from `basemapId` and not `clipsOf` (a down
    // pick's saved ground goes blank under its fallback), draw the fallback's
    // own clips, or sit the clips under the fallback (the pick's download then
    // loses to a different basemap); or let a shallow clip give way to it.
    it("down: the fallback's remote with the pick's clips over it", () => {
      const ref = {
        basemapId: "six-topo",
        region: null,
        clipsOf: "six-imagery",
      } as const;
      expect(
        drawn(ref, {
          artifacts: [
            { ...saved("six-imagery"), maxzoom: 12 },
            saved("six-topo", "c2"),
          ],
        }),
      ).toEqual(["remote:six-topo", "local:six-imagery:above"]);
    });

    it("down, with nothing saved: the fallback's remote alone", () => {
      expect(
        drawn({ basemapId: "six-topo", region: null, clipsOf: "six-imagery" }),
      ).toEqual(["remote:six-topo"]);
    });

    // Mutation: stack the vector basemap's clips (its labels draw twice), or
    // skip the clips over a vector fallback (a SIX outage then blanks saved ground).
    it("a vector fallback takes the pick's clips; a vector pick has none", () => {
      const vectorClip = artifact({
        kind: "basemap-region",
        logicalKey: "protomaps",
        archivePath: NSW_REGION.vector!.archivePath,
        bbox: [1, 2, 3, 4],
      });
      const over = { artifacts: [saved("six-imagery"), vectorClip] };
      expect(
        drawn(
          {
            basemapId: "protomaps",
            region: NSW_REGION,
            clipsOf: "six-imagery",
          },
          over,
        ),
      ).toEqual(["remote:protomaps", "local:six-imagery:above"]);
      expect(
        drawn({ basemapId: "protomaps", region: NSW_REGION }, over),
      ).toEqual(["remote:protomaps"]);
    });

    // Mutation: change the offline branch (the clips alone) to include the
    // remote, or leave an offline clip without its placement.
    it("offline: the clips alone, in the band they take online", () => {
      expect(
        drawn(
          { basemapId: "six-topo", region: null, clipsOf: "six-topo" },
          { connectivity: "offline", artifacts: [saved("six-topo")] },
        ),
      ).toEqual(["local:six-topo:above"]);
    });

    // Mutation: key a clip by the basemap shown, and a fallback flip remounts
    // the pick's clips; or order a step by anything but its connectivity
    // and fallback, and a flap leaves the clips on the wrong side.
    it("keeps the clips' keys, and their side, across connectivity flaps and a fallback flip", () => {
      const artifacts = [saved("six-imagery")];
      const pick = { basemapId: "six-imagery", region: null } as const;
      const fallback = {
        ...pick,
        basemapId: "six-topo",
        clipsOf: "six-imagery",
      } as const;
      const steps = [
        [pick, "online", ["remote:six-imagery", "local:six-imagery:above"]],
        [pick, "offline", ["local:six-imagery:above"]],
        [pick, "online", ["remote:six-imagery", "local:six-imagery:above"]],
        [fallback, "online", ["remote:six-topo", "local:six-imagery:above"]],
        [pick, "online", ["remote:six-imagery", "local:six-imagery:above"]],
      ] as const;
      const clipKeys = new Set<string>();
      for (const [ref, connectivity, order] of steps) {
        expect(drawn(ref, { connectivity, artifacts })).toEqual(order);
        for (const r of resolve(ref, { connectivity, artifacts }))
          if (r.status === "ok" && r.origin === "local") clipKeys.add(r.key);
      }
      expect(clipKeys.size).toBe(1);
    });
  });

  it("throws loudly on an unknown basemap id", () => {
    expect(() =>
      resolveMapSource(
        { kind: "basemap", basemapId: "bogus" as never, region: null },
        ctx(),
      ),
    ).toThrow(/Unknown basemap id/);
  });
});

describe("topo-overlay resolution (full coverage → local-first always)", () => {
  const ref = {
    kind: "topo-overlay" as const,
    jobId: "job1",
    layer: "hillshade" as never,
    format: "raster" as const,
    remoteUrl: "https://s3.example.com/job1/hillshade.pmtiles?sig=abc",
  };

  it("online without a download: remote presigned pmtiles URL", () => {
    const [r] = resolveMapSource(ref, ctx());
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.url).toBe(`pmtiles://${ref.remoteUrl}`);
    expect(r.origin).toBe("remote");
    expect(r.tileSize).toBe(256);
  });

  it("downloaded: local wins even while ONLINE (no connectivity-flap remounts)", () => {
    const [r] = resolveMapSource(
      ref,
      ctx({ artifacts: [artifact({ logicalKey: "job1/hillshade" })] }),
    );
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.origin).toBe("local");
    expect(r.url).toMatch(/^pmtiles:\/\/file:\/\//);
  });

  it("a rotated presigned URL produces a different key (remount)", () => {
    const [a] = resolveMapSource(ref, ctx());
    const [b] = resolveMapSource(
      { ...ref, remoteUrl: `${ref.remoteUrl}2` },
      ctx(),
    );
    expect(a.key).not.toBe(b.key);
  });

  it("online with an expired/absent remote URL: unavailable no-remote-url", () => {
    const [r] = resolveMapSource({ ...ref, remoteUrl: null }, ctx());
    expect(r).toMatchObject({ status: "unavailable", reason: "no-remote-url" });
  });

  it("offline without a download: unavailable", () => {
    const [r] = resolveMapSource(ref, ctx({ connectivity: "offline" }));
    expect(r).toMatchObject({
      status: "unavailable",
      reason: "offline-not-downloaded",
    });
  });

  it("mbtiles artifacts ride `tiles`, pmtiles ride `url`", () => {
    const [r] = resolveMapSource(
      ref,
      ctx({
        artifacts: [
          artifact({
            logicalKey: "job1/hillshade",
            format: "mbtiles",
            path: "/files/x.mbtiles",
          }),
        ],
      }),
    );
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.url).toBeUndefined();
    expect(r.tiles).toEqual(["mbtiles:///files/x.mbtiles"]);
  });
});

describe("imports (always local)", () => {
  it("resolves a geopdf import from the registry regardless of connectivity", () => {
    const [r] = resolveMapSource(
      { kind: "geopdf-import", importId: "imp1" },
      ctx({
        connectivity: "offline",
        artifacts: [
          artifact({
            kind: "geopdf-import",
            logicalKey: "imp1",
            format: "mbtiles",
            bbox: [150, -34, 151, -33],
          }),
        ],
      }),
    );
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.origin).toBe("local");
    expect(r.bounds).toEqual([150, -34, 151, -33]);
  });

  // Mutation: drop the `artifact.bbox[2] <= 180` test in `localArtifactSource`
  // and the box east of 180 goes to the tile source as its bounds; drop the
  // `artifact.bbox[0] >= -180` test and the box west of -180 does.
  it.each([
    ["east of 180", [179.95, -17.1, 180.05, -17]],
    ["west of -180", [-180.05, -17.1, -179.95, -17]],
  ])("leaves `bounds` off a sheet across the 180° line, %s", (_name, bbox) => {
    const [r] = resolveMapSource(
      { kind: "geopdf-import", importId: "imp1" },
      ctx({
        connectivity: "offline",
        artifacts: [
          artifact({
            kind: "geopdf-import",
            logicalKey: "imp1",
            format: "mbtiles",
            bbox: bbox as [number, number, number, number],
          }),
        ],
      }),
    );
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.bounds).toBeUndefined();
  });

  it("missing import registry row: unavailable", () => {
    const [r] = resolveMapSource(
      { kind: "vector-import", importId: "nope" },
      ctx(),
    );
    expect(r.status).toBe("unavailable");
  });
});

describe("hashKey", () => {
  it("is deterministic and distinguishes different URLs", () => {
    expect(hashKey("abc")).toBe(hashKey("abc"));
    expect(hashKey("abc")).not.toBe(hashKey("abd"));
  });
});

describe("basemapsCoveringViewport", () => {
  const CANDIDATES: BasemapId[] = [
    "protomaps",
    "six-topo",
    "nsw-base",
    "six-imagery",
  ];
  // Two saved regions over roughly the same ground, one basemap each: a big
  // six-topo area with a smaller protomaps clip inside it.
  const saved = [
    artifact({
      id: "r1",
      kind: "basemap-region",
      logicalKey: "six-topo",
      bbox: [150, -34, 151, -33],
    }),
    artifact({
      id: "r2",
      kind: "basemap-region",
      logicalKey: "protomaps",
      archivePath: NSW_REGION.vector!.archivePath,
      bbox: [150.4, -33.6, 150.6, -33.4],
    }),
  ];
  const view = (west: number, south: number, east: number, north: number) => ({
    west,
    south,
    east,
    north,
  });

  it("names every basemap with saved tiles on screen", () => {
    expect(
      basemapsCoveringViewport(
        saved,
        view(150.45, -33.55, 150.55, -33.45),
        CANDIDATES,
        NSW_REGION,
      ),
    ).toEqual(["protomaps", "six-topo"]);
  });

  it("drops a basemap whose region is off screen", () => {
    // Inside the six-topo region, well clear of the protomaps clip: an
    // unconstrained region check would wrongly report the vector basemap as
    // available over ground it has nothing for.
    expect(
      basemapsCoveringViewport(
        saved,
        view(150.05, -33.95, 150.15, -33.85),
        CANDIDATES,
        NSW_REGION,
      ),
    ).toEqual(["six-topo"]);
  });

  it("is empty when the viewport is nowhere near anything saved", () => {
    expect(
      basemapsCoveringViewport(
        saved,
        view(145, -31, 146, -30),
        CANDIDATES,
        NSW_REGION,
      ),
    ).toEqual([]);
  });

  it("counts a viewport that only clips a region's corner", () => {
    // Overlap, not containment: there IS saved map on screen, and telling the
    // user to switch away from it would be wrong.
    expect(
      basemapsCoveringViewport(
        saved,
        view(150.9, -33.1, 151.5, -32.5),
        CANDIDATES,
        NSW_REGION,
      ),
    ).toEqual(["six-topo"]);
  });

  it("ignores artifacts that are not basemap regions", () => {
    const overlay = [
      artifact({
        kind: "topo-overlay",
        logicalKey: "six-topo",
        bbox: [150, -34, 151, -33],
      }),
    ];
    expect(
      basemapsCoveringViewport(
        overlay,
        view(150.4, -33.6, 150.6, -33.4),
        CANDIDATES,
        NSW_REGION,
      ),
    ).toEqual([]);
  });

  // Mutation: count a vector clip by its `logicalKey` alone (`holdsBasemap`),
  // and a clip with no archive, or one cut from another region's, reads as
  // saved map on screen: offline the map is blank and the "No saved map here"
  // notice stays silent; also read no region, and no vector clip counts.
  it("counts a vector clip only where it was cut from the archive of the region shown", () => {
    const clip = (id: string, archivePath: string | null) =>
      artifact({
        id,
        kind: "basemap-region",
        logicalKey: "protomaps",
        archivePath,
        bbox: [150.4, -33.6, 150.6, -33.4],
      });
    const here = view(150.45, -33.55, 150.55, -33.45);
    const covering = (clips: MapArtifact[], region: Region | null) =>
      basemapsCoveringViewport(clips, here, ["protomaps"], region);
    expect(
      covering([clip("a", NSW_REGION.vector!.archivePath)], NSW_REGION),
    ).toEqual(["protomaps"]);
    expect(covering([clip("none", null)], NSW_REGION)).toEqual([]);
    expect(
      covering([clip("nz", SIM_NZ.vector!.archivePath)], NSW_REGION),
    ).toEqual([]);
    expect(covering([clip("a", NSW_REGION.vector!.archivePath)], null)).toEqual(
      [],
    );
  });
});

describe("holdsBasemap", () => {
  const file = (over: Partial<MapArtifact>) => ({
    kind: "basemap-region" as const,
    logicalKey: "protomaps",
    archivePath: null as string | null,
    ...over,
  });

  // Mutation: drop the `kind` test, and a topo overlay filed under a basemap's
  // key counts; drop the `logicalKey` test, and every saved map holds every
  // basemap.
  it("holds a raster basemap by its key, whatever the region", () => {
    expect(
      holdsBasemap(file({ logicalKey: "six-topo" }), "six-topo", null),
    ).toBe(true);
    expect(
      holdsBasemap(file({ logicalKey: "six-topo" }), "six-imagery", null),
    ).toBe(false);
    expect(
      holdsBasemap(
        file({ kind: "topo-overlay" as never, logicalKey: "six-topo" }),
        "six-topo",
        null,
      ),
    ).toBe(false);
  });

  // Mutation: return true for any "protomaps" file, and the coverage row, the
  // offline notice and the resolver count a clip no map draws.
  it("holds the vector map only by a clip of the archive of the region", () => {
    const nsw = NSW_REGION.vector!.archivePath;
    expect(
      holdsBasemap(file({ archivePath: nsw }), "protomaps", NSW_REGION),
    ).toBe(true);
    expect(holdsBasemap(file({ archivePath: nsw }), "protomaps", SIM_NZ)).toBe(
      false,
    );
    expect(holdsBasemap(file({}), "protomaps", NSW_REGION)).toBe(false);
    expect(holdsBasemap(file({ archivePath: nsw }), "protomaps", null)).toBe(
      false,
    );
  });
});

describe("saved regions across the date line", () => {
  const view = (west: number, east: number): Viewport => ({
    west,
    south: -17.6,
    east,
    north: -17.4,
  });
  // Made-up ground: a region saved from a map panned past the line, its east
  // edge above 180.
  const saved = [
    artifact({
      id: "across",
      kind: "basemap-region",
      logicalKey: "six-topo",
      bbox: [178, -19, 182, -16],
    }),
  ];

  // Mutation: compare `west <= viewport.east && east >= viewport.west` in
  // `bboxOnScreen` (no `lonOverlap`), and the view at -179.9 to -179.5, which is
  // ground the region holds, reads as off it.
  it.each([
    ["east of the line", 179.2, 179.6, ["six-topo"]],
    ["west of the line", -179.9, -179.5, ["six-topo"]],
    ["panned a turn over", 539.2, 539.6, ["six-topo"]],
    ["panned a turn under", -540.9, -540.4, ["six-topo"]],
    ["across the line", 179.8, 180.2, ["six-topo"]],
    ["clear of it", 175, 176, []],
    ["clear of it, west of the line", -176, -175, []],
  ])(
    "names the basemaps with saved tiles on a view %s",
    (_n, w, e, expected) => {
      expect(
        basemapsCoveringViewport(saved, view(w, e), ["six-topo"], null),
      ).toEqual(expected);
    },
  );

  // Mutation: in `lonOverlap` (placeGeo.ts) test `width > 0` in place of
  // `width >= 0`, and a view whose edge only touches the box, east or west of
  // the line, reads as off it.
  it("counts a view that only touches the region's edge", () => {
    expect(
      basemapsCoveringViewport(saved, view(182, 183), ["six-topo"], null),
    ).toEqual(["six-topo"]);
    expect(
      basemapsCoveringViewport(saved, view(-178, -177), ["six-topo"], null),
    ).toEqual(["six-topo"]);
  });

  // Mutation: in `lonOverlap` (placeGeo.ts) measure the other range from `west`
  // by shifts (`shift = wrapTurn(otherWest - west) - 360`, up by 360 while
  // `shift <= span`), and a box whose edge is the view's edge to the last bit
  // (150.3, 151.7) reads as off screen.
  it("counts a view whose edge is a saved box's edge, for non-integer edges", () => {
    const box = artifact({
      id: "edge",
      kind: "basemap-region",
      logicalKey: "six-topo",
      bbox: [150.3, -34, 151.7, -33],
    });
    const at = (west: number, east: number): Viewport => ({
      west,
      south: -33.6,
      east,
      north: -33.4,
    });
    for (const [west, east] of [
      [151.7, 152.9],
      [149.1, 150.3],
      [0.1 + 150.2, 151.7],
    ])
      expect(
        basemapsCoveringViewport([box], at(west!, east!), ["six-topo"], null),
      ).toEqual(["six-topo"]);
  });

  const clip = (id: string, bbox: MapArtifact["bbox"]): MapArtifact =>
    artifact({
      id,
      kind: "slope-region",
      logicalKey: "nsw-5m-slope",
      sourceType: "raster-dem",
      path: `/maps/${id}.pmtiles`,
      bbox,
    });
  const drawn = (clips: MapArtifact[], viewport: Viewport | null) =>
    resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION, viewport },
      ctx({ connectivity: "offline", artifacts: clips }),
    ).flatMap((r) => (r.status === "ok" && r.url ? [r.url] : []));

  // Mutation: in `mainRegion`, take `onScreen`'s width from
  // `Math.min(east, viewport.east) - Math.max(west, viewport.west)` (no
  // `lonOverlap`), and a view panned a turn over draws the tall clip, which is
  // nearer its middle but covers less of it, in place of the one covering most.
  it("draws the clip covering most of a view over the line, in whatever world copy the view is", () => {
    const clips = [
      clip("tall", [-179.695, -30, -179.685, -5]),
      clip("wide", [-179.8, -17.8, -179.7, -17.2]),
    ];
    for (const turn of [0, 360, -360])
      expect(drawn(clips, view(-179.72 + turn, -179.66 + turn))).toEqual([
        "pmtiles://file:///maps/wide.pmtiles",
      ]);
  });

  // Mutation: in `mainRegion`'s `away`, measure the gap as `lng - east` and
  // `west - lng` again (no `wrapLon`), and a view off both clips draws the one
  // that is 1.9 degrees away across no line over the one 1.1 away across it.
  it("draws the clip nearest the view across the line when none is on screen", () => {
    const clips = [
      clip("near", [178, -17.8, 179, -17.2]),
      clip("far", [-178, -17.8, -177, -17.2]),
    ];
    expect(drawn(clips, view(-179.95, -179.85))).toEqual([
      "pmtiles://file:///maps/near.pmtiles",
    ]);
    expect(drawn([...clips].reverse(), view(-179.95, -179.85))).toEqual([
      "pmtiles://file:///maps/near.pmtiles",
    ]);
  });

  // Mutation: in `mainRegion`, take a clip's `size` from `bbox[2] - bbox[0]`
  // again, and a clip saved with its box wrapped (west above east) is the
  // smallest, so the small clip wins.
  it("draws the wider clip when nothing is on screen, a box across the line included", () => {
    const clips = [
      clip("small", [150, -17.8, 151, -17.2]),
      clip("wide", [178, -17.8, -178, -17.2]),
    ];
    expect(drawn(clips, null)).toEqual(["pmtiles://file:///maps/wide.pmtiles"]);
    expect(drawn([...clips].reverse(), null)).toEqual([
      "pmtiles://file:///maps/wide.pmtiles",
    ]);
  });
});

describe("statewide contours", () => {
  it("online: the CDN's archive", () => {
    const [r] = resolveMapSource(
      { kind: "terrain", layer: "contours", region: NSW_REGION },
      ctx(),
    );
    expect(r).toMatchObject({
      status: "ok",
      sourceType: "vector",
      url: `pmtiles://${CDN}/master/contours/nsw-10m.pmtiles`,
    });
  });

  // Mutation: match saved clips by `basemap-region` and the vector basemap's
  // own clip is drawn as contours (and the reverse in snapRegion.ts).
  it("offline: only the contour clips saved, never a basemap's", () => {
    const saved = [
      artifact({
        id: "c",
        kind: "contours-region",
        logicalKey: "nsw-contours",
        sourceType: "vector",
      }),
      artifact({ id: "b", kind: "basemap-region", logicalKey: "protomaps" }),
    ];
    const resolved = resolveMapSource(
      { kind: "terrain", layer: "contours", region: NSW_REGION },
      ctx({ connectivity: "offline", artifacts: saved }),
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ status: "ok", origin: "local" });
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: NSW_REGION },
        ctx({ connectivity: "offline" }),
      ),
    ).toMatchObject([{ status: "unavailable" }]);
  });
});

describe("statewide slope and hillshade", () => {
  // Mutation: resolve either as `raster`, and MapLibre draws the terrarium
  // PNGs as coloured noise instead of a slope or a shade.
  it("online: the CDN's DEM archives, as DEMs", () => {
    const [slope] = resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION },
      ctx(),
    );
    expect(slope).toMatchObject({
      status: "ok",
      sourceType: "raster-dem",
      url: `pmtiles://${CDN}/master/dem/nsw-5m-slope.pmtiles`,
      attribution: expect.stringMatching(/^Slope: derived from the NSW 5 m/),
    });
    const [shade] = resolveMapSource(
      { kind: "terrain", layer: "hillshade", region: NSW_REGION },
      ctx(),
    );
    expect(shade).toMatchObject({
      status: "ok",
      sourceType: "raster-dem",
      url: `pmtiles://${CDN}/master/dem/nsw-5m.pmtiles`,
      attribution: expect.stringMatching(/^Hillshade: derived/),
    });
  });

  // Mutation: match the slope by `dem-region`, and offline the saved
  // heights are coloured as if they were degrees.
  it("offline: the slope from its own clips, the shade from the saved heights", () => {
    const saved = [
      artifact({
        id: "c",
        kind: "contours-region",
        logicalKey: "nsw-contours",
        sourceType: "vector",
      }),
      artifact({ id: "w", kind: "dem-region", logicalKey: "terrarium" }),
      artifact({
        id: "d",
        kind: "dem-region",
        logicalKey: "nsw-5m",
        sourceType: "raster",
        minzoom: 8,
        maxzoom: 15,
      }),
      artifact({
        id: "s",
        kind: "slope-region",
        logicalKey: "nsw-5m-slope",
        sourceType: "raster-dem",
      }),
    ];
    const offline = ctx({ connectivity: "offline", artifacts: saved });
    const slope = resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION },
      offline,
    );
    expect(slope).toHaveLength(1);
    expect(slope[0]).toMatchObject({
      status: "ok",
      origin: "local",
      sourceType: "raster-dem",
    });
    // Mutation: drop the logicalKey and the worldwide tiles (an MBTiles) are
    // drawn too; keep the registered `raster` and MapLibre draws noise.
    const shade = resolveMapSource(
      { kind: "terrain", layer: "hillshade", region: NSW_REGION },
      offline,
    );
    expect(shade).toHaveLength(1);
    expect(shade[0]).toMatchObject({
      status: "ok",
      origin: "local",
      sourceType: "raster-dem",
      minZoom: 8,
      maxZoom: 15,
    });
  });
  // Mutation: let a clip saved at z15 alone count (drop the `minzoom` test in
  // `holdsHillshade`), and the sheet enables a switch that draws nothing below
  // z15, and an old clip with a bigger bbox beats the new one.
  it("holdsHillshade: only the nsw-5m clip that reaches z8", () => {
    const clip = {
      kind: "dem-region",
      logicalKey: "nsw-5m",
      minzoom: 8,
    } as const;
    expect(holdsHillshade(clip)).toBe(true);
    expect(holdsHillshade({ ...clip, minzoom: 15 })).toBe(false);
    expect(holdsHillshade({ ...clip, minzoom: null })).toBe(false);
    expect(holdsHillshade({ ...clip, logicalKey: "terrarium" })).toBe(false);
    expect(holdsHillshade({ ...clip, kind: "slope-region" })).toBe(false);
  });
  // Mutation: leave `WORLD` out of the default `regions` of `holdsHillshade`
  // or of `drawsTerrain`, and a saved world clip enables no Hillshade switch
  // and the saved-edge shade washes ground the world clip holds.
  it("holdsHillshade and drawsTerrain: the world's clip, where the world declares an archive", async () => {
    const flag = globalThis as { LOGJAM_SIM_REGIONS?: unknown };
    const clip = {
      kind: "dem-region",
      logicalKey: "terrarium",
      minzoom: 8,
    } as const;
    expect(holdsHillshade(clip)).toBe(false);
    expect(drawsTerrain(clip)).toBe(false);
    vi.resetModules();
    flag.LOGJAM_SIM_REGIONS = true;
    try {
      const on = await import("./sourceResolver");
      expect(on.holdsHillshade(clip)).toBe(true);
      expect(on.holdsHillshade({ ...clip, minzoom: 15 })).toBe(false);
      expect(on.drawsTerrain(clip)).toBe(true);
    } finally {
      delete flag.LOGJAM_SIM_REGIONS;
      vi.resetModules();
    }
  });
  // Mutation: resolve Land with no `mainRegion`, and two saved areas that
  // share a low-zoom tile paint its translucent tint twice, with a seam.
  it("draws one land clip offline, and the archive online", () => {
    const at = (id: string, west: number): MapArtifact =>
      artifact({
        id,
        kind: "land-region",
        logicalKey: "nsw-land",
        sourceType: "vector",
        path: `/maps/${id}.pmtiles`,
        bbox: [west, -33.8, west + 0.1, -33.7],
      });
    const offline = ctx({
      connectivity: "offline",
      artifacts: [at("katoomba", 150.3), at("blackheath", 150.25)],
    });
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "land", region: NSW_REGION },
        offline,
      ),
    ).toHaveLength(1);
    const [online] = resolveMapSource(
      { kind: "terrain", layer: "land", region: NSW_REGION },
      ctx({}),
    );
    expect(online).toMatchObject({ status: "ok", sourceType: "vector" });
    expect(online!.status === "ok" && online!.url).toContain(
      "master/land/nsw-tenure.pmtiles",
    );
  });

  // Mutation: resolve Fire with no `mainRegion`, and two saved areas that
  // share a low-zoom tile paint its translucent tint twice, with a seam.
  it("draws one fire clip offline, and the archive online", () => {
    const at = (id: string, west: number): MapArtifact =>
      artifact({
        id,
        kind: "fire-region",
        logicalKey: "nsw-fire",
        sourceType: "vector",
        path: `/maps/${id}.pmtiles`,
        bbox: [west, -33.8, west + 0.1, -33.7],
      });
    const offline = ctx({
      connectivity: "offline",
      artifacts: [at("katoomba", 150.3), at("blackheath", 150.25)],
    });
    const drawn = resolveMapSource(
      { kind: "terrain", layer: "fire", region: NSW_REGION },
      offline,
    );
    expect(drawn).toHaveLength(1);
    const [online] = resolveMapSource(
      { kind: "terrain", layer: "fire", region: NSW_REGION },
      ctx({}),
    );
    expect(online).toMatchObject({ status: "ok", sourceType: "vector" });
    // Mutation: credit the source with anything but NSW_REGION.terrain.fire's own line, and
    // the map's credits drop a CC BY term of the data, online or off.
    for (const source of [online, drawn[0]])
      expect(source).toMatchObject({
        attribution: NSW_REGION.terrain.fire.credit,
      });
    expect(online!.status === "ok" && online!.url).toContain(
      "master/fire/nsw-fire-history.pmtiles",
    );
  });

  // Mutation: resolve Coverage with no `mainRegion`, and two saved areas that
  // share a low-zoom tile hatch it twice, with a seam.
  it("draws one coverage clip offline, and the archive online", () => {
    const at = (id: string, west: number): MapArtifact =>
      artifact({
        id,
        kind: "coverage-region",
        logicalKey: "nsw-coverage",
        sourceType: "vector",
        path: `/maps/${id}.pmtiles`,
        bbox: [west, -33.8, west + 0.1, -33.7],
      });
    const offline = ctx({
      connectivity: "offline",
      artifacts: [at("katoomba", 150.3), at("blackheath", 150.25)],
    });
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "coverage", region: NSW_REGION },
        offline,
      ),
    ).toHaveLength(1);
    const [online] = resolveMapSource(
      { kind: "terrain", layer: "coverage", region: NSW_REGION },
      ctx({}),
    );
    expect(online).toMatchObject({ status: "ok", sourceType: "vector" });
    expect(online!.status === "ok" && online!.url).toContain(
      "master/coverage/nsw-coverage.pmtiles",
    );
  });

  // Mutation: drop the `logicalKey` test, and a sharpened area's contour or
  // slope clip (filed as the same kind) enables the statewide switch.
  it("holdsContours and holdsSlope: the statewide clip, not an area's", () => {
    expect(
      holdsContours({ kind: "contours-region", logicalKey: "nsw-contours" }),
    ).toBe(true);
    expect(
      holdsContours({ kind: "contours-region", logicalKey: "area-1" }),
    ).toBe(false);
    expect(
      holdsContours({ kind: "slope-region", logicalKey: "nsw-contours" }),
    ).toBe(false);
    expect(
      holdsSlope({ kind: "slope-region", logicalKey: "nsw-5m-slope" }),
    ).toBe(true);
    expect(holdsSlope({ kind: "slope-region", logicalKey: "area-1" })).toBe(
      false,
    );
  });
  it("offline: a clip saved at z15 alone gives no shade, and never beats a z8-15 one", () => {
    const old = artifact({
      id: "old",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      bbox: [150, -34, 151, -33],
      minzoom: 15,
      maxzoom: 15,
    });
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        ctx({ connectivity: "offline", artifacts: [old] }),
      ),
    ).toMatchObject([{ status: "unavailable" }]);
    const fresh = artifact({
      id: "fresh",
      kind: "dem-region",
      logicalKey: "nsw-5m",
      bbox: [150.2, -33.8, 150.3, -33.7],
      minzoom: 8,
      maxzoom: 15,
    });
    const shade = resolveMapSource(
      { kind: "terrain", layer: "hillshade", region: NSW_REGION },
      ctx({ connectivity: "offline", artifacts: [old, fresh] }),
    );
    expect(shade).toHaveLength(1);
    expect(shade[0]).toMatchObject({ status: "ok", minZoom: 8 });
  });
  it("offline: no saved heights, no shade", () => {
    const only = artifact({ kind: "dem-region", logicalKey: "terrarium" });
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        ctx({ connectivity: "offline", artifacts: [only] }),
      ),
    ).toMatchObject([{ status: "unavailable" }]);
  });
  // Mutation: draw every slope clip, as the contours do, and where two saved
  // areas share a tile its bands are painted twice, darker.
  it("draws one slope clip offline, of those on screen the one covering most", () => {
    const at = (id: string, west: number): MapArtifact =>
      artifact({
        id,
        kind: "slope-region",
        logicalKey: "nsw-5m-slope",
        sourceType: "raster-dem",
        path: `/maps/${id}.pmtiles`,
        bbox: [west, -33.8, west + 0.1, -33.7],
      });
    const offline = ctx({
      connectivity: "offline",
      artifacts: [at("katoomba", 150.3), at("blackheath", 150.25)],
    });
    const drawn = (viewport: Viewport | null) =>
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION, viewport },
        offline,
      ).flatMap((r) => (r.status === "ok" && r.url ? [r.url] : []));
    const screen = (lng: number): Viewport => ({
      west: lng - 0.02,
      south: -33.77,
      east: lng + 0.02,
      north: -33.73,
    });
    expect(drawn(screen(150.36))).toEqual([
      "pmtiles://file:///maps/katoomba.pmtiles",
    ]);
    expect(drawn(screen(150.1))).toEqual([
      "pmtiles://file:///maps/blackheath.pmtiles",
    ]);
    expect(drawn(null)).toEqual(["pmtiles://file:///maps/katoomba.pmtiles"]);
  });
  // Mutation: drop the size tie-break, and the newest area (the registry's
  // first) wins every tie: the canyon's clip, whose bounds crop the slope.
  it("draws the wider clip where a saved area sits inside another", () => {
    const clip = (id: string, bbox: MapArtifact["bbox"]): MapArtifact =>
      artifact({
        id,
        kind: "slope-region",
        logicalKey: "nsw-5m-slope",
        sourceType: "raster-dem",
        path: `/maps/${id}.pmtiles`,
        bbox,
      });
    const offline = ctx({
      connectivity: "offline",
      artifacts: [
        clip("canyon", [150.3, -33.75, 150.32, -33.73]),
        clip("valley", [150.2, -33.9, 150.5, -33.6]),
      ],
    });
    const screen: Viewport = {
      west: 150.3,
      south: -33.75,
      east: 150.32,
      north: -33.73,
    };
    for (const viewport of [screen, null])
      expect(
        resolveMapSource(
          { kind: "terrain", layer: "slope", region: NSW_REGION, viewport },
          offline,
        ).flatMap((r) => (r.status === "ok" && r.url ? [r.url] : [])),
      ).toEqual(["pmtiles://file:///maps/valley.pmtiles"]);
  });
  // Mutation: drop `onScreen` from the sort, and the small clip nearer the
  // middle wins, cutting the shading off across most of the screen.
  it("draws the clip covering most of the screen", () => {
    const clip = (id: string, west: number, east: number): MapArtifact =>
      artifact({
        id,
        kind: "slope-region",
        logicalKey: "nsw-5m-slope",
        sourceType: "raster-dem",
        path: `/maps/${id}.pmtiles`,
        bbox: [west, -33.8, east, -33.7],
      });
    const viewport: Viewport = {
      west: 150.28,
      south: -33.76,
      east: 150.34,
      north: -33.74,
    };
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION, viewport },
        ctx({
          connectivity: "offline",
          artifacts: [
            clip("small", 150.305, 150.315),
            clip("wide", 150.2, 150.3),
          ],
        }),
      ).flatMap((r) => (r.status === "ok" && r.url ? [r.url] : [])),
    ).toEqual(["pmtiles://file:///maps/wide.pmtiles"]);
  });
});

describe("routes the Terrain group", () => {
  // A made-up area, and the same one after the list signed new URLs.
  const area = (signature: string, contours = true): SharpenedOverlay => ({
    id: "area-1",
    zmax: 17,
    tiles15: [100, 200, 103, 203],
    coverage: [150.3, -33.8, 150.4, -33.7],
    contours,
    credit: "Made-up area credit",
    createdAt: "2026-10-01T00:00:00Z",
    heightsUrl: `https://bucket.example/h.pmtiles?X-Amz-Signature=${signature}`,
    slopeUrl: `https://bucket.example/s.pmtiles?X-Amz-Signature=${signature}`,
    contoursUrl: contours
      ? `https://bucket.example/c.pmtiles?X-Amz-Signature=${signature}`
      : null,
  });
  const ok = (sources: ReturnType<typeof resolveMapSource>) =>
    sources.flatMap((s) => (s.status === "ok" ? [s] : []));

  // Red if statewide isn't stopped at z15, or a DEM TileJSON loses its
  // terrarium encoding.
  it("stops statewide slope at z15 and reads each rectangle from one archive", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        ctx({ sharpenedAreas: [area("a")] }),
      ),
    );
    const [statewide, ...routed] = sources;
    expect(statewide.url).toBe(
      `pmtiles://${CDN}/master/dem/nsw-5m-slope.pmtiles`,
    );
    expect(statewide.layerMaxZoom).toBe(15);
    const own = routed.filter((r) => r.attribution === "Made-up area credit");
    expect(own).toHaveLength(1);
    expect(own[0].tileJson).toMatchObject({
      tiles: ["pmtiles://https://sharpened-area.invalid/area-1/slope.pmtiles"],
      minzoom: 15,
      maxzoom: 17,
      encoding: "terrarium",
    });
    for (const r of routed) {
      expect(r.layerMinZoom).toBe(15);
      if (r !== own[0])
        expect(r.tileJson).toMatchObject({
          tiles: [statewide.url],
          maxzoom: 15,
        });
    }
  });

  // Mutation: take the statewide rectangle's maxzoom as 15 in `routeTerrain`
  // in place of the region's archive's, and a map over a region whose archive
  // holds z17 stops drawing it at z15 beside an area.
  it("reads the region's own archive to its top zoom beside an area", () => {
    const { x, y } = lonLatToTile(169.23, -44.07, 15);
    const nzArea: SharpenedOverlay = {
      ...area("a"),
      zmax: 16,
      tiles15: [x, y, x, y],
      coverage: [169.22, -44.08, 169.24, -44.06],
    };
    const [statewide, ...routed] = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: SIM_NZ },
        ctx({ sharpenedAreas: [nzArea] }),
      ),
    );
    expect(statewide.layerMaxZoom).toBe(15);
    const beside = routed.filter(
      (r) => r.attribution !== "Made-up area credit",
    );
    expect(beside.length).toBeGreaterThan(0);
    for (const r of beside)
      expect(r.tileJson).toMatchObject({
        maxzoom: SIM_NZ.terrain.slope!.maxzoom,
      });
    expect(SIM_NZ.terrain.slope!.maxzoom).toBe(17);
  });

  // Red if the hillshade reads the slope archive.
  it("shades the hillshade from the area's heights", () => {
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        ctx({ sharpenedAreas: [area("a")] }),
      ),
    );
    expect(JSON.stringify(routed)).toContain("area-1/heights.pmtiles");
  });

  // Red if an area's contours are read past z14.
  it("routes contours from z14, to the area's z14 archive", () => {
    const [statewide, ...routed] = ok(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: NSW_REGION },
        ctx({ sharpenedAreas: [area("a")] }),
      ),
    );
    expect(statewide.layerMaxZoom).toBe(14);
    const own = routed.find((r) => r.attribution === "Made-up area credit");
    expect(own?.tileJson).toMatchObject({ minzoom: 14, maxzoom: 14 });
    expect(own?.tileJson?.encoding).toBeUndefined();
  });

  // Red if an area without contours takes a contour rectangle.
  it("leaves the statewide contours where an area has none", () => {
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: NSW_REGION },
        ctx({ sharpenedAreas: [area("a", false)] }),
      ),
    );
    expect(routed.some((r) => r.attribution === "Made-up area credit")).toBe(
      false,
    );
  });

  // Red if a source reads the presigned URL instead of the fixed address.
  it("puts no presigned URL in a source, so new URLs remount nothing", () => {
    const before = resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION },
      ctx({ sharpenedAreas: [area("a")] }),
    );
    const after = resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION },
      ctx({ sharpenedAreas: [area("b")] }),
    );
    expect(JSON.stringify(before)).not.toContain("X-Amz");
    expect(after.map((s) => s.key)).toEqual(before.map((s) => s.key));
  });

  // Red if saved clips are routed offline.
  it("draws statewide alone with no area, and offline", () => {
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        ctx(),
      ),
    ).toEqual(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        ctx({ sharpenedAreas: [] }),
      ),
    );
    const [only] = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        ctx(),
      ),
    );
    expect(only.layerMaxZoom).toBeUndefined();
    // Offline, a saved clip: the area's archive can't be reached.
    const saved = {
      connectivity: "offline" as const,
      artifacts: [
        artifact({
          kind: "slope-region",
          logicalKey: "nsw-5m-slope",
          sourceType: "raster-dem",
          bbox: [150, -34, 151, -33],
        }),
      ],
    };
    const offline = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        ctx({ ...saved, sharpenedAreas: [area("a")] }),
      ),
    );
    expect(offline).toHaveLength(1);
    expect(offline).toEqual(
      ok(
        resolveMapSource(
          { kind: "terrain", layer: "slope", region: NSW_REGION },
          ctx(saved),
        ),
      ),
    );
  });
});

describe("puts the world tier round a region", () => {
  const tileLon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
  const tileLat = (y: number, z: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
  // MapLibre's rule for one source: the layer's zooms, the tiles of the
  // source's own zoom that touch its bounds, drawn whole (so a deeper tile is
  // drawn when its ancestor at the source's top zoom touches them).
  const drawsTile = (
    s: ResolvedTileSource,
    z: number,
    x: number,
    y: number,
  ): boolean => {
    if (s.status !== "ok" || !s.tileJson) return false;
    if (s.layerMinZoom !== undefined && z < s.layerMinZoom) return false;
    if (s.layerMaxZoom !== undefined && z >= s.layerMaxZoom) return false;
    const { minzoom, maxzoom, bounds } = s.tileJson;
    if (z < minzoom) return false;
    const tz = Math.min(z, maxzoom);
    const [ax, ay] = [x >> (z - tz), y >> (z - tz)];
    const [w, so, e, n] = bounds!;
    return (
      tileLon(ax, tz) < e &&
      tileLon(ax + 1, tz) > w &&
      tileLat(ay + 1, tz) < n &&
      tileLat(ay, tz) > so
    );
  };
  const archiveOf = (s: ResolvedTileSource) =>
    s.status === "ok" ? s.tileJson!.tiles![0] : "";
  const MAKARORA = [169.25, -44.05] as const;
  const REGION = `pmtiles://${CDN}/master/dem/simnz-heights.pmtiles`;
  const WORLD_ARCHIVE = `pmtiles://${CDN}/master/dem/simworld-heights.pmtiles`;
  const WORLD_SLOPE = `pmtiles://${CDN}/master/dem/simworld-slope.pmtiles`;
  const ok = (sources: ReturnType<typeof resolveMapSource>) =>
    sources.flatMap((s) => (s.status === "ok" ? [s] : []));
  // What the map draws once every TileJSON is written: `writeTileJsons` drops
  // the plain-archive fallback then.
  const drawn = (
    layer: "hillshade" | "slope",
    over: Partial<ResolveContext> = {},
  ) =>
    ok(
      resolveMapSource(
        { kind: "terrain", layer, region: SIM_NZ },
        ctx({ world: WORLD_WITH_SLOPE, ...over }),
      ),
    ).filter((s) => !s.fallbackOnly);
  // A lattice across Makarora's ring and the ground round it, whose edges
  // tiles of every zoom cross, and a few tiles of the northern island and the
  // sea between them.
  const SAMPLE = Array.from({ length: 33 }, (_, i) => 169.08 + i * 0.01)
    .flatMap((lon) =>
      Array.from({ length: 16 }, (_, j) => -44.14 + j * 0.01).map((lat) => [
        lon,
        lat,
      ]),
    )
    .concat([
      [172.5, -40.5],
      [175.6, -37.1],
      [175.7, -37.2],
      [175.5, -37.0],
    ]);
  const keysUnique = (sources: ResolvedTileSource[]) =>
    new Set(sources.map((s) => s.key)).size === sources.length;

  for (const [layer, key] of [
    ["hillshade", "hillshade"],
    ["slope", "slope"],
  ] as const) {
    // Mutations: leave the claim out of a world band's holes in `worldBands`
    // (the world is drawn under the region, two shadings), or drop `claim`
    // from the `terrainRoutes` call in `routeTerrain` (the region's source
    // covers the whole world, over the world's).
    it(`draws every ${key} tile from exactly the archive terrainTileSource names`, () => {
      const sources = drawn(layer);
      expect(keysUnique(sources)).toBe(true);
      const seen = { region: 0, world: 0, larger: 0 };
      const top = layerIn(WORLD_WITH_SLOPE, key)!.maxzoom;
      const claim = regionClaim(SIM_NZ, layerIn(SIM_NZ, key)!, top);
      for (let z = 6; z <= 17; z++)
        for (const [lon, lat] of SAMPLE) {
          const { x, y } = lonLatToTile(lon, lat, z);
          const owners = sources.filter((s) => drawsTile(s, z, x, y));
          expect(owners.length, `z${z} ${lon},${lat}`).toBeLessThanOrEqual(1);
          const answer = terrainTileSource(
            SIM_NZ,
            WORLD_WITH_SLOPE,
            [],
            key,
            z,
            x,
            y,
          );
          if (answer === "statewide") {
            expect(owners.map(archiveOf), `z${z} ${lon},${lat}`).toEqual([
              layer === "slope"
                ? `pmtiles://${CDN}/master/dem/simnz-slope.pmtiles`
                : REGION,
            ]);
            seen.region++;
          } else if (answer === "world") {
            expect(owners.map(archiveOf), `z${z} ${lon},${lat}`).toEqual([
              layer === "slope" ? WORLD_SLOPE : WORLD_ARCHIVE,
            ]);
            seen.world++;
          } else if (z >= 15) {
            // Past the world's zooms both clients draw the world's coarser tile
            // outside the region's claim, and the claim holds whole world tiles
            // (`regionClaim`), so none of the world's tile is left blank.
            const meets = claim.some((range) => {
              const [x0, y0, x1, y1] = claimAt(range, top);
              const [ax, ay] = [x >> (z - top), y >> (z - top)];
              return ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1;
            });
            expect(meets, `z${z} ${lon},${lat}`).toBe(false);
            expect(owners.map(archiveOf), `z${z} ${lon},${lat}`).toEqual([
              layer === "slope" ? WORLD_SLOPE : WORLD_ARCHIVE,
            ]);
            seen.larger++;
          } else if (z > top) {
            // Below z15 both clients draw the world's top tile larger.
            expect(owners.map(archiveOf), `z${z} ${lon},${lat}`).toEqual([
              layer === "slope" ? WORLD_SLOPE : WORLD_ARCHIVE,
            ]);
          } else {
            // Below the world's first zoom nothing draws.
            expect(owners, `z${z} ${lon},${lat}`).toEqual([]);
          }
        }
      // A floor, so tiles that match nothing cannot pass.
      expect(seen.region).toBeGreaterThan(400);
      expect(seen.world).toBeGreaterThan(100);
      expect(seen.larger).toBeGreaterThan(10);
    });
  }

  // Mutation: give the world's deepest band a `layerMaxZoom` like the shallower
  // ones (`{ min: z, max: z + 1 }` for every `z` in `worldBands`), and the
  // ground round the region is blank from the next zoom, where the region
  // draws on.
  it("draws the world's deepest tile larger outside the region, past its zooms", () => {
    const sources = drawn("hillshade");
    for (const z of [14, 15, 16]) {
      const { x, y } = lonLatToTile(172.5, -40.5, z);
      expect(
        sources.filter((s) => drawsTile(s, z, x, y)).map(archiveOf),
      ).toEqual([WORLD_ARCHIVE]);
    }
  });

  // Mutation: grow the claim to z15 tiles only (drop `under.maxzoom` from the
  // `regionClaim` call in `routeTerrain`), and a strip of the world's top tile
  // along the claim is drawn by neither source: blank, which this test holds
  // away (ADR 0055).
  it("leaves no ground between the region's z15 source and the world's top tiles", () => {
    const sources = drawn("hillshade");
    const top = SIM_WORLD.terrain.hillshade!.maxzoom;
    expect(top).toBeLessThan(15);
    const span = 2 ** (15 - top);
    const here = lonLatToTile(MAKARORA[0], MAKARORA[1], 15);
    const [x0, y0, x1, y1] = regionClaim(
      SIM_NZ,
      SIM_NZ.terrain.hillshade!,
      top,
    ).find(
      (r) =>
        here.x >= r[0] && here.x <= r[2] && here.y >= r[1] && here.y <= r[3],
    )!;
    let inside = 0;
    let outside = 0;
    for (let x = x0 - 2 * span; x <= x1 + 2 * span; x++)
      for (let y = y0 - 2 * span; y <= y1 + 2 * span; y++) {
        const owners = sources.filter((s) => drawsTile(s, 15, x, y));
        const held = x >= x0 && x <= x1 && y >= y0 && y <= y1;
        // The region's, or the world's top tile drawn larger: one, never none.
        expect(owners.map(archiveOf), `${x},${y}`).toEqual([
          held ? REGION : WORLD_ARCHIVE,
        ]);
        if (held) inside++;
        else outside++;
      }
    // The claim holds whole world tiles, and the margin is part of it.
    expect((x1 + 1 - x0) % span).toBe(0);
    expect((y1 + 1 - y0) % span).toBe(0);
    expect(inside).toBeGreaterThan(100);
    expect(outside).toBeGreaterThan(100);
  });

  // Mutation: hold a tile only where it lies wholly inside a range (the
  // inward rounding in `claimAt`), and a world tile only partly over a region
  // 0.1 degrees across replaces the region's, which holds that tile whole, the
  // margin filled from the world.
  it("draws a tile only partly over the region from the region, at every zoom", () => {
    const sources = drawn("hillshade");
    for (const z of [8, 9, 10, 11, 12, 13, 14]) {
      const { x, y } = lonLatToTile(MAKARORA[0], MAKARORA[1], z);
      expect(
        sources.filter((s) => drawsTile(s, z, x, y)).map(archiveOf),
        `z${z}`,
      ).toEqual([REGION]);
    }
    // And the next tile east of it at z8 meets no claim: the world's.
    const { x, y } = lonLatToTile(MAKARORA[0], MAKARORA[1], 8);
    expect(
      sources.filter((s) => drawsTile(s, 8, x + 1, y)).map(archiveOf),
    ).toEqual([WORLD_ARCHIVE]);
  });

  // A region of several rings whose boxes overlap, and two that are one: a
  // coarse tile inside more than one range is still one tile.
  const box = (w: number, e: number): Region["borders"][number] => [
    [w, -44.1],
    [e, -44.1],
    [e, -43.9],
    [w, -43.9],
  ];
  const OVERLAPPING: Region = {
    ...SIM_NZ,
    borders: [box(169.2, 169.45), box(169.3, 169.6), box(169.2, 169.45)],
    // Its own archive object: a claim is kept per archive.
    terrain: {
      ...SIM_NZ.terrain,
      hillshade: { ...SIM_NZ.terrain.hillshade! },
    },
  };

  // Mutations: draw the region's sources once per claim range
  // (`claim.flatMap((range) => tilesMeeting(zz, [range]))` in
  // `routeTerrain`), and a tile inside two overlapping rings, or two identical
  // ones, is shaded twice; or leave the layer's zooms out of a source's key,
  // and two bands with the same tiles share one.
  it("draws a tile inside more than one of the region's ranges once", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: OVERLAPPING },
        ctx({ world: WORLD_WITH_SLOPE }),
      ),
    ).filter((s) => !s.fallbackOnly);
    expect(keysUnique(sources)).toBe(true);
    const region: Record<number, number> = {};
    for (let z = 8; z <= 16; z++)
      for (let lon = 169.1; lon <= 169.7; lon += 0.02)
        for (let lat = -44.2; lat <= -43.8; lat += 0.02) {
          const { x, y } = lonLatToTile(lon, lat, z);
          const owners = sources.filter((s) => drawsTile(s, z, x, y));
          expect(owners.length, `z${z} ${lon},${lat}`).toBeLessThanOrEqual(1);
          if (owners.some((s) => archiveOf(s) === REGION))
            region[z] = (region[z] ?? 0) + 1;
        }
    // A floor: the region's own tiles were reached, at coarse zooms too.
    expect(region[11]).toBeGreaterThan(20);
    expect(Object.values(region).reduce((a, b) => a + b, 0)).toBeGreaterThan(
      800,
    );
  });

  // Mutation: set `CLAIM_STRIPS` to 100 in shared/src/terrainTiers.ts, and
  // NSW's border, followed row by row, is hundreds of map sources on Logjam
  // GPS, one per rectangle and zoom, in each of the two layers (the cap's measure:
  // 80 sources for NSW's ring at four rectangles, of which 76 are z8 to z14, where the one box round
  // it gives 35).
  it.each(["hillshade", "slope"] as const)(
    "keeps NSW's %s to a bounded number of map sources",
    (layer) => {
      const sources = ok(
        resolveMapSource(
          { kind: "terrain", layer, region: NSW_REGION },
          ctx({ world: WORLD_WITH_SLOPE }),
        ),
      ).filter((s) => !s.fallbackOnly);
      expect(sources.length).toBeGreaterThan(40);
      expect(sources.length).toBeLessThanOrEqual(90);
    },
  );

  // Mutation: stop the bands at the world's own deepest zoom (`top` without the
  // `Math.min` in `worldBands`), and a world that goes deeper than z15 gets
  // bands whose holes are read at a zoom the claim has no tiles at.
  it("cuts a deeper world's bands at z15 and draws its tile there larger", () => {
    const deep: Region = {
      ...WORLD_WITH_SLOPE,
      terrain: {
        ...WORLD_WITH_SLOPE.terrain,
        hillshade: { ...WORLD_WITH_SLOPE.terrain.hillshade!, maxzoom: 17 },
      },
    };
    const sources = drawn("hillshade", { world: deep });
    for (const z of [15, 16, 17]) {
      const { x, y } = lonLatToTile(172.5, -40.5, z);
      expect(
        sources.filter((s) => drawsTile(s, z, x, y)).map(archiveOf),
      ).toEqual([WORLD_ARCHIVE]);
    }
    for (const s of sources)
      if (archiveOf(s) === WORLD_ARCHIVE)
        expect(s.tileJson!.maxzoom).toBeLessThanOrEqual(15);
  });

  // Two areas on the region's ground: one inside the claim, and one whose
  // range starts at the first z13 column past the claim's east edge.
  const areasPast = () => {
    const inside = lonLatToTile(169.25, -44.05, 15);
    const east = lonLatToTile(169.32, -44.05, 15);
    // The first z13 column past the claim's east edge: its z15 tiles are the
    // world's, unless an area holds them.
    const x0 = ((east.x >> 2) + 1) * 4;
    const y0 = inside.y & ~1;
    // Whole z13 tiles tall, so the area leaves the world's z13 tile no part.
    const y4 = (inside.y >> 2) << 2;
    const overlay = (
      id: string,
      tiles15: SharpenedOverlay["tiles15"],
      coverage: SharpenedOverlay["coverage"],
    ): SharpenedOverlay => ({
      id,
      zmax: 16,
      tiles15,
      coverage,
      contours: false,
      credit: "Made-up area credit",
      createdAt: "2026-10-01T00:00:00Z",
      heightsUrl: "https://bucket.example/h",
      slopeUrl: "https://bucket.example/s",
      contoursUrl: null,
    });
    return {
      x0,
      y0: y4,
      held: overlay(
        "held",
        [inside.x & ~1, y0, (inside.x & ~1) + 1, y0 + 1],
        [169.24, -44.06, 169.26, -44.04],
      ),
      reaching: overlay(
        "reaching",
        [x0, y4, x0 + 3, y4 + 3],
        [169.31, -44.07, 169.33, -44.04],
      ),
    };
  };
  const address = (id: string) =>
    `pmtiles://https://sharpened-area.invalid/${id}/heights.pmtiles`;

  // Mutation: drop the areas from the world's deepest band's holes (the
  // `areaTiles` in the `"out"` band of `worldBands`), and an area that reaches
  // past the region's claim is drawn over the world's larger tile.
  it("draws an area's tiles from the area alone", () => {
    const { x0, y0, held, reaching } = areasPast();
    const sources = drawn("hillshade", { sharpenedAreas: [held, reaching] });
    for (const z of [15, 16]) {
      const at = lonLatToTile(169.25, -44.05, z);
      expect(
        sources.filter((s) => drawsTile(s, z, at.x, at.y)).map(archiveOf),
      ).toEqual([address("held")]);
      const past = 2 ** (z - 15);
      expect(
        sources
          .filter((s) => drawsTile(s, z, (x0 + 1) * past, y0 * past))
          .map(archiveOf),
      ).toEqual([address("reaching")]);
    }
  });

  // Mutation: put `...areaTiles` back in the `"in"` band of `worldBands` (the
  // one hole for the areas, from z13), and the ground of an area past the claim
  // is blank at z13 and z14, where areas do not draw yet and the world's z13
  // tile is all there is.
  it("draws the world under an area past the claim until the areas route", () => {
    const { x0, y0, held, reaching } = areasPast();
    const sources = drawn("hillshade", { sharpenedAreas: [held, reaching] });
    for (const z of [13, 14]) {
      const past = 2 ** (z - 15);
      const tile = [Math.floor((x0 + 1) * past), Math.floor(y0 * past)];
      expect(
        sources.filter((s) => drawsTile(s, z, tile[0], tile[1])).map(archiveOf),
        `z${z}`,
      ).toEqual([WORLD_ARCHIVE]);
    }
    // From z15 the area's own source draws it, and the world's does not.
    for (const z of [15, 16])
      expect(
        sources.filter(
          (s) =>
            archiveOf(s) === WORLD_ARCHIVE &&
            drawsTile(s, z, (x0 + 1) * 2 ** (z - 15), y0 * 2 ** (z - 15)),
        ),
        `z${z}`,
      ).toHaveLength(0);
  });

  // Mutation: widen every claim's far edge by one tile in `regionClaim`, and
  // a region on the 180° line gets a source whose bounds run past 180, where a
  // tile source takes none.
  it("gives no source bounds past the 180° line, for a region that reaches it", () => {
    const coverage = [179, -18, 180, -16] as const;
    const edge: Region = {
      ...SIM_NZ,
      borders: [
        [
          [179.9, -17],
          [180, -17],
          [180, -16.9],
          [179.9, -16.9],
          [179.9, -17],
        ],
      ],
      terrain: {
        ...SIM_NZ.terrain,
        hillshade: { ...SIM_NZ.terrain.hillshade!, coverage },
      },
    };
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: edge },
        ctx({ world: WORLD_WITH_SLOPE }),
      ),
    );
    const bounded = sources.filter((s) => s.tileJson?.bounds);
    expect(bounded.length).toBeGreaterThan(10);
    for (const s of bounded) {
      const [west, , east] = s.tileJson!.bounds!;
      expect(west).toBeGreaterThanOrEqual(-180);
      expect(east).toBeLessThanOrEqual(180);
    }
  });

  // Mutation: leave the `fallbackOnly` sources out of the list in
  // `routeTerrain`, and a failed TileJSON write leaves the cut list nothing to
  // draw.
  it("carries the region's plain archive for a failed write", () => {
    const fallbacks = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: SIM_NZ },
        ctx({ world: WORLD_WITH_SLOPE }),
      ),
    ).filter((s) => s.fallbackOnly);
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0].url).toBe(REGION);
    expect(fallbacks[0].tileJson).toBeUndefined();
    expect(fallbacks[0].layerMinZoom).toBeUndefined();
    expect(fallbacks[0].layerMaxZoom).toBeUndefined();
  });

  // Mutation: drop `online &&` from `under` in `routeTerrain`, and the world
  // tier is read offline, where a save holds none of it.
  it("draws the region's saved clips alone offline", () => {
    const saved = ctx({
      connectivity: "offline",
      artifacts: [
        artifact({
          kind: "dem-region",
          logicalKey: "simnz-heights",
          sourceType: "raster-dem",
          bbox: [169.2, -44.1, 169.3, -44.01],
          minzoom: 8,
          maxzoom: 15,
        }),
      ],
    });
    const layer = {
      kind: "terrain",
      layer: "hillshade",
      region: SIM_NZ,
    } as const;
    const credit = (r: ReturnType<typeof resolveMapSource>) =>
      r.map((source) =>
        source.status === "ok" ? { ...source, attribution: "" } : source,
      );
    expect(
      credit(resolveMapSource(layer, { ...saved, world: WORLD_WITH_SLOPE })),
    ).toEqual(credit(resolveMapSource(layer, { ...saved, world: EMPTY })));
  });

  // Mutations: drop `credited` from the hillshade or the slope case in
  // `resolveTerrain`, and a hillshade or a slope whose archive holds the
  // world's heights past the region's own data is credited to the region
  // alone; or skip the credit online (`ctx.connectivity !== "online" &&`), and
  // a world that declares heights and no slope tier (the simulated world's) has
  // no source to carry its credit on the slope online; or ask the heights
  // archive for the slope's (`"heights"` for the `layer` argument).
  it("credits the world's heights on the region's hillshade and slope, online and offline", () => {
    const saved = (key: "heights" | "slope") =>
      ctx({
        connectivity: "offline",
        artifacts: [
          artifact({
            kind: key === "slope" ? "slope-region" : "dem-region",
            logicalKey: key === "slope" ? "simnz-slope" : "simnz-heights",
            sourceType: "raster-dem",
            bbox: [169.2, -44.1, 169.3, -44.01],
            minzoom: 8,
            maxzoom: 15,
          }),
        ],
      });
    const own = {
      hillshade: SIM_NZ.terrain.hillshade!.credit,
      slope: SIM_NZ.terrain.slope!.credit,
    };
    const world = SIM_WORLD.terrain.heights!.credit;
    // A world that declares heights and nothing drawn from them.
    const heightsOnly: Region = {
      ...SIM_WORLD,
      terrain: { heights: SIM_WORLD.terrain.heights },
    };
    let checked = 0;
    for (const layer of ["hillshade", "slope"] as const)
      for (const online of [false, true]) {
        const credits = (over: Region) =>
          ok(
            resolveMapSource(
              { kind: "terrain", layer, region: SIM_NZ },
              {
                ...(online
                  ? ctx()
                  : saved(layer === "slope" ? "slope" : "heights")),
                world: over,
              },
            ),
          )
            .filter((s) => !s.fallbackOnly)
            .map((s) => s.attribution);
        const label = `${layer} ${online ? "online" : "offline"}`;
        // The slope is filled only where the world has one, so only then does
        // its archive hold the world's heights.
        if (layer === "hillshade") {
          expect(credits(heightsOnly), label).toContain(
            `${own[layer]} ${world}`,
          );
          expect(credits(heightsOnly), label).not.toContain(own[layer]);
        } else expect(credits(heightsOnly), label).toEqual([own[layer]]);
        // Where the world declares no heights nothing is added (prod).
        expect(credits(EMPTY), label).toEqual([own[layer]]);
        checked++;
      }
    expect(checked).toBe(4);
  });

  // Mutation: draw the credit from `worldFillCredit` without the region's
  // `margin` declaration, and NSW beside the simulated world, whose archives
  // are not filled, is credited a margin it has none of.
  it("credits nothing for an archive that is not declared filled", () => {
    const layer = {
      kind: "terrain",
      layer: "hillshade",
      region: NSW_REGION,
    } as const;
    const credits = ok(resolveMapSource(layer, ctx({ world: SIM_WORLD }))).map(
      (s) => s.attribution ?? "",
    );
    expect(credits.length).toBeGreaterThan(0);
    expect(
      credits.some((line) => line.includes(SIM_WORLD.terrain.heights!.credit)),
    ).toBe(false);
  });

  // Mutation: ask the heights archive for the slope's declaration (`"heights"`
  // for the `layer` argument in `resolveTerrain`), and a region whose slope
  // alone was not refilled is credited a margin on it.
  it("asks the layer's own archive for its fill", () => {
    const unfilled: Region = {
      ...SIM_NZ,
      terrain: {
        ...SIM_NZ.terrain,
        slope: { ...SIM_NZ.terrain.slope!, margin: undefined },
      },
    };
    const credits = (layer: "hillshade" | "slope") =>
      ok(
        resolveMapSource(
          { kind: "terrain", layer, region: unfilled },
          ctx({ world: SIM_WORLD }),
        ),
      )
        .filter((s) => !s.fallbackOnly)
        .flatMap((s) => (s.attribution ? [s.attribution] : []));
    const world = SIM_WORLD.terrain.heights!.credit;
    expect(credits("slope").some((line) => line.includes(world))).toBe(false);
    expect(credits("hillshade").some((line) => line.includes(world))).toBe(
      true,
    );
  });

  // Mutation: fall back to the region's own archive where the world has none
  // (`layerIn(world, ...) ?? archive` for `under`), and NSW's map reads one
  // TileJSON per claim instead of its archive.
  it("draws NSW's archive whole where the world declares nothing", () => {
    for (const layer of ["hillshade", "slope", "contours"] as const) {
      const sources = ok(
        resolveMapSource({ kind: "terrain", layer, region: NSW_REGION }, ctx()),
      );
      expect(sources).toHaveLength(1);
      expect(sources[0].url).toBeDefined();
      expect(sources[0].tileJson).toBeUndefined();
      expect(sources[0].layerMaxZoom).toBeUndefined();
    }
  });

  // Mutation: drop `layer !== "contours"` from `under`, and the contours are
  // routed with the world's hillshade under them (they follow the region
  // alone).
  it("leaves the contours to the region where the world has no lines", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: SIM_NZ },
        ctx({
          world: {
            ...WORLD_WITH_SLOPE,
            terrain: { ...WORLD_WITH_SLOPE.terrain, contours: undefined },
          },
        }),
      ),
    );
    expect(sources).toHaveLength(1);
    expect(sources[0].tileJson).toBeUndefined();
  });

  // Mutations: give `resolveStatewide` or `worldBands` a `pmtiles://` address
  // whatever the layer declares, and the world's hillshade asks the CDN for an
  // archive that is not there; hand `worldBands` the tier as declared in
  // `routeTerrain`, and the world is z13 drawn larger beside the region's z15.
  it("reads the world's public tiles by their template, alone and round a region", () => {
    const template = SIM_WORLD.terrain.hillshade!.urlTemplate!;
    const alone = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: SIM_WORLD },
        ctx({ world: SIM_WORLD }),
      ),
    );
    expect(alone).toHaveLength(1);
    expect(alone[0]).toMatchObject({
      tiles: [template],
      minZoom: 0,
      maxZoom: 14,
    });
    const round = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: SIM_NZ },
        ctx({ world: SIM_WORLD }),
      ),
    ).filter((s) => !s.fallbackOnly);
    for (const z of [3, 9, 14]) {
      const { x, y } = lonLatToTile(172.5, -40.5, z);
      expect(
        round.filter((s) => drawsTile(s, z, x, y)).map(archiveOf),
        `z${z}`,
      ).toEqual([template]);
    }
    // Read to the zoom past the one a save keeps.
    const { x, y } = lonLatToTile(172.5, -40.5, 15);
    expect(
      round.flatMap((s) =>
        drawsTile(s, 15, x, y) ? [s.tileJson!.maxzoom] : [],
      ),
    ).toEqual([14]);
  });

  // Mutation: in `holdsHillshade`, match the clip against the hillshade's own
  // id (`terrarium-hillshade`) and not the heights', and a saved area outside
  // every region has no shading offline.
  it("shades a saved area outside every region from its Terrarium tiles", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: SIM_WORLD },
        ctx({
          world: SIM_WORLD,
          connectivity: "offline",
          // As a phone holds them: MBTiles pyramids, filed as plain rasters.
          artifacts: ["a", "b"].map((id, i) =>
            artifact({
              id,
              kind: "dem-region",
              logicalKey: "terrarium",
              format: "mbtiles",
              sourceType: "raster",
              path: `/maps/${id}.mbtiles`,
              bbox: [20 + i, 10, 21 + i, 11],
              minzoom: 8,
              maxzoom: 13,
            }),
          ),
        }),
      ),
    );
    // One save is chosen, drawn from its own file: not routed, not an archive.
    for (const s of sources) {
      expect(s).toMatchObject({
        origin: "local",
        sourceType: "raster-dem",
        tiles: [expect.stringMatching(/^mbtiles:\/\//)],
      });
      expect(s.tileJson).toBeUndefined();
    }
    expect(sources).toHaveLength(1);
  });

  // Mutation: hand `sourceOf` `s.url!` in `routeTerrain`, and a region read by
  // a template serialises `"tiles":[null]` into its routed sources.
  it("routes a region whose hillshade is read by a template", () => {
    const template = "https://tiles.invalid/{z}/{x}/{y}.png";
    const region: Region = {
      ...SIM_NZ,
      terrain: {
        ...SIM_NZ.terrain,
        hillshade: {
          ...SIM_NZ.terrain.hillshade!,
          archivePath: null,
          urlTemplate: template,
        },
      },
    };
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region },
        ctx({ world: WORLD_WITH_SLOPE }),
      ),
    ).flatMap((s) => (s.tileJson ? [s.tileJson.tiles[0]] : []));
    expect(routed).toContain(template);
    expect(routed.every((tiles) => typeof tiles === "string")).toBe(true);
  });

  // As a phone holds them, over made-up ground: the Terrarium pyramid of an
  // area reaching past the simulated region, and the region's own clip.
  const worldSave = artifact({
    id: "w",
    kind: "dem-region",
    logicalKey: "terrarium",
    format: "mbtiles",
    sourceType: "raster",
    path: "/maps/w.mbtiles",
    bbox: [169, -44.5, 173, -40],
    minzoom: 8,
    maxzoom: 13,
  });
  const regionSave = artifact({
    id: "r",
    kind: "dem-region",
    logicalKey: "simnz-heights",
    sourceType: "raster",
    path: "/maps/r.pmtiles",
    bbox: [169.2, -44.1, 169.3, -44.01],
    minzoom: 8,
    maxzoom: 15,
  });

  // Mutations: make `under` online only again in `routeTerrain`, and an area
  // saved outside a region loses its shading as soon as the view touches one;
  // leave the claim out offline, and the region's ground is shaded from the
  // world too.
  it("shades the saved ground outside a region's claim offline, the region's inside", () => {
    for (const artifacts of [[worldSave], [worldSave, regionSave]]) {
      const sources = ok(
        resolveMapSource(
          { kind: "terrain", layer: "hillshade", region: SIM_NZ },
          ctx({ world: SIM_WORLD, connectivity: "offline", artifacts }),
        ),
      ).filter((s) => !s.fallbackOnly);
      const at = (lon: number, lat: number, z: number) => {
        const { x, y } = lonLatToTile(lon, lat, z);
        return sources.filter((s) => drawsTile(s, z, x, y)).map(archiveOf);
      };
      for (const z of [9, 13, 15]) {
        expect(at(172.5, -40.5, z), `outside z${z}`).toEqual([
          "mbtiles:///maps/w.mbtiles",
        ]);
        expect(at(MAKARORA[0], MAKARORA[1], z), `inside z${z}`).toEqual(
          artifacts.length > 1 ? ["pmtiles://file:///maps/r.pmtiles"] : [],
        );
      }
      // Only where the save reaches.
      expect(at(160, -40.5, 9)).toEqual([]);
    }
  });

  // Mutation: declare the Terrarium heights and hillshade in prod's world
  // (`EMPTY_WORLD` in regions.ts), and a phone there draws a saved pyramid it
  // never drew.
  it("draws the same offline where the world declares nothing, whatever is saved", () => {
    const own = { ...regionSave, logicalKey: "nsw-5m", bbox: null };
    for (const world of [EMPTY, undefined]) {
      const resolve = (artifacts: MapArtifact[]) =>
        resolveMapSource(
          { kind: "terrain", layer: "hillshade", region: NSW_REGION },
          ctx({ world, connectivity: "offline", artifacts }),
        );
      expect(resolve([worldSave, own])).toEqual(resolve([own]));
      expect(resolve([worldSave, own])).toHaveLength(1);
    }
  });

  // Mutation: drop `region.id !== world.id` from `under`, and the world's
  // own entry, which claims no ground, is cut from itself.
  it("draws the world's own archive whole where no region is in view", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: ARCHIVE_WORLD },
        ctx({ world: ARCHIVE_WORLD }),
      ),
    );
    expect(sources).toHaveLength(1);
    expect(sources[0].url).toBe(WORLD_ARCHIVE);
  });
});

describe("routes saved areas offline", () => {
  // A made-up kept area, and the clips a saved area took of it and of the
  // statewide archives. An area clip's bounds are its z15 tiles.
  const kept = {
    id: "area-1",
    zmax: 17 as const,
    tiles15: [100, 200, 103, 203] as const,
    coverage: [150.3, -33.8, 150.4, -33.7] as const,
    contours: true,
    credit: "Made-up area credit",
    createdAt: "2026-10-01T00:00:00Z",
  };
  const areaBounds: MapArtifact["bbox"] = tileRectBounds(15, kept.tiles15);
  const clip = (
    id: string,
    kind: MapArtifact["kind"],
    logicalKey: string,
    bbox: MapArtifact["bbox"] = [-179, 84.8, -178.8, 84.9],
  ) =>
    artifact({
      id,
      kind,
      logicalKey,
      sourceType: kind === "contours-region" ? "vector" : "raster-dem",
      path: `/maps/${id}.pmtiles`,
      bbox,
      minzoom: 8,
      maxzoom: 15,
    });
  const offline = (artifacts: MapArtifact[], keptAreas = [kept]) =>
    ctx({
      connectivity: "offline",
      artifacts,
      keptSharpenedAreas: keptAreas,
    });
  const ok = (sources: ReturnType<typeof resolveMapSource>) =>
    sources.flatMap((s) => (s.status === "ok" ? [s] : []));

  // Mutation: rank only the account's kept areas offline, and a saved LiDAR
  // block, which no list holds (a guest has none), is not drawn.
  it("draws a saved LiDAR block's clip from the entry it carries", () => {
    const block = {
      ...kept,
      id: "b-1-2-0a0a0a0a",
      tier: 1 as const,
      captured: null,
      surveysPath: "s",
      paths: { heights: "h", slope: "s", contours: null },
    };
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        offline(
          [
            clip("s", "slope-region", "nsw-5m-slope"),
            {
              ...clip("b", "slope-region", `lidar-${block.id}`, areaBounds),
              block,
            },
          ],
          [],
        ),
      ),
    );
    expect(routed.flatMap((s) => s.tileJson?.tiles ?? [])).toContain(
      "pmtiles://file:///maps/b.pmtiles",
    );
  });

  // Red if offline routing reads the list's fixed addresses, or the
  // statewide clip still draws past z15 under the area.
  it("reads the area's saved clip inside it and the statewide clip around it", () => {
    const [statewide, ...routed] = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        offline([
          clip("s", "slope-region", "nsw-5m-slope"),
          clip("a", "slope-region", "lidar-area-1", areaBounds),
        ]),
      ),
    );
    expect(statewide.url).toBe("pmtiles://file:///maps/s.pmtiles");
    expect(statewide.layerMaxZoom).toBe(15);
    const own = routed.filter((r) => r.attribution === "Made-up area credit");
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      origin: "local",
      layerMinZoom: 15,
      tileJson: {
        tiles: ["pmtiles://file:///maps/a.pmtiles"],
        maxzoom: 17,
        encoding: "terrarium",
      },
    });
    for (const r of routed)
      if (r !== own[0])
        expect(r.tileJson?.tiles).toEqual(["pmtiles://file:///maps/s.pmtiles"]);
  });

  // Mutation: leave `savedStatewideClips` out of the areas, and past z14 the
  // shading stops at the edge of the one clip drawn; route them without bounds,
  // and shared tiles paint twice.
  it("routes two saved clips offline, each z15 tile from one of them", () => {
    const west = clip(
      "west",
      "dem-region",
      "nsw-5m",
      [-179, 84.8, -178.8, 84.9],
    );
    const east = clip(
      "east",
      "dem-region",
      "nsw-5m",
      [-178.9, 84.8, -178.7, 84.9],
    );
    const [whole, ...routed] = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        offline([west, east], []),
      ),
    );
    expect(whole).toMatchObject({ layerMaxZoom: 15 });
    const readers = (x: number, y: number) =>
      routed.flatMap((r) => {
        const [x0, y0, x1, y1] = tileRectCovering(15, r.tileJson!.bounds!);
        return x >= x0 && x <= x1 && y >= y0 && y <= y1
          ? r.tileJson!.tiles
          : [];
      });
    const a = tileRectCovering(15, west.bbox!);
    const b = tileRectCovering(15, east.bbox!);
    for (const y of [a[1], a[3]]) {
      expect(readers(a[0], y)).toEqual(["pmtiles://file:///maps/west.pmtiles"]);
      expect(readers(b[2], y)).toEqual(["pmtiles://file:///maps/east.pmtiles"]);
      expect(readers(b[0], y)).toHaveLength(1);
      expect(readers(a[2], y)).toHaveLength(1);
      expect(readers(b[2] + 1, y)).toEqual([]);
    }
    for (const r of routed)
      expect(r).toMatchObject({ layerMinZoom: 15, tileJson: { maxzoom: 15 } });
  });

  // Mutation: rank a statewide clip level with an area, and 5 m shading
  // replaces the 1 m shading the user saved.
  it("reads a sharpened area's clip over the statewide clips under it", () => {
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        offline([
          clip("s1", "dem-region", "nsw-5m", areaBounds),
          clip("s2", "dem-region", "nsw-5m", areaBounds),
          clip("a", "dem-region", "lidar-area-1", areaBounds),
        ]),
      ),
    ).filter((r) => r.tileJson);
    expect(routed.map((r) => r.tileJson!.tiles)).toEqual([
      ["pmtiles://file:///maps/a.pmtiles"],
    ]);
  });

  // Mutation: rank a saved statewide clip level with a saved block, and two
  // saved maps draw 5 m shading over the 1 m they hold.
  it("reads a saved block's clip over two saved statewide clips", () => {
    const block: LidarBlock = {
      id: "b-3758-2455-0000aaaa",
      zmax: 17,
      tiles15: tileRectCovering(15, areaBounds),
      // In New South Wales; the clips are cut along `tiles15` alone.
      coverage: [150.29, -33.71, 150.38, -33.68],
      contours: false,
      credit: "Made-up credit",
      createdAt: "2026-10-01T00:00:00Z",
      captured: null,
      tier: 1,
      surveysPath: "master/lidar/v1/surveys-0000.pmtiles",
      paths: { heights: "h", slope: "s", contours: null },
    };
    const routed = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        offline([
          clip("s1", "dem-region", "nsw-5m", areaBounds),
          clip("s2", "dem-region", "nsw-5m", areaBounds),
          {
            ...clip("b", "dem-region", `lidar-${block.id}`, areaBounds),
            block,
          },
        ]),
      ),
    ).filter((r) => r.tileJson);
    expect(routed.map((r) => r.tileJson!.tiles)).toEqual([
      ["pmtiles://file:///maps/b.pmtiles"],
    ]);
  });

  // Red if the statewide clip lookup takes an area's clip of the same kind:
  // it would draw over the statewide clip with no routing.
  it("never takes an area's clip for the statewide one", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        offline([clip("a", "slope-region", "lidar-area-1", areaBounds)], []),
      ),
    );
    expect(sources).toEqual([]);
  });

  // Red if a clip of an area no longer listed is still drawn.
  it("draws no clip of an area the account can no longer see", () => {
    const saved = [
      clip("s", "slope-region", "nsw-5m-slope"),
      clip("a", "slope-region", "lidar-area-1", areaBounds),
    ];
    // Another area is still listed: only area-1 has gone.
    const listed = [{ ...kept, id: "area-2" }];
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        offline(saved, listed),
      ),
    ).toEqual(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: NSW_REGION },
        offline(saved.slice(0, 1), listed),
      ),
    );
  });

  // Red if a statewide rectangle reads only one of the saved contour clips
  // (the contours would stop at that clip's edge around the area), or the
  // statewide lookup takes the area's contour clip.
  it("reads every saved statewide contour clip around the area, and the area's z14 clip inside it", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: NSW_REGION },
        offline([
          clip("c1", "contours-region", "nsw-contours"),
          clip("c2", "contours-region", "nsw-contours"),
          clip("ac", "contours-region", "lidar-area-1", areaBounds),
        ]),
      ),
    );
    // The statewide contours below z14 are the statewide clips alone.
    expect(sources.filter((s) => !s.tileJson).map((s) => s.url)).toEqual([
      "pmtiles://file:///maps/c1.pmtiles",
      "pmtiles://file:///maps/c2.pmtiles",
    ]);
    const tiles = sources.flatMap((s) => s.tileJson?.tiles ?? []);
    expect(tiles.filter((t) => t.endsWith("/c1.pmtiles")).length).toBe(
      tiles.filter((t) => t.endsWith("/c2.pmtiles")).length,
    );
    const own = sources.find((s) =>
      s.tileJson?.tiles[0]?.endsWith("/ac.pmtiles"),
    );
    expect(own?.tileJson).toMatchObject({ minzoom: 14, maxzoom: 14 });
  });

  // Red if a statewide rectangle reads a saved clip that doesn't reach it:
  // ten saved regions would mount ten contour sources for every rectangle.
  it("reads only the statewide clips that reach each rectangle", () => {
    const far: MapArtifact["bbox"] = [10, 10, 10.1, 10.1];
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "contours", region: NSW_REGION },
        offline([
          clip("near", "contours-region", "nsw-contours"),
          // Saved far from the area: only a rectangle reaching it reads it.
          clip("far", "contours-region", "nsw-contours", far),
          clip("ac", "contours-region", "lidar-area-1", areaBounds),
        ]),
      ),
    );
    const reading = (name: string) =>
      sources.filter((s) => s.tileJson?.tiles[0]?.endsWith(`/${name}.pmtiles`));
    const meets = (a: readonly number[], b: readonly number[]) =>
      a[0]! <= b[2]! && b[0]! <= a[2]! && a[1]! <= b[3]! && b[1]! <= a[3]!;
    expect(reading("far").length).toBeGreaterThan(0);
    expect(reading("far").length).toBeLessThan(reading("near").length);
    for (const s of reading("far"))
      expect(meets(s.tileJson!.bounds, far!)).toBe(true);
  });

  // Red if the hillshade leaves the area's saved heights out.
  it("shades the area from its saved heights", () => {
    const sources = ok(
      resolveMapSource(
        { kind: "terrain", layer: "hillshade", region: NSW_REGION },
        offline([
          artifact({
            id: "h",
            kind: "dem-region",
            logicalKey: "nsw-5m",
            sourceType: "raster",
            path: "/maps/h.pmtiles",
            bbox: [-179, 84.8, -178.8, 84.9],
            minzoom: 8,
            maxzoom: 15,
          }),
          clip("ah", "dem-region", "lidar-area-1", areaBounds),
        ]),
      ),
    );
    expect(JSON.stringify(sources)).toContain("/maps/ah.pmtiles");
  });
});

describe("draws the region the map shows", () => {
  const regions = [NSW_REGION, ...SIM_REGIONS];
  const urls = (sources: ReturnType<typeof resolveMapSource>) =>
    sources.flatMap((s) => (s.status === "ok" && s.url ? [s.url] : []));
  const layers = [
    "contours",
    "slope",
    "hillshade",
    "land",
    "fire",
    "coverage",
  ] as const;

  // Mutation: read NSW_REGION in the resolver in place of ref.region, and a
  // map over another region draws New South Wales's archives.
  it.each(layers)("draws %s from the region's own archive", (layer) => {
    const url = (region: typeof SIM_NZ) =>
      urls(resolveMapSource({ kind: "terrain", layer, region }, ctx()));
    const archive = (r: typeof SIM_NZ) => r.terrain[layer]!.archivePath;
    // Coverage is NZ's alone: Utah has none to draw.
    expect(url(SIM_NZ)).toEqual([`pmtiles://${CDN}/${archive(SIM_NZ)}`]);
    if (layer !== "coverage")
      expect(url(SIM_UTAH)).toEqual([`pmtiles://${CDN}/${archive(SIM_UTAH)}`]);
  });

  // Mutation: key a source by the layer alone, and the map crossing into
  // another region keeps the first one's source mounted.
  it("keys a region's source by its archive, so crossing regions swaps it", () => {
    const key = (region: typeof SIM_NZ) =>
      resolveMapSource({ kind: "terrain", layer: "slope", region }, ctx())[0]!
        .key;
    expect(key(SIM_NZ)).toContain("simnz-slope");
    expect(key(SIM_UTAH)).toContain("simutah-slope");
    expect(key(SIM_NZ)).not.toBe(key(SIM_UTAH));
    expect(key(NSW_REGION)).toContain("nsw-5m-slope");
  });

  // Mutation: fall back to NSW's archive when the region has none, and the
  // map outside every region draws a layer with no data there.
  it("draws nothing for a layer the region lacks, or with no region", () => {
    for (const layer of layers)
      expect(
        resolveMapSource({ kind: "terrain", layer, region: null }, ctx()),
      ).toEqual([]);
    expect(
      resolveMapSource(
        { kind: "terrain", layer: "coverage", region: SIM_UTAH },
        ctx(),
      ),
    ).toEqual([]);
  });

  // Mutation: match a saved clip by its kind alone (drop `&& a.logicalKey ===
  // archive.id` in `holdsKind`), and where the map shows one region the clip
  // of another is drawn, with this region's credit, source layer and paint.
  it.each([
    ["contours", "contours-region", "simnz-contours"],
    ["slope", "slope-region", "simnz-slope"],
    ["hillshade", "dem-region", "simnz-heights"],
    ["land", "land-region", "simnz-land"],
    ["fire", "fire-region", "simnz-fire"],
    ["coverage", "coverage-region", "simnz-coverage"],
  ] as const)(
    "offline: draws only the clips of the region the map shows (%s)",
    (layer, kind, logicalKey) => {
      const offline = ctx({
        connectivity: "offline",
        artifacts: [
          artifact({
            id: logicalKey,
            kind,
            logicalKey,
            path: `/maps/${logicalKey}.pmtiles`,
            bbox: [169.2, -44.1, 169.3, -44.01],
            minzoom: 8,
            maxzoom: 15,
          }),
        ],
      });
      const [own, ...rest] = resolveMapSource(
        { kind: "terrain", layer, region: SIM_NZ },
        offline,
      );
      expect(rest).toEqual([]);
      expect(own).toMatchObject({
        status: "ok",
        origin: "local",
        attribution: SIM_NZ.terrain[layer]!.credit,
      });
      expect(
        resolveMapSource(
          { kind: "terrain", layer, region: SIM_UTAH },
          offline,
        ).flatMap((r) => (r.status === "ok" ? [r] : [])),
      ).toEqual([]);
    },
  );

  // Mutation: test `holdsContours` against NSW's id alone (REGIONS, not the
  // `regions` argument), and a simulated region's clip enables no switch.
  it("holdsContours, holdsSlope and holdsHillshade: any listed region's clip", () => {
    expect(
      holdsContours(
        { kind: "contours-region", logicalKey: "simutah-contours" },
        regions,
      ),
    ).toBe(true);
    expect(
      holdsSlope({ kind: "slope-region", logicalKey: "simnz-slope" }, regions),
    ).toBe(true);
    expect(
      holdsHillshade(
        { kind: "dem-region", logicalKey: "simnz-heights", minzoom: 8 },
        regions,
      ),
    ).toBe(true);
    expect(
      holdsHillshade(
        { kind: "dem-region", logicalKey: "simnz-heights", minzoom: 15 },
        regions,
      ),
    ).toBe(false);
    // With the switch off, only NSW's are listed.
    expect(
      holdsContours({ kind: "contours-region", logicalKey: "simnz-contours" }),
    ).toBe(false);
  });

  // Mutation: in the online branch of `routeTerrain`, pass `ctx.sharpenedAreas`
  // on without `areasInRegion(region, …)`, and an area in New South Wales is
  // routed over the source of a map showing New Zealand.
  it("routes a sharpened area only inside its region", () => {
    const area: SharpenedOverlay = {
      id: "area-1",
      zmax: 17,
      tiles15: [100, 200, 103, 203],
      coverage: [150.3, -33.8, 150.4, -33.7],
      contours: false,
      credit: "Made-up area credit",
      createdAt: "2026-10-01T00:00:00Z",
      heightsUrl: "https://bucket.example/h.pmtiles",
      slopeUrl: "https://bucket.example/s.pmtiles",
      contoursUrl: null,
    };
    const slope = (region: typeof SIM_NZ) =>
      resolveMapSource(
        { kind: "terrain", layer: "slope", region },
        ctx({ sharpenedAreas: [area] }),
      );
    const routed = (region: typeof SIM_NZ) =>
      slope(region).some(
        (r) => r.status === "ok" && r.attribution === area.credit,
      );
    expect(routed(NSW_REGION)).toBe(true);
    expect(routed(SIM_NZ)).toBe(false);
    expect(slope(SIM_NZ)).toEqual(
      resolveMapSource(
        { kind: "terrain", layer: "slope", region: SIM_NZ },
        ctx(),
      ),
    );
  });
});

describe("routes the public LiDAR blocks", () => {
  const blocks = lidarBlockAreas(parseLidarIndex(lidarIndex)!);
  const slope = (overrides: Partial<ResolveContext>) =>
    resolveMapSource(
      { kind: "terrain", layer: "slope", region: NSW_REGION },
      ctx(overrides),
    ).flatMap((s) => (s.status === "ok" ? [s] : []));

  // Mutation: add `ctx.lidarBlocks` to the offline branch of `routeTerrain`,
  // or leave it out of the online one.
  it("draws each block from its own path online and none offline", () => {
    const tiles = (sources: ReturnType<typeof slope>) =>
      sources.flatMap((s) => s.tileJson?.tiles ?? []);
    expect(tiles(slope({ lidarBlocks: blocks }))).toContain(
      `pmtiles://${CDN}/${blocks[0]!.paths.slope}`,
    );
    const saved = artifact({
      kind: "slope-region",
      logicalKey: NSW_REGION.terrain.slope!.id,
      bbox: blocks[0]!.coverage as [number, number, number, number],
    });
    expect(
      JSON.stringify(
        slope({
          connectivity: "offline",
          artifacts: [saved],
          lidarBlocks: blocks,
        }),
      ),
    ).not.toContain("master/lidar");
  });
});

describe("the overview map", () => {
  const uri = "file:///data/basemap-assets/overview/overview.pmtiles";

  // Mutation: return it online and the whole map is drawn twice, the overview
  // under the remote basemap.
  it("is drawn offline and never online", () => {
    expect(resolveOverview(uri, "online", 3)).toBeNull();
    expect(resolveOverview(uri, "offline", 3)).toMatchObject({
      status: "ok",
      sourceType: "vector",
      url: `pmtiles://${uri}`,
      maxZoom: 3,
      origin: "local",
    });
  });

  it("is nothing until the file is on the phone", () => {
    expect(resolveOverview(null, "offline", 3)).toBeNull();
  });

  // Mutation: leave the attribution off and a raster basemap offline draws
  // OpenStreetMap's ground at low zooms with no credit for it.
  it("credits the vector basemap's data", () => {
    const overview = resolveOverview(uri, "offline", 3);
    expect(overview?.attribution).toMatch(/OpenStreetMap/);
  });
});

describe("the world's contours beside a region's", () => {
  const OWN = `pmtiles://${CDN}/${SIM_UTAH.terrain.contours!.archivePath}`;
  const LINES = `pmtiles://${CDN}/${SIM_WORLD.terrain.contours!.archivePath}`;
  const sources = (ref: Partial<LogicalLayerRef>, over = {}) =>
    resolveMapSource(
      { kind: "terrain", layer: "contours", ...ref } as LogicalLayerRef,
      ctx({ world: SIM_WORLD, ...over }),
    ).flatMap((s) => (s.status === "ok" && !s.fallbackOnly ? [s] : []));
  // MapLibre's rule for one source, as far as these need it: its own zooms,
  // drawn larger past them, where the tile of that zoom touches its bounds.
  const draws = (
    s: ReturnType<typeof sources>[number],
    lon: number,
    lat: number,
    zoom: number,
  ) => {
    const { minzoom, maxzoom, bounds } = s.tileJson!;
    if (zoom < minzoom || zoom < (s.layerMinZoom ?? 0)) return false;
    if (s.layerMaxZoom !== undefined && zoom >= s.layerMaxZoom) return false;
    const z = Math.min(zoom, maxzoom);
    const { x, y } = lonLatToTile(lon, lat, z);
    const rect = tileRectCovering(z, bounds!);
    return x >= rect[0] && x <= rect[2] && y >= rect[1] && y <= rect[3];
  };

  // Mutations: resolve the region's contours with no claim (`lines` null in
  // `routeTerrain`), or cut the world's at no hole (`tilesOutside(z, [])`).
  it("draws each place from one of the two, at every zoom from 12", () => {
    const own = sources({ region: SIM_UTAH });
    const world = sources({ region: SIM_WORLD, beside: SIM_UTAH });
    expect(own.every((s) => s.tileJson!.tiles![0] === OWN)).toBe(true);
    expect(world.length).toBeGreaterThan(0);
    expect(world.every((s) => s.tileJson!.tiles![0] === LINES)).toBe(true);
    for (const lon of [-113.3, -113.05, -112.945, -112.8, -112.5])
      for (const lat of [37.1, 37.285, 37.5])
        for (const zoom of [12, 13, 14, 16]) {
          const drawing = [...own, ...world].filter((s) =>
            draws(s, lon, lat, zoom),
          );
          expect(drawing.length, `${lon},${lat} z${zoom}`).toBe(1);
        }
  });

  // Held to the bounds themselves, not to the tiles they touch: MapLibre GL JS
  // cuts overzoomed lines to a source's bounds, and Native may come to.
  // Mutation: cut the bounds in `routeTerrain`'s `sourceOf` to the archive's
  // coverage, and the claimed ground past it has no lines, the world's being
  // cut away there.
  it("draws every tile of the claim past the archive's coverage, online and saved", () => {
    const [, , east] = SIM_UTAH.terrain.contours!.coverage;
    const clip = artifact({
      id: "lines",
      kind: "contours-region",
      logicalKey: SIM_UTAH.terrain.contours!.id,
      sourceType: "vector",
      bbox: [-113.3, 37.0, -112.7, 37.6],
    });
    const claim = contourClaim(SIM_UTAH, SIM_WORLD)!;
    for (const over of [
      {},
      { connectivity: "offline" as const, artifacts: [clip] },
    ]) {
      const own = sources({ region: SIM_UTAH }, over);
      let past = 0;
      for (const [x0, y0, x1, y1] of claim)
        for (const [x, y] of [
          [x0, y0],
          [x1, y0],
          [x0, y1],
          [x1, y1],
        ] as const) {
          const [w, s, e, n] = tileRectBounds(15, [x, y, x, y]);
          const at = [(w + e) / 2, (s + n) / 2] as const;
          if (at[0] > east) past++;
          for (const zoom of [11, 14, 15, 16])
            expect(
              own.some((source) => {
                const [bw, bs, be, bn] = source.tileJson!.bounds!;
                return (
                  draws(source, ...at, zoom) &&
                  at[0] >= bw &&
                  at[0] <= be &&
                  at[1] >= bs &&
                  at[1] <= bn
                );
              }),
              `${at} z${zoom}`,
            ).toBe(true);
        }
      expect(past).toBeGreaterThan(0);
    }
  });

  // Mutations: start `worldContours`' sources at 11 (both the TileJSON's
  // `minzoom` and `layerMinZoom`), or start the
  // region's sources below its claim at 12 (`zz = 12 + i`).
  it("draws the region's own lines at z11, and none of the world's", () => {
    const own = sources({ region: SIM_UTAH });
    const world = sources({ region: SIM_WORLD, beside: SIM_UTAH });
    expect(own.some((s) => draws(s, -112.945, 37.285, 11))).toBe(true);
    for (const lon of [-113.3, -112.945, -112.5])
      expect(world.some((s) => draws(s, lon, 37.285, 11))).toBe(false);
  });

  // Mutations: give the world's lines no saved clip offline (resolve them from
  // no file), or cut them at no hole.
  it("draws the world's lines beside a region from a saved clip offline", () => {
    const clip = artifact({
      id: "world-lines",
      kind: "contours-region",
      logicalKey: SIM_WORLD.terrain.contours!.id,
      sourceType: "vector",
      bbox: [-113.3, 37.0, -112.5, 37.6],
    });
    const world = sources(
      { region: SIM_WORLD, beside: SIM_UTAH },
      { connectivity: "offline", artifacts: [clip] },
    );
    expect(world.length).toBeGreaterThan(0);
    for (const s of world) expect(s.origin).toBe("local");
    expect(world.some((s) => draws(s, -112.6, 37.285, 14))).toBe(true);
    expect(world.some((s) => draws(s, -112.945, 37.285, 14))).toBe(false);
  });

  // Mutations: pass `archive` for `credited` as `routeTerrain`'s archive in the
  // contours case, or leave `contours` out of the `filledBy` condition, and a
  // filled strip is drawn with no credit to the world.
  it("credits the world's heights on filled contours, online and offline", () => {
    const world = SIM_WORLD.terrain.heights!.credit;
    const clip = artifact({
      id: "lines",
      kind: "contours-region",
      logicalKey: SIM_UTAH.terrain.contours!.id,
      sourceType: "vector",
      bbox: [-113.2, 37.1, -112.7, 37.5],
    });
    for (const over of [
      {},
      { connectivity: "offline" as const, artifacts: [clip] },
    ]) {
      const own = sources({ region: SIM_UTAH }, over);
      expect(own.length).toBeGreaterThan(0);
      for (const s of own) expect(s.attribution).toContain(world);
    }
  });

  // Mutation: claim the region's ground whether or not the world has lines
  // (`regionClaim(region, archive, 12)` for `lines` in `routeTerrain`), and
  // NSW's archive is cut up in prod.
  it("leaves a region's source as it is where the world has no lines", () => {
    const plain = resolveMapSource(
      { kind: "terrain", layer: "contours", region: NSW_REGION },
      ctx({ world: EMPTY }),
    );
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ status: "ok", origin: "remote" });
    expect(plain[0]).not.toHaveProperty("tileJson");
    expect(sources({ region: EMPTY, beside: NSW_REGION })).toEqual([]);
  });
});
