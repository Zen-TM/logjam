import { describe, expect, it } from "vitest";
import {
  ITEM_ATTR,
  itemElevationLabel,
  itemFieldDefs,
  itemPatch,
  itemWords,
  newPlaceFieldDefs,
  newPlaceFromWords,
  newPlaceWords,
  positionWords,
  itemPositionProblem,
  itemWordGroups,
  retypePlaceWords,
  itemSourcesError,
  sourcesLine,
  sourceWords,
  type ItemWords,
} from "./planItemEdit.js";
import {
  PLAN_SOURCE_LABEL_MAX,
  PLAN_SOURCE_URL_MAX,
  PLAN_SOURCES_MAX,
  planSourcesError,
} from "./placeSources.js";
import { SYSTEM_PLACE_TYPE_IDS } from "./placeTypes.js";
import { tripPlanAdoptTheirs } from "./tripPlanEdits.js";
import { setDisplayUnits } from "./units.js";
import { NSW_REGION } from "./regions.js";
import { SIM_REGIONS } from "./simRegions.js";
import type { TripPlanItem, TripPlanPlacePatch } from "./tripPlans.js";

const place = {
  kind: "place",
  id: "p1",
  name: "Wollangambe",
  notes: null,
  altNames: [],
  latitude: -33.5,
  longitude: 150.25,
  elevation: null,
  placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
  fieldValues: {},
} as unknown as TripPlanItem;
const file = {
  kind: "media",
  id: "m1",
  item: { displayName: null, filename: "day1.gpx" },
} as TripPlanItem;

/** `itemPatch` with the list a form on this item would hand it. */
const patchOf = (seen: TripPlanItem, now: ItemWords) =>
  itemPatch(seen, now, seen.kind === "place" ? itemFieldDefs(seen) : []);

describe("a place's length in a plan item's form", () => {
  const canyon = {
    ...place,
    placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
    fieldValues: { longest_abseil: 15 },
  } as unknown as TripPlanItem;

  // Mutation: seed the form with `String(raw)` or compare it with
  // `coerceFieldValue` in `itemWords` / `itemPatch`, and a form of feet that
  // was not edited sends 49.2 m, or a patch.
  it("is typed in feet and sent in metres, and unedited sends nothing", () => {
    setDisplayUnits("imperial");
    try {
      const words = itemWords(canyon);
      expect(words["attr:longest_abseil"]).toBe("49.2");
      expect(patchOf(canyon, words)).toBeNull();
      const patch = patchOf(canyon, { ...words, "attr:longest_abseil": "50" });
      const change = (patch as TripPlanPlacePatch).fieldValues?.longest_abseil;
      expect(change?.from).toBe(15);
      expect(change?.to).toBeCloseTo(15.24, 10);
    } finally {
      setDisplayUnits("metric");
    }
  });
});

describe("itemPatch", () => {
  // Mutation: send every attribute, or write the form's "" as the stored
  // value, and an untouched field 409s on another member's edit of it.
  it("sends a place's details field by field", () => {
    const full = {
      ...place,
      altNames: ["The Wolly"],
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      fieldValues: { v_grade: 3 },
    } as unknown as TripPlanItem;
    const words = itemWords(full);
    expect(patchOf(full, words)).toBeNull();
    expect(
      patchOf(full, {
        ...words,
        altNames: "The Wolly, Wolly",
        latitude: "-33.6",
        elevation: "812",
        "attr:v_grade": "4",
        "attr:a_grade": "2",
      }),
    ).toEqual({
      altNames: { from: ["The Wolly"], to: ["The Wolly", "Wolly"] },
      position: {
        from: { latitude: -33.5, longitude: 150.25 },
        to: { latitude: -33.6, longitude: 150.25 },
      },
      elevation: { from: null, to: 812 },
      fieldValues: {
        v_grade: { from: 3, to: 4 },
        a_grade: { from: null, to: 2 },
      },
    });
    expect(patchOf(full, { ...words, "attr:v_grade": "" })).toEqual({
      fieldValues: { v_grade: { from: 3, to: null } },
    });
  });

  // Mutation: drop the `!== was` checks, and an unchanged note is sent.
  it("sends only the changed words, a file's blank name as none", () => {
    expect(patchOf(place, itemWords(place))).toBeNull();
    expect(
      patchOf(place, { ...itemWords(place), notes: "Exit left." }),
    ).toEqual({ notes: { from: null, to: "Exit left." } });
    expect(patchOf(file, { name: "Day 1", notes: "" })).toEqual({
      displayName: { from: null, to: "Day 1" },
    });
  });

  // Mutation: send the form's blanked words as `from`.
  it("compares against what is stored, a blank included", () => {
    expect(
      patchOf({ ...place, notes: "" } as TripPlanItem, {
        ...itemWords(place),
        notes: "Exit left.",
      }),
    ).toEqual({ notes: { from: "", to: "Exit left." } });
  });
});

