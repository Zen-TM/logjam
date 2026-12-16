import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  importContents,
  parseGpx,
  planImport,
  SYSTEM_PLACE_TYPE_IDS,
  type MatchCandidate,
  type PlannedPlace,
} from "@logjam/shared";

// The device edges: the mirror, the outbox and the Way store.
const device = vi.hoisted(() => ({
  places: [] as unknown[],
  saveImportWays: vi.fn(),
  deleteVectorImport: vi.fn(),
  createPlaceLocal: vi.fn(),
  deletePlaceLocal: vi.fn(),
}));
vi.mock("../sync/mirrorStore", () => ({
  listMirrorPlaces: async () => device.places,
}));
vi.mock("../sync/outbox", () => ({
  createPlaceLocal: device.createPlaceLocal,
  deletePlaceLocal: device.deletePlaceLocal,
}));
vi.mock("./vectorImports", () => ({
  saveImportWays: device.saveImportWays,
  deleteVectorImport: device.deleteVectorImport,
}));

const {
  decidePlaces,
  importButtonLabel,
  importResultText,
  matchCandidatesFor,
  resolvePlaces,
  reviewChoiceOf,
  saveImport,
  undoImport,
} = await import("./saveImport");

const MARKER = SYSTEM_PLACE_TYPE_IDS.marker;
const CANYON = SYSTEM_PLACE_TYPE_IDS.canyon;

// -33.5, 150.5 and offsets of it: 0.0027 deg of latitude is about 300 m.
const HERE = { latitude: -33.5, longitude: 150.5 };
const waypoint = (name: string, latitude = -33.5): PlannedPlace => ({
  name,
  latitude,
  longitude: 150.5,
});
const stored = (
  id: string,
  name: string,
  placeTypeId: string,
  extra: object = {},
) => ({
  id,
  name,
  altNames: [],
  ...HERE,
  placeTypeId,
  syncRole: "owner",
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  device.places = [];
  let made = 0;
  device.createPlaceLocal.mockImplementation(async () => `place-${++made}`);
  device.saveImportWays.mockResolvedValue([]);
});

describe("matchCandidatesFor", () => {
  // Mutation: return every Place the user owns, whatever its type.
  it("offers only the user's own Places of the type the import lands in", async () => {
    device.places = [
      stored("a", "Claustral", CANYON),
      stored("b", "Claustral", MARKER),
      stored("c", "Claustral", MARKER, { syncRole: "shared" }),
    ];
    expect((await matchCandidatesFor(MARKER)).map((c) => c.id)).toEqual(["b"]);
    expect(await matchCandidatesFor("a-new-type")).toEqual([]);
  });
});

describe("decidePlaces", () => {
  const candidates: MatchCandidate[] = [
    { id: "anchor", name: "Anchor", altNames: [], ...HERE },
  ];

  // Mutation: treat every non-"none" match as "review".
  it.each([
    ["Anchor", -33.5, "existing"],
    ["Campfire", -33.5, "create"],
    // Exact name, 4 km away: could be another Anchor, so the user is asked.
    ["Anchor", -33.536, "review"],
  ])("%s at %d is %s", (name, latitude, kind) => {
    const [decision] = decidePlaces([waypoint(name, latitude)], candidates);
    expect(decision.kind).toBe(kind);
  });

  // Mutation: give every review row sameByDefault: true.
  it("starts a review row on Same as only when the coordinates agree", () => {
    const [near, far] = decidePlaces(
      // "Ancor" is a typo of "Anchor": it needs a question, 300 m or 4 km out.
      [waypoint("Ancor", -33.4973), waypoint("Anchor", -33.536)],
      candidates,
    );
    if (near.kind !== "review" || far.kind !== "review")
      throw new Error("expected two reviews");
    expect(reviewChoiceOf(near, undefined)).toBe("same");
    expect(reviewChoiceOf(far, undefined)).toBe("new");
    expect(reviewChoiceOf(near, "new")).toBe("new");
  });

  // Mutation: decide once per distinct name.
  it("decides each waypoint on its own, even when names repeat", () => {
    const anchors = [
      waypoint("Anchor", -33.5),
      waypoint("Anchor", -33.5),
      waypoint("Anchor", -33.536),
      waypoint("Anchor", -34.5),
    ];
    expect(decidePlaces(anchors, candidates).map((d) => d.kind)).toEqual([
      "existing",
      "existing",
      "review",
      "review",
    ]);
    // With nothing of the type to match, every one is its own new Place.
    const all = decidePlaces(anchors, []);
    expect(all.map((d) => d.kind)).toEqual([
      "create",
      "create",
      "create",
      "create",
    ]);
    expect(resolvePlaces(all, {}).create).toHaveLength(4);
  });
});

