# 0040. A sharpened area is a private DEM source, and each map tile comes from one archive

- **Date:** 2026-10-23
- **Status:** Accepted
- **Supersedes:** —

## Context

A LiDAR job now sharpens an area (`topo/sharpen.py`, #590): instead of styled
layers, it writes the statewide terrain formats at the survey's own cell.
That means a heights archive ([0030](0030-dem-tiles-are-terrarium-png-in-pmtiles.md)),
a slope archive ([0039](0039-the-statewide-slope-archive-is-rounded-to-1-degree.md))
and a contour archive, from z15 to z16 for 2 m ground or z17 for 1 m. The
statewide versions are public archives on the CDN (`NSW_REGION.terrain` in
`shared/src/regions.ts`), and every client draws them as the Terrain
group. A job's archives are not public: a job is its owner's, and it reaches
another user only by a direct share (`directlySharedIds` in
`api/src/lib/shareAccess.ts`).

The lab run before W5 drew a sharpened area over the statewide layers and
found three problems:
- The 5 m slope shows as a halo around the area's edge, and alpha doubles
  where the two overlap.
- Blanking the statewide tiles under the area shades a false cliff along
  each blank tile's edge, because MapLibre fills a hillshade tile's border
  from its neighbours in the same source.
- A per-pixel composite would make the phone encode PNG when it saves an
  area, and Logjam GPS has only a PNG decoder (0030).

## Decision

- **A sharpened area is a DEM source.** `sharpenedDemSource` in
  `shared/src/sharpen.ts` declares it with id `lidar-<job id>`, its zmax as
  the sample zoom, and its `coverage`. It ranks above every public source
  ([0028](0028-a-height-comes-from-the-finest-dem-source-that-has-it.md))
  but a newer LiDAR block (updated 2026-12-31).
  Among areas, the finer one wins, then the newer, then the lower id
  (`compareSharpenedAreas`). `demSourcesFor` gives the sampler that order,
  and the tile router uses the same one. They share the precedence, not the
  test of which areas hold a point: the sampler asks an area's `coverage`,
  the router its tile range, which is the coverage widened to whole z14
  tiles. So in that margin the first-ranked area's tile (its 5 m fill) can
  be drawn where a lower-ranked area's coverage answers the height. A source names its
  archive by `areaId`, never by a URL or a path.
- **Only the owner and the users it is shared with directly read it.**
  `visibleSharpenedAreas` in `api/src/services/sharpenedAreas.ts` applies the
  rule `completed-overlays` already applies.
  - The API reads an area's archive from the topo bucket by range, on its own
    role (`api/src/services/elevation.ts`).
  - A client gets the archives as presigned URLs in
    `GET /topo-jobs/completed-overlays`, in a `sharpened` field of its own
    (`SharpenedOverlay`), so a build that reads only `layers` ignores it. The
    archive keys reach a client only inside the presigned URLs, never as
    fields of their own.
  - A stranger gets the statewide answer, worded as anywhere else.
- **Each map tile comes from exactly one archive.** `terrainTileArchive`
  routes heights and slope from z15 to the first area whose z15 range holds
  the tile, down to that area's zmax. Past it, or past the region's own
  archive's deepest zoom (z15 for New South Wales's) outside every area, the
  tile is absent and the renderer draws its parent (updated 2026-11-15; Logjam
  Web's 3D terrain fills a tile's holes, updated 2026-12-31).
  Contours route
  at z14, the statewide archive's deepest zoom, and are never absent. To make
  that hold, an area's archives hold every tile of the range: the footprint's
  bbox in z15 tiles, widened to whole z14 tiles, and every descendant. Where
  the survey has no ground, the worker bakes in the heights of the area's
  region when the job runs (updated 2026-11-15).
- **A track's climb from any area is stored as `lidar`**
  (`SHARPENED_CLIMB_SOURCE`), first in `CLIMB_SOURCES`, so a stored label
  names no job.
