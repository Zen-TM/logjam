"""
area_export.py
--------------
An export of an area: a region's terrain over a box, as raw data for a GIS
(GeoTIFF, a zip of one file per layer with CREDITS.txt, or one GeoPackage), or
as a styled map for an offline map app (one MBTiles, `render_mbtiles`).

Everything is read from the published archives, never the source sheets, so a
file holds the numbers the map, the slope readout and Logjam GPS read. The
archives are the ones of the region the box is exported from
(`regions.export_region`; the worker names them with `region_keys`):

- heights: the region's heights archive at its deepest zoom (z15 in NSW),
  Float32 metres;
- slope: its slope archive at the same zoom, whole degrees (ADR 0039);
- hillshade: `gdaldem hillshade` over the exported heights;
- contours: the statewide build's own recipe (heights averaged to 10 m, a line
  at the region's `contourSpec` spacing, in its unit: every 10 m in NSW, every
  40 ft in simulated Utah) run over the exported heights, so the lines match the
  map's and come out whole instead of cut at every tile edge.

Rasters are warped once into the grid of that region (the API names its EPSG
on the job: MGA in NSW, NZTM in New Zealand, a UTM zone where no region is), at
the cell `export_zoom` picks, 5 m where neither the archive nor a public LiDAR
block goes past z15: in web mercator a GIS computing slope from the heights
would be off by 1/cos(latitude). The tiles are first written into one tiled GeoTIFF on disk,
so memory stays flat however large the box: GDAL warps it in chunks.

Inside a sharpened area the user may read (ADR 0040), the API names the area
and its place in the router's order (`sourceJobIds`, decided at submit). A
GeoTIFF or GeoPackage adds the area's own rasters, at its own cell, cut to its
survey's footprint: the 5 m files stay whole, and the area's sit beside them.
An MBTiles draws each tile from the one archive the map would
(`tile_archive`), down to the area's zmax.

Public LiDAR blocks (`lidar_blocks`, shared/src/lidarBlocks.ts) are areas too,
but public ones: they go into the region's own files, over its 5 m, so every
layer drawn from heights or slope has the finer ground, at the cell a deeper
region would get (`export_zoom`). Each block level is one mosaic, warped over
the 5 m one, so a block's gap or edge shows the 5 m beneath, not a hole.

An MBTiles stays in web mercator, where its tiles are. Its contours are the
statewide contour archive's own lines, the ones the map draws, read a tile at
a time: recut from the heights, a 100 km box is ~60 M vertices, and the
renderer would hold them all in each process.
"""

from __future__ import annotations

import gzip
import io
import json
import logging
import math
import re
import shutil
import subprocess
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np
from osgeo import gdal, osr
from PIL import Image
from pmtiles.reader import Reader
from pmtiles.tile import (
    deserialize_directory,
    deserialize_header,
    find_tile,
    zxy_to_tileid,
)

import regions
from build_nsw_dem import (
    CONTOUR_CELL_M,
    CONTOUR_LAYER,
    CONTOUR_ZOOMS,
    FETCH_THREADS,
    HALF_WORLD_M,
    NODATA,
    SLOPE_NODATA,
    ZMAX,
    contour_height,
    contour_step,
    tile_bounds_3857,
    tile_range,
)
from build_nsw_dem import write_mosaic as _write_mosaic
from pipeline import (
    COMPOSITE_LAYER_ORDER,
    HILLSHADE_DEFAULTS,
    TILE_SIZE,
    _parse_rgba_hex,
    create_mbtiles,
    finalise_bounds,
    insert_tile,
    render_contours_tile,
    tile_to_bbox,
    tiles_for_bbox,
)
from regions import EXPORT_ARCHIVES
from renderers.tile_compose import (
    _composite_workers,
    _vector_style_to_render_settings,
)

gdal.UseExceptions()
log = logging.getLogger("export_worker.area")

