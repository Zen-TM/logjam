import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  importContents,
  parseGpx,
  planImport,
  SYSTEM_PLACE_TYPE_IDS,
  WAY_IMPORT,
  type MatchCandidate,
  type PlannedPlace,
} from "@logjam/shared";

// The device edges: the mirror, the outbox and the Way store.
const device = vi.hoisted(() => ({
  places: [] as unknown[],
  listMirrorPlaces: vi.fn(),
  saveImportWays: vi.fn(),
  deleteVectorImport: vi.fn(),
  createPlaceLocal: vi.fn(),
  deletePlaceLocal: vi.fn(),
  updatePlaceLocal: vi.fn(),
}));
vi.mock("../sync/mirrorStore", () => ({
  listMirrorPlaces: device.listMirrorPlaces,
  getMirrorPlace: async (id: string) =>
    (device.places as { id: string }[]).find((p) => p.id === id) ?? null,
}));
vi.mock("../sync/outbox", () => ({
  createPlaceLocal: device.createPlaceLocal,
  deletePlaceLocal: device.deletePlaceLocal,
  updatePlaceLocal: device.updatePlaceLocal,
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000099",
}));
// The real notifies, without the native databases under them.
vi.mock("expo-sqlite", () => ({}));
vi.mock("../offline/registryDb", () => ({}));
vi.mock("../customFields/fieldDefsStore", () => ({
  loadFieldDefs: async () => [],
}));
vi.mock("./vectorImports", () => ({
  saveImportWays: device.saveImportWays,
  deleteVectorImport: device.deleteVectorImport,
}));

const {
  createLiveImport,
  decidePlaces,
  importBbox,
  importResultText,
  matchCandidatesFor,
  resolvePlaces,
  reviewChoiceOf,
  saveImport,
  undoImport,
  undoResultText,
} = await import("./saveImport");

const { notifyMirrorChanged, onMirrorChanged, withOneMirrorNotify } =
  await import("../sync/syncDb");

const { notifyImportsChanged, onImportsChanged } = await import("./importsDb");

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
  device.listMirrorPlaces.mockImplementation(async () => device.places);
  let made = 0;
  device.createPlaceLocal.mockImplementation(async () => `place-${++made}`);
  device.saveImportWays.mockResolvedValue([]);
  device.deletePlaceLocal.mockReset();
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
      same: [{ placeId: "x", place: waypoint("Anchor") }],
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
    device.saveImportWays.mockResolvedValue([
      { id: "w1", bbox: [150.5, -33.6, 150.6, -33.5] },
      { id: "w2", bbox: [150.5, -33.6, 150.6, -33.5] },
    ]);
    const result = await saveImport({
      preview,
      plan,
      placeTypeId: CANYON,
      create: plan.places,
      same: [1, 2, 3].map(() => ({ placeId: "gone", place: plan.places[0] })),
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
      bbox: [150.5, -33.6, 150.6, -33.5],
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
        same: [],
      }),
    ).rejects.toThrow("disk full");
    expect(device.deletePlaceLocal.mock.calls).toEqual([["place-1"]]);
    expect(device.deleteVectorImport.mock.calls).toEqual([["w1"]]);
  });
});

