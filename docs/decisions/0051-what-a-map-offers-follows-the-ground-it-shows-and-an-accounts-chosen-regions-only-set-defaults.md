# 0051. What a map offers follows the ground it shows; an account's chosen regions only set defaults

- **Date:** 2026-11-14
- **Status:** Accepted
- **Supersedes:** —

## Context

`shared/src/regions.ts` declares NSW as a region and was written for a second:
its header said "Choosing regions controls what Logjam offers (the basemaps a
gallery lists, the canyon-list import, the layer switches)". #847 declared NSW
as a region; #849 built the choice: `offeredBasemaps(regionIds)` in
`shared/src/geoPdfBaseLayers.ts` lists the basemaps of the regions an account
chose (`uiPreferences.regions`), and the region step and Settings section
offer the choice once there is more than one region. #850 added the
canyon-list offers for each chosen region.

Gating by the choice breaks for a traveller. Someone who chose NSW and pans to
New Zealand sees no New Zealand basemap and no New Zealand terrain layers,
though Logjam holds them, and has to leave the map to find a setting that
makes what is in front of them appear. Heights, gauges and the area-export
check already follow coverage and never took the choice
([0028](0028-a-height-comes-from-the-finest-dem-source-that-has-it.md)).

The maintainer chose the map on 2026-11-14.

## Decision

**A layer, basemap or grid is offered where its data covers what the map
shows. The regions an account chose only set defaults: where a map first
opens, the first-run basemap and the canyon-list offers. They never decide
what is offered at a location.**
(updated 2026-11-15: the Updates below add the other places the home region is
read, none of them a location.)

- **The map asks one question.** `regionInView(view)` in
  `shared/src/regions.ts` returns the region holding the view's centre, else
  the first touching the view, else `WORLD` when it declares anything, else
  null. A layer switch reads `layerIn(regionInView(view), key) === null` as
  "not available here". `regionAt` answers for a point. (updated 2026-11-15:
  the basemap gallery also asks `regionsTouching`; see the second Update
  below.)
- **A box that is saved, printed or exported** uses every region in
  `regionsTouching(box)`, not one, except a printed sheet's Terrain layers,
  which come from the one region at the sheet's centre, else the first region
  the sheet touches (updated 2026-11-15;
  see the Update below), and an area export's rasters, which come from the
  one region `areaExportRegion` picks (updated 2026-11-16: see the last
  Update).
- **A region has several rings** (`Region.borders`): one for each island, so
  a strait or a gap between rings is outside the region.
- **The declaration's shape.** A region's border is a list of rings; the
  worldwide entry `WORLD` sits outside `REGIONS`; and a map draws one region
  at a time (updated 2026-11-30: except the hillshade, slope and 3D heights,
  drawn tile by tile; see the 2026-11-30 Update) (updated 2026-12-31: and the
  world's contours, drawn beside a region's where the world declares them;
  see the last 2026-12-31 Update).
