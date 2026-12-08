import { navFor, type NavEntry, type NavIdOn } from "@logjam/shared";
import type { PanelId } from "./panels";

/**
 * Panels reachable from the nav: Logjam Web's entries in `NAV`. The rest of
 * `PanelId` is opened programmatically — a pin, a row, a line on the map — and
 * is never a nav item. `navItems.test.ts` keeps the two lists equal.
 */
export type NavItemId = Extract<NavIdOn<"web">, PanelId>;

export type NavItem = Omit<NavEntry, "id"> & { id: NavItemId };

/** Unread/attention counts keyed by the item they belong to. A count of 0 or an
 *  absent key means "no badge". */
export type NavBadgeCounts = Partial<Record<NavItemId, number>>;

// The order, the words and the icons are `NAV`'s (shared/src/contracts/nav.ts).
const WEB: NavItem[] = navFor("web");

/** The pages — the rail's top group. */
const PAGE_ITEMS: NavItem[] = WEB.filter((item) => item.group === "page");

/** Personal and status pages — the rail's bottom group, below the spacer. */
const PERSONAL_ITEMS: NavItem[] = WEB.filter(
  (item) => item.group === "personal",
);

const ALL_ITEMS: NavItem[] = [...PAGE_ITEMS, ...PERSONAL_ITEMS];

/** Narrow web's tabs between Map and More, as on Logjam GPS: Places · Trips ·
 *  Ways. `NavRail` draws Map before them and More after (`NAV_MAP`,
 *  `NAV_MORE`). */
const TAB_ITEMS: NavItem[] = WEB.filter((item) => item.tab);

/** The More page's rows, in `NAV`'s order: Inbox, then Plans, the badged items. */
const MORE_ITEMS: NavItem[] = WEB.filter((item) => !item.tab);

export type NavPartition = {
  /** Rendered directly on the rail (or as tabs on narrow web). */
  railItems: NavItem[];
  /** Rendered inside More. Empty on desktop, where More isn't shown. */
  moreItems: NavItem[];
  /** Desktop renders a flex spacer between the top and bottom groups. */
  spacerAfterIndex: number | null;
};

/** Split the nav into rail items and More items. The 84px desktop rail holds
 *  all eight; narrow web holds three tabs between Map and More. */
export function partitionNavItems(isNarrow: boolean): NavPartition {
  if (!isNarrow) {
    return {
      railItems: ALL_ITEMS,
      moreItems: [],
      spacerAfterIndex: PAGE_ITEMS.length - 1,
    };
  }
  return {
    railItems: TAB_ITEMS,
    moreItems: MORE_ITEMS,
    spacerAfterIndex: null,
  };
}

/** A narrow tab: Map and More are drawn by `NavRail`, the rest are `NAV`'s. */
export type NavTab = "map" | "places" | "logs" | "ways" | "more";

/** The tab a page belongs to, which the tab bar lights: a detail page lights
 *  the tab of the list it is opened from, a More destination lights More, and
 *  the Map tab is lit with nothing open or a drawing tool's sheet peeked. A
 *  `Record`, so a new panel has to say. */
const TAB_OF: Record<PanelId, NavTab> = {
  places: "places",
  "place-detail": "places",
  logs: "logs",
  "trip-detail": "logs",
  ways: "ways",
  "way-detail": "ways",
  plans: "more",
  "plan-detail": "more",
  friends: "more",
  inbox: "more",
  settings: "more",
  account: "more",
  more: "more",
  "way-draw": "map",
  measure: "map",
};

export const tabOf = (panel: PanelId | null): NavTab =>
  panel === null ? "map" : TAB_OF[panel];

/** The plans list as More's Plans row may read it: null until it has loaded,
 *  and when the load failed with nothing to show, since a failed list is not an
 *  empty one ("Nothing planned"). */
export const plansForMore = <T>(
  plans: readonly T[],
  loaded: boolean,
  error: string | null,
): readonly T[] | null =>
  loaded && !(error && plans.length === 0) ? plans : null;

export const NAV_ITEMS_FOR_TEST = { ALL_ITEMS, PAGE_ITEMS, PERSONAL_ITEMS };
