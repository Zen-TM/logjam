import { afterEach, describe, it, expect } from "vitest";

import {
  SYSTEM_PLACE_TYPES,
  SYSTEM_PLACE_TYPE_IDS,
  SYSTEM_FIELD_DEFS,
  PLACE_TYPE_COLORS,
  PLACE_TYPE_COLOR_NAMES,
  PLACE_TYPE_ICON_KEYS,
  NEW_PLACE_TYPE_ICON_KEY,
  placeTypeColorName,
  RESERVED_FIELD_KEYS,
  SHARED_PLACE_COLOR,
  VISITED_PLACE_COLOR,
  isReservedFieldKey,
  isSystemPlaceTypeId,
  freePlaceTypeName,
  nameKey,
  PLACE_TYPE_NAME_MAX_LENGTH,
  placeTypeNameError,
  placeTypeNameTaken,
  isInternalFieldValueKey,
  SOURCES_FIELD_KEY,
  systemRowIds,
  fieldValueOfLabel,
  fieldValueLabel,
  stopLabel,
  assertSystemIdsAreUuidV4,
  reservedFieldKeyError,
} from "./placeTypes.js";
import { isUuidV4 } from "./sync.js";
import {
  makeCustomFieldKey,
  isTripLogCustomFieldDef,
} from "./tripLogFields.js";