describe("a waypoint that is a Place already", () => {
  const preview = { contents: { tracks: [], waypoints: [] } } as never;
  const noted = (notes: string, altNames?: string[]): PlannedPlace => ({
    ...waypoint("Anchor"),
    notes,
    ...(altNames && { altNames }),
  });
  const addTo = (placeId: string, place: PlannedPlace) =>
    saveImport({
      preview,
      plan: { ways: [], places: [], points: [] },
      placeTypeId: MARKER,
      create: [],
      same: [{ placeId, place }],
    });
  const mirror = (id: string) =>
    (device.places as { id: string }[]).find((p) => p.id === id)!;

  beforeEach(() => {
    device.updatePlaceLocal.mockImplementation(
      async (id: string, fields: object) => {
        Object.assign(mirror(id), fields);
      },
    );
  });

  // Mutation: skip addToSamePlaces, write the file's notes over the Place's, or
  // drop the added-details sentence from importResultText.
  it("fills what the Place lacks, says so, and Undo takes it back", async () => {
    device.places = [
      stored("bare", "Anchor", MARKER),
      stored("full", "Anchor", MARKER, { notes: "Mine" }),
    ];
    const result = await saveImport({
      preview,
      plan: { ways: [], places: [], points: [] },
      placeTypeId: MARKER,
      create: [],
      same: [
        { placeId: "bare", place: noted("Theirs") },
        { placeId: "full", place: noted("Theirs") },
      ],
    });
    expect(device.updatePlaceLocal.mock.calls).toEqual([
      ["bare", { notes: "Theirs" }],
    ]);
    expect(importResultText(result)).toBe(
      "Added details to 1 Place. 2 were already in your Places.",
    );
    device.updatePlaceLocal.mockClear();
    expect(await undoImport(result)).toBe(0);
    expect(device.updatePlaceLocal.mock.calls).toEqual([
      ["bare", { notes: null }],
    ]);
  });

  // Mutation: have takeBack write `before` back whatever the field holds now.
  it("keeps a field changed since", async () => {
    device.places = [
      stored("bare", "Anchor", MARKER, { fieldValues: { old: 1 } }),
    ];
    const result = await addTo("bare", noted("Theirs", ["Other"]));
    expect(mirror("bare")).toMatchObject({ notes: "Theirs" });
    // As if the user edited the notes after the import.
    Object.assign(mirror("bare"), { notes: "Edited" });
    expect(await undoImport(result)).toBe(1);
    expect(mirror("bare")).toMatchObject({ notes: "Edited", altNames: [] });
    expect(undoResultText(1)).toBe(
      "Import undone. 1 field you changed since stays as you left it.",
    );
  });

  // Mutation: restore fieldValues as one value, not key by key.
  it("puts back only the attributes the import's values are still in", async () => {
    device.places = [
      stored("attrs", "Anchor", MARKER, {
        fieldValues: { a: "file", b: "edited", c: "later" },
      }),
    ];
    const kept = await undoImport({
      ways: [],
      placeIds: [],
      existing: 1,
      bbox: null,
      restores: [
        {
          placeId: "attrs",
          before: { fieldValues: {} },
          wrote: { fieldValues: { a: "file", b: "file" } },
        },
      ],
    });
    expect(kept).toBe(1);
    expect((mirror("attrs") as { fieldValues?: object }).fieldValues).toEqual({
      b: "edited",
      c: "later",
    });
  });

  // Mutation: undo the restores oldest first.
  it("ends a Place added to twice as it began", async () => {
    device.places = [stored("bare", "Anchor", MARKER)];
    const result = await saveImport({
      preview,
      plan: { ways: [], places: [], points: [] },
      placeTypeId: MARKER,
      create: [],
      same: [
        { placeId: "bare", place: noted("Theirs", ["One"]) },
        { placeId: "bare", place: noted("Theirs", ["Two"]) },
      ],
    });
    expect(await undoImport(result)).toBe(0);
    expect(mirror("bare")).toMatchObject({ notes: null, altNames: [] });
  });

  // Mutation: count a kept field for each waypoint that wrote to it.
  it("counts a field two waypoints added to once", async () => {
    device.places = [stored("bare", "Anchor", MARKER)];
    const result = await saveImport({
      preview,
      plan: { ways: [], places: [], points: [] },
      placeTypeId: MARKER,
      create: [],
      same: [
        { placeId: "bare", place: noted("Theirs", ["One"]) },
        { placeId: "bare", place: noted("Theirs", ["Two"]) },
      ],
    });
    Object.assign(mirror("bare"), { altNames: ["Edited"] });
    expect(await undoImport(result)).toBe(1);
    expect(mirror("bare")).toMatchObject({ notes: null, altNames: ["Edited"] });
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
      bbox: null,
      restores: [],
    });
    expect(device.deletePlaceLocal.mock.calls).toEqual([["p1"], ["p2"]]);
    expect(device.deleteVectorImport.mock.calls).toEqual([["w1"], ["w2"]]);
  });
});

describe("undoImport failures", () => {
  // Mutation: let the first failed delete end the loop, as a bare for-await does.
  it("tries every delete, then reports the first failure", async () => {
    device.deletePlaceLocal
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"));
    await expect(
      undoImport({
        ways: [{ id: "w1" }] as never,
        placeIds: ["p1", "p2"],
        existing: 0,
        bbox: null,
        restores: [],
      }),
    ).rejects.toThrow("first");
    expect(device.deletePlaceLocal).toHaveBeenCalledTimes(2);
    expect(device.deleteVectorImport.mock.calls).toEqual([["w1"]]);
  });
});

