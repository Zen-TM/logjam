# 0028. A height comes from the finest DEM source that has it, and a seam is measured in one source

- **Date:** 2026-10-10
- **Status:** Accepted
- **Supersedes:** —

## Context

Logjam read every terrain height from one worldwide DEM, named in several
places: a URL template, a zoom, a tile size and a credit as separate constants
in `shared/src/demTiles.ts`, the id again in `shared/src/mapRegionEstimate.ts`,
and one reader each in `api/src/services/elevation.ts` and
`mobile/src/offline/demLookup.ts`.

More DEMs are coming: a statewide NSW 5 m DEM (#341) and a finer DEM for the
footprint of a LiDAR topo job. Each covers part of the map, so a line can start
on one and finish on another. The surfaces do not agree where they meet. The
worldwide tiles include tree canopy and read a median 8 to 14 m above the
bare-earth NSW DEM on forested ranges, and gain and loss are sums of the steps
between consecutive samples (`elevationGainLoss` in `shared/src/elevation.ts`),
so the offset at a join would be counted as climb that is not there.

Proposal: #359.

## Decision

- **One declaration.** `DEM_SOURCES` in `shared/src/demSources.ts` lists every
  source, finest first; the order is the precedence. It is derived: each
  region's sources (`shared/src/regions.ts`), then the worldwide one. No file
  but `shared/src/regions.ts`, the worldwide source's declaration
  (`shared/src/terrarium.ts`) and the simulated regions' declaration
  (`shared/src/simRegions.ts`) names a source's URL, zoom or credit (updated
  2026-11-14). Guard: `shared/src/demSources.test.ts`.
- **One sampler.** `sampleDem` in the same file decides which source answers.
  The API and Logjam GPS supply only tile I/O (a `DemTileReader`), following
  [0020](0020-share-the-decision-not-the-drawing.md).
- **Finest per position.** Each position gets the first source in the list
  that has a height there. A position outside a source's `coverage` (and,
  updated 2026-11-30, outside its region's borders: see the update below), on a
  missing tile or on a no-data pixel falls through to the next.
- **A seam is measured in one source.** Where two consecutive known samples
  come from different sources, the step between them is read from the finest
  source that has a height at both, found by walking the list from the coarser
  of the two. If no source has both, the step is not counted.
- **The chart shows heights as read.** Gain and loss are summed from
  `DemSamples.levelled`, which has the offset at each seam taken out and, on a
  recorded line, holds the height walked at (updated 2027-01-01).
- **A result names its sources.** `sampleDem` returns a source id per sample,
  a profile carries `demSourceIds`, and a saved `dem-region` file is filed
  under its source's id and read back only for that source.
- **Update 2026-10-12: a track's climb is stored with one source id, and
  replaced only by a finer one** (updated 2027-01-01: or by a newer method
  from the same source)**.** A finished track's climb and descent are
  the sums above, written once to the track and to its file's metadata
  (`elevationSource` in `shared/src/mediaMetadata.ts`) so every screen shows
  the same figure without reading terrain. The figure is still finest per
  position; the id is only a label, and `climbFromProfile` in
  `shared/src/elevation.ts` sets it to the coarsest source any sample came
  from, so a track partly on a coarse source is offered again when a finer
  one reaches it. Absent means GPS heights. A recorded track's own GPS heights
  are the source under every DEM: `fillDemFromGps` in
  `shared/src/trackStats.ts` fills the positions no DEM answers, sums each
  filled stretch and its joins from every GPS fix, in GPS throughout, and
  holds GPS still until it has moved `ELEVATION_HYSTERESIS_M` so its wander
  is not summed at the DEM's threshold. Such a climb is labelled `gps`. The
  ground between two segments of a track (a pause gap) was not walked, so
  the step across it is counted by neither: a sample position carries its
  segment, `sampleDem` leaves that step out of `levelled` and reads no seam
  for it, and each segment is filled from its own fixes and DEM samples. The
  chart still shows the jump. `upgradeTrackClimbs` in
  `mobile/src/tracks/trackClimb.ts` asks again on the first sync cycle after
  the finish, and after that only when the ids or `coverage` of the
  sources it reads change: `DEM_SOURCES`, the account's kept sharpened
  areas (updated 2026-10-24) and the build date of the LiDAR block index
  (updated 2026-12-31), or the method (updated 2027-01-01); nothing polls. It reads saved terrain and
  `POST /elevation/profile`, never a public tile host, because nobody opened
  the track. Guards: `shared/src/elevation.test.ts`,
  `shared/src/gpsFill.test.ts`, `mobile/src/tracks/trackClimb.test.ts`. Cost: a stored figure can be older
  than the best terrain, a phone built with a new source before the API
  serves it marks its tracks as asked, and the key sees only the declaration: an
  archive rebuilt inside an unchanged `coverage` re-asks nothing (updated
  2026-10-24: a sharpened area declares its `coverage`, so the key sees one
  that is new or grown). Everything else above stands.