# shared/src/areaExport.ts declares these too (tests/test_area_export.py).
LAYERS = ("heights", "slope", "hillshade", "contours")
FORMATS = ("geotiff", "gpkg", "mbtiles")
# A GeoTIFF is rasters only: contours go in a GeoPackage. An MBTiles is a
# picture of the map, with no heights to draw.
LAYERS_BY_FORMAT = {
    "geotiff": ("heights", "slope", "hillshade"),
    "gpkg": LAYERS,
    "mbtiles": ("slope", "hillshade", "contours"),
}
# An MBTiles from where the box is a few tiles to past the 5 m terrain's z15,
# the zooms an offline map app shows a trail map at.
MBTILES_ZOOMS = (11, 16)
CONTOUR_ZMAX = max(zmax for _, zmax in CONTOUR_ZOOMS.values())
CELL_M = 5
# The cell of a zoom finer than z15: ~2 m at z16 and ~1 m at z17 at the
# latitudes of the regions, the cells topo/sharpen.py `zoom_for_cell` makes each
# zoom from (tests/test_area_export.py `AreaCells`). An area's own, and a
# region's when its archives go deeper than z15.
AREA_CELL_M = {16: 2, 17: 1}
# The longest side of a box, in km, shared/src/areaExport.ts
# AREA_EXPORT_MAX_SIDE_KM (tests/test_area_export.py `SyncWithShared`).
MAX_SIDE_KM = 100
# The most cells a grid finer than 5 m may hold: those of the longest box at 5 m
# (`export_zoom`).
MAX_CELLS = (MAX_SIDE_KM * 1000 // CELL_M) ** 2
# shared/src/sharpen.ts TERRAIN_ROUTED_FROM (tests/test_area_export.py).
ROUTED_FROM = {"heights": 15, "slope": 15, "contours": 14}
# The list of public LiDAR blocks in the topo bucket, and what stands for them
# in a job's `source_job_ids`, where the API ranked them among the user's areas
# (shared/src/lidarBlocks.ts; tests/test_area_export.py `SyncWithShared`).
LIDAR_DIR = "master/lidar/v1"
LIDAR_INDEX_KEY = f"{LIDAR_DIR}/index.json"
LIDAR_MARKER = "lidar"


class AreaExportError(Exception):
    """An area export that failed; the message is for the log only."""


class AreaOutsideTerrain(AreaExportError):
    """No tiles of the region's archives in the box: the API checks the box
    against the regions' borders, drawn a little outside the real ones, so a
    box just over one gets this far. `SENTENCE` is what the owner reads, the
    API's areaExportOutsideTerrain() (tests/test_area_export.py)."""

    SENTENCE = "Terrain isn't available for that area. Choose an area where it is."


Bbox = Tuple[float, float, float, float]  # west, south, east, north (degrees)
GetBytes = Callable[[int, int], bytes]


def mga_epsg(lon: float) -> int:
    """GDA2020 / MGA for the zone a longitude falls in (zone 55 is EPSG:7855).
    A job an older API queued names no grid and falls back to this."""
    return 7800 + int((lon + 180) // 6) + 1


def plan(layers: Sequence[str]) -> Dict[str, bool]:
    """Which steps a set of layers needs: hillshade and contours are made
    from the heights, so asking for either reads the heights archive."""
    wanted = set(layers)
    return {
        "heights": bool(wanted & {"heights", "hillshade", "contours"}),
        "slope": "slope" in wanted,
        "hillshade": "hillshade" in wanted,
        "contours": "contours" in wanted,
    }


def _listed(layers: Sequence[str]) -> str:
    names = [l for l in LAYERS if l in layers]
    listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    return f"{listed[0].upper()}{listed[1:]}"


def credit_line(layers: Sequence[str], attribution: str) -> str:
    """One credit for every layer in the file, from the heights archive's own
    attribution ("Derived from the NSW 5 m … extracted October 2026 …"): each
    layer is derived from the same DEM, and the archive knows its extract date.
    """
    return f"{_listed(layers)}: {attribution[0].lower()}{attribution[1:]}"


def area_credit_line(layers: Sequence[str], credit: str) -> str:
    """An area's survey credit ("Elevation: derived from a LiDAR survey …")
    for the layers drawn from it, worded as the GeoPDF words it
    (shared/src/terrain.ts `terrainCredit`)."""
    return re.sub(r"^Elevation", _listed(layers), credit)


def margin_credit(
    region: dict, layers: Sequence[str], world_region: Optional[dict] = None
) -> Optional[str]:
    """The world's heights credit, for every layer drawn from the heights, slope
    or hillshade of a region whose archives are filled (ADR 0055): whatever the
    box, since filled water and holes lie inside the borders too and the export
    cannot tell which of its pixels were filled. Contours are never credited to
    the world (`filled_borders` cuts their lines at the borders). None where
    the archive is not filled, the world declares no heights, or only contours
    are asked (tests/test_area_export.py `TestMarginCredit`)."""
    line = regions.world_fill_credit(region, world_region)
    # A hillshade is the heights' pixels; a slope is filled only if declared.
    held = [
        l
        for l in layers
        if l != "contours"
        and regions.world_fill_credit(
            region, world_region, "slope" if l == "slope" else "heights"
        )
    ]
    return area_credit_line(held, line) if line and held else None


def filled_borders(region: dict) -> Optional[List[List[List[float]]]]:
    """The region's borders (rings of lon, lat) when its heights archive is
    filled past them (declares `margin`), else None: where a GeoPackage's
    contours are cut (`make_layers`)."""
    heights = region["terrain"].get("heights") or {}
    return region["borders"] if heights.get("margin") else None


@dataclass(frozen=True)
class Area:
    """A sharpened area an export reads (shared/src/sharpen.ts `SharpenedArea`)
    with its archive keys and its survey's footprint."""

    id: str
    zmax: int
    tiles15: Tuple[int, int, int, int]
    coverage: Bbox
    credit: str
    keys: Dict[str, Optional[str]]
    footprint: Optional[dict]
    # A public LiDAR block (`lidar_blocks`).
    public: bool = False

    @property
    def contours(self) -> bool:
        return self.keys.get("contours") is not None


def area_from(row: dict) -> Optional[Area]:
    """An area from a completed job's row, as the API's `sharpenedAreaFrom`
    reads it, or None for a row that is not one. Each key must lie under the
    job's own outputs, so a bad row can never point the worker at another
    object (tests/test_area_export.py `AreaFrom`)."""
    r = row.get("sharpen")
    if isinstance(r, str):
        r = json.loads(r)
    if not isinstance(r, dict) or r.get("v") != 1:
        return None
    keys = r.get("keys") if isinstance(r.get("keys"), dict) else {}

    def own(key: object) -> bool:
        return isinstance(key, str) and key.startswith(f"outputs/{row['id']}/")

    tiles15, coverage = r.get("tiles15"), r.get("coverage")
    if (
        r.get("zmax") not in AREA_CELL_M
        or not (isinstance(tiles15, list) and len(tiles15) == 4)
        or not all(isinstance(t, int) for t in tiles15)
        or not (isinstance(coverage, list) and len(coverage) == 4)
        or not all(isinstance(c, (int, float)) for c in coverage)
        or not isinstance(r.get("credit"), str)
        or not own(keys.get("heights"))
        or not own(keys.get("slope"))
        or (keys.get("contours") is not None and not own(keys.get("contours")))
    ):
        return None
    footprint = row.get("footprint")
    if isinstance(footprint, str):
        footprint = json.loads(footprint)
    return Area(
        id=row["id"],
        zmax=r["zmax"],
        tiles15=tuple(tiles15),
        coverage=tuple(coverage),
        credit=r["credit"],
        keys={k: keys.get(k) for k in ("heights", "slope", "contours")},
        footprint=footprint if isinstance(footprint, dict) else None,
    )


def lidar_blocks(index: object) -> Optional[List[Area]]:
    """The blocks of a parsed index, or None: `parseLidarIndex` and
    `lidarBlockAreas` (shared/src/lidarBlocks.ts), as strict. Both sides read
    shared/src/__fixtures__/lidar-index.json
    (tests/test_area_export.py `LidarIndex`)."""
    if not isinstance(index, dict) or index.get("v") != 1:
        return None
    built, credit = index.get("built"), index.get("credit")
    surveys, rows = index.get("surveys"), index.get("blocks")
    try:
        datetime.fromisoformat(built)
    except (TypeError, ValueError):
        return None
    if not (
        isinstance(credit, str)
        and credit
        and isinstance(surveys, str)
        and re.fullmatch(r"surveys-[0-9a-f]+\.pmtiles", surveys)
        and isinstance(rows, list)
    ):
        return None
    blocks: Dict[Tuple[int, int], Area] = {}
    for row in rows:
        if not isinstance(row, dict):
            return None
        x, y, rev = row.get("x"), row.get("y"), row.get("rev")
        zmax, contours = row.get("zmax"), row.get("contours")
        captured = row.get("captured", "")
        if not (
            all(type(n) is int and 0 <= n < 4096 for n in (x, y))
            and isinstance(rev, str)
            and re.fullmatch(r"[0-9a-f]{8}", rev)
            and zmax in (16, 17)
            and (
                captured is None
                or (
                    isinstance(captured, str)
                    and re.fullmatch(r"\d{4}(0[1-9]|1[0-2])", captured)
                )
            )
            and isinstance(contours, bool)
            and (x, y) not in blocks
        ):
            return None
        key = f"{LIDAR_DIR}/{x}-{y}-{rev}"
        tiles15 = (8 * x, 8 * y, 8 * x + 7, 8 * y + 7)
        west, south, east, north = tile_to_bbox(x, y, 12)
        blocks[(x, y)] = Area(
            id=f"b-{x}-{y}-{rev}",
            zmax=zmax,
            tiles15=tiles15,
            coverage=(west, south, east, north),
            credit=credit,
            keys={
                "heights": f"{key}/heights.pmtiles",
                "slope": f"{key}/slope.pmtiles",
                "contours": f"{key}/contours.pmtiles" if contours else None,
            },
            footprint=None,
            public=True,
        )
    return list(blocks.values())


def tile_archive(
    areas: Sequence[Area],
    layer: str,
    z: int,
    x: int,
    y: int,
    statewide_max: int,
) -> Union[str, Area]:
    """`terrainTileArchive` (shared/src/sharpen.ts) over areas already in the
    router's order, which the API gave them: the one archive a tile is read
    from, "statewide", or "absent". `statewide_max` is the deepest zoom of the
    region's own archive (`region_top_zoom`). It holds the same edges as
    sharpen.test.ts (tests/test_area_export.py `TileArchive`)."""
    start = ROUTED_FROM[layer]
    if z < start:
        return "statewide"
    up, shift = 15 - start, z - start
    for area in areas:
        if layer == "contours" and not area.contours:
            continue
        x0, y0, x1, y1 = (t >> up for t in area.tiles15)
        if x0 <= x >> shift <= x1 and y0 <= y >> shift <= y1:
            if layer == "contours":
                return area
            return area if z <= area.zmax else "absent"
    if layer == "contours":
        return "statewide"
    return "statewide" if z <= max(start, statewide_max) else "absent"


def region_keys(region: dict) -> Dict[str, str]:
    """The archive keys an export reads from a region `export_region` picked."""
    return {layer: region["terrain"][layer]["archivePath"] for layer in EXPORT_ARCHIVES}


def region_top_zoom(region: dict) -> int:
    """The deepest zoom the region's heights and slope archives share."""
    terrain = region["terrain"]
    return min(terrain["heights"]["sampleZoom"], terrain["slope"]["maxzoom"])


def export_zoom(top: int, bbox: Bbox) -> Tuple[int, int]:
    """The zoom an export reads the region's heights and slope at, and its
    cell: the deepest of the region's own (z16 and z17 are ~2 m and ~1 m)
    whose grid over the box holds no more cells than the longest box does at
    5 m, else z15 and 5 m. A box of 100 km at 1 m would be 25 times the file
    the export task is sized for. An archive that ends at z15 always gives
    z15 and 5 m (tests/test_area_export.py `NswExportUnchanged`)."""
    west, south, east, north = bbox
    area_m2 = (
        (east - west)
        * 111320
        * math.cos(math.radians((south + north) / 2))
        * (north - south)
        * 110570
    )
    for zoom in sorted(AREA_CELL_M, reverse=True):
        if zoom <= top and area_m2 / AREA_CELL_M[zoom] ** 2 <= MAX_CELLS:
            return zoom, AREA_CELL_M[zoom]
    return min(top, ZMAX), CELL_M


def grid_extent(bbox: Bbox, epsg: int, cell: int = CELL_M) -> Tuple[Bbox, Bbox]:
    """The rectangle in the grid `epsg` that a box is warped to, on the cell's
    grid, and that rectangle's own lon/lat bounds. The box is rotated in the
    grid, so the rectangle reaches past it at the corners: the mosaic covers
    the lon/lat bounds, or those corners come out no-data."""
    wgs84, grid = osr.SpatialReference(), osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    grid.ImportFromEPSG(epsg)
    for srs in (wgs84, grid):
        srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    xmin, ymin, xmax, ymax = osr.CoordinateTransformation(wgs84, grid).TransformBounds(
        *bbox, 21
    )
    rect = (
        math.floor(xmin / cell) * cell,
        math.floor(ymin / cell) * cell,
        math.ceil(xmax / cell) * cell,
        math.ceil(ymax / cell) * cell,
    )
    around = osr.CoordinateTransformation(grid, wgs84).TransformBounds(*rect, 21)
    return rect, tuple(around)


def s3_ranges(s3, bucket: str, key: str) -> GetBytes:
    def get_bytes(offset: int, length: int) -> bytes:
        try:
            return s3.get_object(
                Bucket=bucket, Key=key, Range=f"bytes={offset}-{offset + length - 1}"
            )["Body"].read()
        except Exception as e:
            # botocore's text holds the URL, and a block's key is its tile. The
            # worker logs this error with its traceback, hence `from None`.
            raise AreaExportError(f"archive read: {type(e).__name__}") from None

    return get_bytes


class Archive:
    """A PMTiles archive read by byte ranges. `pmtiles.Reader.get` reads and
    parses the header and each directory again for every tile, in Python,
    which held a 150 km box past an hour; here each is parsed once."""

    def __init__(self, get_bytes: GetBytes):
        self._get_bytes = get_bytes
        self._header = deserialize_header(get_bytes(0, 127))
        # A chunk of tiles walks a few rows of the box, a few leaves each.
        self._directory = lru_cache(maxsize=128)(
            lambda offset, length: deserialize_directory(get_bytes(offset, length))
        )

    def metadata(self) -> dict:
        return Reader(self._get_bytes).metadata()

    def get(self, z: int, x: int, y: int) -> Optional[bytes]:
        tile_id = zxy_to_tileid(z, x, y)
        header = self._header
        offset, length = header["root_offset"], header["root_length"]
        for _ in range(4):  # the format's deepest directory
            entry = find_tile(self._directory(offset, length), tile_id)
            if entry is None:
                return None
            if entry.run_length > 0:
                return self._get_bytes(
                    header["tile_data_offset"] + entry.offset, entry.length
                )
            offset = header["leaf_directory_offset"] + entry.offset
            length = entry.length
        return None


def write_mosaic(
    reader: Archive,
    bbox: Bbox,
    path: Path,
    kind: str,
    attribution: str,
    zoom: int = ZMAX,
) -> None:
    """`build_nsw_dem.write_mosaic`, refusing a box the archive has no tiles in."""
    if _write_mosaic(reader, bbox, path, kind, attribution, zoom) == 0:
        raise AreaOutsideTerrain(f"no {kind} tiles in the box")


class BlockTiles:
    """One layer of several blocks as one archive: each tile from the block
    whose z12 tile holds it."""

    def __init__(self, blocks: Sequence["AreaSource"], layer: str):
        self._at = {
            (a.tiles15[0] >> 3, a.tiles15[1] >> 3): Archive(archives[layer])
            for a, archives in blocks
        }

    def get(self, z: int, x: int, y: int) -> Optional[bytes]:
        block = self._at.get((x >> (z - 12), y >> (z - 12)))
        return block.get(z, x, y) if block else None


def block_mosaics(
    blocks: Sequence["AreaSource"],
    layer: str,
    bbox: Bbox,
    work: Path,
    attribution: str,
    zoom: int,
) -> List[Path]:
    """The blocks' tiles over the box, as mosaics to warp over the region's:
    one for each level they are read at (a 2 m block has no z17), the finest
    last."""
    paths = []
    for level in sorted({min(a.zmax, zoom) for a, _ in blocks}):
        at = [(a, arch) for a, arch in blocks if min(a.zmax, zoom) == level]
        paths.append(work / f"{layer}-lidar-{level}.tif")
        _write_mosaic(BlockTiles(at, layer), bbox, paths[-1], layer, attribution, level)
    return paths


def composite_3857(
    base: Path,
    over: Sequence[Path],
    out: Path,
    bbox: Bbox,
    zoom: int,
    resampling: str,
) -> Path:
    """`base` with `over` on it, as one web-mercator mosaic of the box's tiles
    at `zoom`, for an MBTiles to be drawn from. `base` itself with nothing
    over it."""
    if not over:
        return base
    x0, y0, x1, y1 = tile_range(bbox, zoom)
    west, south0, east0, north = tile_bounds_3857(zoom, x0, y0)
    span = east0 - west
    south = north - (y1 - y0 + 1) * span
    east = west + (x1 - x0 + 1) * span
    run(
        "gdalwarp", "-q", "-overwrite",
        "-te", str(west), str(south), str(east), str(north),
        "-tr", str(span / 256), str(span / 256),
        "-r", resampling, "-multi", "-wm", "512",
        "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE", "-co", "BIGTIFF=IF_SAFER",
        str(base), *map(str, over), str(out),
    )  # fmt: skip
    for path in (base, *over):
        path.unlink()
    return out


def run(*command: str, stderr_in_error: bool = True) -> None:
    """Raises with GDAL's stderr for the log. A warp with a cutline drops it
    (`warp_to_grid` passes `stderr_in_error=False`): GDAL quotes a bad
    geometry's coordinates there, and the log never carries a place
    (tests/test_area_export.py `CutlineErrors`)."""
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        detail = f": {result.stderr.strip()}" if stderr_in_error else ""
        raise AreaExportError(f"{command[0]} failed{detail}")


def warp_to_grid(
    source: Path,
    out: Path,
    rect: Bbox,
    epsg: int,
    resampling: str,
    cell: int = CELL_M,
    cutline: Optional[Path] = None,
    over: Sequence[Path] = (),
) -> None:
    """`over` lies on `source`, each where it has a value. `cutline` clears what lies outside it: an area's 5 m fill around its
    survey."""
    cut = ("-cutline", str(cutline)) if cutline else ()
    run(
        "gdalwarp", "-q", "-overwrite",
        "-t_srs", f"EPSG:{epsg}",
        "-te", *map(str, rect),
        "-tr", str(cell), str(cell),
        *cut,
        "-r", resampling,
        "-multi", "-wo", "NUM_THREADS=ALL_CPUS", "-wm", "512",
        "-of", "COG",
        "-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=YES",
        "-co", "BIGTIFF=IF_SAFER", "-co", "NUM_THREADS=ALL_CPUS",
        str(source), *map(str, over), str(out),
        stderr_in_error=cutline is None,
    )  # fmt: skip


def border_geojson(borders: Sequence) -> str:
    """The rings as one MultiPolygon in lon/lat, which GDAL reprojects to the
    grid it cuts."""
    rings = [[*r, r[0]] if r[0] != r[-1] else list(r) for r in borders]
    return json.dumps(
        {"type": "MultiPolygon", "coordinates": [[ring] for ring in rings]}
    )


@dataclass
class Made:
    rasters: Dict[str, Path]
    contours: Optional[Path]
    credit: str
    # Where the files go in the download: "" for the statewide 5 m ones,
    # "sharpened-1" and on for each area's.
    name: str = ""
    # Its line in CREDITS.txt, when not `credit`: an area's own, since the
    # 5 m line its files also carry is listed once already.
    listed: Optional[str] = None


def make_layers(
    archives: Dict[str, GetBytes],
    bbox: Bbox,
    layers: Sequence[str],
    work: Path,
    *,
    epsg: Optional[int] = None,
    zoom: int = ZMAX,
    cell: int = CELL_M,
    cutline: Optional[Path] = None,
    credit: Optional[str] = None,
    world_credit: Optional[str] = None,
    borders: Optional[Sequence] = None,
    blocks: Sequence["AreaSource"] = (),
    block_zoom: int = ZMAX,
    spec: dict,
) -> Made:
    """Every requested layer as a file in the grid `epsg`, in `work`: the
    region's, at `zoom` and `cell` (z15 and 5 m by default), or an area's at its
    own, cut to its survey. Contours are cut to `spec`, the region's
    `contourSpec`, and to `borders` when given (`filled_borders`): the heights
    past them are the world's (ADR 0055), and the lines come from the region's
    own data alone. `blocks` lie over the region's, read to `block_zoom`."""
    steps = plan(layers)
    if epsg is None:
        epsg = mga_epsg((bbox[0] + bbox[2]) / 2)
    heights_reader = Archive(archives["heights"])
    if credit is None:
        attribution = heights_reader.metadata().get("attribution")
        if not attribution:
            raise AreaExportError("the heights archive carries no attribution")
        credit = " ".join(
            [
                credit_line(layers, attribution),
                *([world_credit] if world_credit else []),
                *([area_credit_line(layers, blocks[0][0].credit)] if blocks else []),
            ]
        )
    rect, around = grid_extent(bbox, epsg, cell)
    rasters: Dict[str, Path] = {}

    if steps["heights"]:
        mosaic = work / "heights-3857.tif"
        write_mosaic(heights_reader, around, mosaic, "heights", credit, zoom)
        over = block_mosaics(blocks, "heights", around, work, credit, block_zoom)
        rasters["heights"] = work / "heights.tif"
        warp_to_grid(
            mosaic, rasters["heights"], rect, epsg, "bilinear", cell, cutline, over
        )
        for path in (mosaic, *over):
            path.unlink()
    if steps["slope"]:
        mosaic = work / "slope-3857.tif"
        write_mosaic(Archive(archives["slope"]), around, mosaic, "slope", credit, zoom)
        over = block_mosaics(blocks, "slope", around, work, credit, block_zoom)
        rasters["slope"] = work / "slope.tif"
        warp_to_grid(mosaic, rasters["slope"], rect, epsg, "near", cell, cutline, over)
        for path in (mosaic, *over):
            path.unlink()
    if steps["hillshade"]:
        shade = work / "hillshade-raw.tif"
        rasters["hillshade"] = work / "hillshade.tif"
        run(
            "gdaldem", "hillshade", "-q", "-compute_edges",
            "-az", "315", "-alt", "45",
            "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE", "-co", "BIGTIFF=IF_SAFER",
            str(rasters["heights"]), str(shade),
        )  # fmt: skip
        # A COG cannot be reopened to add the credit, so it goes in on the copy.
        run(
            "gdal_translate", "-q", "-of", "COG",
            "-mo", f"TIFFTAG_COPYRIGHT={credit}",
            "-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=YES",
            "-co", "BIGTIFF=IF_SAFER", "-co", "NUM_THREADS=ALL_CPUS",
            str(shade), str(rasters["hillshade"]),
        )  # fmt: skip
        shade.unlink()
    contours = None
    if steps["contours"]:
        smooth = work / "heights-10m.tif"
        contours = work / "contours.gpkg"
        # The statewide build's recipe (build_nsw_dem.contours), which an
        # area's contours follow too: averaged to 10 m first, or the lines
        # follow every knob of the grid.
        smooth_cell = str(CONTOUR_CELL_M)
        edge = []
        if borders:
            # Filled water inside the borders is flat, so it draws no line.
            border_file = work / "borders.geojson"
            border_file.write_text(border_geojson(borders))
            edge = ["-cutline", str(border_file)]
        run(
            "gdalwarp", "-q", "-overwrite", "-tr", smooth_cell, smooth_cell,
            "-r", "average", *edge,
            "-co", "COMPRESS=DEFLATE", "-co", "BIGTIFF=IF_SAFER",
            str(rasters["heights"]), str(smooth),
            stderr_in_error=not borders,
        )  # fmt: skip
        feet = spec["unit"] == "ft"
        # A foot line is cut at its metre equivalent into a scratch layer and
        # written back in whole feet (`contour_height`).
        cut = work / "contours-raw.gpkg" if feet else contours
        run(
            "gdal_contour", "-q", "-a", "elev", "-i", contour_step(spec),
            "-snodata", str(NODATA), "-f", "GPKG", "-nln", "cont" if feet else "contours",
            *([] if feet else ["-lco", f"DESCRIPTION={credit}"]),
            str(smooth), str(cut),
        )  # fmt: skip
        if feet:
            run(
                "ogr2ogr", "-q", "-f", "GPKG", "-dialect", "SQLITE", "-nln", "contours",
                "-lco", f"DESCRIPTION={credit}",
                "-sql", f"select {contour_height(spec)} as elev, geom from cont",
                str(contours), str(cut),
            )  # fmt: skip
            cut.unlink()
        smooth.unlink()
    for name in [n for n in rasters if n not in layers]:
        rasters.pop(name).unlink()
    return Made(rasters=rasters, contours=contours, credit=credit)


DISCLAIMER = (
    "This is data derived from someone else's survey, and it may be wrong or "
    "out of date. Don't rely on it in place of your own navigation, judgement "
    "or rescue planning."
)


def package(mades: Sequence[Made], fmt: str, work: Path) -> Path:
    """The file the user downloads: the statewide files first, then each
    area's, named for it ("sharpened-1/heights.tif", "sharpened_1_heights")."""
    # Two areas extracted in the same month carry the same credit: once each.
    credits = "\n".join(dict.fromkeys(made.listed or made.credit for made in mades))
    if fmt == "geotiff":
        out = work / "logjam-area.zip"
        with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_STORED) as zf:
            # The rasters are compressed already.
            for made in mades:
                folder = f"{made.name}/" if made.name else ""
                for name, path in made.rasters.items():
                    zf.write(path, arcname=f"{folder}{name}.tif")
                    path.unlink()  # one copy of each raster on disk at a time
            zf.writestr("CREDITS.txt", f"{credits}\n\n{DISCLAIMER}\n")
        return out
    if fmt == "gpkg":
        out = work / "logjam-area.gpkg"
        for made in mades:
            prefix = f"{made.name.replace('-', '_')}_" if made.name else ""
            if made.contours is not None:
                if not out.exists() and not prefix:
                    made.contours.rename(out)
                else:
                    run(
                        "ogr2ogr", "-q", "-f", "GPKG", "-update",
                        "-nln", f"{prefix}contours",
                        "-lco", f"DESCRIPTION={made.credit}",
                        str(out), str(made.contours), "contours",
                    )  # fmt: skip
                    made.contours.unlink()
            for name, path in made.rasters.items():
                run(
                    "gdal_translate", "-q", "-of", "GPKG",
                    "-co", f"RASTER_TABLE={prefix}{name}",
                    "-co", f"RASTER_DESCRIPTION={made.credit}",
                    "-co", "APPEND_SUBDATASET=YES" if out.exists() else "APPEND_SUBDATASET=NO",
                    str(path), str(out),
                )  # fmt: skip
                path.unlink()
        return out
    raise AreaExportError(f"unknown area export format {fmt}")


Rgba = Tuple[int, int, int, int]


def slope_colours(bands: Sequence[dict]) -> List[Rgba]:
    """The colour of each whole degree (an index 0–255) for slope bands: a
    band takes fromDeg up to, not including, toDeg; every other value, the
    no-data 255 among them, is clear."""
    colours = [(0, 0, 0, 0)] * 256
    for band in bands:
        for deg in range(int(band["fromDeg"]), int(band["toDeg"])):
            colours[deg] = _parse_rgba_hex(band["colour"])
    return colours


# The shade gdaldem gives flat ground, 1 + 254 sin(sun altitude)
# (tests/test_area_export.py `HillshadeOfFlatGround`).
HILLSHADE_FLAT = round(1 + 254 * math.sin(math.radians(HILLSHADE_DEFAULTS["altitude"])))
HILLSHADE_MAX_ALPHA = 192


def hillshade_colours() -> List[Rgba]:
    """Each gdaldem shade (1–255) as a see-through overlay, so an app's
    basemap shows under it, as a GeoPDF's hillshade does. Flat ground is
    clear. Ground turned from the sun is black, and ground facing it white,
    more opaque the further its shade is from flat's. 0 is no-data, clear.
    The job pipeline's hillshade is an opaque sheet; this is not."""
    flat = HILLSHADE_FLAT

    def colour(v: int) -> Rgba:
        if v == 0 or v == flat:
            return (0, 0, 0, 0)
        if v < flat:
            return (0, 0, 0, round(HILLSHADE_MAX_ALPHA * (flat - v) / (flat - 1)))
        return (255, 255, 255, round(HILLSHADE_MAX_ALPHA * (v - flat) / (255 - flat)))

    return [colour(v) for v in range(256)]


def value_cog(source: Path, out: Path, nodata: int) -> None:
    """A Byte raster as a COG, its overviews for the low zooms."""
    run(
        "gdal_translate", "-q", "-a_nodata", str(nodata), "-of", "COG",
        "-co", "COMPRESS=DEFLATE", "-co", "BIGTIFF=IF_SAFER",
        "-co", "NUM_THREADS=ALL_CPUS",
        str(source), str(out),
    )  # fmt: skip


def styled_tile(cog: Path, colours: np.ndarray, z: int, x: int, y: int) -> Image.Image:
    """One tile of a Byte COG, value v drawn as colours[v] (a 256 x 4 table).
    The values are warped and then coloured, not the colours warped: GDAL's
    warp turns a clear colour opaque, and would blend two bands' colours at
    their edge."""
    lon_min, lat_min, lon_max, lat_max = tile_to_bbox(x, y, z)
    dataset = gdal.Warp(
        "", str(cog), format="MEM", dstSRS="EPSG:4326",
        outputBounds=(lon_min, lat_min, lon_max, lat_max),
        width=TILE_SIZE, height=TILE_SIZE, resampleAlg="bilinear", dstAlpha=True,
    )  # fmt: skip
    values, valid = dataset.ReadAsArray()
    rgba = colours[values]
    rgba[..., 3] = rgba[..., 3].astype(np.uint16) * valid // 255
    return Image.fromarray(rgba)


# The key of the account's bands in an MBTiles export's style snapshot,
# which shared/src/areaExport.ts `areaExportStyleSnapshot` writes
# (tests/test_area_export.py `SyncWithShared`).
STYLE_SLOPE_BANDS = "slopeBands"


def mbtiles_settings(style: dict, spec: dict) -> dict:
    """The pipeline's render settings for an export's style snapshot: the
    statewide contours' colours, widths and label size, and the account's
    slope bands. Contours step as the map's do: the major lines (`majorEvery`
    of the region's `contourSpec`) from z11, every `interval` from z14, down to
    a 1 m area's z17, labelled in the spec's unit. A band's `intervalM` is a
    height in that unit."""
    settings = _vector_style_to_render_settings(style)
    settings["contours"]["unit"] = spec["unit"]
    settings["contours"]["zoomBands"] = [
        {"zoomMin": MBTILES_ZOOMS[0], "zoomMax": CONTOUR_ZMAX - 1,
         "intervalM": spec["majorEvery"], "majorEveryN": 1},
        {"zoomMin": CONTOUR_ZMAX, "zoomMax": max(AREA_CELL_M),
         "intervalM": spec["interval"],
         "majorEveryN": spec["majorEvery"] // spec["interval"]},
    ]  # fmt: skip
    if style.get(STYLE_SLOPE_BANDS):
        settings["slope"]["bands"] = style[STYLE_SLOPE_BANDS]
    return settings


def covers(heights: Archive, bbox: Bbox, zoom: int = ZMAX) -> bool:
    """Whether the region's heights have a tile in the box at `zoom`: a box
    with none is outside its terrain."""
    x0, y0, x1, y1 = tile_range(bbox, zoom)
    return any(
        heights.get(zoom, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)
    )


def fetch_contour_tiles(
    reader: Archive, bbox: Bbox, out: Path
) -> Dict[Tuple[int, int, int], str]:
    """The contour archive's tiles over the box, every zoom it has, written
    to `out` for GDAL's MVT driver. Returns the file of each tile with lines;
    flat ground has none. The files are named by index, never z/x/y: GDAL
    quotes the path in its errors and warnings, and a tile address in the
    log would place the box (tests/test_area_export.py)."""
    wanted = [
        (z, x, y)
        for z in range(MBTILES_ZOOMS[0], CONTOUR_ZMAX + 1)
        for x, y in tiles_for_bbox(*bbox, z)
    ]
    out.mkdir(parents=True, exist_ok=True)

    def fetch(job: Tuple[int, Tuple[int, int, int]]):
        index, zxy = job
        data = reader.get(*zxy)
        if not data:
            return None
        path = out / f"{index}.pbf"
        path.write_bytes(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)
        return zxy, str(path)

    with ThreadPoolExecutor(FETCH_THREADS) as pool:
        return dict(hit for hit in pool.map(fetch, enumerate(wanted)) if hit)


@lru_cache(maxsize=8)
def contour_lines(path: str, z: int, x: int, y: int) -> List[Tuple[dict, list]]:
    """One contour tile's lines, as `render_contours_tile` takes them:
    (feature, lon/lat coordinates). Cached: a z15 or z16 tile draws its z14
    parent's lines, and its siblings come to the same process in a row."""
    dataset = gdal.OpenEx(
        path, gdal.OF_VECTOR, allowed_drivers=["MVT"],
        open_options=[f"X={x}", f"Y={y}", f"Z={z}"],
    )  # fmt: skip
    lines = []
    for feature in dataset.GetLayerByName(CONTOUR_LAYER):
        geometry = feature.GetGeometryRef()
        parts = [geometry.GetGeometryRef(i) for i in range(geometry.GetGeometryCount())]
        for part in parts or [geometry]:
            merc = np.asarray(part.GetPoints() or [], dtype=float)
            if len(merc) < 2:
                continue
            lon = merc[:, 0] / HALF_WORLD_M * 180
            lat = np.degrees(
                2 * np.arctan(np.exp(merc[:, 1] / HALF_WORLD_M * np.pi)) - np.pi / 2
            )
            props = {"properties": {"elev": feature.GetField("elev")}}
            lines.append((props, np.column_stack([lon, lat]).tolist()))
    return lines


def clip_to_box(tile: Image.Image, bbox: Bbox, z: int, x: int, y: int) -> Image.Image:
    """The tile with everything outside the box cleared. A contour tile, or a
    z15 tile of a mosaic, runs past the box, and the file's bounds are the box.
    Pixels are linear in lon/lat, as the layers draw them."""
    lon_min, lat_min, lon_max, lat_max = tile_to_bbox(x, y, z)
    sx = TILE_SIZE / (lon_max - lon_min)
    sy = TILE_SIZE / (lat_max - lat_min)
    left, right = (round((lon - lon_min) * sx) for lon in (bbox[0], bbox[2]))
    top, bottom = (round((lat_max - lat) * sy) for lat in (bbox[3], bbox[1]))
    rect = (max(left, 0), max(top, 0), min(right, TILE_SIZE), min(bottom, TILE_SIZE))
    clipped = Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))
    if rect[0] < rect[2] and rect[1] < rect[3]:
        clipped.paste(tile.crop(rect), rect[:2])
    return clipped


