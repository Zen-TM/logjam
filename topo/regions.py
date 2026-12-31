"""The regions topo/ knows, read from regions.json.

regions.json is written from shared/src/regions.ts (`npm run topo-regions` in
shared/), so a worker never parses TypeScript. Its regions are in the order of
`REGIONS` there, which is the order `region_at` tries them. A region marked
`"sim": true` is a made-up one for the dev stack: it is ignored unless
SIM_REGIONS=1, and a prod runtime that sets SIM_REGIONS=1 stops at import, as
the API stops at start (tests/test_regions.py).
"""

import json
import os
from pathlib import Path

REGIONS_FILE = Path(__file__).with_name("regions.json")

# The archives an area export reads; a region without all of them is no export
# region (`export_region`, `EXPORT_ARCHIVES` in shared/src/areaExport.ts).
EXPORT_ARCHIVES = ("heights", "slope", "contours")

# The database hosts and environment variables api/src/lib/runtime.ts reads,
# bar NODE_ENV (tests/test_regions.py `TestRuntimeParity` holds them equal).
LOCAL_DB_HOSTS = {"localhost", "127.0.0.1", "host.docker.internal", "postgres"}
RUNTIME_SIGNALS = (
    "AWS_EXECUTION_ENV",
    "ECS_CONTAINER_METADATA_URI_V4",
    "AWS_LAMBDA_FUNCTION_NAME",
)


def prod_runtime(env) -> bool:
    """Whether `env` looks like a prod worker: any one signal is enough.

    The signals api/src/lib/runtime.ts reads, bar NODE_ENV: no worker's task
    definition sets it, so an unset one cannot mean prod here.
    """
    return (
        env.get("LOGJAM_RUNTIME") == "prod"
        or any(env.get(name) for name in RUNTIME_SIGNALS)
        or env.get("DB_HOST", "") not in LOCAL_DB_HOSTS | {""}
    )


def sim_regions_on(env=None) -> bool:
    env = os.environ if env is None else env
    if env.get("SIM_REGIONS") != "1":
        return False
    if prod_runtime(env):
        raise RuntimeError("SIM_REGIONS=1 refused: this is a prod runtime")
    return True


def _load(key: str = "regions") -> list:
    with open(REGIONS_FILE, encoding="utf-8") as f:
        every = json.load(f)[key]
    on = sim_regions_on()
    return [r for r in every if on or not r.get("sim")]


REGIONS = _load()


# Where the heights archive as it was built is kept once `margin_fill.py` has
# filled the one at `archivePath`: the same key under this prefix, in the topo
# bucket. A sharpened area's contours are filled from it (sharpen.py).
AS_BUILT_PREFIX = "as-built/"


def as_built_path(archive_path: str) -> str:
    return AS_BUILT_PREFIX + archive_path


def world() -> dict:
    """The world the regions are drawn over: the simulated one with
    SIM_REGIONS=1, else prod's (`WORLD` in shared/src/regions.ts). Both are in
    regions.json, as `worlds`, because the fill checks the archive it is given
    against the one declared."""
    return _load("worlds")[-1]


def world_fill_credit(
    region: dict, world_region=None, layer: str = "heights"
) -> "str | None":
    """The credit of the world's heights where `region`'s `layer` archive
    ("heights", "slope" or "contours") holds them past its own data: set where
    the region declares that archive filled (`margin`) and the world declares
    heights, else None. `worldFillCredit` in
    shared/src/regions.ts is the same rule (tests/test_regions.py
    `TestWorldFillCredit`)."""
    theirs = (world_region or world())["terrain"].get("heights")
    mine = region["terrain"].get(layer)
    if not theirs or not mine or not mine.get("margin"):
        return None
    return theirs["credit"]


def region(region_id: str) -> dict:
    """The region with this id; KeyError where there is none (or it is simulated and off)."""
    for r in REGIONS:
        if r["id"] == region_id:
            return r
    raise KeyError(region_id)


def region_at(lon: float, lat: float, regions=None):
    """The first of `regions` (this module's, when not given) whose border
    holds the point, or None."""
    from shapely.geometry import Point, Polygon

    point = Point(lon, lat)
    for r in REGIONS if regions is None else regions:
        if any(Polygon(ring).covers(point) for ring in r["borders"]):
            return r
    return None


def region_of_area(coverage, regions=None):
    """The region a sharpened area is filled from and credited to: the one
    holding the centre of its (west, south, east, north) box, or None.
    `regionOfArea` in shared/src/regions.ts is the same test, for a client
    crediting the area later (tests/test_regions.py `TestRegionOfArea` reads
    the cases its test reads)."""
    west, south, east, north = coverage
    return region_at((west + east) / 2, (south + north) / 2, regions)


def export_region(bbox, regions=None):
    """The region an area export reads its archives from: the one holding the
    centre of the (west, south, east, north) box, else the first touching it,
    among those that declare every `EXPORT_ARCHIVES`, or None. `areaExportRegion` in
    shared/src/areaExport.ts is the same choice, so the API's grid and the
    worker's archives come from one region (tests/test_regions.py
    `TestExportRegion` reads the cases its test reads)."""
    from shapely.geometry import Polygon
    from shapely.geometry import box as box_polygon

    west, south, east, north = bbox
    exporting = [
        r
        for r in (REGIONS if regions is None else regions)
        if all(r["terrain"].get(layer) for layer in EXPORT_ARCHIVES)
    ]
    found = region_at((west + east) / 2, (south + north) / 2, exporting)
    if found:
        return found
    cover = box_polygon(west, south, east, north)
    for r in exporting:
        if any(Polygon(ring).intersects(cover) for ring in r["borders"]):
            return r
    return None
