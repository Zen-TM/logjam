# 0055. A region's terrain archives are filled with the world's heights out to whole world tiles, and what is the region's follows its borders

- **Date:** 2026-11-30
- **Status:** Accepted
- **Supersedes:** —

## Context

[0051](0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md)
draws the hillshade, slope and 3D heights tile by tile: a sharpened area's
archive, else the region's where the tile is the region's claim, else the
world's (`terrainTileSource` in `shared/src/terrainTiers.ts`). The claim was a
box round each border ring, cut to the archive's coverage, and the region's
archive holds heights a little past its data and no more. Two blanks followed.

- Along a region's border, a strip up to one z15 tile wide stays blank where the
  region's tile holds no heights beyond its edge.
- On Logjam GPS, whose sources have no per-tile hook, a source's bounds cut no
  finer than its tile zoom. Where the world's archive stops below z15 (the
  simulated world's stops at z13), the world's source leaves out every world tile
  the claim meets at z15 and deeper, so up to one world tile (about 4.5 km at
  z13) round a region is blank. Logjam Web draws the world's coarser tile there.

`topo/sharpen.py` already fills a sharpened area's gaps from the region's heights
at build time (`fill`, `block_grids`), with the slope computed over the area's
own ground first, so the seam is not read as a cliff.

## Decision

- **A region's heights and slope archives are filled at build time.**
  `topo/margin_fill.py` writes, at every zoom the archive has, every tile the
  region's claim meets, where a pixel the region has no height for is the
  world's height there (the world's tile at that zoom, or below the world's
  deepest zoom its deepest tile read bilinearly (updated 2027-01-01, below): a smooth
  surface, no new detail), in a heights archive eased into the region's near its data (updated
  2026-12-31, below). A tile with no such pixel is copied byte for byte, and so is every
  tile of the archive outside the claim. The slope archive keeps the region's
  own slope, and a pixel it has none for is, where the world declares slope
  (updated 2026-12-31), Horn's slope over the world's
  heights, as `sharpen.block_grids` does for an area. Guards, in
  `topo/tests/test_margin_fill.py`: `TestFillTile`
  (`test_a_height_the_region_has_stands_and_the_rest_is_the_worlds`,
  `test_a_slope_the_region_has_stands_and_the_rest_is_horn_over_the_world`) and
  `TestFillArchive` (`test_the_regions_own_pixels_are_byte_identical`,
  `test_a_margin_pixel_is_the_worlds_height_there`,
  `test_a_tile_of_the_regions_past_the_claim_is_kept_as_it_is`).