def intersect(a: Bbox, b: Bbox) -> Optional[Bbox]:
    west, south = max(a[0], b[0]), max(a[1], b[1])
    east, north = min(a[2], b[2]), min(a[3], b[3])
    return (west, south, east, north) if west < east and south < north else None


def tiles15_bounds(area: Area) -> Bbox:
    """The lon/lat bounds of an area's z15 tile range."""
    x0, y0, x1, y1 = area.tiles15
    west, _, _, north = tile_to_bbox(x0, y0, 15)
    _, south, east, _ = tile_to_bbox(x1, y1, 15)
    return west, south, east, north


AreaSource = Tuple[Area, Dict[str, GetBytes]]


def area_made(
    area: Area,
    archives: Dict[str, GetBytes],
    bbox: Bbox,
    layers: Sequence[str],
    work: Path,
    epsg: int,
    statewide_credit: str,
    name: str,
    spec: dict,
) -> Optional[Made]:
    """An area's own rasters over the part of the box its survey covers, at
    its cell and cut to its footprint, so its 5 m fill stays out. None when
    the box only meets the area's fill. The credit carries the 5 m one too:
    the cut is the footprint's, and its edge cells hold 5 m heights (ADR 0040)."""
    part = intersect(bbox, area.coverage)
    if part is None:
        return None
    sub = work / name
    sub.mkdir()
    cutline = None
    if area.footprint:
        cutline = sub / "footprint.geojson"
        cutline.write_text(
            json.dumps(
                {
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "properties": {},
                            "geometry": area.footprint,
                        }
                    ],
                }
            )
        )
    credit = f"{area_credit_line(layers, area.credit)} {statewide_credit}"
    try:
        made = make_layers(
            archives, part, layers, sub,
            epsg=epsg, zoom=area.zmax, cell=AREA_CELL_M[area.zmax],
            cutline=cutline, credit=credit, spec=spec,
        )  # fmt: skip
    except AreaOutsideTerrain:  # no tile of the area's archive in the box
        shutil.rmtree(sub)  # so the next area takes this name
        return None
    made.name = name
    made.listed = area_credit_line(layers, area.credit)
    return made


