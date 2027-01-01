# 0044. River gauges are public files, with readings from WaterNSW and history from the Bureau of Meteorology

- **Date:** 2026-10-30
- **Status:** Accepted
- **Supersedes:** —

## Context

Issue #682: a canyoner wants to see how much water is in the rivers around a
canyon, and to set a trip's gauge reading beside the one now. Both clients need
the same readings of some 300 NSW gauges (updated 2027-01-01), and neither can ask WaterNSW
directly: its Water Data API needs a subscription key issued to a person, its
Basic tier allows 29 calls a day and 5 a minute, and one call covers 20 sites.
The public Hydstra service sends no CORS headers and shares a queue of 20
requests.

WaterNSW's copyright page says: "You may copy, distribute, display, download
and otherwise freely deal with the information for any purpose, on the
condition that you include the copyright notice © State of New South Wales
through WaterNSW on all uses." It asks for permission to charge for access, to
include the information in a product for sale, or to modify a document. The
Bureau of Meteorology's Water Data Online lists WaterNSW as the owner of the
same stations' history under CC BY, with the attribution "© WaterNSW".

About 880 WaterNSW sites across NSW report a river level, far more than the
quota can fetch each day (updated 2027-01-01: this line gave 279, the cap on
our own list, as the number reporting). BoM's daily means reach back to 1971 for the Colo
at Upper Colo and run about two days behind.

## Decision

**Gauge readings reach clients as public files on the topo CDN, written by a
scheduled job, never through an API route or a client call to a gauge
service.**

- **Public files.** `topo/build_gauges.py` writes `latest.json` and
  `history/<id>.json` under `GAUGE_PREFIX` (`master/gauges/v1/`) in the topo
  bucket, which the web distribution serves without authentication, like the
  place registry ([0034](0034-location-search-reads-a-public-osm-place-registry.md)).
  They hold only public gauge data, the same for every user. The job's
  requests hold only a gauge id and constants. Guards:
  `topo/tests/test_gauges.py` ("urls hold only gauge ids and constants"), and
  `shared/src/gauges.test.ts` against the fixtures the builder writes.
