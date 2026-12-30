#!/usr/bin/env python3
"""
sharpen.py
----------
Sharpen an area: a ZIP of a LiDAR survey to the terrain formats of the
region it lies in, at the survey's own cell, for a job the API marked to
sharpen (`topo_jobs.sharpen`).

    sharpen.py ZIP OUT [--statewide-heights SRC] [--statewide-slope SRC]
                       [--contour-heights SRC] [--workers N] [--progress-file P] [--metrics-json P]

SRC is a local `.pmtiles` path or `s3://bucket/key`; the default is the
heights or the slope archive, in $S3_BUCKET_TOPO, of the region that holds the
centre of the survey's ground (`upload_region`). The archives are called
statewide below, after the first region's. Where the region's archives are
filled with the world's heights past its own data (`margin_fill.py`), the
contours are still filled from the heights as they were built, which
`--contour-heights` names (default: `regions.as_built_path` of the heights
archive, in $S3_BUCKET_TOPO): a contour is never drawn over ground the region
has no data for.
OUT receives:

  heights.pmtiles   terrarium heights, z15 to zmax, a mean pyramid (ADR 0030)
  slope.pmtiles     terrarium slope in degrees, z15 to zmax, a max pyramid (ADR 0039)
  contours.pmtiles  contours at z14 in the region's own spacing and unit
                    (`contourSpec`), the statewide archive's schema;
                    absent when no contour level crosses the area
  footprint.geojson where the survey has ground
  sharpen.json      zmax, the tile range, coverage, ground kind, extraction
                    month, and the credit the clients show

A ZIP Logjam cannot sharpen writes `error.json` with the sentence its owner
reads (the `CannotSharpen` sentences: no ground with a height, only 5 m
DEMs, a measuring unit Logjam can't read, ground where no region takes a
survey, too big for memory or disk) and exits 2.

Each archive holds every tile of one range: the z15 tiles over the
footprint's bbox, widened to whole z14 tiles, and all their descendants to
zmax (z14 for contours). Where the survey has no ground, a tile holds the
region's heights instead, so a client can take each tile from exactly one
archive and draw no seam.

Ground is the ZIP's ELVIS DEM when it has one finer than 5 m; otherwise the
survey's own class 2, as a TIN. Either is made metric first when the survey is
in feet or degrees (`metric_dem`, `metre_filters`). The points are
re-classified (SMRF) only when no tile has any class 2: on a classified survey
that puts ground on the canopy.

PRIVACY: the footprint, the tile range, a tile index and a survey's name say
where the user surveyed. No log call names them (tests/test_log_privacy.py).
Work files are named by position, not by tile (tests/test_sharpen.py
`TestSharpenBlock`), but the ZIP's files keep their ELVIS names (survey and
MGA tile), and a failure's message can quote one: so a failure is reported
by its type and code locations only (`pipeline.report_failure`,
`TestReportFailure`), and PDAL's own output is captured, never printed.
"""

import argparse
import contextlib
import dataclasses
import errno
import functools
import json
import logging
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Callable, List, Optional, Tuple

import numpy as np

import build_nsw_dem as dem
import pipeline
import regions
from worker_common import TOO_BIG, written_whole

log = logging.getLogger("sharpen")

# The first zoom finer than the statewide 5 m data: the archives start here,
# and the statewide layer draws every zoom above.
ZMIN = 15
CONTOUR_ZOOM = 14
# Pixel ground size at -34° is ~1.0 m at z17 and ~2.0 m at z16. A 1 m cell
# needs a ground point a square metre: a Category 2 survey's class 2 holds
# ~0.12 (measured on NSW tiles), so a 1 m grid of it is mostly interpolation.
DENSE_GROUND_PTS_M2 = 1.0
# Neighbouring tiles' ground read around a tile, so its TIN meets theirs.
TIN_BUFFER_M = 30
# A triangle longer than this spans a void (water, a gap in the survey), not
# ground: the cells under it take the statewide value instead.
TIN_MAX_EDGE_M = 50
# One `pdal translate` reads this many of a tile's points. LAZ decodes on one
# core, but from any chunk, so a tile's parts are read side by side: a
# 57.6 M point Category 1 tile took 49 s whole and 12 s a quarter.
PART_POINTS = 5_000_000
# Pixels of context around a block: Horn needs one, the contour smoothing a
# few more at the contour grid.
MARGIN_PX = 16
NODATA = dem.NODATA

# The statewide archives' encodings (ADR 0030, ADR 0039), under their own
# names, but for the heights' PNG level: 6, as the slope
# (tests/test_sharpen.py `TestPyramid`). Level 9 was most of the time a block
# took, and level 6 makes the archive 12 % larger: ADR 0039's update of
# 2026-11-13 has the measurements.
HEIGHTS = dataclasses.replace(
    dem.HEIGHTS, name="Sharpened heights", derived="", png_level=dem.SLOPE.png_level
)
SLOPE = dataclasses.replace(dem.SLOPE, name="Sharpened slope", derived="")

# Written before the survey's ground is found, so for a survey of any region
# from any portal (tests/test_sharpen.py `TestRegion`,
# `test_no_sentence_names_a_region_or_a_portal`). The form says ONLY_5M before
# the upload (shared/src/elvisZip.ts, whose test holds the two word for word:
# shared/src/elvisZip.test.ts, "refuses it in the worker's own words").
EMPTY_GROUND = (
    "Logjam couldn't map any ground from this ZIP. Download the area again "
    "with its DEM, and make it again."
)
UNKNOWN_UNIT = (
    "This survey's measuring unit isn't one Logjam can read. "
    "Download it again in metres or feet, and make it again."
)
ONLY_5M = (
    "This ZIP holds only DEMs too coarse to sharpen an area. "
    "Choose a 1 m or 2 m DEM, or the point clouds."
)
# Why a survey's ground is not sharpened, by the `reason` of its region's
# `sharpen` entry; ground in no region reads as "no-lidar".
NOT_SHARPENED = {
    "no-lidar": "Sharpening an area isn't available where this survey is.",
    "already-fine": (
        "Logjam's terrain is already at 1 m where this survey is, so there is "
        "nothing to sharpen."
    ),
}


class CannotSharpen(Exception):
    """A ZIP Logjam cannot sharpen; the message is its owner's sentence."""


# ── Pure pieces (tests/test_sharpen.py) ──────────────────────────────────────


def zoom_for_cell(cell_m: float) -> Optional[int]:
    """The deepest zoom a ground grid of this cell supports, or None when it
    is no finer than the statewide 5 m data."""
    if cell_m <= 1.5:
        return 17
    if cell_m <= 3.0:
        return 16
    return None


def cell_for_density(ground_per_m2: float) -> int:
    """1 m where the survey's class 2 holds a point a metre, else 2 m."""
    return 1 if ground_per_m2 >= DENSE_GROUND_PTS_M2 else 2


