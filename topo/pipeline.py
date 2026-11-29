#!/usr/bin/env python3
"""
pipeline.py
---------------
Converts an ELVIS (NSW Spatial Services) LiDAR ZIP into a set of raster MBTiles
files suitable for import into Gaia GPS.

Auto-detects ZIP contents and selects the pipeline ("LAZ wins"):

  Mode C – point cloud present (.laz/.las)
    → Full PDAL DTM+DSM pipeline. All layers. Any bundled DEM (.tif) is ignored —
      the LiDAR-derived DTM is equivalent for NSW 1 m data, and honouring the DEM
      would silently change behaviour on a file the user didn't request.

  Mode A – DEM only    (.tif found, no .laz/.las)
    → Skips all PDAL processing. Terrain + contours only, no vegetation layer.

Outputs (in ./output/):
  - hillshade.mbtiles
  - vegetation.mbtiles   (Mode C only)
  - features.mbtiles
  - slope.mbtiles
  - contours.mbtiles
  Composite is built on demand by the export worker against the user's
  current vector style (not produced at job time).

Usage:
  python pipeline.py /path/to/elvis_download.zip [--workers N] [--output ./output]
  python pipeline.py /path/to/elvis_download.zip --benchmark
"""

import argparse
import concurrent.futures.process
import itertools
import json
import logging
import math
import multiprocessing
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import traceback
import zipfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import (
    Any,
    Callable,
    Dict,
    Generator,
    Iterable,
    Iterator,
    List,
    Optional,
    Tuple,
)

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from osgeo import gdal, ogr, osr

# ---------------------------------------------------------------------------
# Icon cache (loaded per-process on first use; lives in icons/ next to this file)
# ---------------------------------------------------------------------------
_ICON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
_ICON_CACHE: dict = {}


def _load_icon(name: str) -> Image.Image:
    if name not in _ICON_CACHE:
        _ICON_CACHE[name] = Image.open(os.path.join(_ICON_DIR, name)).convert("RGBA")
    return _ICON_CACHE[name]


from shapely.geometry import shape, mapping, Polygon, box as shapely_box
from shapely.ops import unary_union
from shapely.strtree import STRtree

from worker_common import VEGETATION_LEFT_OUT_EXIT

gdal.UseExceptions()
ogr.UseExceptions()

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("topo")


_GDAL_MESSAGES_MAX = 1000  # GDAL's own default cap (CPL_MAX_ERROR_REPORTS)
_gdal_messages = 0


def _gdal_message(err_class: int, err_num: int, _message: str) -> None:
    """GDAL's warnings and errors, logged by class and number only. GDAL's own
    output quotes file names ("… Skipping <file>"), and an ELVIS file's name
    says where the survey is. An error still raises (UseExceptions). A pushed
    handler gets every message, so it stops at GDAL's cap, as GDAL's printing
    does."""
    global _gdal_messages
    _gdal_messages += 1
    if _gdal_messages < _GDAL_MESSAGES_MAX:
        log.warning(f"GDAL message, class {err_class}, number {err_num}")
    elif _gdal_messages == _GDAL_MESSAGES_MAX:
        log.warning("GDAL message limit reached: further ones are not logged")


# Replaces GDAL's default printing to stderr (CloudWatch), on the importing
# thread: nothing here runs GDAL on threads of its own, and a forked worker
# inherits it. Pushed on import, not in main(), so a spawned pool child (which
# imports this and never runs main) keeps it; every importer gets it, the
# export worker too, through renderers/tile_compose.py, whose warnings lose
# their text with it. SetErrorHandler is no substitute: under UseExceptions it
# has no effect. Guard: tests/test_log_privacy.py `TestGdalMessages`.
gdal.PushErrorHandler(_gdal_message)

# Composite stacking order, bottom→top. Hand-synced mirror of TOPO_LAYERS in
# shared/src/topoSettings.ts, which is canonical: a layer is added there first,
# and tests/test_layer_sync.py fails if this list or its order drifts from it.
# Imported by renderers/tile_compose.py so the order lives in one place.
COMPOSITE_LAYER_ORDER = ["hillshade", "vegetation", "slope", "contours", "features"]

# ---------------------------------------------------------------------------
# Progress heartbeat
# ---------------------------------------------------------------------------
# Set once in main() from --progress-file. When set, long phases (PDAL, render)
# call _write_progress, which the worker's heartbeat thread polls to refresh
# TopoJob.last_progress_at — so the reaper kills only stalled jobs, never a
# slow-but-advancing one. None (the default / CLI runs) makes it a no-op.
_PROGRESS_PATH: Optional[str] = None


def _write_progress(done: int, total: int, phase: str) -> None:
    """Atomically write {done,total,phase,ts} to the progress file. Best-effort:
    a progress write must never sink the phase it is reporting on."""
    if not _PROGRESS_PATH:
        return
    try:
        tmp = f"{_PROGRESS_PATH}.tmp"
        with open(tmp, "w") as f:
            json.dump(
                {"done": done, "total": total, "phase": phase, "ts": time.time()}, f
            )
        os.replace(tmp, _PROGRESS_PATH)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Memory
# ---------------------------------------------------------------------------


def available_memory(
    meminfo: Path = Path("/proc/meminfo"), cgroup: Path = Path("/sys/fs/cgroup")
) -> int:
    """Bytes the job can still take, never below zero: the host's
    MemAvailable or, when the container has a cgroup v2 memory limit and it
    is lower, that limit less what the cgroup holds that it can't give back
    (memory.current less memory.stat's page cache: the extracted ZIP and the
    ground files are written before this is asked. Both of its lists, as
    MemAvailable counts them: a ground file read by each neighbour's strips
    cut is on the active one). Tests: tests/test_sharpen.py `TestTinWorkers`."""
    found = dict(line.split(":", 1) for line in meminfo.read_text().splitlines())
    free = int(found["MemAvailable"].split()[0]) * 1024
    with suppress(OSError, ValueError, KeyError):
        limit = int((cgroup / "memory.max").read_text())  # "max": no limit
        stat = dict(
            line.split() for line in (cgroup / "memory.stat").read_text().splitlines()
        )
        cache = int(stat["inactive_file"]) + int(stat["active_file"])
        held = int((cgroup / "memory.current").read_text()) - cache
        free = min(free, limit - held)
    return max(0, free)


def _call(job: tuple):
    function, *arguments = job
    return function(*arguments)


def side_by_side(jobs: List[tuple], workers: int) -> None:
    """Run (function, *arguments) jobs that each write their own file, each
    in a process of its own. Not threads: what GDAL's warps allocate then
    stays in this process for the rest of the pass (1.1 GiB held before the
    density step on a four-tile area, against 0.24 GiB this way)."""
    with ProcessPoolExecutor(min(workers, len(jobs))) as pool:
        list(pool.map(_call, jobs))


