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

A fill of the region's no-data pixels from the world's tile at draw time was
rejected: Logjam GPS would decode, fill and re-encode PNGs in JavaScript for a
ring of tiles at every zoom. `topo/sharpen.py` already fills a sharpened area's
gaps from the region's heights at build time (`fill`, `block_grids`), with the
slope computed over the area's own ground first, so the seam is not read as a
cliff.

## Decision

- **A region's heights and slope archives are filled at build time.**
  `topo/margin_fill.py` writes, at every zoom the archive has, every tile the
  region's claim meets, where a pixel the region has no height for is the
  world's height there (the world's tile at that zoom, or below the world's
  deepest zoom its deepest tile read bilinearly: a smooth surface, no new
  detail). A tile with no such pixel is copied byte for byte. The slope archive
  keeps the region's own slope, and a pixel it has none for is Horn's slope over
  the world's heights, as `sharpen.block_grids` does for an area. Guards, in
  `topo/tests/test_margin_fill.py`: `TestFillTile`
  (`test_a_height_the_region_has_stands_and_the_rest_is_the_worlds`,
  `test_a_slope_the_region_has_stands_and_the_rest_is_horn_over_the_world`) and
  `TestFillArchive` (`test_the_regions_own_pixels_are_byte_identical`,
  `test_a_margin_pixel_is_the_worlds_height_there`).
- **The claim is grown to whole tiles of the world's deepest zoom.** Each border
  ring's box, cut to the archive's coverage, is grown out to whole tiles of the
  world's deepest zoom, never finer than z15 (`regionClaim`). One declaration
  serves both clients and the build: `shared/src/__fixtures__/margin-claims.json`
  is read by `shared/src/terrainTiers.test.ts` ("holds the boxes
  topo/margin_fill.py writes tiles for (the shared cases)") and by
  `topo/tests/test_margin_fill.py`
  (`TestClaim.test_the_boxes_are_the_ones_the_clients_route_by`).
- **A tile is the region's wherever its archive holds it.** From z15 a tile is
  the region's where it meets the claim, shallower only where it lies wholly
  inside it, and a claim of whole world tiles splits none of them, so on both
  clients the world's coarser tile is left out exactly where the claim is and no
  tile is blank or shaded twice. Guards: `terrainTiers.test.ts` ("reads a
  hillshade tile of the margin from the region at z15 and deeper, whole world
  tiles at a time", and its slope twin), `terrainRouter.test.ts` ("reads the
  margin the region's archive holds from the region, and the ground past it from
  the world"), `sourceResolver.test.ts` ("leaves no ground between the region's
  z15 source and the world's top tiles").
- **Where the world declares no heights nothing is filled.** Prod's world
  declares none, so over New South Wales every archive, source and request is
  what it was. Guards: `terrainTiers.test.ts` ("answers as terrainTileArchive
  does where the world has no archive"), `sourceResolver.test.ts` ("draws NSW's
  archive whole where the world declares nothing").
- **What is the region's follows its borders, never the filled archive.** The
  offer and `regionInView`, the export region (`areaExportRegion`,
  `export_region`), the sharpen region (`regionOfArea`), the contour spec and
  the licence list read the region's borders or declaration, and none reads an
  archive's coverage or its tiles to say where the region's data is. A margin
  pixel is the world's, so every reader that shows an archive's pixels credits
  the world's heights beside the region's (`worldFillCredit`): the elevation
  readout and a sharpened area (`demCredits`), a printed sheet
  (`SheetTerrain.worldCredit`), a saved clip offline, and an export, whose
  credit is the archive's own, which `margin_fill.py` writes with both. Guards:
  `demSources.test.ts` ("credits the world's heights beside a region's, where the
  world declares them"), `sheetTerrain.test.ts` ("names the world's heights where
  the world declares them, and nothing for prod's"), `terrain.test.ts` ("credits
  the world's heights beside the region's for the layers shaded from them"),
  `sourceResolver.test.ts` ("credits the world's heights on a saved clip,
  offline only"), `test_margin_fill.py`
  (`TestFillArchive.test_it_says_it_is_filled_and_credits_both`).
- **A filled archive is never cut from, and contours are not filled.** The slope
  and the contours are cut from the archive as it was built:
  `build_nsw_dem.refuse_filled` stops either on an archive that carries the
  `margin` metadata (a slope cut from filled heights reads a false cliff where
  the two surfaces meet; contours would draw lines over ground the region has no
  data for), held by `test_margin_fill.py`
  (`TestFillArchive.test_a_filled_archive_is_not_cut_from`), and
  `scripts/sim-regions/build.py` cuts them from the raw archive
  (`topo/tests/test_sim_regions_build.py`: `TestMargin`). Contours keep
  following the region's own data and its contour spec.

## Consequences

- **Positive:** no blank along a border and no world tile left out on Logjam GPS,
  with no new hook in either client: the routing already asked the claim, and the
  claim now says what the archive holds. Neither client decodes a tile. The margin
  shows what the world tier would have shown, so the only step in detail is at the
  region's real edge.
- **Negative:** a region's archives are bigger. Each holds the claim, a box per
  border ring grown to world tiles, at every zoom the archive has, with the
  world's heights resampled to the region's deepest zoom: a smooth surface that
  adds bytes and no information. For NSW the claim is nearly the whole of its
  coverage box, which takes in sea and the neighbouring states (an estimate: the
  fill is not run for NSW, and no archive was sized).
- **Negative:** the archives of a region and its world must be published
  together. The clients read the claim as filled the moment the world declares
  heights, so a region declared against a world but not yet refilled draws
  nothing across its margin. `docs/operations/adding-a-region.md` says to declare
  the world's heights and refill every region as one change, and to refill again
  whenever the world's archive changes.
- **Negative:** the credit names the world beside the region wherever it is
  attached to an archive's pixels, including over ground wholly inside the
  region's data, because no reader can tell which pixel is which.
- **Neutral:** a hole in a region's data inside its borders is filled too, and
  reads as the region's, with both credits.

## Alternatives considered

- **Fill a region tile's no-data pixels from the world's tile at draw time.** The
  same result with nothing rebuilt. Rejected: Logjam Web would decode both tiles
  in its protocol handler, and Logjam GPS, which has no per-tile hook, would
  decode PNGs by hand (`mobile/src/offline/demPng.ts`), fill and re-encode them in
  JavaScript, for a ring of tiles at every zoom.
- **Round the world's holes inward** (the world's tile is left out only where the
  claim wholly holds it). Rejected: the world's coarser tile is then drawn under
  the region's z15 tiles over the strip between, two shadings.
- **Leave the blank**, and say a strip along a border can be empty. Rejected: a
  hole round a region reads as a fault, and the world tier already holds a height
  there.
- **Fill the margin from Mapterhorn at the region's own zoom.** More detail round
  a region. Rejected: it makes the margin look as detailed as the region and hides
  where the region's data ends, and the world tier would have shown something
  coarser there. The margin is the world's by design.
- **Grow the claim from the archive's coverage box with no ring boxes.** One box
  round New Zealand's two islands would hold the sea between them.
