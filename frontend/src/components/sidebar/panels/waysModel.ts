// The Ways page's decisions, kept out of the component so they can be tested:
// what a "way" is and how four sources become one list.
//
// Ways answers "what lines have I got?" — routes I drew, tracks I recorded,
// files I imported (shared/DESIGN.md §2). Logjam GPS answers the same question on its
// Saved tab, and its vocabulary is the one used here: `WAY_KIND_WORDS` in
// `@logjam/shared` names them Routes, Tracks and Imports.
//
// A track on a place a FRIEND shared reaches this page through
// `GET /places/tracks`, which is the only surface that carries it — it is not
// one of the user's own files and appears nowhere else. It is an ordinary
// Track or Import here, not a kind of its own: the endpoint returns the
// file's name and `origin` alongside its colour.
import {
  mediaDisplayName,
  type WayKind,
  ROUTE_NAME_MAX_LENGTH,
  routeLengthM,
  type StandaloneFile,
  t,
} from "@logjam/shared";
import type { PlaceTrack, TRoute } from "../../../placeUtils";

export type { WayKind };

/** One row on the page, whatever it was built from. */
export type WayItem = {
  /** Stable across renders and unique across kinds, which share an id space. */
  key: string;
  kind: WayKind;
  /** The route id, the media id, or the place id for a place's track. */
  id: string;
  title: string;
  /** Its length, where the source knows one. Routes always do — the geometry is
   *  here; an imported file only carries one if the recorder wrote it. */
  distanceM: number | null;
  color: string | null;
  /** Someone else owns this: a route shared with the user, or a track on a
   *  place a friend shared. Every write verb is absent on one. */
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
  /**
   * The file says what it is (a recording or an import). The edit and send-a-copy
   * endpoints take only such files, so a file attached in a place's edit form,
   * which has none, is downloaded and deleted but not renamed, recoloured or
   * sent. A route has no file, so it is true.
   */
  hasOrigin: boolean;
  /** The place this way belongs to, where it belongs to one. */
  placeId: string | null;
  /**
   * When it came into the account, which is what the list is ordered by.
   *
   * Null for a track on someone else's place: `/places/tracks` returns no date
   * (it is the place's endpoint, not the file's), and inventing one would sort
   * those rows somewhere that means nothing. They fall to the bottom instead.
   */
  createdAt: string | null;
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
 *
 * De-duplicated by media id: the user's OWN file linked to their own place is
 * returned by both `/media/standalone` (carrying its name and origin) and
 * `/places/tracks` (carrying neither), and listing it twice is what the two
 * endpoints' overlap would otherwise produce. The richer row wins, so the one
 * that survives is the one that knows what the file is called.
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
    hasOrigin: true,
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
  placeTracks,
  currentUserId,
  sharedPlaceIds,
  ownPlaceIds,
}: {
  routes: readonly TRoute[];
  standaloneFiles: readonly StandaloneFile[];
  placeTracks: readonly PlaceTrack[];
  currentUserId: string | null;
  /** Ids of the places shared WITH the user — what tells a route shared on its
   *  own from one seen through somebody's place (`WayItem.viaPlace`). */
  sharedPlaceIds: ReadonlySet<string>;
  /** Ids of the places the user owns. A file on any other place is somebody
   *  else's until this says otherwise, so a list still loading cannot show a
   *  friend's file with the owner's verbs. */
  ownPlaceIds: ReadonlySet<string>;
}): WayItem[] {
  const fileIds = new Set(standaloneFiles.map((file) => file.id));
  // NEWEST FIRST, across every source: a recording made this morning
  // belongs at the top whatever produced it. Undated rows keep their relative
  // order at the bottom, which `Array.prototype.sort`'s stability guarantees.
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
        hasOrigin: true,
        placeId: file.linkedPlaceId,
        createdAt: file.createdAt,
        bounds: file.metadata.bbox ?? null,
        hasTrip: file.hasTrip,
      }),
    ),
    ...placeTracks
      .filter((track) => !fileIds.has(track.mediaId))
      .map(
        (track): WayItem => ({
          key: `place-track-${track.mediaId}`,
          // The file's own account of itself, exactly as a standalone file's
          // is. Where it lives shows as its place, on the row.
          kind: track.origin === "track" ? "track" : "import",
          id: track.mediaId,
          title: mediaDisplayName(track),
          distanceM: track.metadata.distanceM ?? null,
          color: track.color,
          // What is left after the de-duplication above is a file on a place:
          // the user's own (an upload through the place's edit form has no
          // `origin`, so `/media/standalone` never lists it) or one on a place
          // shared with them. Own is proved by owning the place, never assumed
          // from the place not being known to be shared.
          shared: !ownPlaceIds.has(track.placeId),
          // `/places/tracks` is the place's endpoint: a file here has no share
          // row of its own, and the place's share is the only thing holding it.
          viaPlace: !ownPlaceIds.has(track.placeId),
          hasOrigin: track.origin !== null,
          placeId: track.placeId,
          // `/places/tracks` carries no date; these sort last (see WayItem).
          createdAt: null,
          bounds: track.metadata.bbox ?? null,
          hasTrip: false,
        }),
      ),
  ]);
}

/** Newest first, with the undated last. Stable, so rows that cannot be ordered
 *  against each other keep the order they arrived in. */
function sortNewestFirst(ways: WayItem[]): WayItem[] {
  return ways.sort((a, b) => {
    if (a.createdAt === b.createdAt) return 0;
    if (a.createdAt === null) return 1;
    if (b.createdAt === null) return -1;
    return b.createdAt.localeCompare(a.createdAt);
  });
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
