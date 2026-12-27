import { afterEach, describe, expect, it } from "vitest";
import {
  TRIP_PLAN_FORM_PRESETS,
  TRIP_PLAN_FORM_PRESET_IDS,
  TRIP_PLAN_MAX_QUESTIONS,
  currentTripPlanAnswers,
  isDateOnly,
  isTripPlanItemNew,
  parseTripPlanAnswers,
  parseTripPlanCreate,
  parseTripPlanFilePatch,
  parseTripPlanFormCreate,
  parseTripPlanFormPatch,
  parseTripPlanItemAdd,
  parseTripPlanOrder,
  parseTripPlanPatch,
  parseTripPlanPlacePatch,
  parseTripPlanRoutePatch,
  parseTripPlanSectionCreate,
  parseTripPlanSectionPatch,
  parseTripTypeList,
  type TripPlanParsed,
  type TripPlanQuestion,
} from "./tripPlans.js";
import { apiSentenceViolations } from "./copyRules.js";
import { MAX_ROUTE_POINTS, ROUTE_ERRORS } from "./routeValidation.js";
import { setDisplayUnits } from "./units.js";

function value<T>(parsed: TripPlanParsed<T>): T {
  if (!("value" in parsed)) throw new Error(JSON.stringify(parsed));
  return parsed.value;
}
const sentence = (parsed: TripPlanParsed<unknown>) =>
  "sentence" in parsed ? parsed.sentence : undefined;
const isMalformed = (parsed: TripPlanParsed<unknown>) => "malformed" in parsed;

describe("plan create", () => {
  it("trims the name and fills the defaults", () => {
    expect(value(parseTripPlanCreate({ name: "  Wollangambe  " }))).toEqual({
      name: "Wollangambe",
      startDate: null,
      endDate: null,
      tripTypes: [],
    });
  });

  it("refuses an empty name, an end before the start, a doubled type", () => {
    expect(sentence(parseTripPlanCreate({ name: " " }))).toBe(
      "Give the plan a name.",
    );
    expect(
      sentence(
        parseTripPlanCreate({
          name: "x",
          startDate: "2026-11-09",
          endDate: "2026-11-08",
        }),
      ),
    ).toBe("The trip can't end before it starts.");
    expect(
      sentence(parseTripPlanCreate({ name: "x", tripTypes: ["A", "a"] })),
    ).toMatch(/same type twice/);
  });

  it("takes only real calendar days", () => {
    expect(isDateOnly("2026-02-28")).toBe(true);
    expect(isDateOnly("2026-02-30")).toBe(false);
    expect(isDateOnly("2026-2-3")).toBe(false);
    expect(
      isMalformed(parseTripPlanCreate({ name: "x", startDate: "soon" })),
    ).toBe(true);
  });
});