- **The claim is whole tiles of the world's deepest zoom along the borders.**
  For each border ring, cut to the archive's coverage, `regionClaim` takes the
  tiles of the world's deepest zoom (never finer than z15) the ring meets, and
  cuts the rows of them into at most `CLAIM_STRIPS` (four) rectangles, the cut
  that holds the fewest tiles. The rectangles, not the tiles one by one, are
  what a map source is cut to: on Logjam GPS every disjoint rectangle is a source
  at each zoom. One declaration serves both clients and the build:
  `shared/src/__fixtures__/margin-claims.json` is read by
  `shared/src/terrainTiers.test.ts` ("holds the rectangles
  topo/margin_fill.py writes tiles for (the shared cases)") and by
  `topo/tests/test_margin_fill.py`
  (`TestClaim.test_the_rectangles_are_the_ones_the_clients_route_by`), which hold
  NSW's declared border to the same three zooms; the cap by "cuts a ring into at
  most CLAIM_STRIPS rectangles" and `TestClaim.test_nsws_ring_is_at_most_the_cap_rectangles`,
  the ground by "holds well under the box round the ring, and little over the
  tiles the ring meets".
- **A tile is the region's wherever it meets the claim.** The region's archive
  holds every such tile whole, at every zoom, so on both clients a tile of any
  zoom is the region's where it meets the claim and the world's where it does
  not, and a claim of whole world tiles splits none of them: the world's
  coarser tile is left out exactly where the claim is and no tile is blank or
  shaded twice. Guards: `terrainTiers.test.ts` ("holds a tile of a shallower
  zoom where it meets a range", "reads a hillshade tile of the margin from the
  region at z15 and deeper, whole world tiles at a time" and its slope twin),
  `terrainRouter.test.ts` ("reads the margin the region's archive holds from the
  region, and the ground past it from the world"), `sourceResolver.test.ts`
  ("leaves no ground between the region's z15 source and the world's top
  tiles", "keeps NSW's hillshade to a bounded number of map sources").
- **Where the world declares no heights nothing is filled.** Prod's world
  declares none, so nothing is filled and every archive of New South Wales is
  what it was, and so is every tile source but Logjam Web's 3D terrain (updated
  2026-12-31). A height read past NSW's ring is answered by the
  next source under its own id, which the ring's extent (it holds all of NSW's
  extract) means it already was. Guards: `terrainTiers.test.ts` ("answers as terrainTileArchive
  does where the world has no archive"), `sourceResolver.test.ts` ("draws NSW's
  archive whole where the world declares nothing").
- **What is filled is declared, and the fill refuses what was not declared.** A
  region's heights and slope say `margin: true` (`TerrainArchive.margin`) in the
  same change that declares the world's heights (updated 2026-12-31: the slope
  only where the world declares slope; and contours where the world declares
  contours). `regions.test.ts` ("declares a
  region's archives filled exactly where its world declares that layer")
  fails when one is not, `margin_fill.py` writes an archive only where it is
  (`test_an_archive_not_declared_filled_is_refused`), and exits unless the world's
  archive stops at the zoom the declaration says the clients cut the claim at
  (`test_a_world_that_stops_where_the_declaration_does_not_say_is_refused`).
- **What is the region's follows its borders, never the filled archive.** The
  offer and `regionInView`, the export region (`areaExportRegion`,
  `export_region`), the sharpen region (`regionOfArea`), the contour spec and
  the licence list read the region's borders or declaration, and none reads an
  archive's coverage or its tiles to say where the region's data is. So does
  every reading of a height: a region's own source answers a position only inside
  its borders (`demSourceCovers`), and past them the next source answers under
  its own id, so a climb, a track crossing the border and a point slope are never
  read from the world's heights and named, ranked or levelled as the region's
  survey. Guards: `demSources.test.ts` (the describe "a region's source answers
  inside the region's borders").
- **A margin pixel is the world's, and the credit says so where a pixel can be
  in the file.** Every reader that shows an archive's pixels credits the world's
  heights beside the region's (`worldFillCredit`, for the layer's own archive):
  the hillshade, slope and 3D heights on both clients, online and offline, with
  or without a tier of the world's own (`terrainEntries.test.ts`, `terrainSource.test.ts`,
  `sourceResolver.test.ts` "credits the world's heights on the region's hillshade
  and slope, online and offline"), the elevation readout and a sharpened area
  (`demCredits`), and a printed sheet (`SheetTerrain.worldCredit`;
  `credits.test.ts`, "is never below the block of what really drew, with the
  world's credit beside the region's"). An area export includes the margin at
  world quality, heights, slope and hillshade, and from an archive declared
  filled names both sources in its credit whatever the box, since the export
  cannot tell which pixels were filled. A GeoPackage's contours are cut at the
  region's borders, so they come from the region's own data and, unless the
  region's contours are declared filled (updated 2026-12-31), are credited to
  it alone (`area_export.margin_credit`, `filled_borders`;
  `test_area_export.py` `TestMarginCredit`, `ContoursInTheirUnit`
  `test_contours_stop_at_the_borders_of_a_filled_region`).
- **A filled archive is never cut from or filled again, and is read for
  contours only past the as-built data (updated 2026-12-31, below).**
  The slope and the contours are cut from the archive as it was built, and a
  fill is made from it: `build_nsw_dem.refuse_filled` stops each on an archive
  that carries the `margin` metadata (`TestFillArchive`:
  `test_a_filled_archive_is_not_cut_from`, `test_a_filled_archive_is_not_filled_again`;
  `test_an_archive_with_no_margin_is_cut_from_as_before` holds today's archives
  accepted). The as-built archives are kept, at `regions.as_built_path` in the
  topo bucket, and the fill reruns from them whenever the world's archive changes.
  A sharpened area's heights and slope may be the world's past the region's data,
  but its contour grid is filled from the as-built heights, so no contour is drawn
  over ground the region has no data for
  (`test_sharpen.py` `TestBlockGrids.test_contours_never_follow_the_worlds_heights_past_the_regions_data`,
  `TestContourSource`). A region's own contour lines are not recut and follow
  its own data and contour spec; lines past its data are added beside them
  where its contours are declared filled (updated 2026-12-31, below).
- **Update 2026-12-31: while the world declares no heights, Logjam Web's 3D
  terrain is filled at draw time.** MapLibre has no notion of a missing height,
  so in 3D a no-data pixel is not a blank but a drop to -32768 m, and leaving it
  until a world is declared was worse than the cost. `blendTile` in
  `frontend/src/components/map/terrainBlend.ts` answers a region's 3D tiles: a
  pixel the region has no height for is the public Terrarium tiles' height
  (`TERRARIUM`), plus what the two differ by along the region's edge (updated
  2026-12-31, below), faded out over `BLEND_METRES`. The world stays undeclared, no archive changes, and
  the credit names the public tiles. The hillshade, slope, Logjam GPS and every
  height reading still stop at the region's data. Where the world does declare
  heights this is not used, and the filled archives are what 3D reads. Guards:
  `terrainSource.test.ts` ("carries on past NSW with the public tiles where the
  world declares nothing, as prod's does", "blends no public tiles in where the
  world declares heights") and `terrainBlend.test.ts` ("eases from the region's
  heights to the world's across the band", "hands a tile the region fills back as
  it is, asking nobody else"). Everything else above stands.
- **Update 2026-12-31: a filled heights archive eases the world into the
  region, by the rule 3D draws by.** The two surfaces differ by tens of metres
  in forest, so a bare fill leaves a step at the region's data edge that the
  hillshade and contours show. A filled pixel is the world's height plus an
  offset, what the two differ by along the region's edge, times a smoothstep
  that is 0 `BLEND_METRES` (500 m) away, in metres on each row of pixels, so
  tiles and zooms agree (`blend` in `topo/margin_fill.py`). At the join the
  offset is the nearest region pixel's; from `NEAR_PIXELS` (3) pixels out it is
  the mean of the edge pixels under a tent whose radius is twice the distance
  from the data (to the fade's length). So detail along the edge dies out
  within a few pixels and only the broad difference reaches far: a cliff the two
  surveys place differently is not drawn out from the edge. The same rule draws
  Logjam Web's 3D terrain (`blendHeights`), in place of the nearest pixel's
  offset alone in the update above. It is also 0 by the outer edge
  of the claim, past which a client draws the plain world tile. The region's own
  pixels are still byte for byte. The world may be Terrarium's URL template,
  read to z13 (updated 2027-01-01, below); a tile that cannot be had stops the run rather than leave a hole.
  Slope is filled, unblended, only where the world declares slope. Guards, in
  `topo/tests/test_margin_fill.py`: `TestBlend` (with
  `shared/src/__fixtures__/terrain-blend.json`, which `terrainBlend.test.ts`
  also reads) and `TestTemplateWorld`. Everything else above stands.
- **Update 2026-12-31: a margin's contour strip is cut from the filled heights,
  only where the as-built archive has no height.** A map draws the world's
  contours outside the claim of the world contours' deepest zoom, and the
  region's archive stops at its data, so the ground between would have none.
  Where a region's contours declare `margin`, `fill_contours` cuts lines from
  the filled heights (the world's past the filled claim) at the heights'
  deepest zoom, over that claim, where the as-built heights have none, plus
  `OVERLAP_PX` into where they have, so the lines run into the region's. Those
  lines are merged into the region's contour tiles; the region's own are not
  recut, moved or removed. Nothing at 0 m or below is drawn. This is the one
  case a contour is read from a filled archive: `build_nsw_dem.contours_archive`
  and the slope build still refuse one, the fill refuses a filled contour
  archive or a filled mask, and sharpened areas are unchanged. No region
  declares it yet. Guards: `TestStripHeights`, `TestMergeTiles` and
  `TestMain.test_the_contours_follow_the_heights_they_are_cut_from`;
  `test_area_export.py` `TestMarginCredit` holds the credit. Everything else
  above stands.
- **Update 2027-01-01: past the world's deepest zoom a margin height is read
  through a cubic B-spline, from z14 for Terrarium, not bilinearly from z13.**
  Shading is the heights' slope, and heights joined by straight lines have a
  slope that steps at every world pixel, so the margin drew as a grid beside the
  smooth world tile. z14 is the zoom a map draws beside it
  ([0051](0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md)).
  Within a pixel of ground the world lacks it is still bilinear, and the claim is
  still cut at z13. Guards, in `topo/tests/test_margin_fill.py`:
  `TestWorldWindow` (`test_the_slope_has_no_step_at_the_worlds_pixels`) and
  `TestTemplateWorld` (`test_the_zooms_are_the_ones_the_world_declares`) and
  `TestFillArchive` (`test_the_heights_are_read_deeper_than_the_claim_is_cut`).
  Everything else above stands.

## Consequences

- **Positive:** no blank along a border and no world tile left out on Logjam GPS,
  with no new hook in either client: the routing already asked the claim, and the
  claim now says what the archive holds. Neither client decodes a tile. The margin
  holds the world's heights, so the change in detail begins at the region's real
  edge, where a heights archive eases the two together (updated 2026-12-31)
  (Logjam Web also shows a step in tone at the claim's edge, below).
- **Negative:** (2026-12-31) within 500 m of the region's data a margin height
  is neither surface's, and a hole inside the borders (a lake) is eased and, in
  the contour strip, can be contoured from the world's heights. In the first few
  pixels past the data a cliff placed differently still shows as a short
  step, because the join has to match.
- **Negative:** a region's archives are bigger. Each holds the claim at every
  zoom the archive has, with the world's heights resampled to the region's
  deepest zoom: a smooth surface that adds bytes and no information. The claim
  follows the declared border, which is drawn a little outside the real one, so
  it can take in sea and a neighbour's ground inside the ring. For NSW it is
  0.84 of the box round the ring at four rectangles (0.81 for the tiles the ring
  meets, one by one), and the ring itself reaches out to sea.
- **Negative:** the claim is at most four rectangles per ring, which is what
  keeps a map source count down on Logjam GPS (for NSW's hillshade, 76 sources
  from z8 to z14 where one box gives 35; the bound is held per layer, for the
  slope as for the hillshade, by the same test, "keeps NSW's slope to a bounded
  number of map sources"), and it costs ground the exact tiles would not hold. A
  cap of eight saved 2 % more ground for 43 more sources. Measured on a Galaxy S9
  over NSW, the dev stack with the simulated world on (80 hillshade sources in all,
  76 of them z8 to z14) against NSW alone (one source), two runs each, showed no
  difference beyond run-to-run noise: cold start to the first map frame 19 to 21 s,
  frame interval p50 16.7 ms with 1.2 to 3.4 % of frames over 25 ms (from
  `dumpsys SurfaceFlinger --latency`, as MapLibre draws to a SurfaceView), and
  761 to 795 MB total PSS after the same swipes and pinches. The cap stays at four.
  Measure the same figures again before raising it, or when a world that declares
  slope adds as many sources again for that layer.
- **Negative:** the archives of a region and its world must be published
  together. The clients read the claim as filled the moment the world declares
  heights, so a region declared against a world but not yet refilled draws
  nothing across its margin. `docs/operations/adding-a-region.md` says to declare
  the world's heights and `margin: true` and refill every region as one change,
  and to refill again whenever the world's archive changes; the dev stack's NSW,
  beside the simulated world, is not refilled and shows that blank.
- **Negative:** where the world declares slope (updated 2026-12-31), the
  margin's slope is Horn's over the world's heights at each
  zoom the archive has, which is gentler than the region's own slope at the
  coarse zooms, where the region's slope is a maximum over its pyramid; and a z16
  or z17 tile of the margin is filled from a z14 world (updated 2027-01-01), a smooth surface with no
  detail.
- **Negative:** the credit names the world wherever it is attached to an
  archive's pixels, including over ground wholly inside the region's data,
  because no reader can tell which pixel is which. An area export from a filled
  archive credits both sources whatever its box, for the same reason.
- **Negative:** a region's own source answers only inside the declared ring
  (`demSourceCovers`), so the ring's accuracy decides which source answers: a
  point in the coverage box past the ring reads the next source under its own id,
  even where the region's archive holds real data there.
- **Negative:** every no-data pixel of a claim tile is filled, inside the borders
  too: water bodies, survey holes and sea inside the ring. Those pixels are read,
  ranked and credited as the region's source on the map and in readings, though
  they hold the world's heights. Measured on NSW's published heights at z10, the
  no-data inside the borders is 278 km² of 799,000 km² (0.035 %), the large gaps
  being lakes and estuaries (Lake Victoria, Lake Hume, Myall Lakes, Port
  Stephens, Lake Macquarie, Eucumbene, Mulwala). Filling only past the border
  would leave those as holes in Logjam Web's 3D terrain, so they are filled and
  the mislabelling over them is accepted.
- **Negative:** on Logjam Web, where the world tier meets a region's filled
  tiles, one world tile outside the border, the hillshade steps in tone along a
  straight line, though both sides draw the same world heights. Web draws both
  from one source, and past the world's top zoom outside the claim the tile is
  absent, so MapLibre draws the world's parent tile, and its hillshade steepens a
  tile's shading by that tile's own zoom below z15. Measured at simulated New
  Zealand's west edge, the region's z14 tiles beside the world's z13: 12.9 grey
  levels apart on average, 0.5 with the region's tiles drawn as z13; deeper zooms
  differ more. Logjam GPS gives the world its own source, which MapLibre overzooms,
  so the shading should match there; it was not measured (a faint seam was seen
  on a Galaxy S9 at the same edge). Accepted: the step sits where the resolution
  changes, outside the border. The fixes considered are under Alternatives.
  Since 2027-01-01 the world is drawn to z14, where the public tiles exist, so
  the step beside z15 is that of one zoom, not two.

## Alternatives considered

- **Cut the region's contours again from the filled archive** (2026-12-31). One
  build and no merging of tiles. Rejected: it redraws every line of the region
  from heights that are not its survey's where they meet the fill, and moves
  lines that are published.
- **Draw the world's contours inside the claim too, and let them overlap the
  region's** (2026-12-31). Rejected: two sets of lines over the same ground,
  apart by tens of metres of canopy.
- **Give a filled pixel its nearest region pixel's offset** (2026-12-31, what
  3D first did). The least code, and exact at the join. Rejected: where a cliff
  meets the data's edge the offset jumps along it, and the jump is carried
  straight out for hundreds of metres, a cliff that is not there, with a crease
  at each inside corner of the data.
- **Weight the edge pixels by inverse distance** (2026-12-31). Smoother than a
  tent. Rejected: every filled pixel sums every edge pixel within reach, too
  slow to do as a 3D tile is drawn; a tent is read from running sums at the
  same cost whatever its radius.
- **Fill with the world's heights unblended** (2026-12-31). Rejected: a step
  along the data's edge.

- **Fill a region tile's no-data pixels from the world's tile at draw time.** The
  same result with nothing rebuilt. Rejected: Logjam Web would decode both tiles
  in its protocol handler, and Logjam GPS, which has no per-tile hook, would
  decode PNGs by hand (`mobile/src/offline/demPng.ts`), fill and re-encode them
  in JavaScript, for a ring of tiles at every zoom. Logjam Web's 3D terrain
  alone does it while the world declares no heights (updated 2026-12-31).
- **Fill NSW's archive from the Terrarium tiles for the 3D border alone.**
  Rejected 2026-12-31: a rebuild and republish of the archive every client reads,
  to be done again from the world's own heights once one is declared.
- **Round the world's holes inward** (the world's tile is left out only where the
  claim wholly holds it). Rejected: the world's coarser tile is then drawn under
  the region's z15 tiles over the strip between, two shadings.
- **Fill only past the borders, leaving holes and water inside them.** Exact:
  every pixel the region holds is the region's, so a reading, a rank and a credit
  never name a region for the world's pixel. Rejected: the same lakes and
  estuaries would be empty holes in Logjam Web's 3D terrain.
- **Leave the blank**, and say a strip along a border can be empty. Rejected: a
  hole round a region reads as a fault, and the world tier already holds a height
  there.
- **Fill the margin from Mapterhorn at the region's own zoom.** More detail round
  a region. Rejected: it makes the margin look as detailed as the region and hides
  where the region's data ends, and the world tier would have shown something
  coarser there. The margin is the world's by design.
- **Grow the claim from the archive's coverage box with no ring boxes.** One box
  round New Zealand's two islands would hold the sea between them.
- **One box round each ring.** Simple, and what the claim was. Rejected: for NSW it
  holds 1.2 times the ground of the tiles the ring meets, the neighbouring states
  with it, in an archive that is that much bigger.
- **The tiles the ring meets, row by row.** The least ground. Rejected: on Logjam
  GPS each row is a rectangle and so a source at every zoom: twelve rectangles
  already gave 165 sources for NSW, where four give 80.
- **Compensate the world layers' hillshade paint by zoom** to cancel the tone
  step on Logjam Web. Rejected: MapLibre's shading is not linear in the
  exaggeration, so it would only approximate the step, and it ties the paint to
  a constant inside MapLibre's shader that an upgrade could change.
- **Give the world tiles past its top zoom**, so no parent tile is drawn beside
  the region's. Rejected: synthesising them per tile is the draw-time fill
  rejected above, and each zoom stored adds four times the tiles of the zoom
  above it, about three times the world archive so far, worldwide.
- **Read a region's heights wherever its archive has tiles.** Rejected: the margin
  is the world's 30 m heights, so a climb read there would be stored and ranked as
  the region's survey, and a point slope drawn from them.
