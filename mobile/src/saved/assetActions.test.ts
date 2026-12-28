import { afterEach, describe, expect, it, vi } from "vitest";

// `vi.mock` is hoisted above these by the transform, so the descriptor still
// loads against the stubs below.
import {
  deleteLabel,
  geoPdfActions,
  remoteTrackActions,
  routeActions,
  trackActions,
  vectorImportActions,
} from "./assetActions";
import { WAY_SHARE_VERB } from "@logjam/shared";
import { updateTrack, type Track } from "../tracks/tracksDb";
import {
  linkStandaloneMediaLocal,
  recolourStandaloneMediaLocal,
  renameStandaloneMediaLocal,
} from "../sync/mediaUpload";
import { exportRecordingFile } from "../tracks/recordingFile";
import type { MirrorMedia, MirrorRoute } from "../sync/mirrorStore";
import type { VectorImport } from "../imports/importsDb";
import type { GeoPdfImport } from "../geopdf/geoPdfImportsDb";

// The descriptor's own modules all reach SQLite / the filesystem; this test is
// about which verbs the descriptor OFFERS, so they are stubbed wholesale.
vi.mock("../geopdf/importPipeline", () => ({ deleteGeoPdfImport: vi.fn() }));
vi.mock("../geopdf/geoPdfImportsDb", () => ({ updateGeoPdfImport: vi.fn() }));
vi.mock("../imports/importsDb", () => ({}));
vi.mock("../imports/vectorImports", () => ({ deleteVectorImport: vi.fn() }));
vi.mock("../tracks/sensorLog", () => ({ deleteSensorLog: vi.fn() }));
vi.mock("../tracks/tracksDb", () => ({
  deleteTrack: vi.fn(),
  listTrackPoints: vi.fn(),
  updateTrack: vi.fn(),
}));
vi.mock("../sync/outbox", () => ({
  createRouteLocal: vi.fn(),
  deleteRouteLocal: vi.fn(),
  updateRouteLocal: vi.fn(),
}));
vi.mock("../fileExport", () => ({
  exportTrack: vi.fn(),
  exportStoredFile: vi.fn(),
}));
vi.mock("../tracks/recordingFile", () => ({ exportRecordingFile: vi.fn() }));
vi.mock("../sync/mediaUpload", () => ({
  attachMediaLocal: vi.fn(),
  deleteMediaLocal: vi.fn(),
  linkStandaloneMediaLocal: vi.fn(),
  recolourStandaloneMediaLocal: vi.fn(),
  renameStandaloneMediaLocal: vi.fn(),
}));
vi.mock("../sync/mirrorStore", () => ({ getMediaById: vi.fn() }));
vi.mock("../sync/mediaCache", () => ({ ensureDisplayCached: vi.fn() }));
// Both reach expo-file-system, whose Flow sources vitest cannot parse — the
// same wall shareRowSubtitle.ts and map/elevationSources.ts were split out to
// stay behind.
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: vi.fn(),
  writeAsStringAsync: vi.fn(),
}));
vi.mock("../offline/localStores", () => ({
  scratchFileUri: vi.fn(async (name: string) => `file:///scratch/${name}`),
}));

vi.mock("../sharing/removeShare", () => ({ removeSharedEntity: vi.fn() }));

const route = (syncRole: "owner" | "shared", placeId: string | null = null) =>
  ({
    id: "r1",
    name: "Creek",
    placeId,
    points: [
      [150.1, -33.5],
      [150.2, -33.6],
    ],
    syncRole,
  }) as unknown as MirrorRoute;

