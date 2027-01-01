# 0005. Offline region downloads: one queue, the file is the checkpoint

- **Date:** 2026-07-30
- **Status:** Accepted
- **Supersedes:** —

## Context

`src/map/RegionDownloadScreen.tsx` frames an area (edge-handle selector, pure
maths in `regionFrame.ts`), prices it, and enqueues one job per selected map
through `src/offline/regionDownloadQueue.ts`. Enqueue happens on the Save tap and
the naming prompt (a sheet, defaulting to "Region N" from `regionName.ts` — no
geocoding, no coordinates) opens OVER a download already running; the screen
then leaves for the Saved tab's Regions filter, which is where progress is
reported as cards.

Two task kinds share that queue (stage4a §9): `tile-pyramid` fetches SIX raster
tiles straight from the provider into an on-device MBTiles
(`regionTileDownload.ts` + `regionMbtiles.ts`), and `clip` cuts a clip of one
of our own archives from the CDN by byte range (`regionDownloads.ts`; updated
2026-10-18, [0036](0036-the-phone-cuts-its-own-offline-clips.md)). Both end in a
`map_artifact` row, which is the only thing the map resolver ever sees.

## Decision

**The politeness envelope is not optional** (`regionTileDownload.ts` header):
concurrency 2, a token bucket refilling 3 tiles/s with ±20 % jitter, no
app-identifying headers on a provider request (never `x-logjam-client`, never an
auth token), and an immediate full stop on 403/429 rather than retries. Load
shape, not disguise — do not "optimise" the pace.

**The file is the checkpoint.** A partial MBTiles carries `logjam:build_state`
(plan hash + the 404 gap list) and is never registered as usable; resume diffs
the plan against the tiles present, and unfinished downloads are discovered by
reading the region directory (`listUnfinishedRegions`), not from a progress
table. Don't reintroduce a progress table.

**Metered means expensive, not cellular.** Region downloads answer to the same
rule as every other metered job — `connectionAllowsMetered` in
`networkPolicy.ts`, which reads the platform's `isConnectionExpensive`. A
tethered hotspot is Wi-Fi by type and mobile data by cost. The download screen's
"Use mobile data" row appears on the same answer.