- **Current readings come from WaterNSW's Water Data API,** fetched every two
  hours with the key in Secrets Manager (`logjam/waternsw-api-key`). The 20 hot
  gauges named in the script are fetched on every run (12 calls a day), the
  other 280 once a day in chunks of 20 (14 calls): 26 of the 29 used. The
  ceiling is 20 hot and 300 gauges (updated 2027-01-01). Guard: `topo/tests/test_gauges.py` ("hot
  and cold fit the daily quota"), which fails if either is exceeded or the
  quota is. A cold chunk that fails stops the sweep, the hot readings are
  still published, and the run exits non-zero so the alarm fires. A sweep
  that gets no chunk through is tried again on the next run, one call each
  time, which leaves room for three failures on a 26-of-29 day. That is
  accepted: a run whose hot call fails stops before the sweep.
- **A reading of no value, quality 255 (Data Unavailable) or quality 59 (Spike
  or data not replaced) is dropped,** and the gauge keeps its last good reading
  with that reading's age. The portal sends 255 as 0.000, which would read as a
  dry river, and 59 is WaterNSW saying the number is wrong. Quality 55 (Flat
  line data) stays: on six flagged gauges over six days it marked spells of a
  few hours between passed readings, a quiet river rather than a fault, and
  dropping it would age the gauges someone is most likely to check on a dry
  week. Codes for a doubtful instrument (56, 135, 137) stay too: they carry
  ordinary values, and the source does not call those wrong. Guard:
  `topo/tests/test_gauges.py` ("a q255 zero never becomes a reading", "a spike
  is dropped").
- **History comes from BoM's Water Data Online,** daily means of level and
  flow, extended once a day: a gauge without a history file gets its full
  series, otherwise the last 14 days are merged in. It is requested one gauge
  a second, and one gauge failing is left for tomorrow. Credit is always drawn:
  `attribution` in `latest.json` carries both notices.
- **Readings, never advice.** No copy built on these files says a river is
  safe, high or runnable.
- **A sharee sees the place's gauge, read-only; a trip's gauge reading stays
  owner-only,** because trips are. The column that links a place to a gauge
  is `Place.gaugeId` (updated 2026-10-31); a copy of a place does not carry
  it. Guard: `api/src/__tests__/shareBoundary.test.ts`.
- **A client fetches a gauge's history from our own CDN,** one file per gauge.
  The CDN logs show which gauge a client opened, and we hold those logs;
  WaterNSW and BoM never see a client. Shipping every gauge's history to every
  client instead would be tens of megabytes to hide which one was opened, a
  poor trade on a phone. Opening a gauge's panel is not tied to a place:
  anyone can open any gauge.
- **Update 2026-11-14: `latest.json` states its units and its day.** It carries
  `units` (`{ "level": "m", "flow": "ML/d" }`) and `dayOffsetMinutes` (600),
  written by `topo/build_gauges.py`, and a client prints readings in the
  file's units, never converted, and cuts history days and a trip's day at
  its offset (`gaugeDay` in `shared/src/gauges.ts`). A feed in other
  units or another day needs no change to the readers, which take both
  from the file they hold. A gauge id is the one rule `isValidGaugeId`,
  letters and digits, so a provider prefix fits. The fields are additive
  and a file without them reads as metres, ML/d and 600, so the format stays
  version 1 and the feed in the field is read unchanged. A file whose units
  are not on the shared allowlist is refused, not printed in the wrong ones. No fetcher
  for a second provider is built; no `provider` field, since the id's prefix
  and `attribution` already say whose reading it is. Guards:
  `shared/src/gauges.test.ts` ("a feed that is not New South Wales's"),
  `topo/tests/test_gauges.py` ("the feed states the units and day it is cut
  in"). Everything else above stands.
- **Update 2027-01-01: the gauges are chosen by hand.** `topo/gauges.json` is
  the choice: the 300 of most use to someone planning a canyon, paddle or
  walk, across the whole state. `registry` in `topo/build_gauges.py` adds or
  refreshes the gauges it is given and never fills the list from BoM, which
  took basins in number order and stopped at the cap partway down the coast,
  with nothing from the south or inland. Guard: `topo/tests/test_gauges.py`
  ("registry adds only the gauges it is given"). A change that drops a gauge
  ships a migration that clears the places linked to it; no test guards that,
  only review.
  Everything else above stands.
- **Update 2026-11-16: a client reads the feed of the region it shows.** A
  region's `gauges` (`shared/src/regions.ts`) is the CDN prefix of its feed,
  or null where it has none, and `latest.json` and `history/<id>.json` are
  read under that prefix, never under a fixed one. The map and its search
  read the feed of the region the map shows (`gaugeFeedIn`, `gaugeFeedOf` in
  `shared/src/gaugeFeeds.ts`); a place's gauge, and a trip's, the feed of the
  region the place's coordinates fall in (`gaugeFeedAt`). Where there is no
  feed nothing is fetched, and a place or trip page draws no gauge section. A client
  holds a feed's file with the feed it came from and never reads it as
  another's, and Logjam GPS keeps each feed's files under its own prefix. The
  CDN's logs show which feed a client read, so the region its map showed, as a
  history's path already names its gauge. Guards:
  - the map and search read the region the map shows:
    `frontend/src/components/gauges/gauges.test.tsx` ("reads the feed of the
    region the map shows, only while the layer is on"), the `MapSearchBox`
    test, `mobile/src/gauges/gauges.test.ts` (the same title);
  - no gauge section where the feed is null: the `PlaceDetailPanel` and
    `TripDetailPanel` render tests, and `mobile/src/gauges/gauges.test.ts`
    for the place screen;
  - a file only for its own feed: `gauges.test.tsx` ("never shows one feed's
    file as another's"), `gaugeStorage.test.ts` ("keeps each feed's file
    apart"), `gaugeFeed.test.ts` ("fetches the feed it is given, and each
    feed has its own five minutes"), `shared/src/gaugeFeeds.test.ts`.

  Everything else above stands.

## Consequences

- **Positive:** guests and signed-in users read the same files with no call to
  our API and no user input to WaterNSW; no key ships in a client; the API
  gains no unauthenticated route.
- **Negative:** readings are up to two hours old for hot gauges and a day for
  the rest, plus the gauge's own delay. A WaterNSW outage or a lapsed key
  leaves the old file, which clients show with its age. 29 calls a day is a
  hard budget, so more hot gauges means fewer cold sweeps. The job and
  its key need the maintainer: the key is set by hand.
- **Neutral:** WaterNSW's terms bind redistribution only to the notice; a
  charge for access or a product for sale would need its permission, and
  Logjam does neither.

## Alternatives considered

- **An API route with a shared cache.** It needs auth or an open proxy to
  WaterNSW, shuts guests out or adds an unauthenticated route, and tells our
  API which gauge each user asks about.
- **Each client calling WaterNSW directly,** as weather calls Open-Meteo
  ([0038](0038-a-forecast-request-sends-the-cell-not-the-spot.md)). Keys are
  issued to a person who signs up, so every user would need a WaterNSW
  account.
- **Polling Hydstra.** It needs no key, but it sidesteps the quota WaterNSW
  publishes for the official API, and no terms for scheduled use were found.
- **History from WaterNSW.** Its Hourly and Instantaneous data reach back 168
  hours only; BoM serves the daily series since the 1970s under CC BY with no
  key.
- **A `provider` field and a unit conversion in the clients (for the update
  above).** Nothing would read the field, and a converted number is not the
  one the provider published.
- **The nearest gauge chosen automatically.** It gives a confident answer
  about the wrong river; a person picks, from a list.