describe("trip types", () => {
  const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`);

  // api/AGENTS.md: an array over its cap is 413. Mutation: drop the 413 from
  // tripTypes()'s cap, or the cap on tripTypes.from.
  it("refuses a list over the cap with 413, on create and on both sides of a patch", () => {
    expect(parseTripPlanCreate({ name: "x", tripTypes: eleven })).toMatchObject(
      {
        status: 413,
      },
    );
    expect(
      parseTripPlanPatch({ tripTypes: { from: [], to: eleven } }),
    ).toMatchObject({ status: 413 });
    expect(
      parseTripPlanPatch({ tripTypes: { from: eleven, to: [] } }),
    ).toMatchObject({
      status: 413,
      malformed: "tripTypes.from is over the cap",
    });
  });

  it("names the list in a malformed detail", () => {
    expect(parseTripTypeList("x", "types")).toEqual({
      malformed: "types must be an array of strings",
    });
    expect(value(parseTripTypeList([" A ", "b"], "types"))).toEqual(["A", "b"]);
  });
});

describe("compare-and-set patches", () => {
  it("checks `to` with the create rules and `from` for shape only", () => {
    // A `from` of "" is a name the client saw before trimming rules: still
    // compared, never refused.
    expect(
      value(parseTripPlanPatch({ name: { from: "", to: " New " } })),
    ).toEqual({ name: { from: "", to: "New" } });
    expect(sentence(parseTripPlanPatch({ name: { from: "a", to: "" } }))).toBe(
      "Give the plan a name.",
    );
    expect(isMalformed(parseTripPlanPatch({ name: { to: "x" } }))).toBe(true);
    expect(isMalformed(parseTripPlanPatch({}))).toBe(true);
  });

  it("moves both dates together", () => {
    expect(
      value(
        parseTripPlanPatch({
          dates: {
            from: { startDate: null, endDate: null },
            to: { startDate: "2026-11-08", endDate: null },
          },
        }),
      ).dates,
    ).toEqual({
      from: { startDate: null, endDate: null },
      to: { startDate: "2026-11-08", endDate: null },
    });
  });

  it("patches sections and forms field by field", () => {
    expect(
      value(parseTripPlanSectionPatch({ body: { from: "a", to: "b\n\n" } })),
    ).toEqual({ body: { from: "a", to: "b" } });
    expect(
      value(
        parseTripPlanFormPatch({
          visibleTo: { from: "leaders", to: "members" },
        }),
      ),
    ).toEqual({ visibleTo: { from: "leaders", to: "members" } });
    expect(
      isMalformed(
        parseTripPlanFormPatch({ visibleTo: { from: "leaders", to: "all" } }),
      ),
    ).toBe(true);
  });
});

describe("order", () => {
  it("wants every id once, capped at both ends", () => {
    expect(value(parseTripPlanOrder({ ids: ["a", "b"] }, 3))).toEqual([
      "a",
      "b",
    ]);
    expect(isMalformed(parseTripPlanOrder({ ids: [] }, 3))).toBe(true);
    expect(isMalformed(parseTripPlanOrder({ ids: ["a", "a"] }, 3))).toBe(true);
    expect(parseTripPlanOrder({ ids: ["a", "b"] }, 1)).toMatchObject({
      status: 413,
    });
  });
});

describe("item add", () => {
  it("takes a kind and an id, and ignores the retired copyMedia", () => {
    expect(value(parseTripPlanItemAdd({ kind: "media", id: "a" }))).toEqual({
      kind: "media",
      id: "a",
    });
    expect(
      value(parseTripPlanItemAdd({ kind: "place", id: "a", copyMedia: false })),
    ).toEqual({ kind: "place", id: "a" });
    for (const body of [
      { kind: "topo", id: "a" },
      { kind: "place", id: "" },
      null,
    ])
      expect(isMalformed(parseTripPlanItemAdd(body))).toBe(true);
  });
});

describe("item add, new in the plan", () => {
  const place = {
    placeTypeId: "t",
    name: "Test drop",
    latitude: -33.7,
    longitude: 150.2,
  };
  const route = {
    name: " Test walk ",
    points: [
      [150.123456789, -33.6],
      [150.31, -33.61],
    ],
  };

  it("takes a place or a way to make, and says which it is", () => {
    const made = value(
      parseTripPlanItemAdd({
        kind: "place",
        new: { ...place, altNames: ["a"], elevation: null, notes: "n" },
      }),
    );
    expect(made).toEqual({
      kind: "place",
      new: { ...place, altNames: ["a"], elevation: null, notes: "n" },
    });
    expect(isTripPlanItemNew(made)).toBe(true);
    expect(
      isTripPlanItemNew(
        value(parseTripPlanItemAdd({ kind: "place", id: "a" })),
      ),
    ).toBe(false);
  });

  // Mutation: return the way's points and name as sent.
  it("trims and rounds a way as the way tools store it", () => {
    const made = value(parseTripPlanItemAdd({ kind: "route", new: route }));
    expect(made).toEqual({
      kind: "route",
      new: {
        name: "Test walk",
        points: [
          [150.123457, -33.6],
          [150.31, -33.61],
        ],
        anchors: null,
      },
    });
  });

  // Mutation: drop onlyFields from newPlace or newRoute.
  it("refuses what only a broken client sends", () => {
    const bodies: unknown[] = [
      { kind: "place", new: null },
      { kind: "place", new: { ...place, ownerId: "x" } },
      { kind: "place", new: { ...place, name: 3 } },
      { kind: "place", new: { ...place, latitude: "-33" } },
      { kind: "place", new: { ...place, placeTypeId: undefined } },
      { kind: "place", new: { ...place, altNames: "a" } },
      { kind: "place", new: { ...place, elevation: "4" } },
      { kind: "place", new: { ...place, fieldValues: [] } },
      { kind: "place", id: "a", new: place },
      { kind: "media", new: {} },
      { kind: "route", new: { ...route, placeId: "x" } },
      { kind: "route", new: { ...route, name: " " } },
      { kind: "route", new: { ...route, color: "chartreuse" } },
      { kind: "route", new: { ...route, points: [[150.3, -33.6]] } },
      { kind: "route", new: { ...route, anchors: [0, 9] } },
    ];
    for (const body of bodies)
      expect(
        isMalformed(parseTripPlanItemAdd(body)),
        JSON.stringify(body),
      ).toBe(true);
    expect(
      parseTripPlanItemAdd({
        kind: "place",
        new: { ...place, altNames: Array.from({ length: 51 }, () => "a") },
      }),
    ).toMatchObject({ status: 413 });
    // Mutation: drop the cap check in newRoute, and 1001 points is a 400.
    expect(
      parseTripPlanItemAdd({
        kind: "route",
        new: {
          ...route,
          points: Array.from({ length: MAX_ROUTE_POINTS + 1 }, () => [
            150, -33,
          ]),
        },
      }),
    ).toMatchObject({ status: 413 });
  });
});

describe("item edits", () => {
  const line = [
    [150.3, -33.6],
    [150.31, -33.61],
  ];

  it("takes each kind's fields as pairs, and only those", () => {
    expect(
      value(
        parseTripPlanPlacePatch({
          altNames: { from: ["a"], to: null },
          fieldValues: { v_grade: { from: null, to: 3 } },
        }),
      ),
    ).toEqual({
      altNames: { from: ["a"], to: [] },
      fieldValues: { v_grade: { from: null, to: 3 } },
    });
    expect(
      value(
        parseTripPlanRoutePatch({
          geometry: {
            from: { points: line, anchors: null },
            to: { points: [[150.3000004, -33.6], line[1]] },
          },
        }),
      ),
    ).toEqual({
      geometry: {
        from: { points: line, anchors: null },
        to: { points: line, anchors: null },
      },
    });
    expect(
      value(parseTripPlanFilePatch({ displayName: { from: null, to: "x" } })),
    ).toEqual({ displayName: { from: null, to: "x" } });
    for (const parsed of [
      parseTripPlanPlacePatch({ ownerId: { from: null, to: "a" } }),
      parseTripPlanPlacePatch({ fieldValues: {} }),
      parseTripPlanRoutePatch({}),
      parseTripPlanFilePatch({ filename: { from: null, to: "x" } }),
    ])
      expect(isMalformed(parsed)).toBe(true);
  });

  // Mutation: take `from` unchecked, as the compare reads it.
  it("refuses a malformed from, and caps its arrays as their to", () => {
    for (const parsed of [
      parseTripPlanPlacePatch({ name: { from: 3, to: "x" } }),
      parseTripPlanPlacePatch({
        position: { from: "x", to: { latitude: -33.7, longitude: 150.3 } },
      }),
      parseTripPlanPlacePatch({ notes: { from: 3, to: "x" } }),
      parseTripPlanRoutePatch({ name: { from: 3, to: "x" } }),
      parseTripPlanRoutePatch({ color: { from: 3, to: "#fff" } }),
      parseTripPlanPlacePatch({ elevation: { from: "1", to: 1 } }),
      parseTripPlanRoutePatch({ geometry: { from: 5, to: { points: line } } }),
      parseTripPlanRoutePatch({
        geometry: { from: { points: [["a", 1]] }, to: { points: line } },
      }),
      parseTripPlanFilePatch({ displayName: { from: 1, to: "x" } }),
    ])
      expect(parsed).toEqual({ malformed: expect.any(String) });
    // No stored route has fewer than two points, or one anchor: a from like
    // that can only be a broken client's. Mutation: drop either lower bound
    // in seenGeometry.
    for (const from of [
      { points: [] },
      { points: [line[0]] },
      { points: line, anchors: [] },
      { points: line, anchors: [0] },
    ])
      expect(
        parseTripPlanRoutePatch({ geometry: { from, to: { points: line } } }),
      ).toEqual({ malformed: expect.any(String) });
    for (const parsed of [
      parseTripPlanPlacePatch({
        altNames: { from: Array(51).fill("a"), to: [] },
      }),
      parseTripPlanRoutePatch({
        geometry: {
          from: { points: Array(1001).fill(line[0]), anchors: null },
          to: { points: line },
        },
      }),
    ])
      expect(parsed).toMatchObject({ status: 413 });
  });

  // Mutation: skip the points check when geometry.to has none (the detail
  // goes from "points is required" to a shape complaint).
  it("refuses a geometry with no points to save", () => {
    expect(
      parseTripPlanRoutePatch({
        geometry: { from: { points: line }, to: {} },
      }),
    ).toEqual({ malformed: ROUTE_ERRORS.pointsRequired });
    for (const to of [{}, { anchors: null }, { points: [line[0]] }])
      expect(
        isMalformed(
          parseTripPlanRoutePatch({
            geometry: { from: { points: line }, to },
          }),
        ),
      ).toBe(true);
  });
});

describe("the swim question", () => {
  afterEach(() => setDisplayUnits("metric"));
  const swim = () =>
    TRIP_PLAN_FORM_PRESETS.experience.questions.find((q) => q.id === "swim")!;

  // Mutation: drop the imperial branch of the `label` getter, or read the
  // label once at import (a plain property).
  it("asks for 50 m, or 50 yards for a reader on imperial units, and is the same question", () => {
    expect(swim().label).toBe("Can you swim 50 m in a pack?");
    setDisplayUnits("imperial");
    expect(swim().label).toBe("Can you swim 50 yards in a pack?");
    expect(swim()).toMatchObject({ id: "swim", kind: "yesNo", required: true });
  });

  // Mutation: drop the imperial branch of the `label` getter.
  it("is saved with the label it had when the form was made", () => {
    setDisplayUnits("imperial");
    const saved = JSON.parse(
      JSON.stringify(TRIP_PLAN_FORM_PRESETS.experience),
    ) as typeof TRIP_PLAN_FORM_PRESETS.experience;
    expect(saved.questions.find((q) => q.id === "swim")?.label).toBe(
      "Can you swim 50 yards in a pack?",
    );
  });
});

describe("forms", () => {
  it("every preset is a form its own validator accepts, unchanged", () => {
    for (const id of TRIP_PLAN_FORM_PRESET_IDS) {
      const preset = TRIP_PLAN_FORM_PRESETS[id];
      expect(preset.preset).toBe(id);
      expect(value(parseTripPlanFormCreate(preset))).toEqual(preset);
    }
  });

  // Mutation: drop the "rules" case in parseTripPlanFormCreate.
  it("takes a retired preset from an older build as no preset", () => {
    const form = value(
      parseTripPlanFormCreate({
        ...TRIP_PLAN_FORM_PRESETS.carpool,
        preset: "rules",
      }),
    );
    expect(form.preset).toBeNull();
  });

  it("drops options from a kind that has none, and refuses a choice without two", () => {
    const form = value(
      parseTripPlanFormCreate({
        title: "T",
        visibleTo: "leaders",
        questions: [
          {
            id: "q",
            kind: "text",
            label: "Q",
            required: false,
            options: [{ id: "a", label: "A" }],
          },
        ],
      }),
    );
    expect(form.questions[0]).toEqual({
      id: "q",
      kind: "text",
      label: "Q",
      required: false,
    });
    expect(
      sentence(
        parseTripPlanFormCreate({
          title: "T",
          visibleTo: "leaders",
          questions: [
            {
              id: "q",
              kind: "choice",
              label: "Q",
              required: false,
              options: [],
            },
          ],
        }),
      ),
    ).toMatch(/at least 2 options/);
  });

  it("caps questions at both ends", () => {
    const base = { title: "T", visibleTo: "leaders" };
    expect(sentence(parseTripPlanFormCreate({ ...base, questions: [] }))).toBe(
      "A form needs at least one question.",
    );
    const many = Array.from(
      { length: TRIP_PLAN_MAX_QUESTIONS + 1 },
      (_, i) => ({
        id: `q${i}`,
        kind: "yesNo",
        label: "Q",
        required: false,
      }),
    );
    expect(parseTripPlanFormCreate({ ...base, questions: many })).toMatchObject(
      {
        status: 413,
      },
    );
  });

  // An answer object is a plain object: an id it already has (`__proto__`,
  // `toString`) can't hold an answer. Mutation: drop the Object.prototype
  // check in questionId.
  it("refuses a question id a plain object already has", () => {
    const base = { title: "T", visibleTo: "leaders" };
    for (const id of ["__proto__", "toString", "constructor"])
      expect(
        isMalformed(
          parseTripPlanFormCreate({
            ...base,
            questions: [{ id, kind: "text", label: "Q", required: true }],
          }),
        ),
      ).toBe(true);
  });

  it("caps the arrays it drops or only compares", () => {
    const base = { title: "T", visibleTo: "leaders" };
    const options = Array.from({ length: 31 }, (_, i) => ({
      id: `o${i}`,
      label: "O",
    }));
    expect(
      parseTripPlanFormCreate({
        ...base,
        questions: [
          { id: "q", kind: "text", label: "Q", required: false, options },
        ],
      }),
    ).toMatchObject({ status: 413 });
    const q = { id: "q", kind: "yesNo", label: "Q", required: false };
    expect(
      parseTripPlanFormPatch({
        questions: { from: Array.from({ length: 41 }, () => q), to: [q] },
      }),
    ).toMatchObject({ status: 413 });
  });

  // The print summary reads these answers by question id. Mutation: rename
  // safetyContacts' phone to tel.
  it("pins the question ids the print summary reads", () => {
    const ids = (id: "safetyContacts" | "carpool") =>
      TRIP_PLAN_FORM_PRESETS[id].questions.map((q) => q.id);
    expect(ids("safetyContacts")).toEqual(
      expect.arrayContaining(["name", "phone", "name2", "phone2"]),
    );
    expect(ids("carpool")).toEqual(
      expect.arrayContaining(["mode", "seats", "from"]),
    );
  });

  it("refuses a repeated question id or an unknown preset as malformed", () => {
    const q = { id: "q", kind: "yesNo", label: "Q", required: false };
    const base = { title: "T", visibleTo: "leaders" };
    expect(
      isMalformed(parseTripPlanFormCreate({ ...base, questions: [q, q] })),
    ).toBe(true);
    expect(
      isMalformed(
        parseTripPlanFormCreate({ ...base, preset: "medical", questions: [q] }),
      ),
    ).toBe(true);
  });
});

describe("answers", () => {
  const questions = TRIP_PLAN_FORM_PRESETS.carpool.questions;
  const gear = TRIP_PLAN_FORM_PRESETS.gear.questions;
  const rules: TripPlanQuestion[] = [
    { id: "agree", kind: "agree", label: "Agree", required: true },
  ];

  it("normalises: trims text, drops what says nothing, dedupes ticks", () => {
    expect(
      value(
        parseTripPlanAnswers(questions, {
          mode: "lift",
          from: "  Katoomba ",
          notes: "",
          seats: null,
        }),
      ),
    ).toEqual({ mode: "lift", from: "Katoomba" });
    expect(
      value(parseTripPlanAnswers(gear, { items: ["helmet", "helmet"] })),
    ).toEqual({ items: ["helmet"] });
    expect(value(parseTripPlanAnswers(gear, { items: [] }))).toEqual({});
  });

  it("wants every required question, and an agree box ticked", () => {
    expect(sentence(parseTripPlanAnswers(questions, {}))).toBe(
      "Answer every question marked required.",
    );
    expect(sentence(parseTripPlanAnswers(rules, { agree: false }))).toBe(
      "Answer every question marked required.",
    );
    expect(value(parseTripPlanAnswers(rules, { agree: true }))).toEqual({
      agree: true,
    });
  });

  // A stale form, not a broken client: the person gets a sentence to act on.
  // Mutation: refuse any of these with bad(...) again.
  it("asks the person to check a form that changed since they opened it", () => {
    const changed =
      "This form changed since you opened it. Check it, then answer again.";
    const stale = [
      parseTripPlanAnswers(questions, { mode: "bus" }),
      parseTripPlanAnswers(questions, { mode: "lift", ghost: "x" }),
      parseTripPlanAnswers(questions, { mode: "lift", seats: "two" }),
      parseTripPlanAnswers(gear, { items: ["helmet", "crampons"] }),
      parseTripPlanAnswers(TRIP_PLAN_FORM_PRESETS.experience.questions, {
        trips: "few",
        abseil: "yes",
        swim: true,
      }),
      parseTripPlanAnswers(questions, { mode: "lift", from: 5 }),
      parseTripPlanAnswers(rules, { agree: "yes" }),
    ];
    for (const parsed of stale)
      expect(parsed).toEqual({ sentence: changed, status: 409 });
    expect(
      sentence(parseTripPlanAnswers(questions, { mode: "lift", seats: -1 })),
    ).toBe("Answer with a whole number, 0 or more.");
  });

  // ADR 0033: what no leader edit could make valid is a broken client's.
  // Mutation: replace the shape gate's bad() with stale().
  it("refuses as malformed a value no kind takes", () => {
    for (const answers of [
      { mode: "lift", notes: {} },
      { mode: [["x"]] },
      { mode: "lift", from: ["Katoomba", 1] },
    ])
      expect(isMalformed(parseTripPlanAnswers(questions, answers))).toBe(true);
    expect(isMalformed(parseTripPlanAnswers(gear, { items: [1] }))).toBe(true);
    expect(
      isMalformed(parseTripPlanAnswers(gear, { items: ["helmet", {}] })),
    ).toBe(true);
  });

  it("caps a tick list at the number of options", () => {
    const many = Array.from({ length: 31 }, () => "helmet");
    expect(parseTripPlanAnswers(gear, { items: many })).toMatchObject({
      status: 413,
    });
  });

  it("reads a stored answer against the form as it is now", () => {
    const edited: TripPlanQuestion[] = [
      { id: "mode", kind: "yesNo", label: "Driving?", required: true },
      questions[2],
    ];
    expect(
      currentTripPlanAnswers(edited, {
        mode: "lift",
        from: "Katoomba",
        seats: 2,
      }),
    ).toEqual({ from: "Katoomba" });
    expect(currentTripPlanAnswers(edited, "junk")).toEqual({});
  });

  // Mutation: drop the multiChoice filter in currentTripPlanAnswers.
  it("keeps the ticks whose options are still there", () => {
    const fewer: TripPlanQuestion[] = [
      {
        ...gear[0],
        options: gear[0].options?.filter((o) => o.id !== "dryBag"),
      },
    ];
    expect(
      currentTripPlanAnswers(fewer, { items: ["harness", "dryBag"] }),
    ).toEqual({ items: ["harness"] });
    expect(currentTripPlanAnswers(fewer, { items: ["dryBag"] })).toEqual({});
  });
});

// Every refusal is logged (malformed detail) or shown (sentence), so neither
// may carry what the person wrote. Mutation that turns it red: put the value
// into any `bad(...)` detail or `say` hole, e.g. `bad(\`${what}: ${value}\`)`.
// In `cas` only a `JSON.stringify(value)` echo shows: there the value is an
// object, which a template prints as "[object Object]".
describe("a refusal never echoes what the person wrote", () => {
  const secret = "Mira 0400 123 456 Hidden Gorge";
  const long = `${secret} `.repeat(400);
  const q = (over: object) => ({
    id: "q",
    kind: "text",
    label: secret,
    required: true,
    ...over,
  });
  const form = (over: object) => ({
    title: secret,
    visibleTo: "leaders",
    questions: [q({})],
    ...over,
  });
  const cases: TripPlanParsed<unknown>[] = [
    parseTripPlanCreate({ name: long }),
    parseTripPlanCreate({ name: [secret] }),
    parseTripPlanPatch({ dates: secret }),
    parseTripPlanCreate({ name: "x", tripTypes: secret }),
    parseTripPlanPatch({ name: { to: secret } }),
    parseTripPlanCreate({ name: secret, startDate: secret }),
    parseTripPlanCreate({ name: secret, tripTypes: [long] }),
    parseTripPlanCreate({ name: secret, tripTypes: [secret, secret] }),
    parseTripPlanPatch({ name: { from: 7, to: secret } }),
    parseTripPlanPatch({ tripTypes: { from: secret, to: [] } }),
    parseTripPlanPlacePatch({ name: { from: secret, to: 1 } }),
    parseTripPlanPlacePatch({ position: { from: secret, to: secret } }),
    parseTripPlanRoutePatch({ geometry: { from: secret, to: secret } }),
    parseTripPlanFilePatch({ displayName: { from: [secret], to: secret } }),
    parseTripPlanSectionCreate({ title: long }),
    parseTripPlanSectionCreate({ title: secret, body: long.repeat(10) }),
    parseTripPlanSectionPatch({ title: { from: secret, to: 1 } }),
    parseTripPlanFormCreate(form({ title: long })),
    parseTripPlanFormCreate(form({ preset: secret })),
    parseTripPlanFormCreate(form({ questions: [q({ label: long })] })),
    parseTripPlanFormCreate(form({ questions: [q({ id: secret })] })),
    parseTripPlanFormCreate(form({ questions: [q({ kind: secret })] })),
    parseTripPlanFormCreate(form({ questions: [q({ help: long })] })),
    parseTripPlanFormCreate(
      form({
        questions: [
          q({
            kind: "choice",
            options: [
              { id: "a", label: long },
              { id: "b", label: "B" },
            ],
          }),
        ],
      }),
    ),
    parseTripPlanFormPatch({ visibleTo: { from: secret, to: "members" } }),
    parseTripPlanAnswers([q({})] as TripPlanQuestion[], { q: long }),
    parseTripPlanAnswers([q({})] as TripPlanQuestion[], { q: 5 }),
    parseTripPlanAnswers([q({})] as TripPlanQuestion[], { [secret]: "x" }),
    parseTripPlanAnswers(TRIP_PLAN_FORM_PRESETS.carpool.questions, {
      mode: secret,
    }),
    parseTripPlanAnswers(TRIP_PLAN_FORM_PRESETS.gear.questions, {
      items: [secret],
    }),
  ];

  it.each(cases.map((parsed, index) => [index, parsed]))(
    "case %i",
    (_index, parsed) => {
      expect("value" in parsed).toBe(false);
      const out = JSON.stringify(parsed);
      for (const word of ["Mira", "0400", "Hidden"])
        expect(out).not.toContain(word);
    },
  );

  it("its sentences keep the API's copy rules", () => {
    for (const parsed of cases)
      if ("sentence" in parsed)
        expect(apiSentenceViolations(parsed.sentence)).toEqual([]);
  });
});