def dem_plan(
    dem_cells: List[Optional[float]], has_laz: bool
) -> Tuple[Optional[int], List[int]]:
    """Which ground a ZIP gives: (zmax, the DEMs to mosaic, coarse to fine)
    when it has a DEM finer than 5 m with heights in it, else (None, []) to
    grid its class 2. A cell is None for a DEM with no height at all (ELVIS
    sometimes bundles one).

    An empty DEM and a 5 m one add nothing, so both are dropped; a ZIP left
    with nothing to sharpen is refused, and one that still has point clouds
    falls to them. Coarse to fine, so where DEMs overlap the finest is drawn
    last and wins (tests/test_sharpen.py `TestGround`).
    """
    usable = [(c, i) for i, c in enumerate(dem_cells) if c and zoom_for_cell(c)]
    if usable:
        usable.sort(reverse=True)
        return zoom_for_cell(usable[-1][0]), [i for _, i in usable]
    if has_laz:
        return None, []
    if any(dem_cells):
        raise CannotSharpen(ONLY_5M)
    raise CannotSharpen(EMPTY_GROUND)


def class2_cell(ground_points: int, area_m2: float) -> int:
    """The cell a survey's class 2 supports, over the tiles that have any."""
    if ground_points == 0:
        raise CannotSharpen(EMPTY_GROUND)
    return cell_for_density(ground_points / area_m2)


def tile_range(
    bbox: Tuple[float, float, float, float],
) -> Tuple[int, int, int, int]:
    """The z15 tiles over a (west, south, east, north) bbox, widened to whole
    z14 tiles: inclusive [x0, y0, x1, y1], x0 and y0 even, x1 and y1 odd."""
    west, south, east, north = bbox
    x0, y0 = dem.lonlat_to_tile(west, north, ZMIN)
    x1, y1 = dem.lonlat_to_tile(east, south, ZMIN)
    return x0 & ~1, y0 & ~1, x1 | 1, y1 | 1


def blocks_of(tiles15: Tuple[int, int, int, int]) -> List[Tuple[int, int]]:
    """The z14 tiles of a range: the unit of work."""
    x0, y0, x1, y1 = tiles15
    return [
        (bx, by)
        for by in range(y0 >> 1, (y1 >> 1) + 1)
        for bx in range(x0 >> 1, (x1 >> 1) + 1)
    ]


def mosaic_bounds(bx: int, by: int) -> Tuple[float, float, float, float]:
    """Web mercator bounds of `z15_mosaic`'s grid: the z14 block and one z15
    tile all round."""
    west, _, _, north = dem.tile_bounds_3857(ZMIN, 2 * bx - 1, 2 * by - 1)
    _, south, east, _ = dem.tile_bounds_3857(ZMIN, 2 * bx + 2, 2 * by + 2)
    return west, south, east, north


def fill(ground: np.ndarray, statewide: np.ndarray) -> np.ndarray:
    """The survey's value wherever it has one, the statewide one elsewhere."""
    return np.where(np.isnan(ground), statewide, ground).astype(np.float32)


def block_grids(
    ground: np.ndarray,
    statewide_heights: np.ndarray,
    statewide_slope: np.ndarray,
    first_row: int,
    zoom: int,
    margin: int = MARGIN_PX,
    contour_heights: Optional[np.ndarray] = None,
    ground_slope: Optional[np.ndarray] = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A block's heights and slope at `zoom`, and its filled heights with the
    margin kept (for contours).

    Every grid but the slope comes with `margin` pixels on each side;
    `first_row` is the global pixel row of the first pixel inside the margin.
    Slope is Horn over the survey's ground alone, then filled: Horn over the
    filled heights would read the step where the two surfaces meet as a false
    slope (tests/test_sharpen.py `TestBlockGrids`).

    The contour grid is the survey filled from `contour_heights`, the region's
    heights as they were built, where `statewide_heights` is a filled archive:
    past the region's own data that holds the world's heights, and contours are
    never drawn over ground the region has no data for (ADR 0055;
    tests/test_sharpen.py `TestBlockGrids`). With none given it is the same
    fill as the heights.

    `ground_slope` (no margin, NaN where unknown) replaces Horn over `ground`
    where `ground` is a composite of surveys: the public blocks take each
    pixel's slope from its own survey (build_lidar_blocks.py).
    """
    filled = fill(ground, statewide_heights)
    contour = filled if contour_heights is None else fill(ground, contour_heights)
    inner = slice(margin, -margin)
    ring = slice(margin - 1, -(margin - 1))
    rows = ground.shape[0] - 2 * margin
    slope = ground_slope
    if slope is None:
        cell = dem.pixel_size_m(first_row, rows, zoom)
        slope = dem.horn_slope(ground[ring, ring], cell)
    slope = fill(slope, statewide_slope[inner, inner])
    return filled[inner, inner], slope, contour


def rounding_at(layer: dem.Layer, z: int) -> dem.Layer:
    """Heights rounded to ADR 0030's quarter metre at z15, halved each zoom
    deeper: the quarter metre was sized for z15's ~4 m pixels, and on 1 m
    pixels it draws terraces in the hillshade and puts up to ~7° of noise in
    a tapped slope (ADR 0030's update of 2026-10-23; tests/test_sharpen.py
    `TestPyramid`)."""
    if layer is not HEIGHTS:
        return layer
    return dataclasses.replace(layer, rounding=layer.rounding / 2 ** (z - ZMIN))


def pyramid(grid: np.ndarray, zmax: int, bx: int, by: int, layer: dem.Layer):
    """(z, x, y, png) for each tile of a z14 block's grid at zmax, then each
    coarser zoom down to ZMIN."""
    for z in range(zmax, ZMIN - 1, -1):
        scale = 2 ** (z - CONTOUR_ZOOM)
        yield from dem.tiles_of(grid, z, bx * scale, by * scale, rounding_at(layer, z))
        if z > ZMIN:
            grid = layer.reduce(grid)


def extraction_month(zip_path: str) -> Optional[str]:
    """The month ELVIS packed the ZIP, from its newest entry: the date the
    licence asks a derived product to show. An entry whose date is not a date
    (a zero DOS date, as some re-zipping tools write) says nothing, so it is
    skipped; None when no entry has one."""
    dated = []
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            # zipfile decodes DOS dates with no range check: month 0 or 13,
            # day 0, hour 25 all come through.
            with contextlib.suppress(ValueError):
                dated.append(datetime(*info.date_time))
    return max(dated).strftime("%B %Y") if dated else None


# "Katoomba201804-LID2-…", and from 2023 "Picton_202412_LID1_…".
_CAPTURE_MONTH_RE = re.compile(r"(\d{6})[-_]LID\d")


def capture_month(paths) -> Optional[str]:
    """The newest capture month, "YYYYMM", that ELVIS's file names say, or None
    where none does. Public LiDAR blocks captured later rank above the area
    (`withLidarBlocks` in shared/src/lidarBlocks.ts)."""
    found = (_CAPTURE_MONTH_RE.search(os.path.basename(p)) for p in paths)
    return max((m.group(1) for m in found if m), default=None)


def upload_region(coverage: Tuple[float, float, float, float]) -> dict:
    """The region a survey's ground is filled from and credited to: the one
    holding the centre of its box, when that region takes uploads. Any other
    ground is refused, in the sentence for its reason (tests/test_sharpen.py
    `TestRegion`)."""
    region = regions.region_of_area(coverage)
    entry = region["sharpen"] if region else {"mode": "off", "reason": "no-lidar"}
    if entry["mode"] != "upload":
        raise CannotSharpen(NOT_SHARPENED[entry["reason"]])
    return region


def credit(region: dict, extracted: Optional[str]) -> str:
    """What the survey's publisher asks of a derived product: the region's
    line (`sharpen.credit` in shared/src/regions.ts), with the month the ZIP
    was packed where the line takes one."""
    when = f", extracted {extracted}" if extracted else ""
    return region["sharpen"]["credit"].replace("{extracted}", when)


# ── Ground ───────────────────────────────────────────────────────────────────


def run(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout


def las_summary(path: str) -> dict:
    """Point count and XY bounds from the header, without reading the points."""
    return json.loads(run("pdal", "info", "--summary", path))["summary"]


# Everything after the Ground step is in metres: the zoom a cell supports,
# TIN_BUFFER_M, the TIN's resolution and longest edge, and the footprint's
# simplification. A survey in feet or degrees is made metric here, once, as a
# grid in one UTM zone, chosen from the survey's tiles together, with its
# heights in metres; a metric one is left as it is
# (tests/test_sharpen_units.py). A file with no CRS is read as metres: a survey
# in feet that carries no CRS cannot be told from one in metres.
FOOT_M = 0.3048
US_FOOT_M = 1200 / 3937
METRES_PER_DEGREE = 111_320
LINEAR_UNITS = {
    "m": 1.0,
    "metre": 1.0,
    "metres": 1.0,
    "meter": 1.0,
    "meters": 1.0,
    "ft": FOOT_M,
    "foot": FOOT_M,
    "feet": FOOT_M,
    "international foot": FOOT_M,
    "us survey foot": US_FOOT_M,
    "us-ft": US_FOOT_M,
    "ftus": US_FOOT_M,
}


def linear_unit_m(name: str) -> float:
    """Metres in a unit as PDAL or GDAL names it; a unit not known is refused,
    never taken as metres, and never quoted: its name is the upload's text,
    which the log must not carry (tests/test_sharpen_units.py `TestUnitNames`)."""
    try:
        return LINEAR_UNITS[name.strip().lower()]
    except KeyError:
        raise CannotSharpen(UNKNOWN_UNIT) from None


def cell_metres(px: float, py: float, linear_m: Optional[float], lat: float = 0.0):
    """A cell's ground size in metres. `linear_m` is the metres in the grid's
    unit, or None for a grid in degrees, whose east-west size shrinks with
    the latitude: the coarser of the two sizes is the cell."""
    px, py = abs(px), abs(py)
    if linear_m is not None:
        return px * linear_m
    return max(px * math.cos(math.radians(lat)), py) * METRES_PER_DEGREE


def utm_epsg(lon: float, lat: float) -> int:
    """WGS 84 / UTM of the zone holding a point."""
    zone = min(int((lon + 180) // 6) + 1, 60)
    return (32600 if lat >= 0 else 32700) + zone


def _band_unit_m(ds, horizontal_m: Optional[float]) -> float:
    """Metres in a DEM's heights: the band's unit, else the CRS's vertical
    one when it has one, else the grid's own (a DEM in metres, or in degrees,
    has heights in metres). A band unit not known on a grid in metres is read
    as metres (an ELVIS DEM names none); on any other grid it is refused
    (tests/test_sharpen_units.py `TestRealDem`, the two unknown-band-unit tests)."""
    flat = horizontal_m or 1.0
    name = ds.GetRasterBand(1).GetUnitType()
    if name:
        try:
            return linear_unit_m(name)
        except CannotSharpen:
            if horizontal_m == 1.0:
                return 1.0
            raise
    srs = pipeline.osr.SpatialReference(wkt=ds.GetProjection() or "")
    if srs.IsCompound():
        return float(srs.GetTargetLinearUnits("COMPD_CS|VERT_CS") or flat)
    return flat


def _grid_unit(ds) -> Tuple[Optional[float], float]:
    """(metres in the grid's unit, or None in degrees; the grid's centre
    latitude). A grid with no CRS is in metres."""
    if not ds.GetProjection():
        return 1.0, 0.0
    srs = pipeline.osr.SpatialReference(wkt=ds.GetProjection())
    gt = ds.GetGeoTransform()
    if srs.IsGeographic():
        return None, gt[3] + gt[5] * ds.RasterYSize / 2
    return srs.GetLinearUnits(), 0.0


def dem_cell(path: Path) -> Optional[float]:
    """A DEM's cell in metres, or None when it holds no height."""
    if not pipeline.raster_has_valid_pixels(str(path)):
        return None
    ds = pipeline.gdal.Open(str(path))
    gt = ds.GetGeoTransform()
    unit, lat = _grid_unit(ds)
    ds = None
    return cell_metres(gt[1], gt[5], unit, lat)


