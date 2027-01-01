# Topo Pipeline

Turns an **ELVIS (NSW Spatial Services) LiDAR ZIP** into a sharpened area:
`sharpen.py` writes height, slope and contour archives at the survey's own
cell ([Sharpening an area](#sharpening-an-area)), and, when the owner ticks
it, `pipeline.py` renders the walking-height vegetation layer from the ZIP's
point clouds.

---

## Data sources & licences

Outputs are derived from third-party open data. Each source requires attribution
wherever the derived material is shared (in-app map UI and exported GeoPDF/MBTiles).
Attribution strings are centralised in `shared/src/geoPdfBaseLayers.ts`
(`GEOPDF_OVERLAY_ATTRIBUTION`).

| Source | Used for | Licence | Required credit |
|--------|----------|---------|-----------------|
| **ELVIS LiDAR** (Geoscience Australia + NSW Spatial Services) | heights, slope, contours, vegetation | CC BY 4.0 | "Elevation data © Geoscience Australia / NSW Spatial Services (CC BY 4.0)" |
| **NSW State Vegetation Type Map (SVTM)** | vegetation | CC BY 4.0 *(to confirm via SEED portal — see note)* | "Vegetation data © State of NSW (DCCEEW) — State Vegetation Type Map (CC BY 4.0)" |
| **NPWS Fire History** (Wildfires and Prescribed Burns) | vegetation (fire-staleness marking, see `apply_fire_history` in `pipeline.py`), and the Fire history overlay | CC BY 4.0 | `NSW_REGION.terrain.fire.credit` in `shared/src/regions.ts` |
| **NSW Land Tenure** (DPIRD, December 2024 v2) | the Land overlay (`build_land_tenure.py`) | CC BY 4.0 | `NSW_REGION.terrain.land.credit` in `shared/src/regions.ts` |
| **ACCC Mobile Infrastructure Report data release** (data.gov.au) | the Coverage overlay (`build_coverage.py`) | CC BY 2.5 AU | `NSW_REGION.terrain.coverage.credit` in `shared/src/regions.ts` |
| **ABS ASGS Edition 3, Australia outline** | the Coverage overlay's coastline | CC BY 4.0 | `NSW_REGION.terrain.coverage.credit` |
| **Open-Meteo** (ECMWF IFS, `s3://openmeteo/data_spatial/`) | the Weather overlay (`build_weather.py`) | CC BY 4.0 | `WEATHER_MAP.credit` in `shared/src/weatherMap.ts`, the manifest's `attribution` |
| **OpenStreetMap** | the place registry Logjam searches | ODbL | "© OpenStreetMap contributors" |
| **SIX Maps** (NSW DCS Spatial Services) | basemap | CC BY | "© Department of Customer Service (NSW) — SIX Maps, [year]" |
| **Mapterhorn** elevation tiles (a new region's heights, `build_region_dem.py`) | heights | each source's own, in Mapterhorn's `attribution.json` | the sources the box draws on, written into the build's `--credit` |
| **Terrain Tiles** (Mapzen / Tilezen, AWS Open Data; `build_world_contours.py`) | the global tier's contours | each source's own, listed by the project | `TERRARIUM.credit` in `shared/src/demSources.ts`, written into the archive |
| **JAXA AW3D30** (a contour set made from it; `build_world_contours.py jaxa`) | the same | JAXA's terms of use | the line passed to `--credit` |
| **Protomaps** daily planet build | the global tier's vector basemap | ODbL (OpenStreetMap) | "© OpenStreetMap contributors" |

> **SVTM licence — unconfirmed.** NSW open data on the SEED portal
> (<https://datasets.seed.nsw.gov.au/>) is typically CC BY 4.0, but the exact
> SVTM licence and the precise required attribution string have not yet been
> verified. Confirm before any public release and update the credit strings if
> the licence differs.

> **NPWS Fire History — full citation:** © State Government of NSW and NSW
> Department of Climate Change, Energy, the Environment and Water 2010, NPWS
> Fire History - Wildfires and Prescribed Burns, accessed from The Sharing and
> Enabling Environmental Data Portal
> (<https://datasets.seed.nsw.gov.au/dataset/fire-history-wildfires-and-prescribed-burns-1e8b6>),
> date accessed 2026-07-05. Licensed CC BY 4.0
> (<https://creativecommons.org/licenses/by/4.0/>).

---

## The vegetation pass

`pipeline.py` renders a ticked job's vegetation layer: PDAL counts the
returns over the ground, they become a scrub push-through density weighted by
the SVTM formation, and amber stripes and a border mark ground burned since the capture. Each
point cloud's ground is its own class 2 where it has any, and SMRF's where it
has none.

```bash
mkdir -p input output && cp /path/to/elvis_download.zip input/elvis.zip
docker compose build
docker compose up            # writes ./output/vegetation.mbtiles
```

Or, without Docker, with GDAL, PDAL and `requirements.txt` installed (the
GDAL Python bindings must match the system GDAL):

```bash
python3 pipeline.py /path/to/elvis.zip --output ./output --workers 4
```

| Flag | Default | Description |
|------|---------|-------------|
| `--output DIR` | `./output` | Where to write `vegetation.mbtiles` |
| `--workers N` | CPU count − 1 | How many things run at once: tiles gridded (fewer if memory is short), rasters warped, filter threads, tiles rendered |
| `--work-dir DIR` | auto temp dir | Where to keep intermediate rasters |
| `--keep-work` | off | Don't delete intermediate files |
| `--benchmark` | off | Print a per-step timing report at the end |
| `--settings-json PATH` | none | The job's settings; only `vegetation` is read (`TopoSettings` in `shared/src/topoSettings.ts`) |
| `--metrics-json PATH` | none | Write per-phase timings and tile counts to `PATH` |
| `--progress-file PATH` | none | Write `{done,total,ts}` progress to `PATH` |

A ZIP with no point clouds writes nothing.

### Memory

The density and fire steps work a strip of rows at a time (`STRIP_CELLS` and
`FIRE_BLOCK_CELLS` in `pipeline.py`), so their arrays follow the width of the
area and not its extent: tiles that do not form a rectangle cost them no more
memory than a block of them. What else the pass holds (GDAL's block cache,
which GDAL caps at a share of the machine's memory) is not sized by the
strips. If the pass still runs out of memory it exits with a declared code
(`worker_common.py`). `worker.py` reads that code, or a kill (-9), as "leave
the layer out": the job still completes with its height, slope and contour
archives, records `vegetationLeftOut` in its `sharpen` result, and its
completion notification and email say the area was too large. Any other
failure of the pass fails the job.

---

## Building the Land overlay's archive

`build_land_tenure.py` turns the NSW Land Tenure layer into the one vector
archive the Land overlay reads. It holds each class at z8 to z13 and nothing
else: the source has no names or owners. Rebuild it when DPIRD publishes a new
version; the source last changed in October 2025.

1. Download the File Geodatabase by hand from
   <https://data.nsw.gov.au/data/dataset/nsw-land-tenure>: SEED refuses a script.
2. Unzip it into `topo/input/`, then run this from `topo/`:

   ```bash
   docker compose run --rm topo python3 build_land_tenure.py \
     /input/NSWLandTenure_Dec2024_V2_SEED.gdb /output/nsw-tenure.pmtiles
   pmtiles show output/nsw-tenure.pmtiles     # zoom 8 to 13, bounds are NSW
   ```

   A new release can rename its layer: pass it with `--layer`
   (`ogrinfo -ro -q <gdb>` lists it). The build stops on a class that
   `classes` of NSW's land archive in `shared/src/regions.ts` doesn't have, because a client draws
   nothing for one. A new version also changes `NSW_REGION.terrain.land.credit`.

The December 2024 v2 file takes 20 minutes on 4 cores and 9 GB, and makes
178 MB. At z13, 3,200 random points in four boxes had the same class as the
source.

Publishing is a prod change and the maintainer's to make. The archive goes to
the topo bucket at the path `NSW_REGION.terrain.land.archivePath` names, and needs no deploy:

```bash
aws s3 cp output/nsw-tenure.pmtiles s3://logjam-topo-jobs/master/land/nsw-tenure.pmtiles \
  --content-type application/vnd.pmtiles
curl -s -o /dev/null -w '%{http_code}\n' -r 0-6 https://tiles.logjam.earth/master/land/nsw-tenure.pmtiles   # 206
```

---

## Building the NSW 5 m DEM archive

`build_nsw_dem.py` turns NSW Spatial Services' 5 m DEM sheets into the
`nsw-5m` archive Logjam reads heights from: terrarium PNG tiles, zoom 8 to 15,
in one PMTiles file. It is a one-off build, separate from the LiDAR pipeline
above, and needs GDAL with its Python bindings (installed separately), and NumPy, Pillow and
the [`pmtiles`](https://pypi.org/project/pmtiles/) Python package (in
`requirements.txt`). Only `contours`, `contours-archive` and the `pmtiles show` check below need the
[`pmtiles`](https://github.com/protomaps/go-pmtiles) binary.

`pack` and `slope` write PMTiles with the Python package, which spools the
archive through `$TMPDIR`: point it at a disk with room if `/tmp` is a small
tmpfs, or `pack` fails with "Disk quota exceeded".

```bash
# One sheet, about 200 MB to download and 10 minutes to tile on 4 cores.
python3 build_nsw_dem.py fetch dem/src Katoomba
python3 build_nsw_dem.py tile dem/src dem/work --jobs 4
python3 build_nsw_dem.py pack dem/work dem/nsw-5m.pmtiles --extracted "October 2026"
```

`fetch` with no sheet named downloads all 343 (65 GB). `fetch` and `tile` skip
what is already done, so a stopped run carries on where it left off. The
format and why: [ADR 0030](../docs/decisions/0030-dem-tiles-are-terrarium-png-in-pmtiles.md).

Contours of the same sheets, as vector tiles for the vector basemap (10 m
lines, the 50 m ones from zoom 11 and the rest from zoom 14):

```bash
python3 build_nsw_dem.py contours dem/src dem/contours-work dem/contours-nsw.pmtiles \
  --extracted "October 2026"
```

A stopped contour run also carries on: each sheet's lines are kept whole or
not at all.

### The statewide build

All 343 sheets, once. Why Logjam hosts its own copy, and what the licence
asks: [ADR 0031](../docs/decisions/0031-nsw-heights-come-from-the-spatial-services-5m-dem.md).

Measured on the October 2026 build, on a 32-core machine with 128 GB of RAM
(`pack` then used the go-pmtiles binary, which is quicker and spooled nothing
through `$TMPDIR`; `pack` now takes longer and about one archive more disk):

| | |
|---|---|
| `fetch` | 1 h 49 min, one sheet at a time; about 60 GB on disk once converted |
| `tile` | 1 h 36 min with 30 workers, for 885 blocks (about 48 core-hours) |
| `pack` | 3 min (go-pmtiles) |
| Result | 16.9 GB, 1,027,356 tiles |
| Disk | 96 GB in use when `pack` finished (go-pmtiles); allow 150 GB, and more with the Python writer |

Any machine with GDAL and Python (and the `pmtiles` binary for the check) does:
nothing here touches AWS until the archive is published.

```bash
python3 build_nsw_dem.py fetch dem/src
python3 build_nsw_dem.py tile dem/src dem/work --jobs 30
python3 build_nsw_dem.py pack dem/work dem/nsw-5m.pmtiles --extracted "<Month Year>"
pmtiles show dem/nsw-5m.pmtiles     # zoom 8 to 15, bounds are NSW
```

Run `tile` only after `fetch` has finished: a block is built from every sheet
that touches it, and a finished block is not rebuilt when a neighbour arrives.

Publishing is a prod change and the maintainer's to make. The archive goes to
the topo bucket at the path `NSW_REGION.terrain.heights.archivePath` names in
`shared/src/regions.ts`:

```bash
aws s3 cp dem/nsw-5m.pmtiles s3://logjam-topo-jobs/master/dem/nsw-5m.pmtiles \
  --content-type application/vnd.pmtiles
curl -s -o /dev/null -w '%{http_code}\n' -r 0-6 https://tiles.logjam.earth/master/dem/nsw-5m.pmtiles   # 206
```

No deploy is needed. The API looks for the archive every five minutes and
starts reading it when it appears; the clients read it on their next lookup.
If `--extracted` was not the month in `NSW_REGION.terrain.heights.credit`, change the credit in
the same week. A new height archive leaves the slope archive (below) on the old
heights and month: rebuild it, deleting `dem/nsw-5m-slope.work/` first if an
earlier local run left one.

### The statewide slope archive

The same 5 m heights as a second archive, `nsw-5m-slope.pmtiles`, whose
"height" is the slope of the ground in degrees, rounded to 1°, so a client draws
it as a `raster-dem` `color-relief` layer and the bands are a style, not a
rebuild. Format and zooms: z15 is Horn's slope over the z15 height tiles, the
method of `demSlopeAt` in `shared/src/demSlope.ts` (on the Katoomba sheet, 80
probe points differed from it by at most 0.000004° before rounding); each
coarser zoom to z8 is the steepest pixel of the four below. A pixel is no-data
wherever any of its nine heights is.

`slope` reads the finished height archive, not the sheets, so it runs anywhere
that has the archive:

```bash
python3 build_nsw_dem.py slope dem/nsw-5m.pmtiles dem/nsw-5m-slope.pmtiles --jobs 8
```

The archive's credit is the height archive's own, so its month follows. The
work files go in `dem/nsw-5m-slope.work/` (`--work` moves them), one per block,
and a stopped run on the same disk carries on from the blocks it finished. A
block that fails stops the run at once with its traceback, and a child killed
part-way (out of memory) stops it with an error rather than hanging it.

Measured on the Katoomba sheet (6 blocks, 3,649 tiles), on one core of a busy
laptop: 45 ms a tile on its fullest blocks (the PNG encoding is nearly all of it,
at level 6), 845 MB peak per job, and 107 MB against the height archive's
133 MB (it is one of the most rugged sheets, so a worst case). Scaled to the
state's 1.03 M tiles that is about 13 core-hours, or under two hours on 8 vCPU,
and 11 to 13 GB out. The statewide archive's directories are bigger than this
sheet's and every tile read decodes one, which could add a fifth: allow three
hours. It has not been run statewide.

#### Another height archive

`slope` and `contours-archive` read any [ADR 0030](../docs/decisions/0030-dem-tiles-are-terrarium-png-in-pmtiles.md)
height archive, not only `nsw-5m`: a 1 m archive to z17, say. The deepest and
coarsest zoom come from the archive's header; the slope archive's name is the
archive's name and "slope", and its credit is the archive's credit after "Slope
derived from" (a credit that does not start "Derived from" follows a colon). A
block is 32 × 32 tiles of the deepest zoom, so a z17 archive's blocks are z12
tiles and take the same memory as NSW's.

```bash
python3 build_nsw_dem.py slope dem/zion-1m.pmtiles dem/zion-1m-slope.pmtiles --jobs 4
SIM_REGIONS=1 python3 build_nsw_dem.py contours-archive dem/zion-1m.pmtiles \
  dem/zion-contours-work dem/zion-contours.pmtiles --region simutah
```

`contours-archive` makes the same vector tiles `contours` does (one `contours`
layer, `elev`, a major line on every multiple of the spec's `majorEvery`, z11 to
z14), from the archive's deepest tiles. Each block plus a tile around it is
averaged to a cell, contoured, and clipped to the block, so the lines of two
blocks line up at the edge. The cell is a power-of-two number of pixels, the one
whose cell is nearest 10 m of ground as a ratio, worked out once from the
archive's centre latitude so every block uses the same grid: a z17 pixel at 37°
is 0.95 m, so 8 of them (a 7.6 m cell); at 44° it is 0.86 m, so 16 (13.8 m). It
needs the `pmtiles` binary, and resumes like `slope`: a finished block's lines
are kept in the work directory whatever region or archive made them, so a
changed `--region` or a different archive needs a fresh work directory.

`--region` (default `nsw`) names the region whose `contourSpec` in
`shared/src/regions.ts` the lines are cut to: its unit, its spacing and its major
lines. A simulated region needs `SIM_REGIONS=1`. A region in feet gets lines in
feet: `elev` holds whole feet, `gdal_contour` cuts at the metre equivalent of
the spacing (40 ft is 12.192 m) and `ogr2ogr` writes the height back as the foot
it is. Both clients, the GeoPDF and an area export draw `elev` in the unit the
spec names and label it with that unit, so a foot region's lines read in feet
and NSW's in metres, whatever units an account chose. A sharpened area in the
region and an area export's GeoPackage are cut to the same spec.

#### Building it in AWS

Running it is a prod change and the maintainer's to make: it needs `ecs run-task`
and the Terraform outputs, which a contributor's read-only access does not have.
Fargate has what it needs without a new task definition: the
`logjam-topo-worker` one has 8 vCPU and 16 GB, its role reads and writes the
topo bucket, and the image carries `build_nsw_dem.py` and the `pmtiles` package.
The image starts `worker.py` as a `CMD`, which the run's command override
replaces.
The task runs `python3 /app/build_nsw_dem.py slope-s3 logjam-topo-jobs`, which
downloads `master/dem/nsw-5m.pmtiles`, builds the slope archive and uploads
`master/dem/nsw-5m-slope.pmtiles`, and exits non-zero at the first step that
fails (nothing is uploaded from a build that did not finish). Its default disk
(set in `ecs.tf`, sized for an input ZIP) is smaller than that, so the run asks
for 120: about 17 GB of input, 13 GB of block files, and a further 13 GB each for
the MBTiles the packer builds, its spool and the result. Run it once *Deploy
topo worker* has pushed an image that has `slope-s3`. Run the blocks below in
order, from `topo/` of a fresh clone, and stop at the first one that prints an
error.

The task holds 8 of the account's 30 Fargate vCPU for two to three hours, and the
API's cap on user jobs (`MAX_CONCURRENT_WORKER_VCPUS`, 24 by default, in
`api/src/lib/env.ts`) counts job rows, not tasks, so it does not see it. A user
job that starts while it runs can fail to start, and shows as failed, once user
load passes 22 vCPU. Run it when Logjam is quiet. The `logjam-topo-stuck-task`
alarm emails when some task has been running in each of six clock hours in a
row. This run can set it off if it takes over four hours, or with user jobs
running either side of it: that is expected, so do not stop the task because
of it.

First the cluster, subnets and security group. All three lines must print a
value:

```bash
cd "$(git rev-parse --show-toplevel)/infra/terraform/envs/prod" && terraform init -input=false && CLUSTER=$(terraform output -raw ecs_cluster) && SUBNETS=$(terraform output -raw ecs_subnets) && SG=$(terraform output -raw ecs_security_groups) && echo "$CLUSTER" && echo "$SUBNETS" && echo "$SG"
```

The later blocks use `CLUSTER`, `SUBNETS`, `SG` and `TASK`, and stop with an
error if one is not set. In a new shell, run the block above again, and set
`TASK` to the ARN the start block printed (keep it; while the task runs,
`aws ecs list-tasks --cluster "$CLUSTER" --started-by slope-build` finds it).

Then see what is running. Before the start the list should be empty (a user job
in it means wait); during the run it should hold only your task:

```bash
: "${CLUSTER:?run the first block}" && aws ecs list-tasks --cluster "$CLUSTER" --desired-status RUNNING
```

Start it. `TASK` must print a task ARN:

```bash
OUT=; : "${CLUSTER:?run the first block}" "${SUBNETS:?run the first block}" "${SG:?run the first block}" && OUT=$(aws ecs run-task --cluster "$CLUSTER" --started-by slope-build --launch-type FARGATE --task-definition logjam-topo-worker --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SG],assignPublicIp=ENABLED}" --overrides '{"ephemeralStorage":{"sizeInGiB":120},"containerOverrides":[{"name":"topo-worker","command":["python3","/app/build_nsw_dem.py","slope-s3","logjam-topo-jobs","--jobs","8"]}]}' --output json)
TASK=$(jq -er '.tasks[0].taskArn' <<<"$OUT") || { TASK=; echo "NOT STARTED:"; jq '.failures' <<<"$OUT"; }
echo "$TASK"
```

If it printed `NOT STARTED`, nothing is running: read the failure reason and fix
it, then run the block again. Otherwise wait for the container to start. RunTask
accepts a task that then fails to pull the image or to start, and that would
otherwise look like a silent download:

```bash
if : "${CLUSTER:?run the first block}" "${TASK:?no task started}" && aws ecs wait tasks-running --cluster "$CLUSTER" --tasks "$TASK"; then echo RUNNING; fi
```

If it did not print `RUNNING`, read why with the `describe-tasks` command below
(`stoppedReason`); if the waiter timed out after 10 minutes, run it again.

Follow the log (the log group also holds every user job's streams):

```bash
: "${TASK:?run the start block}" && aws logs tail /ecs/logjam-topo-worker --follow --log-stream-name-prefix "ecs/topo-worker/${TASK##*/}"
```

The log reads, in order: `downloading s3://…/nsw-5m.pmtiles`, `downloaded N
bytes`, `N blocks` (885 at most), one `[n/N] …` line per finished block, `built N
bytes`, and `uploaded s3://…/nsw-5m-slope.pmtiles`. The download (`downloading`
to `downloaded`) and the packing (the last block line to `built`) are each
silent for tens of minutes. A block that fails stops the run with its
traceback. From the `N blocks` line on, if 15 minutes pass with no new block
line before the last `[n/N]`, stop the task and read the log:

```bash
: "${CLUSTER:?run the first block}" "${TASK:?run the start block}" && aws ecs stop-task --cluster "$CLUSTER" --task "$TASK"
```

After the last block line, wait for `uploaded s3://…`: the run has succeeded
when the log prints it. Press Ctrl-C then (the tail never exits by itself).
Confirm with the task, checking every 15 minutes: it has finished when this
prints `STOPPED`, with exit code `0` beside it. ECS forgets a stopped task after
about an hour, so read it within the hour:

```bash
: "${CLUSTER:?run the first block}" "${TASK:?run the start block}" && aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].[lastStatus,containers[0].exitCode,stoppedReason]' --output text
```

Later than that, the upload is the task's last step, so a `LastModified` after
the time you started the task means it exited 0:

```bash
aws s3api head-object --bucket logjam-topo-jobs --key master/dem/nsw-5m-slope.pmtiles --query '[LastModified,ContentLength,ContentType]'
```

A Fargate disk is gone when the task stops, so a task that dies starts over:
there is no resuming across tasks. Check the result as for the height archive;
it should print `206`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -r 0-6 https://tiles.logjam.earth/master/dem/nsw-5m-slope.pmtiles
```

---

## Building a region's heights from Mapterhorn

`build_region_dem.py` cuts a box out of [Mapterhorn](https://mapterhorn.com)'s
elevation tiles and writes it as a height archive in the form of the NSW one:
terrarium PNG, 256 px, in one PMTiles file. Mapterhorn's tiles are 512 px WebP,
so each becomes four 256 px PNG tiles one zoom deeper; the heights are not
resampled. Why this and not a pipeline per country, and why not reading
Mapterhorn from the apps:
[ADR 0054](../docs/decisions/0054-a-new-regions-heights-are-a-mapterhorn-extract-transcoded-to-adr-0030-tiles.md).
NSW does not use it.

Run it in the worker image (`make build-workers` builds it), which has NumPy,
Pillow, the `pmtiles` Python package and the GDAL bindings it shares with
`build_nsw_dem.py`. It reads Mapterhorn by byte range, fetching only the tiles
over the box, and writes the archive and a temporary MBTiles beside it, so
mount an output directory with room for both. The `pmtiles show` check below
needs the [`pmtiles`](https://github.com/protomaps/go-pmtiles) binary, on the
host.

```bash
# W,S,E,N in degrees. --zmax 17 reads Mapterhorn's zoom 16, where its files
# for New Zealand and Utah stop.
mkdir -p out
docker run --rm -v "$PWD/out:/out" logjam-topo-worker:latest \
  python3 /app/build_region_dem.py heights --bbox 169.20,-44.20,169.32,-44.11 \
  --zmax 17 --zmin 8 --jobs 3 \
  --credit "Elevation data: …" --name "Example heights" /out/example.pmtiles
pmtiles show out/example.pmtiles
```

A west edge below zero (the Americas) is written with an equals sign,
`--bbox=-112.2,40.5,-111.6,41`: the image's Python reads `--bbox -112.2,…` as
a missing value.

The box above took 6 minutes 38 seconds in the image on a 4-thread machine (3
jobs) and wrote 77 MB, byte for byte what the same command gave on a laptop. It
is mostly coarse ground; a box of 1 m ground would be larger (an estimate from
the tile sizes, not measured).
`--source` replaces the files it would read (a URL or a path to a PMTiles file,
as often as needed, tried in order); without it they are the ones in
Mapterhorn's `download_urls.json` that hold the zoom over the box. In
`pmtiles show`, `bounds` is the box's tiles and `attribution` is the credit
given.

**The credit is yours to write.** Name the sources you can show the box draws
on, from Mapterhorn's `attribution.json` and its coverage, with each licence.
Mapterhorn keeps no mark of where a fine survey ends: a tile over ground with no
survey is made from a coarser source and has the same zoom. Say in the credit
that the finest heights exist only where the survey covers, and do not claim
the finest resolution for the whole box. A pixel Mapterhorn marks as no height
is written as no-data.

Do not run it from CI: Mapterhorn states no terms we found for ranged reads of
its download host, and the build is the only thing that should make them.

[`scripts/sim-regions/`](../scripts/sim-regions/README.md) runs it, and the
slope and contour builds after it, for the simulated regions.

---

## Filling a region's margin with the world's heights

Where the world declares heights (`terrain.heights` of `WORLD` in
`shared/src/regions.ts`), a region's heights archive holds the world's heights
past the region's own data, out to whole tiles of the world's deepest zoom along
the region's borders, so a map that draws the world under a region has no blank
ground where the data ends. Within 500 m of the data the world is eased into the
region's height, so there is no step. Slope is filled only where the world
declares slope, and contours only where the region declares them filled
(`margin`): lines cut past the region's data are merged into its contour
archive, over whole tiles of the world contours' deepest zoom. `margin_fill.py`
writes all of them from the archives as built. Why, and what stays the region's:
[ADR 0055](../docs/decisions/0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md).
Prod's world declares nothing, so none of this has run for NSW.

Keep every archive as it was built: the slope and the contours are cut from
those (both refuse a filled archive, `build_nsw_dem.refuse_filled`), a sharpened
area's contours are filled from them (`regions.as_built_path`, in the topo
bucket), and every refill starts from them, because a filled archive is refused
as a source. A region must declare its archives filled (`margin: true` in
`shared/src/regions.ts`, then `npm run topo-regions`) before the fill writes
them. `--world` is a `{z}/{x}/{y}` URL template of terrarium tiles (the claim
is cut at z13 and the heights are read to z14; kept in `--cache`, by default
`world-tiles` in `--out`) or a heights archive;
either way its deepest zoom must be the one the world's declaration says. A
simulated region needs `SIM_REGIONS=1`.

### NSW, when the global tier is turned on

Not yet run. Do it in the same change that declares the world's heights and sets
`margin: true` on NSW's heights and contours.

1. A machine with 8 cores, 16 GB of RAM and 100 GB free. Build the worker image
   (`docker build -t logjam-topo-worker:latest topo`) and put the
   [`pmtiles`](https://github.com/protomaps/go-pmtiles) binary beside it: the
   image has none, and the contours need it.
2. Put the published archives in `in/`: `nsw-5m.pmtiles` and `nsw-10m.pmtiles`.
3. Run:

```bash
docker run --rm -v "$PWD/in:/in:ro" -v "$PWD/out:/out" \
  -v "$(command -v pmtiles):/usr/local/bin/pmtiles:ro" \
  --entrypoint python3 logjam-topo-worker:latest \
  /app/margin_fill.py --all --in /in --out /out --jobs 8 \
  --world 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
```

4. Check `pmtiles show out/nsw-5m.pmtiles` (zoom 8 to 15) and look along the
   border on a dev stack before publishing. Publishing is the maintainer's, to
   the paths `shared/src/regions.ts` names; keep the as-built archives.

Estimated from about 200 tiles round Springbrook, the Cobberas and the Murray,
not measured on a whole run:

| | |
|---|---|
| Heights | about 10 core-hours: 1.5 to 2 hours on 8 cores |
| Contours | 3 to 6 hours more, one process |
| World tiles fetched | under 100,000, up to about 6 GB, kept in `out/world-tiles` |
| Result | heights about 26 GB (17 GB as built), contours about 2 GB (1.6 GB) |
| Disk | archives, the tile cache and the writers' spool: allow 100 GB |

A stopped heights run starts again from the beginning, with the tiles it had
fetched. A stopped contour run keeps its finished blocks in
`out/nsw-10m.strip-work/`; delete that directory if the world or either input
changed.

For one region, `--region nsw --heights /in/nsw-5m.pmtiles --contours
/in/nsw-10m.pmtiles` does the same (`--contours` needs `--heights`). Every
archive may be a local file or an `s3://bucket/key`; contours are slow from S3.
The claim it fills is the tiles of the world's deepest zoom that each
border ring meets, cut to the archive's coverage, in at most four rectangles per
ring; for NSW that is 0.84 of the box round its border, which still takes in sea
and the neighbouring states' edge. A tile of the region's own past the claim is
copied as it is.

---

## Sharpening an area

Every job is marked to sharpen at `/start` (`topo_jobs.sharpen`), and the
worker runs `sharpen.py` on it. It writes the statewide terrain formats at the
survey's own cell: `heights.pmtiles` and `slope.pmtiles` (terrarium PNG,
z15 to z16 for 2 m ground or z17 for 1 m) and `contours.pmtiles` (lines at
z14 in the region's own spacing and unit, `contourSpec`: 10 m in NSW, 40 ft in
simulated Utah). Where the survey has no ground, each tile holds the region's
heights, so a client takes every tile from one archive. Ground is the ZIP's
ELVIS DEM, or a TIN of the survey's class 2 when it has none, or of
SMRF's ground for a survey with no class 2 at all; a ZIP with only 5 m DEMs
fails with a sentence for its owner. A survey in feet or in degrees is made
metric first: its grid is warped to the UTM zone of its centre and its heights
scaled to metres (a point cloud is reprojected and scaled as its class 2 is
cut); a unit Logjam does not know fails with a sentence. A file with no
coordinate system is read as metres, so a survey in feet that carries none is
not told apart.

The area belongs to the region that holds the centre of the survey's ground
(`regions.json`, written from `shared/src/regions.ts`). That region's heights
and slope archives are the fill, and its `sharpen.credit` is the credit the
area carries, with the month the ZIP was packed. Ground in a region that takes
no uploads (its own heights are already as fine, or it has no LiDAR to offer),
or in no region, fails with a sentence for its owner. The vegetation layer is
made only in a region that declares it (`sharpen.vegetation`): elsewhere a
ticked job finishes without it and records `vegetationLeftOut`.

To run it by hand, put the region's two archives in `./output/statewide`,
or a clip of them over the area (for NSW, the [NSW 5 m DEM
archive](#building-the-nsw-5-m-dem-archive) and [the statewide slope
archive](#the-statewide-slope-archive) say how they are built), then:

```bash
docker compose run topo python3 /app/sharpen.py /input/elvis.zip /output/sharpened \
  --statewide-heights /output/statewide/nsw-5m.pmtiles \
  --statewide-slope /output/statewide/nsw-5m-slope.pmtiles
```

For a survey in a simulated region, build that region's archives with
[`scripts/sim-regions/`](../scripts/sim-regions/README.md), put its
`simutah-heights.pmtiles` and `simutah-slope.pmtiles` (from `out/master/dem/`)
in `./output/statewide`, name them in the two flags, and add `-e SIM_REGIONS=1`
after `run`: the worker takes the switch from its own environment only, and
refuses it where it sees a prod runtime. A worker the dev stack starts does not
get the switch, so a job over simulated ground made through the stack is refused.

A simulated region's heights archive is filled past its own data with the
world's heights ([margin fill](#filling-a-regions-margin-with-the-worlds-heights));
the area's heights may be the world's there, but its contours are not drawn
over ground the region has no data for. Name the heights as they were built with
`--contour-heights` (`out/work/simutah-raw/simutah-heights.pmtiles` in the
simulated build); the worker reads them from `as-built/` in the topo bucket
(`regions.as_built_path`).

---

## Public LiDAR blocks

`build_lidar_blocks.py` turns ELVIS ZIPs of NSW 1 m and 2 m DEMs into the
public LiDAR heights every signed-in user reads: one block per z12 map tile
(about 8 km square), each with the `heights`, `slope` and `contours` archives a
sharpened area has, filled with the 5 m heights where the LiDAR stops. It needs
the 5 m height and slope archives of the ground it covers, as built (["Building
the NSW 5 m DEM archive"](#building-the-nsw-5-m-dem-archive) and its slope
archive). It is run by hand, in the worker image with `topo/` mounted
over `/app`. With the ZIPs and the 5 m archives under one directory:

```bash
IMAGE=logjam-topo-worker:latest   # make build-workers
DATA=$HOME/lidar                  # zips/, nsw-5m.pmtiles, nsw-5m-slope.pmtiles
lidar() { docker run --rm --init -u "$(id -u):$(id -g)" -v "$DATA:/w" \
  -v "$PWD/topo:/app:ro" --entrypoint python3 "$IMAGE" /app/build_lidar_blocks.py "$@"; }

# 1. Read the ZIPs: prints each survey's tiles, capture dates and licence, and
#    every survey it will not build for want of a licence or a date.
lidar catalogue $(cd "$DATA" && ls zips/*.zip | sed 's|^|/w/|') --out /w/catalogue.json
FILL="--heights /w/nsw-5m.pmtiles --slope /w/nsw-5m-slope.pmtiles"
# 2. Build (--box w,s,e,n for some of it), 4 blocks at once in about 2 GB.
lidar build --catalogue /w/catalogue.json $FILL --out /w/lidar/v1 --jobs 4
# 3. Compare the blocks with their sources; exits 1 on a failure.
lidar check --catalogue /w/catalogue.json --heights /w/nsw-5m.pmtiles --out /w/lidar/v1
# 4. Which survey is where, then the index the clients read.
lidar surveys --out /w/lidar/v1
lidar index --out /w/lidar/v1
```

`index` refuses while a planned block is not built, so a build that was stopped
or partly failed is not published with holes in it; `--partial` indexes what
there is, as after a `--box` build.

**Stopping and resuming.** `build` may be stopped at any moment: run it with
`docker run -d --name lidar-build ...` for a long one, stop it with
`docker stop lidar-build`, and run the same command again. Finished blocks are
skipped, a half-built one (`*.tmp/`) is started again.

**Adding a survey.** Add its ZIP, run `catalogue` again and `build`: only the
blocks its ground reaches get a new `rev` and are built. Then `check`,
`surveys` and `index`.

**GDA94 and GDA2020.** NSW numbers some surveys' grids in one and others in
the other, about 1.5 m apart. A file marked GDA2020 is; one marked GDA94 may be
either.
`catalogue` fits the offset between every overlapping pair of surveys, moves the
GDA94 ones and prints which; where no overlap tells, a survey flown before 2017
is taken as GDA94. `check` fails if two overlapping surveys are still apart.

**What is in a block.** Where surveys overlap, the finest wins, then the newest.
Each pixel's slope comes from its own survey, so a step between two surveys is
not a cliff. A survey's outermost three cells are often metres out, so they are
not taken and the narrow gap left at a join is interpolated; heights are not
otherwise blended, so a join may still step. A block is z17
where it holds any 1 m ground, else z16. `index.json` is
`{v, built, credit, surveys, blocks: [{x, y, rev, zmax, captured, contours}]}`,
where `captured` is the oldest month among a block's surveys, null where more
than 1 % of it is 5 m fill.

### Publishing

Only the maintainer runs these, with prod credentials, from the directory that
holds `lidar/v1`. Blocks are immutable and only `index.json` changes, so it goes
last.

```bash
B=s3://logjam-topo-jobs/master/lidar/v1
IMM="public, max-age=31536000, immutable"

# 0. The check passed, and it checked every block the index names
python3 - <<'PY'
import json
c = json.load(open("lidar/v1/check.json"))
i = json.load(open("lidar/v1/index.json"))
assert c["ok"]
assert all(f"{b['x']}-{b['y']}-{b['rev']}" in c["blocks"] for b in i["blocks"])
PY

# 1. Archives first. Look at the dry run, then run it again without --dryrun.
aws s3 sync lidar/v1 $B --exclude '*' --include '*.pmtiles' --exclude '*.tmp/*' \
  --size-only --content-type application/vnd.pmtiles --cache-control "$IMM" --dryrun

# 2. Every file the index names answers a range request (expect no output)
python3 - <<'PY' | while read p; do c=$(curl -s -o /dev/null -w '%{http_code}' -r 0-6 https://tiles.logjam.earth/master/lidar/v1/$p); [ "$c" = 206 ] || echo "$c $p"; done
import json
i = json.load(open("lidar/v1/index.json"))
print(i["surveys"])
for b in i["blocks"]:
    for f in ["heights", "slope"] + (["contours"] if b["contours"] else []):
        print(f"{b['x']}-{b['y']}-{b['rev']}/{f}.pmtiles")
PY

# 3. Keep the live index for rollback (a 404 the first time is fine), then switch
aws s3 cp $B/index.json index.previous.json
aws s3 cp lidar/v1/index.json $B/index.json \
  --content-type application/json --cache-control "public, max-age=300"
```

To roll back, upload `index.previous.json` the same way; to switch the blocks
off, upload an index with `"blocks": []`. Readers refetch within about an hour.
Old revs may be deleted a day after the switch.

## Building the world contours

`build_world_contours.py` writes the contours the global tier hosts,
`master/contours/world-10m-YYYYMMDD.pmtiles` (the date of the build): vector tiles at zoom 12 only, layer
`contours`, one integer attribute `elev` in metres, 10 m apart. Both clients draw
contours from zoom 12 and overzoom the deepest tile, so no other zoom would be
drawn. It reads one of two sources and writes the same shape from both:

- `terrarium`: AWS's public [Terrarium tiles](https://registry.opendata.aws/terrain-tiles),
  the heights the global tier shades and reads.
- `jaxa`: a local PMTiles file of JAXA AW3D30 contours (layer `contours`, field
  `ele`). The zoom 12 lines are copied byte for byte, `ele` becomes `elev`, and
  everything else is dropped.

The global tier is off in prod: publishing this file turns nothing on.

### Trying a small box

From `topo/`, with Docker. A box is built in whole blocks of one zoom-8 tile
(about 150 km across), so the output covers more than the box. One block takes
a few minutes and about 350 downloads.

```bash
docker build -t logjam-topo-worker .
mkdir -p output
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/output:/output" logjam-topo-worker \
  python3 /app/build_world_contours.py terrarium /output/contours-work /output/zion.pmtiles \
  --bbox=-113.05,37.15,-112.85,37.35
```

### The whole world

Run it on an EC2 instance in `us-east-1`, where the Terrarium bucket is: about
3 million tiles of land are read, and a run is hours long. The default box is
60° S to 72° N (`--bbox` overrides it): web mercator stretches Antarctica and
northern Greenland into more tiles than the rest of the land has.

1. In the EC2 console, start a `c7a.8xlarge` (32 vCPU, 64 GB) with Amazon Linux
   2023 and a 300 GB gp3 disk in `us-east-1`, and connect to it with EC2 Instance
   Connect.
2. On the instance:

   ```bash
   sudo dnf install -y docker git tmux && sudo systemctl start docker
   git clone https://github.com/Zen-TM/logjam.git && cd logjam/topo
   sudo docker build -t logjam-topo-worker .
   mkdir -p ~/world && tmux new -s contours
   ```

3. Inside `tmux`, build. A killed run carries on where it stopped when the same
   command is run again: a finished block is a file in `~/world/work`. A changed
   source or setting (`--min-ring`) is refused until the work directory is
   empty; after a changed script, empty it yourself.

   ```bash
   sudo docker run --rm -v "$HOME/world:/world" logjam-topo-worker \
     python3 /app/build_world_contours.py terrarium /world/work /world/world-10m.pmtiles \
     --jobs 32
   ```

4. Publish from the instance. Give it temporary credentials by running
   `aws configure export-credentials --format env` on your own machine and
   pasting the output into the instance's shell; they must outlast the upload.
   Then, still in that shell:

   ```bash
   curl -fsSL https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Linux_x86_64.tar.gz |
     sudo tar -xz -C /usr/local/bin pmtiles
   export AWS_DEFAULT_REGION=ap-southeast-2   # the bucket's, not the instance's
   F=~/world/world-10m.pmtiles
   ```

   and follow [Publishing the contours](#publishing-the-contours), leaving out its
   `F=` line. **Terminate the instance** only once its last check prints
   `size ok`.

For the JAXA set, on any machine that holds the file (no download, no Terrarium),
from `topo/`:

```bash
docker build -t logjam-topo-worker .
mkdir -p output                       # else Docker makes it, owned by root
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/output:/output" -v "/path/to/jaxa:/jaxa:ro" \
  logjam-topo-worker python3 /app/build_world_contours.py jaxa /jaxa/contours.pmtiles \
  /output/jaxa-work /output/world-10m.pmtiles --credit "the credit JAXA's licence asks for"
```

Check the dataset's terms and give their exact credit line to `--credit`.

### What it does to the data

- **A line at 0 m or below is dropped**, from both sources. Terrarium carries the
  sea floor, and nothing in a tile says which negative height is land, so land
  below sea level (Death Valley's floor, Dutch polders, the Dead Sea's shore) has
  no contours. That is accepted rather than adding a land mask.
- **Open sea is not read.** A tile is skipped when the zoom-8 heights over it are
  all below -50 m. An islet that zoom 8 averages into deep water is lost.
- **Specks are dropped** (`terrarium` only): a closed line under 600 m long on the
  ground (`--min-ring`). No other line moves. A Gaussian blur of the heights
  (sigma one pixel) was tried instead and moved lines on steep ground by 5 m at
  the median and 19 m at the 95th percentile.
- **Lines are simplified** by 5 m in web mercator (`terrarium` only). Two blocks
  simplify a line they share separately, so at a block edge its halves can be up
  to 10 m apart.

Measured on one block (about 150 km square) each. "Specks" counts closed lines
under the length:

| Block | Lines | Under 300 m / 600 m | Tiles, MB: as contoured | Ring rule | Ring rule and simplified |
|-------|------:|--------------------:|------:|------:|------:|
| Hay plain (NSW) | 135,615 | 57,308 / 104,659 | 1.9 | 0.9 | 0.9 |
| Netherlands | 2,557 | 382 / 913 | 0.21 | 0.17 | 0.10 |
| Zion | 67,813 | 31,567 / 42,436 | 17.0 | 16.2 | 9.9 |
| Queensland, on NSW's border | 79,265 | 33,395 / 51,494 | 10.9 | 10.2 | 7.0 |
| Innsbruck | | | | | 13.8 |
| Makarora (NZ) | 41,602 | 8,447 / 14,283 | 25.3 | 24.9 | 14.0 |

(The "under" counts are in web mercator metres, the rule in metres on the
ground.) On the Hay plain the specks go and larger shapes of noise remain: 10 m
lines over ground this flat follow the sensor, and only moving lines would hide
that.

### Size and time of the world

A rough estimate from six blocks, so read it as within a factor of two. There are
about 2.9 million land tiles and 13,600 blocks with land between 60° S and
72° N. A land tile is 1 kB (the Netherlands) to 55 kB (alpine): **about 50 GB**,
perhaps 25 to 100 GB. A block takes one core 5 seconds (flat) to 3 minutes
(mountains), so **4 to 14 hours** on 32 vCPU, and about 300 GB is downloaded.
The disk holds the blocks and the archive twice over while it packs. A job holds
under 1 GB, and packing keeps an index of every tile, about 1 GB more.

### Publishing the contours

Only the maintainer runs these, with prod credentials.

```bash
F=output/world-10m.pmtiles
BUILT=20261231                        # today: it names this build for good
KEY=master/contours/world-10m-$BUILT.pmtiles
pmtiles show $F                       # zoom 12 to 12, the bounds asked for
aws s3api head-object --bucket logjam-topo-jobs --key $KEY   # must be "Not Found"
aws s3 cp $F s3://logjam-topo-jobs/$KEY --content-type application/vnd.pmtiles \
  --cache-control "public, max-age=31536000, immutable" --dryrun
```

Look at the dry run and run the `aws s3 cp` again without `--dryrun`. Confirm
the upload:

```bash
[ "$(aws s3api head-object --bucket logjam-topo-jobs --key $KEY --query ContentLength --output text)" = "$(stat -c %s $F)" ] && echo "size ok"
```

An upload that died leaves parts behind: see
[Unfinished uploads](#unfinished-uploads). Then follow
[A new build of a world file](#a-new-build-of-a-world-file).

---

## Publishing the world vector basemap

The global tier's vector basemap is a [Protomaps](https://docs.protomaps.com/basemaps/downloads)
daily planet build (OpenStreetMap, ODbL, about 141 GB, zoom 0 to 15), copied
unchanged to `master/basemap/protomaps-world-YYYYMMDD.pmtiles` (the date of the
build). There is nothing to
build. The file is streamed from Protomaps into S3, so it needs no disk. Only
the maintainer runs these, with prod credentials.

The stream takes hours over a home connection. Run it on a short-lived EC2
instance in `ap-southeast-2` (an `m7g.large`, Amazon Linux 2023), connected with
EC2 Instance Connect, inside `tmux`. Give it temporary credentials by running
`aws configure export-credentials --format env` on your own machine and pasting
the output into the instance's shell; they must outlast the copy. Terminate it
afterwards.

1. **Pick a build.** <https://maps.protomaps.com/builds/> lists them. Its tileset
   version (`version` in `builds.json`, printed below) must be 4.x, which the
   clients' styles read.

   ```bash
   BUILD=20261230                      # the date of the build
   SRC=https://build.protomaps.com/$BUILD.pmtiles
   META=$(curl -sf https://build-metadata.protomaps.dev/builds.json |
     python3 -c "import json,sys; print(next(f\"{b['size']} {b['md5sum']} {b['version']}\" for b in json.load(sys.stdin) if b['key']=='$BUILD.pmtiles'))")
   read -r SIZE MD5 VERSION <<<"$META"
   echo "$SIZE bytes, md5 $MD5, version $VERSION"
   ```

2. **Check the source** before copying 141 GB of it. These read a few ranges, not
   the file. `pmtiles` is [go-pmtiles](https://github.com/protomaps/go-pmtiles/releases).

   ```bash
   pmtiles show $SRC                   # mvt, gzip, zoom 0 to 15, the whole world
   for t in "0 0 0" "15 30065 19646" "15 6103 12725" "15 31788 20882"; do
     echo "$t: $(pmtiles tile $SRC $t | wc -c) bytes"   # the world, Katoomba, Zion, Makarora: none is 0
   done
   ```

3. **Stream it into a staging key**, outside `master/` so nothing serves it.

   ```bash
   STAGING=s3://logjam-topo-jobs/staging/protomaps-world-$BUILD.pmtiles
   aws s3 cp - $STAGING --expected-size "$SIZE" \
     --content-type application/vnd.pmtiles --dryrun </dev/null
   ```

   Then the copy. `--expected-size` sets the size of the upload's parts: without
   it a stream this big fails near the end.

   ```bash
   set -o pipefail
   curl -fsS $SRC | tee >(openssl md5 -binary | base64 >md5.txt) |
     aws s3 cp - $STAGING --expected-size "$SIZE" --content-type application/vnd.pmtiles
   echo "curl and aws: $?"; wait $!
   ```

4. **Check what landed.** A dropped download ends the stream early and S3 keeps
   what it got, so both must match:

   ```bash
   [ "$(cat md5.txt)" = "$MD5" ] && echo "md5 ok"
   [ "$(aws s3api head-object --bucket logjam-topo-jobs --key staging/protomaps-world-$BUILD.pmtiles --query ContentLength --output text)" = "$SIZE" ] && echo "size ok"
   ```

   If either prints nothing, delete the staging object, clear any
   [unfinished uploads](#unfinished-uploads) and stream it again.

5. **Publish it** under its dated name, a copy inside S3:

   ```bash
   KEY=master/basemap/protomaps-world-$BUILD.pmtiles
   aws s3api head-object --bucket logjam-topo-jobs --key $KEY   # must be "Not Found"
   aws s3 cp $STAGING s3://logjam-topo-jobs/$KEY --content-type application/vnd.pmtiles \
     --cache-control "public, max-age=31536000, immutable" --metadata-directive REPLACE --dryrun
   ```

   Run the `aws s3 cp` again without `--dryrun`.

6. **Check the published file and clean up**, then follow
   [A new build of a world file](#a-new-build-of-a-world-file):

   ```bash
   pmtiles show https://tiles.logjam.earth/$KEY
   pmtiles tile https://tiles.logjam.earth/$KEY 15 30065 19646 | wc -c
   aws s3 rm $STAGING --dryrun         # then without --dryrun
   ```

### Unfinished uploads

A stream or copy that dies can leave a multipart upload of up to 141 GB: no
listing of objects shows it, S3 bills for it, and the bucket aborts them by
itself only under `inputs/`. After publishing either world file, or after a
failed upload, list them:

```bash
for P in staging/ master/; do
  aws s3api list-multipart-uploads --bucket logjam-topo-jobs --prefix $P \
    --query 'Uploads[].[Key,UploadId,Initiated]' --output text
done
```

`None` means there are none. Abort each dead one, and none that is still
uploading:

```bash
aws s3api abort-multipart-upload --bucket logjam-topo-jobs --key <Key> --upload-id <UploadId>
```

## A new build of a world file

**Never write over a published world file.** A PMTiles reader reads the header,
then byte ranges it points at, so a file that changes underneath it hands it
bytes its header does not describe. Each build gets its own dated name, so there
is nothing to invalidate and no reader sees half a swap.

Publishing changes nothing by itself. Clients read the name their region
declaration (`shared/src/regions.ts`) gives, so:

1. Publish the new file, as above.
2. Change the path in the declaration, and ship Logjam Web and Logjam GPS.
3. Keep the old file while any supported Logjam GPS build still names it
   ([ADR 0022](../docs/decisions/0022-mobile-builds-supported-three-months.md)). Then
   delete it: `aws s3 rm s3://logjam-topo-jobs/<old key> --dryrun`, then without
   `--dryrun`.

**Saved vector maps.** Logjam GPS draws a saved vector map only when the archive
it was cut from is the one declared now (`holdsBasemap` in
`mobile/src/map/sourceResolver.ts`), and offers no update for one whose archive
is not declared. Before the basemap's name changes for the first time, the
clients must accept the earlier names for areas already saved; without that,
every saved world vector map stops drawing when the new declaration arrives.

**What the overlap costs**, at S3 Standard in Sydney (about $0.025 per GB a
month): each old basemap kept is about 141 GB, so about $3.50 a month, and each
old contour file about 50 GB, about $1.25 a month.

---

## Building the place registry

`build_place_registry.py` turns Geofabrik's OpenStreetMap extract of a region
into the place registry Logjam's location search reads: every named feature, one
row each, in one gzipped JSON file. Why, and what it leaves out:
[ADR 0034](../docs/decisions/0034-location-search-reads-a-public-osm-place-registry.md).
A scheduled ECS task runs `publish` monthly; these commands are for trying a
change by hand. They need Python 3 and `pip install osmium boto3` (boto3 and AWS
credentials only for `publish`). Run them from `topo/`.

```bash
curl -fLO https://download.geofabrik.de/australia-oceania/australia/new-south-wales-latest.osm.pbf
python3 build_place_registry.py build new-south-wales-latest.osm.pbf places/
python3 build_place_registry.py measure new-south-wales-latest.osm.pbf
```

`build` writes `places-<extract date>-<hash>.json.gz` and its pointer `latest.json`:
about 4.5 MB, in under two minutes at a 1.3 GB peak. `build --bbox=W,S,E,N`
keeps only the features inside a box (write `--bbox=…` when W is negative), to
cut a small registry from a large extract. `measure` prints how much each class
of feature (roads, shops, creeks…) adds to the file, which is how to judge a
change to `EXCLUDED`.

`publish` downloads the extract of one region (`--region`, `nsw` by default, and
what the monthly task runs), builds, and uploads the file then the pointer under
the prefix the region declares as `placeSearch` in `regions.json`
(`master/places/v1/` for NSW) in the topo bucket. A region is listed in
`EXTRACTS` with its extract's URL when it declares a prefix. The file goes up as
`places-<extract date>-<hash>.json`, still gzipped, with `Content-Encoding:
gzip`, so clients' HTTP stacks decompress it. It refuses a build much smaller than
the one it replaces. Publishing is a prod change and the maintainer's to make:

```bash
python3 build_place_registry.py publish --bucket logjam-topo-jobs
curl -s https://tiles.logjam.earth/master/places/v1/latest.json
```

After changing the file's shape, regenerate the fixture both sides test
against and bump `FORMAT` in `build_place_registry.py` and
`PLACE_REGISTRY_FORMAT` in `shared/src/placeRegistry.ts`:

```bash
REGENERATE_FIXTURE=1 python3 -m unittest tests.test_place_registry
(cd .. && npm run format)
```

---

## Refreshing the fire history

`build_fire_history.py` turns NPWS Fire History into two files from one read:
the most-recent-fire-year raster the vegetation pass marks burnt ground from
(`fire/fire_history_year.tif` in the topo bucket, with its legend beside it),
and the Fire history overlay's vector archive (`NSW_REGION.terrain.fire.archivePath` in
`shared/src/regions.ts`), which holds each area once, with its most recent
fire's year, month and type. A scheduled ECS task runs `publish` monthly; these
commands are for trying a change by hand, from `topo/`, in the worker image:

```bash
docker compose run --rm topo python3 /app/build_fire_history.py fetch /output/fire.geojson
docker compose run --rm topo python3 /app/build_fire_history.py build \
  --input /output/fire.geojson --output /output/fire/fire_history_year.tif
docker compose run --rm topo python3 /app/build_fire_history.py overlay \
  --input /output/fire.geojson --output /output/fire/nsw-fire-history.pmtiles
pmtiles show output/fire/nsw-fire-history.pmtiles   # zoom 8 to 12, bounds are NSW
```

`fetch` pages through NPWS's ArcGIS map service (SEED's download package
refuses a script) into one GeoJSON file and stops with an error unless it got
every polygon the service counts. `build` also takes SEED's shapefile.
In November 2026 the service held 38,238 polygons: `fetch` took six minutes
for a 310 MB file, `build` one minute at a 760 MB peak, for a 2.8 MB raster.

`overlay` reads `fetch`'s file only: SEED's shapefile has no `FireType` or
`OBJECTID`. In November 2026 it took two and a half minutes at a 570 MB peak to
flatten 23,172 dated fires into 17,434 areas, for a 12 MB archive. At z12,
4,000 random points in four boxes read the same fire from the tiles as from
the source.

`publish` does all three, then uploads the raster, the archive and the legend,
unless the service's polygon count and latest dates match those in the
published legend and that legend records the archive.
Publishing is a prod change and the maintainer's to make; the vegetation pass
reads the new raster from the next job on, with no deploy. Run it from a host
with GDAL, boto3 and prod AWS credentials, or start the ECS task
`logjam-fire-history` with `aws ecs run-task` as the slope archive's
recipe above does:

```bash
python3 build_fire_history.py publish --bucket logjam-topo-jobs
```

The Fire history overlay draws from the archive `publish` writes, so it has
nothing to show until `publish` has run once; the schedule runs it on the 5th
of the month.

---

## Refreshing the coverage overlay

`build_coverage.py` turns the ACCC's mobile coverage maps into the Coverage
overlay's archive (`NSW_REGION.terrain.coverage.archivePath` in `shared/src/regions.ts`).
For each of Telstra, Optus and TPG it holds where a phone works in the hand
outdoors, works only with an external antenna, or has no predicted coverage,
over the land of the NSW box. Its docstring says which of the release's maps
count for each carrier, and why. A scheduled ECS task runs `publish` monthly;
these commands are for trying a change by hand, from `topo/`, in the worker
image:

```bash
docker compose run --rm topo python3 /app/build_coverage.py fetch /output/coverage
docker compose run --rm topo python3 /app/build_coverage.py build \
  /output/coverage /output/coverage/nsw-coverage.pmtiles
pmtiles show output/coverage/nsw-coverage.pmtiles   # zoom 12 alone, bounds are the NSW box
```

`fetch` asks data.gov.au's CKAN API for the release and downloads the latest
year's maps and the ABS coastline: 21 maps and 4.3 GB for the 2026 release.
`build` stops if a carrier lacks an Outdoor or an Ext Ant map that year, or a
map has nothing in the NSW box. On the 2026 release it took 44 minutes on 4
cores under a 4 GB cap, for a 70 MB archive of z12 alone; a 40 km box of it
is a 346 KB clip. Of 4,800 random points in four boxes (Blue Mountains, Budawangs,
Kosciuszko, Western Division), 98% read the same level from the z12 tiles as
from the source polygons, and every other one was within 26 m of a source
edge, under one grid cell.

`publish` does both, then uploads the archive and its state
(`master/coverage/nsw-coverage.json`), unless the latest year's maps are the
ones that state lists. Publishing is a prod change and the maintainer's to
make; the clients read the new archive with no deploy. Run it from a host with
GDAL, boto3 and prod AWS credentials, or start the ECS task `logjam-coverage`
with `aws ecs run-task` as the slope archive's recipe above does:

```bash
python3 build_coverage.py publish --bucket logjam-topo-jobs
```

---

## Building the weather overlay

`build_weather.py` cuts NSW out of Open-Meteo's ECMWF IFS grids and writes
the Weather overlay's files (`WeatherMapFile` in `shared/src/weatherMap.ts`):
per step of the forecast, rain, temperature, wind and gusts as terrarium
PMTiles at z5, five rain totals either side of the build hour, and the wind
arrows. Why a job, and why Open-Meteo's own GPL-2.0-only reader is allowed in
this image and nowhere else: [ADR 0049](../docs/decisions/0049-the-weather-overlay-is-public-files-cut-from-open-meteos-grids-by-a-job.md).
A scheduled ECS task runs `run` hourly; to try a change by hand, from `topo/`,
in the worker image:

```bash
docker compose run --rm topo python3 /app/build_weather.py build /output/weather
pmtiles show output/weather/runs/*/rain/000.pmtiles   # zoom 5, four tiles, bounds BOX
```

`build` reads the latest complete run whatever is published (`OUT` must be new
or empty), about 270 MB
in range requests (105 steps of five variables, and 168 past hours of rain),
and took 7 minutes on a laptop for about 12 MB of files. `run` does the same
only when the run is newer than `master/weather/v1/latest.json`, uploads the
run's folder, then the manifest, and deletes every run folder but the new one
and the one before. Publishing is a prod change and the maintainer's to make:
start the ECS task `logjam-weather` with `aws ecs run-task` as the slope
archive's recipe above does.

---

## Troubleshooting

**`pdal: command not found`**
Install PDAL: `sudo apt-get install pdal`

**Out of memory during PDAL**
Reduce the number of LAZ files processed at once, or increase the Docker memory
limit in `docker-compose.yml`.

**`pipeline.py` exits with its left-out code (`worker_common.py`)**
The pass ran out of memory, so the vegetation layer was left out
([Memory](#memory)). Give the container more memory, or use a narrower area.