describe("the attributes a plan place's edit form offers", () => {
  const canyonAt = (
    latitude: number,
    longitude: number,
    fieldValues: Record<string, unknown> = {},
  ) =>
    ({
      ...place,
      latitude,
      longitude,
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      fieldValues,
    }) as unknown as Extract<TripPlanItem, { kind: "place" }>;
  const regions = [NSW_REGION, ...SIM_REGIONS];
  const keys = (item: ReturnType<typeof canyonAt>) =>
    itemFieldDefs(item, regions).map((def) => def.key);
  const FRENCH = ["v_grade", "a_grade", "commitment"];
  const ACA = ["aca_technical", "aca_water", "aca_time", "aca_risk"];
  const NON_GRADE = ["quality", "hours", "num_abseils", "longest_abseil"];

  // Mutation: return every definition of the type, as before.
  it("are the French grades in NSW and the ACA ones in the simulated Utah", () => {
    expect(keys(canyonAt(-33.5, 150.25))).toEqual([...FRENCH, ...NON_GRADE]);
    expect(keys(canyonAt(37.285, -112.945))).toEqual([...NON_GRADE, ...ACA]);
  });

  // Mutation: drop `place.fieldValues` from the `gradeFieldsAt` call.
  it("keep a grade field the place already holds, in either system", () => {
    expect(keys(canyonAt(-33.5, 150.25, { aca_water: 5 }))).toEqual([
      ...FRENCH,
      ...NON_GRADE,
      "aca_water",
    ]);
  });

  // Mutation: loop over every canyon definition in `itemWords`, instead of
  // `itemFieldDefs`.
  it("are the words the form opens on, and what a patch compares", () => {
    const item = canyonAt(-33.5, 150.25, { v_grade: 3 });
    const words = itemWords(item as TripPlanItem);
    expect(Object.keys(words).filter((key) => key.startsWith("attr:"))).toEqual(
      [...FRENCH, ...NON_GRADE].map((key) => `attr:${key}`),
    );
    expect(patchOf(item as TripPlanItem, words)).toBeNull();
  });

  // Mutation: loop `itemFieldDefs(seen)` in `itemPatch` instead of `defs`.
  it("are the list the form drew when the plan has moved the place since", () => {
    const opened = canyonAt(37.285, -112.945);
    const drawn = itemFieldDefs(opened, regions);
    expect(drawn.map((def) => def.key)).toContain("aca_water");
    // Another member moved it over NSW, where it has no ACA field.
    const seen = canyonAt(-33.5, 150.25);
    const typed = { ...itemWords(seen as TripPlanItem), "attr:aca_water": "5" };
    expect(itemPatch(seen as TripPlanItem, typed, drawn)).toEqual({
      fieldValues: { aca_water: { from: null, to: 5 } },
    });
  });
});

describe("a place's elevation, typed in the display units", () => {
  const high = { ...place, elevation: 812 } as unknown as TripPlanItem;

  // Mutation: write the stored metres as the form's text unconverted, or keep
  // the label's "(m)" in imperial.
  it("opens in feet and is labelled in them", () => {
    try {
      expect(itemWords(high).elevation).toBe("812");
      expect(itemElevationLabel()).toBe("Elevation (m)");
      setDisplayUnits("imperial");
      expect(itemWords(high).elevation).toBe("2664");
      expect(itemElevationLabel()).toBe("Elevation (ft)");
    } finally {
      setDisplayUnits("metric");
    }
  });

  // Mutation: read the typed text as metres, or drop the
  // `now.elevation === was.elevation` test, which sends 811.9872 for an
  // elevation the user left alone.
  it("saves the feet typed as metres, and an untouched figure as it was", () => {
    try {
      setDisplayUnits("imperial");
      const words = itemWords(high);
      expect(patchOf(high, words)).toBeNull();
      expect(patchOf(high, { ...words, elevation: "3000" })).toEqual({
        elevation: { from: 812, to: 914.4 },
      });
      expect(patchOf(high, { ...words, elevation: " " })).toEqual({
        elevation: { from: 812, to: null },
      });
      setDisplayUnits("metric");
      expect(patchOf(high, { ...itemWords(high), elevation: "900" })).toEqual({
        elevation: { from: 812, to: 900 },
      });
    } finally {
      setDisplayUnits("metric");
    }
  });
});

