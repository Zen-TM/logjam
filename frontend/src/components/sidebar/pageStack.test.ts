import { describe, expect, it } from "vitest";
import {
  backLabelOf,
  isPlanUnder,
  unstackForDesk,
  litTab,
  stackAfterOpen,
  type PageSnapshot,
} from "./pageStack";
import type { PanelId } from "./panels";

const at = (panel: PanelId | null, rest: Partial<PageSnapshot> = {}) =>
  ({
    panel,
    placeId: null,
    tripId: null,
    way: null,
    planId: null,
    planView: "writeUp",
    planInvited: false,
    planViewing: null,
    logsView: "logs",
    shownOnMap: false,
    ...rest,
  }) satisfies PageSnapshot;

describe("stackAfterOpen", () => {
  // Mutation: push only when `current.panel` is non-null, and a place opened
  // from a pin has nothing to go back to.
  it("pushes the Map under a place opened from a pin", () => {
    expect(stackAfterOpen([], at(null), "place-detail")).toEqual([at(null)]);
  });

  it("pushes the page a detail was opened from, and again for the next", () => {
    const trip = at("trip-detail", { tripId: "t1" });
    const stack = stackAfterOpen([at("logs")], trip, "place-detail");
    expect(stack).toEqual([at("logs"), trip]);
  });

  // Mutation: return `stack` for a root, and Places inherits the trip's tab.
  it("forgets the stack at a root", () => {
    const stack = [at("logs"), at("trip-detail")];
    expect(stackAfterOpen(stack, at("place-detail"), "places")).toEqual([]);
    expect(stackAfterOpen(stack, at("place-detail"), null)).toEqual([]);
    expect(stackAfterOpen(stack, at("place-detail"), "inbox")).toEqual([]);
  });

  // Mutation: drop the draft test, and drawing from a place pushes the tool,
  // which Back would then restore as a page.
  it("keeps the stack through a drawing tool and back to the page", () => {
    const stack = [at("logs")];
    expect(stackAfterOpen(stack, at("place-detail"), "way-draw")).toBe(stack);
    expect(stackAfterOpen(stack, at("measure"), "way-detail")).toBe(stack);
  });

  // Mutation: return `stack` whenever `current` is a tool (the old test): a tab
  // pressed under a tool then keeps the stack of the page it was started on,
  // and Back from the new root restores that page.
  it("forgets the stack when a tool is left for a root", () => {
    const stack = [at("logs"), at("trip-detail")];
    expect(stackAfterOpen(stack, at("way-draw"), "places")).toEqual([]);
    expect(stackAfterOpen(stack, at("measure"), null)).toEqual([]);
    expect(stackAfterOpen(stack, at("way-draw"), "inbox")).toEqual([]);
  });
});

describe("litTab", () => {
  // Mutation: read `tabOf(panel)` alone, and a place opened from the Map or a
  // trip lights Places.
  it("lights the tab the stack started on", () => {
    expect(litTab([at(null)], "place-detail")).toBe("map");
    expect(litTab([at("logs"), at("trip-detail")], "place-detail")).toBe(
      "logs",
    );
    expect(litTab([at("places")], "place-detail")).toBe("places");
    expect(litTab([at("plans")], "plan-detail")).toBe("more");
  });

  it("lights the page's own tab with nothing under it", () => {
    expect(litTab([], "ways")).toBe("ways");
    expect(litTab([], null)).toBe("map");
    expect(litTab([], "inbox")).toBe("more");
  });

  it("lights Map under a drawing tool, whatever started it", () => {
    expect(litTab([at("places")], "way-draw")).toBe("map");
  });

  // Mutation: read the stack before the panel, and Show on map from a trip
  // lights Trips while the Map is up.
  it("lights Map when a page's Show on map left it under the Map", () => {
    expect(litTab([at("place-detail", { shownOnMap: false })], null)).toBe(
      "map",
    );
    expect(litTab([at("logs"), at("trip-detail")], null)).toBe("map");
  });
});

describe("backLabelOf", () => {
  const names = (id: string) => (id === "p1" ? "Claustral" : undefined);
  it("names where Back goes", () => {
    expect(backLabelOf(at(null), names)).toBe("Back to Map");
    expect(backLabelOf(at("logs"), names)).toBe("Back to Trips");
    expect(backLabelOf(at("trip-detail"), names)).toBe("Back to Trip");
    expect(backLabelOf(at("place-detail", { placeId: "p1" }), names)).toBe(
      "Back to Claustral",
    );
  });

  it("falls back to the page's title for a place it cannot name", () => {
    expect(backLabelOf(at("place-detail", { placeId: "gone" }), names)).toBe(
      "Back to Place",
    );
  });

  it("is the page's own label with nothing to go back to", () => {
    expect(backLabelOf(undefined, names)).toBeUndefined();
  });
});

describe("isPlanUnder", () => {
  // Mutation: look only at the top of the stack, and a place opened from a pin
  // over the plan takes the plan off the map; drop the panel check, and a tool
  // or a list opened after a plan draws it again.
  it("keeps the plan under the Map and a detail page opened over it", () => {
    const plan = [at("plan-detail")];
    expect(isPlanUnder(plan, null, true)).toBe(true);
    expect(isPlanUnder(plan, "place-detail", false)).toBe(true);
    expect(isPlanUnder([...plan, at(null)], "way-detail", false)).toBe(true);
    expect(isPlanUnder(plan, "measure", false)).toBe(false);
    expect(isPlanUnder(plan, null, false)).toBe(false);
    expect(isPlanUnder([at("place-detail")], "way-detail", true)).toBe(false);
  });
});

describe("unstackForDesk", () => {
  // Mutation: leave the restored page on the stack, and the first Back after
  // widening a window puts the page up over itself.
  it("takes the page it restores off the stack", () => {
    const stack = [at("plans"), at("plan-detail")];
    expect(unstackForDesk(stack)).toEqual({
      page: at("plan-detail"),
      under: [at("plans")],
    });
  });
});
