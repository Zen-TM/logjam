import type { WayItem } from "./panels/waysModel";
import { tabOf, type NavTab } from "./navItems";
import {
  isDraftPanel,
  PANEL_TITLES,
  type LogsView,
  type PanelId,
} from "./panels";
import type { TripPlanPageView } from "@logjam/shared";
import type { PlanViewed } from "../plans/plansModel";
import { t } from "@logjam/shared";

/**
 * Where a phone's Back goes from a page opened from somewhere else: a stack of
 * what was on screen, as on Logjam GPS, where every tab keeps a navigation
 * stack. A place opened from a trip returns to the trip, from a pin to the Map.
 * Only a detail page pushes; a tab press forgets the lot. Narrow only: a desk
 * has the list beside the page, so its pages keep their fixed `onBack`s.
 *
 * What is kept is what the page needs to come back as it was, so a restore sets
 * state and flies nowhere. Guard: pageStack.test.ts.
 */
export type PageSnapshot = {
  /** `null` is the Map with nothing open. */
  panel: PanelId | null;
  placeId: string | null;
  tripId: string | null;
  way: WayItem | null;
  planId: string | null;
  planView: TripPlanPageView;
  planInvited: boolean;
  planViewing: PlanViewed | null;
  logsView: LogsView;
  /** The Map was up because a page's Show on map asked for it. */
  shownOnMap: boolean;
};

export type PageStack = readonly PageSnapshot[];

const DETAIL_PANELS: readonly PanelId[] = [
  "place-detail",
  "trip-detail",
  "way-detail",
  "plan-detail",
];
export const isDetailPanel = (panel: PanelId | null) =>
  panel !== null && DETAIL_PANELS.includes(panel);

/**
 * The stack after `current` is replaced by `target`. A detail page pushes what
 * it was opened from (the Map included); a drawing tool, which is a sheet over
 * whatever was open, leaves the stack as it is, and so does the page it hands
 * back to; any other page is a root, so it forgets the stack.
 */
export function stackAfterOpen(
  stack: PageStack,
  current: PageSnapshot,
  target: PanelId | null,
): PageStack {
  if (isDraftPanel(target)) return stack;
  // Back from a tool to the page it was started on keeps what is under that
  // page; to a root (a tab pressed, the Map) it is a fresh start.
  if (isDraftPanel(current.panel)) return isDetailPanel(target) ? stack : [];
  if (isDetailPanel(target)) return [...stack, current];
  return [];
}

/** The tab the bar lights: that of the page the stack started from, else of the
 *  page itself. A place opened from a pin lights Map. A drawing tool lights Map
 *  whatever it was started from: it is a sheet over the map, and so is the Map
 *  itself after a page's Show on map, though a page is under it. */
export function litTab(stack: PageStack, panel: PanelId | null): NavTab {
  if (panel === null || isDraftPanel(panel)) return "map";
  return tabOf(stack.length > 0 ? stack[0].panel : panel);
}

/** Whether an open plan stays on the map under what is on screen: the Map its
 *  Show on map left, or a detail page opened over it. A root page or a tool
 *  leaves `selectedPlanId` set behind it. Guard: pageStack.test.ts. */
export function isPlanUnder(
  stack: PageStack,
  panel: PanelId | null,
  shownOnMap: boolean,
): boolean {
  return (
    (shownOnMap || isDetailPanel(panel)) &&
    stack.some((page) => page.panel === "plan-detail")
  );
}

/** A window widened past a phone with the Map over a page: that page opens
 *  beside the map, so it leaves the stack, or Back would restore it over
 *  itself. Guard: pageStack.test.ts. */
export function unstackForDesk(stack: PageStack) {
  return { page: stack[stack.length - 1], under: stack.slice(0, -1) };
}

/** What the arrow says, from where it goes: "Back to Map", "Back to Trips",
 *  "Back to <place>". Undefined with nothing to go back to: the page's own
 *  label. */
export function backLabelOf(
  top: PageSnapshot | undefined,
  placeName: (id: string) => string | undefined,
): string | undefined {
  if (!top) return undefined;
  if (top.panel === null) return t`Back to Map`;
  const name =
    top.panel === "place-detail" && top.placeId && placeName(top.placeId);
  if (name) return t`Back to ${name}`;
  return t`Back to ${PANEL_TITLES[top.panel]}`;
}