// The API's route DELETE and PATCH are owner-only, so a write verb
// offered on a shared row removes it locally, parks the push as `blocked` and
// lets the next delta pull put it back. Absence of the verb is what every
// surface reads — the map sheet, the Saved overflow and the multi-select all
// branch on it — so it is the descriptor, not each screen, that must withhold.
describe("assetActions ownership", () => {
  it("gives an owned route every write verb", () => {
    const actions = routeActions(route("owner"));
    expect(actions.delete).toBeDefined();
    expect(actions.rename).toBeDefined();
    expect(actions.editableRouteId).toBe("r1");
  });

  it("withholds every write verb on a shared route, and keeps the read ones", () => {
    const actions = routeActions(route("shared"));
    expect(actions.delete).toBeUndefined();
    expect(actions.rename).toBeUndefined();
    expect(actions.editableRouteId).toBeUndefined();
    // Still viewable: a sharee can fly to it, which is the whole point of it
    // being on their phone.
    expect(actions.locatable).toBe(true);
  });

  // `sharedWithYou` is the descriptor's own statement that someone else owns
  // this, and it must agree with the verbs beside it: a row that claims to be
  // shared while offering a write verb is one the API will refuse, and one that
  // withholds the write verbs without the flag is a row the surfaces cannot
  // tell from an owned one. The second case is not hypothetical — a shared
  // LiDAR topo did exactly that, because the screens read "no delete
  // descriptor" as the proxy for shared, and a topo's delete is device-local.
  it.each([["route", routeActions(route("shared"))]])(
    "flags a shared %s and withholds every write verb with it",
    (_kind, actions) => {
      expect(actions.sharedWithYou).toBe(true);
      expect(actions.share).toBeUndefined();
      expect(actions.rename).toBeUndefined();
      expect(actions.delete).toBeUndefined();
    },
  );

  it.each([["route", routeActions(route("owner"))]])(
    "leaves the flag off an owned %s, which keeps its verbs",
    (_kind, actions) => {
      expect(actions.sharedWithYou).toBeUndefined();
      expect(actions.share).toBeDefined();
      expect(actions.delete).toBeDefined();
    },
  );
});

// An import's export rows decide WHICH FILE the user gets back, and getting it
// wrong hands them a lossy GeoJSON while the row says "original". The three
// cases differ only in the stored source, so they are easy to conflate.
describe("vectorImportActions exports", () => {
  const imported = (sourcePath: string | null) =>
    ({
      id: "i1",
      name: "Kanangra",
      path: "/data/imports/i1.geojson",
      sourcePath,
      bbox: [150, -34, 151, -33],
    }) as unknown as VectorImport;

  it("offers the original plus the derived GeoJSON for a GPX source", () => {
    const titles = vectorImportActions(
      imported("/data/imports/i1-source.gpx"),
    ).exports?.map((option) => option.title);
    expect(titles).toEqual(["Export original (GPX)", "Export as GeoJSON"]);
  });

  it("names the original by its own format, not the import's", () => {
    const titles = vectorImportActions(
      imported("/data/imports/i1-source.kml"),
    ).exports?.map((option) => option.title);
    expect(titles).toEqual(["Export original (KML)", "Export as GeoJSON"]);
  });

  it("collapses to one row when the source WAS GeoJSON", () => {
    const titles = vectorImportActions(
      imported("/data/imports/i1-source.geojson"),
    ).exports?.map((option) => option.title);
    expect(titles).toEqual(["Export as GeoJSON"]);
  });

  it("offers GeoJSON only when no original was kept", () => {
    // When no original was retained, it must still export GeoJSON
    // rather than showing a button that reads back a file that isn't there.
    const titles = vectorImportActions(imported(null)).exports?.map(
      (option) => option.title,
    );
    expect(titles).toEqual(["Export as GeoJSON"]);
  });
});

const track = (pointCount: number) =>
  ({
    id: "t1",
    name: "Kanangra",
    pointCount,
    startedAt: "2026-08-22T00:00:00.000Z",
  }) as unknown as Track;

const importRow = (overrides: Partial<VectorImport> = {}) =>
  ({
    id: "i1",
    name: "Roundtrip",
    path: "/imports/i1.geojson",
    sourcePath: "/imports/i1-source.gpx",
    featureCount: 2,
    sizeBytes: 673,
    createdAt: "2026-08-22T00:00:00.000Z",
    sentBy: null,
    ...overrides,
  }) as unknown as VectorImport;

