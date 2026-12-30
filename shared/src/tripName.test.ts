import { describe, expect, it } from "vitest";
import { SYSTEM_PLACE_TYPE_IDS } from "./placeTypes.js";
import {
  CANYONING_TRIP_TYPE,
  enforceCanyoningTag,
  formatTripPlaceNames,
  linksCanyon,
  MAX_TRIP_TYPES_PER_TRIP,
  TRIP_TYPE_SUGGESTIONS,
  tripTitle,
  withLivePlaceNames,
} from "./tripName.js";

describe("formatTripPlaceNames", () => {
  it("returns null for an empty list", () => {
    expect(formatTripPlaceNames([])).toBeNull();
  });

  it("returns the single name unchanged", () => {
    expect(formatTripPlaceNames(["Claustral"])).toBe("Claustral");
  });

  it("joins two names with 'and'", () => {
    expect(formatTripPlaceNames(["Claustral", "Ranon"])).toBe(
      "Claustral and Ranon",
    );
  });

  it("comma-separates with 'and' before the last of three", () => {
    expect(
      formatTripPlaceNames(["Claustral", "Ranon", "Whungee Whengee"]),
    ).toBe("Claustral, Ranon and Whungee Whengee");
  });

  it("preserves order for four names", () => {
    expect(formatTripPlaceNames(["A", "B", "C", "D"])).toBe("A, B, C and D");
  });
});

describe("TRIP_TYPE_SUGGESTIONS", () => {
  it("includes the core seed types", () => {
    expect(TRIP_TYPE_SUGGESTIONS).toContain("canyoning");
    expect(TRIP_TYPE_SUGGESTIONS).toContain("bushwalking");
  });
});

describe("linksCanyon", () => {
  it("is true when any of its places is a canyon", () => {
    expect(
      linksCanyon([
        SYSTEM_PLACE_TYPE_IDS.campsite,
        SYSTEM_PLACE_TYPE_IDS.canyon,
      ]),
    ).toBe(true);
  });

  // THE REGRESSION. "Links any place" tagged a night at a campsite as
  // canyoning, and the tag decides which trip attributes a trip is asked.
  it("is false for a trip that links only non-canyon places", () => {
    expect(
      linksCanyon([
        SYSTEM_PLACE_TYPE_IDS.campsite,
        SYSTEM_PLACE_TYPE_IDS.marker,
      ]),
    ).toBe(false);
    expect(linksCanyon(["a-user-type-id"])).toBe(false);
  });

  it("is false for a trip that links nothing", () => {
    expect(linksCanyon([])).toBe(false);
  });
});

describe("enforceCanyoningTag", () => {
  // Ten distinct user types — the cap, with no canyoning among them.
  const atCap = Array.from(
    { length: MAX_TRIP_TYPES_PER_TRIP },
    (_, i) => `t${i}`,
  );

  it("leaves a place-less trip untouched", () => {
    expect(enforceCanyoningTag([], false)).toEqual([]);
    expect(enforceCanyoningTag(["bushwalking"], false)).toEqual([
      "bushwalking",
    ]);
  });

  it("adds the tag to a place-linked trip with no types", () => {
    expect(enforceCanyoningTag([], true)).toEqual([CANYONING_TRIP_TYPE]);
  });

  it("appends the tag after the user's own types, preserving their order", () => {
    expect(enforceCanyoningTag(["bushwalking", "packrafting"], true)).toEqual([
      "bushwalking",
      "packrafting",
      CANYONING_TRIP_TYPE,
    ]);
  });

  it("does not duplicate an already-present tag", () => {
    expect(enforceCanyoningTag([CANYONING_TRIP_TYPE], true)).toEqual([
      CANYONING_TRIP_TYPE,
    ]);
  });

  it("treats a case variant as present and leaves the user's casing alone", () => {
    // Adding "canyoning" onto ["Canyoning"] would be a case-insensitive
    // duplicate, which parseTripTypes rejects with a 400.
    expect(enforceCanyoningTag(["Canyoning"], true)).toEqual(["Canyoning"]);
    expect(enforceCanyoningTag(["CANYONING", "bushwalking"], true)).toEqual([
      "CANYONING",
      "bushwalking",
    ]);
  });

  it("skips the tag at the cap rather than exceeding it", () => {
    const result = enforceCanyoningTag(atCap, true);
    expect(result).toEqual(atCap);
    expect(result).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
    expect(result).not.toContain(CANYONING_TRIP_TYPE);
  });

  it("still adds the tag one below the cap, landing exactly on it", () => {
    const result = enforceCanyoningTag(atCap.slice(0, -1), true);
    expect(result).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
    expect(result).toContain(CANYONING_TRIP_TYPE);
  });

  it("never force-removes: a place-less trip keeps an existing tag", () => {
    expect(enforceCanyoningTag([CANYONING_TRIP_TYPE], false)).toEqual([
      CANYONING_TRIP_TYPE,
    ]);
    expect(enforceCanyoningTag(["Canyoning", "bushwalking"], false)).toEqual([
      "Canyoning",
      "bushwalking",
    ]);
  });

  it("returns the same reference when it adds nothing", () => {
    // Callers rely on this to skip a redundant write.
    const types = [CANYONING_TRIP_TYPE];
    expect(enforceCanyoningTag(types, true)).toBe(types);
    expect(enforceCanyoningTag(atCap, true)).toBe(atCap);
  });

  it("is idempotent — re-enforcing a stored list is a no-op", () => {
    const once = enforceCanyoningTag(["bushwalking"], true);
    expect(enforceCanyoningTag(once, true)).toEqual(once);
  });

  it("does not mutate its input", () => {
    const types = ["bushwalking"];
    enforceCanyoningTag(types, true);
    expect(types).toEqual(["bushwalking"]);
  });
});