describe("a place made in a plan", () => {
  const canyon = SYSTEM_PLACE_TYPE_IDS.canyon;

  // Mutation: build the body without trimming, or send a blank attribute.
  it("sends the form's words as the place's fields", () => {
    const words = {
      ...newPlaceWords(canyon, { latitude: -33.5, longitude: 150.25 }),
      name: "  Test drop ",
      altNames: "a, , b",
      elevation: "812",
      notes: "  ",
      "attr:v_grade": "3",
    };
    expect(newPlaceFromWords(canyon, words)).toEqual({
      placeTypeId: canyon,
      name: "Test drop",
      altNames: ["a", "b"],
      latitude: -33.5,
      longitude: 150.25,
      elevation: 812,
      notes: null,
      fieldValues: { v_grade: 3 },
    });
  });

  // Mutation: build the blank from another type's attributes.
  it("starts with the attributes of its type, and none for a marker", () => {
    const keys = (id: string) =>
      Object.keys(newPlaceWords(id)).filter((key) => key.startsWith("attr:"));
    expect(keys(canyon)).toContain("attr:v_grade");
    expect(keys(SYSTEM_PLACE_TYPE_IDS.marker)).toEqual([]);
  });

  // The same words as an edit would start from: a new place saved untouched
  // beside an existing one would show no change.
  it("is the shape an existing place's edit form starts from", () => {
    expect(
      Object.keys(newPlaceWords(SYSTEM_PLACE_TYPE_IDS.marker)).sort(),
    ).toEqual(Object.keys(itemWords(place)).sort());
  });
});

describe("retypePlaceWords", () => {
  const canyon = SYSTEM_PLACE_TYPE_IDS.canyon;
  const at = { latitude: -33.5, longitude: 150.4 };

  // Mutation: drop `elevation` from the kept fields, or keep every key, and a
  // retype loses a typed elevation or sends a Canyon's attribute for a Marker.
  it("keeps the typed place details and drops the old type's attributes", () => {
    const defs = itemFieldDefs({ placeTypeId: canyon });
    expect(defs.length).toBeGreaterThan(0);
    const attr = ITEM_ATTR + defs[0].key;
    const was = {
      ...newPlaceWords(canyon, at),
      name: "Water drop",
      notes: "Fills in March",
      altNames: "The drop",
      elevation: "412",
      [attr]: "3",
    };
    const next = retypePlaceWords(was, SYSTEM_PLACE_TYPE_IDS.marker);
    expect(next).toEqual({
      name: "Water drop",
      sources: "[]",
      notes: "Fills in March",
      altNames: "The drop",
      elevation: "412",
      position: "-33.5, 150.4",
      latitude: String(at.latitude),
      longitude: String(at.longitude),
    });
    expect(next[attr]).toBeUndefined();
  });
});

