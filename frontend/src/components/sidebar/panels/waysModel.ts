// The Ways page's decisions, kept out of the component so they can be tested:
// what a "way" is and how its sources become one list.
//
// Ways answers "what lines have I got?" — routes I drew, tracks I recorded,
// files I imported (shared/DESIGN.md §2). Logjam GPS answers the same question on its
// Saved tab, and its vocabulary is the one used here: `WAY_KIND_WORDS` in
// `@logjam/shared` names them Routes, Tracks and Imports.
//
import {
  mediaDisplayName,
  type WayKind,
  ROUTE_NAME_MAX_LENGTH,
  routeLengthM,
  type StandaloneFile,
  t,
} from "@logjam/shared";
import type { TRoute } from "../../../placeUtils";

export type { WayKind };

/** One row on the page, whatever it was built from. */
export type WayItem = {
  /** Stable across renders and unique across kinds, which share an id space. */
  key: string;
  kind: WayKind;
  /** The route id or the media id. */
  id: string;
  title: string;
  /** Its length, where the source knows one. Routes always do — the geometry is
   *  here; an imported file only carries one if the recorder wrote it. */
  distanceM: number | null;
  color: string | null;
  /** Someone else owns this: a route shared with the user. Every write verb
   *  is absent on one. */
  shared: boolean;
  /**
   * This way reaches the user THROUGH a shared place rather than on its own.
   *
   * The difference is what can be done about it: a directly-shared way has a
   * share row of its own and the user can drop it ("Remove"), while one seen
   * through a place has none — the only way to stop seeing it is to remove the
   * PLACE, and offering Remove here would be a button that cannot work.
   */
  viaPlace: boolean;
  /** The place this way belongs to, where it belongs to one. */
  placeId: string | null;
  /**
   * When it came into the account, which is what the list is ordered by.
   */
  createdAt: string;
  /**
   * The way's extent, `[west, south, east, north]` — what opening it fits the
   * map to. A route's comes from the geometry in hand; a file's is the bbox its
   * row already carries, so centring one costs no download.
   */
  bounds: [number, number, number, number] | null;
  /** A trip has already been logged from this recording, so "Log a trip" is
   *  not offered again. False for everything else. */
  hasTrip: boolean;
};

/** The box around a line. Null for a line with no points to bound. */
export function boundsOfPoints(
  points: readonly [number, number][],
): [number, number, number, number] | null {
  if (points.length === 0) return null;
  const lngs = points.map(([lng]) => lng);
  const lats = points.map(([, lat]) => lat);
  return [
    Math.min(...lngs),
    Math.min(...lats),
    Math.max(...lngs),
    Math.max(...lats),
  ];
}

/**
 * Every way the user can see, as one list.
 */
/**
 * One drawn route as a way.
 *
 * Its own function because a route reaches a page from two directions — a row
 * on this list, and its line tapped on the map — and both must produce the same
 * thing. Built twice, they drifted on the two fields a page actually uses: what
 * it is CALLED and what the map should fit to.
 */
export function wayFromRoute(
  route: TRoute,
  currentUserId: string | null,
  /** The places shared WITH the user. A shared route sitting on one of them
   *  arrived through that place, not through a share of its own. Required
   *  rather than defaulted: an empty set is a real answer ("none are shared"),
   *  and defaulting would let a caller forget and silently get it wrong. */
  sharedPlaceIds: ReadonlySet<string>,
): WayItem {
  const shared = currentUserId !== null && route.ownerId !== currentUserId;
  return {
    key: `route-${route.id}`,
    kind: "route",
    id: route.id,
    title: route.name,
    distanceM: routeLengthM(route.points),
    color: route.color,
    shared,
    viaPlace:
      shared && route.placeId !== null && sharedPlaceIds.has(route.placeId),
    placeId: route.placeId,
    createdAt: route.createdAt,
    bounds: boundsOfPoints(route.points),
    hasTrip: false,
  };
}

/**
 * The row an open way's page reads: the one in the list as it is now, so a
 * rename or any other edit shows without reopening the page. `opened` while
 * the list does not hold it.
 */
export function liveWay(opened: WayItem, ways: readonly WayItem[]): WayItem {
  return (
    ways.find(
      (way) =>
        way.id === opened.id &&
        (way.kind === "route") === (opened.kind === "route"),
    ) ?? opened
  );
}

export function buildWays({
  routes,
  standaloneFiles,
  currentUserId,
  sharedPlaceIds,
}: {
  routes: readonly TRoute[];
  standaloneFiles: readonly StandaloneFile[];
  currentUserId: string | null;
  /** Ids of the places shared WITH the user — what tells a route shared on its
   *  own from one seen through somebody's place (`WayItem.viaPlace`). */
  sharedPlaceIds: ReadonlySet<string>;
}): WayItem[] {
  // NEWEST FIRST, across every source: a recording made this morning
  // belongs at the top whatever produced it.
  return sortNewestFirst([
    ...routes.map((route) =>
      wayFromRoute(route, currentUserId, sharedPlaceIds),
    ),
    ...standaloneFiles.map(
      (file): WayItem => ({
        key: `file-${file.id}`,
        // The file's own account of itself. A recording and an import are
        // different things to their owner — one is where they went, the other
        // is where someone else went — so the row says which.
        kind: file.origin === "track" ? "track" : "import",
        id: file.id,
        title: mediaDisplayName(file),
        distanceM: file.metadata.distanceM ?? null,
        color: file.color,
        // Standalone files are the user's own by definition: the endpoint is
        // scoped to the caller, and a friend's file arrives as a copy.
        shared: false,
        viaPlace: false,
        placeId: file.linkedPlaceId,
        createdAt: file.createdAt,
        bounds: file.metadata.bbox ?? null,
        hasTrip: file.hasTrip,
      }),
    ),
  ]);
}

/** Newest first. */
function sortNewestFirst(ways: WayItem[]): WayItem[] {
  return ways.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Whether a way matches what was typed. Name only: a way has no other text. */
export function wayMatchesSearch(way: WayItem, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  return way.title.toLowerCase().includes(trimmed);
}

/**
 * How many ways each chip would show, applying every axis BUT its own — so a
 * chip's count answers "how many would I get if I pressed this" rather than
 * restating the current view (shared/DESIGN.md §8).
 */
export function wayKindCounts(
  ways: readonly WayItem[],
): { all: number } & Record<WayKind, number> {
  const counts = { all: ways.length, route: 0, track: 0, import: 0 };
  for (const way of ways) counts[way.kind] += 1;
  return counts;
}

/**
 * What is wrong with a way's name, as its forms say it: too long at once,
 * blank once a save was asked for. The API checks the same before it stores
 * one (`validateRoutePayload`), so a client that skips this reads a fault.
 */
export function wayNameError(name: string, saving: boolean): string | null {
  const trimmed = name.trim();
  if (trimmed.length > ROUTE_NAME_MAX_LENGTH)
    return t`Must be at most ${ROUTE_NAME_MAX_LENGTH} characters`;
  if (saving && trimmed.length === 0) return t`Name is required`;
  return null;
}