- **The credit is declared once, by the worker.** `credit` in
  `topo/sharpen.py` completes the line of the area's region and writes it
  into the job's result (updated 2026-11-15), and the API passes it
  on. Every result read from an area also carries the heights credit of
  the region the area was filled from (`demCredits`; the NSW 5 m credit in
  NSW), because the area's edge tiles hold that region's heights (updated
  2026-11-15).
- **Update 2026-10-24: a file made from an area can leave that circle.** An
  export of an area (GeoTIFF, GeoPackage, MBTiles) or a GeoPDF made by
  someone who may read a sharpened area carries the area's terrain. Which
  areas is decided by `visibleSharpenedAreas`: for an export when it is
  submitted (`areasInBox` in `api/src/routes/topoExports.ts`, which names
  them in `sourceJobIds`; `topo/area_export.py` reads only those), for a
  GeoPDF when its render starts. The file is its maker's. It downloads, and a
  GeoPDF can be shared in Logjam like any other, so the area reaches whoever
  the maker hands it on to. The maintainer accepted this on 2026-10-24: a
  sharpened area is terrain, not a place anyone needs hidden. What still
  holds the decision up is that Logjam itself serves an area's archive, and
  draws it on a map, only for its owner and the users it is shared with
  directly. Guards: `api/src/routes/topoExports.unit.test.ts` (only the
  caller's readable areas in the box) and
  `api/src/__tests__/sharpenedAreas.test.ts` (what the overlays route serves).
  Everything else above stands.
- **Update 2026-10-29: a GeoPDF is made in the browser and is not shared.**
  [0043](0043-geopdfs-render-in-the-browser.md) moved the render to Logjam
  Web, which draws the areas `GET /topo-jobs/completed-overlays` returns to
  the signed-in user, so the set it can draw is the set that route serves.
  No job is stored, so a GeoPDF cannot be shared in Logjam; the file is its
  maker's alone and reaches anyone else only if the maker hands it on. The
  server render's guard went with it; `sharpenedAreas.test.ts` holds the
  route. Everything else above stands.
- **Update 2026-11-14: a map routes an area only inside the region that holds
  it.** Both clients draw the region the map shows
  ([0051](0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md)),
  so each client routes only the areas whose survey box shares ground with
  that region's border (`areasInRegion`, the test the area-export check
  uses): Logjam Web's `terrainTile` hands them to `terrainTileArchive`, and
  Logjam GPS's `resolveTerrain` cuts its rectangles from them. An area
  centred just outside the border is still routed inside it. A region with none reads its own archives directly. The height
  sampler (`demSourcesFor`, the API) still reads every area, so the router and
  the sampler differ on which areas count, by design. Guards:
  `shared/src/regions.test.ts` ("areasInRegion") and
  `frontend/src/components/map/terrainRouter.test.ts` ("routes an area only
  inside the region that holds it"). Everything else above stands.
- **Update 2026-11-15: an area belongs to the region that holds its centre,
  and is filled and credited by it.** The worker takes the region from the
  centre of the survey's box (`upload_region` in `topo/sharpen.py`). That
  region's heights and slope are the fill; its `sharpen.credit`
  (`shared/src/regions.ts`, which the worker reads through
  `topo/regions.json`) is the line `credit` completes with the extraction
  month; and ground in a region that takes no uploads, or in none, is refused
  with a sentence for the owner. `demCredits` pairs an area with that same
  region (`regionOfArea`), not with the first region its box touches, which
  stays the routing test (the update above). The worker still writes the
  credit into the result once and every client shows what is stored. Guards:
  `topo/tests/test_sharpen.py` (`TestRegion`), `topo/tests/test_regions.py`
  (`TestRegionOfArea`, `TestSharpenEntry`) and `shared/src/demSources.test.ts`
  ("credits a sharpened area with the region that filled it"). Everything
  else above stands.
- **Update 2026-11-15: outside every area, a region's own archive answers to
  its own deepest zoom.** Routing starts at z15 whatever the region, but
  where no area holds a tile the region's archive answers it down to the
  `maxzoom` of its entry (`terrainTileArchive`'s `statewideMax`), and the
  tile is absent only past that. New South Wales's archives stop at z15, so
  nothing changes there; a region whose archives hold z17 is read at z17 by
  the map, by 3D terrain and by a GeoPDF (updated 2026-11-16: and by an area
  export, under the last Update). An area's own zmax still ends its
  tiles. Guards: `shared/src/sharpen.test.ts` ("reads statewide to the
  region's own deepest zoom outside an area") and
  `frontend/src/components/map/terrainRouter.test.ts` ("reads the region's
  archive to its own top zoom beside an area"). Everything else above stands.
- **Update 2026-11-16: an area export reads a deeper region at a cell its box
  can afford.** An area export (`topo/area_export.py`) is one more reader past
  z15. A GeoTIFF or GeoPackage reads the region's heights and slope at the
  region's own top zoom, warped to 2 m (z16) or 1 m (z17), only while the box
  has no more cells than a 100 km box (the API's longest side) has at 5 m, and
  falls back a zoom, to z15 and 5 m at last, when it would have more
  (`export_zoom`): a 100 km box at 1 m is 25 times the file the export task is
  sized for (its 100 km, 5 m figures are in `AREA_EXPORT_MAX_SIDE_KM`'s
  comment). An MBTiles reads its mosaics no deeper than its own last zoom,
  z16. A region whose archives end at z15 is read at z15 and 5 m for every
  box, as before. Guards: `topo/tests/test_area_export.py` (`ExportZoom`,
  `TileArchive`, `NswExportUnchanged`, `RegionExportFiles`). Everything else
  above stands.
- **Update 2026-12-31: a newer public LiDAR block ranks above an area.** Public
  blocks ([0028](0028-a-height-comes-from-the-finest-dem-source-that-has-it.md))
  cover the published 1 and 2 m surveys, and are routed and sampled as areas are.
  An area stays above them unless its own capture month is known and every block
  it meets is known to have been captured later; then it ranks under them, even
  where it is the finer, because an account's area comes from the same published
  surveys and the newer one shows the ground as it is (`withLidarBlocks` in
  `shared/src/lidarBlocks.ts`). It is decided for the whole area: a rule for each
  pair could rank three archives in a circle. Who may read an area is unchanged,
  and a block is public. Guard: `shared/src/lidarBlocks.test.ts`
  ("withLidarBlocks"). Everything else above stands.
- **Update 2026-12-31: an area export reads the public LiDAR blocks too.** So
  where blocks lie, a region whose archives end at z15 is no longer read at 5 m
  for every box, as the 2026-11-16 update above has it: the same cell cap
  (`export_zoom`) picks 1 m or 2 m for a smaller box, and an MBTiles reads
  blocks, and ends, at z17 where it picks 1 m, not at z16. The API ranks blocks among
  the areas with `withLidarBlocks` when the export is asked for, and stores them
  as one `lidar` marker in `sourceJobIds`, so the row names no tile; the worker
  reads the block index itself, and makes the file at 5 m without one. Guard:
  `topo/tests/test_area_export.py` (`LidarBlocksInAnExport`). Everything else
  above stands.

Guards:
- `shared/src/sharpen.test.ts`: the precedence, the routing at each edge of
  a range and past zmax, the sampler taking the finer area, the credit, and
  the `lidar` climb.
- `api/src/services/sharpenedAreas.unit.test.ts`: a key outside the job's own
  outputs is refused.
- `api/src/__tests__/sharpenedAreas.test.ts`: owner, sharee, stranger and
  revoked share, end to end.
- `api/src/services/elevation.unit.test.ts`: an area read from S3 by range.
- `topo/tests/test_sharpen.py`:
  - `TestTileRange`: the range widened to whole z14 tiles;
  - `TestPyramid.test_every_zoom_from_zmax_to_z15_at_the_blocks_tiles`;
  - `TestBlockGrids`: the survey first, then the 5 m fill;
  - `TestCredit`.
- `topo/tests/e2e/check.py`: the job's result carries the survey's credit.
- **Update 2026-12-31: Logjam Web's 3D terrain fills the holes in an area's
  tile.** While the world declares no heights, a z15 tile with a missing height
  is filled from the public tiles, and a deeper one is absent, so its filled
  parent is drawn
  ([0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md),
  Update 2026-12-31). A tile with no hole, every 2D layer and Logjam GPS still
  read one archive. Guard: `frontend/src/components/map/terrainBlend.test.ts`
  ("fills a hole in the area's tile, and leaves a deeper one to its parent").
  Everything else above stands.

## Consequences

- **Positive:**
  - No halo, no doubled alpha, and a hillshade whose border fill reads real
    heights on both sides of an area's edge.
  - One sampler, so heights, slope at a point and climbs read an area for
    everyone who can see it, in the same way.
- **Negative:**
  - **Overlapping areas.** Inside the losing area's footprint, within the
    winning area's tiles, the winner's 5 m fill shows rather than the loser's
    survey.
  - **Stale fill.** A statewide rebuild leaves the old 5 m data, and its
    credit month, in each area's edge tiles until the area is sharpened
    again (accepted by the maintainer, 2026-10-24).
  - **Repeated bytes.** Each archive repeats statewide data in its edge
    tiles.
  - **Revoking.** A presigned URL keeps working until it expires, 24 h at
    most after the share ends. A sharee who saved the area offline keeps its
    clips on the phone: Logjam GPS draws and samples them until a list
    loaded online drops the area, and the files stay until the saved area is
    deleted (updated 2026-10-24).
  - **Old builds.** A Logjam GPS build older than this stores the climb of
    a profile read wholly inside areas as `terrarium`. Logjam Web relabels
    the account's copy as `lidar` when the track is opened. Logjam GPS
    relabels its row when the track's stats open with the line not fully
    covered by saved terrain, or for every track once its upgrade key covers
    areas (0028's update of 2026-10-23).
- **Neutral (updated 2026-10-24):** each client routes per tile, and reads an
  area's archive straight from its presigned URL, so no tile index reaches
  Logjam's servers. Logjam Web does it in the browser with a MapLibre
  protocol, for its 3D terrain as well as the Terrain group
  (`frontend/src/components/map/terrainSource.ts`). MapLibre Native has no custom protocol, so Logjam GPS cuts the map
  into rectangles that each read one archive: the statewide layer stops where
  routing starts, and each rectangle is a source kept to its tiles by the
  bounds in a TileJSON the phone writes (`mobile/src/map/terrainRoutes.ts`).
  This replaces a routing API route, whose tile traffic the API's per-IP
  request limit at the CDN would have blocked (maintainer, 2026-10-24).

## Alternatives considered

- **Draw the area over the statewide layers.** What a client would do with
  any overlay. Rejected: it draws the halo and doubles the alpha.
- **Blank the statewide tiles under a separate area layer.** Works for
  slope. Rejected because the hillshade shades a false cliff along every
  blank tile's edge.
- **Composite per pixel in each client.** Handles overlapping areas best.
  Rejected because the phone would have to encode PNG to save an area, and
  every client would need the same compositor.
- **One composite archive on the server.** Rejected for the reason 0028
  gives: an area is private to the users who may see it.
- **Keep a ground-only raster per job, so the fill can be rebuilt without
  the ZIP.** About 1.5 bytes a pixel more per job. Rejected by the maintainer
  (2026-10-24): a statewide sharpening is likely to come before any 5 m
  rebuild.
- **A climb id per job.** It would name the job in every track's stored
  label, and a phone could not rank an id it has never seen.
- **The survey credit as a constant in `shared/`.** It would need a parity
  test against the worker's copy, and the extraction month differs for each
  area. The wording is now a region's declaration in `shared/`, which the
  worker reads instead of copying; the month is still the worker's to add
  (updated 2026-11-15, the update above).
- **Refuse to share a GeoPDF onward in Logjam once it drew a shared area.**
  It would keep a sharee's print inside Logjam's circle, at the cost of a
  column on `geo_pdf_jobs` the worker writes and a refusal on the GeoPDF's
  share. Rejected by the maintainer (2026-10-24, the update above): the
  terrain is not secret, and a downloaded file leaves Logjam anyway. Moot
  since 2026-10-29: GeoPDFs are not shared.
