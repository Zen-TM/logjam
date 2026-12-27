# 0058. A trip is one car-to-car outing, by default and never enforced

- **Date:** 2026-12-27
- **Status:** Accepted
- **Supersedes:** —

## Context

Nothing said what one trip is. A canyon on Saturday and another on Sunday could
be logged as one trip or two, and the choice changes what the logbook tells:
one trip has one date, one set of notes, one set of trip attributes and one
count, for two different days out. The other way round, a walk-in camp with a
canyon each day is one trip, but `TripLog` had a single `date`, so its later
days were missing from the days-out figures and from a date filter.

## Decision

- **A trip is one outing, car to car.** Every way of logging a trip in Logjam
  Web and Logjam GPS defaults to that. A walk-in camp is one trip with an end
  date; camping beside the car is one trip a day; two canyons in one outing are
  one trip with two places.
- **Update 2026-12-27: what each way in opens with.** A new trip is one day,
  with the line saying what a trip is; a track that finishes on a later local
  day (at most 14 on) fills the end date (`tripPrefillFromTrack`); a plan of
  several days opens on its first day, unnamed, and once saved offers the next
  day as another trip (`tripPlanNextOuting`), stored nowhere. Guards:
  `shared/src/trackTrip.test.ts`, `shared/src/contracts/plans.test.ts`,
  `frontend/src/components/dialogs/TripLogDialog.render.test.tsx`. Logjam GPS's
  form has no render test. Everything else above stands.
- **It is never enforced:** no setting, no warning, no refusal, and nothing
  splits or rewrites a trip already logged.
- **CSV import is the exception:** one row is one trip
  (`api/src/routes/tripLogsBulk.ts`). The file already says what a trip was,
  and the import key hashes the row (`tripContentHash` in
  `api/src/lib/importKeys.ts`), so reading rows any other way would break
  re-import.
- **`date` is the first day and `endDate` (`trip_logs.end_date`) is the last,
  null for a one-day trip.** An end equal to the start is stored as null and an
  earlier one is refused. A write that moves the start past the end without
  naming an end keeps the trip's length. All of it is `resolveTripEndDate` in
  `api/src/lib/tripDates.ts`, which REST, sync push, re-import and its undo
  call (a CSV create has no end to settle). Guards: `api/src/lib/tripDates.unit.test.ts`,
  `api/src/__tests__/tripEndDate.test.ts`.
- **Count by the start, measure days by the range.** The number of trips, the
  list's order, its month and year groups and the friends leaderboard go by
  `date`. Days out, gaps, runs and weekends
  (`shared/src/logbookStats.ts`) read every day of the trip (up to 366 past the start, so a mistyped year cannot
  stall them), and a date filter
  finds a trip with any day in range (`shared/src/tripFilter.ts`, and the query
  in `api/src/routes/tripLogsGlobal.ts`). Guards:
  `shared/src/logbookStats.test.ts`, `shared/src/tripFilter.test.ts`,
  `api/src/__tests__/tripEndDate.test.ts`.

## Consequences

- **Positive:** a trip means the same thing from one person to the next, and a
  multi-day trip's days all count.
- **Negative:** a weekend of two day trips is two entries to write. Trips
  already logged, and anything imported, may not follow the rule, so trip
  counts stay only as consistent as the people logging. A year's figures can
  hold days out from a trip counted in the year before.
- **Neutral:** nothing finds a new way of logging a trip, so it has to be
  designed to the default (updated 2026-12-27). A trip carries no date per
  place.

## Alternatives considered

- **Leave it to each user.** Lists and stats then mean different things for
  different people, and a new user has nothing to go on.
- **One trip per weekend.** Puts separate days out under one set of notes and
  attributes, and undercounts them.
- **Enforce it,** by blocking or warning. Logjam cannot tell a walk-in camp
  from two day trips, so it would often be wrong.
- **A date range on every trip.** Makes the common case, one day, slower, and
  invites the weekend-long trip.
