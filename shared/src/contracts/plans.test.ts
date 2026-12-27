import { describe, expect, it, vi } from "vitest";
import { SYSTEM_PLACE_TYPES } from "../placeTypes.js";
import { contractSectionKeys, contractSectionsFor } from "./types.js";
import { answersFromDraft } from "../tripPlanAnswerDraft.js";
import {
  TRIP_PLAN_FORM_PRESETS,
  TRIP_PLAN_ROLES,
  TRIP_PLAN_ROLES_PICK_ORDER,
  type TripPlanQuestion,
  type TripPlanSummary,
  type DateOnly,
} from "../tripPlans.js";
import {
  planCountsLabel,
  tripPlanBulkConfirm,
  tripPlanBulkDone,
  tripPlanBulkOffers,
  planDeleteConfirm,
  planFormDeleteConfirm,
  planVerbs,
  planVerbsFor,
  PLAN_ADD_VERBS,
  PLAN_ITEM_ADD,
  PLAN_ITEM_ADD_VERBS,
  planItemAddMenu,
  PLAN_FORM_VERBS,
  PLAN_SECTION_VERBS,
  PLAN_VERB_LISTS,
  sortTripPlans,
  tripPlanAddedByLine,
  tripPlanPlaceType,
  tripPlanSetAsideRows,
  tripPlanBucket,
  tripPlanCounts,
  tripPlanCountsAddedBy,
  tripPlanDatesLabel,
  tripPlanDatesLine,
  tripPlanGoing,
  tripPlanInPlanNow,
  tripPlanInviteLists,
  TRIP_PLAN_ROLE_ABOUT,
  tripPlanIsDated,
  tripPlanIsOver,
  tripPlanLeaveState,
  tripPlanNotice,
  tripPlanRoleWord,
  tripPlanRowPill,
  tripPlanRowSubtitle,
  tripPlansBadgeCount,
  TRIP_PLAN_PAGE,
  tripPlansEmpty,
  tripPlansHeroTitle,
  tripPlanTripLogPrefill,
  tripPlanNextOuting,
  formatTripDates,
  tripPlanAnswerText,
  tripPlanSeesAnswers,
  tripPlanVisibilityLine,
  TRIP_PLAN_PRINTED_COLUMNS,
  TRIP_PLAN_PRINTED_PRESETS,
  planItemDeleteConfirm,
  planItemVerbs,
  tripPlanAddable,
  tripPlanInPlanIds,
  tripPlanAddCopiesLabel,
  tripPlanAddCopyPrice,
  planMemberVerbs,
  planRemoveConfirm,
  planSelfRoleConfirm,
  tripPlanInviteePill,
  tripPlanFilesChargedTo,
  tripPlanInviteLinkLine,
  tripPlanAnswerRows,
  tripPlanAnswerTable,
  TRIP_PLAN_ANSWER_MISSING,
  tripPlanQuestionChoices,
  opensPreview,
  tripPlanInvitePage,
  TRIP_PLAN_PREVIEW,
  tripPlanTripLogPlacesLine,
  tripPlanAddCopyPriceLine,
  tripPlanAddOutcome,
  tripPlanAddKey,
  tripPlanAddPicks,
  tripPlanFormUnanswered,
  tripPlanFormsToAnswer,
  tripPlanFormsToAnswerLine,
  tripPlanFormTally,
  tripPlanFormTallyLines,
  tripPlanFormsUrgent,
} from "./index.js";

import { formatDateKey, formatTripDate } from "../logbook.js";

const TODAY = "2026-10-19";

function summary(over: Partial<TripPlanSummary>): TripPlanSummary {
  return {
    id: "p",
    name: "Wollangambe trip",
    startDate: null,
    endDate: null,
    tripTypes: [],
    archivedAt: null,
    updatedAt: "2026-10-01T00:00:00.000Z",
    status: "active",
    role: "member",
    unansweredForms: 0,
    ...over,
  };
}