- **Update 2026-10-12: Logjam Web replaces a stored climb too, and each
  figure says its source.** A finished recording's Ascent and Descent are the
  stored figures on every screen of both clients; no screen shows its own
  reading beside them. A track's page on Logjam Web
  (`frontend/src/components/sidebar/panels/TrackProfiles.tsx`) reads the
  terrain for its chart anyway, so when that reading is complete and
  `isBetterClimb` (updated 2027-01-01) says it beats the stored one, the page sends
  it (`reclimbMedia` in `frontend/src/placeUtils.ts`), for the viewer's own
  recording only: never an import, never a shared track. It builds the
  request as `upgradeTrackClimbs` does (`toElevationLine` in
  `shared/src/trackLine.ts`, `ELEVATION_TRACK_MAX_SAMPLES`), so both clients
  store the same figure for one source. The stored climb and the chart under
  it can still come from different sources (a phone offline on coarse saved
  terrain), so the line under the two figures names the stored source
  (`storedClimbCaption` in `shared/src/profileSeries.ts`) and the chart's
  line names its own in the same words. Guards:
  `frontend/src/components/sidebar/panels/TrackProfiles.test.tsx` ("stores a
  climb read from a finer source"), `shared/src/profileSeries.test.ts`
  ("names every source a climb can be stored from"). Cost: opening a page
  can write; `PATCH /media/:id` accepts any valid climb from the owner, so
  what may replace what (updated 2027-01-01) is held by each client and not by the API; and the phone that
  recorded the track shows its own row, which learns of the web's write only
  when its own pass reaches the same answer. A climb stored before the
  arithmetic changed is replaced too (updated 2027-01-01, below). Everything
  else above stands.
- **Update 2026-10-23: a sharpened area is a source with its own coverage,
  read only by those who may see it, and declared outside `DEM_SOURCES`.**
  `demSourcesFor` in `shared/src/sharpen.ts` puts each area the caller may
  read ([0040](0040-a-sharpened-area-is-a-private-dem-source.md)) above
  `DEM_SOURCES`, the finer first, then the newer. This is an exception to
  "one declaration": an area's zoom and credit come from its job's result at
  run time, not from `DEM_SOURCES`. The precedence and the one sampler still
  hold, and no file names an area's archive by URL or path. Each area
  declares its `coverage`, so the key `upgradeTrackClimbs` uses sees a new
  area: Logjam GPS keys it on `demSourcesFor` the account's kept areas, and
  then counts a track short of `lidar`, or of the current method, as due
  (updated 2027-01-01; guard
  `mobile/src/tracks/trackClimb.test.ts`). Every area's
  heights are stored under one climb id, `lidar`, first in `CLIMB_SOURCES`,
  so a track's label names no job. Guard: `shared/src/sharpen.test.ts`.
  Everything else above stands.
- **Update 2026-10-18: a slope reads its window from the finest regional
  source with all nine pixels, never the worldwide tiles.** Slope is not a
  height, so `demSlopeReading` in `shared/src/demSlope.ts` walks
  `DEM_SOURCES` itself instead of calling `sampleDem`: it takes the first
  source whose coverage and tiles hold the whole 3 × 3 window of Horn, and
  gives no slope when none does, since the worldwide 30 m tiles are too
  coarse to show a cliff. Guard: `shared/src/demSlope.test.ts`.
  Everything else above stands.
- **Update 2026-11-14: the simulated regions declare their own height
  sources.** `shared/src/simRegions.ts` declares made-up height sources for
  the simulated regions, which join `REGIONS`, and so `DEM_SOURCES`, only
  where the simulated-regions flag is set (`simRegionsOn` in
  `shared/src/regions.ts`), never in prod. That file is the third that may
  name a source's URL, zoom or credit. The one sampler, the precedence and
  the rule that no client or other file names a source all still hold.
  Guard: `shared/src/demSources.test.ts`, which checks the sources with the
  flag on as well as off. Everything else above stands.
- **Update 2026-11-16: the worldwide source may be Logjam's own archive.**
  The last source in `DEM_SOURCES` is `worldwideSource` in
  `shared/src/demSources.ts`: the world entry's heights archive
  (`WORLD.terrain.heights`, `shared/src/regions.ts`) where it declares one,
  otherwise the public Terrarium tiles, which is all prod declares. It is
  read with no `coverage` box, so it is still the worldwide source that the
  slope reading skips (the update above) and that ends the walk. A track's
  stored climb still carries the id `terrarium` where one was read from the
  tiles, so `CLIMB_SOURCES` keeps it, and `climbRank` ranks it with the
  archive: neither replaces the other for the same ground. A phone saves the
  archive as a clip with every area, in place of the tile pyramid
  ([0005](0005-offline-region-downloads.md)). The one sampler, the
  precedence and the rule that no other file names a source all still hold.
  Guard: `shared/src/demSources.test.ts` (the describe "the worldwide
  source"; "climb sources", "rank the Terrarium tiles with the world's
  archive"). Everything else above stands.
- **Update 2026-11-30: a region's own source answers only inside the region's
  borders.** `demSourceCovers` in `shared/src/demSources.ts` asks
  `regionHolds` (`shared/src/regions.ts`) as well as the source's `coverage`,
  so a position in the coverage box but outside the region's declared rings
  falls through to the next source and is read, ranked and named under that
  source's id. A region's archive holds the world's heights past its own data
  ([0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md)),
  and a climb, a seam or a point slope read there must not be taken for the
  region's survey. Guard: `shared/src/demSources.test.ts` (the describe "a
  region's source answers inside the region's borders"). Everything else above
  stands.
- **Update 2026-12-31: public LiDAR blocks are sources too, listed at run time
  by one public index.** The heights of the published 1 and 2 m surveys are cut
  into blocks, one z12 tile each. `parseLidarIndex` in
  `shared/src/lidarBlocks.ts` reads the index and builds each block's path from
  its parts, so a block's zoom, credit and address come from there and not from
  `DEM_SOURCES`, the exception a sharpened area already has. `withLidarBlocks`
  puts the blocks in one list with the caller's areas, and `demSourcesFor` ranks
  that list above `DEM_SOURCES`. An index that is missing, malformed or of an
  unknown version means no blocks, so the 5 m answers. The edge between two
  blocks is not a seam, because the build joins the surveys before it cuts them:
  `sampleDem` counts the step across it like any other. The one sampler and the
  seam rule against every other source still hold. A track's climb is summed
  from them too. On seven published tracks beside Katoomba's cliffs, given 5 m of
  sideways noise, that moved the total by 1 %, but single tracks by 14 % down to
  25 % up. Keeping climbs on the 5 m was rejected: it would be a second source
  list, and a region whose own heights are finer would not follow it. Guards:
  `shared/src/lidarBlocks.test.ts`, `shared/src/demSources.test.ts` ("counts the
  step where one public block meets the next"). Everything else above stands.
- **Update 2027-01-01: a recorded track's climb is summed over the ground
  around each position, and stored with the method that summed it.** A recorded
  position is a few metres out, which beside a gorge wall is tens of metres of
  height, so the heights as read climb walls nobody climbed. `sampleDem` with
  `recorded` also reads the lowest and highest ground within
  `RECORDED_GROUND_RADIUS_M` of each position, from the source that answered
  it, and `walkedHeights` in `shared/src/recordedClimb.ts` carries a height
  along that moves only as far as that ground makes it, each segment on its
  own. `levelled` holds the result, so seams, pause gaps and GPS fill work as
  above, and the chart still shows heights as read. A drawn line is summed as read: its owner put it where
  it is. A line counts as recorded when its points carry times. The method
  (`RECORDED_CLIMB_METHOD`) is stored beside the source as `elevationMethod`;
  `isBetterClimb` in `shared/src/elevation.ts` replaces a climb with one from a
  finer source or, from the same terrain source, a newer method, and never
  with an older method. Only a build that has it holds that: an older one can
  still store a climb summed the old way, which the next newer client to read
  the track replaces. `climbSourcesKey` holds the method, so a change of
  method re-asks every track once. Cost: simulated walks read 10 to 15% low, a slot
  narrower than the ring loses part of its depth, and account totals mix the
  two methods until each track is read again. Guards:
  `shared/src/recordedClimb.test.ts`, `shared/src/elevation.test.ts` (the
  describe "isBetterClimb"), `mobile/src/tracks/tracksDb.climb.test.ts`.
  Everything else above stands.

Guards: `shared/src/demSources.test.ts` holds each seam case and fails when a
file outside the declaration names a source's URL. The API and Logjam GPS
readers are held to the same heights and source ids for one real tile by the
parity pair `api/src/services/elevation.unit.test.ts` and
`mobile/src/offline/demLookup.test.ts`.

## Consequences

- **Positive:** A new DEM is one entry in its region's `dem` (updated
  2026-11-07). A line that crosses
  onto a finer DEM keeps the finer heights on that side and gains no false
  climb at the join.
- **Negative:** The chart can show a step at a seam that the totals beside it
  do not count. Each seam costs extra reads: two positions in every source
  from the coarser of the pair down to the first that has both. MapLibre takes
  one `raster-dem` source, so the 3D terrain on Logjam Web
  (`frontend/src/components/map/Map.tsx`) cannot follow the list and uses one
  source.
- **Neutral:** Heights from different sources are in different vertical
  datums (AHD for NSW, EGM96 for the worldwide tiles; updated 2026-11-16: the
  world's own archive, where declared, is in the datum of the model it is cut
  from). They differ by well
  under a metre in NSW and are not corrected. A value computed from a DEM and
  stored must store the source id beside it.

## Alternatives considered

- **One source for the whole line: the finest that covers every position.**
  No seam can occur. Rejected because a line that leaves a fine DEM for a few
  metres would be read entirely from the coarser one, and lose the accuracy
  the fine DEM exists for.
- **Read the seam from the coarser of the two sources.** Usually right,
  because a coarse source usually lies under a fine one. Rejected because two
  footprints can meet without overlapping (a LiDAR job that borders the NSW
  DEM from outside the state): neither has both points, and only a source
  under both can measure the step.
- **Drop the step at every seam.** Simple, and needs no extra read. Rejected
  because the ground between the two samples does rise or fall, and a line
  that crosses a seam on a climb would lose that part of it.
- **Composite every DEM into one tile set on the server.** The clients would
  need no precedence. Rejected because a LiDAR job's DEM is private to the
  job's owner and cannot go into a shared archive, and a composite hides which
  source a height came from.
- **Derive a track's climb wherever it is shown** (2026-10-12). No stored
  figure to go stale. Rejected because the Saved list, the Stats totals and
  Logjam Web would each read terrain for every track they list, and the track
  sheet did exactly this while the other screens showed the stored GPS
  figure, so they disagreed.
- **Label a stored climb with the finest, or the most used, source in it**
  (2026-10-12). Reads better beside the figure. Rejected because the label's
  one job is to say whether a finer source could still improve the figure,
  and only the coarsest one answers that.
- **Keep a track wholly on GPS heights when any position has no DEM**
  (2026-10-12). One surface for the whole chart, and no join to level. Built
  and removed before merge: a track that strayed a few metres past a saved
  area lost the DEM for all the ground inside it until the phone was next
  online.
- **Ask again about every unimproved track on a timer** (2026-10-12). Built
  as a seven-day wait and removed before merge: a track outside NSW would be
  sent to the API every week for good, for an answer that changes only when
  the source list does.
- **Show Logjam Web's own terrain reading on a track's page** (2026-10-12).
  Always the best data the page can get. Rejected because the Ways list, the
  Stats totals and Logjam GPS would show the stored figure beside it, which
  is the disagreement the stored climb exists to end.
- **Leave replacing a stored climb to the phone that holds the line**
  (2026-10-12). One writer. Rejected because a track that reached the account
  from a phone no longer in use is never read again by anything.
- **Have the API compute the climb when the file is uploaded** (2026-10-12).
  It holds both the file and the DEM, so no client would need a pass. Not
  taken: a larger change, and a phone offline must still store a figure of
  its own at the finish.
- **Read a slope like a height, through `sampleDem` down the whole list**
  (2026-10-18). One sampler, and a slope wherever there is a height. Rejected
  because the worldwide 30 m tiles are within 5° of a 5 m survey at only 57 %
  of points (ground of 60° or steeper reads a median of 34° on them), and
  `sampleDem`'s four-pixel blend can fill a missing pixel from a neighbour.
- **Choose the source in each client.** Rejected by 0020: deciding twice is
  how the two clients drifted before.
- **Declare each sharpened area in `DEM_SOURCES`** (2026-10-23). One list for
  every source. Rejected because an area is private to the users who may see
  it, and its zoom, coverage and credit are known only from its job's result
  at run time. 0040 lists the other options it rejected.
- **Take the lowest ground near each recorded position** (2027-01-01). Simpler,
  and right in a creek. Rejected because along a cliff top it steps down the
  face and back: simulated flat walks there read 74 m of climb a kilometre,
  against 20 m as read.
- **A wider turn threshold for recorded tracks** (2027-01-01). No extra reads.
  Rejected because the false climbs are tens of metres, as large as real ones.
- **Answer from a region's coverage box, as before** (2026-11-30). Rejected because the archive's margin is the
  world's 30 m heights, so a climb read there would be stored and ranked as the
  region's survey.