describe("undoImport reloads", () => {
  // Mutation: release the hold after the task instead of in a `finally`, and
  // no screen reloads again until the app restarts.
  it("reload after a task that throws", async () => {
    const reload = vi.fn();
    const unsubscribe = onMirrorChanged(reload);
    await expect(
      withOneMirrorNotify(async () => {
        notifyMirrorChanged();
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(reload).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  // Every write notifies, and each notify reloads every mounted list.
  // Mutations: run undoImport's steps outside `withOneMirrorNotify`, drop the
  // hold from `notifyImportsChanged`, or have takeBack list every Place.
  it.each([false, true])(
    "reload the screens once, after the last step (one fails: %s)",
    async (fails) => {
      const reload = vi.fn();
      // Hears both the mirror's notify and the imports' own.
      const unsubscribe = onImportsChanged(reload);
      let reloadsDuring = -1;
      const write = async () => notifyMirrorChanged();
      device.places = [stored("bare", "Anchor", MARKER, { notes: "Theirs" })];
      device.updatePlaceLocal.mockImplementationOnce(write);
      device.deletePlaceLocal.mockImplementationOnce(write);
      if (fails) device.deletePlaceLocal.mockRejectedValueOnce(new Error("no"));
      else device.deletePlaceLocal.mockImplementationOnce(write);
      device.deleteVectorImport.mockImplementationOnce(async () => {
        notifyImportsChanged();
        notifyMirrorChanged();
        reloadsDuring = reload.mock.calls.length;
      });
      const undo = undoImport({
        ways: [{ id: "w1" }] as never,
        placeIds: ["p1", "p2"],
        existing: 1,
        bbox: null,
        restores: [
          {
            placeId: "bare",
            before: { notes: null },
            wrote: { notes: "Theirs" },
          },
        ],
      });
      if (fails) await expect(undo).rejects.toThrow("no");
      else await undo;
      expect(device.updatePlaceLocal).toHaveBeenCalledTimes(1);
      expect(device.listMirrorPlaces).not.toHaveBeenCalled();
      expect(reloadsDuring).toBe(0);
      expect(reload).toHaveBeenCalledTimes(1);
      // The hold is over: the next write shows at once.
      notifyMirrorChanged();
      expect(reload).toHaveBeenCalledTimes(2);
      unsubscribe();
    },
  );
});

describe("importBbox", () => {
  // Mutation: take the Ways' boxes only, so a points-only import has none.
  it("wraps every Way and every Place, and is null when there are none", () => {
    expect(importBbox([], [])).toBeNull();
    expect(
      importBbox([[150, -34, 151, -33]], [{ latitude: -35, longitude: 152 }]),
    ).toEqual([150, -35, 152, -33]);
    expect(importBbox([], [{ latitude: -33.5, longitude: 150.5 }])).toEqual([
      150.5, -33.5, 150.5, -33.5,
    ]);
  });
});

describe("saveImport reloads", () => {
  // Every write notifies, and each notify reloads every mounted list.
  // Mutations: run saveImport, or only its rollback, outside
  // `withOneMirrorNotify`, or find a matched Place by listing them all, which
  // reads every Place once per waypoint.
  it.each([false, true])(
    "reload the screens once, after the last step (one fails: %s)",
    async (fails) => {
      const reload = vi.fn();
      const unsubscribe = onImportsChanged(reload);
      let reloadsDuring = -1;
      device.places = [stored("bare", "Anchor", MARKER)];
      device.saveImportWays.mockImplementationOnce(async () => {
        notifyImportsChanged();
        return [];
      });
      device.createPlaceLocal.mockImplementation(async () => {
        notifyMirrorChanged();
        return "p";
      });
      device.updatePlaceLocal.mockImplementationOnce(async () => {
        notifyMirrorChanged();
        reloadsDuring = reload.mock.calls.length;
        if (fails) throw new Error("no");
      });
      // The rollback of a failed import is held with it.
      device.deletePlaceLocal.mockImplementation(async () => {
        notifyMirrorChanged();
        reloadsDuring = reload.mock.calls.length;
      });
      const saving = saveImport({
        preview: { contents: { tracks: [], waypoints: [] } } as never,
        plan: { ways: [], places: [], points: [] },
        placeTypeId: MARKER,
        create: [waypoint("One"), waypoint("Two")],
        same: [
          {
            placeId: "bare",
            place: { ...waypoint("Anchor"), notes: "Theirs" },
          },
        ],
      });
      if (fails) await expect(saving).rejects.toThrow("no");
      else await saving;
      expect(device.deletePlaceLocal).toHaveBeenCalledTimes(fails ? 2 : 0);
      expect(device.createPlaceLocal).toHaveBeenCalledTimes(2);
      expect(device.listMirrorPlaces).not.toHaveBeenCalled();
      expect(reloadsDuring).toBe(0);
      expect(reload).toHaveBeenCalledTimes(1);
      unsubscribe();
    },
  );
});

describe("an import with nothing left to make", () => {
  // Mutation: make saveImport refuse an empty plan.
  it("saves nothing and says what was already there", async () => {
    const result = await saveImport({
      preview: {} as never,
      plan: { ways: [], places: [], points: [] },
      placeTypeId: MARKER,
      create: [],
      same: [1, 2, 3].map(() => ({
        placeId: "gone",
        place: waypoint("Anchor"),
      })),
    });
    expect(device.createPlaceLocal).not.toHaveBeenCalled();
    expect(result.bbox).toBeNull();
    expect(importResultText(result)).toBe(
      "Nothing new to import. 3 were already in your Places.",
    );
  });
});

describe("what the user is told", () => {
  // Mutation: drop the already-there sentence from importResultText.
  it("keeps today's line for one Way, and counts what was already there", () => {
    const way = { id: "w", name: "Ridge" } as never;
    expect(
      importResultText({
        ways: [way],
        placeIds: [],
        existing: 0,
        bbox: null,
        restores: [],
      }),
    ).toBe("“Ridge” is saved under Imports.");
    expect(
      importResultText({
        ways: [way],
        placeIds: ["a", "b"],
        existing: 3,
        bbox: null,
        restores: [],
      }),
    ).toBe("Imported 1 Way and 2 Places. 3 were already in your Places.");
    expect(
      importResultText({
        ways: [],
        placeIds: [],
        existing: 1,
        bbox: null,
        restores: [],
      }),
    ).toBe("Nothing new to import. 1 was already in your Places.");
  });

  // Mutation: drop the `fromPlaces` branch of importResultText, or let it take
  // an import that also made Places.
  it("says Ways alone went to Saved when the import started on Places", () => {
    const way = { id: "w", name: "Ridge" } as never;
    const result = {
      ways: [way],
      placeIds: [],
      existing: 0,
      bbox: null,
      restores: [],
    };
    expect(importResultText(result, true)).toBe(
      WAY_IMPORT.savedInSaved("Ridge"),
    );
    expect(importResultText({ ...result, ways: [way, way] }, true)).toBe(
      WAY_IMPORT.savedManyInSaved(2),
    );
    expect(importResultText({ ...result, placeIds: ["a"] }, true)).toBe(
      "Imported 1 Way and 1 Place.",
    );
  });
});

describe("createLiveImport", () => {
  // Mutation: let tryClaim() hand out an id while an import is held, or isLive()
  // say yes for an id that has been released.
  it("holds one import at a time and drops a late answer for a closed one", () => {
    const live = createLiveImport();
    const first = live.tryClaim();
    expect(first).not.toBeNull();
    expect(live.tryClaim()).toBeNull();
    expect(live.isLive(first as number)).toBe(true);
    live.release();
    expect(live.isLive(first as number)).toBe(false);
    const second = live.tryClaim();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(live.isLive(first as number)).toBe(false);
    expect(live.id()).toBe(second);
  });
});

describe("points on a place", () => {
  const preview = {} as Parameters<typeof saveImport>[0]["preview"];
  const point = { name: "Abseil 1", ...HERE };
  const plan = { ways: [], places: [], points: [point] };
  const request = {
    preview,
    plan,
    placeTypeId: MARKER,
    create: [],
    same: [],
    onto: "a",
  };
  const id = "00000000-0000-4000-8000-000000000099";
  const had = { id: "00000000-0000-4000-8000-000000000001", ...point };

  // Mutation: write `plan.points` alone, or take the whole list off on Undo.
  it("goes after what the place has, and Undo takes only its own", async () => {
    device.places = [stored("a", "Claustral", CANYON, { points: [had] })];
    const result = await saveImport(request);
    const written = [had, { ...point, id }];
    expect(device.updatePlaceLocal).toHaveBeenCalledWith("a", {
      points: written,
    });
    expect(result.points).toEqual({
      placeId: "a",
      name: "Claustral",
      ids: [id],
    });
    expect(importResultText(result)).toBe("1 point added to Claustral.");
    device.places = [stored("a", "Claustral", CANYON, { points: written })];
    await undoImport(result);
    expect(device.updatePlaceLocal).toHaveBeenLastCalledWith("a", {
      points: [had],
    });
  });

  // Mutation: drop the check before `saveImportWays`.
  it("saves nothing when the points don't fit", async () => {
    device.places = [
      stored("a", "Claustral", CANYON, { points: Array(50).fill(had) }),
    ];
    await expect(saveImport(request)).rejects.toThrow();
    expect(device.saveImportWays).not.toHaveBeenCalled();
    expect(device.updatePlaceLocal).not.toHaveBeenCalled();
  });
});