def _dem_lonlat(ds) -> Tuple[float, float]:
    """The longitude and latitude of a DEM's centre."""
    gt = ds.GetGeoTransform()
    cx = gt[0] + gt[1] * ds.RasterXSize / 2
    cy = gt[3] + gt[5] * ds.RasterYSize / 2
    return _lonlat(pipeline.osr.SpatialReference(wkt=ds.GetProjection()), cx, cy)


def metric_dem(path: Path, out: Path, epsg: Optional[int] = None) -> Path:
    """The DEM itself when it is a grid in metres with its heights in metres,
    else a copy in `out`: in UTM zone `epsg` (the zone of its own centre when
    not given), heights in metres, the hole kept a hole."""
    gdal = pipeline.gdal
    ds = gdal.Open(str(path))
    unit, _ = _grid_unit(ds)
    z = _band_unit_m(ds, unit)
    if unit == 1.0 and z == 1.0:
        return path
    # GDAL's warp converts a raster's heights by its CRS's vertical unit: the
    # source is warped without its vertical part, so the scale below is the only
    # one, and what it writes has none, so no later warp (`_warp`) scales again
    # (tests/test_sharpen_units.py `TestRealDem`).
    # A DEM with no CRS keeps its grid: both are None, and only its heights are
    # scaled.
    flat = None
    if ds.GetProjection():
        ref = pipeline.osr.SpatialReference(wkt=ds.GetProjection())
        ref.StripVertical()
        flat = ref.ExportToWkt()
    dst = flat
    if unit != 1.0:
        dst = f"EPSG:{epsg or utm_epsg(*_dem_lonlat(ds))}"
    source_nodata = ds.GetRasterBand(1).GetNoDataValue()
    warped = gdal.Warp(
        str(out),
        ds,
        srcSRS=flat,
        dstSRS=dst,
        resampleAlg="bilinear",
        outputType=gdal.GDT_Float32,
        srcNodata=NODATA if source_nodata is None else source_nodata,
        dstNodata=NODATA,
        creationOptions=["COMPRESS=DEFLATE"],
    )
    if z != 1.0:
        # A strip of rows at a time: the whole band of a large DEM is more
        # memory than the job has to spare (tests/test_sharpen_units.py
        # `test_heights_in_feet_are_scaled_a_strip_at_a_time`).
        band = warped.GetRasterBand(1)
        for top in range(0, band.YSize, pipeline.VALID_BLOCK_ROWS):
            rows = min(pipeline.VALID_BLOCK_ROWS, band.YSize - top)
            a = band.ReadAsArray(0, top, band.XSize, rows)
            a[a != NODATA] *= z
            band.WriteArray(a, 0, top)
    warped = ds = None
    return out