- **Update 2026-11-15: a printed sheet's Terrain comes from one region.** A
  GeoPDF takes its hillshade, slope, contours and Land from the one region
  `regionInView` picks for the sheet's box (`sheetTerrain` in
  `frontend/src/geoPdf/sheetTerrain.ts`), the way a map does, not from every
  region in `regionsTouching(box)` (updated 2026-12-31: where the world
  declares contours, a sheet also takes the world's past the region's claim;
  see the last 2026-12-31 Update). A sheet straddling two regions prints the
  far side from the wrong archives, or none. It is held to one region
  because the renderer plans each strip's tiles, credits and Land legend
  from a single archive per layer, and no planned region is adjacent to
  another. A saved box still uses every region touching it (updated
  2026-11-16: an exported box does not; see the last Update). Guard:
  `frontend/src/geoPdf/sheetTerrain.test.ts` ("takes all its Terrain from
  the one region at its centre, though another touches the sheet"). Everything
  else above stands.
- **Update 2026-11-15: the basemap gallery lists every region the view
  touches.** `offeredBasemaps` (`shared/src/geoPdfBaseLayers.ts`) lists the
  worldwide basemaps and those of every region in `regionsTouching(view)`, not
  of the one `regionInView` names. A basemap is offered where its data covers
  what the map shows, so a view across a border offers both sides'; the one
  region still decides the default shown for a pick that is not offered
  (`basemapHere`). Guard: `shared/src/regions.test.ts` ("offeredBasemaps" block,
  "lists every region the view touches, in the catalogue's order"). Everything
  else above stands.
- **Update 2026-11-15: the chosen regions also decide which offline
  place-name copies Logjam GPS keeps.** A phone keeps a place registry for
  each region the account chose or saved a map over, and no other
  ([0034](0034-location-search-reads-a-public-osm-place-registry.md) holds the
  rule). That is one more default the choice sets: what a search offers at a
  location still follows the map's view, online and on the phone
  (`placeRegistryIn`), and the chosen regions never decide it. Guard:
  `mobile/src/offline/placeRegistry.test.ts` ("lets a copy lapse once its
  region is neither chosen nor saved over"). Everything else above stands.
- **Update 2026-11-16: the vector map is offered where the region in view
  declares one.** The vector basemap is each region's own extract
  (`Region.vector`), so `offeredBasemaps` lists it when
  `vectorIn(regionInView(view))` is not null, not when a region
  touching the view lists it (no region lists it in `basemaps`), and falls to
  the world's archive only where no region is in view. The map, a route's
  snapping and a printed sheet read that one region's archive; a saved box
  clips the archive of every region it touches ([0036](0036-the-phone-cuts-its-own-offline-clips.md)).
  Guard: `shared/src/regions.test.ts` ("the vector basemap" block, "is offered
  where the region in view declares an archive of it"). Everything else above
  stands.
- **Update 2026-11-16: a printed sheet's base layers are the gallery's.** Make
  a map lists the basemaps `offeredBasemaps` gives for the sheet's box (the
  point the form opens over until the area is set) whose provider's terms allow
  a print, and prints from the pick where the sheet's ground offers it, else
  from the default `basemapHere` names for that ground. A SIX map is no longer
  listed for a sheet outside New South Wales, where it has no tiles. Guards:
  `frontend/src/components/dialogs/geoPdfBaseLayer.test.ts` ("lists no SIX map
  outside New South Wales, and the same set inside") and
  `frontend/e2e/makeamap-region.spec.ts`. Everything else above stands.
- **Guard.** `shared/src/regions.test.ts` holds the resolvers against
  `SIM_REGIONS` (`shared/src/simRegions.ts`); `shared/src/regionNeutral.test.ts`
  fails on a source file other than `regions.ts` and `simRegions.ts` that names
  NSW's region, fire or coverage constants or a simulated region (updated
  2026-11-16). (updated 2026-11-14) The basemap gallery reads the view:
  `offeredBasemaps` and `basemapHere` take a box, so a call that passes the
  chosen region ids does not compile (the typecheck covers the tests), and
  `regions.test.ts` ("offeredBasemaps") holds what each view lists.
- **Update 2026-11-14: the chosen regions also set the first-run units.** An
  account that never chose its units reads those of its home region, the first
  of its chosen regions in `REGIONS` order (`unitsOf`,
  `shared/src/units.ts`); its own choice in Settings, offered only once a
  region uses feet (`offersUnitsChoice`), replaces them while that choice is
  offered. What a map offers at
  a place still never reads the choice. Guard: `shared/src/units.test.ts`
  ("unitsOf", "offersUnitsChoice"). Everything else above stands.
- **Update 2026-11-15: the account's home region also decides which grade
  attributes the lists with no map position name.** Settings, Place attributes;
  the Canyon type's built-in rows; Logjam GPS's attributes step and editor; and the
  import dialog's column targets list the grade fields of the system of the home
  region's `canyonGrades` (`listedAttributeDefs`, `shared/src/canyonGrade.ts`), plus,
  in the import dialog only, any grade field a place of the user holds a value on.
  The ACA four are not listed over NSW. This does not break "never decide what is
  offered at a location": these lists have no location, they are not drawn over a
  place, and a place's own form and the filter sheet still follow the ground
  ([0053](0053-a-lettered-grade-is-stored-as-its-rank.md) holds the rule). Guard:
  `shared/src/canyonGrade.test.ts` ("the definitions an attribute list shows").
  Everything else above stands.
- **Update 2026-11-16: Sharpen an area is offered where the region sharpens.**
  The Tools tray's tool, the Sharpened areas view's button, a place's
  "Sharpen an area here" and the dialog read `Region.sharpen` through
  `sharpenOfferFor` (`shared/src/sharpen.ts`) (updated 2026-11-16: the dialog
  a link to an existing job opens is the exception; see the next Update). Where it is `off` they read "Not
  available here" with the region's reason; where it is `upload` the dialog
  names the region's portal. An action about a box (a place's verb, an area
  already drawn) asks the region holding the box's centre, which is how the
  worker picks the region that fills the area, and a box in no region is `off`
  with "no LiDAR", as the worker refuses it. A map's own entry points (no box)
  ask the region in view; over ground no region declares, that is "no LiDAR"
  too, so with one region in prod the entries read "Not available here" when
  the map is wholly outside New South Wales, where they used to open a dialog
  whose job was refused. A map not yet placed starts from the stored or
  default camera's region, so a New South Wales user never sees the off state
  flash. Guard: `shared/src/sharpen.test.ts` ("sharpenOffer",
  "sharpenOfferFor"), `frontend/src/components/map/viewRegion.test.ts`
  ("startingView") and `frontend/e2e/sharpen-region.spec.ts`. Everything else above stands.
- **Update 2026-11-16: a link to an existing job is judged by the job.** The
  `?topoJob=<id>` link in the completion and failure emails opens the sharpen
  dialog (updated 2026-11-29: only the failure email's does; see the last
  Update) through `sharpenOfferForJob` (`shared/src/sharpen.ts`), not
  `sharpenOfferFor`: the job exists, so sharpening was offered where it ran,
  whatever ground the map shows, and "Not available here" belongs to starting a
  new sharpen. It is the job's own offer when the footprint's centre is in a
  region that takes an upload. A job with no footprint (a failed job writes
  none), or a footprint centred in a region with no sharpening or in none,
  reads as the first upload region's, and is off only where no region takes an
  upload: the fetched job carries no requested area to judge by. The offer
  is dropped when the dialog closes and when the user goes off to draw an
  area, so a later open is judged by the map or the drawn box. Guards:
  `shared/src/sharpen.test.ts` ("sharpenOfferForJob") and
  `frontend/e2e/sharpen-region.spec.ts` ("a failure link, whose job has no
  footprint, opens the dialog over ground the map's region cannot sharpen", "a
  link's job does not decide the dialog once the user goes off to draw an
  area"). Everything else above stands.
- **Update 2026-11-16: an area export's rasters come from one region.** An
  area export (GeoTIFF, GeoPackage, MBTiles) reads its heights, slope and
  contours from the one region `areaExportRegion` (`shared/src/areaExport.ts`)
  and `export_region` (`topo/regions.py`) pick: the region with heights, slope
  and contours holding the box's centre, else the first such region touching
  it, in `REGIONS` order. An export is one grid and one archive for each
  layer, so ground of the box outside that region is left empty, and a box no
  such region touches is refused up front. A saved box still uses every region
  touching it. Guards: `shared/src/areaExport.test.ts` ("is the region the
  worker reads the archives from") and `topo/tests/test_regions.py`
  (`TestExportRegion`), both reading `shared/src/__fixtures__/export-region.json`.
  Everything else above stands.
- **Update 2026-11-29: a completion link opens Sharpened areas.** The
  `?topoJob=<id>` link in the completion email opens Layers on Sharpened
  areas, where the finished area is listed, whatever the map shows; the
  failure email's link keeps opening the sharpen dialog, because a failed job
  is not in that list, and is judged by the job as the Update above says. The
  page chooses by the fetched job's status (`frontend/src/components/App.tsx`),
  and the emails' addresses are unchanged. Guard:
  `frontend/e2e/sharpen-region.spec.ts` ("a completion link opens Sharpened
  areas, whatever ground the map shows"). Everything else above stands.
- **Update 2026-11-30: the hillshade, slope and 3D heights are drawn tile by
  tile, each from the finest archive that holds it.** Where the world declares
  one of these layers, `terrainTileSource` (`shared/src/terrainTiers.ts`)
  answers every tile of the region in view: the first sharpened area that holds
  it, else the region's archive where the tile is the region's claim (a box
  round each border ring, cut to the archive's coverage: `regionClaim`; updated
  2026-11-30: whole tiles of the world's deepest zoom along each ring, in the
  next Update), else
  the world's, so the world tier stays drawn round a region's ground and no
  pixel is shaded twice. From z15 a tile is the claim's where it meets it;
  shallower than z15 it was the claim's only where it lay wholly inside one
  box, because the region's archive held heights a little past its box and no
  more, so a coarse tile it only partly covered was mostly blank and the
  world's was read (updated 2026-11-30: the archive now holds such a tile whole,
  filled from the world, so a tile of any zoom is the claim's where it meets
  it, as the next Update says). A
  region showed from the zoom where whole tiles fit inside it (updated
  2026-11-30: from its first zoom). A tile deeper
  than the world's deepest zoom is the claim's exactly when its ancestor at
  that zoom is, because the world's tile cannot be cut finer (updated
  2026-11-30: a claim of whole world tiles splits none, so `claimMeets` takes
  no `judgedAt`). Logjam Web asks
  it in its terrain router; Logjam GPS cuts its sources along the same claim
  (`mobile/src/map/terrainRoutes.ts`). Prod's world declares no heights, so
  over New South Wales every source and request is what it was, but for Logjam
  Web's 3D terrain, which the public tiles fill past the border (updated
  2026-12-31; [0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md)). The tile fill
  covers the one region in view over the world tier: a second region in the
  same view draws from the world until the centre moves into it. The contours,
  Land, Fire history, Coverage and the vector basemap still come from the one
  region in view, and what a switch offers is still `regionInView`'s (updated
  2026-12-31: where the world declares contours they are drawn past the
  region's claim too; see the last Update). (Updated
  2026-11-30: along a region's border a strip up to one z15 tile wide stayed
  blank where the region's tile held no heights beyond its edge, and on Logjam
  GPS, where the world stops below z15, up to one world tile round a region at
  z15 and deeper. The next Update ends both: the region's archives hold the
  world's heights out to whole world tiles, and the pixel fill this paragraph
  named as the upgrade is built at build time.)
  Guards:
  `shared/src/terrainTiers.test.ts` ("terrainTileSource": "reads a hillshade
  tile inside the region from the region and one outside from the world";
  "claimMeets": "holds a tile of a shallower zoom where it meets a range"),
  `frontend/src/components/map/terrainRouter.test.ts` ("the world tier under a
  region") and `mobile/src/map/sourceResolver.test.ts` ("puts the world tier
  round a region", "leaves no ground between the region's z15 source and the
  world's top tiles"). Everything else above stands.
- **Update 2026-11-30: a region's heights and slope archives hold the world's
  heights out to whole world tiles, and the claim is those tiles.** Where the
  world declares heights, `topo/margin_fill.py` writes each region's heights and
  slope archives (updated 2026-12-31: the slope only where the world declares
  slope; see the first 2026-12-31 Update) with every pixel the region has no height for set to the
  world's height there, for every tile the claim meets, and `regionClaim` makes
  the claim whole tiles of the world's deepest zoom along each border ring, in at
  most four rectangles. The claim then names exactly the tiles the region's
  archive holds, on both clients, so a tile of any zoom is the region's wherever
  it meets the claim, the world's coarser tile is left out only where the claim
  is, and no strip is blank and no tile shaded twice. What the region's data is stays the borders':
  the offer, `regionInView`, the export region, the sharpen region, the
  contours (not filled; updated 2026-12-31: filled where the world declares
  contours, see the last Update) and the licence list read borders or the declaration,
  never the archive's coverage, and every reader that shows an archive's pixels
  credits the world's heights beside the region's. The rule, its guards and its
  alternatives are
  [0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md).
  Everything else above stands.
- **Update 2026-12-31: the world tier's heights and hillshade are the public
  Terrarium tiles, and it has no slope.** The world entry declares them with a
  null `archivePath` and Terrarium's `urlTemplate`, heights under the source id
  `terrarium`, the hillshade to z13 (updated 2027-01-01, below) (`TERRARIUM_TERRAIN`,
  `shared/src/terrarium.ts`), and `SIM_WORLD` is that shape. Logjam hosts no
  archive of either ([0054](0054-a-new-regions-heights-are-a-mapterhorn-extract-transcoded-to-adr-0030-tiles.md)
  says why). Both clients read the tiles straight from AWS; a tile that fails is
  one tile missing, drawn from its parent, never the region's layer gone. An
  area saved outside a region keeps the tiles from z8 to z13, one set for the
  hillshade and the height readings. Offline, Logjam GPS shades the ground
  outside a region's claim from that set and the region's inside it
  (`mobile/src/map/sourceResolver.test.ts`, "shades the saved ground outside a
  region's claim offline, the region's inside"; updated 2026-12-31). The world
  declares no slope, so no
  region's slope archive is filled past its data: an archive is declared filled
  (`margin`) only where the world declares that layer. Prod's world still
  declares nothing, and the privacy page does not yet say what turning the tier
  on sends to AWS. Guards: `shared/src/terrarium.test.ts` (the shape, and the
  privacy page once prod declares it), `shared/src/regions.test.ts` ("declares
  a region's archives filled exactly where its world declares that
  layer"), `frontend/src/components/map/terrainRouter.test.ts` and
  `shared/src/mapRegionEstimate.test.ts` ("saves the Terrarium tiles from the
  shallow zooms outside a region"). Everything else above stands.
- **Update 2026-12-31: where the world declares contours, they are drawn past
  a region's claim, from a source of their own.** The world entry's contours
  are one archive Logjam hosts, at zoom 12 alone (`WORLD_CONTOURS`,
  `shared/src/terrarium.ts`), drawn larger past it. A contour tile that meets
  the region's claim, made of whole tiles of that zoom (`contourClaim`,
  `shared/src/terrainTiers.ts`), is the region's, and any other the world's:
  the hillshade's rule. The two are two map sources, each empty or bounded
  where the other draws, not one routed source, because a layer is styled by
  one `contourSpec` and a region in feet sits beside a metric world. Logjam Web
  answers each side in its terrain router, Logjam GPS bounds each source's
  TileJSON, and a print reads each at its own zoom. A second region in the same
  view draws the world's lines until the centre moves into it, as with the
  hillshade. A sharpened area's or LiDAR block's lines are cut at the claim
  too. A save cuts the world's contours as well as each region's, and a
  region's filled archives wherever its box meets their claim, since a map
  with that region in view does not draw the world there. With no
  region in view the world's are the layer, so the Contours switch is offered
  there; prod's world declares none, and nothing changes there. Guards:
  `shared/src/terrainTiers.test.ts` ("contourClaim"),
  `frontend/src/components/map/terrainRouter.test.ts` ("contours beside a
  region's"), `mobile/src/map/sourceResolver.test.ts` ("the world's contours
  beside a region's") and `frontend/src/geoPdf/terrain.test.ts`
  ("contourPlans"), `mobile/src/map/terrainRoutes.test.ts` ("routes no
  contours of an area past the claim") and
  `shared/src/mapRegionEstimate.test.ts` ("cuts a region's filled archives
  wherever a box meets its claim"). A region's contours are declared filled (`margin`)
  exactly where the world declares contours, and every client then credits the
  world's heights on them (`worldFillCredit`; guard: `shared/src/regions.test.ts`,
  "declares a region's archives filled exactly where its world declares that
  layer"). Everything else above stands.
- **Update 2027-01-01: online, both clients draw the world's hillshade to z14.**
  `onlineMaxzoom` in `shared/src/terrarium.ts`, read through `drawnMaxzoom`; a
  save still keeps z8 to z13, and a region's claim is still cut at z13. MapLibre
  steepens a tile's shading by its zoom below z15, so z13 beside a region's z15
  drew 1.5 times as strong. Not z15: over 30 m data those tiles draw the
  source's scan lines. Guards: `shared/src/terrainTiers.test.ts` ("cuts the
  hillshade claim at the saved zoom, however deep the world is drawn") and
  `mobile/src/map/sourceResolver.test.ts` ("reads the world's public tiles by
  their template, alone and round a region"). Everything else above stands.

## Consequences

- **Positive:** a traveller sees what exists where they are looking, with no
  setting to change first. A new region needs a declaration and archives, and
  no change to how any switch decides.
- **Negative: one region is drawn at a time.** A map keeps one source for each
  Terrain layer, its id carrying the region id, so with two regions side by
  side on screen only the one under the centre draws its Terrain group and
  vector basemap (updated 2026-11-30: its hillshade, slope and 3D heights
  are routed tile by tile, and the world tier fills the ground round it). No
  planned region is adjacent to NSW. The upgrade is a source for each region
  for each layer, which multiplies every map source and layer id by the number
  of regions in both clients.
- **Negative:** with one region in prod, a layer switch outside NSW reads "Not
  available here" where it used to turn on and draw nothing.
- **Neutral:** the region step and Settings section stay, and what they set
  is a default (updated 2026-11-15: and the grade attributes the lists with no map
  position name, the last Update). Home with several chosen regions is the first in `REGIONS`
  order, as `defaultBasemapFor` already does.

## Alternatives considered

- **Offers gated by the chosen regions** (#849, #850). The obvious reading of
  "choosing regions" and what the code did. Rejected: the traveller case
  above, and an account must change a setting to see data Logjam already
  holds for the place on screen. It keeps one place to look for what an account
  can see, which the map-first rule gives up: what is offered now depends on
  where the camera is.
- **Judging a job's link by the map, like every other entry point** (the
  sharpen rule above, without the link's exception). A user whose camera sits
  outside every upload region, following the link in an email about a job they
  made, would read "Not available here" for a job that exists. Rejected: the
  off state is about starting a new sharpen, and the email's link is about an
  existing job.
- **Opening the sharpen dialog from a completion link** (the Update of
  2026-11-16, for both emails). Rejected: the dialog starts a new sharpen, and
  a person following a "your area is ready" email wants the area, which
  Sharpened areas lists with its actions.
- **A source for each region on screen at once.** No gap at a border and no
  ceiling. Rejected for now: it multiplies sources and layer ids in both
  clients for a case no planned region has. Revisit when two regions are
  adjacent.
- **Filling a region tile's no-data pixels from the world's tile** (the tile
  rule in the 2026-11-30 Update, without its strip). No blank strip along a
  border. Rejected for now: Logjam Web would decode both tiles in its protocol
  handler, and Logjam GPS, which has no such hook, would decode PNGs by hand
  (`mobile/src/offline/demPng.ts`), for a strip no one has seen on a real
  border. Revisit when it shows. (Updated 2026-11-30: the fill is built, at
  build time, which needs neither decoder; at draw time it stays
  rejected, but for Logjam Web's 3D terrain while the world declares no heights
  (updated 2026-12-31). See
  [0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md).)
- **Every region touching the printed sheet** (the rule above, without its
  exception). A sheet over two regions would print both sides from their own
  archives. Rejected for now: the planner, the renderer's strips and the
  credit and legend blocks each assume one archive per layer, and no planned
  region is adjacent to another. Revisit when two regions are adjacent.
- **Every region touching an exported box** (the rule above, without the
  export's exception). Mosaic each touching region's archives into one export.
  Rejected for now: more worker code (one mosaic and one grid per region, a
  credit for each) for a case no declared region has, since none share a
  border. Revisit when two regions are adjacent.
- **The basemap gallery listing only the region `regionInView` names** (the
  rule above, without the gallery's exception). Rejected: a view across a
  border would hide the basemap that covers half of what the map shows.
