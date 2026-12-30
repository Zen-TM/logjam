# 0059. A place carries its own points, shared with it

- **Date:** 2026-12-28
- **Status:** Accepted
- **Supersedes:** [0019](0019-place-links-grant-no-visibility.md)

## Context

People mark the abseils, exits and water drops in a canyon. Each had to be a
place of its own, so "Abseil 1" to "Abseil 8" filled the Places list and the
map. Linking places together (`PlaceLink`,
[0019](0019-place-links-grant-no-visibility.md)) did not help: a link doesn't
say whether the other end is the carpark, the exit or the canyon next door.

## Decision

- **A point is part of its place:** an entry of the `places.points` JSONB
  column (`PlacePoint`, `shared/src/placePoints.ts`): a position, a name and an
  optional note, in the owner's order. It has no type, no row of its own and no
  second place it can belong to. Guard: `shared/src/placePoints.test.ts`.
- **Whoever can see the place can see its points,** including ones added after
  it was shared, and they go with it into a copy, a plan and an export, and are
  deleted with it. A copy's points have new ids. No point is private on its
  own. Guard: `api/src/__tests__/placePoints.test.ts`,
  `api/src/lib/placeVisibility.unit.test.ts`.
- **The list is written whole:** the last write wins, and a create or update
  that leaves `points` out keeps what is stored, so a build that doesn't know
  the column can't empty it. Guard: `api/src/__tests__/placePoints.test.ts`.
- **Place-to-place links get no successor.** A carpark or an exit is a point on
  the place. `PlaceLink` is removed (updated 2026-12-29).

## Consequences

- **Positive:** points ride sync, sharing, export and delete with the place's
  row, with no visibility rule, tombstone or endpoint of their own.
- **Negative:** two devices editing one place's points keep only one list. A
  point can't be shared between two places, searched for or counted. A friend
  the place is shared with sees every point, so the share wording names them
  (`sharePromise`, `shared/src/contracts/share.ts`), and anything secret has to
  be a separate, unshared place. A place export doesn't import back with its
  points: GeoJSON's `points` property is ignored, GPX and KML points come back
  as waypoints, and the CSV (the import template) has no points.
- **Neutral:** the list is capped (`MAX_PLACE_POINTS`) to fit one sync push
  operation.

## Alternatives considered

- **Give links a role (parking, entry, exit, camp):** the roles are a guess at
  what people need, and someone has to keep every link up to date.
- **Show nearby places instead of links:** no upkeep, but the closest carpark
  can be across a gorge.
- **Make points private, or private one by one:** a second sharing rule inside
  a shared place.
- **A table of points, one row each:** merges concurrent edits, but each row
  needs its own sync entity, tombstones, visibility check and purge, for a list
  one person edits.