def _lonlat(srs, x: float, y: float) -> Tuple[float, float]:
    """The longitude and latitude of a point of a CRS."""
    osr = pipeline.osr
    wgs84 = osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    lon, lat, _ = osr.CoordinateTransformation(srs, wgs84).TransformPoint(x, y)
    return lon, lat


def mean_zone(lonlats: List[Tuple[float, float]]) -> Optional[int]:
    """The one UTM zone for a survey: that of the mean of its tiles' centres,
    so a survey across a zone edge is not cut into two grids (tests/
    test_sharpen_units.py `TestSurveyZone`). None when there are none."""
    if not lonlats:
        return None
    n = len(lonlats)
    return utm_epsg(sum(p[0] for p in lonlats) / n, sum(p[1] for p in lonlats) / n)


def dem_zone(files: List[Path]) -> Optional[int]:
    """The UTM zone the DEMs not in metres are warped to, together."""
    lonlats = []
    for f in files:
        ds = pipeline.gdal.Open(str(f))
        if _grid_unit(ds)[0] != 1.0:
            lonlats.append(_dem_lonlat(ds))
        ds = None
    return mean_zone(lonlats)


def dem_ground(dem_files: List[Path], order: List[int], out: str) -> None:
    """Mosaic the chosen DEMs at the finest one's cell, finest drawn last, a
    coarser one upsampled bilinear (tests/test_sharpen.py `TestGroundSteps`).
    Each is metric first (`metric_dem`), all in one zone."""
    work = Path(out).parent
    files = [dem_files[i] for i in order]
    zone = dem_zone(files)
    chosen = [
        metric_dem(f, work / f"metric-{n}.tif", zone) for n, f in enumerate(files)
    ]
    pipeline.merge_dem_tiles(chosen, out, resolution="highest", resample="bilinear")


def cloud_units(srs: Optional[dict]) -> Tuple[Optional[float], float]:
    """(metres in the horizontal unit, or None for degrees; metres in the
    height unit) of a point cloud, from `srs` in `pdal info --summary`; a
    file with no CRS has no `srs` and is in metres.

    The height unit is the factor of the UNIT in the `vertical` WKT, not
    `units.vertical`: PDAL 2.6.2 reported "metre" there for a file whose
    vertical CRS is in US survey feet (tests/test_sharpen_units.py
    `test_the_vertical_wkt_gives_the_height_unit`).
    A file with no vertical CRS has its Z in the horizontal unit.

    Untested: a survey in feet as its agency wrote it, whose header differs in
    shape from the files the tests were made from (GeoTIFF keys in place of
    WKT, a vertical datum in another unit)."""
    srs = srs or {}
    horizontal = (srs.get("units") or {}).get("horizontal") or ""
    if not horizontal:
        return 1.0, 1.0
    geographic = bool(srs.get("isgeographic"))
    flat = None if geographic else linear_unit_m(horizontal)
    factor = re.findall(r'UNIT\["[^"]*",\s*([0-9.eE+-]+)', srs.get("vertical") or "")
    return flat, float(factor[-1]) if factor else (1.0 if geographic else flat)


def metre_filters(srs: dict, epsg: Optional[int]):
    """The `pdal translate` filters (names, options) that make a point cloud
    metric: reproject to UTM zone `epsg` and scale Z. None for a cloud that is
    metric already.

    A cloud whose Z alone is in feet is reprojected too, though its horizontal
    unit is the metre: the reprojection rewrites the header as a CRS with no
    vertical part, where the Z-only scale would leave the feet in it, and GDAL's
    warp converts a raster's heights by its CRS's vertical unit, so the heights
    would be scaled twice (tests/test_sharpen_units.py
    `test_metres_over_feet_is_reprojected_too`)."""
    flat, z = cloud_units(srs)
    if flat == 1.0 and z == 1.0:
        return None
    names = ["reprojection"]
    options = [f"--filters.reprojection.out_srs=EPSG:{epsg}"]
    if z != 1.0:
        names.append("transformation")
        matrix = f"1 0 0 0 0 1 0 0 0 0 {z!r} 0 0 0 0 1"
        options.append(f"--filters.transformation.matrix={matrix}")
    return names, options


def lonlat_of(summary: dict) -> Tuple[float, float]:
    """The longitude and latitude of the centre of a point cloud's bounds."""
    b, srs = summary["bounds"], summary["srs"]
    x, y = (b["minx"] + b["maxx"]) / 2, (b["miny"] + b["maxy"]) / 2
    if srs.get("isgeographic"):
        return x, y
    ref = pipeline.osr.SpatialReference(wkt=srs.get("compoundwkt") or srs["wkt"])
    return _lonlat(ref, x, y)


def survey_zone(summaries: List[dict]) -> Optional[int]:
    """The UTM zone a survey is reprojected to, when any tile is not metric."""
    return mean_zone(
        [lonlat_of(s) for s in summaries if cloud_units(s.get("srs")) != (1.0, 1.0)]
    )


def tile_filters(summary: dict, epsg: Optional[int]):
    """`metre_filters` of a tile from its summary, or None when metric."""
    return metre_filters(summary.get("srs") or {}, epsg)


# A TIN, not the mean Z per cell the vegetation pass grids. That grid looks
# sharper but is mostly fill: at 0.37 ground points/m², 30% of 1 m cells hold
# a point. Holding back 10% of the class 2 of one steep survey, a 2 m TIN beat
# it on every slope band (RMSE 0.40 m v 0.43 m; 1.34 m v 1.42 m at 40°+), and
# a 1 m TIN added only ~2%.
def _strips(job: Tuple[List[str], dict, str]) -> int:
    """A tile's neighbours' ground within TIN_BUFFER_M of it, into one file;
    returns its point count, 0 and no file for a tile with no neighbour.

    Cut on its own, streamed, so a TIN job holds its own tile and the strips:
    a TIN pipeline that read the neighbours itself would hold each whole,
    and an area of dense tiles would have memory for one job at a time.
    `--stream` fails the cut rather than hold a file, should a stage that
    cannot stream be added: `tin_workers` counts on a job never holding a
    neighbour (tests/test_sharpen.py `TestGroundSteps`)."""
    files, bounds, out = job
    if not files:
        return 0
    b = TIN_BUFFER_M
    stages: list = [{"type": "readers.las", "filename": f} for f in files]
    stages += [
        {
            "type": "filters.crop",
            "bounds": f"([{bounds['minx'] - b},{bounds['maxx'] + b}],"
            f"[{bounds['miny'] - b},{bounds['maxy'] + b}])",
        },
        {"type": "writers.las", "filename": out},
    ]
    spec = Path(out).with_suffix(".json")
    spec.write_text(json.dumps({"pipeline": stages}))
    run("pdal", "pipeline", "--stream", str(spec))
    return int(las_summary(out)["num_points"])


def _tin_tile(job: Tuple[str, dict, List[str], float, str, str]) -> str:
    """One tile's TIN of class 2 from its own ground and its strips."""
    name, bounds, files, cell, out, work = job
    ox = math.floor(bounds["minx"] / cell) * cell
    oy = math.floor(bounds["miny"] / cell) * cell
    width = math.ceil((bounds["maxx"] - ox) / cell)
    height = math.ceil((bounds["maxy"] - oy) / cell)
    stages: list = [{"type": "readers.las", "filename": f} for f in files]
    stages += [
        {"type": "filters.merge"},
        {"type": "filters.delaunay"},
        {
            "type": "filters.faceraster",
            "resolution": cell,
            "origin_x": ox,
            "origin_y": oy,
            "width": width,
            "height": height,
            "max_triangle_edge_length": TIN_MAX_EDGE_M,
        },
        {
            "type": "writers.raster",
            "filename": out,
            "data_type": "float32",
            "nodata": NODATA,
        },
    ]
    pipeline.run_pdal_pipeline({"pipeline": stages}, work, f"tin-{name}")
    return out


