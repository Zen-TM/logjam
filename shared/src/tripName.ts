// Trip-log naming + trip-type vocabulary. A trip's title defaults to the
// joined names of its linked places ("Claustral, Ranon and Whungee Whengee");
// the join lives here so the API and clients can never drift. displayName,
// when set, always overrides the derived name.

import { SYSTEM_PLACE_TYPE_IDS } from "./placeTypes.js";
import { t } from "./i18n.js";

export const TRIP_NAME_MAX_LENGTH = 200;
export const TRIP_TYPE_MAX_LENGTH = 40;
export const MAX_PLACES_PER_TRIP = 20;
/** Said where a tick would pass the cap, on both clients. */
export const TRIP_PLACES_CAP_SENTENCE = t`A trip can have at most ${MAX_PLACES_PER_TRIP} places.`;
export const MAX_TRIP_TYPES_PER_TRIP = 10;

/**
 * The trip type that a place link implies. Lowercase — it is the canonical
 * casing this codebase writes; user-typed case variants ("Canyoning") are
 * matched case-insensitively and never rewritten.
 */
export const CANYONING_TRIP_TYPE = "canyoning";

/**
 * Built-in trip-type suggestions. The UI unions these with the distinct types
 * from the user's own trip history — free text is always allowed, so this is
 * a seed vocabulary, not an enum.
 */
export const TRIP_TYPE_SUGGESTIONS = [
  "canyoning",
  "bushwalking",
  "bikepacking",
  "packrafting",
] as const;

/**
 * Join place names into the default trip title: "A", "A and B",
 * "A, B and C". Returns null for an empty list — callers fall back to their
 * own placeholder ("Untitled trip"). Never inline this join elsewhere.
 *
 * test: shared/src/tripName.test.ts (formatTripPlaceNames)
 */
export function formatTripPlaceNames(names: string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * A trip's title: an explicit displayName always wins; otherwise the joined
 * names of its linked places; otherwise a generic fallback. Every display site
 * must use this, never inline the displayName fallback chain.
 *
 * test: shared/src/tripName.test.ts (tripTitle)
 */
export function tripTitle(trip: {
  displayName?: string | null;
  places: { name: string }[];
}): string {
  return (
    trip.displayName ??
    formatTripPlaceNames(trip.places.map((c) => c.name)) ??
    t`Untitled trip`
  );
}

/**
 * `trips` with each linked place named as the loaded place is now: a trip row
 * carries the names from when it was fetched or synced, so without this a
 * renamed place keeps its old name in every trip title.
 *
 * test: shared/src/tripName.test.ts (withLivePlaceNames)
 */
export function withLivePlaceNames<
  T extends { places: { id: string; name: string }[] },
>(trips: readonly T[], places: readonly { id: string; name: string }[]): T[] {
  const names = new Map(places.map((place) => [place.id, place.name]));
  return trips.map((trip) => ({
    ...trip,
    places: trip.places.map((link) => ({
      ...link,
      name: names.get(link.id) ?? link.name,
    })),
  }));
}

/**
 * Whether a trip linking places of these types is a canyoning trip: it links a
 * place of the system CANYON type.
 *
 * Bespoke to one type on purpose: a night at a campsite shouldn't tag the
 * trip as canyoning (the canyoning tag decides which trip attributes a trip
 * is asked). Canyon is already special everywhere that counts (a system type
 * with a pinned id, the reserved grade keys, `isCanyoningTrip` in the
 * analytics route), so the tag reflects this.
 *
 * test: shared/src/tripName.test.ts (linksCanyon)
 */
export function linksCanyon(linkedPlaceTypeIds: readonly string[]): boolean {
  return linkedPlaceTypeIds.includes(SYSTEM_PLACE_TYPE_IDS.canyon);
}

/**
 * Linking a canyon to a trip means "I did that canyon on that trip", so it is a
 * canyoning trip. This derives the type list to persist from the user's own
 * list plus that rule — the single derivation, called by the API (POST/PATCH
 * /trips, the sync push, bulk import), the seed, and both trip forms, so the
 * tag a form shows is exactly the tag the server stores. Callers answer
 * `linksACanyon` with `linksCanyon`, never with their own test.
 *
 * Force-add only, never force-remove: unlinking the canyon leaves an existing
 * `canyoning` tag alone, because a canyon-less trip may legitimately be
 * canyoning ("I did a canyon that isn't in my library").
 *
 * Returns `types` unchanged (same reference) when it has nothing to add, so
 * callers can cheaply detect a no-op.
 *
 * test: shared/src/tripName.test.ts (enforceCanyoningTag)
 */
export function enforceCanyoningTag(
  types: string[],
  linksACanyon: boolean,
): string[] {
  if (!linksACanyon) return types;
  // Case-insensitive: the API rejects case-insensitive duplicates, so pushing
  // "canyoning" onto ["Canyoning"] would build a list its own validator 400s.
  // The user's casing wins.
  if (types.some((t) => t.toLowerCase() === CANYONING_TRIP_TYPE)) return types;
  // Best-effort: at the cap, skip the tag rather than exceed it.
  //
  // This silent skip is deliberate, and is the one place this repo's "fail
  // loudly, no silent fallbacks" rule is waived. Justification: analytics
  // filters canyoning trips by place LINK (OR tag), so the tag is never
  // load-bearing — a 10-type place trip missing `canyoning` is still counted
  // correctly in every stat; it is merely absent from the trip-list type
  // filter. Rare and trivial.
  //
  // The alternative — letting the system tag exceed the cap — is what makes
  // this a bug: storing 11 types means reopening the dialog PATCHes all 11
  // back and the request is refused (413), so the trip
  // becomes uneditable. The system would have created a row its own validator
  // rejects. Do not turn this skip into a throw, and do not raise the cap:
  // `types` is a user-controlled unbounded String[] and the cap is a mandatory
  // input bound, sibling to TRIP_NAME_MAX_LENGTH / MAX_PLACES_PER_TRIP.
  if (types.length >= MAX_TRIP_TYPES_PER_TRIP) return types;
  return [...types, CANYONING_TRIP_TYPE];
}
