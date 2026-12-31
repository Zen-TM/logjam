# Simulated-region archives

The simulated regions in `shared/src/simRegions.ts` (a made-up New Zealand
whose border is two separate rings, a made-up Utah, and the world tier: the
heights and basemap drawn outside every region, as in
[ADR 0051](../../docs/decisions/0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md))
draw real, published ground, so every place-aware path can be run end to end with
no real second region. This folder builds that ground's archives: heights,
slope, contours, a vector basemap, the OpenStreetMap places inside each box,
and one point cloud. Go here to rebuild them, or to cut the small copies the
tests commit.

`boxes.json` is the one declaration: each region's boxes, the archives it gets
and where they are written, and the credit each height archive carries.
`shared/src/simRegionsBuild.test.ts` holds its paths equal to the ones
`simRegions.ts` declares.

## Build

You need docker and the [`pmtiles`](https://github.com/protomaps/go-pmtiles)
binary (go-pmtiles) on `PATH`, or `PMTILES=/path/to/it`. The builders run in
the topo worker image, which `build.sh` builds from `topo/`.

```bash
scripts/sim-regions/build.sh                          # everything, into scripts/sim-regions/out/
OUT=~/sim-out scripts/sim-regions/build.sh --only simutah --step heights,slope
scripts/sim-regions/build.sh --fixtures               # also cut the committed copies
```

`--only` takes `simnz`, `simutah`, `world`; `--step` takes `heights`, `slope`,
`contours`, `vector`, `places`, `lidar`. A step whose output exists is skipped,
so a run that stopped carries on (an archive is written under a `.part` name
and renamed when whole); `--force` redoes everything, fetches included. Never run it
from CI: the heights come from Mapterhorn's download host, which states no
terms for ranged reads, and the build is the only thing that should make them.

A simulated region's heights are filled past its own data with the
world's heights (`topo/margin_fill.py`, [ADR 0055](../../docs/decisions/0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md)),
so the world is built first whatever `--only` names, and the heights as built
stay in `out/work/<id>-raw/`: the slope and the contours are cut from those, and
the final path holds the filled ones. The world's heights file is only that
fill's input: the clients read the public Terrarium tiles outside a region. A step whose final archive exists is
skipped like any other, so rebuilding the world does not refill a region on its
own: `--force` (which clears `out/work/` and rebuilds in order) after a new world. Keep `out/work/` until the build is done.

`out/master/` has the layout the CDN serves (`master/dem/…`, `master/contours/…`,
`master/basemap/…`); `out/places/` the OpenStreetMap files and the registries
built from them; `out/lidar/` the point cloud; `out/work/` scratch, safe to delete once the build is done.
The archives are large and never committed.

Hosts read, each by a plain client with nothing that names the project or its
maintainer: `download.mapterhorn.com` (heights, by byte range),
`build.protomaps.com` (vector, `pmtiles extract`),
`build-metadata.protomaps.dev` (the list of Protomaps builds, to find the
latest unless `--protomaps-build` names one), `overpass-api.de` (places),
`rockyweb.usgs.gov` (the point cloud). A refusal (429, 500, 502, 503, 504) or a dropped
connection is waited out, 2, 4, 8 minutes and so on, never retried at once; so
is a name that does not resolve, which a dropped network looks like (a mistyped
host waits out the tries before it fails). Any other failure, a certificate
failure included, stops the run. The `places` step has not been run against
Overpass. If your machine cannot reach it, put the `.osm` files in `out/places/`
by hand, named `<region>-<box number>.osm` (`simnz-0.osm`): the step uses a file
that exists, unless you pass `--force`, which fetches it again. The `.osm` files
and registries are named by box number, so after inserting a box delete
`out/places/<region>-*` or pass `--force`.

A region's heights are fetched box by box into
`out/work/<id>-heights-<west>_<south>_<east>_<north>.pmtiles`: parts are named
by box, so an added box is fetched and the rest reused. After adding a box, or
after this change to the coverage, delete the region's heights and slope finals
(and the contours final if the boxes changed), since each is cut from the heights
and a rerun skips an existing final. Old `<id>-heights-<n>.pmtiles` parts can be
deleted, and the first run after this change refetches the boxes. `--force` is
the only whole-rebuild switch and refetches everything.

## Serve it to the dev stack

With the stack up, `scripts/sim-regions/build.sh up` uploads every `.pmtiles`
under `out/master/` (or `$OUT/master/`) to MiniStack's `logjam-topo-local` at the
key it has there, with the `test`/`test` credentials the README's Local
Development uses. `BUCKET_URL` names another bucket, for a stack that serves S3
on a different port; it must be `http://127.0.0.1:<port>/...` or
`http://localhost:<port>/...`, and `up` refuses any other host before it uploads
anything. It needs only `curl`, and fails when there is nothing to upload or the
bucket refuses a file. It also uploads each filled region's heights as built
(`out/work/<id>-raw/`, so keep `out/work/`) to `as-built/master/dem/`, beside the
masters, so a sharpen run on the dev stack over a simulated region finds the
heights its contours are cut from.

Logjam Web then reads the archives through `DEV_MASTER_URL` set to the bucket.
With the default bucket it can instead use `http://127.0.0.1:4567` with
`node scripts/dev-master.mjs` running, which serves that bucket's files ahead of
the prod CDN (it reads no other bucket).

A phone reads the default bucket in either of two ways. Directly, over the 4566
reverse that `npm run dev:android` sets up, with
`EXPO_PUBLIC_TOPO_CDN_BASE_URL=http://127.0.0.1:4566/logjam-topo-local` (as
`mobile/.env.example` shows). Or through `node scripts/dev-master.mjs`, after
`adb reverse tcp:4567 tcp:4567`, with
`EXPO_PUBLIC_TOPO_CDN_BASE_URL=http://127.0.0.1:4567`, which also takes from the
prod CDN what the bucket lacks.

Playwright's `stubMaster.ts` answers the same paths from the fixtures below, so
a spec needs none of this.

## What is built

The regions, their boxes, the archives each gets and their zoom ranges are in
`boxes.json`; the Zion point cloud is in metres.

A region with two boxes is one archive: the boxes are built apart and joined
with `pmtiles merge`. A merge keeps the first input's metadata and an extract
the source's, so `build.py` sets `bounds`, `center`, `minzoom` and `maxzoom` to
the header's on a merged archive and on every fixture.

Mapterhorn marks no edge where a fine survey ends, so a box's heights are 1 m
only where the survey is, and each credit says "where that survey covers".
Only the first `simnz` box (169.20, -44.10, 169.30, -44.01, near Makarora) is
known to lie wholly inside its survey.

## Sources and credit

| Data | From | Licence | Credit |
|---|---|---|---|
| New Zealand heights | LINZ 1 m DEM through Mapterhorn | CC BY 4.0 | © Toitū Te Whenua Land Information New Zealand |
| Utah heights | USGS 3D Elevation Program 1 m DEMs through Mapterhorn | public domain, U.S. Government work | U.S. Geological Survey 3D Elevation Program |
| Heights outside a survey, and the world patches | COPERNICUS GLO-30 through Mapterhorn | COPERNICUS full, free and open licence | © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved |
| Vector basemap, places | OpenStreetMap, as the Protomaps daily build and as Overpass answers | ODbL | © OpenStreetMap contributors |
| Point cloud | `USGS_LPC_UT_Zion_2015_12SUG225265.laz`, USGS 3DEP | public domain | U.S. Geological Survey 3D Elevation Program |
| Slope, contours | derived from the heights above | as the heights | the archive's credit (the contours': its `description`) names the heights it derives from |

Everything is published data, none a user's, so the Privacy rule on committed
examples holds for the fixtures below.

## Fixtures

`build.sh --fixtures` also cuts one tile of each archive at each zoom it names
(`fixtureZooms`), over a box inside one tile (`fixture` in `boxes.json`), into
`shared/src/__fixtures__/sim-regions/`. Archives are ignored by git, so add a
recut one with `git add -f`. Tests hold the folder to exactly one fixture per
archive built, each a PMTiles file under 300 KB whose metadata says what its
header does, and the box to lie inside one tile of the deepest zoom. The credit
travels with each: in its `attribution` metadata, except the contours', whose
builder writes it in `description` ("Contours derived from: …").