# Peak memory of one TIN job per ground point it reads: PDAL holds every point
# of its tile and its strips, and the mesh over them. Measured: 992 MiB for a
# Category 1 tile's 5.0 M ground points read alone, ~210 bytes a point.
TIN_BYTES_PER_POINT = 210
# Of the memory the container may still use, the share TIN jobs may take.
TIN_MEMORY_SHARE = 0.7


def tin_workers(cpus: int, window_points: int, memory_bytes: int) -> int:
    """TIN jobs at a time: one a CPU, and as many as the largest job's points
    fit in TIN_MEMORY_SHARE of the memory, but always one when it fits in all
    of it. An area whose largest job needs more than all of the memory is
    refused: run alone it would only end in an out-of-memory kill
    (tests/test_sharpen.py `TestTinWorkers`)."""
    need = TIN_BYTES_PER_POINT * max(window_points, 1)
    if need > memory_bytes:
        raise CannotSharpen(TOO_BIG)
    return pipeline.jobs_in_memory(cpus, need, memory_bytes, TIN_MEMORY_SHARE)


def read_parts(points: int) -> List[Tuple[int, int]]:
    """(start, count) of each part a file's points are read in: every point
    once (tests/test_sharpen.py `TestGround`)."""
    return [(s, min(PART_POINTS, points - s)) for s in range(0, points, PART_POINTS)]


def _class2_part(job: tuple) -> Tuple[int, str, int]:
    """One part of a tile's class 2 into its own file, in metres: (tile, file,
    points)."""
    i, path, ground, start, count, filters = job
    run(
        *["pdal", "translate", path, ground, *(filters or ([], []))[0], "range"],
        *(filters or ([], []))[1],
        "--filters.range.limits=Classification[2:2]",
        f"--readers.las.start={start}",
        f"--readers.las.count={count}",
    )
    return i, ground, int(las_summary(ground)["num_points"])


def class2_tiles(
    paths: List[str],
    work: Path,
    name: str,
    workers: int,
    summaries: Optional[List[dict]] = None,
    zone: Optional[int] = None,
    metric: bool = False,
) -> list:
    """(ground files, bounds, ground points) of each tile with any class 2, in
    metres: a tile in feet or degrees is converted to UTM `zone` as it is cut.
    `metric` says the files are metric already, whatever their header reads
    (SMRF's, which `smrf_classify` converted): they are not converted again
    (tests/test_sharpen_units.py `test_smrf_output_is_not_scaled_twice`). A
    file with no class 2 in it is left out: nothing reads an empty one."""
    summaries = summaries or [las_summary(path) for path in paths]
    converting = [None if metric else tile_filters(s, zone) for s in summaries]
    jobs = [
        (i, path, str(work / f"ground-{name}{i}-{k}.las"), start, count, converting[i])
        for i, (path, summary) in enumerate(zip(paths, summaries))
        for k, (start, count) in enumerate(read_parts(int(summary["num_points"])))
    ]
    grounds: List[List[str]] = [[] for _ in paths]
    counts = [0] * len(paths)
    # Threads: each only waits on its own PDAL process.
    with ThreadPoolExecutor(workers) as pool:
        for n, (i, ground, count) in enumerate(pool.map(_class2_part, jobs), 1):
            if count:
                grounds[i].append(ground)
                counts[i] += count
            pipeline._write_progress(n, len(jobs), "ground")
    return [
        (grounds[i], bounds_in_metres(summary, converting[i], grounds[i]), counts[i])
        for i, summary in enumerate(summaries)
        if counts[i]
    ]


def bounds_in_metres(summary: dict, converted, grounds: List[str]) -> dict:
    """A tile's bounds as its ground files hold them: its own when it was
    metric, else the extent of the converted files (its own are in feet or
    degrees)."""
    if not converted:
        return summary["bounds"]
    parts = [las_summary(g)["bounds"] for g in grounds]
    return {
        "minx": min(b["minx"] for b in parts),
        "maxx": max(b["maxx"] for b in parts),
        "miny": min(b["miny"] for b in parts),
        "maxy": max(b["maxy"] for b in parts),
    }


def smrf_classify(
    paths: List[str],
    work: Path,
    summaries: Optional[List[dict]] = None,
    zone: Optional[int] = None,
) -> List[str]:
    """Each tile with its ground found by SMRF, for a survey with no class 2
    at all (the lab's fallback; on a classified tile SMRF reads canopy as
    ground), in metres: SMRF's window and slope are metres. Noise and overlap
    are dropped first, and every class is wiped, as the vegetation pass does
    (pipeline.py `build_pipeline_full`)."""
    summaries = summaries or [las_summary(path) for path in paths]
    out = []
    for i, path in enumerate(paths):
        out.append(str(work / f"smrf-{i}.las"))
        names, options = tile_filters(summaries[i], zone) or ([], [])
        run(
            *["pdal", "translate", path, out[-1], *names, "range", "assign", "smrf"],
            *options,
            "--filters.range.limits=Classification![7:7],Classification![12:12],"
            "Classification![18:18]",
            "--filters.assign.assignment=Classification[:]=0",
        )
        pipeline._write_progress(i + 1, len(paths), "smrf")
    return out