// The round-trips the fix exists to protect: a stored 10-type place-linked
// trip must stay editable. The dialog reopens on the stored array, re-enforces,
// and PATCHes the result back — that result must never exceed the cap, or
// parseTripTypes refuses it (413) and the trip is wedged.
describe("enforceCanyoningTag — dialog round-trips at the cap", () => {
  const nineUserTypes = Array.from({ length: 9 }, (_, i) => `t${i}`);

  it("10 types + link → reopen → save stays within the cap", () => {
    // Stored: 9 user types + the forced tag = exactly the cap.
    const stored = enforceCanyoningTag(nineUserTypes, true);
    expect(stored).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);

    // Reopen (dialog enforces on the stored array) → save (API re-enforces).
    const reopened = enforceCanyoningTag(stored, true);
    const saved = enforceCanyoningTag(reopened, true);
    expect(saved).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
    expect(saved).toEqual(stored);
  });

  it("10 user types (tag skipped) + link → reopen → save stays within the cap", () => {
    const atCap = Array.from(
      { length: MAX_TRIP_TYPES_PER_TRIP },
      (_, i) => `t${i}`,
    );
    const stored = enforceCanyoningTag(atCap, true);
    const saved = enforceCanyoningTag(enforceCanyoningTag(stored, true), true);
    expect(saved).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
  });

  it("10 types + link → unlink → reopen → save stays within the cap", () => {
    const stored = enforceCanyoningTag(nineUserTypes, true);
    expect(stored).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);

    // Unlink: never force-remove, so the tag survives and the list stays at 10.
    const unlinked = enforceCanyoningTag(stored, false);
    expect(unlinked).toEqual(stored);

    // Reopen + save on the now place-less trip.
    const saved = enforceCanyoningTag(
      enforceCanyoningTag(unlinked, false),
      false,
    );
    expect(saved).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
    expect(saved).toContain(CANYONING_TRIP_TYPE);
  });

  it("10 user types + link → unlink → reopen → save stays within the cap", () => {
    const atCap = Array.from(
      { length: MAX_TRIP_TYPES_PER_TRIP },
      (_, i) => `t${i}`,
    );
    const stored = enforceCanyoningTag(atCap, true);
    const unlinked = enforceCanyoningTag(stored, false);
    const saved = enforceCanyoningTag(
      enforceCanyoningTag(unlinked, false),
      false,
    );
    expect(saved).toHaveLength(MAX_TRIP_TYPES_PER_TRIP);
  });
});

describe("tripTitle", () => {
  const places = [{ name: "Claustral" }, { name: "Ranon" }];

  // Red if the displayName branch is dropped or ordered after the join.
  it("prefers an explicit displayName", () => {
    expect(tripTitle({ displayName: "Big day", places })).toBe("Big day");
  });

  // Red if a null displayName stops falling through to the joined names.
  it("joins place names when displayName is null or absent", () => {
    expect(tripTitle({ displayName: null, places })).toBe(
      "Claustral and Ranon",
    );
    expect(tripTitle({ places })).toBe("Claustral and Ranon");
  });

  // Red if the final fallback is removed.
  it("falls back to Untitled trip", () => {
    expect(tripTitle({ displayName: null, places: [] })).toBe("Untitled trip");
  });
});

describe("withLivePlaceNames", () => {
  // Mutation: drop the lookup and keep the row's own name.
  it("names a trip's place as it is now, keeping one not loaded", () => {
    const trips = [
      {
        places: [
          { id: "a", name: "Old" },
          { id: "b", name: "Kept" },
        ],
      },
    ];
    expect(withLivePlaceNames(trips, [{ id: "a", name: "New" }])).toEqual([
      {
        places: [
          { id: "a", name: "New" },
          { id: "b", name: "Kept" },
        ],
      },
    ]);
  });
});
