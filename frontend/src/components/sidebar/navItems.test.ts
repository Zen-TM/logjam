import { describe, it, expect } from "vitest";
import {
  FRIENDS,
  INBOX,
  PLACES_LIST,
  TRIPS_LIST,
  TRIP_PLANS_LIST,
} from "@logjam/shared";
import {
  partitionNavItems,
  plansForMore,
  tabOf,
  NAV_ITEMS_FOR_TEST,
  type NavItem,
  type NavItemId,
} from "./navItems";
import { PANEL_TITLES, type PanelId } from "./panels";

const { ALL_ITEMS, PAGE_ITEMS, PERSONAL_ITEMS } = NAV_ITEMS_FOR_TEST;

const ids = (items: NavItem[]): NavItemId[] => items.map((item) => item.id);

describe("partitionNavItems", () => {
  it("orders the desktop rail as pages, then personal items", () => {
    const { railItems, moreItems } = partitionNavItems(false);
    expect(ids(railItems)).toEqual([
      "places",
      "logs",
      "ways",
      "plans",
      "friends",
      "inbox",
      "settings",
      "account",
    ]);
    expect(moreItems).toEqual([]);
  });

  it("puts the spacer on the boundary between the two groups", () => {
    const { railItems, spacerAfterIndex } = partitionNavItems(false);
    expect(railItems[spacerAfterIndex!].id).toBe(
      PAGE_ITEMS[PAGE_ITEMS.length - 1].id,
    );
    expect(railItems[spacerAfterIndex! + 1].id).toBe(PERSONAL_ITEMS[0].id);
  });

  // Mutation: put a Map entry in `NAV`'s tabs, or Plans back among them. The
  // Map and More tabs are drawn by NavRail from `NAV_MAP` and `NAV_MORE`.
  it("gives narrow web Places, Trips and Ways between Map and More", () => {
    const { railItems, spacerAfterIndex } = partitionNavItems(true);
    expect(ids(railItems)).toEqual(["places", "logs", "ways"]);
    expect(spacerAfterIndex).toBeNull();
  });

  it("fits five 72px tabs in a 390px viewport", () => {
    const { railItems } = partitionNavItems(true);
    expect((railItems.length + 2) * 72).toBeLessThanOrEqual(390); // Map, More
  });

  it("partitions narrow items exhaustively and without overlap", () => {
    const { railItems, moreItems } = partitionNavItems(true);
    const combined = [...ids(railItems), ...ids(moreItems)];
    expect(new Set(combined).size).toBe(combined.length);
    expect([...combined].sort()).toEqual([...ids(ALL_ITEMS)].sort());
  });

  it("puts the badged items, Inbox then Plans, first in More", () => {
    expect(ids(partitionNavItems(true).moreItems).slice(0, 2)).toEqual([
      "inbox",
      "plans",
    ]);
  });
});

// `NavItemId` is a hand-kept `Exclude` of `PanelId`. Mutation: add a panel to
// `PanelId` and `PANEL_TITLES` without giving it a rail entry, a More entry, or
// a place in `NavItemId`'s exclusion list.
describe("every panel is either a nav item or programmatic", () => {
  // `more` is the narrow tab bar's own page, drawn from `NAV_MORE`.
  const PROGRAMMATIC: PanelId[] = [
    "more",
    "place-detail",
    "trip-detail",
    "way-detail",
    "plan-detail",
    "way-draw",
    "measure",
  ];

  it("accounts for exactly the panels PanelId declares", () => {
    const navIds: PanelId[] = ids(ALL_ITEMS);
    expect([...navIds, ...PROGRAMMATIC].sort()).toEqual(
      (Object.keys(PANEL_TITLES) as PanelId[]).sort(),
    );
  });
});

// The lit tab follows the page's stack. Mutation: map `place-detail` to
// "map" (a place's page then lights no Places tab), or `inbox` to "places".
describe("tabOf", () => {
  it.each([
    [null, "map"],
    ["way-draw", "map"],
    ["measure", "map"],
    ["places", "places"],
    ["place-detail", "places"],
    ["logs", "logs"],
    ["trip-detail", "logs"],
    ["ways", "ways"],
    ["way-detail", "ways"],
    ["plans", "more"],
    ["plan-detail", "more"],
    ["friends", "more"],
    ["inbox", "more"],
    ["settings", "more"],
    ["account", "more"],
    ["more", "more"],
  ] as const)("%s lights %s", (panel, tab) => {
    expect(tabOf(panel)).toBe(tab);
  });

  it("names a tab drawn by the bar for every panel", () => {
    const tabs = new Set<string>([
      "map",
      "more",
      ...ids(partitionNavItems(true).railItems),
    ]);
    for (const panel of Object.keys(PANEL_TITLES) as PanelId[])
      expect(tabs.has(tabOf(panel))).toBe(true);
  });
});

// Logjam Web's panel title is the panel's name, never a count its chips already
// show. Red when a contract's `title` drifts from the rail's word for it (or a
// panel goes back to `placesHeroTitle(n)`).
describe("a panel's title is the nav rail's word", () => {
  it.each([
    ["places", PLACES_LIST.title],
    ["logs", TRIPS_LIST.title],
    ["friends", FRIENDS.title],
    ["inbox", INBOX.title],
    ["plans", TRIP_PLANS_LIST.title],
  ] as const)("%s", (id, title) => {
    expect(ALL_ITEMS.find((item) => item.id === id)?.label).toBe(title);
  });
});

// Mutation: drop the error clause (a failed load then reads "Nothing planned"
// on More's Plans row), or the loaded clause (a list not yet fetched does).
describe("plansForMore", () => {
  it("hides the list until it has loaded", () => {
    expect(plansForMore([], false, null)).toBeNull();
  });

  it("hides an empty list that failed to load", () => {
    expect(plansForMore([], true, "Couldn't load plans")).toBeNull();
  });

  it("keeps a list that has rows, or that is empty and well", () => {
    expect(plansForMore([1], true, "refresh failed")).toEqual([1]);
    expect(plansForMore([], true, null)).toEqual([]);
  });
});