describe("the plans list", () => {
  // Mutation: make the last day `startDate ?? endDate`, and a trip running
  // today moves to Past and is called over.
  it("keeps a plan upcoming through its last day, and one with no dates", () => {
    const running = summary({ startDate: "2026-10-18", endDate: "2026-10-20" });
    expect(tripPlanBucket(running, TODAY)).toBe("upcoming");
    expect(tripPlanIsOver(running, TODAY)).toBe(false);
    expect(tripPlanBucket(summary({ endDate: TODAY }), TODAY)).toBe("upcoming");
    // Mutation: `last <= today`, and on the trip's last day it is called
    // over and Start a trip log enables.
    expect(tripPlanIsOver(summary({ endDate: TODAY }), TODAY)).toBe(false);
    expect(tripPlanBucket(summary({}), TODAY)).toBe("upcoming");
    expect(tripPlanBucket(summary({ endDate: "2026-10-18" }), TODAY)).toBe(
      "past",
    );
    // No end: the start is the last day.
    const startOnly = summary({ startDate: "2026-10-18" });
    expect(tripPlanBucket(startOnly, TODAY)).toBe("past");
    expect(tripPlanIsOver(startOnly, TODAY)).toBe(true);
    expect(tripPlanIsOver(summary({}), TODAY)).toBe(false);
    // Mutation: test startDate only in tripPlanIsDated.
    expect(tripPlanIsDated(startOnly)).toBe(true);
    expect(tripPlanIsDated(summary({ endDate: TODAY }))).toBe(true);
    expect(tripPlanIsDated(summary({}))).toBe(false);
    expect(
      tripPlanBucket(
        summary({ endDate: "2027-01-01", archivedAt: "2026-10-01" }),
        TODAY,
      ),
    ).toBe("archived");
  });

  it("puts the soonest trip first while coming, the newest first once over, undated last", () => {
    const a = summary({ id: "a", startDate: "2026-11-08" });
    const b = summary({ id: "b", startDate: "2026-10-25" });
    const c = summary({ id: "c" });
    // Only an end date: it sorts by that day, not with the undated.
    const d = summary({ id: "d", endDate: "2026-11-01" });
    expect(sortTripPlans([c, a, d, b], "upcoming").map((p) => p.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
    expect(sortTripPlans([b, c, a], "past").map((p) => p.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("says the dates as a range, with the year only when it is another", () => {
    expect(tripPlanDatesLabel("2026-11-07", "2026-11-08", 2026)).toBe(
      "Sat 7 – Sun 8 Nov",
    );
    expect(tripPlanDatesLabel("2026-10-31", "2026-11-02", 2026)).toBe(
      "Sat 31 Oct – Mon 2 Nov",
    );
    expect(tripPlanDatesLabel("2026-12-31", "2027-01-01", 2026)).toBe(
      "Thu 31 Dec – Fri 1 Jan 2027",
    );
    expect(tripPlanDatesLabel("2025-11-08", null, 2026)).toBe("Sat 8 Nov 2025");
    expect(tripPlanDatesLabel(null, null)).toBe("No dates yet");
  });

  it("marks an invite and a request over a role, and a member not at all", () => {
    expect(
      tripPlanRowPill(summary({ status: "invited", role: "leader" })),
    ).toBe("Invited");
    expect(tripPlanRowPill(summary({ status: "requested" }))).toBe("Waiting");
    expect(tripPlanRowPill(summary({ role: "editor" }))).toBe("Editor");
    expect(tripPlanRowPill(summary({}))).toBeNull();
  });

  it("says who a request waits on in place of the dates", () => {
    expect(
      tripPlanRowSubtitle(
        summary({
          status: "requested",
          waitingFor: { id: "u", username: "mira" },
        }),
      ),
    ).toBe("Waiting for mira to accept you");
  });

  it("badges the invites the caller has not answered", () => {
    expect(
      tripPlansBadgeCount([
        summary({ status: "invited" }),
        summary({ status: "requested" }),
        summary({}),
      ]),
    ).toBe(1);
  });

  it("tells no plans at all from an empty bucket", () => {
    expect(tripPlansEmpty(0, "past").title).toBe("No plans yet");
    expect(tripPlansEmpty(2, "past").title).toBe("No past plans");
    expect(tripPlansEmpty(2, "archived").title).toBe("Nothing archived");
    // Past says where plans arrive; no other bucket needs the line.
    expect(tripPlansEmpty(2, "past").body).toMatch(/dates have passed/);
    expect(tripPlansEmpty(2, "upcoming").body).toBeUndefined();
  });
});

describe("Logjam GPS's plans hero", () => {
  const hero = (plans: TripPlanSummary[]) =>
    tripPlansHeroTitle(plans, TODAY, 2026);

  it("leads with a trip under way", () => {
    expect(
      hero([
        summary({ name: "Soon", startDate: "2026-10-25" }),
        summary({
          name: "Now",
          startDate: "2026-10-18",
          endDate: "2026-10-20",
        }),
      ]),
    ).toBe("On now: Now");
  });

  it("else the next trip the caller is in, by its first day", () => {
    expect(
      hero([
        summary({ name: "Later", startDate: "2026-12-01" }),
        summary({ name: "Soon", startDate: "2026-11-08" }),
        summary({
          name: "Asked",
          startDate: "2026-10-20",
          status: "requested",
        }),
      ]),
    ).toBe("Next: Soon, Sun 8 Nov");
    expect(hero([summary({ name: "Ends", endDate: "2026-10-25" })])).toBe(
      "Next: Ends, until Sun 25 Oct",
    );
  });

  it("leaves undated plans out, and says when nothing is planned or there are no plans", () => {
    expect(hero([summary({ name: "Someday" })])).toBe("Nothing planned");
    expect(hero([summary({ startDate: "2026-01-01" })])).toBe(
      "Nothing planned",
    );
    expect(hero([])).toBe("No plans yet");
  });
});

describe("a plan's page", () => {
  it("shows one notice, archived first, then the trip being over", () => {
    expect(tripPlanNotice({ archived: true, over: true })?.kind).toBe(
      "archived",
    );
    expect(tripPlanNotice({ archived: false, over: true })).toEqual({
      kind: "over",
      icon: "trip",
      text: "This trip is over.",
    });
    expect(tripPlanNotice({ archived: false, over: false })).toBeNull();
  });

  it("names a leader's and an editor's role on the dates line, and a member's not", () => {
    const plan = {
      startDate: "2026-11-07",
      endDate: "2026-11-08",
      tripTypes: ["canyoning"],
    };
    const label = (type: string) => type;
    expect(tripPlanDatesLine(plan, "leader", label, 2026)).toBe(
      "Sat 7 – Sun 8 Nov · canyoning · You're a leader",
    );
    expect(tripPlanDatesLine(plan, "member", label, 2026)).toBe(
      "Sat 7 – Sun 8 Nov · canyoning",
    );
  });

  it("lists who's going, leaders first, and never who is invited or asking", () => {
    const member = (
      username: string,
      role: "leader" | "editor" | "member",
      status: "active" | "invited" | "requested" = "active",
    ) => ({ username, role, status });
    // Mutation: filter out only `requested`, and the invited leader is
    // listed as going.
    expect(
      tripPlanGoing([
        member("tom", "member"),
        member("sue", "editor"),
        member("ann", "member", "requested"),
        member("lee", "leader", "invited"),
        member("mira", "leader"),
        member("bo", "member"),
      ]).map((m) => m.username),
    ).toEqual(["mira", "sue", "tom", "bo"]);
  });

  it("names every role in one word, and a member's row says nothing", () => {
    expect(
      ["leader", "editor", "member"].map((role) =>
        tripPlanRoleWord(role as "leader"),
      ),
    ).toEqual(["Leader", "Editor", "Member"]);
    // Mutation: give "member" a pill in tripPlanRowPill.
    expect(tripPlanRowPill({ status: "active", role: "member" })).toBeNull();
    expect(tripPlanRowPill({ status: "active", role: "editor" })).toBe(
      "Editor",
    );
  });

  it("says what the plan holds now under a changed field, and an empty one as nothing", () => {
    expect(tripPlanInPlanNow("Sat 7 Nov")).toBe("In the plan now: Sat 7 Nov");
    expect(tripPlanInPlanNow("")).toBe("In the plan now: nothing");
  });

  it("says who added an item, and nothing once their account is gone", () => {
    expect(tripPlanAddedByLine({ username: "tom" })).toBe("Added by tom");
    expect(tripPlanAddedByLine(null)).toBeUndefined();
  });
});

describe("a plan's verbs", () => {
  const state = {
    archived: false,
    dated: true,
    over: false,
    alone: false,
    soleLeader: false,
  };
  const ids = (verbs: { id: string }[]) => verbs.map((verb) => verb.id);

  it("gives a member no verb the API refuses them", () => {
    expect(ids(planVerbs("web", "member", state))).toEqual([
      "print",
      "tripLog",
      "leave",
    ]);
  });

  // Mutation: drop the tripLog map in planVerbs, and the verb runs before
  // the trip has happened.
  it("offers Start a trip log before the trip, disabled with the reason", () => {
    const before = planVerbs("web", "member", state).find(
      (verb) => verb.id === "tripLog",
    );
    expect(before?.disabledReason).toBe("After the trip");
    const after = planVerbs("web", "member", { ...state, over: true }).find(
      (verb) => verb.id === "tripLog",
    );
    expect(after?.disabledReason).toBeUndefined();
  });

  // Mutation: drop the `dated` check, and an undated plan waits "After the
  // trip" for a trip nobody can date (members cannot edit dates).
  it("leaves Start a trip log out while the plan has no dates", () => {
    expect(
      ids(planVerbs("web", "member", { ...state, dated: false })),
    ).not.toContain("tripLog");
  });

  it("leaves Leave out for the only person and the only leader, whom the API refuses", () => {
    expect(
      ids(planVerbs("web", "leader", { ...state, alone: true })),
    ).not.toContain("leave");
    expect(
      ids(planVerbs("web", "leader", { ...state, soleLeader: true })),
    ).not.toContain("leave");
    expect(
      tripPlanLeaveState({
        myRole: "leader",
        members: [
          { role: "leader", status: "active" },
          { role: "member", status: "active" },
          { role: "leader", status: "invited" },
        ],
      }),
    ).toEqual({ alone: false, soleLeader: true });
    expect(
      tripPlanLeaveState({
        myRole: "member",
        members: [{ role: "member", status: "active" }],
      }),
    ).toEqual({ alone: true, soleLeader: false });
    // Mutation: count every member row, not the active ones, and someone
    // alone with an invite out is offered a Leave the API refuses.
    expect(
      tripPlanLeaveState({
        myRole: "member",
        members: [
          { role: "member", status: "active" },
          { role: "leader", status: "invited" },
        ],
      }),
    ).toEqual({ alone: true, soleLeader: false });
  });

  it("offers Archive or Bring back by the plan's state, and only what the API serves on an archived plan", () => {
    expect(ids(planVerbs("web", "leader", { ...state, over: true }))).toEqual([
      "edit",
      "print",
      "tripLog",
      "archive",
      "leave",
      "delete",
    ]);
    expect(
      ids(planVerbs("web", "leader", { ...state, archived: true, over: true })),
    ).toEqual(["print", "tripLog", "unarchive", "leave", "delete"]);
  });

  // Mutation: drop the `whenArchived` filter in planVerbsFor, and a client
  // offers writes the API refuses with 409 on an archived plan.
  it("offers no add, section or form verb on an archived plan", () => {
    for (const list of [PLAN_ADD_VERBS, PLAN_SECTION_VERBS, PLAN_FORM_VERBS])
      expect(planVerbsFor(list, "web", "leader", { archived: true })).toEqual(
        [],
      );
  });

  // Mutation: list an id the add verbs lack, or leave "import" out, and a
  // client's Map view offers a button that runs nothing, or no import.
  it("names the add verbs that put an item in the plan, each a real one", () => {
    const ids = PLAN_ADD_VERBS.map((verb) => verb.id) as string[];
    for (const id of PLAN_ITEM_ADD_VERBS) expect(ids).toContain(id);
    expect([...PLAN_ITEM_ADD_VERBS]).toEqual([
      "copyPlace",
      "copyWay",
      "newPlace",
      "route",
      "import",
      "file",
    ]);
    // In the menu's order, so the Map's buttons read as the menu does.
    expect(
      ids.filter((id) =>
        (PLAN_ITEM_ADD_VERBS as readonly string[]).includes(id),
      ),
    ).toEqual([...PLAN_ITEM_ADD_VERBS]);
  });

  // Mutation: skip the PLAN_ITEM_ADD_VERBS filter, and the one button's menu
  // offers the write-up, form or invite verbs; ignore `archived`, and a
  // finished plan offers adds the API refuses; reorder the declaration, and
  // the new-item verbs lose their rule.
  it.each(["web", "gps"] as const)(
    "gives %s's one add button its menu, by role and archive",
    (platform) => {
      expect(PLAN_ITEM_ADD.label).toBe("Add a place, way or file");
      for (const role of ["leader", "editor", "member"] as const) {
        const menu = planItemAddMenu(platform, role, false)!;
        expect(menu.label).toBe(PLAN_ITEM_ADD.label);
        expect(menu.verbs.map((verb) => verb.id)).toEqual([
          ...PLAN_ITEM_ADD_VERBS,
        ]);
        // A rule between what is copied from the account and what is made.
        expect(
          menu.verbs.filter((verb) => verb.separated).map((verb) => verb.id),
        ).toEqual(["newPlace"]);
      }
      expect(planItemAddMenu(platform, "leader", true)).toBeNull();
    },
  );

  it("prints on Logjam Web only; both clients build forms", () => {
    const live = { archived: false };
    for (const platform of ["gps", "web"] as const)
      expect(
        ids(planVerbsFor(PLAN_ADD_VERBS, platform, "leader", live)),
      ).toEqual([
        "section",
        "copyPlace",
        "copyWay",
        "newPlace",
        "route",
        "import",
        "file",
        "form",
        "invite",
      ]);
    expect(ids(planVerbsFor(PLAN_FORM_VERBS, "gps", "leader", live))).toEqual([
      "edit",
      "delete",
    ]);
    expect(ids(planVerbs("gps", "member", state))).toEqual([
      "tripLog",
      "leave",
    ]);
  });

  // Mutation: drop `reason` from `form` or `print`.
  it("gives a reason for each verb only one client has, and for no other", () => {
    for (const list of PLAN_VERB_LISTS)
      for (const verb of list)
        expect("on" in verb, verb.id).toBe("reason" in verb || "gap" in verb);
  });

  it("counts what a delete takes, leaving zeros out", () => {
    expect(planCountsLabel({ places: 2, ways: 0 }, "340 MB")).toBe(
      "2 places, 340 MB",
    );
    expect(
      planDeleteConfirm("Wollangambe trip", { places: 0, ways: 0 }).confirmBody,
    ).toBe(
      "Its write-up, forms and everyone's answers go, for everyone. Copies people saved to their own accounts stay. This can't be undone.",
    );
  });

  // Mutation: count `answers` alone, and a form only its leader answered
  // goes with "Its questions go", its answer unmentioned.
  it("counts the caller's own answer among those a form delete takes", () => {
    const form = { title: "Carpooling", answers: [], myAnswer: { seats: 2 } };
    expect(planFormDeleteConfirm(form).confirmBody).toBe(
      "Its questions and 1 answer go, for everyone in the plan. This can't be undone.",
    );
    expect(
      planFormDeleteConfirm({ ...form, answers: [{}, {}] }).confirmBody,
    ).toBe(
      "Its questions and 3 answers go, for everyone in the plan. This can't be undone.",
    );
    expect(planFormDeleteConfirm({ ...form, myAnswer: null }).confirmBody).toBe(
      "Its questions go, for everyone in the plan. This can't be undone.",
    );
  });
});

describe("a trip's date line", () => {
  // Mutation: let formatTripDates take the range branch for a one-day trip,
  // or hide this year's year in it; this goes red.
  it("leaves a one-day trip as it was and writes a range with its year", () => {
    const date = "2026-10-31T00:00:00.000Z";
    expect(formatTripDates({ date })).toBe(formatTripDate(date));
    expect(formatTripDates({ date, endDate: date })).toBe(formatTripDate(date));
    expect(formatTripDates({ date }, formatDateKey)).toBe("31 Oct 2026");
    expect(formatTripDates({ date, endDate: "2026-11-02T00:00:00.000Z" })).toBe(
      "Sat 31 Oct – Mon 2 Nov 2026",
    );
  });
});

describe("a trip log from a plan", () => {
  it("fills the trip form with the first day, the name, the types and the written sections", () => {
    expect(
      tripPlanTripLogPrefill({
        name: "Wollangambe trip",
        startDate: "2026-11-07",
        endDate: "2026-11-08",
        tripTypes: ["canyoning"],
        sections: [
          { title: "Overview", body: "" },
          { title: "Access", body: "Two days." },
          { title: "Gear", body: "" },
        ],
      }),
    ).toEqual({
      date: "2026-11-07",
      // Two days: each outing is named after its places.
      displayName: "",
      types: ["canyoning"],
      notes: "Access\n\nTwo days.",
    });
  });

  // Mutation: count an end equal to the start, or a missing one, as several
  // days (`coversSeveralDays`); this goes red.
  it.each([
    ["a one-day plan", "2026-11-07", "2026-11-07"],
    ["a plan with no end", "2026-11-07", null],
  ])("names the trip after %s, and offers no more", (_, startDate, endDate) => {
    const plan = {
      name: "Ends",
      startDate,
      endDate,
      tripTypes: [],
      sections: [],
    };
    expect(tripPlanTripLogPrefill(plan).displayName).toBe("Ends");
    expect(
      tripPlanNextOuting(plan, {
        date: "2026-11-07",
        endDate: null,
        types: [],
      }),
    ).toBeNull();
  });

  // Mutation: offer from the saved trip's first day instead of its last, or
  // drop the plan's end from the bound; this goes red.
  it("offers the day after the saved trip, while the plan still covers it", () => {
    const plan = { startDate: "2026-10-30", endDate: "2026-11-02" };
    const next = (date: string, endDate: string | null = null) =>
      tripPlanNextOuting(plan, { date, endDate, types: ["canyoning"] });
    expect(next("2026-10-31")).toEqual({
      date: "2026-11-01",
      displayName: "",
      types: ["canyoning"],
      notes: "",
    });
    expect(next("2026-10-30", "2026-11-01")?.date).toBe("2026-11-02");
    expect(next("2026-11-02")).toBeNull();
    expect(next("2026-10-31", "2026-11-02")).toBeNull();
    // A trip moved to before the plan is not part of it.
    expect(next("2026-10-01")).toBeNull();
  });

  it("dates a plan with only an end on that day", () => {
    expect(
      tripPlanTripLogPrefill({
        name: "Ends",
        startDate: null,
        endDate: "2026-10-10",
        tripTypes: [],
        sections: [],
      }).date,
    ).toBe("2026-10-10");
  });
});

describe("a form's answers", () => {
  const question = (over: Partial<TripPlanQuestion>): TripPlanQuestion => ({
    id: "q",
    kind: "text",
    label: "Q",
    required: false,
    ...over,
  });
  const options = [
    { id: "a", label: "Harness" },
    { id: "b", label: "Helmet" },
  ];

  it("says each kind's answer in words, and nothing for no answer", () => {
    expect(tripPlanAnswerText(question({ kind: "choice", options }), "b")).toBe(
      "Helmet",
    );
    expect(
      tripPlanAnswerText(question({ kind: "multiChoice", options }), [
        "a",
        "b",
      ]),
    ).toBe("Harness, Helmet");
    expect(tripPlanAnswerText(question({ kind: "yesNo" }), false)).toBe("No");
    expect(tripPlanAnswerText(question({ kind: "agree" }), true)).toBe(
      "Agreed",
    );
    expect(tripPlanAnswerText(question({ kind: "number" }), 3)).toBe("3");
    expect(tripPlanAnswerText(question({}), undefined)).toBe("");
  });

  it("shows others' answers to leaders always, and to the rest when the form says so", () => {
    expect(tripPlanSeesAnswers("leader", "leaders")).toBe(true);
    expect(tripPlanSeesAnswers("editor", "leaders")).toBe(false);
    expect(tripPlanSeesAnswers("member", "members")).toBe(true);
  });
});

describe("the printed columns", () => {
  // Mutation: name a question the preset doesn't have, and its column
  // never prints.
  it("are each a question of the preset they print", () => {
    for (const preset of TRIP_PLAN_PRINTED_PRESETS) {
      const ids = TRIP_PLAN_FORM_PRESETS[preset].questions.map((q) => q.id);
      for (const column of TRIP_PLAN_PRINTED_COLUMNS[preset] ?? [])
        expect(ids).toContain(column);
    }
  });
});

describe("who sees a form's answers, as its filler reads it", () => {
  // Mutation: drop the preset check, and a gear list says it may be printed;
  // drop the line, and a safety contact goes on paper its author was never
  // told about.
  it("says a members form the print summary carries may be printed", () => {
    const printed = /may print them for someone not on the trip/;
    expect(tripPlanVisibilityLine("members", "safetyContacts")).toMatch(
      printed,
    );
    expect(tripPlanVisibilityLine("members", "carpool")).toMatch(printed);
    expect(tripPlanVisibilityLine("members", "gear")).not.toMatch(printed);
    expect(tripPlanVisibilityLine("members")).not.toMatch(printed);
    expect(tripPlanVisibilityLine("leaders", "carpool")).not.toMatch(printed);
  });
});

describe("a plan's items", () => {
  const ids = (verbs: { id: string }[]) => verbs.map((v) => v.id);
  const live = { archived: false };

  // Mutation: offer Edit and Delete to every member, and a member's press
  // on someone else's place is the API's 403 (`canChangeItem`).
  it("lets a member change only what they added, a leader or an editor anything", () => {
    const theirs = { kind: "place", mine: false };
    expect(ids(planItemVerbs("member", theirs, live))).toEqual(["save"]);
    expect(
      ids(planItemVerbs("member", { kind: "place", mine: true }, live)),
    ).toEqual(["edit", "delete"]);
    expect(ids(planItemVerbs("editor", theirs, live))).toEqual([
      "save",
      "edit",
      "delete",
    ]);
  });

  // Mutation: drop the `mine` check, and Save a copy is offered on what the
  // caller added, whose original they already have.
  it("offers no Save a copy on what the caller added", () => {
    for (const role of ["leader", "editor", "member"] as const)
      expect(
        ids(planItemVerbs(role, { kind: "place", mine: true }, live)),
      ).not.toContain("save");
  });

  // Mutation: drop `whenArchived` from Save a copy, and an archived plan's
  // things can no longer be kept, which the API allows.
  it("keeps Save a copy on an archived plan", () => {
    expect(
      ids(
        planItemVerbs(
          "leader",
          { kind: "route", mine: false },
          { archived: true },
        ),
      ),
    ).toEqual(["save"]);
  });

  // Mutation: offer Download on every kind, and a place's ⋯ has a verb with
  // nothing to fetch; drop its `whenArchived`, and an archived plan's
  // files can't be had.
  it("puts Download first on a file, archived plans too", () => {
    expect(
      ids(planItemVerbs("member", { kind: "place", mine: false }, live)),
    ).not.toContain("download");
    expect(
      ids(planItemVerbs("member", { kind: "media", mine: false }, live)),
    ).toEqual(["download", "save"]);
    expect(
      ids(
        planItemVerbs(
          "member",
          { kind: "media", mine: false },
          { archived: true },
        ),
      ),
    ).toEqual(["download", "save"]);
  });

  // Mutation: drop the planDocumentKind check, and Save a copy is offered on
  // what the API won't copy to an account.
  it("offers Download and no Save a copy on a photo or PDF", () => {
    for (const mediaType of ["application/pdf", "image/jpeg"])
      expect(
        ids(
          planItemVerbs(
            "editor",
            { kind: "media", mine: false, mediaType },
            live,
          ),
        ),
      ).toEqual(["download", "edit", "delete"]);
    expect(
      ids(
        planItemVerbs(
          "member",
          { kind: "media", mine: false, mediaType: "application/gpx+xml" },
          live,
        ),
      ),
    ).toEqual(["download", "save"]);
  });

  // Mutation: leave the count out, and a place's photos go unannounced
  // (shared/DESIGN.md §9: a destructive confirm counts what goes).
  it("counts a deleted place's photos", () => {
    expect(planItemDeleteConfirm("Wollangambe").confirmBody).toBe(
      "It goes for everyone in the plan. Copies people saved stay. This can't be undone.",
    );
    expect(planItemDeleteConfirm("Wollangambe", 1).confirmBody).toBe(
      "It goes for everyone in the plan. Its photo goes too. Copies people saved stay. This can't be undone.",
    );
    expect(planItemDeleteConfirm("Wollangambe", 3).confirmBody).toContain(
      "Its 3 photos go too.",
    );
  });
});

describe("what Add a place or way offers", () => {
  const own = {
    places: [{ id: "p1" }, { id: "p2" }],
    routes: [
      { id: "r1", ownerId: "me", placeId: null },
      { id: "r2", ownerId: "me", placeId: "p1" },
      { id: "r3", ownerId: "friend", placeId: null },
    ],
    files: [
      { id: "f1", linkedPlaceId: null },
      { id: "f2", linkedPlaceId: "p1" },
    ],
  };
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

  // Mutation: offer a ticked place's route or file again, and the plan gets
  // the same line twice; stop offering them while the place is unticked, and
  // they can't be added alone.
  it("offers a place's route and file only while they would not come with it", () => {
    const none = { me: "me", tickedPlaceIds: [] };
    expect(ids(tripPlanAddable(own, none).routes)).toEqual(["r1", "r2"]);
    expect(ids(tripPlanAddable(own, none).files)).toEqual(["f1", "f2"]);
    const ticked = { me: "me", tickedPlaceIds: ["p1"] };
    expect(ids(tripPlanAddable(own, ticked).routes)).toEqual(["r1"]);
    expect(ids(tripPlanAddable(own, ticked).files)).toEqual(["f1"]);
  });

  // Mutation: count the zero, and Add a place or way opens on "Add 0 copies"; size
  // a places-only pick, and the one number beside a charge is "0 KB".
  it("leaves out a zero, in the submit and the price", () => {
    expect(tripPlanAddCopiesLabel(0)).toBe("Add a place or way");
    expect(tripPlanAddCopiesLabel(2)).toBe("Add 2 places or ways");
    expect(tripPlanAddCopyPrice(null, "5.0 GB")).toBe("You have 5.0 GB left.");
  });

  // Mutation: drop the owner check, and the API's refusal of someone
  // else's route is the user's to read.
  it("offers only the caller's own routes", () => {
    const state = { me: "me", tickedPlaceIds: [] };
    expect(ids(tripPlanAddable(own, state).routes)).not.toContain("r3");
  });
});

describe("a plan's people", () => {
  it("gives no Make for the role someone has, and nothing to a non-leader or on an archived plan", () => {
    const live = { archived: false, leaders: 1 };
    expect(
      planMemberVerbs("leader", { role: "editor", self: false }, live).map(
        (v) => v.id,
      ),
    ).toEqual(["makeLeader", "makeMember", "remove"]);
    expect(
      planMemberVerbs("editor", { role: "member", self: false }, live),
    ).toEqual([]);
    expect(
      planMemberVerbs(
        "leader",
        { role: "editor", self: false },
        { archived: true, leaders: 1 },
      ),
    ).toEqual([]);
  });

  // Mutation: drop the leaders count, and the last leader can step down and
  // leave the plan with none (the API's 409); offer Remove on yourself, and
  // a leader removes themselves past Leave's confirm.
  it("lets a leader step down only while another leader remains, never remove themselves", () => {
    const self = { role: "leader", self: true } as const;
    expect(
      planMemberVerbs("leader", self, { archived: false, leaders: 2 }).map(
        (v) => v.id,
      ),
    ).toEqual(["makeEditor", "makeMember"]);
    expect(
      planMemberVerbs("leader", self, { archived: false, leaders: 1 }),
    ).toEqual([]);
    expect(
      planMemberVerbs(
        "leader",
        { role: "editor", self: true },
        { archived: false, leaders: 2 },
      ),
    ).toEqual([]);
  });

  it("prices a removal only when the person has files", () => {
    expect(planSelfRoleConfirm("member", ["mira", "tom", "sue"])).toEqual({
      confirmTitle: "Make yourself a member?",
      confirmBody:
        "You won't be able to make yourself a leader again. The leaders mira, tom and sue can.",
      confirmLabel: "Make yourself a member",
      tone: "filled",
    });
    expect(planSelfRoleConfirm("editor", ["mira"]).confirmBody).toBe(
      "You won't be able to make yourself a leader again. The leader mira can.",
    );
    expect(planRemoveConfirm("tom", "Wollangambe trip", null)).toMatchObject({
      confirmBody:
        "They lose access at once and are told. Their answers to its forms go. What they added stays in the plan.",
      deleteFilesLabel: null,
    });
    expect(
      planRemoveConfirm("tom", "Wollangambe trip", {
        count: 2,
        size: "340 MB",
      }),
    ).toMatchObject({
      confirmBody: expect.stringContaining(
        "Their files (2 files, 340 MB) will count against your storage instead.",
      ),
      deleteFilesLabel: "Delete their files instead (2 files, 340 MB)",
    });
  });
});

describe("Invite people", () => {
  // Mutation: format the instants as UTC days, and a link made before about
  // 10 am in Sydney reads as made the day before.
  it("says a link's days where the reader is, without this year", () => {
    vi.stubEnv("TZ", "Australia/Sydney");
    try {
      expect(
        tripPlanInviteLinkLine(
          {
            createdAt: "2026-10-18T22:30:00.000Z",
            expiresAt: "2026-10-25T22:30:00.000Z",
          },
          2026,
        ),
      ).toBe("Made Mon 19 Oct, works until Mon 26 Oct");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Mutation: pill everyone with a plan row "In this plan", and someone only
  // invited or asking to join is said to be in it.
  it("pills a person found by what the plan has them as", () => {
    expect(tripPlanInviteePill("active")).toBe("In this plan");
    expect(tripPlanInviteePill("invited")).toBe("Invited");
    expect(tripPlanInviteePill("requested")).toBe("Asking to join");
    expect(tripPlanInviteePill(undefined)).toBeNull();
  });
});

describe("tripPlanCounts", () => {
  // Mutation: count only routes as ways, and a plan's imported tracks go
  // uncounted in the delete confirm; count every file as one, and a PDF is a way.
  it("counts a way's file as a way, and a photo or PDF as a file", () => {
    expect(
      tripPlanCounts({
        places: [1, 2],
        routes: [1],
        files: [
          "application/gpx+xml",
          "application/geo+json",
          "application/pdf",
          "image/jpeg",
        ].map((mediaType) => ({ item: { mediaType } })),
      }),
    ).toEqual({ places: 2, ways: 3, files: 2 });
  });
});

describe("tripPlanCountsAddedBy", () => {
  // Mutation: count documents as neither ways nor files, and someone who added
  // only a PDF is never asked whether to take it with them.
  it("counts a PDF for the person who added it, and no one else", () => {
    const plan = {
      places: [],
      routes: [{ addedBy: null }],
      files: [
        { addedBy: { id: "ann" }, item: { mediaType: "application/pdf" } },
      ],
    } as unknown as Parameters<typeof tripPlanCountsAddedBy>[0];
    expect(tripPlanCountsAddedBy(plan, "ann")).toEqual({
      places: 0,
      ways: 0,
      files: 1,
    });
    expect(tripPlanCountsAddedBy(plan, "tom").files).toBe(0);
  });
});

describe("tripPlanFilesChargedTo", () => {
  // Mutation: leave out place photos. A removal would move storage the
  // confirm never named.
  it("counts every file charged to them, photos included", () => {
    const tom = { id: "tom", username: "tom" };
    const ann = { id: "ann", username: "ann" };
    const file = (chargedTo: typeof tom, sizeBytes: string) => ({
      chargedTo,
      sizeBytes,
    });
    expect(
      tripPlanFilesChargedTo(
        {
          files: [file(tom, "100"), file(ann, "50")],
          places: [{ media: [file(tom, "20"), file(ann, "5")] }],
        } as never,
        "tom",
      ),
    ).toEqual({ count: 2, bytes: 120 });
  });
});

describe("a form's answers as a reader sees them", () => {
  const user = (id: string) => ({ id, username: id });
  const answer = (id: string) => ({
    user: user(id),
    answers: { q: "x" },
    updatedAt: "",
  });
  const member = (id: string, status: "active" | "requested" | "invited") => ({
    user: user(id),
    status,
  });

  // Mutation: list only those who answered, or leave the requesters mixed
  // in. A member who owes an answer disappears, or an asker reads as going.
  it("lists everyone going, those without an answer last, then the askers", () => {
    const rows = tripPlanAnswerRows(
      {
        answers: [answer("carol"), answer("bob"), answer("ivy")],
        myAnswer: null,
      },
      [
        member("dave", "active"),
        member("bob", "active"),
        member("carol", "requested"),
        member("ivy", "invited"),
      ],
    );
    expect(rows.going.map((row) => [row.user.id, row.answer != null])).toEqual([
      ["bob", true],
      ["dave", false],
    ]);
    expect(rows.asking.map((row) => row.user.id)).toEqual(["carol"]);
  });
});

describe("the answers table", () => {
  const user = (id: string) => ({ id, username: id });
  const questions = [
    { id: "q1", kind: "text" as const, label: "Phone", required: true },
    { id: "q2", kind: "yesNo" as const, label: "Driving", required: false },
  ];
  const answer = (id: string, answers: Record<string, string | boolean>) => ({
    user: user(id),
    answers,
    updatedAt: "",
  });

  // Mutation: fill a missing cell with "" or skip the blank check, and a
  // table cell reads as empty on both clients; or drop a question's column.
  it("is a column per question and a row per person, blanks marked", () => {
    const table = tripPlanAnswerTable(
      {
        questions,
        answers: [
          answer("bob", { q1: "0400", q2: true }),
          answer("ivy", { q1: "0411" }),
        ],
        myAnswer: null,
      },
      [
        { user: user("dave"), status: "active" },
        { user: user("bob"), status: "active" },
        { user: user("ivy"), status: "requested" },
      ],
    );
    expect(table.columns).toEqual([
      { id: "q1", label: "Phone" },
      { id: "q2", label: "Driving" },
    ]);
    expect(table.going.map((r) => [r.user.id, r.answered, r.cells])).toEqual([
      ["bob", true, ["0400", "Yes"]],
      ["dave", false, [TRIP_PLAN_ANSWER_MISSING, TRIP_PLAN_ANSWER_MISSING]],
    ]);
    expect(table.asking.map((r) => r.cells)).toEqual([
      ["0411", TRIP_PLAN_ANSWER_MISSING],
    ]);
  });
});

describe("the picks a choice or yes/no question offers", () => {
  // Mutation: give yes/no the values "yes"/"no", and every yes/no answer
  // fails the parser on one client only.
  it("hold what the shared draft turns into an answer", () => {
    const yesNo = tripPlanQuestionChoices({ kind: "yesNo", required: true });
    expect(yesNo.map((pick) => pick.value)).toEqual(["true", "false"]);
    const questions = [
      { id: "q", kind: "yesNo" as const, label: "Q", required: true },
    ];
    for (const { value } of yesNo)
      expect(typeof answersFromDraft(questions, { q: value }).q).toBe(
        "boolean",
      );
  });

  // Mutation: drop the "—" stop, and an optional pick can't be taken back.
  it("starts an optional one with a way back, and a required one without", () => {
    const options = [{ id: "a", label: "A" }];
    expect(
      tripPlanQuestionChoices({ kind: "choice", required: false, options }),
    ).toEqual([
      { value: "", label: "—" },
      { value: "a", label: "A" },
    ]);
    expect(
      tripPlanQuestionChoices({ kind: "choice", required: true, options })[0]
        .value,
    ).toBe("a");
  });
});

describe("which page a plan opens on", () => {
  // Mutation: decide from the list alone, and an invite that arrived while
  // the list was open opens the member's page, which 404s.
  it("opens an invite's preview though the list has not heard of it", () => {
    expect(opensPreview(true, undefined)).toBe(true);
    expect(opensPreview(true, "invited")).toBe(true);
    expect(opensPreview(true, "active")).toBe(false);
    expect(opensPreview(false, "invited")).toBe(false);
  });
});

describe("an invite's preview", () => {
  const preview = {
    startDate: "2026-11-26" as DateOnly,
    endDate: "2026-11-27" as DateOnly,
    tripTypes: ["canyoning"],
    invitedBy: { id: "c", username: "carol" } as {
      id: string;
      username: string;
    } | null,
    sections: [],
    members: [{ id: "c", username: "carol" }],
  };
  const label = (t: string) => t.toUpperCase();
  // Mutation: drop the inviter from the title, or the types from the facts.
  it("names who invited, and the dates and types", () => {
    const page = tripPlanInvitePage(preview, label, 2026);
    expect(page.inviteTitle).toBe("carol invited you");
    expect(page.facts).toBe("Thu 26 – Fri 27 Nov · CANYONING");
    expect(
      tripPlanInvitePage({ ...preview, invitedBy: null }, label, 2026)
        .inviteTitle,
    ).toBe(TRIP_PLAN_PREVIEW.copy.invited);
    expect(
      tripPlanInvitePage(
        { ...preview, startDate: null, endDate: null, tripTypes: [] },
        label,
      ).facts,
    ).toBe("No dates yet");
  });

  // Mutation: leave the write-up's empty line out, and "Going" has no
  // group above it to divide from.
  it("says so when nothing is written, and counts who is going", () => {
    const page = tripPlanInvitePage(preview, label, 2026);
    expect(page.writeUpEmpty).toBe(TRIP_PLAN_PREVIEW.copy.writeUpEmpty);
    expect(page.going.count).toBe(1);
    expect(
      tripPlanInvitePage({ ...preview, sections: [{}] as never }, label)
        .writeUpEmpty,
    ).toBeNull();
  });
});

describe("Start a trip log's places line", () => {
  // Mutation: say "all" whenever something matched, or drop the left-out
  // count, and the picker hides that a place is not linkable.
  it("says which are listed and what is left out", () => {
    expect(tripPlanTripLogPlacesLine(0, 2)).toMatch(/none/);
    expect(tripPlanTripLogPlacesLine(2, 2)).toMatch(/all in your places/);
    expect(tripPlanTripLogPlacesLine(1, 3)).toBe(
      "Only places you already have are listed; the other 2 are left out.",
    );
    expect(tripPlanTripLogPlacesLine(2, 3)).toMatch(/the other 1 is left out/);
  });
});

describe("Add a place or way's footer and outcome", () => {
  const MB = 1024 * 1024;
  const room = { quotaBytes: MB, usedBytes: 0 };
  // Mutation: set `photosToo` to true, and "Photos count too." is said with
  // no place picked; size a places-only pick (`formatBytes(args.bytes)` with
  // no null), and the one number beside a charge is "Uses 0 B".
  it("prices what is ticked, photos only when a place is picked", () => {
    expect(
      tripPlanAddCopyPriceLine({
        bytes: 0,
        placesPicked: false,
        ...room,
      }),
    ).toBeNull();
    expect(
      tripPlanAddCopyPriceLine({
        bytes: 0,
        placesPicked: true,
        ...room,
      }),
    ).toMatch(/^You have .* left\. Photos count too\.$/);
    expect(
      tripPlanAddCopyPriceLine({
        bytes: MB,
        placesPicked: false,
        ...room,
      }),
    ).not.toMatch(/Photos/);
  });

  // Mutations: send every tick, and a route ticked before its place goes
  // twice, once alone and once with the place, both charged; or send every
  // row offered (`return offered`), and an unticked route goes too.
  it("sends only ticks still offered, in list order", () => {
    const place = { kind: "place", id: "p" };
    const unticked = { kind: "route", id: "q" };
    const file = { kind: "media", id: "g" };
    const ticked = [file, { kind: "route", id: "r" }, place].map(
      tripPlanAddKey,
    );
    expect(tripPlanAddPicks([place, unticked, file], ticked)).toEqual([
      place,
      file,
    ]);
  });

  // Mutation: toast a run that added nothing, and its reason leaves the
  // dialog where it can be read.
  it("says what landed, and nothing when nothing did", () => {
    const base = { asked: 2, skipped: 0, outOfSpace: false, why: null };
    expect(tripPlanAddOutcome({ ...base, added: 0, why: "No." })).toBeNull();
    expect(tripPlanAddOutcome({ ...base, added: 2 })).toEqual({
      message: "Added 2 places or ways.",
      tone: "done",
    });
    expect(tripPlanAddOutcome({ ...base, added: 1, why: "No." })).toEqual({
      message: "Added 1 of 2. No.",
      tone: "error",
    });
  });
});

describe("tripPlanFormsUrgent", () => {
  // Mutation: drop the count check, and a plan with nothing to answer warns.
  it("is the page's rule for the list card too", () => {
    const trip = { startDate: "2026-10-08" as const, endDate: null };
    expect(tripPlanFormsUrgent(1, trip, "2026-10-01")).toBe(true);
    expect(tripPlanFormsUrgent(1, trip, "2026-09-30")).toBe(false);
    expect(tripPlanFormsUrgent(0, trip, "2026-10-01")).toBe(false);
  });
});

describe("forms to answer", () => {
  const form = (id: string, answered: boolean) =>
    ({ id, title: `Form ${id}`, myAnswer: answered ? {} : null }) as never;
  const plan = (over: object = {}) => ({
    myRole: "member" as const,
    forms: [form("a", false), form("b", true), form("c", false)],
    startDate: "2026-11-10" as const,
    endDate: null,
    archivedAt: null,
    ...over,
  });

  it("lists the unanswered forms, and says how many", () => {
    expect(tripPlanFormsToAnswer(plan(), "2026-10-01").forms).toEqual([
      { id: "a", title: "Form a" },
      { id: "c", title: "Form c" },
    ]);
    expect(tripPlanFormsToAnswerLine(0)).toBe("");
    expect(tripPlanFormsToAnswerLine(1)).toBe("1 form to answer");
    expect(tripPlanFormsToAnswerLine(2)).toBe("2 forms to answer");
  });

  // Mutation: `< 7` for `<= 7`, and the nudge turns on a day late; drop the
  // forms check, and a plan with nothing owed is urgent.
  it("turns urgent 7 days before the first day, by date key", () => {
    expect(tripPlanFormsToAnswer(plan(), "2026-11-02").urgent).toBe(false);
    expect(tripPlanFormsToAnswer(plan(), "2026-11-03").urgent).toBe(true);
    expect(tripPlanFormsToAnswer(plan(), "2026-11-10").urgent).toBe(true);
    expect(
      tripPlanFormsToAnswer(plan({ startDate: null }), "2026-11-10").urgent,
    ).toBe(false);
    const done = plan({ forms: [form("b", true)] });
    expect(tripPlanFormsToAnswer(done, "2026-11-10").urgent).toBe(false);
  });

  // Mutation: drop the leader check, and the author of a form is told to
  // answer it (and the urgent card turns on for them).
  it("never nudges a leader", () => {
    const led = plan({ myRole: "leader" });
    expect(tripPlanFormsToAnswer(led, "2026-11-10")).toEqual({
      forms: [],
      urgent: false,
    });
    expect(
      tripPlanFormsToAnswer(plan({ myRole: "editor" }), "2026-10-01").forms,
    ).toHaveLength(2);
  });

  it("asks nothing of an archived plan or a trip that is over", () => {
    expect(
      tripPlanFormsToAnswer(plan({ archivedAt: "2026-10-01" }), "2026-10-01")
        .forms,
    ).toEqual([]);
    expect(tripPlanFormsToAnswer(plan(), "2026-11-11").forms).toEqual([]);
  });
});

describe("form unanswered", () => {
  const plan = {
    startDate: "2026-11-10" as const,
    endDate: null,
    archivedAt: null,
  };
  const open = { myAnswer: null };

  // Mutation: fold the leader check in, and a leader's forms lose their pill.
  it("marks an unanswered form for any role, and only that", () => {
    expect(tripPlanFormUnanswered(plan, open, "2026-10-01")).toBe(true);
    expect(
      tripPlanFormUnanswered(
        { ...plan, myRole: "leader" } as never,
        open,
        "2026-10-01",
      ),
    ).toBe(true);
    expect(
      tripPlanFormUnanswered(plan, { myAnswer: {} } as never, "2026-10-01"),
    ).toBe(false);
  });

  it("marks none once the plan is archived or the trip is over", () => {
    expect(
      tripPlanFormUnanswered(
        { ...plan, archivedAt: "2026-10-01" },
        open,
        "2026-10-01",
      ),
    ).toBe(false);
    expect(tripPlanFormUnanswered(plan, open, "2026-11-11")).toBe(false);
  });
});

describe("form tally", () => {
  const user = (id: string) => ({ id, username: id });
  const member = (id: string, status = "active") =>
    ({ user: user(id), status }) as never;
  const answer = (id: string) => ({ user: user(id) }) as never;
  const members = [
    member("me"),
    member("bob"),
    member("cat"),
    member("ask", "requested"),
  ];

  // Mutation: count a requester as a member, or drop myAnswer, and the
  // tally disagrees with the people list.
  it("counts active members who answered, and names those who haven't", () => {
    const tally = tripPlanFormTally(
      { members, myRole: "leader" },
      { myAnswer: {} as never, answers: [answer("bob"), answer("ask")] },
      "me",
    );
    expect(tally).toEqual({ answered: 2, total: 3, missing: [user("cat")] });
    expect(tripPlanFormTallyLines(tally!)).toEqual([
      "2 of 3 answered",
      "Not answered yet: cat",
    ]);
    expect(
      tripPlanFormTallyLines({ answered: 3, total: 3, missing: [] }),
    ).toEqual(["3 of 3 answered"]);

    // Mutation: print the viewer's own username and a leader reads
    // "Not answered yet: alice" about herself.
    expect(tripPlanFormTallyLines(tally!, tally!.missing[0].id)).toEqual([
      "2 of 3 answered",
      "Not answered yet: you",
    ]);

    // Mutation: ignore viewerPill. The card says "Not answered" three times
    // (the pill, the count, the names).
    const cat = tally!.missing[0].id;
    expect(tripPlanFormTallyLines(tally!, cat, true)).toEqual([
      "2 of 3 answered",
    ]);
    const both = { answered: 1, total: 3, missing: [user("bob"), user("cat")] };
    expect(tripPlanFormTallyLines(both, cat, true)).toEqual([
      "1 of 3 answered",
      "Not answered yet: bob",
    ]);
    // The pill is absent (the trip is over): the viewer stays named.
    expect(tripPlanFormTallyLines(both, cat, false)).toEqual([
      "1 of 3 answered",
      "Not answered yet: bob, you",
    ]);
  });

  // Mutation: drop the role check, and a member of a members-visible form
  // sees a tally that is theirs alone to know.
  it("is for leaders only", () => {
    expect(
      tripPlanFormTally(
        { members, myRole: "editor" },
        { myAnswer: null, answers: [] },
        "me",
      ),
    ).toBeNull();
  });
});

describe("tripPlanBulkConfirm", () => {
  // Mutation: drop a count, and the dialog hides half of what happens.
  it("names each count", () => {
    expect(tripPlanBulkConfirm({ lead: 2, leave: 1 }).confirmTitle).toBe(
      "Delete 2 plans and leave 1 plan?",
    );
    expect(tripPlanBulkConfirm({ lead: 1, leave: 0 }).confirmTitle).toBe(
      "Delete 1 plan?",
    );
    expect(tripPlanBulkConfirm({ lead: 0, leave: 3 })).toMatchObject({
      confirmTitle: "Leave 3 plans?",
      confirmLabel: "Leave",
    });
  });

  // Mutation: ignore `deleteAdded`, and bulk leave says what you added stays
  // while it is deleted.
  it("says whether what you added goes", () => {
    expect(tripPlanBulkConfirm({ lead: 0, leave: 1 }).confirmBody).toMatch(
      /What you added stays/,
    );
    expect(
      tripPlanBulkConfirm({ lead: 0, leave: 1 }, true).confirmBody,
    ).toMatch(/What you added is deleted too/);
  });

  // Mutation: mark a leave-only confirm destructive.
  it("is destructive only when something is deleted", () => {
    expect(tripPlanBulkConfirm({ lead: 0, leave: 3 }).destructive).toBe(false);
    expect(tripPlanBulkConfirm({ lead: 1, leave: 2 }).destructive).toBe(true);
  });
});

describe("what a bulk selection offers", () => {
  const plan = (role: "leader" | "editor" | "member") => ({ role });
  // Mutation: offer Archive when one plan isn't led, or let a mixed selection
  // offer nothing.
  it("splits by role and archives only when every plan is led", () => {
    const mixed = tripPlanBulkOffers([plan("leader"), plan("member")]);
    expect(mixed.lead).toHaveLength(1);
    expect(mixed.leave).toHaveLength(1);
    expect(mixed.archive).toBe(false);
    expect(mixed.destructive).toBe(true);
    const led = tripPlanBulkOffers([plan("leader"), plan("leader")]);
    expect(led.archive).toBe(true);
    const left = tripPlanBulkOffers([plan("editor"), plan("member")]);
    expect(left).toMatchObject({
      archive: false,
      destructive: false,
      deleteLabel: "Leave the selected plans",
    });
    expect(tripPlanBulkOffers([]).archive).toBe(false);
  });
});

describe("tripPlanBulkDone", () => {
  // Mutation: say "all" when some failed.
  it("says how many went through", () => {
    expect(tripPlanBulkDone("delete", 3, 3)).toBe("Deleted 3 plans.");
    expect(tripPlanBulkDone("leave", 1, 1)).toBe("Left 1 plan.");
    expect(tripPlanBulkDone("archive", 2, 3)).toBe(
      "Archived 2 of 3 plans. The rest didn't go through.",
    );
    expect(tripPlanBulkDone("unarchive", 3, 3)).toBe("Brought back 3 plans.");
  });
});

describe("what is already in the plan", () => {
  const plan = {
    places: [{ name: "Camp", latitude: -33.1, longitude: 150.2 }],
    routes: [
      {
        name: "Out",
        points: [
          [0, 0],
          [1, 1],
        ],
      },
    ],
    files: [
      { item: { displayName: null, filename: "a.gpx" }, sizeBytes: "10" },
    ],
  } as unknown as Parameters<typeof tripPlanInPlanIds>[0];
  const own = {
    places: [
      { id: "p1", name: "Camp", latitude: -33.1, longitude: 150.2 },
      { id: "p2", name: "Camp", latitude: -33.2, longitude: 150.2 },
    ],
    routes: [
      {
        id: "r1",
        name: "Out",
        points: [
          [0, 0],
          [1, 1],
        ],
      },
      { id: "r2", name: "Out", points: [[0, 0]] },
    ],
    files: [
      { id: "f1", filename: "a.gpx", fileSizeBytes: 10 },
      { id: "f2", filename: "a.gpx", fileSizeBytes: 11 },
    ],
  };

  // Mutation: match on name alone, and a second place of the same name
  // somewhere else is marked as in the plan and can't be added.
  it("matches by name and position, not name alone", () => {
    expect([...tripPlanInPlanIds(plan, own)].sort()).toEqual([
      "f1",
      "p1",
      "r1",
    ]);
  });
});

describe("invite role order", () => {
  // Mutation: reorder the list, and the invite picker puts Leader first.
  it("is Member, Editor, Leader and holds every role", () => {
    expect([...TRIP_PLAN_ROLES_PICK_ORDER]).toEqual([
      "member",
      "editor",
      "leader",
    ]);
    expect([...TRIP_PLAN_ROLES_PICK_ORDER].sort()).toEqual(
      [...TRIP_PLAN_ROLES].sort(),
    );
  });
});

describe("who Invite people offers", () => {
  const bob = { id: "u2", username: "bob" };
  const carol = { id: "u3", username: "carol" };
  const bobby = { id: "u4", username: "bobby" };

  // Mutation: list friends only once a search has run, and the friend a
  // leader came to invite is not there until they type three letters.
  it("lists every friend before anything is typed", () => {
    expect(tripPlanInviteLists([bob, carol], [], "")).toEqual({
      friends: [bob, carol],
      others: [],
    });
  });

  // Mutation: skip the friend filter, and a short query hides the friend.
  it("narrows the friends by what is typed, however short", () => {
    expect(tripPlanInviteLists([bob, carol], [], " BO ").friends).toEqual([
      bob,
    ]);
  });

  // Mutation: drop the id check, and a friend the search also found is
  // offered twice, once under each heading.
  it("leaves a friend out of the other people the search found", () => {
    expect(tripPlanInviteLists([bob], [bob, bobby], "bob")).toEqual({
      friends: [bob],
      others: [bobby],
    });
  });

  // Mutation: delete a role's sentence, and Invite people names a role
  // without saying what it can do.
  it("says what every role can do, in a sentence each", () => {
    const about = TRIP_PLAN_ROLES.map((role) => TRIP_PLAN_ROLE_ABOUT[role]);
    expect(about.every((line) => line.trim().length > 0)).toBe(true);
    expect(new Set(about).size).toBe(TRIP_PLAN_ROLES.length);
  });
});

describe("a plan's page sections", () => {
  it("draws the dates line inside the write-up, on both clients", () => {
    // Red if the line comes back as a header section on either client.
    for (const on of ["web", "gps"] as const) {
      expect(contractSectionKeys(TRIP_PLAN_PAGE, on)).not.toContain("dates");
    }
  });

  // Mutation: drop `coversMap` from `showOnMap` and a desk's page draws a
  // button for what the map beside it already shows.
  it("draws Show on map where the page covers the map, and not beside it", () => {
    expect(contractSectionKeys(TRIP_PLAN_PAGE, "web")).not.toContain(
      "showOnMap",
    );
    expect(contractSectionKeys(TRIP_PLAN_PAGE, "web", true)).toContain(
      "showOnMap",
    );
    expect(contractSectionKeys(TRIP_PLAN_PAGE, "gps")).toContain("showOnMap");
    // The same flag, through the helper a page that has an owner reads.
    expect(contractSectionsFor(TRIP_PLAN_PAGE, "web", true)).not.toContain(
      "showOnMap",
    );
    expect(contractSectionsFor(TRIP_PLAN_PAGE, "web", true, true)).toContain(
      "showOnMap",
    );
    expect(contractSectionsFor(TRIP_PLAN_PAGE, "gps", true)).toContain(
      "showOnMap",
    );
    expect(
      contractSectionsFor(TRIP_PLAN_PAGE, "gps", true, false),
    ).not.toContain("showOnMap");
  });
});

describe("a plan place's type", () => {
  const canyon = "00000000-0000-4000-8000-000000000001";
  it("is the adder's custom type by name and icon, else the system type's", () => {
    const system = SYSTEM_PLACE_TYPES[0];
    expect(
      tripPlanPlaceType({
        placeTypeId: system.id,
        typeName: null,
        typeIconKey: null,
      }),
    ).toEqual({ name: system.name, iconKey: system.iconKey });
    expect(
      tripPlanPlaceType({
        placeTypeId: system.id,
        typeName: "Swimming hole",
        typeIconKey: "waves",
      }),
    ).toEqual({ name: "Swimming hole", iconKey: "waves" });
    expect(
      tripPlanPlaceType({
        placeTypeId: canyon,
        typeName: null,
        typeIconKey: null,
      }),
    ).toEqual({ name: "Place", iconKey: "map-pin" });
  });

  it("lists its set-aside attributes as read-only rows", () => {
    expect(tripPlanSetAsideRows({ foreignFields: null })).toEqual([]);
    expect(
      tripPlanSetAsideRows({
        foreignFields: [
          { key: "depth", label: "Depth", type: "number", value: 3 },
        ],
      }),
    ).toEqual([["depth", "Depth", 3, "number"]]);
  });
});