describe("a place made in a plan, where the form is typed", () => {
  const canyon = SYSTEM_PLACE_TYPE_IDS.canyon;
  const regions = [NSW_REGION, ...SIM_REGIONS];
  const keys = (words: ItemWords) =>
    newPlaceFieldDefs(canyon, words, regions).map((def) => def.key);

  // Mutation: read the position as unknown in `newPlaceFieldDefs`, and a new
  // canyon in the simulated Utah offers the French grades.
  it("offers the grades of the system used at the position typed", () => {
    const nsw = newPlaceWords(canyon, { latitude: -33.5, longitude: 150.25 });
    const utah = newPlaceWords(canyon, {
      latitude: 37.285,
      longitude: -112.945,
    });
    expect(keys(nsw)).toContain("v_grade");
    expect(keys(nsw)).not.toContain("aca_water");
    expect(keys(utah)).toContain("aca_water");
    expect(keys(utah)).not.toContain("v_grade");
    expect(keys(newPlaceWords(canyon))).toContain("v_grade");
  });

  // Mutation: build the body from `itemFieldDefs` without the typed
  // attributes, and a grade typed for the other system is dropped on save.
  it("keeps a grade the user has typed, whichever system is used where it is", () => {
    const words = {
      ...newPlaceWords(canyon, { latitude: -33.5, longitude: 150.25 }),
      name: "Test drop",
      "attr:aca_water": "5",
    };
    expect(keys(words)).toContain("aca_water");
    expect(newPlaceFromWords(canyon, words).fieldValues).toEqual({
      aca_water: 5,
    });
  });

  // Mutation: send the typed elevation as it is, and a form of feet saves feet
  // as metres.
  it("is typed in the display units and sent in metres", () => {
    setDisplayUnits("imperial");
    try {
      const words = {
        ...newPlaceWords(canyon, { latitude: -33.5, longitude: 150.25 }),
        name: "Test drop",
        elevation: "100",
      };
      expect(newPlaceFromWords(canyon, words).elevation).toBeCloseTo(30.48, 10);
    } finally {
      setDisplayUnits("metric");
    }
  });
});