def laz_ground(
    las_files: List[Path], out: str, work: Path, workers: int
) -> Tuple[int, str]:
    """A TIN of the survey's class 2 over every terrain tile that has any, or
    of SMRF's ground when no tile has any (tests/test_sharpen.py
    `TestGroundSteps`); returns zmax and the ground's kind."""
    terrain = pipeline.select_surveys_by_layer([str(f) for f in las_files])
    paths = terrain.terrain_tiles
    kind = "class-2"
    summaries = [las_summary(path) for path in paths]
    zone = survey_zone(summaries)
    tiles = class2_tiles(paths, work, "", workers, summaries, zone)
    if not tiles:
        kind = "smrf"
        log.info("No class 2 in the point clouds: ground found by SMRF")
        smrf = smrf_classify(paths, work, summaries, zone)
        tiles = class2_tiles(smrf, work, "smrf-", workers, metric=True)
    total = sum(count for *_, count in tiles)
    area = sum((b["maxx"] - b["minx"]) * (b["maxy"] - b["miny"]) for _, b, _ in tiles)
    cell = class2_cell(total, area)

    def near(a: dict, c: dict) -> bool:
        return not (
            c["minx"] > a["maxx"] + TIN_BUFFER_M
            or c["maxx"] < a["minx"] - TIN_BUFFER_M
            or c["miny"] > a["maxy"] + TIN_BUFFER_M
            or c["maxy"] < a["miny"] - TIN_BUFFER_M
        )

    # Nothing reads the point clouds again: deleted, they leave more room
    # than the strips take (tests/test_sharpen.py `TestGroundSteps`).
    for f in las_files:
        Path(f).unlink()
    cuts = [
        (
            [
                f
                for j, (g, nb, _) in enumerate(tiles)
                if j != i and near(b, nb)
                for f in g
            ],
            b,
            str(work / f"strips-{i}.las"),
        )
        for i, (_, b, _) in enumerate(tiles)
    ]
    jobs, largest = [], 0
    with ThreadPoolExecutor(workers) as pool:
        for i, points in enumerate(pool.map(_strips, cuts)):
            own, b, count = tiles[i]
            files = own + ([cuts[i][2]] if points else [])
            largest = max(largest, count + points)
            out_i = str(work / f"tin-{i}.tif")
            jobs.append((str(i), b, files, float(cell), out_i, str(work)))
            pipeline._write_progress(i + 1, len(cuts), "strips")
    n = tin_workers(workers, largest, pipeline.available_memory())
    log.info(
        f"{len(tiles)} of {len(paths)} tile(s) with ground, "
        f"{total / area:.2f} pts/m² → {cell} m cell, {n} TIN job(s) at a time"
    )
    tins = []
    with ProcessPoolExecutor(n) as pool:
        futures = [pool.submit(_tin_tile, j) for j in jobs]
        for k, done in enumerate(as_completed(futures), 1):
            tins.append(Path(done.result()))
            # The reaper fails a job whose progress stalls for
            # TOPO_REAPER_PROGRESS_STALL_MS (api/src/lib/env.ts); a dense area
            # runs one long TIN job at a time.
            pipeline._write_progress(k, len(jobs), "tin")
    pipeline.merge_dem_tiles(sorted(tins), out)
    return zoom_for_cell(cell), kind


# ── Statewide tiles ──────────────────────────────────────────────────────────


def open_archive(src: str):
    """A reader of a local archive, or of one in S3 by byte range. Ranges are
    cached: the reader asks for the header and directories on every tile."""
    from pmtiles.reader import MmapSource, Reader

    if not src.startswith("s3://"):
        return Reader(MmapSource(open(src, "rb")))
    import boto3

    bucket, _, key = src[len("s3://") :].partition("/")
    client = boto3.client(
        "s3", region_name=os.environ.get("AWS_REGION", "ap-southeast-2")
    )

    @functools.lru_cache(maxsize=1024)
    def get_bytes(offset: int, length: int) -> bytes:
        rng = f"bytes={offset}-{offset + length - 1}"
        return client.get_object(Bucket=bucket, Key=key, Range=rng)["Body"].read()

    return Reader(get_bytes)


def z15_mosaic(get: Callable[[int, int], Optional[np.ndarray]], bx: int, by: int):
    """The z15 tiles of a z14 block and the ring around it, as one grid."""
    n = 4
    grid = np.full((n * dem.TILE, n * dem.TILE), np.nan, np.float32)
    for row in range(n):
        for col in range(n):
            tile = get(2 * bx - 1 + col, 2 * by - 1 + row)
            if tile is not None:
                t = dem.TILE
                grid[row * t : (row + 1) * t, col * t : (col + 1) * t] = tile
    return grid


# ── One block ────────────────────────────────────────────────────────────────

_ctx: dict = {}


def init_block_worker(
    heights: str,
    slope: str,
    ground: str,
    zmax: int,
    work: str,
    contour_heights: Optional[str] = None,
):
    _ctx.update(
        heights=open_archive(heights),
        slope=open_archive(slope),
        built=open_archive(contour_heights) if contour_heights else None,
        ground=ground,
        zmax=zmax,
        work=Path(work),
    )


def _warp(src, bounds, size: int, alg: str) -> np.ndarray:
    gdal = pipeline.gdal
    ds = gdal.Warp(
        "",
        src,
        format="MEM",
        dstSRS="EPSG:3857",
        outputBounds=bounds,
        width=size,
        height=size,
        resampleAlg=alg,
        outputType=gdal.GDT_Float32,
        srcNodata=NODATA,
        dstNodata=NODATA,
    )
    out = ds.GetRasterBand(1).ReadAsArray().astype(np.float32)
    out[out <= NODATA + 1] = np.nan
    return out


def mercator_wkt() -> str:
    srs = pipeline.osr.SpatialReference()
    srs.ImportFromEPSG(3857)
    return srs.ExportToWkt()


def _mem(grid: np.ndarray, bounds):
    """A grid in web mercator as a GDAL dataset, NaN as NODATA."""
    gdal = pipeline.gdal
    ds = gdal.GetDriverByName("MEM").Create(
        "", grid.shape[1], grid.shape[0], 1, gdal.GDT_Float32
    )
    west, south, east, north = bounds
    ds.SetGeoTransform(
        (
            west,
            (east - west) / grid.shape[1],
            0,
            north,
            0,
            -(north - south) / grid.shape[0],
        )
    )
    ds.SetProjection(mercator_wkt())
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(NODATA)
    band.WriteArray(np.where(np.isnan(grid), NODATA, grid))
    return ds


def statewide_tile(reader, x: int, y: int) -> Optional[np.ndarray]:
    return dem.height_tile(reader, ZMIN, x, y)


def block_extent(bx: int, by: int, zmax: int):
    """The pixels along a z14 block's edge at zmax, and its web mercator
    bounds with MARGIN_PX of context all round."""
    size = 2 * dem.TILE * 2 ** (zmax - ZMIN)
    west, south, east, north = dem.tile_bounds_3857(CONTOUR_ZOOM, bx, by)
    m = MARGIN_PX * (east - west) / size
    return size, (west - m, south - m, east + m, north + m)


def sharpen_block(block: Tuple[int, int, int]) -> int:
    """`cut_block` of the i-th z14 block, (i, bx, by), over the job's ground."""
    _, bx, by = block
    size, outer = block_extent(bx, by, _ctx["zmax"])
    ground = _warp(_ctx["ground"], outer, size + 2 * MARGIN_PX, "bilinear")
    return cut_block(block, ground)