**Nothing large is written without asking whether it fits.** `assertSpaceFor` /
`hasSpaceFor` (`offline/freeSpace.ts`) gate the region clip (once its
directories give its size; updated 2026-10-18), the overlay bundle (from the first progress tick — a
presigned GET URL can't be HEADed), the GeoPDF pyramid (from its plan estimate)
and, via those, both auto-downloaders. There is still **no eviction** anywhere:
nothing reclaims an artifact by age or pressure, which is why the precheck
matters.

**Pause is a tile-pyramid affordance only** (`offline/regionJobStatus.ts`). The
clip's runner stops for a cancel, aborting the request in flight, but not for a pause
(updated 2026-10-18, [0036](0036-the-phone-cuts-its-own-offline-clips.md)). The same file
owns the "is this run over?" answer Saved's cards read: a job paused by `user` or
`provider-backoff` is *settled* (nothing auto-resumes those, by design) even
though it is not *finished*, so a card never reports work that will never move.

**The offline map is drawn to its own edges.** With no signal (updated 2026-12-14), the offline mask (its module is gone; `src/map/savedEdges.ts` replaced
it, updated 2026-12-05) fills everywhere outside the downloaded
regions with the page colour, mounted directly above the basemap band. Two
things are load-bearing there: the mask is a MultiPolygon of the COMPLEMENT as
disjoint rectangles, and it is placed by name, with a `beforeId` from
`src/map/layerOrder.ts`, not by `layerIndex` (updated 2026-10-30) — an offline
basemap mounts its layers *per region*, so assuming a single basemap layer buries
the mask under one of them and it renders half the screen.

**Every region download also saves the DEM, and that is not optional.** The plan
in `shared/src/mapRegionEstimate.ts` appends a `terrarium` source
(`DEM_SOURCE_ID`; updated 2026-11-16: where the world declares an archive, see
the update of that date below) to every run: one flat level at `TERRARIUM.sampleZoom` (updated 2026-12-31: more levels outside the regions where the
world shades from these tiles, see the update of that date below), priced
into the same size estimate, tile cap and free-space check as the basemaps, and
enqueued as an ordinary `tile-pyramid` job whose `zMin === zMax` (updated
2026-12-31). It lands as a
`dem-region` artifact — same group id as the run, so Saved shows it inside the
area's card and deleting the area takes it — which the resolver never draws
(updated 2026-12-31: it shades the hillshade where the world declares one).
Without it, elevation profiles, point heights and route gain/loss die the moment
the phone loses signal, which is the trip the download exists for. The reader is
`offline/demLookup.ts` (MBTiles → `demPng.ts` → the shared pixel maths), wired
into `useElevationProfile`: saved regions answer, and the API is asked for a
line nothing on disk covers, or one with finer heights online (updated
2026-12-31). That also gives a guest elevation, which
the API path never could.

- **Update 2026-10-11: a signed-in run also saves one clip of each DEM archive
  the area touches** (`planDemDownload` in the same file), fetched like the
  vector basemap's clip and filed as a second `dem-region` artifact under that
  source's id. A guest saves the worldwide tiles only. The worldwide tiles are still
  saved with every area (updated 2026-11-16: until the world declares an archive
  of its own, whose clip is saved in their place; the DEM is still saved with
  every area), which is what holds this decision up. Everything else
  above stands.
- **Update 2026-10-18: a guest's run saves those clips too**, cut on the phone
  from the public archives with no call to the API ([0036](0036-the-phone-cuts-its-own-offline-clips.md)). The worldwide
  tiles are still saved with every area (updated 2026-11-16: until the world
  declares an archive of its own, whose clip is saved in their place).
  Everything else above stands.
- **Update 2026-11-16: where the world has a heights archive of its own, the
  worldwide DEM is saved as a clip, not a tile pyramid.** `planRegionForBasemaps`
  adds the world entry's clips (`WORLD.terrain`, `shared/src/regions.ts`) after
  the regions' for every area, and leaves out the `terrarium` pyramid job when
  the world declares `terrain.heights` (updated 2026-12-31: heights with an
  archive of its own); `DEM_SOURCE_ID` is then that archive's
  id, so the card's missing-elevation line reads its clip. Prod declares none,
  so it still saves the Terrarium tiles. The DEM is still saved with every
  area. Guard: `shared/src/mapRegionEstimate.test.ts` ("clips the world's
  heights with every save, after the regions' own", "saves no Terrarium
  pyramid where the world declares an archive of its own", "saves the public
  Terrarium tiles, and no world clip, while the world declares nothing").
  Everything else above stands.
- **Update 2026-12-24: the NSW vector map (`nsw-base`) is saved as a tile
  pyramid too**, from Spatial Services' vector tiles under the same envelope.
  It is always saved from z8 to z16, whatever the detail rail says, since only
  its z16 tiles hold walking tracks. The service prunes its pyramid, so the
  save reads its tile index once and asks only for tiles the index has
  (`shared/src/nswTiles.ts`). A tile it lacks at z15 or shallower is cut from
  the nearest ancestor and stored; one it lacks at z16 is stored as a row with
  no bytes. With the index unreadable the save stops and can be resumed: a
  missing tile may answer 204, which would be kept as a hole. Each save records the upstream style its symbol
  numbers belong to, and one made for another style asks to be updated. Offline
  every saved area is drawn from one file (`offline/nswStore.ts`), copied from
  them when there are two or more: the style has some 400 layers, too many to
  mount once per area. The copy is a large write like any other: with no room
  for it the newest save is drawn alone, and only what the file holds counts as
  saved ground (`nswStore.test.ts`). That file is also drawn online while the view lies
  wholly inside up-to-date saves (`viewInSavedNsw`): the service and the file
  cannot be stacked as a raster's are (the labels would draw twice), so a weak
  signal or a down server would otherwise leave saved ground blank. Guards:
  `coveredByOfflineMaps.test.ts` ("viewInSavedNsw"), `mapRegionEstimate.test.ts` ("saves the NSW
  vector map to z16 whatever the detail"), `regionTilePlanning.test.ts` ("reads
  a vector tile: protobuf, or nothing there"), `regionTileDownload.test.ts`
  ("asks only for the tiles the index has, and cuts the rest from them"),
  `sourceResolver.test.ts` ("an out of date NSW save is one made for another
  style"). Everything else above stands.
- **Update 2026-12-31: heights are read finest first, saved or not.** Online,
  where a public LiDAR block or a regional DEM is finer than what the phone
  holds, the network is asked, and the saved heights answer after a short wait
  or a failure ([0028](0028-a-height-comes-from-the-finest-dem-source-that-has-it.md)).
  Offline asks for nothing. The DEM is still saved with every area, and it is
  what answers with no signal, which is what holds this decision up. Guard:
  `mobile/src/offline/demLookup.test.ts`. Everything else above stands.
- **Update 2026-12-31: saved ground is drawn from the phone online too,
  whatever the signal.** On a weak signal the phone still reads as online, and
  MapLibre stretches a coarse remote tile over one that is still loading, so a
  remote source on top blurs a sharp saved map. A raster basemap's saved clips
  sit over its remote source up to the detail they were saved at, and under it
  past that (`resolveBasemap` in `mobile/src/map/sourceResolver.ts`). Our
  vector map, the contours, the hillshade and the slope are drawn from one
  saved clip while it holds the whole view (`savedClipOver` and
  `savedTerrainOver` in `mobile/src/offline/coveredByOfflineMaps.ts`), as the
  NSW vector map already was, and from the network otherwise. A sharpened area
  in view that is not saved keeps its terrain layer online, or the save would
  hide it. The cost: on a good signal saved ground shows the saved version,
  coarser heights included, until Update in Saved; and with the view only
  partly inside a save, a weak signal can still leave the vector map blank.
  This changes what is drawn, not how a height is read (the update above).
  Guards: `sourceResolver.test.ts` ("saved clips and the remote source"),
  `layerOrder.test.ts` ("keeps every clip over the remote when the signal
  returns"), `coveredByOfflineMaps.test.ts` ("savedClipOver",
  "savedTerrainOver"). Everything else above stands.
- **Update 2026-12-31: where the world shades its hillshade from the public
  Terrarium tiles, an area not inside one region keeps them from the shallow
  zooms.** That world has no archive to clip
  ([0051](0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md),
  [0054](0054-a-new-regions-heights-are-a-mapterhorn-extract-transcoded-to-adr-0030-tiles.md)),
  so the one `terrarium` pyramid serves height readings and the offline
  hillshade, from z8 to `TERRARIUM.sampleZoom`, priced like any other. Inside
  one region, and while the world declares nothing (prod), it is the one level
  as above. The DEM is still saved with every area, which holds this decision
  up. Guards: `shared/src/mapRegionEstimate.test.ts` ("saves the Terrarium
  tiles from the shallow zooms outside a region"),
  `mobile/src/map/sourceResolver.test.ts` ("shades a saved area outside every
  region from its Terrarium tiles"). Everything else above stands.

**Size estimates are measured, not guessed.** Each downloadable provider map's entry
(updated 2026-12-24) in
`shared/src/geoPdfBaseLayers.ts` holds its per-zoom tile sizes (`tileBytes`), and
`shared/src/mapRegionEstimate.ts` prices a save from them, calibrated by
`shared/scripts/calibrate-basemap-tile-sizes.mjs` (bush AND town samples — a
bush-only calibration read 40 % under for a Katoomba download) plus a measured
7.1 % MBTiles container overhead. Re-run the script and update both together; a
test asserts the range still brackets a real 34-tile download.

## Consequences

- **Positive:** elevation works offline and for a guest; a run outlives the
  screen that started it.
- **Negative:** no eviction — nothing reclaims an artifact by age or pressure.
  The clip cannot be paused, only cancelled (updated 2026-10-18).
- **Neutral:** Not recorded.

## Alternatives considered

- **Always answer from the saved heights first.** No request where the phone
  can answer. Rejected: a saved 5 m would hide the 1 m the network has (updated
  2026-12-31).
- **Online tiles over the saved ones,** so a current tile wins and the save
  only fills gaps. Built in December 2026 and removed: the coarse tile MapLibre
  stretches while a finer one loads is not a gap, and it covered the save.
- **Switching to the saves when reception is poor.** MapLibre RN hands JS no
  tile timing or errors, so it would be a guess, and the map would flip back
  and forth as the signal changes.
- A progress screen with a Done gate: `RegionDownloadProgressScreen.tsx` was
  deleted (2026-08-16) with its Done gate: a run outlives the screen that
  started it, and a screen whose only job is to be waited on is one the user
  leaves anyway.
- A progress table: the `region_download` table and `downloadMachine.ts` were
  the original plan's version of the checkpoint and were **deleted**
  (2026-08-13): nothing ever installed either — the queue shipped its own
  `RegionJobState` union and `PausedReason` now lives in `regionTileDownload.ts`.
- A world polygon with a hole per region as the offline mask: breaks the moment
  two saved areas overlap.