describe("a plan place's Position words", () => {
  const OVER_SYDNEY = { west: 151, south: -34, east: 151.4, north: -33.6 };

  // Mutation: leave the latitude and longitude words as they were when the text
  // changes, and the attributes by region and the patch follow the old point.
  it("sets the point the text reads as, rounded, and blanks it while it does not read", () => {
    expect(positionWords("-33.5000001, 150.25", null)).toEqual({
      position: "-33.5000001, 150.25",
      latitude: "-33.5",
      longitude: "150.25",
    });
    expect(positionWords("-33.5", null)).toEqual({
      position: "-33.5",
      latitude: "",
      longitude: "",
    });
  });

  // Mutation: read a short reference without the reference, and it never
  // reads in a plan form.
  it("reads a short reference against the reference it is given", () => {
    expect(positionWords("GR 441 103", null).latitude).toBe("");
    expect(positionWords("GR 441 103", OVER_SYDNEY).latitude).not.toBe("");
  });

  // Mutation: send the patch from the text alone, so an untouched form
  // rounds a stored point; or never from the text, so a typed position is lost.
  it("moves a place by the words the text set, and leaves an untouched one", () => {
    const stored = { ...place, latitude: -33.5000004, longitude: 150.25 };
    expect(patchOf(stored, itemWords(stored))).toBeNull();
    const moved = patchOf(stored, {
      ...itemWords(stored),
      ...positionWords("-34, 151", null),
    }) as TripPlanPlacePatch;
    expect(moved.position).toEqual({
      from: { latitude: -33.5000004, longitude: 150.25 },
      to: { latitude: -34, longitude: 151 },
    });
  });

  // Mutation: say nothing for text that does not read, and a form saves.
  it("says what is wrong with a position that does not read, and nothing otherwise", () => {
    const words = (text: string) => ({
      ...newPlaceWords(SYSTEM_PLACE_TYPE_IDS.marker),
      ...positionWords(text, null),
    });
    expect(itemPositionProblem(words(""))).toBe("Enter a position.");
    expect(itemPositionProblem(words("-33.5"))).toBe(
      "Add the longitude after a comma.",
    );
    expect(itemPositionProblem(words("here"))).toMatch(/^Can't read that/);
    expect(itemPositionProblem(words("-33.5, 150.25"))).toBeNull();
  });
});

describe("adopting the plan's changes", () => {
  const seen = { ...place, latitude: -33.5, longitude: 150.25 } as TripPlanItem;
  const moved = { ...place, latitude: -34, longitude: 151 } as TripPlanItem;

  // Mutation: drop `itemWordGroups` from the adopt call, and a position edited
  // on one axis keeps the user's text and latitude but takes the plan's
  // longitude, so the field and the patch disagree.
  it("keeps the whole point of a position the user edited, and takes the plan's otherwise", () => {
    const mine = {
      ...itemWords(seen),
      ...positionWords("-33.6, 150.25", null),
    };
    const kept = tripPlanAdoptTheirs(
      itemWords(seen),
      mine,
      itemWords(moved),
      itemWordGroups(seen),
    ).values;
    expect([kept.position, kept.latitude, kept.longitude]).toEqual([
      "-33.6, 150.25",
      "-33.6",
      "150.25",
    ]);
    const followed = tripPlanAdoptTheirs(
      itemWords(seen),
      itemWords(seen),
      itemWords(moved),
      itemWordGroups(seen),
    ).values;
    expect([followed.position, followed.latitude, followed.longitude]).toEqual([
      "-34, 151",
      "-34",
      "151",
    ]);
  });

  // Mutation: return the place's group for every kind, and a way's words gain
  // keys it never had.
  it("groups nothing for a way or a file", () => {
    expect(itemWordGroups(file)).toEqual([]);
    expect(itemWordGroups(place)).toHaveLength(1);
  });
});

describe("a plan place's sources", () => {
  const stored: [string, string][] = [["Guide", "https://example.com/a"]];
  const sourced = {
    ...place,
    fieldValues: { _sources: stored },
  } as unknown as TripPlanItem;

  // Mutation: drop the `_sources` pair from itemPatch.
  it("is one value, compared as the plan had it", () => {
    const words = itemWords(sourced);
    expect(patchOf(sourced, words)).toBeNull();
    expect(
      patchOf(sourced, {
        ...words,
        ...sourceWords([{ label: "New", url: "https://example.com/b" }]),
      }),
    ).toEqual({
      fieldValues: {
        _sources: { from: stored, to: [["New", "https://example.com/b"]] },
      },
    });
    expect(patchOf(sourced, { ...words, ...sourceWords([]) })).toEqual({
      fieldValues: { _sources: { from: stored, to: null } },
    });
  });

  // Mutation: show a row's label or its link, not both.
  it("shows the plan's link beside its label", () => {
    expect(
      sourcesLine({
        ...newPlaceWords(SYSTEM_PLACE_TYPE_IDS.marker),
        ...sourceWords([
          { label: "Guide", url: "https://example.com/a" },
          { label: "Book", url: "" },
          { label: "", url: "https://example.com/b" },
        ]),
      }),
    ).toBe("Guide https://example.com/a, Book, https://example.com/b");
  });

  // Mutation: name the same field for every refusal.
  it("names the field that is wrong", () => {
    const field = (label: string, url: string) =>
      planSourcesError([{ label, url }])?.field;
    expect(field("x".repeat(PLAN_SOURCE_LABEL_MAX + 1), "")).toBe("label");
    expect(field("x", "javascript:alert(1)")).toBe("url");
    expect(
      field("x", `https://a.example/${"a".repeat(PLAN_SOURCE_URL_MAX)}`),
    ).toBe("url");
  });

  // Mutation: drop `sources` from retypePlaceWords.
  it("goes with a new place, cleaned, and survives a type change", () => {
    const words = {
      ...newPlaceWords(SYSTEM_PLACE_TYPE_IDS.marker),
      ...sourceWords([
        { label: " Guide ", url: "https://example.com/a" },
        { label: "", url: "" },
      ]),
    };
    expect(
      newPlaceFromWords(
        SYSTEM_PLACE_TYPE_IDS.marker,
        retypePlaceWords(words, SYSTEM_PLACE_TYPE_IDS.marker),
      ).fieldValues,
    ).toEqual({ _sources: stored });
  });

  // Mutation: check unchanged sources too.
  it("refuses a link that isn't http(s) or a list over the cap, only once changed", () => {
    const bad = sourceWords([{ label: "x", url: "javascript:alert(1)" }]);
    const opened = { ...itemWords(sourced), ...bad };
    expect(itemSourcesError(opened, opened)).toBeNull();
    expect(itemSourcesError(opened, itemWords(sourced))?.index).toBe(0);
    const many = sourceWords(
      Array.from({ length: PLAN_SOURCES_MAX + 1 }, () => ({
        label: "x",
        url: "",
      })),
    );
    expect(itemSourcesError({ ...opened, ...many })?.index).toBe(
      PLAN_SOURCES_MAX,
    );
  });
});