describe("resolvePlaces", () => {
  // Mutation: count a review row answered "same" as a new Place.
  it("creates what is new, and counts what was already there", () => {
    const candidates: MatchCandidate[] = [
      { id: "x", name: "Anchor", altNames: [], ...HERE },
    ];
    const decisions = decidePlaces(
      [
        waypoint("Anchor"),
        waypoint("Campfire"),
        waypoint("Anchor", -33.536),
        waypoint("Anchor", -33.537),
      ],
      candidates,
    );
    expect(resolvePlaces(decisions, {})).toEqual({
      create: [
        waypoint("Campfire"),
        waypoint("Anchor", -33.536),
        waypoint("Anchor", -33.537),
      ],
      existing: 1,
    });
    expect(resolvePlaces(decisions, { 2: "same" })).toMatchObject({
      existing: 2,
      create: [waypoint("Campfire"), waypoint("Anchor", -33.537)],
    });
  });
});

const GPX = `<?xml version="1.0"?><gpx version="1.1">
  <wpt lat="-33.5" lon="150.5"><name>Anchor</name></wpt>
  <wpt lat="-33.6" lon="150.6"><name>Anchor</name></wpt>
  <trk><name>One</name><trkseg><trkpt lat="-33.5" lon="150.4"></trkpt><trkpt lat="-33.51" lon="150.41"></trkpt></trkseg></trk>
  <trk><name>Two</name><trkseg><trkpt lat="-33.6" lon="150.5"></trkpt><trkpt lat="-33.61" lon="150.51"></trkpt></trkseg></trk>
</gpx>`;

describe("saveImport", () => {
  const preview = {
    contents: importContents(parseGpx(GPX)),
    baseName: "trip",
  } as never;
  const plan = planImport(
    importContents(parseGpx(GPX)),
    { ways: "perTrack", waypoints: "places" },
    "trip",
  );

  // Mutation: create the Places under the Marker type whatever was chosen.
  it("saves the planned Ways, then each Place under the chosen type", async () => {
    device.saveImportWays.mockResolvedValue([{ id: "w1" }, { id: "w2" }]);
    const result = await saveImport({
      preview,
      plan,
      placeTypeId: CANYON,
      create: plan.places,
      existing: 3,
    });
    expect(device.saveImportWays).toHaveBeenCalledWith(preview, plan.ways);
    expect(device.createPlaceLocal.mock.calls.map(([draft]) => draft)).toEqual([
      {
        name: "Anchor",
        latitude: -33.5,
        longitude: 150.5,
        placeTypeId: CANYON,
      },
      {
        name: "Anchor",
        latitude: -33.6,
        longitude: 150.6,
        placeTypeId: CANYON,
      },
    ]);
    expect(result).toMatchObject({
      placeIds: ["place-1", "place-2"],
      existing: 3,
    });
    expect(result.ways).toHaveLength(2);
  });

  // Mutation: leave the catch out of saveImport.
  it("leaves nothing behind when a Place can't be saved", async () => {
    device.saveImportWays.mockResolvedValue([{ id: "w1" }]);
    device.createPlaceLocal
      .mockResolvedValueOnce("place-1")
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(
      saveImport({
        preview,
        plan,
        placeTypeId: MARKER,
        create: plan.places,
        existing: 0,
      }),
    ).rejects.toThrow("disk full");
    expect(device.deletePlaceLocal.mock.calls).toEqual([["place-1"]]);
    expect(device.deleteVectorImport.mock.calls).toEqual([["w1"]]);
  });
});

describe("undoImport", () => {
  // Mutation: delete every Place of the type, not the ids the import made.
  it("deletes what the import made and nothing else", async () => {
    device.places = [stored("older", "Anchor", MARKER)];
    await undoImport({
      ways: [{ id: "w1" }, { id: "w2" }] as never,
      placeIds: ["p1", "p2"],
      existing: 4,
    });
    expect(device.deletePlaceLocal.mock.calls).toEqual([["p1"], ["p2"]]);
    expect(device.deleteVectorImport.mock.calls).toEqual([["w1"], ["w2"]]);
  });
});

describe("what the user is told", () => {
  // Mutation: word a Way and Place import alike as "Import 2 Ways".
  it("names what the Import button will do", () => {
    expect(importButtonLabel(3, 28)).toBe("Import 3 Ways and 28 Places");
    expect(importButtonLabel(1, 0)).toBe("Import 1 Way");
    expect(importButtonLabel(0, 1)).toBe("Import 1 Place");
  });

  // Mutation: drop the already-there sentence from importResultText.
  it("keeps today's line for one Way, and counts what was already there", () => {
    const way = { id: "w", name: "Ridge" } as never;
    expect(importResultText({ ways: [way], placeIds: [], existing: 0 })).toBe(
      "“Ridge” is saved under Imports.",
    );
    expect(
      importResultText({ ways: [way], placeIds: ["a", "b"], existing: 3 }),
    ).toBe("Imported 1 Way and 2 Places. 3 were already in your Places.");
    expect(importResultText({ ways: [], placeIds: [], existing: 1 })).toBe(
      "Nothing new to import. 1 was already in your Places.",
    );
  });
});