// WHICH KIND GETS WHICH VERB, as a table.
//
// This exists because the verb matrix has now broken twice in a way no other
// test could see: a Share verb wired into one of four render sites shipped
// invisible, and a track's "Send a copy" was reported missing from the UI
// while the descriptor had it all along. The descriptor is the single source
// every surface reads, so the matrix belongs here — a surface that fails to
// render a verb is a separate bug, but a descriptor that never offers one
// makes every surface wrong at once.
//
// The two verbs are NOT interchangeable and the table is the place that says
// so: `share` is a live, revocable view of a server-backed row; `sendCopy`
// hands over a file for good.
describe("the share / send-a-copy verb matrix", () => {
  // Load-bearing for the share row's "Needs to sync first" gate, and not
  // obviously so. SavedScreen builds ONE props object from
  // `useShareRowProps(online, share?.entityId)` and spreads it onto both the
  // Share row and the Send-a-copy row. That is only safe while no descriptor
  // offers both: a kind that did would have its working copy verb dimmed by
  // its own unsynced share id, and a copy needs no server row at all.
  //
  // A comment in SavedScreen says this; a comment is not a check.
  it("never gives one kind BOTH verbs", () => {
    const descriptors = [
      routeActions(route("owner")),
      vectorImportActions(importRow()),
      trackActions(track(2)),
    ];
    for (const descriptor of descriptors) {
      expect(descriptor.share != null && descriptor.sendCopy != null).toBe(
        false,
      );
    }
  });

  // Parity with Logjam Web, which reads the same declaration in wayActions.ts.
  // Mutation: set `track: "share"` in WAY_SHARE_VERB → red here and on Web.
  it("agrees with WAY_SHARE_VERB, the rule both clients share", () => {
    const descriptors = {
      route: routeActions(route("owner")),
      track: trackActions(track(3)),
      import: vectorImportActions(importRow()),
    };
    for (const [kind, actions] of Object.entries(descriptors)) {
      const verb = WAY_SHARE_VERB[kind as keyof typeof WAY_SHARE_VERB];
      expect(actions.share != null, kind).toBe(verb === "share");
      expect(actions.sendCopy != null, kind).toBe(verb === "sendCopy");
    }
  });

  it("gives an owned route Share, and never sendCopy", () => {
    for (const actions of [routeActions(route("owner"))]) {
      expect(actions.share).toBeDefined();
      // A route is a synced row, not a file — there is nothing to hand over.
      expect(actions.sendCopy).toBeUndefined();
    }
  });

  it("withholds Share on a route shared WITH this user", () => {
    // The API's share endpoint is owner-only; offering it would 403.
    expect(routeActions(route("shared")).share).toBeUndefined();
  });

  it("gives a recording Send a copy, and never Share", () => {
    const actions = trackActions(track(3));
    expect(actions.sendCopy).toBeDefined();
    expect(actions.sendCopy?.sourceKind).toBe("track");
    // A recording is device-local: there is no server row to grant a view of.
    expect(actions.share).toBeUndefined();
  });

  it("withholds Send a copy on an empty recording", () => {
    // Nothing to serialise — a zero-point GPX is not worth a friend's tap.
    expect(trackActions(track(0)).sendCopy).toBeUndefined();
  });

  it("gives an import with its original bytes Send a copy, and never Share", () => {
    const actions = vectorImportActions(importRow());
    expect(actions.sendCopy).toBeDefined();
    expect(actions.sendCopy?.sourceKind).toBe("import");
    expect(actions.share).toBeUndefined();
  });

  it("withholds Send a copy on an import with no retained original", () => {
    // Pre-retention rows degrade to GeoJSON-only export rather than sending a
    // derivation the sender never chose (GPX → GeoJSON is lossy).
    expect(
      vectorImportActions(importRow({ sourcePath: null })).sendCopy,
    ).toBeUndefined();
  });

  // A place's route slot takes TRACK media and nothing else, so this verb has
  // a narrower gate than Send a copy over the very same file — the row that can
  // only fail is absent, not offered (DESIGN.md).
  it("gives EVERY import Link to a place — attaching links the row", () => {
    for (const sourcePath of [
      "/imports/i1-source.gpx",
      "/imports/i1-source.kml",
      // GeoJSON is an accepted track format: a place's way may be any format
      // an import may be.
      "/imports/i1-source.geojson",
      // No bytes on this phone at all: a file that synced from another device
      // and has not been downloaded here. Linking is a row change, so there is
      // nothing for it to need locally.
      null,
    ]) {
      expect(
        vectorImportActions(importRow({ sourcePath })).attachToPlace,
      ).toBeDefined();
    }
  });

  it("never offers Link to a place on the kinds that are not files", () => {
    expect(routeActions(route("owner")).attachToPlace).toBeUndefined();
  });

  // Mutation: withhold it from a recording, and TrackOptionsSheet loses "Link
  // to a place".
  it("offers it on a recording with a line, beside Create route from this", () => {
    expect(trackActions(track(3)).attachToPlace).toBeDefined();
    expect(trackActions(track(3)).createRouteFrom).toBeDefined();
    expect(trackActions(track(1)).attachToPlace).toBeUndefined();
  });

  // "Log a trip" attaches the recording as a GPX, which needs a line to write.
  // Parity with Logjam Web, whose wayActions.test.ts checks the same verb on a
  // track's row and page. Mutation: offer it on every track.
  it("offers Log a trip on a recording with a line, and not on a dot", () => {
    expect(trackActions(track(3)).logTrip).toMatchObject({
      name: "Kanangra",
      needsConnection: false,
    });
    expect(trackActions(track(2)).logTrip).toBeDefined();
    expect(trackActions(track(1)).logTrip).toBeUndefined();
    expect(trackActions(track(0)).logTrip).toBeUndefined();
  });

  // Once a trip has been logged from a recording, the offer is spent. Parity
  // with Logjam Web's wayActions.test.ts. Mutation: drop the `loggedTrackIds`
  // test from either action builder, and the offer comes back.
  it("stops offering Log a trip on a recording a trip was logged from", () => {
    const logged = new Set(["m1"]);
    expect(
      trackActions({ ...track(3), mediaId: "m1" }, logged).logTrip,
    ).toBeUndefined();
    // Another recording's trip, or a recording with no account copy yet.
    expect(
      trackActions({ ...track(3), mediaId: "m2" }, logged).logTrip,
    ).toBeDefined();
    expect(
      trackActions({ ...track(3), mediaId: null }, logged).logTrip,
    ).toBeDefined();
    const file = {
      id: "m1",
      filename: "Creek.gpx",
      displayName: "Creek",
      mediaType: "application/gpx+xml",
      origin: "track",
      metadata: {},
      localDisplayPath: null,
    } as unknown as Parameters<typeof remoteTrackActions>[0];
    expect(remoteTrackActions(file, logged).logTrip).toBeUndefined();
    expect(remoteTrackActions(file, new Set()).logTrip).toBeDefined();
  });

  // A recording made on another device is in the account as a file, and goes
  // into a trip like one made here; with its bytes off the phone it needs a
  // connection to attach. Mutation: drop `logTrip` from `remoteTrackActions`.
  it("offers Log a trip on a recording made elsewhere, and says when it needs a connection", () => {
    const file = (localDisplayPath: string | null) =>
      ({
        id: "m1",
        filename: "Creek.gpx",
        displayName: "Creek",
        mediaType: "application/gpx+xml",
        origin: "track",
        metadata: { startedAt: "2026-03-14T20:30:00.000Z" },
        localDisplayPath,
      }) as unknown as Parameters<typeof remoteTrackActions>[0];
    expect(remoteTrackActions(file(null)).logTrip).toMatchObject({
      name: "Creek",
      startedAt: "2026-03-14T20:30:00.000Z",
      needsConnection: true,
    });
    expect(
      remoteTrackActions(file("file:///cache/m1.display")).logTrip
        ?.needsConnection,
    ).toBe(false);
  });

  // Its file is already in the account, so no download and no prepare step.
  // Mutation: drop `attachToPlace` from `remoteTrackActions`, or its
  // point-count floor.
  it("links a recording made elsewhere to a place, if it has a line", async () => {
    const file = (pointCount: number) =>
      ({
        id: "m1",
        metadata: { pointCount },
        localDisplayPath: null,
      }) as unknown as Parameters<typeof remoteTrackActions>[0];
    const actions = remoteTrackActions(file(2));
    expect(actions.prepareAttach).toBeUndefined();
    await actions.attachToPlace?.("p1", "old");
    expect(linkStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "m1",
      "p1",
      "old",
    );
    expect(remoteTrackActions(file(1)).attachToPlace).toBeUndefined();
  });

  // Mutation: drop `setColor` or `exports` from `remoteTrackActions`.
  it("recolours and exports a recording made elsewhere, under its current name", async () => {
    const file = {
      id: "m1",
      filename: "old.gpx",
      displayName: "Creek",
      metadata: {},
      localDisplayPath: null,
    } as unknown as Parameters<typeof remoteTrackActions>[0];
    const actions = remoteTrackActions(file);
    await actions.setColor?.("#3cb44b");
    expect(recolourStandaloneMediaLocal).toHaveBeenCalledExactlyOnceWith(
      "m1",
      "#3cb44b",
    );
    for (const option of actions.exports ?? []) await option.run();
    expect(vi.mocked(exportRecordingFile).mock.calls).toEqual([
      [file, "Creek", "gpx"],
      [file, "Creek", "kml"],
    ]);
  });

  it("offers setColor on trackActions and updates track color", async () => {
    const { updateTrack } = await import("../tracks/tracksDb");
    const t = {
      ...track(3),
      id: "track-123",
      color: "#e6194b",
    } as unknown as Track;
    const actions = trackActions(t);
    expect(actions.setColor).toBeDefined();
    await actions.setColor?.("#3cb44b");
    expect(updateTrack).toHaveBeenCalledWith("track-123", { color: "#3cb44b" });
  });

  // The recipient's own verb, and the one rule that decides whether it exists
  // at all: a share held DIRECTLY is theirs to hand back, one seen only because
  // a place was shared with them is not — dropping the (nonexistent) share row
  // would 404, and offering it would promise a removal the next pull undoes.
  it("offers Remove on a route shared directly, with no place named", () => {
    const actions = routeActions(route("shared"), [
      { id: "c1", name: "Ranon" },
    ]);
    expect(actions.removeShare).toBeDefined();
    expect(actions.sharedViaPlaceIds).toBeUndefined();
    expect(actions.removeShare?.confirmTitle).toBe("Remove shared route?");
    // Not a delete: the owner keeps theirs, so the copy must not threaten one.
    expect(actions.removeShare?.confirmBody).not.toMatch(/delete|permanent/i);
  });

  it("points a place-inherited route at its place instead of offering Remove", () => {
    const actions = routeActions(route("shared", "c1"), [
      { id: "c1", name: "Ranon" },
    ]);
    expect(actions.removeShare).toBeUndefined();
    expect(actions.sharedViaPlaceIds).toEqual(["c1"]);
  });

  it("treats a link to a place the user cannot see as no link at all", () => {
    // The place exists for its owner; this user was given only the route.
    const actions = routeActions(route("shared", "c9"), [
      { id: "c1", name: "Ranon" },
    ]);
    expect(actions.removeShare).toBeDefined();
    expect(actions.sharedViaPlaceIds).toBeUndefined();
  });

  it("offers neither on an owned route, whatever it is linked to", () => {
    const actions = routeActions(route("owner", "c1"), [
      { id: "c1", name: "Ranon" },
    ]);
    expect(actions.removeShare).toBeUndefined();
    expect(actions.sharedViaPlaceIds).toBeUndefined();
  });

  it("says nothing about shares when the caller passed no place list", () => {
    // The surfaces that only want a bbox or an export get what they always got
    // — silence, rather than a Remove derived from a list they never sent.
    const actions = routeActions(route("shared"));
    expect(actions.removeShare).toBeUndefined();
    expect(actions.sharedViaPlaceIds).toBeUndefined();
  });

  it("never offers Remove on something the user owns", () => {
    expect(
      routeActions(route("owner"), [{ id: "c1", name: "Ranon" }]).removeShare,
    ).toBeUndefined();
  });

  it("revokes through the one online path, not through the outbox", async () => {
    const { removeSharedEntity } = await import("../sharing/removeShare");
    await routeActions(route("shared"), []).removeShare?.run();
    expect(removeSharedEntity).toHaveBeenCalledWith("route", "r1");
  });

  it("passes track.color to createRouteLocal in createRouteFrom", async () => {
    const { createRouteLocal } = await import("../sync/outbox");
    const { listTrackPoints } = await import("../tracks/tracksDb");
    vi.mocked(listTrackPoints).mockResolvedValueOnce([
      { lon: 150.1, lat: -33.5, ele: 100, time: "2026-08-22T00:00:00Z" },
      { lon: 150.2, lat: -33.6, ele: 100, time: "2026-08-22T00:01:00Z" },
    ] as never);
    const t = {
      ...track(2),
      name: "My Track",
      color: "#911eb4",
    } as unknown as Track;
    const actions = trackActions(t);
    await actions.createRouteFrom?.();
    expect(createRouteLocal).toHaveBeenCalledWith(
      expect.objectContaining({
        color: "#911eb4",
        name: "My Track (route)",
      }),
    );
  });
});