def cut_block(
    block: Tuple[int, int, int],
    ground: np.ndarray,
    ground_slope: Optional[np.ndarray] = None,
) -> int:
    """Heights and slope tiles of the i-th z14 block, (i, bx, by), into its
    own file, and its filled heights at the contour grid, from `ground` over
    `block_extent` (`ground_slope` as in `block_grids`). Returns the tile
    count. Files are named by i, never by the tile they hold."""
    i, bx, by = block
    zmax, work = _ctx["zmax"], _ctx["work"]
    size, outer = block_extent(bx, by, zmax)
    m = MARGIN_PX
    west, south, east, north = dem.tile_bounds_3857(CONTOUR_ZOOM, bx, by)
    span = east - west
    up = {}
    for name in ("heights", "slope"):
        mosaic = z15_mosaic(lambda x, y: statewide_tile(_ctx[name], x, y), bx, by)
        up[name] = _warp(
            _mem(mosaic, mosaic_bounds(bx, by)), outer, size + 2 * m, "bilinear"
        )

    built = None
    if _ctx.get("built") is not None:
        mosaic = z15_mosaic(lambda x, y: statewide_tile(_ctx["built"], x, y), bx, by)
        built = _warp(
            _mem(mosaic, mosaic_bounds(bx, by)), outer, size + 2 * m, "bilinear"
        )

    first_row = by * size
    heights, slope, filled = block_grids(
        ground,
        up["heights"],
        up["slope"],
        first_row,
        zmax,
        contour_heights=built,
        ground_slope=ground_slope,
    )

    done = work / f"block-{i}.sqlite"
    tmp = done.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    count = 0
    with contextlib.closing(sqlite3.connect(tmp)) as db:
        db.execute(
            "create table tiles (layer text, z integer, x integer, y integer, data blob)"
        )
        for name, grid, layer in (
            ("heights", heights, HEIGHTS),
            ("slope", slope, SLOPE),
        ):
            rows = [(name, *t) for t in pyramid(grid, zmax, bx, by, layer)]
            db.executemany("insert into tiles values (?,?,?,?,?)", rows)
            count += len(rows)
        db.commit()
    tmp.rename(done)

    # Contours are cut at z16 (~2 m), smoothed with the margin in hand so a
    # block edge is seamless, and the margin dropped before they are written.
    factor = 2 ** (zmax - 16)
    contour = filled
    for _ in range(zmax - 16):
        contour = dem.halve(contour)
    cell_m = float(dem.pixel_size_m(first_row + size // 2, 1, zmax)[0]) * factor
    valid = ~np.isnan(contour)
    smooth = pipeline._normalized_gaussian(
        np.nan_to_num(contour), valid, pipeline.CONTOUR_SMOOTH_SIGMA_M / cell_m
    )
    cm = m // factor
    smooth = np.where(valid, smooth, NODATA)[cm:-cm, cm:-cm].astype(np.float32)
    ds = pipeline.gdal.GetDriverByName("GTiff").Create(
        str(work / f"contour-{i}.tif"),
        smooth.shape[1],
        smooth.shape[0],
        1,
        pipeline.gdal.GDT_Float32,
        options=["COMPRESS=DEFLATE"],
    )
    ds.SetProjection(mercator_wkt())
    ds.SetGeoTransform(
        (west, span / smooth.shape[1], 0, north, 0, -span / smooth.shape[0])
    )
    ds.GetRasterBand(1).SetNoDataValue(NODATA)
    ds.GetRasterBand(1).WriteArray(smooth)
    ds = None
    return count


# ── Archives ─────────────────────────────────────────────────────────────────


def write_pmtiles(rows, out: Path, meta: dict) -> None:
    """XYZ (z, x, y, data) rows into a PMTiles archive, through MBTiles."""
    from pmtiles.convert import mbtiles_to_pmtiles

    mbtiles = out.with_suffix(".mbtiles")
    mbtiles.unlink(missing_ok=True)
    with contextlib.closing(sqlite3.connect(mbtiles)) as db:
        db.execute(
            "create table tiles (zoom_level integer, tile_column integer,"
            " tile_row integer, tile_data blob)"
        )
        db.execute("create table metadata (name text, value text)")
        # MBTiles rows are TMS: flipped from the XYZ rows used everywhere else.
        db.executemany(
            "insert into tiles values (?, ?, ?, ?)",
            ((z, x, (1 << z) - 1 - y, data) for z, x, y, data in rows),
        )
        db.executemany("insert into metadata values (?, ?)", meta.items())
        # The converter looks every tile up by its key: without the index
        # that is a scan per tile, minutes per layer on a large area.
        db.execute(
            "create unique index tile_index on tiles"
            " (zoom_level, tile_column, tile_row)"
        )
        db.commit()
    with written_whole(out) as part:
        mbtiles_to_pmtiles(str(mbtiles), str(part), None)
    mbtiles.unlink()


def range_bounds(tiles15: Tuple[int, int, int, int]) -> str:
    x0, y0, x1, y1 = tiles15
    west, north = dem.tile_lonlat(x0, y0, ZMIN)
    east, south = dem.tile_lonlat(x1 + 1, y1 + 1, ZMIN)
    return f"{west},{south},{east},{north}"


def raster_archives(work: Path, out: Path, tiles15, zmax: int, attribution: str):
    for layer, name in ((HEIGHTS, "heights"), (SLOPE, "slope")):

        def rows():
            for block in sorted(work.glob("block-*.sqlite")):
                with contextlib.closing(sqlite3.connect(block)) as db:
                    yield from db.execute(
                        "select z, x, y, data from tiles where layer = ?", (name,)
                    )

        write_pmtiles(
            rows(),
            out / f"{name}.pmtiles",
            {
                "name": layer.name,
                "format": "png",
                "type": "overlay",
                "encoding": "terrarium",
                "bounds": range_bounds(tiles15),
                "minzoom": str(ZMIN),
                "maxzoom": str(zmax),
                "attribution": attribution,
            },
        )


def contour_archive(work: Path, out: Path, attribution: str, spec: dict) -> bool:
    """Contours of the blocks' filled heights, cut to `spec` (the region's
    `contourSpec`) as the statewide archive has them: one `contours` layer, an
    `elev` attribute in the spec's unit, at z14 only. False, and no archive,
    when no level crosses the area: the statewide contours then show there
    (tests/test_sharpen.py `TestContourArchive`)."""
    from pmtiles.convert import mbtiles_to_pmtiles

    vrt = work / "contours.vrt"
    pipeline.gdal.BuildVRT(str(vrt), sorted(str(p) for p in work.glob("contour-*.tif")))
    raw = work / "contours.raw.gpkg"
    lines = work / "contours.gpkg"
    dem.contour_lines(vrt, raw, lines, run=run, spec=spec)
    mbtiles = out / "contours.mbtiles"
    mbtiles.unlink(missing_ok=True)
    z = CONTOUR_ZOOM
    conf = {
        name: {"target_name": dem.CONTOUR_LAYER, "minzoom": z, "maxzoom": z}
        for name in ("major", "minor")
    }
    run(
        *["ogr2ogr", "-q", "-f", "MVT", str(mbtiles), str(lines)],
        *["-dsco", "FORMAT=MBTILES", "-dsco", f"MINZOOM={z}", "-dsco", f"MAXZOOM={z}"],
        *["-dsco", f"CONF={json.dumps(conf)}"],
        *["-dsco", f"DESCRIPTION={re.sub('^Elevation', 'Contours', attribution)}"],
    )
    has_tiles = False
    if mbtiles.exists():
        with contextlib.closing(sqlite3.connect(mbtiles)) as db:
            has_tiles = db.execute("select count(*) from tiles").fetchone()[0] > 0
    if has_tiles:
        with written_whole(out / "contours.pmtiles") as part:
            mbtiles_to_pmtiles(str(mbtiles), str(part), z)
    mbtiles.unlink(missing_ok=True)
    return has_tiles


# ── Entry point ──────────────────────────────────────────────────────────────


def require_ground(ground: str) -> None:
    """Refuse a ground grid with no height in it: a DEM of no-data, or class 2
    too sparse for any triangle. The footprint would otherwise fall back to
    the whole grid, and the job would claim an area it has no ground for
    (tests/test_sharpen.py `TestGroundSteps`)."""
    if not pipeline.raster_has_valid_pixels(ground):
        raise CannotSharpen(EMPTY_GROUND)


def footprint_bbox(path: Path) -> Tuple[float, float, float, float]:
    from shapely.geometry import shape

    with open(path) as f:
        geometry = json.load(f)["features"][0]["geometry"]
    return tuple(round(v, 6) for v in shape(geometry).bounds)


def sharpen_result(
    zmax, tiles15, coverage, kind, extracted, attribution, captured
) -> dict:
    """What the job reports. topo/worker.py stores it with the archive keys,
    and the API reads it (api/src/services/sharpenedAreas.ts): the example in
    shared/src/__fixtures__/sharpen-result.json holds all three to one shape
    (tests/test_sharpen.py `TestResult`). `attribution` is the credit the
    clients show (`credit`)."""
    return {
        "v": 1,
        "zmax": zmax,
        "tiles15": list(tiles15),
        "coverage": list(coverage),
        "ground": kind,
        "extracted": extracted,
        "captured": captured,
        "credit": attribution,
    }


# Free space under which a failed job is read as a full disk.
DISK_FULL_BYTES = 256 * 1024**2


@contextlib.contextmanager
def too_big_if_disk_full(path: str):
    """A job that fills the task's disk dies in a PDAL or GDAL child with
    nothing to say why. A failure while `path`'s filesystem is nearly full, or
    an ENOSPC (the space may be given back as the failure unwinds), is the
    owner's area being too big (tests/test_sharpen.py `TestDiskFull`).
    The failure's message is not logged: it can quote an input file's name."""
    try:
        yield
    except CannotSharpen:
        raise
    except Exception as e:
        no_space = isinstance(e, OSError) and e.errno == errno.ENOSPC
        if no_space or shutil.disk_usage(path).free < DISK_FULL_BYTES:
            raise CannotSharpen(TOO_BIG) from e
        raise


def fill_archives(region: dict, args) -> Tuple[str, str]:
    """Where the heights and the slope that fill an area are read from: the
    region's own archives in $S3_BUCKET_TOPO, unless the command names one
    (tests/test_sharpen.py `TestRegion`)."""
    bucket = os.environ.get("S3_BUCKET_TOPO", "")
    return tuple(
        named or f"s3://{bucket}/{region['terrain'][layer]['archivePath']}"
        for layer, named in (
            ("heights", args.statewide_heights),
            ("slope", args.statewide_slope),
        )
    )


def contour_archive_source(region: dict, args, heights: str) -> Optional[str]:
    """Where the heights the contours are filled from are read: None when the
    heights the area is filled from are the region's as built, else the archive
    as it was built, named by `--contour-heights` or, where the region declares
    its heights filled, kept in $S3_BUCKET_TOPO at `regions.as_built_path`. A
    filled archive holds the world's heights past the region's own data, and
    contours follow the region's own data alone (ADR 0055;
    tests/test_sharpen.py `TestContourSource`). Its header is read here, so an
    archive nobody kept stops the job before any block is cut, not in a worker
    mid-build."""
    if getattr(args, "contour_heights", None):
        return readable(args.contour_heights)
    if region["terrain"]["heights"].get("margin"):
        bucket = os.environ.get("S3_BUCKET_TOPO", "")
        built = regions.as_built_path(region["terrain"]["heights"]["archivePath"])
        return readable(f"s3://{bucket}/{built}")
    if dem.MARGIN_KEY in open_archive(heights).metadata():
        sys.exit(
            "the heights archive is filled with the world's heights: name the "
            "archive as it was built with --contour-heights"
        )
    return None


def readable(src: str) -> str:
    """`src`, once its header has been read; exits naming it where it cannot
    be. The reason is left out: a storage error can quote more than the key."""
    try:
        open_archive(src).header()
    except Exception:
        sys.exit(
            f"the archive as it was built, {src}, cannot be read: it is kept "
            "when margin_fill.py fills a region's archive, so fill from it "
            "first, or name another with --contour-heights"
        )
    return src


def sharpen(args) -> dict:
    bench = pipeline.Benchmark()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    with (
        tempfile.TemporaryDirectory(prefix="sharpen_") as tmp,
        too_big_if_disk_full(tmp),  # exits first, while tmp still exists
    ):
        work = Path(tmp)
        with bench.step("Extract", key="extract"):
            contents = pipeline.extract_elvis_zip(args.zip, str(work / "zip"))
        extracted = extraction_month(args.zip)
        ground = str(work / "ground.tif")
        with bench.step("Ground", key="ground"):
            cells = [dem_cell(p) for p in contents.dem_files]
            zmax, order = dem_plan(cells, bool(contents.las_files))
            if order:
                kind = "elvis-dem"
                dem_ground(contents.dem_files, order, ground)
            else:
                zmax, kind = laz_ground(contents.las_files, ground, work, args.workers)
        require_ground(ground)
        with bench.step("Footprint", key="footprint"):
            pipeline.compute_data_footprint(ground, str(out / "footprint.geojson"))
        coverage = footprint_bbox(out / "footprint.geojson")
        region = upload_region(coverage)
        attribution = credit(region, extracted)
        tiles15 = tile_range(coverage)
        blocks = blocks_of(tiles15)
        log.info(
            f"Ground: {kind}, zmax {zmax}, {len(blocks)} block(s), "
            f"filled from {region['id']}"
        )

        blocks_dir = work / "blocks"
        blocks_dir.mkdir()
        heights_src, slope_src = fill_archives(region, args)
        tile_count = 0
        with (
            bench.step("Tiles", key="tiles"),
            ProcessPoolExecutor(
                args.workers,
                initializer=init_block_worker,
                initargs=(
                    heights_src,
                    slope_src,
                    ground,
                    zmax,
                    str(blocks_dir),
                    contour_archive_source(region, args, heights_src),
                ),
            ) as pool,
        ):
            futures = [
                pool.submit(sharpen_block, (i, bx, by))
                for i, (bx, by) in enumerate(blocks)
            ]
            for n, done in enumerate(as_completed(futures), 1):
                tile_count += done.result()
                pipeline._write_progress(n, len(blocks), "tiles")
        with bench.step("Archives", key="archives"):
            raster_archives(blocks_dir, out, tiles15, zmax, attribution)
            if not contour_archive(blocks_dir, out, attribution, region["contourSpec"]):
                log.info("No contour level crosses the area: no contour archive")

    captured = capture_month(contents.dem_files + contents.las_files)
    result = sharpen_result(
        zmax, tiles15, coverage, kind, extracted, attribution, captured
    )
    (out / "sharpen.json").write_text(json.dumps(result))
    if args.metrics_json:
        bench.set_tile_counts(len(contents.las_files or contents.dem_files), tile_count)
        bench.set_zoom(ZMIN, zmax)
        bench.write_metrics(args.metrics_json)
    return result


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("zip")
    parser.add_argument("out")
    parser.add_argument("--statewide-heights")
    parser.add_argument("--statewide-slope")
    parser.add_argument("--contour-heights")
    parser.add_argument("--workers", type=int, default=os.cpu_count() or 2)
    parser.add_argument("--progress-file")
    parser.add_argument("--metrics-json")
    args = parser.parse_args()
    pipeline._PROGRESS_PATH = args.progress_file
    try:
        sharpen(args)
    except CannotSharpen as e:
        Path(args.out).mkdir(parents=True, exist_ok=True)
        (Path(args.out) / "error.json").write_text(json.dumps({"sentence": str(e)}))
        sys.exit(2)
    except Exception as e:  # noqa: BLE001 - every failure, told without its message
        print(pipeline.report_failure(e, "sharpen"), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