def mbtiles_tile(job: tuple) -> Tuple[int, int, int, Optional[bytes]]:
    """One tile of the map, its layers in the pipeline's order. Runs in a
    worker process."""
    z, x, y, bbox, rasters, contours, settings = job
    tile = Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))
    for layer in COMPOSITE_LAYER_ORDER:
        if layer in rasters:
            img = styled_tile(*rasters[layer], z, x, y)
        elif layer == "contours" and contours:
            lines = contour_lines(*contours)
            img = render_contours_tile({}, tile_to_bbox(x, y, z), z, settings, lines)
        else:
            continue
        tile = Image.alpha_composite(tile, img)
    tile = clip_to_box(tile, bbox, z, x, y)
    if tile.getextrema()[3][1] == 0:
        return z, x, y, None
    buf = io.BytesIO()
    tile.save(buf, format="PNG", optimize=True)
    return z, x, y, buf.getvalue()


def render_mbtiles(
    archives: Dict[str, GetBytes],
    bbox: Bbox,
    layers: Sequence[str],
    style: dict,
    work: Path,
    areas: Sequence[AreaSource] = (),
    top_zoom: int = ZMAX,
    *,
    world_credit: Optional[str] = None,
    spec: dict,
) -> Path:
    """The box as one MBTiles, drawn with the export's style snapshot. Each
    tile reads the one archive the map would (`tile_archive`): the region's,
    or an area down to its zmax, with z17 tiles inside a 1 m area. `top_zoom`
    is the deepest zoom of the region's archives; the mosaics under the tiles
    are read at the zoom `export_zoom` picks from it, to z16 at most, or z17
    where a public 1 m block meets a small enough box. The contour lines are
    drawn at `spec`'s heights, in its unit."""
    heights_reader = Archive(archives["heights"])
    attribution = heights_reader.metadata().get("attribution")
    if not attribution:
        raise AreaExportError("the heights archive carries no attribution")
    areas = [(a, arch) for a, arch in areas if intersect(bbox, tiles15_bounds(a))]
    blocks = [(a, arch) for a, arch in areas if a.public]
    # The region's own tiles end at MBTILES_ZOOMS[1], so a deeper mosaic of it
    # is never drawn from. A 1 m block's z17 tiles are, in a box small enough
    # for them (`export_zoom`).
    deep = export_zoom(max([top_zoom, *(a.zmax for a, _ in blocks)]), bbox)[0]
    zoom = deep if blocks else min(deep, MBTILES_ZOOMS[1])
    base = min(zoom, top_zoom)
    # With slope or hillshade, write_mosaic finds a box outside the region.
    # With contours alone the heights decide, because flat ground has no
    # contour tiles either (tests/test_area_export.py `ContoursAlone`).
    if not {"slope", "hillshade"} & set(layers) and not covers(
        heights_reader, bbox, base
    ):
        raise AreaOutsideTerrain("no heights tiles in the box")
    settings = mbtiles_settings(style, spec)
    # Each raster layer's COG and its colour table.
    rasters: Dict[str, Tuple[Path, np.ndarray]] = {}
    if "hillshade" in layers:
        mosaic = work / "heights-3857.tif"
        shade = work / "hillshade-3857.tif"
        write_mosaic(heights_reader, bbox, mosaic, "heights", attribution, base)
        over = block_mosaics(blocks, "heights", bbox, work, attribution, zoom)
        mosaic = composite_3857(
            mosaic, over, work / "heights-lidar.tif", bbox, zoom, "bilinear"
        )
        gdal.DEMProcessing(
            str(shade), str(mosaic), "hillshade",
            azimuth=HILLSHADE_DEFAULTS["azimuth"],
            altitude=HILLSHADE_DEFAULTS["altitude"],
            zFactor=HILLSHADE_DEFAULTS["zFactor"],
            # Web-mercator metres are cos(latitude) metres on the ground.
            scale=math.cos(math.radians((bbox[1] + bbox[3]) / 2)),
            computeEdges=True,
            creationOptions=["TILED=YES", "COMPRESS=DEFLATE", "BIGTIFF=IF_SAFER"],
        )  # fmt: skip
        mosaic.unlink()
        rasters["hillshade"] = (
            work / "hillshade.tif",
            np.array(hillshade_colours(), np.uint8),
        )
        value_cog(shade, rasters["hillshade"][0], 0)
        shade.unlink()
    if "slope" in layers:
        mosaic = work / "slope-3857.tif"
        write_mosaic(
            Archive(archives["slope"]), bbox, mosaic, "slope", attribution, base
        )
        over = block_mosaics(blocks, "slope", bbox, work, attribution, zoom)
        mosaic = composite_3857(
            mosaic, over, work / "slope-lidar.tif", bbox, zoom, "near"
        )
        rasters["slope"] = (
            work / "slope.tif",
            np.array(slope_colours(settings["slope"]["bands"]), np.uint8),
        )
        value_cog(mosaic, rasters["slope"][0], SLOPE_NODATA)
        mosaic.unlink()
    contour_files: Dict[Tuple[int, int, int], str] = {}
    if "contours" in layers:
        contour_files = fetch_contour_tiles(
            Archive(archives["contours"]), bbox, work / "contours"
        )

    # Each area's own layers over the part of the box its tiles hold. An
    # area's archive lacks a tile only where neither its survey nor the 5 m it
    # was filled from has a height (sea, past the border). One with no tile in
    # the box is left out, so a later area answers there, else statewide.
    routed: List[Area] = []
    area_rasters: Dict[str, Dict[str, Tuple[Path, np.ndarray]]] = {}
    area_contours: Dict[str, Dict[Tuple[int, int, int], str]] = {}
    for i, (area, arch) in enumerate(areas, 1):
        part = intersect(bbox, tiles15_bounds(area))
        if area.public:  # its heights and slope are in the mosaics above
            routed.append(area)
            if "contours" in layers and area.contours:
                area_contours[area.id] = fetch_contour_tiles(
                    Archive(arch["contours"]), part, work / f"a{i}-contours"
                )
            continue
        own: Dict[str, Tuple[Path, np.ndarray]] = {}
        made = [work / f"a{i}-{n}.tif" for n in ("heights", "shade", "slope-3857")]
        try:
            if "hillshade" in layers:
                mosaic, shade = made[0], made[1]
                write_mosaic(
                    Archive(arch["heights"]), part, mosaic, "heights", attribution,
                    area.zmax,
                )  # fmt: skip
                gdal.DEMProcessing(
                    str(shade), str(mosaic), "hillshade",
                    azimuth=HILLSHADE_DEFAULTS["azimuth"],
                    altitude=HILLSHADE_DEFAULTS["altitude"],
                    zFactor=HILLSHADE_DEFAULTS["zFactor"],
                    scale=math.cos(math.radians((bbox[1] + bbox[3]) / 2)),
                    computeEdges=True,
                    creationOptions=["TILED=YES", "COMPRESS=DEFLATE", "BIGTIFF=IF_SAFER"],
                )  # fmt: skip
                own["hillshade"] = (
                    work / f"a{i}-hillshade.tif",
                    rasters["hillshade"][1],
                )
                value_cog(shade, own["hillshade"][0], 0)
            if "slope" in layers:
                mosaic = made[2]
                write_mosaic(
                    Archive(arch["slope"]), part, mosaic, "slope", attribution,
                    area.zmax,
                )  # fmt: skip
                own["slope"] = (work / f"a{i}-slope.tif", rasters["slope"][1])
                value_cog(mosaic, own["slope"][0], SLOPE_NODATA)
        except AreaOutsideTerrain:
            for path in [*made, *(cog for cog, _ in own.values())]:
                path.unlink(missing_ok=True)
            continue
        finally:
            for path in made:
                path.unlink(missing_ok=True)
        routed.append(area)
        area_rasters[area.id] = own
        if "contours" in layers and area.contours:
            area_contours[area.id] = fetch_contour_tiles(
                Archive(arch["contours"]), part, work / f"a{i}-contours"
            )
    # The layers each area won a tile for, which it is credited for.
    drew: Dict[str, set] = {area.id: set() for area in routed}

    def contour_tile(z: int, x: int, y: int) -> Optional[tuple]:
        """The file and address of the contour tile a tile draws: itself,
        or its z14 parent from z15 up, from the archive it routes to."""
        cz = min(z, CONTOUR_ZMAX)
        parent = (cz, x >> (z - cz), y >> (z - cz))
        answer = tile_archive(routed, "contours", z, x, y, top_zoom)
        files = (
            area_contours.get(answer.id, {})
            if isinstance(answer, Area)
            else contour_files
        )
        path = files.get(parent)
        if path and isinstance(answer, Area):
            drew[answer.id].add("contours")
        return (path, *parent) if path else None

    def tile_rasters(z: int, x: int, y: int) -> Dict[str, Tuple[Path, np.ndarray]]:
        """The COG each raster layer of a tile reads. Past z15 outside every
        area the map overzooms z15; this file draws z16 from it, as before."""
        chosen = {}
        for layer, cog in rasters.items():
            answer = tile_archive(
                routed, "heights" if layer == "hillshade" else "slope", z, x, y,
                top_zoom,
            )  # fmt: skip
            if isinstance(answer, Area) and not answer.public:
                chosen[layer] = area_rasters[answer.id][layer]
                drew[answer.id].add(layer)
            elif z <= MBTILES_ZOOMS[1] or (isinstance(answer, Area) and z <= zoom):
                chosen[layer] = cog
        return chosen

    zmin, zmax = MBTILES_ZOOMS
    tiles = [
        (z, x, y) for z in range(zmin, zmax + 1) for x, y in tiles_for_bbox(*bbox, z)
    ]
    for area in routed:
        if area.zmax > zmax and (not area.public or area.zmax <= zoom):
            tiles += [
                (area.zmax, x, y)
                for x, y in tiles_for_bbox(
                    *intersect(bbox, tiles15_bounds(area)), area.zmax
                )
                if tile_archive(routed, "slope", area.zmax, x, y, top_zoom) is area
            ]
    zmax = max(t[0] for t in tiles)
    # Siblings under one z14 parent in a row, so a worker's line cache hits.
    tiles.sort(
        key=lambda t: (
            t[0],
            t[1] >> max(0, t[0] - CONTOUR_ZMAX),
            t[2] >> max(0, t[0] - CONTOUR_ZMAX),
        )
    )
    jobs = [
        (z, x, y, bbox, tile_rasters(z, x, y), contour_tile(z, x, y), settings)
        for z, x, y in tiles
    ]
    out = work / "logjam-area.mbtiles"
    credit = " ".join(
        dict.fromkeys(
            [credit_line(layers, attribution)]
            + ([world_credit] if world_credit else [])
            + ([area_credit_line(layers, blocks[0][0].credit)] if blocks else [])
            + [
                area_credit_line(sorted(drew[area.id]), area.credit)
                for area in routed
                if drew[area.id] and not area.public
            ]
        )
    )
    conn = create_mbtiles(str(out), "logjam-area", credit, zmin, zmax, credit)
    with ProcessPoolExecutor(_composite_workers()) as pool:
        for z, x, y, png in pool.map(mbtiles_tile, jobs, chunksize=64):
            if png is not None:
                insert_tile(conn, z, x, y, png)
    finalise_bounds(conn, *bbox, center_zoom=(zmin + MBTILES_ZOOMS[1]) // 2)
    conn.close()
    for path, _ in [
        *rasters.values(),
        *(c for own in area_rasters.values() for c in own.values()),
    ]:
        path.unlink()
    return out


def render_area(
    archives: Dict[str, GetBytes],
    bbox: Bbox,
    layers: Sequence[str],
    fmt: str,
    work: Path,
    style: Optional[dict] = None,
    areas: Sequence[AreaSource] = (),
    epsg: Optional[int] = None,
    top_zoom: int = ZMAX,
    *,
    world_credit: Optional[str] = None,
    borders: Optional[Sequence] = None,
    spec: dict,
) -> Path:
    """`style` is the export's style snapshot, which only an MBTiles draws.
    `areas` are the sharpened areas the API chose and the public LiDAR blocks,
    in the router's order, each with its archives. `epsg` is the grid the API chose for the box
    (the MGA zone of its centre when a job has none: `mga_epsg`). `top_zoom`
    is the deepest zoom of the region's archives (`region_top_zoom`). `spec` is
    the region's `contourSpec`: a GeoPackage's lines and an MBTiles' are cut or
    drawn at it, in its unit. `world_credit` is `margin_credit`'s line, which the
    file's credit carries beside the region's. `borders` is `filled_borders`:
    a GeoPackage's contours stop there."""
    allowed = LAYERS_BY_FORMAT.get(fmt)
    if allowed is None or not layers or any(l not in allowed for l in layers):
        raise AreaExportError(f"bad request: {fmt} {layers}")
    if fmt == "mbtiles":
        return render_mbtiles(
            archives, bbox, layers, style or {}, work, areas, top_zoom,
            world_credit=world_credit, spec=spec,
        )  # fmt: skip
    epsg = epsg or mga_epsg((bbox[0] + bbox[2]) / 2)
    # The grid's rectangle reaches past the box at its corners, where the
    # blocks are read too; only those in the box choose the cell.
    blocks = [(a, arch) for a, arch in areas if a.public]
    if blocks:
        around = grid_extent(bbox, epsg)[1]
        blocks = [b for b in blocks if intersect(around, tiles15_bounds(b[0]))]
    deepest = [a.zmax for a, _ in blocks if intersect(bbox, tiles15_bounds(a))]
    zoom, cell = export_zoom(max([top_zoom, *deepest]), bbox)
    statewide = make_layers(
        archives, bbox, layers, work, epsg=epsg, zoom=min(zoom, top_zoom),
        cell=cell, world_credit=world_credit, borders=borders, blocks=blocks,
        block_zoom=zoom, spec=spec,
    )  # fmt: skip
    mades = [statewide]
    for area, arch in [(a, arch) for a, arch in areas if not a.public]:
        made = area_made(
            area, arch, bbox, layers, work, epsg, statewide.credit,
            f"sharpened-{len(mades)}", spec,
        )  # fmt: skip
        if made is not None:
            mades.append(made)
    return package(mades, fmt, work)


def s3_archives(s3, bucket: str, region: dict) -> Dict[str, GetBytes]:
    """The region's archives, by layer (`region_keys`)."""
    return {
        layer: s3_ranges(s3, bucket, key) for layer, key in region_keys(region).items()
    }


def s3_area_archives(s3, bucket: str, area: Area) -> Dict[str, GetBytes]:
    return {
        layer: s3_ranges(s3, bucket, key) for layer, key in area.keys.items() if key
    }
