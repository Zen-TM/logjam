import { MAP_MEASURE, navLabel, TRIP_PLANS_LIST, t } from "@logjam/shared";

/**
 * The pages of Logjam Web. One per question a user arrives with:
 * Places · Trips (and Stats) · Ways (routes, tracks, imports) · Plans ·
 * Friends, then Inbox · Settings · Account. What is on
 * the map is not a page: it is the Layers control over the map.
 */
export type PanelId =
  | "places"
  | "logs"
  | "ways"
  | "plans"
  | "friends"
  | "inbox"
  | "account"
  | "settings"
  // Opened programmatically (a pin, a row, a route line) — never a nav item.
  | "place-detail"
  | "trip-detail"
  | "way-detail"
  | "plan-detail"
  // The route tool, as a page rather than a card over the map: the map is the
  // canvas and nothing should float on it while a line is being drawn.
  | "way-draw"
  // The measure tool, a page for the same reason. It is armed exactly while
  // this page is open: nothing is kept, so leaving the page is leaving the tool.
  | "measure";

/** The pages that are an armed drawing tool (`map/draftTool.tsx`). On narrow
 *  web they are a sheet at the peek, so the map is there to press; every other
 *  page fills the phone. */
const DRAFT_PANELS: readonly PanelId[] = ["way-draw", "measure"];
export const isDraftPanel = (panel: PanelId | null) =>
  panel !== null && DRAFT_PANELS.includes(panel);

/** The drawing tools whose ✕ asks before it discards work (the route's
 *  `cancelRouteGuard`). Narrow, a swipe must not close them around that
 *  question; Measure keeps nothing, so its ✕, and a swipe, close at once. */
export const closeAsksFirst = (panel: PanelId | null) => panel === "way-draw";

/** On a phone these are left by the tab bar or by their back arrow, so they
 *  wear no ×: a tab's root, and a page pushed from one. Logjam GPS draws none
 *  there either (`shared/DESIGN.md`). The More destinations, and a plan's page
 *  pushed from Plans, keep their ×. Guard: `panels.test.ts`. */
const NO_CLOSE_ON_PHONE: readonly PanelId[] = [
  "places",
  "logs",
  "ways",
  "place-detail",
  "trip-detail",
  "way-detail",
];
export const hasNoCloseOnPhone = (panel: PanelId | null) =>
  panel !== null && NO_CLOSE_ON_PHONE.includes(panel);

/** How much of a drawing tool's sheet shows at its peek, in px: the grab bar,
 *  the hero (57, or 73 for a finger) and one row, which is `DraftPeek`. Taller
 *  than a title's peek, which would show the hero and none of the readout. */
export const DRAFT_PEEK_REVEAL_PX = 152;

/** Each page's name — its header, and the document title while it is open. */
export const PANEL_TITLES: Record<PanelId, string> = {
  places: t`Places`,
  logs: navLabel("logs"),
  ways: t`Ways`,
  plans: TRIP_PLANS_LIST.title,
  friends: t`Friends`,
  inbox: t`Inbox`,
  account: t`Account`,
  settings: t`Settings`,
  "place-detail": t`Place`,
  "trip-detail": t`Trip`,
  "way-detail": t`Way`,
  "plan-detail": t`Plan`,
  "way-draw": t`Draw a route`,
  measure: MAP_MEASURE.title,
};

/** A page with several views swaps its content in place under one rail of
 *  chips, rather than being several pages. */
export type LogsView = "logs" | "stats";

// The lists wait on the account load (frontend/AGENTS.md: no user data loads
// before it settles), so one that failed leaves each of them with nothing to
// show but "Loading…". They say it once instead.
const WAITS_ON_ACCOUNT: readonly PanelId[] = [
  "places",
  "logs",
  "ways",
  "plans",
  "friends",
  "inbox",
];

export const waitsOnAccount = (panel: PanelId | null) =>
  panel !== null && WAITS_ON_ACCOUNT.includes(panel);
