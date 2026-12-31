import { describe, expect, it } from "vitest";
import type { TripPlanSummary } from "../tripPlans.js";
import { tripPlansMoreSubtitle, tripPlanStartsSoon } from "./index.js";

const TODAY = "2026-10-19";
const summary = (over: Partial<TripPlanSummary>): TripPlanSummary => ({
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
});

describe("the More hub's Plans row", () => {
  // Mutation: return "1 waiting on you" again: the row then says in words what
  // its badge already counts.
  it("says nothing while an invite waits, the badge says it", () => {
    const plans = [
      summary({ startDate: "2026-11-08" }),
      summary({ status: "invited" }),
    ];
    expect(tripPlansMoreSubtitle(plans, TODAY)).toBeUndefined();
    expect(tripPlansMoreSubtitle(plans.slice(0, 1), TODAY)).toBe(
      "Wollangambe trip · Sun 8 Nov",
    );
  });

  // Mutation: take the first plan in the list instead of the soonest: the row
  // names Claustral, not Wollangambe.
  it("names the soonest of several upcoming plans, never a count", () => {
    const plans = [
      summary({ name: "Claustral trip", startDate: "2026-12-01" }),
      summary({ name: "Wollangambe trip", startDate: "2026-11-08" }),
      summary({ name: "Past trip", startDate: "2026-09-01" }),
    ];
    expect(tripPlansMoreSubtitle(plans, TODAY)).toBe(
      "Wollangambe trip · Sun 8 Nov",
    );
  });

  // Mutation: drop the `tripPlanIsDated` filter: the row names "Someday trip"
  // (or prints "No dates yet"), where the Plans hero says "Nothing planned".
  it("ignores an undated plan, as the Plans hero does", () => {
    const undated = summary({ name: "Someday trip" });
    expect(tripPlansMoreSubtitle([undated], TODAY)).toBe("Nothing planned");
    expect(
      tripPlansMoreSubtitle(
        [undated, summary({ name: "Claustral trip", startDate: "2026-12-01" })],
        TODAY,
      ),
    ).toBe("Claustral trip · Tue 1 Dec");
  });

  // Mutation: drop the year argument: the label reads the wall clock, so the
  // year shows or not by the day the test runs, not by `today`.
  it("shows the year when the plan is not in today's year", () => {
    const plans = [
      summary({ name: "Claustral trip", startDate: "2027-01-09" }),
    ];
    expect(tripPlansMoreSubtitle(plans, TODAY)).toBe(
      "Claustral trip · Sat 9 Jan 2027",
    );
    expect(tripPlansMoreSubtitle(plans, "2027-01-01")).toBe(
      "Claustral trip · Sat 9 Jan",
    );
  });

  it("counts neither a past nor an archived plan as coming up", () => {
    const plans = [
      summary({ startDate: "2026-09-01" }),
      summary({ archivedAt: "2026-10-01T00:00:00.000Z" }),
    ];
    expect(tripPlansMoreSubtitle(plans, TODAY)).toBe("Nothing planned");
  });
});

describe("tripPlanStartsSoon", () => {
  // Mutation: `<` for `<=`, drop the bucket check, or count an undated plan.
  it.each([
    ["14 days ahead", { startDate: "2026-11-02" }, true],
    ["15 days ahead", { startDate: "2026-11-03" }, false],
    ["under way", { startDate: "2026-10-17", endDate: "2026-10-19" }, true],
    ["over", { startDate: "2026-10-17", endDate: "2026-10-18" }, false],
    ["undated", {}, false],
    [
      "archived",
      { startDate: "2026-10-20", archivedAt: "2026-10-18T00:00:00.000Z" },
      false,
    ],
  ])("%s", (_name, over, soon) => {
    expect(tripPlanStartsSoon(summary(over), TODAY)).toBe(soon);
  });
});