describe("a route made from a recording", () => {
  afterEach(() => {
    delete (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE;
  });

  // Mutation: write the default name as a plain template, `${track.name} (route)`.
  it("is named in the language in use when it is made", async () => {
    (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE = "en-XA";
    const { createRouteLocal } = await import("../sync/outbox");
    const { listTrackPoints } = await import("../tracks/tracksDb");
    vi.mocked(createRouteLocal).mockClear();
    vi.mocked(listTrackPoints).mockResolvedValueOnce([
      { lon: 150.1, lat: -33.5, ele: 100, time: "2026-08-22T00:00:00Z" },
      { lon: 150.2, lat: -33.6, ele: 100, time: "2026-08-22T00:01:00Z" },
    ] as never);
    const recording = { ...track(2), name: "My Track" } as unknown as Track;
    await trackActions(recording).createRouteFrom?.();
    const [made] = vi.mocked(createRouteLocal).mock.calls[0]!;
    expect(made.name).toMatch(/My Track/);
    expect(made.name).not.toContain("(route)");
  });
});

describe("deleting a recording", () => {
  // Mutation: delete the local track before the media row.
  it("keeps the local track when deleting its backup fails, so it can be retried", async () => {
    const { getMediaById } = await import("../sync/mirrorStore");
    const { deleteMediaLocal } = await import("../sync/mediaUpload");
    const { deleteTrack } = await import("../tracks/tracksDb");
    vi.mocked(deleteTrack).mockClear();
    vi.mocked(getMediaById).mockResolvedValueOnce({ id: "m1" } as never);
    vi.mocked(deleteMediaLocal).mockRejectedValueOnce(new Error("offline"));

    const recording = { ...track(3), mediaId: "m1" } as unknown as Track;
    await expect(trackActions(recording).delete?.run()).rejects.toThrow();
    expect(deleteTrack).not.toHaveBeenCalled();
  });
});

// A delete that reaches the account must not read as a local one, and the
// descriptor has to say which it is: `synced` is required, so a new kind
// cannot default into the device-only wording. Mutation: drop `synced` from
// any one of these descriptors (tsc catches the type, this the value).
describe("delete reach, for every descriptor", () => {
  const remote = {
    id: "m1",
    filename: "Creek.gpx",
    displayName: "Creek",
    mediaType: "application/gpx+xml",
    origin: "track",
    metadata: {},
  } as unknown as Parameters<typeof remoteTrackActions>[0];
  const geoPdf = {
    id: "g1",
    label: "Kanangra map",
    state: "ready",
    dirPath: "/g1",
  } as unknown as GeoPdfImport;

  it.each([
    ["GeoPDF", false, "Delete from device", geoPdfActions(geoPdf).delete],
    ["import", true, "Delete", vectorImportActions(importRow()).delete],
    [
      "recording from elsewhere",
      true,
      "Delete",
      remoteTrackActions(remote).delete,
    ],
    ["recording made here", true, "Delete", trackActions(track(5)).delete],
    ["owned route", true, "Delete", routeActions(route("owner")).delete],
  ])("%s: synced=%s, row reads %s", (_kind, synced, label, removal) => {
    expect(removal?.synced).toBe(synced);
    expect(deleteLabel(removal!)).toBe(label);
  });

  it("names the file in the import's confirm", () => {
    expect(vectorImportActions(importRow()).delete!.confirmTitle).toBe(
      `Delete ${importRow().name}?`,
    );
  });

  it("says from device for a device-only group", () => {
    expect(deleteLabel({ synced: false })).toBe("Delete from device");
    expect(deleteLabel({ synced: false }, 3)).toBe("Delete all from device");
  });
});

describe("another phone's recording", () => {
  // Mutation: drop `recorded` from `remoteTrackActions`.
  it("says when it started", () => {
    const file = {
      id: "m1",
      origin: "track",
      metadata: { startedAt: new Date(2026, 2, 15, 9, 5).toISOString() },
    } as unknown as Parameters<typeof remoteTrackActions>[0];
    expect(remoteTrackActions(file).recorded).toMatch(/^Recorded 15 Mar 2026/);
  });
});

describe("renaming or recolouring a recording", () => {
  // Mutation: rename the phone's row only, and the account keeps the old name.
  it("renames its backup in the account too", async () => {
    await trackActions({ id: "t1", mediaId: "m1" } as Track).rename!("Creek");
    expect(updateTrack).toHaveBeenCalledWith("t1", { name: "Creek" });
    expect(renameStandaloneMediaLocal).toHaveBeenCalledWith("m1", "Creek");
  });

  // Mutation: recolour the phone's row only.
  it("recolours it too", async () => {
    const actions = trackActions({ id: "t1", mediaId: "m1" } as Track);
    await actions.setColor!("#3cb44b");
    expect(updateTrack).toHaveBeenCalledWith("t1", { color: "#3cb44b" });
    expect(recolourStandaloneMediaLocal).toHaveBeenCalledWith("m1", "#3cb44b");
  });
});

describe("a delete that takes a place's route", () => {
  const places = [{ id: "c1", name: "Ranon" }];
  const file = (linkedId: string | null) =>
    ({
      id: "m1",
      displayName: "Creek",
      filename: "Creek.gpx",
      linkedType: linkedId ? "place" : null,
      linkedId,
      metadata: {},
    }) as unknown as MirrorMedia;
  const imported = (linkedPlaceId: string | null) =>
    ({
      id: "i1",
      name: "Creek",
      sourcePath: null,
      linkedPlaceId,
    }) as unknown as VectorImport;
  const recorded = { ...track(3), mediaId: "m1" } as Track;
  const deletes = (placeId: string | null, seen = places) => [
    routeActions(route("owner", placeId), seen).delete!,
    vectorImportActions(imported(placeId), seen).delete!,
    remoteTrackActions(file(placeId), undefined, seen).delete!,
    trackActions(recorded, undefined, seen, [file(placeId)]).delete!,
  ];

  // Mutation: drop `losingRouteOf` from any one of the four descriptors.
  it("names the place, for every kind of way", () => {
    for (const removal of deletes("c1")) {
      expect(removal.confirmBody).toMatch(/ Ranon will lose this route\.$/);
      expect(removal.routeOf).toBe("Ranon");
    }
  });

  // Mutation: fall back to a generic noun when the name is not at hand.
  it("says nothing for a way on no place, or on one this phone cannot see", () => {
    for (const removal of [...deletes(null), ...deletes("c1", [])]) {
      expect(removal.confirmBody).not.toContain("will lose this route");
      expect(removal.routeOf).toBeUndefined();
    }
  });
});