describe("system row ids", () => {
  // parsePushOp validates every client-minted entity id with isUuidV4 and
  // rejects the WHOLE request on a mismatch, so a hand-minted id with a version
  // nibble of 0 makes every place of a system type permanently unsyncable —
  // invisibly, because the local mirror still updates and only the outbox row
  // holds the 400.
  it("are real UUIDv4s, version and variant nibbles included", () => {
    for (const id of systemRowIds()) {
      expect(isUuidV4(id), `${id} is not a UUIDv4`).toBe(true);
    }
    expect(() => assertSystemIdsAreUuidV4()).not.toThrow();
  });

  // A type made on a phone has no owner until it syncs, so "no owner" cannot
  // be the test for a built-in there. The pinned ids can.
  it("are what makes a place type a built-in", () => {
    for (const type of SYSTEM_PLACE_TYPES) {
      expect(isSystemPlaceTypeId(type.id)).toBe(true);
    }
    expect(isSystemPlaceTypeId("3f0c1a52-7c1e-4b0a-9f55-0d6f1f1f2a10")).toBe(
      false,
    );
  });

  it("are distinct", () => {
    const ids = systemRowIds();
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the three system place types", () => {
  // Exactly three, and a fourth is a product decision. An unused seeded type is
  // a tab that costs every user attention forever.
  it("are exactly Canyon, Campsite and Marker", () => {
    expect(SYSTEM_PLACE_TYPES.map((type) => type.name)).toEqual([
      "Canyon",
      "Campsite",
      "Marker",
    ]);
  });

  it("agree with the id map", () => {
    for (const type of SYSTEM_PLACE_TYPES) {
      expect(SYSTEM_PLACE_TYPE_IDS[type.key]).toBe(type.id);
    }
    expect(Object.keys(SYSTEM_PLACE_TYPE_IDS).length).toBe(
      SYSTEM_PLACE_TYPES.length,
    );
  });

  // Marker carries no fields at all — it is where waypoints land, and a
  // waypoint must not acquire a form to fill in.
  it("give Marker no fields", () => {
    const scoped = SYSTEM_FIELD_DEFS.filter((def) =>
      def.placeTypes.includes("marker"),
    );
    expect(scoped).toEqual([]);
  });
});

describe("system field definitions", () => {
  it("all pass the definition validator, one-sided bounds included", () => {
    for (const def of SYSTEM_FIELD_DEFS) {
      expect(
        isTripLogCustomFieldDef({
          key: def.key,
          label: def.label,
          type: def.type,
          ...(def.min !== null ? { min: def.min } : {}),
          ...(def.max !== null ? { max: def.max } : {}),
        }),
        `${def.key} is not a valid definition`,
      ).toBe(true);
    }
  });

  // `quality` is ONE def scoped to two types, not two defs. This is the
  // per-owner-key rule applied to system defs: the key means one thing
  // wherever it appears, which is what makes copy reconciliation and
  // cross-type filtering coherent.
  it("share one `quality` between Canyon and Campsite", () => {
    const quality = SYSTEM_FIELD_DEFS.filter((def) => def.key === "quality");
    expect(quality).toHaveLength(1);
    expect(quality[0].placeTypes.sort()).toEqual(["campsite", "canyon"]);
  });

  // Mutation: delete one label from `aca_water`, or add one to `aca_risk`: a
  // stored rank would read as nothing, or a label could never be stored.
  it("give a labelled field a label for every value", () => {
    const labelled = SYSTEM_FIELD_DEFS.filter((def) => def.labels);
    // A floor: the four ACA fields are the labelled ones today.
    expect(labelled.length).toBeGreaterThanOrEqual(4);
    for (const def of labelled) {
      expect(def.type, `${def.key} is labelled but not a whole number`).toBe(
        "integer",
      );
      expect(def.min, `${def.key} needs a lower bound`).not.toBeNull();
      expect(def.max, `${def.key} needs an upper bound`).not.toBeNull();
      expect(
        def.labels!.length,
        `${def.key}: a label for every value (ADR 0053)`,
      ).toBe(def.max! - def.min! + 1);
    }
  });

  // A stored value is a position in the list, so the order is the data. This is
  // the guard for the append-only rule on `SystemFieldDef.labels` (ADR 0053).
  // Mutation: swap two labels of `aca_water`, or insert one before the first
  // of `aca_risk`: the test above still passes on the length, this one fails.
  it("pin every labelled field's labels, in order", () => {
    const labelled = Object.fromEntries(
      SYSTEM_FIELD_DEFS.filter((def) => def.labels).map((def) => [
        def.key,
        def.labels,
      ]),
    );
    expect(labelled).toEqual({
      aca_technical: ["1", "2", "3", "4"],
      aca_water: ["A", "B", "C", "C1", "C2", "C3", "C4"],
      aca_time: ["I", "II", "III", "IV", "V", "VI"],
      aca_risk: ["PG", "PG13", "R", "X", "XX"],
    });
  });

  // Mutation: return the index in `labels` without adding the field's `min`
  // in `fieldValueOfLabel`, or drop `.toUpperCase()` from `said`.
  it("read a labelled cell as its rank, by word or by number", () => {
    expect(fieldValueOfLabel("aca_water", "C2")).toBe(5);
    expect(fieldValueOfLabel("aca_water", " c2 ")).toBe(5);
    expect(fieldValueOfLabel("aca_risk", "XX")).toBe(5);
    expect(fieldValueOfLabel("aca_time", "IV")).toBe(4);
    expect(fieldValueOfLabel("aca_technical", "3")).toBe(3);
    expect(fieldValueOfLabel("aca_water", "5")).toBe(5);
  });

  // Mutation: return the number for a field without labels, or accept a
  // number outside the list in `fieldValueOfLabel`.
  it("read no rank from a blank cell, a word the field lacks or a field without labels", () => {
    expect(fieldValueOfLabel("aca_water", "")).toBeUndefined();
    expect(fieldValueOfLabel("aca_water", "D")).toBeUndefined();
    expect(fieldValueOfLabel("aca_water", "8")).toBeUndefined();
    expect(fieldValueOfLabel("aca_water", "0")).toBeUndefined();
    expect(fieldValueOfLabel("aca_water", "2.5")).toBeUndefined();
    expect(fieldValueOfLabel("aca_risk", "G")).toBeUndefined();
    expect(fieldValueOfLabel("commitment", "3")).toBeUndefined();
    expect(fieldValueOfLabel("my_own_field", "A")).toBeUndefined();
  });

  // Mutation: index `labels` by the value instead of the value less `min`.
  it("read a labelled value by its rank from the field's minimum", () => {
    expect(fieldValueLabel("aca_water", 1)).toBe("A");
    expect(fieldValueLabel("aca_water", 5)).toBe("C2");
    expect(fieldValueLabel("aca_water", 7)).toBe("C4");
    expect(fieldValueLabel("aca_risk", 5)).toBe("XX");
  });

  // Mutation: give a field without labels `String(value)`, or a value outside
  // the list its number.
  it("read no label for a field without labels or a value outside them", () => {
    expect(fieldValueLabel("commitment", 3)).toBeUndefined();
    expect(fieldValueLabel("my_own_field", 1)).toBeUndefined();
    expect(fieldValueLabel("aca_water", 0)).toBeUndefined();
    expect(fieldValueLabel("aca_water", 8)).toBeUndefined();
    expect(fieldValueLabel("aca_water", 1.5)).toBeUndefined();
    expect(fieldValueLabel("aca_water", "A")).toBeUndefined();
  });

  // Mutation: return the number for a labelled field, or the label for a
  // field without any.
  it("write a stop on the scale as its word where it has one, else its number", () => {
    expect(stopLabel("aca_water", 5)).toBe("C2");
    expect(stopLabel("commitment", 3)).toBe("3");
    expect(stopLabel("my_own_field", 2)).toBe("2");
    expect(stopLabel("aca_water", 8)).toBe("8");
  });

  it("have unique keys", () => {
    const keys = SYSTEM_FIELD_DEFS.map((def) => def.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("scope every def to at least one system type", () => {
    for (const def of SYSTEM_FIELD_DEFS) {
      expect(
        def.placeTypes.length,
        `${def.key} is scoped to nothing`,
      ).toBeGreaterThan(0);
      for (const key of def.placeTypes) {
        expect(SYSTEM_PLACE_TYPE_IDS[key]).toBeDefined();
      }
    }
  });
});

describe("reserved keys", () => {
  // DERIVED, not restated. A hardcoded copy is the "two lists that must agree"
  // failure the root AGENTS.md rule names — a tenth system def would join one
  // list and not the other, and the collision would surface as a RopeWiki
  // import writing a value nothing can render.
  it("are exactly the system definitions' keys", () => {
    expect([...RESERVED_FIELD_KEYS].sort()).toEqual(
      SYSTEM_FIELD_DEFS.map((def) => def.key).sort(),
    );
  });

  it("reject the label a user would most plausibly collide with", () => {
    expect(isReservedFieldKey(makeCustomFieldKey("V grade"))).toBe(true);
    expect(isReservedFieldKey(makeCustomFieldKey("Quality"))).toBe(true);
    expect(isReservedFieldKey(makeCustomFieldKey("Water level"))).toBe(false);
  });
});

describe("the refusal of a reserved key", () => {
  afterEach(() => {
    delete (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE;
  });

  it("suggests a name in the source language as written", () => {
    expect(reservedFieldKeyError("v_grade", "V grade")).toBe(
      "“V grade” is the name of a built-in attribute. Try a more specific name, like “V grade (mine)”.",
    );
  });

  // Mutation: write the suggestion as a plain template, `${label} (mine)`, inside `quote`.
  it("writes the suggested name through the catalogue, so it follows the language", () => {
    (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE = "en-XA";
    expect(reservedFieldKeyError("v_grade", "V grade")).not.toContain("(mine)");
  });
});

describe("the internal `_` namespace", () => {
  // THE INVARIANT THE WHOLE RESERVATION RESTS ON. `_sources` is safe from user
  // keys only because `makeCustomFieldKey` cannot produce a
  // leading underscore: it collapses every non-alphanumeric run to `_` and then
  // strips a leading and trailing one. Without this test that is a rule someone
  // has to remember; with it, breaking the slug function fails the build.
  it("cannot be reached by any label a user could type", () => {
    const labels = [
      "_hidden",
      "__dunder__",
      "  leading space",
      "!!! bangs",
      "-dashed-",
      "_",
      "___",
      "_ mixed _",
      "(parenthesised)",
      "🙂 emoji",
      "Ünïcödé",
    ];
    for (const label of labels) {
      const key = makeCustomFieldKey(label);
      expect(
        isInternalFieldValueKey(key),
        `"${label}" slugged to "${key}", which is in the internal namespace`,
      ).toBe(false);
    }
  });

  it("covers the key the migration parks data under", () => {
    expect(isInternalFieldValueKey(SOURCES_FIELD_KEY)).toBe(true);
  });

  it("does not claim an ordinary key", () => {
    expect(isInternalFieldValueKey("v_grade")).toBe(false);
    expect(isInternalFieldValueKey("water_temp")).toBe(false);
  });
});

// FILL IS THE TYPE, RING IS SHARED — two axes, so they cannot share
// ink. If the palette contained the shared marker's blue, a shared Marker
// would be a blue dot with a blue ring, indistinguishable from an owned one.
describe("SHARED_PLACE_COLOR", () => {
  it("is not available as a type colour", () => {
    expect(
      (PLACE_TYPE_COLORS as readonly string[]).map((c) => c.toUpperCase()),
    ).not.toContain(SHARED_PLACE_COLOR.toUpperCase());
  });

  it("is not the colour of any system type", () => {
    for (const type of SYSTEM_PLACE_TYPES) {
      expect(type.color.toUpperCase()).not.toBe(
        SHARED_PLACE_COLOR.toUpperCase(),
      );
    }
  });

  // A type colour that the palette does not contain cannot be checked for
  // contrast, and the system types are the ones every account starts with.
  it("gives every system type a colour from the curated palette", () => {
    for (const type of SYSTEM_PLACE_TYPES) {
      expect(
        (PLACE_TYPE_COLORS as readonly string[]).map((c) => c.toUpperCase()),
      ).toContain(type.color.toUpperCase());
    }
  });
});

describe("PLACE_TYPE_COLOR_NAMES", () => {
  it("names every colour in the palette, and nothing else", () => {
    expect(Object.keys(PLACE_TYPE_COLOR_NAMES).sort()).toEqual(
      [...PLACE_TYPE_COLORS].sort(),
    );
  });

  it("gives each colour its own name", () => {
    const names = Object.values(PLACE_TYPE_COLOR_NAMES);
    expect(new Set(names).size).toBe(names.length);
  });

  it("answers with the hex for a colour outside the palette", () => {
    expect(placeTypeColorName("#123456")).toBe("#123456");
    expect(placeTypeColorName(null)).toBe("No colour");
  });
});

describe("a place type's name is the user's only one of it", () => {
  const types = [
    { id: SYSTEM_PLACE_TYPE_IDS.canyon, name: "Canyon" },
    { id: "own-1", name: "Swimming hole" },
  ];

  it("compares names as a person reads them", () => {
    expect(nameKey("  Swimming   Hole ")).toBe("swimming hole");
    // Mutation: an exact `===` on the names.
    expect(placeTypeNameTaken("swimming hole", types)).toBe(true);
    expect(placeTypeNameTaken(" SWIMMING  HOLE ", types)).toBe(true);
    expect(placeTypeNameTaken("Cave", types)).toBe(false);
  });

  it("counts the built-ins, which belong to no account", () => {
    expect(placeTypeNameTaken("canyon", types)).toBe(true);
  });

  it("lets a type keep its own name, in any case", () => {
    expect(placeTypeNameTaken("Swimming Hole", types, "own-1")).toBe(false);
    expect(placeTypeNameTaken("Canyon", types, "own-1")).toBe(true);
  });

  it("words the form's refusal, and lets a legacy duplicate keep its name", () => {
    expect(placeTypeNameError("  ", types)).toBe("A place type needs a name.");
    expect(placeTypeNameError("canyon ", types)).toBe(
      "You already have a place type called “canyon”.",
    );
    expect(placeTypeNameError("Cave", types)).toBeNull();
    const legacy = { id: "own-2", name: "canyon" };
    expect(placeTypeNameError("Canyon", [...types, legacy], legacy)).toBeNull();
    expect(placeTypeNameError("swimming hole", types, legacy)).not.toBeNull();
  });

  it("finds the sync push a free name instead of refusing", () => {
    expect(freePlaceTypeName(" Cave ", types)).toBe("Cave");
    expect(freePlaceTypeName("canyon", types)).toBe("canyon (2)");
    expect(
      freePlaceTypeName("Canyon", [...types, { id: "x", name: "CANYON (2)" }]),
    ).toBe("Canyon (3)");
  });

  it("keeps a renamed duplicate inside the length limit", () => {
    const long = "a".repeat(PLACE_TYPE_NAME_MAX_LENGTH);
    const renamed = freePlaceTypeName(long, [{ id: "x", name: long }]);
    expect(renamed).toHaveLength(PLACE_TYPE_NAME_MAX_LENGTH);
    expect(renamed.endsWith(" (2)")).toBe(true);
  });
});

// Mutation: add VISITED_PLACE_COLOR to PLACE_TYPE_COLORS, or set it equal to
// SHARED_PLACE_COLOR, and this turns red.
describe("VISITED_PLACE_COLOR", () => {
  it("is reserved: no type colour and not the shared badge", () => {
    const visited = VISITED_PLACE_COLOR.toUpperCase();
    expect(
      (PLACE_TYPE_COLORS as readonly string[]).map((c) => c.toUpperCase()),
    ).not.toContain(visited);
    expect(visited).not.toBe(SHARED_PLACE_COLOR.toUpperCase());
  });
});

// Mutation that turns this red: set NEW_PLACE_TYPE_ICON_KEY to "map-pin".
describe("NEW_PLACE_TYPE_ICON_KEY", () => {
  it("is a choosable icon that no built-in type wears", () => {
    expect(PLACE_TYPE_ICON_KEYS).toContain(NEW_PLACE_TYPE_ICON_KEY);
    for (const type of SYSTEM_PLACE_TYPES) {
      expect(type.iconKey).not.toBe(NEW_PLACE_TYPE_ICON_KEY);
    }
  });
});