def jobs_in_memory(cpus: int, job_bytes: int, memory_bytes: int, share: float) -> int:
    """Jobs at a time: one a CPU, and as many of the largest as fit in `share`
    of the memory, but always one (tests/test_sharpen.py `TestTinWorkers`,
    tests/test_pipeline_build.py `TestGroundPerTile`)."""
    return max(1, min(cpus, int(share * memory_bytes // max(job_bytes, 1))))


# ---------------------------------------------------------------------------
# Benchmark timer
# ---------------------------------------------------------------------------


class Benchmark:
    """Accumulates per-step wall-clock timings.

    Timing capture is ALWAYS on (it feeds the per-job metrics file consumed by
    the adaptive runtime estimator); only the verbose `[BENCH]` logging and the
    printed summary are gated on `enabled` (the --benchmark flag). The overhead
    of capture is one time.monotonic() per phase, so it is free to leave on.
    """

    def __init__(self, enabled: bool = False):
        self.enabled = enabled
        self._steps: List[Tuple[str, float]] = []  # (label, elapsed_seconds)
        self._phases: Dict[str, float] = {}  # stable key → cumulative seconds
        self._wall_start: float = time.monotonic()
        self._input_tile_count: Optional[int] = None
        self._output_tile_count: Optional[int] = None
        self._zoom_min: Optional[int] = None
        self._zoom_max: Optional[int] = None
        self._fire_stale_fraction: Optional[float] = None
        self._fire_capture_year: Optional[int] = None
        self._survey_decisions: Optional[List[dict]] = None

    @contextmanager
    def step(self, label: str, key: Optional[str] = None):
        t0 = time.monotonic()
        if self.enabled:
            log.info(f"[BENCH] ▶  {label} …")
        try:
            yield
        finally:
            elapsed = time.monotonic() - t0
            self._steps.append((label, elapsed))
            if key:
                self._phases[key] = self._phases.get(key, 0.0) + elapsed
            if self.enabled:
                log.info(f"[BENCH] ✓  {label} — {_fmt_duration(elapsed)}")

    def set_tile_counts(self, input_count: Optional[int], output_count: Optional[int]):
        self._input_tile_count = input_count
        self._output_tile_count = output_count

    def set_zoom(self, zoom_min: int, zoom_max: int):
        self._zoom_min = zoom_min
        self._zoom_max = zoom_max

    def set_fire_staleness(
        self, stale_fraction: Optional[float], capture_year: Optional[int]
    ):
        """Fold apply_fire_history's fire_stale_summary.json into the per-job
        metrics file, so the worker can surface "N% of this AOI burned since
        capture" on the job. No-op-shaped: both args stay None (and so do the
        payload keys) when fire-staleness detection was disabled/unavailable
        for this job — see apply_fire_history's no-op paths."""
        self._fire_stale_fraction = stale_fraction
        self._fire_capture_year = capture_year

    def set_survey_selection(self, decisions: Optional[List[dict]]):
        """Record the per-footprint overlapping-survey resolution (see
        select_surveys_by_layer). None/empty when no footprint had more than one
        survey (the common single-survey job) or for DEM-only jobs. It says
        where the survey is (see SurveySelection), so it goes to the job's own
        metrics row only."""
        self._survey_decisions = decisions

    def write_metrics(self, path: str):
        """Atomically write the per-job runtime metrics JSON consumed by the
        worker (which persists it to TopoJob.pipeline_metrics)."""
        payload = {
            "schemaVersion": 1,
            "wallSeconds": time.monotonic() - self._wall_start,
            "phases": dict(self._phases),
            "inputTileCount": self._input_tile_count,
            "outputTileCount": self._output_tile_count,
            "zoomMin": self._zoom_min,
            "zoomMax": self._zoom_max,
            # Burnt-since-survey metrics (see set_fire_staleness) — both
            # None when fire-staleness detection was disabled/unavailable.
            "fireStaleFraction": self._fire_stale_fraction,
            "fireCaptureYear": self._fire_capture_year,
            # Per-footprint overlapping-survey resolution (null when no footprint
            # had >1 survey). See Benchmark.set_survey_selection.
            "surveySelection": self._survey_decisions,
        }
        tmp = f"{path}.tmp"
        with open(tmp, "w") as f:
            json.dump(payload, f)
        os.replace(tmp, path)

    def report(self):
        if not self.enabled or not self._steps:
            return
        total_wall = time.monotonic() - self._wall_start
        col = max(len(s[0]) for s in self._steps) + 2
        bar_max = 40
        max_t = max(s[1] for s in self._steps) or 1

        lines = [
            "",
            "═" * (col + bar_max + 20),
            "  BENCHMARK REPORT",
            "═" * (col + bar_max + 20),
        ]
        for label, elapsed in self._steps:
            bar_len = int(elapsed / max_t * bar_max)
            bar = "█" * bar_len + "░" * (bar_max - bar_len)
            pct = elapsed / total_wall * 100
            lines.append(
                f"  {label:<{col}} {bar}  {_fmt_duration(elapsed):>10}  ({pct:4.1f}%)"
            )

        lines += [
            "─" * (col + bar_max + 20),
            f"  {'Total wall time':<{col}} {'':>{bar_max}}  {_fmt_duration(total_wall):>10}",
            "═" * (col + bar_max + 20),
            "",
        ]
        print("\n".join(lines))


def _fmt_duration(seconds: float) -> str:
    if seconds < 60:
        return f"{seconds:.1f}s"
    m, s = divmod(int(seconds), 60)
    if m < 60:
        return f"{m}m {s:02d}s"
    h, m = divmod(m, 60)
    return f"{h}h {m:02d}m {s:02d}s"


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
TILE_SIZE = 256  # pixels per tile edge
WEB_MERCATOR_EPSG = 3857
WGS84_EPSG = 4326
ZOOM_MIN = 12
ZOOM_MAX = 18

# Minimum on-screen spacing between repeated labels along a single line
# (contours / waterways / tracks / roads), measured in Web-Mercator pixels.
LABEL_SPACING_PX = 550
# Margin (px) grown around each placed label box for the per-tile collision
# declutter (see declutter_labels). Larger = more breathing room, fewer labels.
# Sized to mimic MapLibre's global symbol collision so the export isn't a
# label flood when zoomed out (see render_features_tile / render_contours_tile).
LABEL_MIN_GAP_PX = 44
# Labels are only drawn at z14+, matching the web map (its label layers use
# minzoom 14). Contour/feature lines still draw below this; only labels gate.
LABEL_MIN_ZOOM = 14

# Vegetation (scrub density) layer — for bushbashing avoidance.
# Normalized Relative Density (NRD): walking-height returns (0.25–SCRUB_BAND_MAX_M
# m HAG) divided by walking-height + everything-below (HAG <= SCRUB_BAND_MAX_M
# including ground). Including ground in the denominator corrects for canopy
# occlusion: where the canopy absorbs most pulses, the few that reach the
# ground floor still normalize the scrub-band count instead of producing wild
# ratios from tiny denominators.
#
# The scrub band is split into two vertical strata weighted for push-through
# difficulty (low vs high — see SCRUB_STRATUM_* below). The shared confidence
# denominator (all near-ground returns: both strata + below) stays UNSPLIT so
# the bilateral/mask confidence weighting isn't diluted per-stratum — splitting
# an already sparse per-cell count would lower its SNR.
#
# After per-cell NRD is computed, a count-weighted bilateral filter smooths it
# while preserving scrub-patch edges. The min-pulses confidence-mask threshold
# is then density-normalized against an all-return count raster (see
# SCRUB_DENSITY_REFERENCE_ALL_RETURNS) so the mask's selectivity stays roughly
# constant across sparse (LID2) vs dense (LID1) LiDAR captures.
SCRUB_DENSITY_FILTER_WINDOW_M = 9  # 9×9 m bilateral window (≈4.5 m radius)
SCRUB_DENSITY_SIGMA_SPATIAL_M = 3.0  # spatial Gaussian σ (metres / cells, 1m grid)
SCRUB_DENSITY_SIGMA_RANGE = 0.15  # intensity Gaussian σ in NRD units
SCRUB_DENSITY_MIN_PULSES = 12  # min windowed near-ground pulse count for a valid cell, at reference density (see SCRUB_DENSITY_REFERENCE_ALL_RETURNS)
SCRUB_DENSITY_MIN_RATIO = (
    0.05  # below this → transparent (NRD runs lower than old ratio)
)
SCRUB_DENSITY_MAX_RATIO = 0.45  # at/above → fully opaque dark green

# Scrub strata (push-through-weighted split of the old single scrub band).
# HEURISTIC (uncalibrated, ordinal) — calibrate against ground truth (e.g.
# trip-log pace through mapped scrub) when available.
SCRUB_STRATUM_LOW_MAX_M = 1.0  # grass/sedge/low-scrub ≤1 m HAG — more passable
SCRUB_BAND_MAX_M = 2.5  # raised from 2.0 m to catch head-high woody regrowth
SCRUB_STRATUM_WEIGHT_LOW = (
    0.5  # low stratum counts at half weight in the density combine
)
SCRUB_STRATUM_WEIGHT_HIGH = (
    1.0  # high stratum (harder push-through) counts at full weight
)

# Density normalization reference (all-return count). LID1/LID2 ELVIS captures
# differ substantially in point density, so a fixed SCRUB_DENSITY_MIN_PULSES
# threshold masks a much larger fraction of a sparse capture than a dense one.
# The effective threshold scales by how a job's nominal all-return density
# compares to this reference (clamped to 0.5x–2.0x — see compute_rasters).
# HEURISTIC (uncalibrated, ordinal) — calibrate against observed ELVIS density
# distributions when available.
SCRUB_DENSITY_REFERENCE_ALL_RETURNS = 4.0

# Data-footprint construction (compute_data_footprint). The DTM's 1 m ground mask is
# naturally sparse (~40% of cells carry a ground return), so the coarse mask must
# be built by COVERAGE (any 1 m ground pixel in a coarse cell → valid), never by
# nearest-neighbour sampling which erodes the sparse perimeter inward.
FOOTPRINT_DOWNSAMPLE_SCALE = 10  # coarse-mask cell size in metres (1 m grid → 10 m)
# Morphological-close radius in coarse cells. Bridges groundless voids (water,
# dense canopy) up to 2*radius wide; close does not net-expand the outer edge.
# 10 cells × 10 m = ~100 m → bridges ~200 m.
FOOTPRINT_CLOSE_RADIUS_CELLS = 10
# Keep every connected component whose area is ≥ this fraction of the largest
# component's area (drops stray-point noise without deleting valid data lobes).
FOOTPRINT_MIN_COMPONENT_AREA_FRAC = 0.02
FOOTPRINT_SIMPLIFY_TOL_M = 20  # ring simplify tolerance (Web Mercator metres)

# PDAL noise/overlap classification codes per ASPRS LAS spec (dropped during count):
#   7  = Low noise
#   12 = Overlap (flight-line redundancy)
#   18 = High noise
PDAL_DROP_CLASSES_EXPR = (
    "Classification != 7 && Classification != 12 && Classification != 18"
)
# Drop swath-edge points where understory penetration is poor.
PDAL_SCAN_ANGLE_MAX = 20

# SVTM formation raster served from S3 via GDAL's /vsis3/ virtual filesystem.
# GDAL reads only the tiles covering the job AOI — the full NSW-wide raster
# never loads into memory. Set GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR in the
# ECS task environment to suppress the S3 directory listing GDAL would
# otherwise attempt when opening a /vsis3/ path.
#
# Override via env var SVTM_FORMATION_S3_PATH. Accepts three forms:
#   - "s3://bucket/key" → warped through GDAL's /vsis3/ virtual filesystem
#   - ""                → disabled (skip SVTM weighting entirely)
#   - anything else     → used verbatim (e.g. a plain local path for testing)
_svtm_s3_raw = os.environ.get(
    "SVTM_FORMATION_S3_PATH",
    "s3://logjam-topo-jobs/svtm/svtm_formation.tif",
)
if _svtm_s3_raw.startswith("s3://"):
    SVTM_FORMATION_RASTER: str = "/vsis3/" + _svtm_s3_raw.removeprefix("s3://")
elif _svtm_s3_raw == "":
    SVTM_FORMATION_RASTER = ""
else:
    SVTM_FORMATION_RASTER = _svtm_s3_raw

# Fire history raster: per-cell most-recent-fire year, rebuilt monthly from
# NPWS's map service by `build_fire_history.py publish`. Consumed at job
# time only to flag cells where the fire happened AFTER the LiDAR capture —
# see apply_fire_history. Density itself is never adjusted: baseline testing
# showed the LiDAR captures post-fire regrowth directly, so a regrowth
# multiplier here would double-count.
#
# Override via env var FIRE_HISTORY_S3_PATH. Accepts three forms:
#   - "s3://bucket/key" → warped through GDAL's /vsis3/ virtual filesystem
#   - ""                → disabled (no fire-history staleness check)
#   - anything else     → used verbatim (e.g. a plain local path for testing)
_fire_history_s3_raw = os.environ.get(
    "FIRE_HISTORY_S3_PATH",
    "s3://logjam-topo-jobs/fire/fire_history_year.tif",
)
if _fire_history_s3_raw.startswith("s3://"):
    FIRE_HISTORY_RASTER: str = "/vsis3/" + _fire_history_s3_raw.removeprefix("s3://")
elif _fire_history_s3_raw == "":
    FIRE_HISTORY_RASTER = ""
else:
    FIRE_HISTORY_RASTER = _fire_history_s3_raw

# Formation → navigational-resistance multiplier μ.
# Multiplies the structural NRD so hard/thorny vegetation (Heathlands,
# Dry Sclerophyll) reads as harder going than clear-floored vegetation
# (Rainforest, Grasslands) at the same LiDAR point density.
# The μ VALUES must match build_svtm_formation.py, which writes the raster this
# multiplies — same names, same multiplier (tests/test_layer_sync.py).
#
# The ORDER here is load-bearing in a way the builder's copy is not:
# _build_svtm_mu_lookup indexes this dict POSITIONALLY, so raster value 0
# must be "Not classified" (μ=1.0) — the nodata default. The builder builds its
# index by pinning "Not classified" itself rather than by its dict's order.
SVTM_FORMATION_MU: Dict[str, float] = {
    "Not classified": 1.0,
    "Rainforests": 0.7,
    "Wet Sclerophyll Forests (Grassy sub-formation)": 0.9,
    "Wet Sclerophyll Forests (Shrubby sub-formation)": 1.2,
    "Dry Sclerophyll Forests (Shrub/grass sub-formation)": 1.2,
    "Dry Sclerophyll Forests (Shrubby sub-formation)": 1.5,
    "Grassy Woodlands": 0.7,
    "Grasslands": 0.5,
    "Heathlands": 1.8,
    "Forested Wetlands": 1.1,
    "Freshwater Wetlands": 1.3,
    "Saline Wetlands": 1.0,
    "Semi-arid Woodlands (Grassy sub-formation)": 0.9,
    "Semi-arid Woodlands (Shrubby sub-formation)": 1.3,
    "Arid Shrublands (Acacia sub-formation)": 1.4,
    "Arid Shrublands (Chenopod sub-formation)": 1.0,
    "Alpine Complex": 1.4,
}

HILLSHADE_DEFAULTS = {
    "colour": "#ffffffff",  # tint applied to greyscale luminance (#RRGGBBAA)
    "azimuth": 315,  # sun direction (NW)
    "altitude": 45,  # sun elevation
    "zFactor": 1.5,  # vertical exaggeration
    "multidirectional": False,  # blend multiple sun angles
}

VEGETATION_DEFAULTS = {
    "sparseColour": "#90ee90ff",  # alpha ignored — alphaMin used
    "denseColour": "#006400ff",  # alpha ignored — alphaMax used
    "alphaMin": 60,
    "alphaMax": 255,
}

# Burnt-since-the-survey marking, drawn INTO the vegetation layer (no new
# MBTiles layer) over cells where fire_stale.tif flags LiDAR-predates-most-
# recent-fire (see apply_fire_history). Not settings-driven: fixed styling so
# it reads the same across jobs/presets. The green density ramp is never
# touched: a grey fade read as thinner scrub in prod, so amber goes on top.
FIRE_STALE_AMBER = (217, 119, 6)
# Tile px. Must divide TILE_SIZE or lines break at tile edges
# (test_stale_overlay.py::test_stripes_join_across_a_tile_edge).
FIRE_STALE_STRIPE_PERIOD = 32
FIRE_STALE_STRIPE_HALF_WIDTH = 1.4  # tile px
FIRE_STALE_STRIPE_ALPHA = 130
FIRE_STALE_BAND_ALPHA = 120  # at the fire boundary, fading inwards as k ** 1.5
FIRE_STALE_LINE_ALPHA = 220
FIRE_STALE_LINE_FROM = 0.9  # k above this is the edge line, ~3 m of ground
# Boundary smoothing on the whole AOI, in metres (the fire raster has 100 m
# cells, so its stair-steps look crude): the stale mask gets 4 box passes
# ~37 m wide, then the thresholded shape 3 passes ~49 m wide, which makes the
# inner band roughly 40 m deep.
FIRE_STALE_SMOOTH_M = 37.0
FIRE_STALE_BAND_BLUR_M = 49.0

# Slope thresholds (degrees) → RGBA colour. Defaults for the Default preset.
SLOPE_DEFAULT_BANDS = [
    (40, 50, (255, 255, 0, 140)),  # yellow
    (50, 60, (255, 165, 0, 160)),  # orange
    (60, 70, (220, 38, 38, 180)),  # red
    (70, 90, (120, 0, 0, 200)),  # dark red
]

# Contour intervals visible at each zoom level
# Format: (zoom_min_inclusive, zoom_max_inclusive, interval_metres, major_every_n)
CONTOUR_ZOOM_INTERVALS_DEFAULT = [
    (12, 15, 50, 1),
    (15, 16, 10, 5),
    (17, 18, 5, 10),
]

CONTOUR_DEFAULTS = {
    "majorColour": (80, 60, 40, 220),
    "minorColour": (120, 90, 60, 160),
    "majorWidthM": 18,
    "minorWidthM": 8,
}

# How many stored contour-width units make one pixel at z18. Mirrors
# CONTOUR_WIDTH_UNITS_PER_PX in shared/src/topoSettings.ts, which is canonical
# (tests/test_layer_sync.py compares the two): a contour and an OSM feature line
# asked for the same width must be the same line, in the composite bake as on
# the live map.
CONTOUR_WIDTH_UNITS_PER_PX = 8

# Contour smoothing. Raw gdal_contour output on a LiDAR DTM is extremely knobbly
# — every cell-level wiggle becomes a vertex. That noise has two costs: the lines
# render jagged, and MapLibre can't place line-following elevation labels until
# you zoom right in (text-max-angle rejects the high local curvature), so labels
# stay hidden then flood in at once around z18.
#
# We smooth the *surface*, not the lines: a normalized Gaussian low-pass on the
# DTM, then contour the smoothed raster. Contours are level sets of the surface,
# and level sets of a continuous function cannot cross — so this is guaranteed
# crossing-free even where contours pack tight on cliffs, unlike per-line
# simplification (RDP/Chaikin/Visvalingam), which moves each line independently
# and can push neighbours through each other. It also drops tiny noise-induced
# contour loops and naturally smooths the curves. Done once, on the shared DTM,
# so the web vector tiles and the raster/export bake both benefit.
#
# Sigma is in ground metres (converted to cells via the DTM pixel size), so the
# knob is resolution-independent. Tunable — raise for smoother contours, lower to
# keep more terrain detail.
CONTOUR_SMOOTH_SIGMA_M = 3.0  # Gaussian smoothing sigma, ground metres


# Default per-feature render style metadata. Geometry kind (point vs line/poly),
# symbol glyphs and dash patterns are intrinsic to the category and not exposed
# in the per-job settings — those settings carry {enabled, colour, widthZ18}.
OSM_STYLE_META = {
    "waterway": {"colour": (40, 120, 220, 220), "width_z18": 3, "dash": None},
    "track": {"colour": (160, 100, 30, 220), "width_z18": 2, "dash": (4, 2)},
    "road": {"colour": (80, 80, 80, 230), "width_z18": 4, "dash": None},
    "building": {
        "colour": (160, 140, 120, 200),
        "width_z18": 2,
        "dash": None,
        "fill": (160, 140, 120, 60),
    },
    "power": {"colour": (200, 160, 0, 200), "width_z18": 1, "dash": (3, 4)},
    "campsite": {
        "colour": (0, 160, 80, 230),
        "point": True,
        "icon": "campsite.png",
        "size_z18": 20,
    },
    "peak": {
        "colour": (80, 50, 20, 240),
        "point": True,
        "icon": "peak.png",
        "size_z18": 18,
    },
    "spring": {
        "colour": (30, 90, 210, 230),
        "point": True,
        "icon": "spring.png",
        "size_z18": 18,
    },
    "gate": {
        "colour": (70, 70, 70, 220),
        "point": True,
        "icon": "gate.png",
        "size_z18": 18,
    },
    "cave": {
        "colour": (60, 30, 10, 230),
        "point": True,
        "icon": "cave.png",
        "size_z18": 18,
    },
    # Newly added features (disabled by default).
    "bridge": {"colour": (64, 48, 40, 230), "width_z18": 3, "dash": None},
    "ford": {
        "colour": (30, 144, 255, 230),
        "point": True,
        "icon": "ford.png",
        "size_z18": 20,
    },
    "waterfall": {
        "colour": (30, 106, 210, 240),
        "point": True,
        "icon": "waterfall.png",
        "size_z18": 20,
    },
    "trailhead": {
        "colour": (160, 64, 32, 230),
        "point": True,
        "icon": "trailhead.png",
        "size_z18": 20,
    },
    "viewpoint": {
        "colour": (128, 96, 32, 230),
        "point": True,
        "icon": "viewpoint.png",
        "size_z18": 20,
    },
    "hut": {
        "colour": (80, 56, 32, 230),
        "point": True,
        "icon": "hut.png",
        "size_z18": 20,
    },
}

# ---------------------------------------------------------------------------
# Render settings (per-job overrides loaded via --settings-json)
# ---------------------------------------------------------------------------

ALL_OSM_KEYS = tuple(OSM_STYLE_META.keys())

_HEX_RGBA_RE = re.compile(r"^#[0-9a-fA-F]{8}$")


def _parse_rgba_hex(hex_str: str) -> Tuple[int, int, int, int]:
    if not isinstance(hex_str, str) or not _HEX_RGBA_RE.match(hex_str):
        raise ValueError(f"Invalid RGBA hex: {hex_str!r}")
    n = int(hex_str[1:], 16)
    return ((n >> 24) & 0xFF, (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF)


def _default_render_settings() -> Dict[str, Any]:
    """Construct the Default preset dict matching shared/src/topoSettings.ts.

    Returns plain dicts/lists (JSON-serialisable) so the same shape can be
    serialised to disk, sent to subprocesses, and passed straight through
    without any wrapping types.
    """
    slope_bands = []
    for lo, hi, (r, g, b, a) in SLOPE_DEFAULT_BANDS:
        slope_bands.append(
            {
                "fromDeg": lo,
                "toDeg": hi,
                "colour": f"#{r:02x}{g:02x}{b:02x}{a:02x}",
            }
        )

    zoom_bands = []
    for zmin, zmax, interval, major_n in CONTOUR_ZOOM_INTERVALS_DEFAULT:
        zoom_bands.append(
            {
                "zoomMin": zmin,
                "zoomMax": zmax,
                "intervalM": interval,
                "majorEveryN": major_n,
            }
        )

    def _meta_hex(rgba: Tuple[int, int, int, int]) -> str:
        return f"#{rgba[0]:02x}{rgba[1]:02x}{rgba[2]:02x}{rgba[3]:02x}"

    features = {}
    for key in ALL_OSM_KEYS:
        meta = OSM_STYLE_META[key]
        enabled = key not in {
            "bridge",
            "ford",
            "waterfall",
            "trailhead",
            "viewpoint",
            "hut",
        }
        features[key] = {
            "enabled": enabled,
            "colour": _meta_hex(meta["colour"]),
            "widthZ18": meta.get("width_z18") or meta.get("size_z18") or 2,
        }

    return {
        "hillshade": {"enabled": True, **HILLSHADE_DEFAULTS},
        "slope": {"enabled": True, "bands": slope_bands},
        "vegetation": {
            "enabled": True,
            "minRatio": SCRUB_DENSITY_MIN_RATIO,
            "maxRatio": SCRUB_DENSITY_MAX_RATIO,
            "sparseColour": VEGETATION_DEFAULTS["sparseColour"],
            "denseColour": VEGETATION_DEFAULTS["denseColour"],
            "alphaMin": VEGETATION_DEFAULTS["alphaMin"],
            "alphaMax": VEGETATION_DEFAULTS["alphaMax"],
            "weightsEnabled": True,
            "formationWeights": dict(SVTM_FORMATION_MU),
        },
        "contours": {
            "enabled": True,
            "zoomBands": zoom_bands,
            "majorColour": _meta_hex(CONTOUR_DEFAULTS["majorColour"]),
            "minorColour": _meta_hex(CONTOUR_DEFAULTS["minorColour"]),
            "majorWidthM": CONTOUR_DEFAULTS["majorWidthM"],
            "minorWidthM": CONTOUR_DEFAULTS["minorWidthM"],
        },
        "features": {
            "enabled": True,
            "features": features,
        },
        "labelScale": 1,
    }


def _validate_vegetation_settings(veg: Dict[str, Any]) -> None:
    """Defence-in-depth validation. The API already validates the job's
    settings (shared/src/topoSettings.ts), but an out-of-band settings.json
    (a manual local run) still fails loud rather than producing garbage."""
    if not (0 <= float(veg["minRatio"]) < float(veg["maxRatio"]) <= 1):
        raise ValueError("vegetation minRatio/maxRatio invalid")
    _parse_rgba_hex(veg["sparseColour"])
    _parse_rgba_hex(veg["denseColour"])


def load_render_settings(path: Optional[str]) -> Dict[str, Any]:
    """The Default preset, with the vegetation layer's settings from `path`
    (the job's `vegetation`, the one layer the pipeline renders) over it."""
    settings = _default_render_settings()
    if not path:
        return settings
    with open(path, "r", encoding="utf-8") as f:
        raw = json.load(f)
    vegetation = raw.get("vegetation", {}) if isinstance(raw, dict) else None
    if not isinstance(vegetation, dict):
        raise ValueError("settings.vegetation must be an object")
    settings["vegetation"] = {**settings["vegetation"], **vegetation}
    _validate_vegetation_settings(settings["vegetation"])
    return settings


# ---------------------------------------------------------------------------
# Tile maths
# ---------------------------------------------------------------------------


def lon_lat_to_tile(lon: float, lat: float, zoom: int) -> Tuple[int, int]:
    n = 2**zoom
    x = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    y = int(
        (1.0 - math.log(math.tan(lat_r) + 1.0 / math.cos(lat_r)) / math.pi) / 2.0 * n
    )
    return x, y


def tile_to_bbox(x: int, y: int, zoom: int) -> Tuple[float, float, float, float]:
    """Return (lon_min, lat_min, lon_max, lat_max) for a tile."""
    n = 2**zoom
    lon_min = x / n * 360.0 - 180.0
    lon_max = (x + 1) / n * 360.0 - 180.0
    lat_max = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    lat_min = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    return lon_min, lat_min, lon_max, lat_max


def tile_bbox_mercator(x: int, y: int, zoom: int) -> Tuple[float, float, float, float]:
    """Return (xmin, ymin, xmax, ymax) in Web Mercator metres."""
    lon_min, lat_min, lon_max, lat_max = tile_to_bbox(x, y, zoom)

    def to_merc(lon, lat):
        R = 6378137.0
        mx = R * math.radians(lon)
        my = R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
        return mx, my

    xmin, ymax = to_merc(lon_min, lat_max)
    xmax, ymin = to_merc(lon_max, lat_min)
    return xmin, ymin, xmax, ymax


def ground_metres_per_pixel(zoom: int) -> float:
    """Approximate ground resolution at the equator for a given zoom level."""
    earth_circumference = 2 * math.pi * 6378137.0
    return earth_circumference / (TILE_SIZE * 2**zoom)


def tiles_for_bbox(
    lon_min, lat_min, lon_max, lat_max, zoom
) -> Generator[Tuple[int, int], None, None]:
    x0, y0 = lon_lat_to_tile(lon_min, lat_max, zoom)
    x1, y1 = lon_lat_to_tile(lon_max, lat_min, zoom)
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            yield x, y


def lonlat_to_world_px(lon: float, lat: float, zoom: int) -> Tuple[float, float]:
    """Continuous global Web-Mercator pixel coords at `zoom` (TILE_SIZE px per
    tile). The float counterpart of lon_lat_to_tile. Per-tile label placement
    uses this so every tile computes identical anchor positions for a line and
    they never disagree across tile boundaries."""
    world = (2**zoom) * TILE_SIZE
    x = (lon + 180.0) / 360.0 * world
    lat_r = math.radians(lat)
    y = (
        (1.0 - math.log(math.tan(lat_r) + 1.0 / math.cos(lat_r)) / math.pi)
        / 2.0
        * world
    )
    return x, y


def _point_at_distance(pts, seg_len, dist: float) -> Tuple[float, float]:
    """Interpolate the (x, y) at cumulative arc-length `dist` along `pts`."""
    acc = 0.0
    for i, d in enumerate(seg_len):
        if acc + d >= dist:
            t = (dist - acc) / d if d > 0 else 0.0
            x0, y0 = pts[i]
            x1, y1 = pts[i + 1]
            return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
        acc += d
    return pts[-1]


def line_label_anchors(
    coords, zoom: int, spacing_px: float
) -> List[Tuple[float, float]]:
    """Anchor points (global world-pixel xy) spaced ~spacing_px apart along a
    polyline, measured in Web-Mercator pixels at `zoom`. Deterministic from the
    full line geometry, so adjacent tiles agree on the anchors and never
    double-draw a label. Lines shorter than spacing_px get a single anchor at
    their arc-length midpoint so short lines still get one label."""
    if len(coords) < 2:
        return []
    pts = [lonlat_to_world_px(c[0], c[1], zoom) for c in coords]
    seg_len = [math.hypot(x1 - x0, y1 - y0) for (x0, y0), (x1, y1) in zip(pts, pts[1:])]
    total = sum(seg_len)
    if total <= 0.0:
        return []
    if total < spacing_px:
        return [_point_at_distance(pts, seg_len, total / 2.0)]
    anchors = []
    # Start half a step in so labels don't hug the line ends.
    target = spacing_px / 2.0
    while target < total:
        anchors.append(_point_at_distance(pts, seg_len, target))
        target += spacing_px
    return anchors


# Baked MBTiles tiles are viewed at native resolution in external GIS, where the
# on-screen ramp looks tiny — bump the base 3x. Independent of the user's
# labelScale, and intentionally larger than the live map's WEB_LABEL_BASE_SCALE
# (1.75, see frontend Map.tsx), so baked labels are bigger than the overlay.
EXPORT_LABEL_BASE_SCALE = 3.0


def label_font_size(zoom: int, scale: float = 1.0) -> int:
    """Baked label px from the web map's text-size ramp (interpolate linear zoom
    14→9px, 18→12px) × the user's global labelScale (default 1) × the export base
    bump. The 3× base makes baked tiles deliberately larger than the live overlay."""
    return max(
        1,
        int(
            round(
                (9 + (12 - 9) * (zoom - 14) / (18 - 14))
                * scale
                * EXPORT_LABEL_BASE_SCALE
            )
        ),
    )


def draw_dashed_line(draw, pts, fill, width: int, dash) -> None:
    """Draw a polyline as dashes. `dash` = (on, off) in line-width units, the
    same convention as MapLibre's line-dasharray. The dash phase carries across
    segments so the pattern stays continuous around bends."""
    on_px = max(1.0, dash[0] * width)
    off_px = max(1.0, dash[1] * width)
    period = on_px + off_px
    pos = 0.0  # distance walked so far, used to keep dashes continuous
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        seg = math.hypot(x1 - x0, y1 - y0)
        if seg <= 0:
            continue
        ux, uy = (x1 - x0) / seg, (y1 - y0) / seg
        d = 0.0
        while d < seg:
            phase = (pos + d) % period
            if phase < on_px:
                run = min(on_px - phase, seg - d)
                sx, sy = x0 + ux * d, y0 + uy * d
                ex, ey = x0 + ux * (d + run), y0 + uy * (d + run)
                draw.line([(sx, sy), (ex, ey)], fill=fill, width=width)
                d += run
            else:
                d += period - phase
        pos += seg


def tile_label_box(
    draw, world_xy, tile_x: int, tile_y: int, text: str, font
) -> Optional[Tuple[float, float, float, float]]:
    """Tile-local placement box (tx, ty, w, h) for a label anchored at global
    world-pixel `world_xy`, or None if the anchor isn't owned by this tile.
    Ownership uses half-open bounds → exactly one tile owns each anchor, so a
    label is never duplicated across tiles. The origin is clamped to keep the
    text fully inside the tile so it is never clipped at a tile edge."""
    wx, wy = world_xy
    ox = tile_x * TILE_SIZE
    oy = tile_y * TILE_SIZE
    if not (ox <= wx < ox + TILE_SIZE and oy <= wy < oy + TILE_SIZE):
        return None
    lx, ly = wx - ox, wy - oy
    bbox = draw.textbbox((0, 0), text, font=font)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx = min(max(2.0, lx - w / 2.0), TILE_SIZE - w - 2.0)
    ty = min(max(2.0, ly - h / 2.0), TILE_SIZE - h - 2.0)
    return (tx, ty, w, h)


def draw_label_box(draw, box, text: str, font, fill) -> None:
    """Draw `text` at a placement box from tile_label_box: white halo then
    coloured text on top."""
    tx, ty, _w, _h = box
    for dx, dy in [
        (-1, -1),
        (1, -1),
        (-1, 1),
        (1, 1),
        (0, -1),
        (0, 1),
        (-1, 0),
        (1, 0),
    ]:
        draw.text((tx + dx, ty + dy), text, fill=(255, 255, 255, 200), font=font)
    draw.text((tx, ty), text, fill=fill, font=font)


def declutter_labels(items):
    """Greedy per-tile min-distance declutter. `items` is an ordered list of
    (box, payload), higher-priority labels first, where box = (tx, ty, w, h).
    Keep a label only if its box, grown by LABEL_MIN_GAP_PX, overlaps no
    already-kept box. Returns kept payloads in input order. Per-tile only (no
    shared state) so cross-tile anchor ownership / determinism is unchanged."""
    kept = []
    kept_rects = []
    for box, payload in items:
        x0, y0, w, h = box
        r = (
            x0 - LABEL_MIN_GAP_PX,
            y0 - LABEL_MIN_GAP_PX,
            x0 + w + LABEL_MIN_GAP_PX,
            y0 + h + LABEL_MIN_GAP_PX,
        )
        if any(
            r[0] < k[2] and r[2] > k[0] and r[1] < k[3] and r[3] > k[1]
            for k in kept_rects
        ):
            continue
        kept_rects.append(r)
        kept.append(payload)
    return kept


# ---------------------------------------------------------------------------
# MBTiles helpers
# ---------------------------------------------------------------------------


def create_mbtiles(
    path: str,
    name: str,
    description: str = "",
    minzoom: int = ZOOM_MIN,
    maxzoom: int = ZOOM_MAX,
    attribution: Optional[str] = None,
) -> sqlite3.Connection:
    # Schema matches exactly what QGIS produces (confirmed working in Gaia):
    # - lowercase column types, no NOT NULL, no PRIMARY KEY on tiles
    # - UNIQUE INDEX only, no extra indexes
    # - no 'scheme' metadata field
    conn = sqlite3.connect(path)
    c = conn.cursor()
    c.executescript("""
        CREATE TABLE IF NOT EXISTS metadata (name text, value text);
        CREATE TABLE IF NOT EXISTS tiles (
            zoom_level  integer,
            tile_column integer,
            tile_row    integer,
            tile_data   blob
        );
        CREATE UNIQUE INDEX IF NOT EXISTS tile_index
            ON tiles (zoom_level, tile_column, tile_row);
    """)
    meta = [
        ("name", name),
        ("type", "overlay"),
        ("version", "1.1"),
        ("description", description),
        ("format", "png"),
        ("minzoom", str(minzoom)),
        ("maxzoom", str(maxzoom)),
    ]
    if attribution is not None:
        meta.append(("attribution", attribution))
    for k, v in meta:
        c.execute("INSERT OR REPLACE INTO metadata (name, value) VALUES (?,?)", (k, v))
    conn.commit()
    return conn


def insert_tile(conn: sqlite3.Connection, z: int, x: int, y: int, png_bytes: bytes):
    """Insert one tile. MBTiles Y axis is TMS (flipped from XYZ)."""
    tms_y = (2**z - 1) - y
    conn.execute(
        "INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)",
        (z, x, tms_y, sqlite3.Binary(png_bytes)),
    )


def finalise_bounds(
    conn: sqlite3.Connection,
    lon_min,
    lat_min,
    lon_max,
    lat_max,
    center_zoom: int = (ZOOM_MIN + ZOOM_MAX) // 2,
):
    # Round to 6dp — full float precision in bounds strings causes parse
    # failures in some MBTiles consumers including older Gaia versions.
    lo_lon = round(lon_min, 6)
    lo_lat = round(lat_min, 6)
    hi_lon = round(lon_max, 6)
    hi_lat = round(lat_max, 6)
    cx = round((lo_lon + hi_lon) / 2, 6)
    cy = round((lo_lat + hi_lat) / 2, 6)
    bounds = f"{lo_lon},{lo_lat},{hi_lon},{hi_lat}"
    center = f"{cx},{cy},{center_zoom}"
    conn.execute("INSERT OR REPLACE INTO metadata VALUES ('bounds',?)", (bounds,))
    conn.execute("INSERT OR REPLACE INTO metadata VALUES ('center',?)", (center,))
    conn.commit()


# ---------------------------------------------------------------------------
# Step 1 – Extract and inspect the ELVIS ZIP
# ---------------------------------------------------------------------------

# Pipeline mode constants. When a point cloud is present, Mode C runs and
# any bundled DEM is ignored ("LAZ wins", tests/test_zip_extract.py).
MODE_LAZ_ONLY = "C"  # Full PDAL DTM + DSM (point cloud present — preferred)
MODE_DEM_ONLY = "A"  # Pre-built DEM only, no point cloud – no vegetation layer


@dataclass
class ElvisContents:
    mode: str  # MODE_* constant
    las_files: List[Path]  # .laz/.las files (may be empty)
    dem_files: List[Path]  # .tif DEM files (may be empty)
    has_vegetation: bool  # whether CHM can be built

    def describe(self) -> str:
        lines = ["  Pipeline mode : " + self.mode]
        if self.dem_files:
            lines.append(f"  DEM files     : {len(self.dem_files)} GeoTIFF(s)")
        if self.las_files:
            lines.append(f"  LAZ/LAS files : {len(self.las_files)} point cloud(s)")
        lines.append(
            f"  Vegetation    : {'✓ available' if self.has_vegetation else '✗ not available (no LAZ/LAS for DSM)'}"
        )
        return "\n".join(lines)


def _safe_extract_zip(zip_path: str, work_dir: str) -> None:
    """
    Extract a user-supplied ZIP into ``work_dir``, rejecting any entry that
    would escape the target directory (zip-slip) or that is a symlink.

    The ELVIS upload is fully attacker-controlled (presigned PUT). Although
    modern CPython's ``extractall`` normalizes leading ``/`` and ``..``, we do
    not rely on stdlib behaviour: every entry is validated explicitly and the
    first unsafe entry raises ``RuntimeError`` (mapped to a safe user message by
    ``worker.py``'s ``safe_error_message``). Symlink entries are rejected
    outright since a symlink followed by a later write can still escape.
    """
    work_root = os.path.realpath(work_dir)
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            name = info.filename
            # Reject absolute paths and explicit parent-dir traversal.
            if name.startswith("/") or name.startswith("\\") or os.path.isabs(name):
                raise RuntimeError("ZIP contains an unsafe absolute path entry.")
            normalized = name.replace("\\", "/")
            if ".." in normalized.split("/"):
                raise RuntimeError("ZIP contains an unsafe path-traversal entry.")
            # Reject symlinks (Unix mode stored in the high 16 bits of external_attr).
            mode = info.external_attr >> 16
            if mode and stat.S_ISLNK(mode):
                raise RuntimeError(
                    "ZIP contains a symlink entry, which is not allowed."
                )
            # Final containment check on the resolved path.
            dest = os.path.realpath(os.path.join(work_root, name))
            if dest != work_root and not dest.startswith(work_root + os.sep):
                raise RuntimeError(
                    "ZIP entry would extract outside the work directory."
                )
        zf.extractall(work_dir)


def extract_elvis_zip(zip_path: str, work_dir: str) -> ElvisContents:
    """
    Unzip and detect what ELVIS has provided, choosing the fastest pipeline.

    Priority:
      - .tif files    → treat as pre-built DEM (skip DTM PDAL pass)
      - .laz/.las     → point clouds (needed for DSM / vegetation)
    """
    log.info(f"Extracting {zip_path} …")
    _safe_extract_zip(zip_path, work_dir)

    las_files = list(Path(work_dir).rglob("*.laz")) + list(
        Path(work_dir).rglob("*.las")
    )
    all_tifs = list(Path(work_dir).rglob("*.tif")) + list(
        Path(work_dir).rglob("*.tiff")
    )
    # Exclude any derivative products that might be bundled in some ELVIS packages
    dem_files = [
        t
        for t in all_tifs
        if not any(
            kw in t.stem.lower()
            for kw in ("hillshade", "slope", "aspect", "colour", "color", "rgb")
        )
    ]

    if not las_files and not dem_files:
        raise RuntimeError(
            "No usable files found in ZIP. Expected .laz/.las point clouds "
            "and/or .tif DEM rasters."
        )

    if las_files:
        # LAZ wins. A point cloud yields full quality (LiDAR-derived DTM +
        # vegetation) via the PDAL pipeline. Any DEM ELVIS bundles alongside is
        # ignored: for NSW 1 m data the supplied DEM is itself LiDAR-derived, so
        # it adds nothing, and honouring it would silently switch the run to a
        # different mode on a DEM the user never asked for.
        mode = MODE_LAZ_ONLY
        has_veg = True
        if dem_files:
            log.info(
                f"Ignoring {len(dem_files)} bundled DEM tile(s) — using "
                "LiDAR-derived terrain from the point cloud."
            )
    elif dem_files:
        # DEM only, no point cloud: terrain + contours, but no vegetation layer.
        mode = MODE_DEM_ONLY
        has_veg = False
    else:
        # Unreachable — the empty-input case raised above; kept for clarity.
        raise RuntimeError("No usable LiDAR or DEM input found in ZIP.")

    contents = ElvisContents(
        mode=mode,
        las_files=las_files,
        dem_files=dem_files,
        has_vegetation=has_veg,
    )

    log.info(f"ELVIS contents detected:\n{contents.describe()}")
    log.info(
        "Point clouds in the ZIP"
        if mode == MODE_LAZ_ONLY
        else "No point clouds in the ZIP: no vegetation layer"
    )

    if not has_veg:
        log.warning(
            "No LAZ/LAS files found — vegetation layer will be SKIPPED. "
            "If you want the vegetation layer, include LAZ files in the ZIP."
        )

    return contents


# ---------------------------------------------------------------------------
# Step 2 – Point cloud → DSM / DTM rasters via PDAL
# ---------------------------------------------------------------------------


def build_pipeline_full(
    las_files: List[str],
    out_dtm: str,
    out_scrub_low: str,
    out_scrub_high: str,
    out_below_count: str,
    out_all_count: str,
    resolution: float = 1.0,
    *,
    ground: str,
) -> dict:
    """PDAL pipeline: LAZ → DTM (ground) + strata/below/all-return count rasters.

    Ground is the survey's own class 2 (`ground="class2"`), or ground found
    by filters.smrf for a survey with no class 2 at all (`ground="smrf"`),
    sharpen.py's rule: on a classified survey SMRF reads canopy as ground
    (tests/test_pipeline_build.py). filters.hag_nn then assigns
    HeightAboveGround to every point from the class 2 points. The scrub band (0.25–SCRUB_BAND_MAX_M m
    HAG) is split into two vertical strata weighted for push-through
    difficulty, plus a below-band count and an unfiltered all-return count:
      - scrub_low:  0.25 ≤ HAG < SCRUB_STRATUM_LOW_MAX_M m (grass/sedge/low
        scrub — more passable)
      - scrub_high: SCRUB_STRATUM_LOW_MAX_M ≤ HAG ≤ SCRUB_BAND_MAX_M m
        (head-high woody regrowth — harder push-through)
      - below_count: HAG < 0.25 m (ground + low litter)
      - all_count: every return regardless of HAG (per-cell capture density —
        used downstream to density-normalize the confidence mask; see
        SCRUB_DENSITY_REFERENCE_ALL_RETURNS)

    NRD = weighted_scrub / (scrub_low + scrub_high + below_count), where
    weighted_scrub = SCRUB_STRATUM_WEIGHT_LOW * scrub_low +
    SCRUB_STRATUM_WEIGHT_HIGH * scrub_high — the proportion of near-ground
    pulses intercepted by walking-height vegetation, weighted for how hard
    that vegetation is to push through, rather than passing through to the
    ground. Including ground returns in the denominator compensates for
    canopy occlusion.

    A noise/overlap-class filter and a ±20° scan-angle gate apply to all four
    count rasters (but NOT the DTM, which still needs all ground returns
    regardless of scan angle).

    Rasters are produced in the LAZ's NATIVE CRS (no filters.reprojection):
    ELVIS tiles are axis-aligned squares in MGA/UTM, so rasterizing natively
    yields a clean axis-aligned grid with no rotation wedge. The whole stack is
    warped to Web Mercator once, as a raster, after the footprint (see
    reproject_raster_to_web_mercator). Reprojecting points first instead would
    rasterize a rotated quad into an axis-aligned 3857 grid, leaving triangular
    nodata wedges.
    """
    # Note on classification: for SMRF, filters.assign wipes incoming
    # Classification to 0 so smrf has a clean slate to assign 1 (unclassified)
    # / 2 (ground). That destroys ASPRS noise/overlap codes (7/12/18), so those
    # points are dropped first with filters.range, which removes points
    # outright rather than reclassifying (and drops them for class 2 too).
    # PDAL filter expression parser has no function support (no abs()), so
    # the scan-angle gate is written as an explicit range comparison.
    scrub_low_where = (
        f"HeightAboveGround >= 0.25 && HeightAboveGround < {SCRUB_STRATUM_LOW_MAX_M} "
        f"&& ScanAngleRank >= -{PDAL_SCAN_ANGLE_MAX} "
        f"&& ScanAngleRank <= {PDAL_SCAN_ANGLE_MAX}"
    )
    scrub_high_where = (
        f"HeightAboveGround >= {SCRUB_STRATUM_LOW_MAX_M} && HeightAboveGround <= {SCRUB_BAND_MAX_M} "
        f"&& ScanAngleRank >= -{PDAL_SCAN_ANGLE_MAX} "
        f"&& ScanAngleRank <= {PDAL_SCAN_ANGLE_MAX}"
    )
    below_where = (
        f"HeightAboveGround < 0.25 "
        f"&& ScanAngleRank >= -{PDAL_SCAN_ANGLE_MAX} "
        f"&& ScanAngleRank <= {PDAL_SCAN_ANGLE_MAX}"
    )
    # All-return count: only the scan-angle gate, no HAG filter — per-cell
    # capture density used to density-normalize the confidence mask.
    all_where = (
        f"ScanAngleRank >= -{PDAL_SCAN_ANGLE_MAX} "
        f"&& ScanAngleRank <= {PDAL_SCAN_ANGLE_MAX}"
    )
    readers = [{"type": "readers.las", "filename": f} for f in las_files]
    return {
        "pipeline": readers
        + [
            # No filters.reprojection — rasterize in the LAZ's native CRS; the
            # raster is warped to Web Mercator later (see module/function docs).
            # Drop ASPRS noise (7, 18) and overlap (12) points before smrf
            # touches Classification.
            {
                "type": "filters.range",
                "limits": "Classification![7:7],Classification![12:12],Classification![18:18]",
            },
        ]
        + (
            [
                {"type": "filters.assign", "assignment": "Classification[:]=0"},
                {"type": "filters.smrf"},
            ]
            if ground == "smrf"
            else []
        )
        + [
            {"type": "filters.hag_nn"},
            # DTM: mean elevation of ground-classified points.
            {
                "type": "writers.gdal",
                "filename": out_dtm,
                "resolution": resolution,
                "output_type": "mean",
                "where": "Classification == 2",
                "nodata": -9999,
                "gdalopts": "COMPRESS=LZW",
            },
            # Low scrub stratum return count (grass/sedge/low-scrub — more passable).
            {
                "type": "writers.gdal",
                "filename": out_scrub_low,
                "resolution": resolution,
                "output_type": "count",
                "where": scrub_low_where,
                "nodata": 0,
                "gdalopts": "COMPRESS=LZW",
            },
            # High scrub stratum return count (head-high woody regrowth — harder push-through).
            {
                "type": "writers.gdal",
                "filename": out_scrub_high,
                "resolution": resolution,
                "output_type": "count",
                "where": scrub_high_where,
                "nodata": 0,
                "gdalopts": "COMPRESS=LZW",
            },
            # Below-band return count (HAG < 0.25 m: ground + low litter).
            {
                "type": "writers.gdal",
                "filename": out_below_count,
                "resolution": resolution,
                "output_type": "count",
                "where": below_where,
                "nodata": 0,
                "gdalopts": "COMPRESS=LZW",
            },
            # All-return count (no HAG filter) — per-cell capture density,
            # used to density-normalize the confidence mask downstream.
            {
                "type": "writers.gdal",
                "filename": out_all_count,
                "resolution": resolution,
                "output_type": "count",
                "where": all_where,
                "nodata": 0,
                "gdalopts": "COMPRESS=LZW",
            },
        ]
    }


def _distinct_raster_crs(paths: List[str]) -> set:
    """Set of distinct projection WKTs across the given rasters."""
    wkts = set()
    for p in paths:
        ds = gdal.Open(p)
        wkts.add(ds.GetProjection())
        ds = None
    return wkts


def reproject_raster_to_web_mercator(
    src_path: str, dst_path: str, nodata: float, resample: str = "cubic"
):
    """Warp a raster to EPSG:3857, turning out-of-footprint cells into clean nodata.

    INIT_DEST=NO_DATA stops resampling from averaging valid + nodata at the
    rotated edge, so the triangular gaps left by rotating an axis-aligned native
    grid into Web Mercator stay nodata (transparent) instead of being fabricated
    into "spaghetti". srcNodata/dstNodata propagate the hole value. Idempotent on
    already-3857 input (a same-CRS resample).
    """
    gdal.Warp(
        dst_path,
        src_path,
        dstSRS=f"EPSG:{WEB_MERCATOR_EPSG}",
        srcNodata=nodata,
        dstNodata=nodata,
        resampleAlg=resample,
        warpOptions=["INIT_DEST=NO_DATA"],
        creationOptions=["COMPRESS=LZW"],
    )


def _merge_raster_tiles(
    tile_paths: List[str], out_path: str, nodata: float = -9999, resample: str = "cubic"
):
    """Mosaic per-tile PDAL GeoTIFFs into one, preserving native CRS when possible.

    Tiles come out of PDAL in the LAZ's native CRS. When they all share one CRS
    (the normal case — a job is a single MGA/UTM zone), the mosaic stays native
    and axis-aligned (no rotation wedge); it is warped to Web Mercator later as a
    raster. When tiles span multiple CRSs (rare: a job crossing a zone boundary),
    fall back to reprojecting each tile to Web Mercator first — that reintroduces
    per-tile edge wedges but yields a single consistent grid.
    """
    if len(tile_paths) == 1:
        shutil.copy2(tile_paths[0], out_path)
        return
    if len(_distinct_raster_crs(tile_paths)) > 1:
        log.warning(
            "Input tiles span multiple CRSs — reprojecting each to Web "
            "Mercator before mosaic (edge wedges may appear)."
        )
        merc_tiles = []
        for i, t in enumerate(tile_paths):
            m = out_path.replace(".tif", f"_merc_{i}.tif")
            reproject_raster_to_web_mercator(t, m, nodata, resample)
            merc_tiles.append(m)
        tile_paths = merc_tiles
    vrt_path = out_path.replace(".tif", "_merge.vrt")
    gdal.BuildVRT(vrt_path, tile_paths)
    gdal.Warp(out_path, vrt_path, creationOptions=["COMPRESS=LZW"])


def run_pdal_pipeline(pipeline: dict, work_dir: str, label: str = "pipeline"):
    pipeline_path = os.path.join(work_dir, f"{label}.json")
    with open(pipeline_path, "w") as f:
        json.dump(pipeline, f)
    log.info("Running PDAL pipeline (this is the longest step) …")
    result = subprocess.run(
        ["pdal", "pipeline", pipeline_path], capture_output=True, text=True
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"PDAL failed:\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
        )
    log.info("PDAL pipeline complete.")


# Peak memory of one tile's PDAL pipeline per point it reads, by its ground:
# PDAL holds the whole cloud, its height above ground, the index hag_nn
# searches and five rasters, and SMRF its own grids over the tile as well.
# Measured on one Category 2 tile of 2.58 M points: 466 MiB on its class 2
# (~190 bytes a point), 1,122 MiB through SMRF (~455). A 57.6 M point
# Category 1 tile passed 4.6 GB on a box that was swapping, so its peak is
# not known: the small tile's figure, which carries the rasters' fixed share,
# is the cautious one for it.
GRID_BYTES_PER_POINT = {"class2": 190, "smrf": 460}
# The rasters and SMRF's grids are sized by the tile's extent, not its points:
# a tile with fewer points than the measured one is counted as that one.
GRID_MEASURED_POINTS = 2_600_000
# Of the memory the container may still use, the share the tiles' PDAL
# pipelines may take.
GRID_MEMORY_SHARE = 0.7


def _grid_tile(job: Tuple[int, str, str, Dict[str, str], str, float]) -> None:
    """One point cloud to its five rasters, on its own class 2 or SMRF's."""
    i, laz, ground, tile, work_dir, resolution = job
    pipeline = build_pipeline_full(
        [laz],
        tile["dtm"],
        tile["scrub_low"],
        tile["scrub_high"],
        tile["below"],
        tile["all"],
        resolution,
        ground=ground,
    )
    run_pdal_pipeline(pipeline, work_dir, label=f"pipeline_full_{i}")


def run_pdal_per_tile(
    terrain_tiles: List[str],
    veg_tiles: List[str],
    out_dtm: str,
    out_scrub_low: str,
    out_scrub_high: str,
    out_below_count: str,
    out_all_count: str,
    work_dir: str,
    resolution: float = 1.0,
    workers: int = 1,
):
    """Each LAZ file to its own rasters (DTM + strata/below/all counts), then
    merge. Each tile is grounded on its own class 2 where it has any, and on
    SMRF's where it has none (tests/test_pipeline_build.py `TestGroundPerTile`).

    `terrain_tiles` and `veg_tiles` are the per-footprint survey selections
    (see select_surveys_by_layer): the DTM mosaic is built ONLY from the
    density-picked terrain tiles, and the vegetation-return count mosaics ONLY
    from the recency-picked veg tiles. Feeding each mosaic its selected subset
    (rather than every tile) is what removes the old order-dependent
    "last-raster-in-VRT-wins" ambiguity when surveys overlap. The union of the
    two selections is gridded exactly once — a tile chosen by both policies is
    not re-run.

    Tiles are gridded side by side, as many as the largest fits in memory
    with (`TestGroundPerTile`): each is its own PDAL process, so a thread
    only waits on it.
    """
    union = list(dict.fromkeys(terrain_tiles + veg_tiles))  # ordered-unique
    # laz path → its five per-tile GeoTIFF paths.
    grids: Dict[str, Dict[str, str]] = {
        laz: {
            "dtm": os.path.join(work_dir, f"dtm_tile_{i}.tif"),
            "scrub_low": os.path.join(work_dir, f"scrub_low_tile_{i}.tif"),
            "scrub_high": os.path.join(work_dir, f"scrub_high_tile_{i}.tif"),
            "below": os.path.join(work_dir, f"below_tile_{i}.tif"),
            "all": os.path.join(work_dir, f"all_tile_{i}.tif"),
        }
        for i, laz in enumerate(union)
    }
    # Each tile's ground is found first: it sets what the tile's pipeline
    # holds in memory. The search streams, so every tile is asked at once.
    with ThreadPoolExecutor(workers) as pool:
        grounds = [
            "class2" if found else "smrf" for found in pool.map(has_class2, union)
        ]
    largest = max(
        (
            GRID_BYTES_PER_POINT[ground] * max(point_count(laz), GRID_MEASURED_POINTS)
            for laz, ground in zip(union, grounds)
        ),
        default=0,
    )
    n = jobs_in_memory(workers, largest, available_memory(), GRID_MEMORY_SHARE)
    log.info(f"PDAL: {len(union)} tile(s), {n} at a time")
    jobs = [
        (i, laz, grounds[i], grids[laz], work_dir, resolution)
        for i, laz in enumerate(union)
    ]
    # Heartbeat: PDAL is the other long phase. A report as each tile ends
    # keeps last_progress_at fresh through the whole PDAL pass, so the
    # stall-reaper doesn't false-kill a big job before render starts.
    _write_progress(0, len(union), "pdal")
    with ThreadPoolExecutor(n) as pool:
        futures = [pool.submit(_grid_tile, job) for job in jobs]
        try:
            for k, done in enumerate(as_completed(futures), 1):
                done.result()
                _write_progress(k, len(union), "pdal")
        except BaseException:
            # A tile failed: the tiles still queued are not gridded first.
            # Left to the `with`, they all would be, with no progress
            # written meanwhile (`TestGroundPerTile`).
            pool.shutdown(cancel_futures=True)
            raise

    merges = [
        ("DTM", terrain_tiles, "dtm", out_dtm, -9999, "cubic"),
        ("scrub-low-count", veg_tiles, "scrub_low", out_scrub_low, 0, "bilinear"),
        ("scrub-high-count", veg_tiles, "scrub_high", out_scrub_high, 0, "bilinear"),
        ("below-count", veg_tiles, "below", out_below_count, 0, "bilinear"),
        ("all-return-count", veg_tiles, "all", out_all_count, 0, "bilinear"),
    ]

    for name, tiles, *_ in merges:
        log.info(f"Merging {len(tiles)} {name} tiles …")
    side_by_side(
        [
            (_merge_raster_tiles, [grids[t][key] for t in tiles], out, nodata, resample)
            for _, tiles, key, out, nodata, resample in merges
        ],
        workers,
    )

    for tile in grids.values():
        for p in tile.values():
            os.remove(p)


def _binary_close(mask: np.ndarray, radius: int = 5) -> np.ndarray:
    """Morphological close on a 0/1 uint8 mask: dilate then erode by `radius` cells.

    Hand-rolled with a separable square structuring element so we don't pull in
    scipy. For each pass (dilate, erode), shifts the mask by 1 cell in each of
    the 4 cardinal directions `radius` times. Bridges nodata gaps narrower than
    2*radius cells before polygonization.
    """
    if radius <= 0:
        return mask
    m = mask.astype(np.uint8, copy=True)
    h, w = m.shape

    def dilate_once(a):
        out = a.copy()
        out[1:, :] |= a[:-1, :]
        out[:-1, :] |= a[1:, :]
        out[:, 1:] |= a[:, :-1]
        out[:, :-1] |= a[:, 1:]
        return out

    def erode_once(a):
        out = a.copy()
        out[1:, :] &= a[:-1, :]
        out[:-1, :] &= a[1:, :]
        out[:, 1:] &= a[:, :-1]
        out[:, :-1] &= a[:, 1:]
        return out

    for _ in range(radius):
        m = dilate_once(m)
    for _ in range(radius):
        m = erode_once(m)
    return m


# Rows read at a time where only a raster's valid cells are wanted. Read
# whole, a grid's heights and the masks made from them took 8 bytes a cell,
# which grows with the area where nothing else in sharpen.py does.
VALID_BLOCK_ROWS = 1024


def _valid_blocks(band):
    """(first row, mask of the finite, non-nodata cells) for each block of rows."""
    nodata = band.GetNoDataValue()
    for top in range(0, band.YSize, VALID_BLOCK_ROWS):
        rows = min(VALID_BLOCK_ROWS, band.YSize - top)
        arr = band.ReadAsArray(0, top, band.XSize, rows).astype(np.float32)
        valid = np.isfinite(arr)
        if nodata is not None:
            valid &= arr != float(nodata)
        yield top, valid


def raster_has_valid_pixels(raster_path: str) -> bool:
    """True if the raster's first band has at least one valid (non-nodata,
    finite) pixel.

    Used to detect an all-nodata pre-built DEM — ELVIS occasionally bundles
    empty DEM tiles with a LiDAR request. Matches the validity definition in
    compute_data_footprint (nodata value + finite), so a DEM this rejects is
    exactly one that would polygonize to an empty footprint downstream.
    """
    try:
        ds = gdal.Open(raster_path)
    except RuntimeError:
        # GDAL raises here only when UseExceptions() is enabled (e.g. under the
        # test harness); without it a bad path returns None. Treat both as
        # "no valid data".
        return False
    if ds is None:
        return False
    return any(valid.any() for _, valid in _valid_blocks(ds.GetRasterBand(1)))


def compute_data_footprint(dtm_path: str, dst_geojson_path: str):
    """Polygonize the valid-pixel mask of a DTM raster → tight WGS84 footprint GeoJSON.

    Produces a single connected outer footprint with no interior holes.
    Pipeline:
      1. Build a 1 m valid-pixel binary mask.
      2. Downsample 10× for speed (~10 m effective resolution).
      3. Morphologically close the downsampled mask with a 2-cell radius
         (~20 m) so narrow residual nodata strips along LAZ-tile seams are
         bridged before polygonization, without dilating the outer edge.
      4. Polygonize, union, keep the largest connected component, take its
         exterior ring (drops any interior holes).
      5. Simplify (~50 m tolerance) and reproject to WGS84.
    """
    ds = gdal.Open(dtm_path)

    # The 1 m mask goes to a file a block of rows at a time (VALID_BLOCK_ROWS).
    mask_path = dst_geojson_path + "_mask.tif"
    mask_ds = gdal.GetDriverByName("GTiff").Create(
        mask_path,
        ds.RasterXSize,
        ds.RasterYSize,
        1,
        gdal.GDT_Byte,
        options=["COMPRESS=DEFLATE", "TILED=YES"],
    )
    mask_ds.SetGeoTransform(ds.GetGeoTransform())
    mask_ds.SetProjection(ds.GetProjection())
    for top, valid in _valid_blocks(ds.GetRasterBand(1)):
        mask_ds.GetRasterBand(1).WriteArray(valid.astype(np.uint8), 0, top)
    mask_ds.FlushCache()
    mem_drv = gdal.GetDriverByName("MEM")

    # Downsample for faster polygonization, by COVERAGE not nearest-neighbour:
    # warp the 0/1 mask as Float32 with averaging, then treat any cell with a
    # nonzero fraction as valid. This keeps a coarse cell whenever *any* 1 m
    # ground return falls in it — essential because the ground mask is sparse
    # (~40% valid), so NN sampling would erode the perimeter inward.
    scale = FOOTPRINT_DOWNSAMPLE_SCALE
    new_x = max(1, ds.RasterXSize // scale)
    new_y = max(1, ds.RasterYSize // scale)
    gt = ds.GetGeoTransform()
    frac_ds = mem_drv.Create("", new_x, new_y, 1, gdal.GDT_Float32)
    frac_ds.SetGeoTransform((gt[0], gt[1] * scale, 0, gt[3], 0, gt[5] * scale))
    frac_ds.SetProjection(ds.GetProjection())
    gdal.Warp(frac_ds, mask_ds, resampleAlg=gdal.GRA_Average)
    small_arr = (frac_ds.GetRasterBand(1).ReadAsArray() > 0).astype(np.uint8)
    frac_ds = None

    # Morphological close: dilate then erode by FOOTPRINT_CLOSE_RADIUS_CELLS.
    # Bridges groundless voids (water, dense canopy) up to 2*radius wide,
    # without net-expanding the outer edge.
    closed_arr = _binary_close(small_arr, radius=FOOTPRINT_CLOSE_RADIUS_CELLS)
    small_ds = mem_drv.Create("", new_x, new_y, 1, gdal.GDT_Byte)
    small_ds.SetGeoTransform((gt[0], gt[1] * scale, 0, gt[3], 0, gt[5] * scale))
    small_ds.SetProjection(ds.GetProjection())
    small_ds.GetRasterBand(1).WriteArray(closed_arr)

    # Polygonize
    tmp_path = dst_geojson_path + "_tmp.geojson"
    drv = ogr.GetDriverByName("GeoJSON")
    if os.path.exists(tmp_path):
        drv.DeleteDataSource(tmp_path)
    poly_ds = drv.CreateDataSource(tmp_path)
    src_srs = osr.SpatialReference()
    src_srs.ImportFromWkt(ds.GetProjection())
    poly_layer = poly_ds.CreateLayer("footprint", srs=src_srs, geom_type=ogr.wkbPolygon)
    poly_layer.CreateField(ogr.FieldDefn("val", ogr.OFTInteger))
    gdal.Polygonize(small_ds.GetRasterBand(1), None, poly_layer, 0)
    poly_ds.FlushCache()
    poly_ds = None
    small_ds = None
    mask_ds = None

    # Union value==1 polygons, take outer boundary only
    in_ds = ogr.Open(tmp_path)
    in_layer = in_ds.GetLayer()
    polys = []
    for feat in in_layer:
        if feat.GetField("val") == 1:
            geom = feat.GetGeometryRef()
            if geom:
                polys.append(shape(json.loads(geom.ExportToJson())))
    in_ds = None

    if not polys:
        log.warning(
            "No valid pixels found — falling back to full raster bbox for footprint"
        )
        xmin = gt[0]
        xmax = gt[0] + gt[1] * ds.RasterXSize
        ymax = gt[3]
        ymin = gt[3] + gt[5] * ds.RasterYSize
        footprint_merc = shapely_box(xmin, ymin, xmax, ymax)
    else:
        merged = unary_union(polys)
        # Keep every component large enough to be real data; drop only stray-point
        # noise (components below a fraction of the largest): taking only the
        # largest would erase valid lobes where ground returns are locally sparse.
        # Rebuild each kept component from its exterior ring to drop interior holes.
        components = (
            list(merged.geoms) if merged.geom_type == "MultiPolygon" else [merged]
        )
        components = [g for g in components if g.geom_type == "Polygon" and g.area > 0]
        if not components:
            xmin = gt[0]
            xmax = gt[0] + gt[1] * ds.RasterXSize
            ymax = gt[3]
            ymin = gt[3] + gt[5] * ds.RasterYSize
            footprint_merc = shapely_box(xmin, ymin, xmax, ymax)
        else:
            max_area = max(g.area for g in components)
            kept = [
                Polygon(g.exterior)
                for g in components
                if g.area >= FOOTPRINT_MIN_COMPONENT_AREA_FRAC * max_area
            ]
            footprint_merc = unary_union(kept)

    # Simplify (Web Mercator metres). Kept tight so the ring doesn't pull inward
    # across convex corners and re-clip real data.
    footprint_merc = footprint_merc.simplify(
        FOOTPRINT_SIMPLIFY_TOL_M, preserve_topology=True
    )

    # Reproject to WGS84 via OGR
    tgt_srs = osr.SpatialReference()
    tgt_srs.ImportFromEPSG(WGS84_EPSG)
    src_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    tgt_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(src_srs, tgt_srs)
    ds = None

    geom_ogr = ogr.CreateGeometryFromJson(json.dumps(mapping(footprint_merc)))
    geom_ogr.Transform(transform)
    footprint_wgs84 = shape(json.loads(geom_ogr.ExportToJson()))

    with open(dst_geojson_path, "w") as f:
        json.dump(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": mapping(footprint_wgs84),
                        "properties": {},
                    }
                ],
            },
            f,
        )

    for work_file in (tmp_path, mask_path):
        try:
            os.remove(work_file)
        except OSError:
            pass
    log.info(f"Data footprint computed → {dst_geojson_path}")


def align_raster_to_reference(src_path: str, ref_path: str, dst_path: str):
    """
    Warp src_path to exactly match the projection, extent, and pixel grid
    of ref_path, writing the result to dst_path.

    This is required when rasters come from different processing paths and may
    have different CRS, resolution, or pixel alignment (e.g. aligning the PDAL
    NRD-count rasters onto the DTM pixel grid before computing density).
    """
    ref_ds = gdal.Open(ref_path)
    gt = ref_ds.GetGeoTransform()
    proj = ref_ds.GetProjection()
    cols = ref_ds.RasterXSize
    rows = ref_ds.RasterYSize

    # Compute exact bounding box from reference geotransform
    xmin = gt[0]
    xmax = gt[0] + gt[1] * cols
    ymax = gt[3]
    ymin = gt[3] + gt[5] * rows  # gt[5] is negative

    gdal.Warp(
        dst_path,
        src_path,
        dstSRS=proj,
        outputBounds=(xmin, ymin, xmax, ymax),
        width=cols,
        height=rows,
        resampleAlg="bilinear",
        dstNodata=-9999,
        creationOptions=["COMPRESS=LZW"],
    )
    ref_ds = None


# Cells of the area the density step holds at a time: a strip of whole rows.
# Its arrays are a strip in size (tests/test_scrub_strata.py `TestDensityStrips`
# holds what a strip reads), so they follow the area's width and not its
# extent: tiles that do not form a compact block cost it no more memory than a
# block of them.
STRIP_CELLS = 4_000_000


def strip_rows(width: int) -> int:
    """Rows in a strip of a raster `width` cells wide: never fewer than give
    each of 8 threads a band of the bilateral filter."""
    return max(8 * BILATERAL_BAND_ROWS, STRIP_CELLS // width)


class _Rows:
    """Rows from an iterator of row blocks, handed out however many at a time
    the reader asks for."""

    def __init__(self, blocks: Iterable[np.ndarray]):
        self._blocks = iter(blocks)
        self._held: Optional[np.ndarray] = None

    def read(self, rows: int) -> np.ndarray:
        parts, have = [], 0
        while have < rows:
            block = self._held if self._held is not None else next(self._blocks)
            self._held = None
            take = min(rows - have, len(block))
            parts.append(block[:take])
            if take < len(block):
                self._held = block[take:]
            have += take
        return parts[0] if len(parts) == 1 else np.vstack(parts)


def _window_sums(padded: np.ndarray, k: int) -> np.ndarray:
    """Sums of the k×k windows of `padded`, which is k - 1 rows and columns
    larger than the float32 result. Each row's sums come from that row's own
    running sum, in float64, and the k rows are added in order: a cell's sum
    is the same whatever rows it is worked with
    (tests/test_scrub_strata.py `TestWindowSums`). One summed-area table for
    the whole area, in float32, was wrong by as much as the confidence
    threshold at the far corner of a four-tile area, and by more the larger
    the area."""
    rows = padded.shape[0] - k + 1
    out = np.empty((rows, padded.shape[1] - k + 1), dtype=np.float32)
    # A band of rows at a time, to keep the float64 workings small.
    for top in range(0, rows, BILATERAL_BAND_ROWS):
        part = padded[top : top + BILATERAL_BAND_ROWS + k - 1]
        c = np.zeros((part.shape[0], part.shape[1] + 1), dtype=np.float64)
        np.cumsum(part, axis=1, dtype=np.float64, out=c[:, 1:])
        along = c[:, k:] - c[:, :-k]
        n = part.shape[0] - k + 1
        band = along[:n].copy()
        for dy in range(1, k):
            band += along[dy : dy + n]
        out[top : top + n] = band
    return out


def _positive_median(blocks: Callable[[], Iterable[np.ndarray]]) -> Optional[float]:
    """np.median of the positive values of float32 blocks, or None when there
    are none. `blocks()` is read twice and the values are never held together:
    a positive float's bits sort as the float does, so the middle values are
    found by counting the values' high halves, then the low halves of those
    that share the middle's (tests/test_scrub_strata.py `TestPositiveMedian`)."""

    def bits():
        for block in blocks():
            block = np.asarray(block, dtype=np.float32)
            yield block[block > 0].view(np.uint32)

    high = np.zeros(1 << 16, dtype=np.int64)
    for b in bits():
        high += np.bincount(b >> 16, minlength=1 << 16)
    n = int(high.sum())
    if n == 0:
        return None
    before = np.cumsum(high)
    # The middle value, or the two around the middle of an even count.
    ranks = sorted({(n - 1) // 2, n // 2})
    tops = [int(np.searchsorted(before, r, side="right")) for r in ranks]
    low = {t: np.zeros(1 << 16, dtype=np.int64) for t in tops}
    for b in bits():
        for t in low:
            low[t] += np.bincount(b[b >> 16 == t] & 0xFFFF, minlength=1 << 16)
    middle = []
    for r, t in zip(ranks, tops):
        within = r - (int(before[t - 1]) if t else 0)
        bottom = int(np.searchsorted(np.cumsum(low[t]), within, side="right"))
        middle.append((t << 16) | bottom)
    return float(np.mean(np.array(middle, dtype=np.uint32).view(np.float32)))


def _build_svtm_mu_lookup(
    formation_weights: Optional[Dict[str, float]] = None,
) -> np.ndarray:
    """Build formation→μ lookup as a uint8-indexed float32 array.

    The formation raster pixel values are indices into the ordered formation
    list produced by build_svtm_formation.py, which always starts with
    "Not classified" at index 0 and adds formations in iteration order of
    SVTM_FORMATION_MU. The lookup is 256 elements so any uint8 raster value
    (including nodata=255) is a valid direct index — out-of-range values
    default to μ=1.0 (identity).

    `formation_weights` overrides per-formation μ values by name (any unknown
    name is ignored). Missing names fall through to the SVTM_FORMATION_MU
    default for that index.
    """
    overrides = formation_weights or {}
    mu_lookup = np.ones(256, dtype=np.float32)
    for idx, (name, default_mu) in enumerate(SVTM_FORMATION_MU.items()):
        mu_lookup[idx] = float(overrides.get(name, default_mu))
    mu_lookup[255] = 1.0
    return mu_lookup


def svtm_formation_aligned(
    dtm_path: str, work_dir: str, weights_enabled: bool = True
) -> Optional[str]:
    """The SVTM formation raster warped onto the DTM grid, or None when the
    density is not to be weighted by it.

    The formation raster is warped from S3 (/vsis3/ path) onto the DTM grid
    (1 m, Web Mercator, nearest-neighbour to preserve discrete formation
    indices) — GDAL only fetches the tiles covering the job AOI, so the full
    NSW-wide raster never loads into memory.

    None if SVTM_FORMATION_S3_PATH is unset or empty, or if the /vsis3/ path
    cannot be opened (e.g. offline dev without LocalStack) — the pipeline
    always degrades cleanly — and when `weights_enabled` is False: the user
    has turned the per-formation μ table off in advanced settings.
    """
    if not weights_enabled:
        log.info("SVTM weighting disabled by settings — skipping.")
        return None
    if not SVTM_FORMATION_RASTER:
        log.info("SVTM_FORMATION_S3_PATH not set — skipping vegetation weighting.")
        return None

    log.info(
        f"Warping SVTM formation raster onto DTM grid (source: {SVTM_FORMATION_RASTER}) …"
    )
    formation_aligned = os.path.join(work_dir, "svtm_formation_aligned.tif")

    try:
        ref_ds = gdal.Open(dtm_path)
        gt = ref_ds.GetGeoTransform()
        proj = ref_ds.GetProjection()
        cols = ref_ds.RasterXSize
        rows = ref_ds.RasterYSize
        xmin = gt[0]
        xmax = gt[0] + gt[1] * cols
        ymax = gt[3]
        ymin = gt[3] + gt[5] * rows
        gdal.Warp(
            formation_aligned,
            SVTM_FORMATION_RASTER,
            dstSRS=proj,
            outputBounds=(xmin, ymin, xmax, ymax),
            width=cols,
            height=rows,
            resampleAlg="near",
            dstNodata=255,
            outputType=gdal.GDT_Byte,
            creationOptions=["COMPRESS=LZW", "TILED=YES"],
        )
        ref_ds = None
    except Exception as e:
        log.warning(
            f"SVTM formation raster unavailable ({e}) — skipping vegetation weighting."
        )
        return None

    return formation_aligned


def _svtm_weighted(
    density: np.ndarray, formation: np.ndarray, mu_lookup: np.ndarray
) -> np.ndarray:
    """NRD multiplied per cell by its SVTM formation's μ, clamped to [0, 1] so
    MAX_RATIO normalisation downstream is still meaningful (μ > 1 can push NRD
    beyond 1). NaN nodata cells stay NaN."""
    # density × μ, worked in μ's own array.
    out = mu_lookup[formation]
    np.multiply(density, out, out=out)
    np.clip(out, 0.0, 1.0, out=out)
    out[~np.isfinite(density)] = np.nan
    return out


# ELVIS point-cloud filenames encode the capture year-month immediately before
# the "-LID{1,2}" swath marker, e.g. "Katoomba202107-LID1-C3-AHD_...laz".
_ELVIS_CAPTURE_DATE_RE = re.compile(r"(\d{6})-LID\d")


def _capture_year_from_las_files(las_files: List[str]) -> Optional[int]:
    """Extract the LiDAR capture year from ELVIS filenames; return the minimum.

    The minimum (not maximum) across all contributing files is deliberately
    conservative for staleness detection: a cell should be flagged stale if
    ANY contributing capture predates the fire, so the earliest capture year
    is the one a later fire needs to beat.

    Returns None if no filename in the list matches the ELVIS naming
    convention — apply_fire_history then treats fire-history staleness
    detection as a no-op rather than guessing.
    """
    capture_years: List[int] = []
    for las_file in las_files:
        match = _ELVIS_CAPTURE_DATE_RE.search(os.path.basename(las_file))
        if match:
            capture_years.append(int(match.group(1)[:4]))
    if not capture_years:
        return None
    return min(capture_years)


# ---------------------------------------------------------------------------
# Per-survey tile selection
# ---------------------------------------------------------------------------
# ELVIS lets users "select all" for an area, so one ZIP can carry MULTIPLE
# overlapping surveys of the same ground footprint (e.g. a dense 2014 LID1 flight
# and a sparse 2016 LID2 flight over the same tile). Newer is NOT always better:
# NSW LID1 (Category 1) is flown low/dense (~1.5 pts/m²); LID2 (Category 2) high/
# sparse (~0.35 pts/m²). The right survey also differs PER LAYER — terrain layers
# (bedrock geometry; fire-irrelevant) want maximum density regardless of age,
# while the vegetation layer wants the most-recent (post-fire) capture. So this
# resolves "which survey" once per footprint, per policy. The two physical raster
# groups downstream map onto the two policies: the DTM (→ hillshade/slope/
# contours) consumes the density-picked tiles; the veg-return counts (→
# vegetation) consume the recency-picked tiles, as the surveyPick field in
# shared/src/topoSettings.ts declares.
#
# Full ELVIS filename shape: "<Area><YYYYMM>-LID<n>-C<c>-AHD_<tileid>_<zone>_<sub>_<sub>.laz"
# (the "-C<c>-" classification segment is sometimes absent). The footprint key is
# everything after "-AHD_": identical across surveys of the same tile.
_ELVIS_TILE_RE = re.compile(
    r"(?P<survey>.+?(?P<yyyymm>\d{6})-LID(?P<lid>\d))-(?:.*?-)?AHD_(?P<footprint>.+?)\.la[sz]$",
    re.IGNORECASE,
)
_ELVIS_LID_MARKER_RE = re.compile(r"-LID\d", re.IGNORECASE)


@dataclass(frozen=True)
class TileInfo:
    """Parsed identity of one input point-cloud tile."""

    path: str
    footprint: Optional[str]  # tile identity after "-AHD_"; None if non-ELVIS
    capture_yyyymm: Optional[int]  # capture year-month as int, e.g. 201408
    lid_category: Optional[int]  # LID<n> (1 = Category 1 dense, 2 = Category 2 sparse)
    survey_label: Optional[str]  # "<Area><YYYYMM>-LID<n>", e.g. "Mudgee201408-LID1"


def parse_elvis_filename(path: str) -> TileInfo:
    """Parse an ELVIS tile filename into its footprint / survey / date fields.

    Non-ELVIS filenames (no "-LID<n>" marker) return footprint=None and are
    treated as unique tiles that bypass survey selection entirely — a
    non-ELVIS input is never dropped. An ELVIS-LOOKING name (carries the
    "-LID<n>" marker) that does not fully parse is a fail-loud error rather
    than a silent skip: silently ungrouping such a tile would resurrect the
    order-dependent mosaic ambiguity this selection exists to remove.
    """
    name = os.path.basename(path)
    match = _ELVIS_TILE_RE.search(name)
    if not match:
        if _ELVIS_LID_MARKER_RE.search(name):
            raise ValueError(
                f"ELVIS-looking filename could not be parsed for survey "
                f"selection: {name!r}. Expected "
                f"'<Area><YYYYMM>-LID<n>[-C<c>]-AHD_<tile>.laz'."
            )
        return TileInfo(path, None, None, None, None)
    return TileInfo(
        path=path,
        footprint=match.group("footprint"),
        capture_yyyymm=int(match.group("yyyymm")),
        lid_category=int(match.group("lid")),
        survey_label=match.group("survey"),
    )


def _las_summary(laz_path: str) -> dict:
    """PDAL's summary of a point cloud, from its header: no point is read."""
    result = subprocess.run(
        ["pdal", "info", "--summary", laz_path],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"`pdal info --summary` failed for {os.path.basename(laz_path)}:\n"
            f"{result.stderr}"
        )
    return json.loads(result.stdout)["summary"]


def point_count(laz_path: str) -> int:
    return int(_las_summary(laz_path)["num_points"])


def _measure_tile_density(laz_path: str) -> float:
    """Points per square metre from PDAL's summary (header/stats only — no full
    point read, so this is seconds, not minutes). Used to rank overlapping
    surveys by real captured density rather than the LID-category floor."""
    summary = _las_summary(laz_path)
    num_points = int(summary["num_points"])
    bounds = summary["bounds"]
    area = (bounds["maxx"] - bounds["minx"]) * (bounds["maxy"] - bounds["miny"])
    if area <= 0:
        raise RuntimeError(
            f"Non-positive XY bounds area for {os.path.basename(laz_path)} — "
            f"cannot compute point density."
        )
    return num_points / area


@dataclass(frozen=True)
class SurveySelection:
    """Result of resolving overlapping surveys, one tile per footprint per policy.

    terrain_tiles feeds the DTM (hillshade/slope/contours); veg_tiles feeds the
    vegetation-return counts. A footprint with a single survey contributes the
    same tile to both. `decisions` is a per-footprint audit folded into the
    job's own metrics row. Its tile ids (an MGA easting and northing) and
    survey labels (an area name) say where the survey is, so they go to that
    row and never to a log (tests/test_log_privacy.py).
    """

    terrain_tiles: List[str]
    veg_tiles: List[str]
    decisions: List[dict]

    @property
    def gridded_paths(self) -> List[str]:
        """Ordered-unique union actually gridded (a tile chosen by both policies
        is gridded once)."""
        return list(dict.fromkeys(self.terrain_tiles + self.veg_tiles))


def select_surveys_by_layer(las_files: List[str]) -> SurveySelection:
    """Group input tiles by footprint and pick one survey per policy.

    Density probing (`pdal info`) runs ONLY for footprints that actually have
    more than one survey — the common single-survey job pays no probe cost.
    """
    infos = [parse_elvis_filename(str(f)) for f in las_files]

    groups: Dict[str, List[TileInfo]] = {}
    unique: List[TileInfo] = []  # non-ELVIS names: keep as-is, both policies
    for info in infos:
        if info.footprint is None:
            unique.append(info)
        else:
            groups.setdefault(info.footprint, []).append(info)

    terrain: List[str] = []
    veg: List[str] = []
    decisions: List[dict] = []

    for info in unique:
        terrain.append(info.path)
        veg.append(info.path)

    for footprint, tiles in groups.items():
        if len(tiles) == 1:
            only = tiles[0]
            terrain.append(only.path)
            veg.append(only.path)
            continue

        measured = [(t, _measure_tile_density(t.path)) for t in tiles]
        # Terrain: densest survey (bedrock geometry); tiebreak → newer capture.
        terrain_win, terrain_density = max(
            measured, key=lambda m: (m[1], m[0].capture_yyyymm or 0)
        )
        # Vegetation: most-recent capture (post-fire state); tiebreak → denser.
        veg_win, veg_density = max(
            measured, key=lambda m: (m[0].capture_yyyymm or 0, m[1])
        )
        terrain.append(terrain_win.path)
        veg.append(veg_win.path)
        decisions.append(
            {
                "footprint": footprint,
                "terrainSurvey": terrain_win.survey_label,
                "terrainDensity": round(terrain_density, 3),
                "vegSurvey": veg_win.survey_label,
                "vegCapture": veg_win.capture_yyyymm,
                # True when the density-winner and recency-winner are different
                # surveys — the case where keeping BOTH matters (e.g. a dense older
                # flight for terrain plus a newer post-fire flight for vegetation).
                # Actual fire impact on the AOI is reported separately via
                # fireStaleFraction (see apply_fire_history).
                "divergentSurveys": terrain_win.path != veg_win.path,
                "surveyCount": len(tiles),
            }
        )
        log.info(
            f"{len(tiles)} overlapping surveys: terrain from the densest "
            f"({terrain_density:.2f} pts/m²), vegetation from the newest"
        )

    return SurveySelection(terrain, veg, decisions)


def _compute_stale_mask(
    fire_year_arr: np.ndarray,
    capture_year: int,
    valid_mask: np.ndarray,
) -> Tuple[np.ndarray, float]:
    """Per-cell stale mask: the most recent fire happened after LiDAR capture.

    `fire_year_arr` uses 0 as nodata (never-burned or no usable date on
    record — see build_fire_history.NODATA_VALUE), so a 0 cell is excluded
    from "stale" rather than compared as if it were a real year. `valid_mask`
    should mark cells with finite (non-nodata) density.

    Returns (stale_mask, stale_fraction), where stale_fraction is the share
    of valid cells that are stale.
    """
    stale_mask = valid_mask & (fire_year_arr != 0) & (fire_year_arr > capture_year)
    stale_fraction = float(stale_mask.sum()) / max(int(valid_mask.sum()), 1)
    return stale_mask, stale_fraction


# Cells of the area the fire step reads at a time. Each of the blurs' thirty
# stages holds a block coming in and one going out, so blocks the size of the
# density's strips made the step the pass's peak in memory (2.3 GiB on a
# four-tile area).
FIRE_BLOCK_CELLS = 250_000


def _blur_down(blocks: Iterable[np.ndarray], w: int) -> Iterator[np.ndarray]:
    """Box blur of width `w` down the columns of float32 rows that arrive in
    blocks, edge-padded at the first and last row. Each column's running sum
    carries from block to block, so a row is the same whatever block it
    arrives in (tests/test_stale_overlay.py `TestBoxBlurBlocks`)."""
    lead, trail = w // 2 + 1, w // 2
    carry = held = last = None

    def push(rows):
        # c is the running sum down each column and a blurred row is
        # (c[i + w] - c[i]) / w, so the last w rows of c wait for the next block.
        nonlocal carry, held
        c = np.cumsum(
            rows if carry is None else np.vstack([carry[None], rows]),
            axis=0,
            dtype=np.float64,
        )
        if carry is not None:
            c = c[1:]
        carry = c[-1]
        if held is not None:
            c = np.vstack([held, c])
        n = len(c) - w
        held = c[max(n, 0) :]
        return ((c[w:] - c[:n]) / w).astype(np.float32) if n > 0 else None

    for block in blocks:
        if last is None:
            block = np.vstack([np.repeat(block[:1], lead, axis=0), block])
        last = block[-1:]
        out = push(block)
        if out is not None:
            yield out
    if last is not None and trail:
        out = push(np.repeat(last, trail, axis=0))
        if out is not None:
            yield out


def _blur_across(blocks: Iterable[np.ndarray], w: int) -> Iterator[np.ndarray]:
    """The same box blur along each row."""
    pad = ((0, 0), (w // 2 + 1, w // 2))
    for block in blocks:
        n = block.shape[1]
        c = np.cumsum(np.pad(block, pad, mode="edge"), axis=1, dtype=np.float64)
        yield ((c[:, w : w + n] - c[:, :n]) / w).astype(np.float32)


def _box_blur_blocks(
    blocks: Iterable[np.ndarray], width_m: float, cell_m: float, passes: int
) -> Iterator[np.ndarray]:
    """Edge-padded cumsum box blur (no scipy, see _dilate_mask's note) of rows
    that arrive in blocks; the blurred rows leave in blocks too, a few rows
    behind."""
    w = max(int(round(width_m / cell_m)) | 1, 1)  # odd, so the window is centred
    blocks = (np.asarray(b, dtype=np.float32) for b in blocks)
    for _ in range(passes):
        blocks = _blur_across(_blur_down(blocks, w), w)
    return blocks


def _fire_stale_blocks(
    burnt_blocks: Iterable[np.ndarray],
    valid_blocks: Iterable[np.ndarray],
    cell_m: float,
) -> Iterator[np.ndarray]:
    """float32 fire_stale.tif band, a block of rows at a time: 0 outside burnt
    ground, 1 + k inside, where k is 1 at the smoothed fire boundary and 0 a
    band-width (~40 m) in.

    The burnt mask is the fire alone (not gated by data), so the boundary is a
    real fire boundary: neither the AOI edge nor the edge of the survey data
    is one. The valid mask only clips the result so stripes do not draw off
    the survey; it is blurred first, so small holes in density do not punch
    gaps.

    The blurs run over the whole AOI, not per render tile and not per block
    (`_blur_down` carries its sums), so tiles cut from it
    share no seam (guard: test_stale_overlay.py::test_tiles_sharing_a_boundary_agree_on_band_values).
    Blurs are edge-padded, so burnt ground reaching the AOI edge gets no band
    there (guard: test_burnt_all_over_gets_stripes_and_no_band); a survey
    edge inside a burn gets none either (guard: test_survey_edge_inside_a_burn_has_no_band).
    """
    inside_for_band, inside_blocks = itertools.tee(
        b >= 0.5 for b in _box_blur_blocks(burnt_blocks, FIRE_STALE_SMOOTH_M, cell_m, 4)
    )
    inside = _Rows(inside_blocks)
    has_data = _Rows(
        b >= 0.5 for b in _box_blur_blocks(valid_blocks, FIRE_STALE_SMOOTH_M, cell_m, 4)
    )
    for k in _box_blur_blocks(inside_for_band, FIRE_STALE_BAND_BLUR_M, cell_m, 3):
        # k = clip((1 - d) * 2, 0, 1) and then 1 + k, worked in the blur's own array.
        np.subtract(1.0, k, out=k)
        k *= 2.0
        np.clip(k, 0.0, 1.0, out=k)
        k += 1.0
        k[~(inside.read(len(k)) & has_data.read(len(k)))] = 0.0
        yield k


def _fire_stale_summary(
    blocks: Iterable[Tuple[np.ndarray, np.ndarray]], capture_year: int
) -> dict:
    """fire_stale_summary.json from the area's (fire years, valid mask) blocks:
    the share of valid cells burnt since `capture_year`, counted over every
    block, and the first and last fire year on record in the area
    (tests/test_fire_history_apply.py `TestFireStaleSummary`)."""
    stale_cells = valid_cells = 0
    fire_years_min = fire_years_max = None
    for fire_year_arr, valid_mask in blocks:
        stale_mask, _ = _compute_stale_mask(fire_year_arr, capture_year, valid_mask)
        stale_cells += int(stale_mask.sum())
        valid_cells += int(valid_mask.sum())
        burned_years = fire_year_arr[fire_year_arr != 0]
        if burned_years.size:
            low, high = int(burned_years.min()), int(burned_years.max())
            fire_years_min = low if fire_years_min is None else min(fire_years_min, low)
            fire_years_max = (
                high if fire_years_max is None else max(fire_years_max, high)
            )
    return {
        "capture_year": capture_year,
        "stale_fraction": float(stale_cells) / max(valid_cells, 1),
        "fire_years_min": fire_years_min,
        "fire_years_max": fire_years_max,
    }


def apply_fire_history(
    density_path: str,
    dtm_path: str,
    work_dir: str,
    capture_year: Optional[int],
) -> None:
    """Flag vegetation-density cells made stale by fire since LiDAR capture.

    This does NOT modify the density. Baseline testing showed the LiDAR
    captures post-fire regrowth directly, so re-weighting density by fire
    recency here would double-count regrowth the point cloud already shows —
    the only outputs are the fire_stale.tif mask for the render's amber
    marking and the stale fraction for job metadata.

    The fire-history raster (per-cell most-recent-fire year) is warped from
    S3 (/vsis3/ path, or a local path override) onto the DTM grid — same
    approach as svtm_formation_aligned, so GDAL only fetches the AOI tiles.

    Reads `density_path` (scrub_density.tif, on the DTM grid) for which cells
    have a density, and writes work_dir/fire_stale.tif (float32, see
    _fire_stale_blocks: 0 outside stale ground, 1 + boundary-band strength
    inside, aligned to the DTM grid/projection; stale_fraction still counts
    the unsmoothed cells) and work_dir/fire_stale_summary.json (capture_year,
    stale_fraction, fire_years_min, fire_years_max), both a strip of rows at
    a time.

    Writes nothing on every no-op path:
      - FIRE_HISTORY_RASTER is unset/empty (staleness check disabled), or
      - capture_year is None (no ELVIS filename encoded a capture date), or
      - the fire-history raster can't be opened (e.g. offline dev without
        LocalStack) — the pipeline always degrades cleanly.
    """
    if not FIRE_HISTORY_RASTER:
        log.info(
            "FIRE_HISTORY_S3_PATH not set — skipping fire-history staleness check."
        )
        return
    if capture_year is None:
        log.info(
            "No LiDAR capture year parsed from input filenames — "
            "skipping fire-history staleness check."
        )
        return

    log.info(
        f"Warping fire-history raster onto DTM grid (source: {FIRE_HISTORY_RASTER}) …"
    )
    fire_year_aligned = os.path.join(work_dir, "fire_history_aligned.tif")

    try:
        ref_ds = gdal.Open(dtm_path)
        gt = ref_ds.GetGeoTransform()
        proj = ref_ds.GetProjection()
        cols = ref_ds.RasterXSize
        rows = ref_ds.RasterYSize
        xmin = gt[0]
        xmax = gt[0] + gt[1] * cols
        ymax = gt[3]
        ymin = gt[3] + gt[5] * rows
        gdal.Warp(
            fire_year_aligned,
            FIRE_HISTORY_RASTER,
            dstSRS=proj,
            outputBounds=(xmin, ymin, xmax, ymax),
            width=cols,
            height=rows,
            resampleAlg="near",
            dstNodata=0,
            outputType=gdal.GDT_UInt16,
            creationOptions=["COMPRESS=LZW", "TILED=YES"],
        )
        ref_ds = None
    except Exception as e:
        log.warning(
            f"Fire-history raster unavailable ({e}) — skipping fire-history staleness check."
        )
        return

    fire_ds = gdal.Open(fire_year_aligned)
    fire_band = fire_ds.GetRasterBand(1)
    density_ds = gdal.Open(density_path)
    density_band = density_ds.GetRasterBand(1)
    nodata = density_band.GetNoDataValue()
    h, w = fire_ds.RasterYSize, fire_ds.RasterXSize
    rows = max(1, FIRE_BLOCK_CELLS // w)

    def strips(read):
        return (read(top, min(rows, h - top)) for top in range(0, h, rows))

    def fire_years(top, n):
        return fire_band.ReadAsArray(0, top, w, n).astype(np.uint16, copy=False)

    def valid(top, n):
        return density_band.ReadAsArray(0, top, w, n) != nodata

    summary = _fire_stale_summary(zip(strips(fire_years), strips(valid)), capture_year)

    # The boundary comes from the fire alone: gating by data would draw a band
    # along the survey edge.
    burnt = (
        _compute_stale_mask(f, capture_year, np.ones(f.shape, dtype=bool))[0]
        for f in strips(fire_years)
    )

    # Write fire_stale.tif — aligned to the DTM grid, smoothed once over the AOI so tiles cut from it share no seam.
    dtm_ds = gdal.Open(dtm_path)
    stale_path = os.path.join(work_dir, "fire_stale.tif")
    driver = gdal.GetDriverByName("GTiff")
    out_ds = driver.Create(
        stale_path,
        dtm_ds.RasterXSize,
        dtm_ds.RasterYSize,
        1,
        gdal.GDT_Float32,
        options=["COMPRESS=LZW"],
    )
    out_ds.SetGeoTransform(dtm_ds.GetGeoTransform())
    out_ds.SetProjection(dtm_ds.GetProjection())
    band = out_ds.GetRasterBand(1)
    top = 0
    for block in _fire_stale_blocks(
        burnt, strips(valid), abs(dtm_ds.GetGeoTransform()[1])
    ):
        band.WriteArray(block, 0, top)
        top += len(block)
        _write_progress(top, h, "fire")
    out_ds.FlushCache()
    out_ds = None
    dtm_ds = None

    summary_path = os.path.join(work_dir, "fire_stale_summary.json")
    with open(summary_path, "w") as f:
        json.dump(summary, f)

    log.info(
        f"Fire-history: {summary['stale_fraction'] * 100:.1f}% of AOI burned after LiDAR "
        f"capture ({capture_year}) — veg layer may be stale there."
    )


# Rows the bilateral filter works on at a time: a band's dozen float arrays
# of a few megabytes each stay in a core's cache.
BILATERAL_BAND_ROWS = 64


def _bilateral_filter_weighted(
    value_arr: np.ndarray,
    confidence_arr: np.ndarray,
    window: int,
    sigma_spatial: float,
    sigma_range: float,
    workers: int = 1,
) -> np.ndarray:
    """Confidence-weighted bilateral filter on a 2-D float raster.

    For each pixel p, computes a weighted average over the window centred at p:
        out[p] = Σ_q  w_spatial(p,q) · w_range(value[p], value[q]) · conf[q] · value[q]
                 ─────────────────────────────────────────────────────────────────────
                 Σ_q  w_spatial(p,q) · w_range(value[p], value[q]) · conf[q]

    The `conf` term lets cells with more LiDAR pulses contribute proportionally
    more — so low-pulse cells (under heavy canopy) are smoothed *into* by
    surrounding high-pulse cells rather than dominating the average.

    Vectorised: for each offset (dy, dx) in the window we shift the arrays and
    accumulate. O(N · window²) numpy ops, done a band of rows at a time: a
    band's arrays stay in the processor's cache, and numpy lets go of the
    interpreter inside each op, so `workers` threads each take bands. A
    pixel's sums are the same whatever band it falls in
    (tests/test_scrub_strata.py `TestBilateralBands`).
    """
    if window % 2 != 1:
        raise ValueError("window size must be odd")
    half = window // 2

    # Pad with `reflect` so border pixels still see a full window's worth of
    # neighbours (avoids edge artifacts at the raster boundary).
    val_p = np.pad(value_arr, half, mode="reflect")
    cnf_p = np.pad(confidence_arr, half, mode="reflect")

    h, w = value_arr.shape
    inv_2_s2 = 1.0 / (2.0 * sigma_spatial * sigma_spatial)
    inv_2_r2 = 1.0 / (2.0 * sigma_range * sigma_range)
    out = np.empty((h, w), dtype=np.float32)

    def band(top: int) -> None:
        rows = min(BILATERAL_BAND_ROWS, h - top)
        centre = value_arr[top : top + rows]
        num = np.zeros((rows, w), dtype=np.float64)
        denom = np.zeros((rows, w), dtype=np.float64)
        for dy in range(-half, half + 1):
            for dx in range(-half, half + 1):
                spatial_w = math.exp(-(dy * dy + dx * dx) * inv_2_s2)
                if spatial_w < 1e-4:
                    continue
                y, x = top + half + dy, half + dx
                v_shift = val_p[y : y + rows, x : x + w]
                c_shift = cnf_p[y : y + rows, x : x + w]
                diff = centre - v_shift
                range_w = np.exp(-(diff * diff) * inv_2_r2)
                w_combined = spatial_w * range_w * c_shift
                num += w_combined * v_shift
                denom += w_combined
        valid = denom > 0
        part = np.full((rows, w), np.nan, dtype=np.float32)
        part[valid] = (num[valid] / denom[valid]).astype(np.float32)
        out[top : top + rows] = part

    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(band, range(0, h, BILATERAL_BAND_ROWS)))
    return out


def _combine_scrub_strata(
    low_arr: np.ndarray,
    high_arr: np.ndarray,
    below_arr: np.ndarray,
    weight_low: float,
    weight_high: float,
) -> Tuple[np.ndarray, np.ndarray]:
    """Pure arithmetic core of the weighted-strata NRD combine.

    Returns (total_near, raw_nrd):
      - total_near = low + high + below — the shared, UNSPLIT confidence
        denominator (every near-ground pulse). Kept unsplit so the bilateral/
        mask confidence weighting isn't diluted per-stratum.
      - raw_nrd = (weight_low*low + weight_high*high) / max(total_near, 1),
        or 0 where total_near is 0. Stays in [0, 1] whenever both weights are
        ≤ 1, since weighted_scrub ≤ low + high ≤ total_near in that case.

    Extracted from compute_rasters so this combine is unit-testable without
    touching GDAL (compute_rasters itself opens/warps real rasters).
    """
    total_near = low_arr + high_arr + below_arr
    raw_nrd = weight_low * low_arr
    raw_nrd += weight_high * high_arr
    np.divide(raw_nrd, np.maximum(total_near, 1.0), out=raw_nrd)
    raw_nrd[~(total_near > 0)] = 0.0
    return total_near, raw_nrd.astype(np.float32, copy=False)


def _density_normalized_min_pulses(
    nominal_all: Optional[float],
    reference_all_returns: float,
    base_min_pulses: float,
) -> Tuple[float, float, float]:
    """Pure arithmetic core of the density-normalized confidence-mask threshold.

    `nominal_all` is the median of the positive (>0) cells of the all-return
    count raster (`_positive_median`), or None when there are no positive
    cells (e.g. a degenerate all-nodata tile): it then falls back to
    `reference_all_returns` rather than dividing by zero. `scale` is
    nominal_all/reference_all_returns clamped to [0.5, 2.0] so an unusually
    sparse/dense capture can't blow the threshold out entirely.
    `min_pulses_eff` is base_min_pulses * scale.

    Returns (nominal_all, scale, min_pulses_eff). Extracted from
    compute_rasters so the scaling math is unit-testable without GDAL.
    """
    if nominal_all is None:
        nominal_all = reference_all_returns
    scale = float(np.clip(nominal_all / reference_all_returns, 0.5, 2.0))
    min_pulses_eff = base_min_pulses * scale
    return nominal_all, scale, min_pulses_eff


def _scrub_density_strips(
    counts: Callable[[int, int], Tuple[np.ndarray, np.ndarray, np.ndarray]],
    h: int,
    w: int,
    rows: int,
    min_pulses_eff: float,
    workers: int,
) -> Iterator[Tuple[int, np.ndarray]]:
    """(first row, scrub density) for each strip of `rows` rows of an h×w
    grid, NaN where there is no confident density. `counts(first, end)` gives
    the low, high and below count rows of [first, end).

    Each strip is worked with the rows of its neighbours that its windows
    reach, so a cell is the same whatever strip it falls in, and only over
    the columns that have a pulse in or near them, so a strip of mostly empty
    ground costs little (tests/test_scrub_strata.py `TestDensityStrips`).
    """
    k = SCRUB_DENSITY_FILTER_WINDOW_M
    half = k // 2
    for top in range(0, h, rows):
        bottom = min(top + rows, h)
        first, end = max(top - half, 0), min(bottom + half, h)
        # Shared, UNSPLIT confidence denominator (total_near) + weighted-strata
        # NRD combine — see _combine_scrub_strata for why confidence isn't
        # split per stratum and why raw_nrd stays in [0, 1]. Cells with zero
        # total contribute 0 (smoothed away by the bilateral filter via their
        # zero confidence weight).
        total_near, raw_nrd = _combine_scrub_strata(
            *counts(first, end), SCRUB_STRATUM_WEIGHT_LOW, SCRUB_STRATUM_WEIGHT_HIGH
        )
        density = np.full((bottom - top, w), np.nan, dtype=np.float32)
        pulsed = np.flatnonzero(total_near.any(axis=0))
        if pulsed.size:
            # A window reaches `half` cells, so nothing 2 × half beyond the
            # last pulse can see one, nor be seen by a cell that does.
            left = max(int(pulsed[0]) - 2 * half, 0)
            right = min(int(pulsed[-1]) + 1 + 2 * half, w)
            total_near, raw_nrd = total_near[:, left:right], raw_nrd[:, left:right]
            # Bilateral filter, weighted by per-cell total-near-ground pulse count.
            smoothed = _bilateral_filter_weighted(
                raw_nrd,
                total_near,
                window=k,
                sigma_spatial=SCRUB_DENSITY_SIGMA_SPATIAL_M,
                sigma_range=SCRUB_DENSITY_SIGMA_RANGE,
                workers=workers,
            )[top - first : bottom - first]
            # Mask cells whose windowed near-ground pulse sum is below the
            # effective confidence threshold: exactly the quantity for "are
            # there enough total pulses nearby?". Rows beyond the grid's
            # first and last are reflected, as the filter's are.
            windowed_pulses = _window_sums(
                np.pad(
                    total_near,
                    ((half - (top - first), half - (end - bottom)), (half, half)),
                    mode="reflect",
                ),
                k,
            )
            smoothed[~((windowed_pulses >= min_pulses_eff) & np.isfinite(smoothed))] = (
                np.nan
            )
            density[:, left:right] = smoothed
        yield top, density


def compute_rasters(
    dtm_path: str,
    scrub_low_path: str,
    scrub_high_path: str,
    below_count_path: str,
    all_count_path: str,
    work_dir: str,
    settings: Dict[str, Any],
    capture_year: Optional[int] = None,
    workers: int = 1,
) -> dict:
    """
    From the DTM's grid and the strata/below/all-return count rasters produce
    scrub_density.tif.

    The count rasters are first warped onto the DTM pixel grid so array shapes
    are guaranteed to match, even if the DTM and counts were produced on
    slightly different grids.

    The scrub band (0.25–SCRUB_BAND_MAX_M m HAG) is split into two vertical
    strata weighted for push-through difficulty — low (grass/sedge/low-scrub,
    more passable) and high (head-high woody regrowth, harder push-through).
    Scrub density is a weighted Normalized Relative Density (NRD):

        weighted_scrub = SCRUB_STRATUM_WEIGHT_LOW  * scrub_low
                        + SCRUB_STRATUM_WEIGHT_HIGH * scrub_high
        NRD = weighted_scrub / (scrub_low + scrub_high + below_count)

    where the denominator (`total_near`) counts every pulse that reached
    ≤ SCRUB_BAND_MAX_M HAG (both scrub strata plus everything below, ground
    returns included) — kept UNSPLIT so the confidence weighting below isn't
    diluted per-stratum (splitting an already sparse per-cell count would
    lower its SNR). This compensates for canopy occlusion at the source — a
    heavy overstory absorbs most pulses, but the few that make it through
    still normalize the scrub-band count rather than producing a wild ratio
    off a tiny denominator. Because both weights are ≤ 1, weighted_scrub ≤
    scrub_low + scrub_high ≤ total_near, so NRD stays in [0, 1].

    A confidence-weighted bilateral filter is then applied, where the
    per-cell confidence is `total_near`. This preserves sharp edges between
    scrub patches while smoothing the speckle in low-confidence interior
    pixels.

    The minimum-pulses confidence-mask threshold is density-normalized
    against the all-return count raster: a sparse LiDAR capture (e.g. LID2)
    has a lower nominal per-cell all-return count than a dense one (LID1), so
    a fixed pulse-count threshold would mask a much larger fraction of a
    sparse capture. The effective threshold scales with how this job's
    nominal all-return density compares to a fixed reference
    (SCRUB_DENSITY_REFERENCE_ALL_RETURNS), clamped to [0.5, 2.0]x so an
    unusually sparse/dense capture can't blow the threshold out entirely.
    """
    paths = {}

    # Scrub density: weighted-strata NRD + count-weighted bilateral filter.
    # Step 1: align count rasters onto the DTM grid
    scrub_low_aligned = os.path.join(work_dir, "scrub_low_count_aligned.tif")
    scrub_high_aligned = os.path.join(work_dir, "scrub_high_count_aligned.tif")
    below_aligned = os.path.join(work_dir, "below_count_aligned.tif")
    all_aligned = os.path.join(work_dir, "all_count_aligned.tif")
    log.info("Aligning count rasters to DTM grid …")
    aligns = [
        (scrub_low_path, dtm_path, scrub_low_aligned),
        (scrub_high_path, dtm_path, scrub_high_aligned),
        (below_count_path, dtm_path, below_aligned),
        (all_count_path, dtm_path, all_aligned),
    ]
    side_by_side([(align_raster_to_reference, *a) for a in aligns], workers)

    dtm_ds = gdal.Open(dtm_path)
    h, w = dtm_ds.RasterYSize, dtm_ds.RasterXSize
    rows = strip_rows(w)
    count_ds = [
        gdal.Open(path)
        for path in (scrub_low_aligned, scrub_high_aligned, below_aligned, all_aligned)
    ]

    # PDAL writes count rasters with nodata=0; warp then injects -9999 sentinels
    # at non-overlap edges. For NRD purposes "no points" is a count of 0, not
    # nodata — clamp anything non-positive (sentinel or NaN) to zero so it
    # cleanly contributes nothing without poisoning the arithmetic.
    def _read_count(ds, first, end):
        a = ds.GetRasterBand(1).ReadAsArray(0, first, w, end - first)
        a = a.astype(np.float32, copy=False)
        a[~np.isfinite(a)] = 0.0
        a[a < 0] = 0.0
        return a

    # Density-normalize the confidence-mask threshold: a sparse capture
    # (LID2) has a lower nominal per-cell all-return count than a dense one
    # (LID1). Scale SCRUB_DENSITY_MIN_PULSES by how this job's nominal
    # all-return density compares to a fixed reference, clamped so an extreme
    # capture can't blow the threshold out entirely.
    nominal_all, scale, min_pulses_eff = _density_normalized_min_pulses(
        _positive_median(
            lambda: (
                _read_count(count_ds[3], top, min(top + rows, h))
                for top in range(0, h, rows)
            )
        ),
        SCRUB_DENSITY_REFERENCE_ALL_RETURNS,
        SCRUB_DENSITY_MIN_PULSES,
    )
    log.info(
        f"All-return density normalization: nominal_all={nominal_all:.2f}, "
        f"scale={scale:.2f}, min_pulses_eff={min_pulses_eff:.2f} "
        f"(reference={SCRUB_DENSITY_REFERENCE_ALL_RETURNS})"
    )

    # SVTM formation μ — distinguishes soft (rainforest) from hard
    # (sclerophyll/heath) vegetation of equal LiDAR density. Not applied if
    # the preprocessed formation raster is absent or the user disabled
    # weighting.
    veg_settings = settings.get("vegetation", {})
    formation_path = svtm_formation_aligned(
        dtm_path, work_dir, bool(veg_settings.get("weightsEnabled", True))
    )
    formation_ds = gdal.Open(formation_path) if formation_path else None
    mu_lookup = _build_svtm_mu_lookup(veg_settings.get("formationWeights"))

    log.info(
        f"Computing weighted-strata NRD + bilateral filter "
        f"({SCRUB_DENSITY_FILTER_WINDOW_M}×{SCRUB_DENSITY_FILTER_WINDOW_M} m, "
        f"σ_s={SCRUB_DENSITY_SIGMA_SPATIAL_M} m, σ_r={SCRUB_DENSITY_SIGMA_RANGE}), "
        f"{rows} rows at a time …"
    )
    # Write scrub_density.tif (values 0–1, nodata = -9999), a strip at a time
    density_path = os.path.join(work_dir, "scrub_density.tif")
    driver = gdal.GetDriverByName("GTiff")
    out_ds = driver.Create(
        density_path, w, h, 1, gdal.GDT_Float32, options=["COMPRESS=LZW"]
    )
    out_ds.SetGeoTransform(dtm_ds.GetGeoTransform())
    out_ds.SetProjection(dtm_ds.GetProjection())
    band = out_ds.GetRasterBand(1)
    band.SetNoDataValue(-9999)
    for top, density in _scrub_density_strips(
        lambda first, end: tuple(_read_count(ds, first, end) for ds in count_ds[:3]),
        h,
        w,
        rows,
        min_pulses_eff,
        workers,
    ):
        if formation_ds is not None:
            formation = formation_ds.GetRasterBand(1).ReadAsArray(
                0, top, w, len(density)
            )
            density = _svtm_weighted(
                density, formation.astype(np.uint8, copy=False), mu_lookup
            )
        density[~np.isfinite(density)] = -9999
        band.WriteArray(density, 0, top)
        # A large area spends longer here than the reaper lets a job go
        # without reporting (api/src/lib/topoJobReaper.ts), as it does in the
        # fire step.
        _write_progress(top + len(density), h, "density")
    out_ds.FlushCache()
    out_ds = None
    paths["scrub_density"] = density_path

    # Detect (never correct) vegetation-density cells made stale by fire since
    # LiDAR capture. Density is not modified — see apply_fire_history docstring
    # for why a regrowth multiplier would double-count. No-op if fire-history
    # staleness detection is disabled or no capture year could be parsed.
    apply_fire_history(density_path, dtm_path, work_dir, capture_year)

    # fire_stale.tif is written by apply_fire_history only when fire-staleness
    # detection is enabled (fire raster configured + a parseable capture
    # year) — absent otherwise, so only surface it when present. It shares
    # this function's DTM grid (apply_fire_history opens dtm_path for its
    # geotransform/projection, same as this function's dtm_path argument), so
    # the render path can read it with the exact same read_raster_window()
    # call as scrub_density.tif — no separate warp needed.
    fire_stale_path = os.path.join(work_dir, "fire_stale.tif")
    if os.path.exists(fire_stale_path):
        paths["fire_stale"] = fire_stale_path
    return paths


# ---------------------------------------------------------------------------
# Step 3 – Fetch OSM features
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Step 4 – Contour generation
# ---------------------------------------------------------------------------


def _blur_1d(a: np.ndarray, kernel: np.ndarray, axis: int) -> np.ndarray:
    """Convolve a 2-D array with a 1-D kernel along one axis (reflect-padded), by
    shift-and-accumulate. This keeps memory at O(array) — only a handful of
    full-size temporaries — instead of materialising an (N × kernel) window, which
    matters for large LiDAR DTMs."""
    radius = len(kernel) // 2
    pad_width = [(0, 0), (0, 0)]
    pad_width[axis] = (radius, radius)
    padded = np.pad(a, pad_width, mode="reflect")
    out = np.zeros_like(a)
    n = a.shape[axis]
    for i, weight in enumerate(kernel):
        index = [slice(None), slice(None)]
        index[axis] = slice(i, i + n)
        out += weight * padded[tuple(index)]
    return out


def _gaussian_blur_2d(arr: np.ndarray, sigma_cells: float) -> np.ndarray:
    """Separable Gaussian blur of a 2-D array (reflect-padded edges). Pure numpy
    — no scipy (which the pipeline deliberately avoids) — so it unit-tests on the
    dev host. `sigma_cells` is the Gaussian sigma in grid cells."""
    a = np.asarray(arr, dtype=np.float64)
    if sigma_cells <= 0:
        return a.copy()
    radius = max(1, int(round(3.0 * sigma_cells)))
    x = np.arange(-radius, radius + 1)
    kernel = np.exp(-(x**2) / (2.0 * sigma_cells**2))
    kernel /= kernel.sum()
    return _blur_1d(_blur_1d(a, kernel, axis=1), kernel, axis=0)


def _normalized_gaussian(
    values: np.ndarray, valid: np.ndarray, sigma_cells: float
) -> np.ndarray:
    """Nodata-aware Gaussian smoothing. Treats `valid==False` cells as missing and
    renormalises by the blurred validity mask, so nodata never bleeds its sentinel
    value into neighbouring terrain (a plain blur across a -9999 edge would carve
    a false cliff). Returns the smoothed values only where `valid`; invalid cells
    are left for the caller to set back to nodata. Pure numpy → host-testable."""
    v = np.where(valid, values, 0.0).astype(np.float64)
    w = valid.astype(np.float64)
    blurred_v = _gaussian_blur_2d(v, sigma_cells)
    blurred_w = _gaussian_blur_2d(w, sigma_cells)
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(blurred_w > 1e-6, blurred_v / blurred_w, values)
    return out


# ---------------------------------------------------------------------------
# Step 5 – Tile rendering helpers
# ---------------------------------------------------------------------------


def read_raster_window(
    raster_path: str, bbox_merc: Tuple, out_size: int = TILE_SIZE
) -> Optional[np.ndarray]:
    """
    Read a window from a raster into a numpy array of shape (out_size, out_size).
    Returns None if the tile is entirely outside the raster extent.
    """
    ds = gdal.Open(raster_path)
    if ds is None:
        return None
    gt = ds.GetGeoTransform()  # (xmin, px_w, 0, ymax, 0, -px_h)
    xmin_r = gt[0]
    xmax_r = gt[0] + gt[1] * ds.RasterXSize
    ymax_r = gt[3]
    ymin_r = gt[3] + gt[5] * ds.RasterYSize

    xmin_t, ymin_t, xmax_t, ymax_t = bbox_merc
    # Check overlap
    if xmax_t < xmin_r or xmin_t > xmax_r or ymax_t < ymin_r or ymin_t > ymax_r:
        return None

    # Use gdal.Warp to reproject/resample into a memory array
    mem_drv = gdal.GetDriverByName("MEM")
    dst = mem_drv.Create("", out_size, out_size, 1, gdal.GDT_Float32)
    dst.SetProjection(ds.GetProjection())
    tile_res_x = (xmax_t - xmin_t) / out_size
    tile_res_y = (ymax_t - ymin_t) / out_size
    dst.SetGeoTransform((xmin_t, tile_res_x, 0, ymax_t, 0, -tile_res_y))

    gdal.Warp(dst, ds, resampleAlg=gdal.GRA_Bilinear)
    arr = dst.GetRasterBand(1).ReadAsArray().astype(np.float32)
    nodata = ds.GetRasterBand(1).GetNoDataValue()
    if nodata is not None:
        arr[arr == nodata] = np.nan
    return arr


# ---------------------------------------------------------------------------
# Per-layer tile renderers
# ---------------------------------------------------------------------------

_geojson_cache: Dict[str, dict] = {}
_footprint_shape_cache: Dict[str, object] = {}
_contour_index_cache: Dict[str, tuple] = {}


def _load_geojson(path: str) -> dict:
    """Load and cache parsed GeoJSON. Each ProcessPoolExecutor worker gets its
    own copy of the module, so the cache is per-process — the file is parsed
    once per worker rather than once per tile."""
    if path not in _geojson_cache:
        with open(path) as f:
            _geojson_cache[path] = json.load(f)
    return _geojson_cache[path]


def _load_contour_index(path: str) -> tuple:
    """Parse a contour GeoJSON once and build an STRtree over per-feature
    bounding boxes, so each tile queries only the lines near it instead of
    rescanning every feature in the whole job.

    Without this, render_contours_tile would iterate all features per tile →
    rendering would be O(tiles × features), and since both grow with coverage
    area it would scale ~O(area²).

    Returns (feature_records, tree) where feature_records[i] is
    (feature, coords) aligned with the i-th box inserted into the tree. The
    tree's envelope query reproduces the bbox-vs-tile±pad reject exactly
    (both keep features whose bounding box intersects the query box).
    Cached per-process, like _load_geojson.
    """
    cached = _contour_index_cache.get(path)
    if cached is not None:
        return cached
    gj = _load_geojson(path)
    records = []
    boxes = []
    for feat in gj.get("features", []):
        geom = feat.get("geometry", {})
        if geom.get("type") != "LineString":
            continue
        coords = geom.get("coordinates", [])
        if not coords:
            continue
        lons = [c[0] for c in coords]
        lats = [c[1] for c in coords]
        boxes.append(shapely_box(min(lons), min(lats), max(lons), max(lats)))
        records.append((feat, coords))
    tree = STRtree(boxes) if boxes else None
    result = (records, tree)
    _contour_index_cache[path] = result
    return result


def _load_footprint_shape(footprint_path: str):
    """Load and cache footprint as a shapely geometry (per-process cache)."""
    if footprint_path not in _footprint_shape_cache:
        gj = _load_geojson(footprint_path)
        _footprint_shape_cache[footprint_path] = unary_union(
            [shape(f["geometry"]) for f in gj["features"]]
        )
    return _footprint_shape_cache[footprint_path]


def footprint_tile_coords(
    fp_geom, zoom_min: int, zoom_max: int
) -> List[Tuple[int, int, int]]:
    """(z, x, y) tiles intersecting the footprint geometry across the zoom range.

    Enumerates candidate tiles per connected component (not over the union
    bounding box) and intersect-tests each against the prepared geometry, so a
    non-adjacent LiDAR capture never iterates the empty gap between captures.
    Without this, generate_all_tiles renders every bbox tile and discards the
    gap ones in _apply_footprint_mask — wasted compute that scales with the gap
    area. Mirrors the export-side prune in renderers/tile_compose.py
    (_composite_tile_coords); keep the two in sync."""
    from shapely.prepared import prep

    prepared = prep(fp_geom)
    parts = list(fp_geom.geoms) if hasattr(fp_geom, "geoms") else [fp_geom]
    parts = [p for p in parts if not p.is_empty]
    coords: List[Tuple[int, int, int]] = []
    seen = set()
    for z in range(zoom_min, zoom_max + 1):
        for part in parts:
            minx, miny, maxx, maxy = part.bounds
            for x, y in tiles_for_bbox(minx, miny, maxx, maxy, z):
                key = (z, x, y)
                if key in seen:
                    continue
                if prepared.intersects(shapely_box(*tile_to_bbox(x, y, z))):
                    seen.add(key)
                    coords.append(key)
    return coords


def _apply_footprint_mask(
    img: Image.Image, footprint_path: str, bbox_wgs84: Tuple
) -> Image.Image:
    """Zero alpha where the footprint polygon is absent.

    Tiles entirely inside the footprint are returned unchanged.
    Tiles partially intersecting the footprint have their alpha channel
    masked so only pixels inside the footprint remain visible.
    Tiles entirely outside are returned fully transparent.
    """
    lon_min, lat_min, lon_max, lat_max = bbox_wgs84
    tile_box = shapely_box(lon_min, lat_min, lon_max, lat_max)
    fp_geom = _load_footprint_shape(footprint_path)

    if fp_geom.contains(tile_box):
        return img
    if not fp_geom.intersects(tile_box):
        return Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))

    # Partial overlap: rasterize intersection into a 256×256 mask
    inter = fp_geom.intersection(tile_box)
    mask_img = Image.new("L", (TILE_SIZE, TILE_SIZE), 0)
    draw = ImageDraw.Draw(mask_img)
    tile_w = lon_max - lon_min
    tile_h = lat_max - lat_min

    def to_px(lon, lat):
        return (
            (lon - lon_min) / tile_w * TILE_SIZE,
            (lat_max - lat) / tile_h * TILE_SIZE,
        )

    def rasterize_poly(poly):
        pts = [to_px(c[0], c[1]) for c in poly.exterior.coords]
        if len(pts) >= 3:
            draw.polygon(pts, fill=255)

    if inter.geom_type == "Polygon":
        rasterize_poly(inter)
    elif inter.geom_type in ("MultiPolygon", "GeometryCollection"):
        for g in inter.geoms:
            if g.geom_type == "Polygon":
                rasterize_poly(g)

    r, g, b, a = img.split()
    new_a = Image.fromarray(
        np.minimum(np.array(a), np.array(mask_img)).astype(np.uint8), mode="L"
    )
    return Image.merge("RGBA", (r, g, b, new_a))


def render_vegetation_tile(
    density_arr: Optional[np.ndarray],
    settings: Dict[str, Any],
    stale_arr: Optional[np.ndarray] = None,
) -> Image.Image:
    """Render scrub density (0–1 ratio) as a sparse→dense colour ramp, with
    optional amber marking of burnt ground drawn on top in the same layer.

    density_arr contains the normalised point ratio (scrub-band returns / total
    returns per cell). Values below minRatio are transparent. A sqrt curve
    spreads low-density values for better perceptual differentiation.

    Sparse/dense colours and alpha endpoints come from `settings.vegetation`.

    stale_arr, when given, is a fire_stale.tif window on the SAME grid as
    density_arr, encoded by _fire_stale_blocks: v >= 0.5 is ground burnt since
    the survey, and v - 1 (0-1) is the boundary band strength. Burnt ground
    gets sparse stripes, plus a band fading inwards from the boundary and a
    thin edge line. Pixels outside those amber marks are exactly the plain
    density render. Passing None (fire-staleness detection disabled for this
    job) is a pure no-op; a mismatched shape warns and skips; NaN is outside.
    """
    img = Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))
    if density_arr is None:
        return img

    veg = settings.get("vegetation", {})
    min_ratio = float(veg.get("minRatio", SCRUB_DENSITY_MIN_RATIO))
    max_ratio = float(veg.get("maxRatio", SCRUB_DENSITY_MAX_RATIO))
    sparse_r, sparse_g, sparse_b, _ = _parse_rgba_hex(
        veg.get("sparseColour", VEGETATION_DEFAULTS["sparseColour"])
    )
    dense_r, dense_g, dense_b, _ = _parse_rgba_hex(
        veg.get("denseColour", VEGETATION_DEFAULTS["denseColour"])
    )
    alpha_min = float(veg.get("alphaMin", VEGETATION_DEFAULTS["alphaMin"]))
    alpha_max = float(veg.get("alphaMax", VEGETATION_DEFAULTS["alphaMax"]))

    mask = np.isfinite(density_arr) & (density_arr >= min_ratio)

    # Decided before the density-mask early return so a burnt tile with no
    # cell meeting minRatio still gets its stripes.
    inside = band = None
    if stale_arr is not None:
        if stale_arr.shape != density_arr.shape:
            log.warning(
                f"fire_stale array shape {stale_arr.shape} != density array shape "
                f"{density_arr.shape} — skipping burnt-ground marking for this tile."
            )
        else:
            v = np.nan_to_num(stale_arr.astype(np.float32))
            inside = v >= 0.5
            band = np.clip(v - 1.0, 0.0, 1.0)

    has_stale = inside is not None and bool(inside.any())

    if not mask.any() and not has_stale:
        return img

    span = max(max_ratio - min_ratio, 1e-6)
    t = np.sqrt(np.clip((density_arr - min_ratio) / span, 0, 1))

    rgba = np.zeros((TILE_SIZE, TILE_SIZE, 4), dtype=np.uint8)
    rgba[..., 0] = np.where(
        mask, (sparse_r + t * (dense_r - sparse_r)).astype(np.uint8), 0
    )
    rgba[..., 1] = np.where(
        mask, (sparse_g + t * (dense_g - sparse_g)).astype(np.uint8), 0
    )
    rgba[..., 2] = np.where(
        mask, (sparse_b + t * (dense_b - sparse_b)).astype(np.uint8), 0
    )
    rgba[..., 3] = np.where(
        mask, (alpha_min + t * (alpha_max - alpha_min)).astype(np.uint8), 0
    )

    if has_stale:
        # Stripes in tile px, (row + col) % P, so they join across tile edges.
        P = FIRE_STALE_STRIPE_PERIOD
        q = (np.arange(TILE_SIZE)[:, None] + np.arange(TILE_SIZE)[None, :]) % P
        dist = np.minimum(q, P - q)
        stripe = np.clip(1.0 - dist / FIRE_STALE_STRIPE_HALF_WIDTH, 0.0, 1.0)
        # Edge line from k's value alone: a gradient taken here sees one tile
        # and seams at its edge (test_edge_line_does_not_depend_on_the_tile_cut).
        line = np.clip(
            (band - FIRE_STALE_LINE_FROM) / (1.0 - FIRE_STALE_LINE_FROM), 0.0, 1.0
        )
        amber_a = np.maximum.reduce(
            [
                stripe * FIRE_STALE_STRIPE_ALPHA,
                band**1.5 * FIRE_STALE_BAND_ALPHA,
                line * FIRE_STALE_LINE_ALPHA,
            ]
        )
        amber_a = np.where(inside, amber_a, 0.0) / 255.0
        # Source-over onto the density pixel; untouched where amber_a == 0.
        a0 = rgba[..., 3].astype(np.float32) / 255.0
        out_a = amber_a + a0 * (1.0 - amber_a)
        amber = np.array(FIRE_STALE_AMBER, dtype=np.float32)
        safe = np.maximum(out_a, 1e-6)[..., None]
        rgb = (
            amber * amber_a[..., None]
            + rgba[..., :3] * (a0 * (1.0 - amber_a))[..., None]
        ) / safe
        hit = amber_a > 0
        rgba[..., :3] = np.where(hit[..., None], np.round(rgb), rgba[..., :3]).astype(
            np.uint8
        )
        rgba[..., 3] = np.where(hit, np.round(out_a * 255.0), rgba[..., 3]).astype(
            np.uint8
        )

    return Image.fromarray(rgba)


def render_features_tile(
    geojson_path: Optional[str],
    bbox_wgs84: Tuple,
    zoom: int,
    settings: Dict[str, Any],
) -> Image.Image:
    img = Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))
    if not geojson_path or not os.path.exists(geojson_path):
        return img

    lon_min, lat_min, lon_max, lat_max = bbox_wgs84
    # This tile's index, used to claim line-label anchors (see tile_label_box).
    tile_x, tile_y = lon_lat_to_tile(
        (lon_min + lon_max) / 2.0, (lat_min + lat_max) / 2.0, zoom
    )

    try:
        gj = _load_geojson(geojson_path)
    except Exception as e:
        log.warning(f"Feature geojson load failed ({geojson_path}): {e}")
        return img

    draw = ImageDraw.Draw(img)

    # Merge intrinsic style metadata (geometry kind, symbol glyph, dash) with
    # per-job overrides (enabled flag, colour, width).
    feature_overrides = settings.get("features", {}).get("features", {})

    def lonlat_to_px(lon, lat):
        px = (lon - lon_min) / (lon_max - lon_min) * TILE_SIZE
        py = (lat_max - lat) / (lat_max - lat_min) * TILE_SIZE
        return px, py

    # Line-name labels are collected here and drawn after every feature so
    # later feature lines never cross over the label text.
    pending_labels: List[Tuple[Tuple[float, float], str, Any, Any]] = []

    for feat in gj.get("features", []):
        cat = feat.get("properties", {}).get("_category")
        meta = OSM_STYLE_META.get(cat)
        override = feature_overrides.get(cat)
        if not meta or not override or not override.get("enabled", True):
            continue
        style = dict(meta)
        style["colour"] = _parse_rgba_hex(override["colour"])
        if "width_z18" in meta:
            style["width_z18"] = float(override.get("widthZ18", meta["width_z18"]))
        if "size_z18" in meta:
            style["size_z18"] = float(override.get("widthZ18", meta["size_z18"]))

        geom = feat.get("geometry", {})
        gtype = geom.get("type")

        if style.get("point") and gtype == "Point":
            lon, lat = geom["coordinates"]
            if lon_min <= lon <= lon_max and lat_min <= lat <= lat_max:
                px, py = lonlat_to_px(lon, lat)
                icon_name = style.get("icon")
                if icon_name:
                    try:
                        icon = _load_icon(icon_name)
                        target = max(
                            12, int(style.get("size_z18", 20) * (zoom / 18) ** 0.5)
                        )
                        if icon.size != (target, target):
                            icon = icon.resize((target, target), Image.LANCZOS)
                        ix = int(px) - target // 2
                        iy = int(py) - target // 2
                        # Clip icon to tile bounds
                        src_x0 = max(0, -ix)
                        src_y0 = max(0, -iy)
                        src_x1 = min(target, TILE_SIZE - ix)
                        src_y1 = min(target, TILE_SIZE - iy)
                        dst_x = max(0, ix)
                        dst_y = max(0, iy)
                        if src_x1 > src_x0 and src_y1 > src_y0:
                            img.alpha_composite(
                                icon.crop((src_x0, src_y0, src_x1, src_y1)),
                                (dst_x, dst_y),
                            )
                    except Exception as e:
                        log.warning(f"Icon render failed for '{icon_name}': {e}")

        elif gtype == "LineString":
            coords = geom.get("coordinates", [])
            # Keep full line if any vertex is in/near tile (same fix as contours)
            pad = 0.005
            touches = any(
                lon_min - pad <= c[0] <= lon_max + pad
                and lat_min - pad <= c[1] <= lat_max + pad
                for c in coords
            )
            if not touches:
                continue
            pts = [lonlat_to_px(c[0], c[1]) for c in coords]
            if len(pts) >= 2:
                w = max(1, int(style.get("width_z18", 2) * zoom / 18))
                dash = style.get("dash")
                if dash:
                    draw_dashed_line(draw, pts, style["colour"], w, dash)
                else:
                    draw.line(pts, fill=style["colour"], width=w)

                # Labels for waterways, tracks, roads (only at z14+). Anchors
                # are spaced along the full line in global pixel space so long
                # lines get several evenly spaced labels, each drawn in exactly
                # one tile (no cross-tile duplicates, no edge clipping).
                label_cats = {"waterway", "track", "road"}
                if zoom >= LABEL_MIN_ZOOM and cat in label_cats:
                    tags = feat.get("properties", {})
                    label = tags.get("name") or tags.get("ref")
                    if label:
                        label_size = label_font_size(
                            zoom, float(settings.get("labelScale", 1) or 1)
                        )
                        try:
                            lbl_font = ImageFont.truetype(
                                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                                label_size,
                            )
                        except Exception:
                            lbl_font = ImageFont.load_default()
                        lbl_colour = style["colour"][:3] + (230,)
                        for anchor in line_label_anchors(
                            coords, zoom, LABEL_SPACING_PX
                        ):
                            pending_labels.append((anchor, label, lbl_font, lbl_colour))

        elif gtype == "Polygon":
            coords = geom.get("coordinates", [[]])[0]
            pts = [lonlat_to_px(c[0], c[1]) for c in coords]
            if len(pts) >= 3:
                fill_col = style.get("fill")
                if fill_col:
                    draw.polygon(pts, fill=fill_col)
                w = max(1, int(style.get("width_z18", 2) * zoom / 18))
                draw.line(pts + [pts[0]], fill=style["colour"], width=w)

    # Draw labels last so they sit on top of every feature line. Declutter
    # first: keep only labels owned by this tile, then drop any whose box
    # overlaps a higher-priority kept one. Priority = insertion (geojson) order.
    candidates = []
    for anchor, text, lbl_font, lbl_colour in pending_labels:
        box = tile_label_box(draw, anchor, tile_x, tile_y, text, lbl_font)
        if box is not None:
            candidates.append((box, (box, text, lbl_font, lbl_colour)))
    for box, text, lbl_font, lbl_colour in declutter_labels(candidates):
        draw_label_box(draw, box, text, lbl_font, lbl_colour)

    return img


def render_contours_tile(
    contour_paths: dict,
    bbox_wgs84: Tuple,
    zoom: int,
    settings: Dict[str, Any],
    contour_lines: Optional[List[Tuple[dict, list]]] = None,
) -> Image.Image:
    """`contour_lines`, when given, are the (feature, lon/lat coords) lines
    near this tile, read by the caller (an area export reads them from the
    statewide contour archive, a tile at a time), and `contour_paths` is
    unused. Every interval pass filters them by `elev`."""
    img = Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    lon_min, lat_min, lon_max, lat_max = bbox_wgs84
    # This tile's index, used to claim line-label anchors (see tile_label_box).
    tile_x, tile_y = lon_lat_to_tile(
        (lon_min + lon_max) / 2.0, (lat_min + lat_max) / 2.0, zoom
    )

    contour_settings = settings.get("contours", {})
    zoom_bands = contour_settings.get("zoomBands", [])
    # The unit the lines' `elev` is in: metres unless an area export's region
    # cut them in another (`area_export.mbtiles_settings`).
    label_unit = contour_settings.get("unit", "m")

    # Determine the active zoom band — the one whose [zoomMin, zoomMax]
    # contains the current zoom. The active interval is its primary interval.
    active_band = None
    for band in zoom_bands:
        if int(band["zoomMin"]) <= zoom <= int(band["zoomMax"]):
            active_band = band
            break
    if active_band is None:
        return img
    active_interval = float(active_band["intervalM"])
    major_every_n = int(active_band.get("majorEveryN", 1))

    # Collect all configured intervals so finer bands inherit coarser overlays
    # (the 5 m band still wants the 10 m and 50 m lines drawn under it).
    interval_set = sorted({float(b["intervalM"]) for b in zoom_bands}, reverse=True)
    intervals_to_draw = [i for i in interval_set if i >= active_interval]

    major_colour = _parse_rgba_hex(contour_settings.get("majorColour", "#503c28dc"))
    minor_colour = _parse_rgba_hex(contour_settings.get("minorColour", "#785a3ca0"))
    major_width_m = float(
        contour_settings.get("majorWidthM", CONTOUR_DEFAULTS["majorWidthM"])
    )
    minor_width_m = float(
        contour_settings.get("minorWidthM", CONTOUR_DEFAULTS["minorWidthM"])
    )

    def lonlat_to_px(lon, lat):
        px = (lon - lon_min) / (lon_max - lon_min) * TILE_SIZE
        py = (lat_max - lat) / (lat_max - lat_min) * TILE_SIZE
        return px, py

    try:
        font_major = ImageFont.truetype(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            label_font_size(zoom, float(settings.get("labelScale", 1) or 1)),
        )
    except Exception:
        font_major = ImageFont.load_default()

    # A contour at elevation E is "major" if E is a multiple of
    # (interval * majorEveryN) at the current zoom. The geojson contains lines
    # at the requested interval; we read elev and bucket here.
    major_modulus = active_interval * max(major_every_n, 1)

    # Elevation labels are collected here and drawn after every line pass so
    # contour lines never cross over the label text.
    pending_labels: List[Tuple[Tuple[float, float], str, Any]] = []

    # Draw from largest interval first (so smaller sit on top)
    for interval in intervals_to_draw:
        if contour_lines is None:
            path = contour_paths.get(interval)
            if not path or not os.path.exists(path):
                continue
            try:
                records, tree = _load_contour_index(path)
            except Exception as e:
                log.warning(f"Contour geojson load failed for interval {interval}: {e}")
                continue
            if tree is None:
                continue

        # When this interval is coarser than the active interval (e.g. drawing
        # the 50 m band underneath the 5 m band), treat its lines as major.
        is_coarser = interval > active_interval
        label_interval = is_coarser

        # Use 1 full tile-width of padding so cross-edge lines are always kept.
        # At z14 one tile ≈ 0.022° wide; at z18 ≈ 0.0014°. 0.05° covers all zooms.
        # The STRtree envelope query reproduces the old per-feature bbox reject
        # (keep features whose bbox intersects tile ± pad), at O(log n + hits)
        # per tile instead of scanning every feature in the job.
        pad = 0.05
        if contour_lines is None:
            query_box = shapely_box(
                lon_min - pad, lat_min - pad, lon_max + pad, lat_max + pad
            )
            near = [records[int(idx)] for idx in tree.query(query_box)]
        else:
            near = contour_lines
        for feat, coords in near:
            pts = [lonlat_to_px(c[0], c[1]) for c in coords]
            if len(pts) < 2:
                continue

            elev = feat.get("properties", {}).get("elev")
            # Only draw lines belonging to this interval. Lets a single 5 m
            # geojson back multiple interval keys (composite export); no-op for
            # the job pipeline's per-interval geojsons (every line already
            # satisfies elev % interval == 0).
            if elev is None:
                continue
            ratio = float(elev) / interval
            if abs(ratio - round(ratio)) > 1e-3:
                continue

            # Major if elevation is a multiple of (active_interval * majorEveryN).
            # Inherited coarser-band lines (e.g. 50m drawn under the 5m band)
            # naturally satisfy this condition without a separate override.
            is_major = False
            if elev is not None and major_modulus > 0:
                m = float(elev) / major_modulus
                is_major = abs(m - round(m)) < 1e-3

            colour = major_colour if is_major else minor_colour
            width_px_z18 = (
                major_width_m if is_major else minor_width_m
            ) / CONTOUR_WIDTH_UNITS_PER_PX
            line_width = max(1, int(width_px_z18 * zoom / 18))
            draw.line(pts, fill=colour, width=line_width)

            if zoom >= LABEL_MIN_ZOOM and label_interval and is_major and len(pts) >= 4:
                label = f"{int(elev)}{label_unit}"
                for anchor in line_label_anchors(coords, zoom, LABEL_SPACING_PX):
                    pending_labels.append((anchor, label, colour))

    # Draw labels last so they sit on top of every contour line. Declutter
    # first: keep only labels owned by this tile, then drop any whose box
    # overlaps a higher-priority kept one. pending_labels is appended coarser-
    # interval-first, so insertion order already prioritises major-most contours.
    candidates = []
    for anchor, text, colour in pending_labels:
        box = tile_label_box(draw, anchor, tile_x, tile_y, text, font_major)
        if box is not None:
            candidates.append((box, (box, text, colour)))
    for box, text, colour in declutter_labels(candidates):
        draw_label_box(draw, box, text, font_major, colour)

    return img


# ---------------------------------------------------------------------------
# Step 6 – Tile generation workers
# ---------------------------------------------------------------------------


@dataclass
class RenderConfig:
    density_path: str
    output_dir: str
    lon_min: float
    lat_min: float
    lon_max: float
    lat_max: float
    settings: Dict[str, Any] = field(default_factory=_default_render_settings)
    footprint_path: Optional[str] = None
    stale_path: str = ""  # fire_stale.tif window path; "" when fire-staleness detection is disabled (mirrors density_path)


# Not Pillow's `optimize`, which is level 9: on 366 tiles of a Category 2
# survey that took 35 ms a tile against 8 ms, for a layer 4 % smaller
# (tests/test_render_tiles.py `TestRenderTileJob`).
VEGETATION_PNG_LEVEL = 6


def render_tile_job(args) -> Tuple[int, int, int, dict]:
    """
    Worker function (runs in subprocess): one vegetation tile.
    Returns (z, x, y, {"vegetation": png_bytes}), empty when transparent.
    """
    z, x, y, cfg_dict = args
    cfg = RenderConfig(**cfg_dict)

    bbox_merc = tile_bbox_mercator(x, y, z)
    bbox_wgs84 = tile_to_bbox(x, y, z)

    density_arr = read_raster_window(cfg.density_path, bbox_merc)
    # cfg.stale_path is "" whenever fire-staleness detection was disabled/
    # unavailable for this job (see compute_rasters) — same optional-path
    # convention as cfg.footprint_path.
    stale_arr = (
        read_raster_window(cfg.stale_path, bbox_merc) if cfg.stale_path else None
    )
    veg_img = render_vegetation_tile(density_arr, cfg.settings, stale_arr)

    # Footprint mask: pixels in the nodata-filled edge ring become transparent.
    if cfg.footprint_path:
        try:
            veg_img = _apply_footprint_mask(veg_img, cfg.footprint_path, bbox_wgs84)
        except Exception as _e:
            log.warning(f"Footprint mask failed for a tile: {_e}")

    # getextrema() on the alpha band: (min, max). If max==0, fully transparent.
    if veg_img.split()[3].getextrema()[1] == 0:
        return z, x, y, {}
    from io import BytesIO

    buf = BytesIO()
    veg_img.save(buf, format="PNG", compress_level=VEGETATION_PNG_LEVEL)
    return z, x, y, {"vegetation": buf.getvalue()}


def generate_all_tiles(cfg: RenderConfig, workers: int):
    """Render every vegetation tile in parallel into vegetation.mbtiles, the
    source of the layer's PMTiles (worker.py)."""
    output_dir = cfg.output_dir
    os.makedirs(output_dir, exist_ok=True)

    conns = {
        "vegetation": create_mbtiles(
            os.path.join(output_dir, "vegetation.mbtiles"),
            "Vegetation",
            "Topo layer: vegetation",
        )
    }

    cfg_dict = cfg.__dict__.copy()

    # Prune the render set to tiles intersecting the data footprint (per
    # connected component), NOT the whole bbox. For a non-adjacent capture the
    # bbox spans the empty gap between tiles; rendering those gap tiles only to
    # zero them in _apply_footprint_mask is wasted compute (the same blowup the
    # export path had). Falls back to full-bbox enumeration when no footprint is
    # available (cfg.footprint_path optional, or load failure).
    fp_geom = None
    if cfg.footprint_path:
        try:
            fp_geom = _load_footprint_shape(cfg.footprint_path)
        except Exception as e:
            log.warning(
                f"Footprint load failed; rendering full bbox without prune: {e}"
            )
            fp_geom = None

    if fp_geom is not None and not fp_geom.is_empty:
        jobs = [
            (z, x, y, cfg_dict)
            for (z, x, y) in footprint_tile_coords(fp_geom, ZOOM_MIN, ZOOM_MAX)
        ]
    else:
        jobs = [
            (z, x, y, cfg_dict)
            for z in range(ZOOM_MIN, ZOOM_MAX + 1)
            for x, y in tiles_for_bbox(
                cfg.lon_min, cfg.lat_min, cfg.lon_max, cfg.lat_max, z
            )
        ]

    total = len(jobs)
    log.info(
        f"Rendering {total} tiles across zoom levels {ZOOM_MIN}–{ZOOM_MAX} "
        f"using {workers} worker(s) …"
    )

    done = 0
    failed = 0
    last_error = None
    with ProcessPoolExecutor(max_workers=workers) as exe:
        futures = {exe.submit(render_tile_job, j): j for j in jobs}
        for fut in as_completed(futures):
            try:
                z, x, y, tile_data = fut.result()
                for name, png_bytes in tile_data.items():
                    insert_tile(conns[name], z, x, y, png_bytes)
                done += 1
                if done % 100 == 0 or done == total:
                    log.info(
                        f"  Progress: {done}/{total} tiles ({100 * done // total}%)"
                    )
                    _write_progress(done, total, "render")
            except Exception as e:
                failed += 1
                last_error = e
                log.error(f"Tile render error: {e}")

    # Fail loudly when every tile errored: otherwise the job "succeeds" with
    # empty raster layers (the silent Mode-A failure mode). A partial failure is
    # tolerated (warned) — a few bad tiles shouldn't sink an otherwise good run.
    if total > 0 and done == 0:
        raise RuntimeError(
            f"All {total} tiles failed to render — no raster layers produced. "
            f"Last error: {last_error}"
        )
    if failed:
        log.warning(f"{failed}/{total} tiles failed to render (continuing).")

    # Commit all and write bounds
    for name, conn in conns.items():
        finalise_bounds(conn, cfg.lon_min, cfg.lat_min, cfg.lon_max, cfg.lat_max)
        conn.commit()
        conn.close()

    log.info("All tiles written.")
    return total


# ---------------------------------------------------------------------------
# Bounding box utility
# ---------------------------------------------------------------------------


def get_raster_bbox_wgs84(raster_path: str) -> Tuple[float, float, float, float]:
    ds = gdal.Open(raster_path)
    gt = ds.GetGeoTransform()
    xmin = gt[0]
    xmax = gt[0] + gt[1] * ds.RasterXSize
    ymax = gt[3]
    ymin = gt[3] + gt[5] * ds.RasterYSize

    src_srs = osr.SpatialReference()
    src_srs.ImportFromWkt(ds.GetProjection())
    tgt_srs = osr.SpatialReference()
    tgt_srs.ImportFromEPSG(WGS84_EPSG)

    # GDAL >= 3.0 respects the official CRS axis order for EPSG:4326,
    # which is (latitude, longitude) — the opposite of traditional GIS order.
    # Force (longitude, latitude) so TransformPoint returns (lon, lat, elev).
    src_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    tgt_srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    transform = osr.CoordinateTransformation(src_srs, tgt_srs)
    lon_min, lat_min, _ = transform.TransformPoint(xmin, ymin)
    lon_max, lat_max, _ = transform.TransformPoint(xmax, ymax)

    # Guarantee min < max regardless of hemisphere / projection direction
    if lon_min > lon_max:
        lon_min, lon_max = lon_max, lon_min
    if lat_min > lat_max:
        lat_min, lat_max = lat_max, lat_min

    return lon_min, lat_min, lon_max, lat_max


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def merge_dem_tiles(
    dem_files: List[Path],
    out_path: str,
    resolution: str = "average",
    resample: Optional[str] = None,
):
    """Mosaic multiple DEM GeoTIFFs into one, preserving their NATIVE CRS.

    Stays native (axis-aligned, no rotation wedge) so the footprint can be
    computed cleanly; the result is warped to Web Mercator later as a raster
    (reproject_raster_to_web_mercator). Source nodata is normalised to -9999 so
    downstream steps see a consistent hole value. If the DEM tiles span multiple
    CRSs (rare zone-crossing job), each is reprojected to Web Mercator first.
    Where tiles overlap, the last one listed wins; `resolution` is the
    mosaic's cell (gdal.BuildVRT's: "average", "highest" …) and `resample`
    how a tile of another cell is resampled to it (BuildVRT's default,
    nearest, when None).
    """
    log.info(f"Merging {len(dem_files)} DEM tile(s) …")
    paths = [str(f) for f in dem_files]

    src_ds = gdal.Open(paths[0])
    src_nodata = src_ds.GetRasterBand(1).GetNoDataValue()
    src_ds = None
    if src_nodata is None:
        src_nodata = -9999

    if len(_distinct_raster_crs(paths)) > 1:
        log.warning(
            "DEM tiles span multiple CRSs — reprojecting each to Web "
            "Mercator before mosaic (edge wedges may appear)."
        )
        merc = []
        for i, p in enumerate(paths):
            m = out_path.replace(".tif", f"_merc_{i}.tif")
            reproject_raster_to_web_mercator(p, m, src_nodata, "cubic")
            merc.append(m)
        paths = merc

    vrt_path = out_path.replace(".tif", "_input.vrt")
    gdal.BuildVRT(
        vrt_path,
        paths,
        VRTNodata=src_nodata,
        resolution=resolution,
        **({"resampleAlg": resample} if resample else {}),
    )
    # Identity mosaic (no reprojection); normalise nodata to -9999.
    gdal.Warp(
        out_path,
        vrt_path,
        srcNodata=src_nodata,
        dstNodata=-9999,
        resampleAlg="cubic",
        warpOptions=["INIT_DEST=NO_DATA"],
        creationOptions=["COMPRESS=LZW"],
    )
    log.info("DEM merge complete.")


def report_failure(error: BaseException, program: str) -> str:
    """A failure as its type and the code locations it came through, not its
    message, which can quote an input's ELVIS name.

    A failure in a pool job reaches here with its own frames as text: the
    pool hands back the exception with the job's traceback formatted into its
    __cause__, message and all. Only the file:line pairs are taken from it
    (tests/test_sharpen.py `TestReportFailure`; for this module's main,
    tests/test_log_privacy.py `TestUncaughtFailure`)."""
    frames = [
        (Path(f.filename).name, f.lineno)
        for f in traceback.extract_tb(error.__traceback__)
    ]
    cause = error.__cause__
    if isinstance(cause, concurrent.futures.process._RemoteTraceback):
        frames += [
            (Path(name).name, int(line))
            for name, line in re.findall(r'File "([^"]+)", line (\d+)', cause.tb)
        ]
    where = " < ".join(f"{name}:{line}" for name, line in reversed(frames))
    return f"{program} failed: {type(error).__name__} at {where}"


def main():
    try:
        run()
    except MemoryError:
        # The worker finishes the job without the layer.
        log.warning("The vegetation pass ran out of memory: leaving the layer out")
        sys.exit(VEGETATION_LEFT_OUT_EXIT)
    except Exception as e:  # noqa: BLE001 - every failure, told without its message
        print(report_failure(e, "pipeline"), file=sys.stderr)
        sys.exit(1)


# Points `has_class2` reads at a time.
CLASS_PROBE_POINTS = 1_000_000


def has_class2(path: str) -> bool:
    """Whether a point cloud holds any ground (ASPRS class 2) points.

    Read a part at a time, stopping at the first part with one: a classified
    survey has ground among its first points (0.25 s for 200,000 points
    against 2.4 s for a 2.6 M point tile read whole), and only a cloud with
    none is read to its end (tests/test_pipeline_build.py `TestHasClass2`)."""
    total = point_count(path)
    for start in range(0, total, CLASS_PROBE_POINTS):
        out = subprocess.run(
            [
                "pdal",
                "info",
                "--stats",
                "--dimensions",
                "Classification",
                "--enumerate",
                "Classification",
                f"--readers.las.start={start}",
                f"--readers.las.count={min(CLASS_PROBE_POINTS, total - start)}",
                path,
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        stats = json.loads(out)["stats"]["statistic"]
        if any(2 in [int(v) for v in s.get("values", [])] for s in stats):
            return True
    return False


def run():
    parser = argparse.ArgumentParser(
        description=(
            "The vegetation layer of a sharpened area: an ELVIS ZIP's point "
            "clouds to vegetation.mbtiles (worker.py `process_vegetation`). A "
            "ZIP with no point clouds makes none."
        ),
    )
    parser.add_argument("elvis_zip", help="Path to the ELVIS ZIP file")
    parser.add_argument(
        "--output", default="./output", help="Output directory (default: ./output)"
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=max(1, multiprocessing.cpu_count() - 1),
        help=(
            "How many tiles are gridded, rasters warped and tiles rendered at "
            "once (default: CPU count − 1)"
        ),
    )
    parser.add_argument(
        "--work-dir",
        default=None,
        help="Intermediate file directory (default: auto temp dir)",
    )
    parser.add_argument(
        "--keep-work",
        action="store_true",
        help="Keep intermediate working files after completion",
    )
    parser.add_argument(
        "--benchmark",
        action="store_true",
        help="Print per-step timing report at the end",
    )
    parser.add_argument(
        "--settings-json",
        default=None,
        metavar="PATH",
        help=(
            "Path to a JSON file with the vegetation layer's render settings "
            "(shared/src/topoSettings.ts). Omit to use the defaults."
        ),
    )
    parser.add_argument(
        "--metrics-json",
        default=None,
        metavar="PATH",
        help=(
            "Write a per-job runtime metrics JSON to PATH "
            "(phase timings + input/output tile counts). Consumed "
            "by the worker to persist TopoJob.pipeline_metrics. "
            "Omit for a no-op (CLI/host runs)."
        ),
    )
    parser.add_argument(
        "--progress-file",
        default=None,
        metavar="PATH",
        help=(
            "Atomically write {done,total,ts} render/PDAL progress "
            "to PATH so the worker's heartbeat can report liveness. "
            "Omit for a no-op (CLI/host runs)."
        ),
    )
    args = parser.parse_args()

    # Module-global progress sink (worker heartbeat reads this file). Set once;
    # long phases (PDAL, render) call _write_progress so the reaper sees liveness.
    global _PROGRESS_PATH
    _PROGRESS_PATH = args.progress_file

    if not os.path.exists(args.elvis_zip):
        log.error(f"File not found: {args.elvis_zip}")
        sys.exit(1)

    settings = load_render_settings(args.settings_json)
    if args.settings_json:
        log.info(f"Loaded render settings from {args.settings_json}")

    bench = Benchmark(enabled=args.benchmark)
    use_temp = args.work_dir is None
    work_dir = args.work_dir or tempfile.mkdtemp(prefix="topo_")
    log.info(f"Working directory: {work_dir}")

    try:
        with bench.step("Extract & detect inputs", key="extract"):
            contents = extract_elvis_zip(args.elvis_zip, work_dir)
        if not contents.has_vegetation:
            log.info("No point clouds in the ZIP: no vegetation layer.")
            return

        # Native-CRS rasters, warped to Web Mercator as rasters after the
        # footprint (see reproject_raster_to_web_mercator): rasterizing
        # natively leaves no rotation wedge.
        native = {
            name: os.path.join(work_dir, f"{name}_native.tif")
            for name in (
                "scrub_low_count",
                "scrub_high_count",
                "below_count",
                "all_count",
            )
        }
        mercator = {name: os.path.join(work_dir, f"{name}_raw.tif") for name in native}
        dtm_raw = os.path.join(work_dir, "dtm_raw.tif")
        # The grid every later raster is aligned to: compute_rasters and
        # get_raster_bbox_wgs84 read its size, transform and projection.
        # Its holes are left unfilled.
        dtm_grid = os.path.join(work_dir, "dtm_grid.tif")
        footprint_path = os.path.join(work_dir, "footprint.geojson")

        # Overlapping surveys per footprint: densest → ground, most recent →
        # vegetation returns.
        with bench.step(
            "Select surveys per footprint (density vs recency)", key="survey_select"
        ):
            survey_selection = select_surveys_by_layer(contents.las_files)
        capture_year = _capture_year_from_las_files(survey_selection.veg_tiles)
        with bench.step("PDAL: LAZ → DTM + vegetation counts", key="pdal"):
            run_pdal_per_tile(
                survey_selection.terrain_tiles,
                survey_selection.veg_tiles,
                dtm_raw,
                native["scrub_low_count"],
                native["scrub_high_count"],
                native["below_count"],
                native["all_count"],
                work_dir,
                resolution=1.0,
                workers=args.workers,
            )
        # Footprint from dtm_raw in the native grid, so it hugs the true data
        # extent (compute_data_footprint reprojects to WGS84).
        with bench.step("Compute data footprint", key="footprint"):
            compute_data_footprint(dtm_raw, footprint_path)
        with bench.step("Reproject to Web Mercator", key="reproject"):
            warps = [(dtm_raw, dtm_grid, -9999, "cubic")] + [
                (native[name], mercator[name], 0, "bilinear") for name in native
            ]
            side_by_side(
                [(reproject_raster_to_web_mercator, *w) for w in warps], args.workers
            )

        with bench.step("Compute scrub density (vegetation)", key="derivatives"):
            raster_paths = compute_rasters(
                dtm_grid,
                mercator["scrub_low_count"],
                mercator["scrub_high_count"],
                mercator["below_count"],
                mercator["all_count"],
                work_dir,
                settings,
                capture_year,
                workers=args.workers,
            )

        # Fold fire_stale_summary.json (written by apply_fire_history, inside
        # compute_rasters, only when fire-staleness detection is enabled) into
        # the per-job metrics. Absent file: the metrics keys stay null.
        fire_stale_summary_path = os.path.join(work_dir, "fire_stale_summary.json")
        if os.path.exists(fire_stale_summary_path):
            with open(fire_stale_summary_path) as f:
                fire_stale_summary = json.load(f)
            bench.set_fire_staleness(
                fire_stale_summary["stale_fraction"],
                fire_stale_summary["capture_year"],
            )

        lon_min, lat_min, lon_max, lat_max = get_raster_bbox_wgs84(dtm_grid)
        cfg = RenderConfig(
            density_path=raster_paths["scrub_density"],
            stale_path=raster_paths.get("fire_stale", ""),
            output_dir=args.output,
            lon_min=lon_min,
            lat_min=lat_min,
            lon_max=lon_max,
            lat_max=lat_max,
            settings=settings,
            footprint_path=footprint_path if os.path.exists(footprint_path) else None,
        )
        with bench.step(
            f"Render tiles z{ZOOM_MIN}–z{ZOOM_MAX} ({args.workers} workers)",
            key="render",
        ):
            output_tile_count = generate_all_tiles(cfg, workers=args.workers)

        # Size signals for the per-job metrics (worker → TopoJob → runtime
        # estimator): the tiles actually gridded, post survey-dedup union.
        bench.set_tile_counts(len(survey_selection.gridded_paths), output_tile_count)
        bench.set_zoom(ZOOM_MIN, ZOOM_MAX)
        bench.set_survey_selection(survey_selection.decisions)
        log.info(f"\n✓ Done! vegetation.mbtiles written to: {args.output}")

    finally:
        if use_temp and not args.keep_work:
            shutil.rmtree(work_dir, ignore_errors=True)
        elif args.keep_work:
            log.info(f"Intermediate files kept at: {work_dir}")

        bench.report()
        # Best-effort: the runtime metrics file the worker reads. Never fatal.
        if args.metrics_json:
            try:
                bench.write_metrics(args.metrics_json)
            except Exception as e:
                log.warning(f"Failed to write metrics JSON: {e}")


if __name__ == "__main__":
    main()
