import { describe, expect, it } from "vitest";
import type { TripPlanView } from "../tripPlans.js";
import { planBulkOffers, planBulkSelectable } from "./planBulk.js";

const user = (id: string) => ({ id, username: id });
const member = (id: string, status: string, role = "member") => ({
  user: user(id),
  status,
  role,
});
const file = (id: string, by: string, mediaType: string) => ({
  kind: "media",
  id,
  addedBy: user(by),
  chargedTo: user(by),
  sizeBytes: 1024,
  item: { mediaType },
});
const plan = (over: object = {}) =>
  ({
    name: "Trip",
    myRole: "leader",
    archivedAt: null,
    startDate: null,
    endDate: null,
    members: [
      member("inv", "invited"),
      member("bob", "active"),
      member("cat", "active", "editor"),
      member("me", "active", "leader"),
      member("ask", "requested"),
    ],
    forms: [
      {
        id: "f1",
        title: "Gear",
        myAnswer: {},
        answers: [{ user: user("bob") }],
      },
      {
        id: "f2",
        title: "Cars",
        myAnswer: null,
        answers: [{ user: user("cat") }, { user: user("bob") }],
      },
    ],
    places: [
      { kind: "place", id: "mine", addedBy: user("me"), media: [] },
      { kind: "place", id: "bobs", addedBy: user("bob"), media: [{}, {}] },
    ],
    routes: [{ kind: "route", id: "route", addedBy: user("bob") }],
    files: [
      file("pdf", "bob", "application/pdf"),
      file("gpx", "bob", "application/gpx+xml"),
    ],
    ...over,
  }) as unknown as TripPlanView;
const ids = (action: { steps: { id: string }[] } | null) =>
  action?.steps.map((step) => step.id);

describe("planBulkSelectable", () => {
  // Mutation: list every row, and the caller can pick (and remove) themselves.
  it("lists people in the view's order, never the caller", () => {
    expect(planBulkSelectable(plan(), "people", "me")).toEqual([
      "ask",
      "cat",
      "bob",
      "inv",
    ]);
  });

  // Mutation: drop the per-row verbs, and a member picks rows the API refuses.
  it("lists only what the caller may act on", () => {
    const joined = plan({ myRole: "member" });
    expect(planBulkSelectable(joined, "people", "me")).toEqual([]);
    expect(planBulkSelectable(joined, "forms", "me")).toEqual([]);
    // Someone else's PDF can be neither copied nor deleted by a member.
    expect(planBulkSelectable(joined, "items", "me")).toEqual([
      "mine",
      "bobs",
      "route",
      "gpx",
    ]);
  });

  // Mutation: ignore `archivedAt`, and an archived plan offers a delete.
  it("keeps an archived plan to copies and requests", () => {
    const archived = plan({ archivedAt: "x" });
    expect(planBulkSelectable(archived, "items", "me")).toEqual([
      "bobs",
      "route",
      "gpx",
    ]);
    expect(planBulkSelectable(archived, "forms", "me")).toEqual([]);
    expect(planBulkSelectable(archived, "people", "me")).toEqual(["ask"]);
  });
});

describe("planBulkOffers", () => {
  // Mutation: run a verb over the whole selection, not the rows that have it.
  it("saves and deletes only the items each verb applies to", () => {
    const all = ["mine", "bobs", "gpx"];
    const lead = planBulkOffers(plan(), "items", all, "me");
    expect(ids(lead.main)).toEqual(["bobs", "gpx"]);
    expect(ids(lead.end)).toEqual(all);
    expect(lead.end?.confirm?.confirmBody).toContain("2 photos");
    const joined = plan({ myRole: "member" });
    const offers = planBulkOffers(joined, "items", all, "me");
    expect(ids(offers.end)).toEqual(["mine"]);
    expect(offers.end?.label).toBe("Delete 1");
    expect(planBulkOffers(joined, "items", ["bobs"], "me").end).toBeNull();
  });

  // Mutation: count one form's answers, or leave out the caller's own.
  it("counts every answer deleted forms take", () => {
    const { end } = planBulkOffers(plan(), "forms", ["f1", "f2"], "me");
    expect(end?.confirm?.confirmTitle).toBe("Delete 2 forms?");
    expect(end?.confirm?.confirmBody).toContain("4 answers");
  });

  // Mutation: offer accept or a role on a mixed selection, and it skips
  // people without saying so.
  it("offers accept and roles only when they skip no one", () => {
    const of = (...who: string[]) =>
      planBulkOffers(plan(), "people", who, "me");
    expect(ids(of("ask").main)).toEqual(["ask"]);
    expect(of("ask", "bob").main).toBeNull();
    expect(of("ask", "bob").roles).toEqual([]);
    expect(
      of("bob", "cat").roles.map((role) => [role.label, ids(role)]),
    ).toEqual([
      ["Make leaders", ["bob", "cat"]],
      ["Make editors", ["bob"]],
      ["Make members", ["cat"]],
    ]);
  });

  // Mutation: send every step as "active", and a stale cancel removes someone
  // who has since joined; or drop a part of the confirm.
  it("ends any mix of people, each by the status seen", () => {
    const { end } = planBulkOffers(
      plan(),
      "people",
      ["ask", "bob", "inv"],
      "me",
    );
    expect(end?.steps).toEqual([
      { kind: "remove", id: "inv", status: "invited" },
      { kind: "remove", id: "bob", status: "active" },
      { kind: "remove", id: "ask", status: "requested" },
    ]);
    const body = end?.confirm?.confirmBody ?? "";
    for (const part of [
      "1 person going",
      "1 person asking",
      "1 invited",
      "2 files",
    ])
      expect(body).toContain(part);
    expect(end?.deleteFilesLabel).toContain("2 files");
    const cancel = planBulkOffers(plan(), "people", ["inv"], "me").end;
    // An invite can be sent again, so cancelling only invites asks nothing.
    expect(cancel?.label).toBe("Cancel 1 invite");
    expect(cancel?.confirm).toBeNull();
    // The bar's X clears the selection: this must not wear it.
    expect(cancel?.icon).not.toBe("close");
    expect(cancel?.deleteFilesLabel).toBeUndefined();
  });
});
