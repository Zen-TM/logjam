#!/usr/bin/env python3
"""
margin_fill.py
--------------
Fills a region's heights and slope archives past the region's own data with the
world's heights, out to whole tiles of the world's deepest zoom, so a map that
draws the world under a region meets no blank ground where the region's data
ends. docs/decisions/0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md

    margin_fill.py --region ID --world WORLD --out DIR [--heights HEIGHTS.pmtiles]
                   [--slope SLOPE.pmtiles] [--contours CONTOURS.pmtiles]
                   [--cache DIR] [--jobs N]
    margin_fill.py --all --world WORLD --in DIR --out DIR [--jobs N]

`--region` is an id in regions.json (a simulated region needs SIM_REGIONS=1).
`--all` fills every region that declares its heights filled, reading each
archive from DIR under its file name. Every archive is a local path or an
`s3://bucket/key`. `--world` is the world's heights: a `{z}/{x}/{y}` URL
template of terrarium tiles (`TemplateWorld`; read once into `--cache`, and a
tile that cannot be had stops the run), or an archive. Its deepest zoom (z13
for a template) is the zoom whose tiles the fill is cut to (`regionClaim` in
shared/src/terrainTiers.ts, held equal by tests/test_margin_fill.py
`TestClaim`), and it must be the one the world declares, which the clients cut
the claim at: the fill exits otherwise. Each archive is read as it was built and
written to DIR under its own file name, whole or not at all. A region must
declare an archive filled (`margin` in shared/src/regions.ts) before it is
written, and an archive that is already filled is refused: keep the archives as
built, and fill from them again when the world changes.

Heights: every tile of the claim, at every zoom the archive has, is written. A
pixel the region has no height for is the world's (a smooth curve through its
deepest tiles below those, `world_window`), eased into the region's (`blend`). A tile with no such pixel is
copied byte for byte, so the region's own pixels never change, and so is every
tile of the archive outside the claim. Slope is filled only where the world
declares slope: the region's own stands, and the pixels it has none for read
Horn's slope over the world's heights. Contours: the region's lines stand, and
lines cut from the filled heights where the region has none are merged in, over
every tile of the contour claim (`fill_contours`; needs the `pmtiles` binary).

The archive says it is filled (metadata `margin`). Its attribution stays the
region's: an area export names the world's heights beside it
(`area_export.margin_credit`).
"""

import argparse
import functools
import gzip
import heapq
import io
import itertools
import math
import os
import sys
import threading
import time
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
import requests
from PIL import Image
from pmtiles.reader import all_tiles

import build_nsw_dem as dem
import regions
import sharpen
from build_region_dem import rounding_for
from worker_common import written_whole

# Heights and slope, as `regions.json` names the archives and as clients read them.
KINDS = ("heights", "slope")
# The z15 tile ranges a claim is written in (`CLAIM_ZOOM` in terrainTiers.ts).
CLAIM_ZOOM = 15

Range = Tuple[int, int, int, int]
# Rows of tiles a worker is given ahead of the writer, for each worker.
AHEAD = 4
# The zoom a claim is cut at for a world read from a URL template
# (`TERRARIUM.sampleZoom` in shared/src/terrarium.ts).
TEMPLATE_MAX_ZOOM = 13
# The zoom its heights are read at past that (`onlineMaxzoom` in
# shared/src/terrarium.ts): the tiles a map draws beside the margin.
TEMPLATE_DETAIL_ZOOM = 14
ATTEMPTS = 5
# `BLEND_METRES` in frontend/src/components/map/terrainBlend.ts, the same rule
# at draw time; shared/src/__fixtures__/terrain-blend.json holds the two equal.
BLEND_METRES = 500
# Pixels past the join over which the offset passes from the nearest pixel's to
# the average along the edge (`NEAR_PIXELS` in terrainBlend.ts).
NEAR_PIXELS = 3
# Pixels of the region's data a strip's contour grid keeps beside the missing
# ones, so its lines run into the region's and leave no gap between.
OVERLAP_PX = 4


# The most rectangles one border ring's claim is cut into (`CLAIM_STRIPS` in
# shared/src/terrainTiers.ts).
CLAIM_STRIPS = 4


def tile_lat(y: int, z: int) -> float:
    """The latitude of a tile row's north edge."""
    return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2**z))))


def ring_rows(
    ring: Sequence, cover: Sequence[float], z: int, top: int, bottom: int
) -> List[Tuple[int, int, int]]:
    """(row, first column, last column) of each tile row of zoom `z` from `top`
    to `bottom` that the ring meets, cut to the lon/lat box `cover`: the
    columns run from the westmost to the eastmost point of the ring within the
    row's latitudes, a vertex in the row or an edge crossing one of its edges."""
    rows = []
    for y in range(top, bottom + 1):
        north, south = tile_lat(y, z), tile_lat(y + 1, z)
        west, east = math.inf, -math.inf
        for i, (ax, ay) in enumerate(ring):
            bx, by = ring[(i + 1) % len(ring)]
            lo, hi = 0.0, 1.0
            if ay == by:
                if ay < south or ay > north:
                    continue
            else:
                ts, tn = (south - ay) / (by - ay), (north - ay) / (by - ay)
                lo, hi = max(0.0, min(ts, tn)), min(1.0, max(ts, tn))
                if lo > hi:
                    continue
            for t in (lo, hi):
                lon = ax + (bx - ax) * t
                west, east = min(west, lon), max(east, lon)
        west, east = max(west, cover[0]), min(east, cover[2])
        if west > east:
            continue
        rows.append(
            (y, dem.lonlat_to_tile(west, 0, z)[0], dem.lonlat_to_tile(east, 0, z)[0])
        )
    return rows


def cut_into_strips(
    rows: Sequence[Tuple[int, int, int]],
) -> List[Tuple[int, int, int, int]]:
    """`rows` cut into at most `CLAIM_STRIPS` runs of consecutive rows, each the
    one rectangle (x0, y0, x1, y1) round its rows' columns: the cut that holds
    the fewest tiles (ties: the fewest strips, then the first found). Rows the
    ring misses after the cut to the coverage can lie between two of a
    strip's."""
    n = len(rows)
    most = min(CLAIM_STRIPS, n)
    cost = [[math.inf] * (n + 1) for _ in range(most + 1)]
    came = [[0] * (n + 1) for _ in range(most + 1)]
    cost[0][0] = 0
    for k in range(1, most + 1):
        for j in range(1, n + 1):
            lo, hi = math.inf, -math.inf
            for i in range(j - 1, -1, -1):
                lo, hi = min(lo, rows[i][1]), max(hi, rows[i][2])
                c = cost[k - 1][i] + (hi - lo + 1) * (rows[j - 1][0] - rows[i][0] + 1)
                if c < cost[k][j]:
                    cost[k][j], came[k][j] = c, i
    k = 1
    for m in range(2, most + 1):
        if cost[m][n] < cost[k][n]:
            k = m
    strips = []
    j = n
    while k > 0:
        i = came[k][j]
        run = rows[i:j]
        strips.insert(
            0, (min(r[1] for r in run), run[0][0], max(r[2] for r in run), run[-1][0])
        )
        j, k = i, k - 1
    return strips


def claim_ranges(borders: Sequence, coverage: Sequence[float], top: int) -> List[Range]:
    """The z15 tiles a region's archive is read for: along each border ring,
    whole tiles of zoom `top` (never finer than z15) that the ring meets, cut to
    `coverage`, as at most `CLAIM_STRIPS` inclusive rectangles per ring. The same
    as `regionClaim` in shared/src/terrainTiers.ts, which
    `shared/src/__fixtures__/margin-claims.json` holds equal."""
    grown = min(top, CLAIM_ZOOM)
    d = CLAIM_ZOOM - grown
    cw, cs, ce, cn = coverage
    first = dem.lonlat_to_tile(cw, cn, grown)[1]
    last = dem.lonlat_to_tile(ce, cs, grown)[1]
    ranges: List[Range] = []
    for ring in borders:
        rows = ring_rows(ring, coverage, grown, first, last)
        if not rows:
            continue
        for x0, y0, x1, y1 in cut_into_strips(rows):
            ranges.append((x0 << d, y0 << d, ((x1 + 1) << d) - 1, ((y1 + 1) << d) - 1))
    return ranges


def ranges_at(ranges: Sequence[Range], z: int) -> List[Range]:
    """The tiles of zoom `z` that meet each z15 range, as inclusive ranges."""
    if z >= CLAIM_ZOOM:
        up = z - CLAIM_ZOOM
        return [
            (x0 << up, y0 << up, ((x1 + 1) << up) - 1, ((y1 + 1) << up) - 1)
            for x0, y0, x1, y1 in ranges
        ]
    down = CLAIM_ZOOM - z
    return [
        (x0 >> down, y0 >> down, x1 >> down, y1 >> down) for x0, y0, x1, y1 in ranges
    ]


def layer_at(kind: str, z: int) -> dem.Layer:
    """The encoding the archive's tiles have at `z`: what built them."""
    return dem.SLOPE if kind == "slope" else rounding_for(z)


# ── A world served as tiles ──────────────────────────────────────────────────


class TemplateWorld:
    """The world's height tiles at a `{z}/{x}/{y}` URL template, read like a
    PMTiles reader (`header`, `get`). A tile is kept in `cache` once read. One
    that cannot be had raises: a hole in a filled archive would be drawn as
    one, with nothing to say so."""

    def __init__(self, template: str, cache: Path):
        self.template, self.cache = template, cache

    def header(self) -> dict:
        return {"max_zoom": TEMPLATE_MAX_ZOOM, "detail_zoom": TEMPLATE_DETAIL_ZOOM}

    def get(self, z: int, x: int, y: int) -> bytes:
        kept = self.cache / str(z) / str(x) / f"{y}.png"
        if kept.exists():
            return kept.read_bytes()
        url = self.template.replace("{z}", str(z))
        url = url.replace("{x}", str(x)).replace("{y}", str(y))
        for attempt in range(ATTEMPTS):
            try:
                response = requests.get(url, timeout=30)
                response.raise_for_status()
                data = response.content
                if not data.startswith(b"\x89PNG"):
                    raise ValueError("not a PNG")
                break
            except (requests.RequestException, ValueError) as error:
                if attempt == ATTEMPTS - 1:
                    raise RuntimeError(f"no world tile at {url}: {error}") from None
                time.sleep(2**attempt)
        kept.parent.mkdir(parents=True, exist_ok=True)
        part = kept.with_suffix(f".{os.getpid()}-{threading.get_ident()}.part")
        part.write_bytes(data)
        part.replace(kept)
        return data


def open_world(source: str, cache: Optional[Path]):
    """The world's heights: a URL template, or an archive as `sharpen.open_archive`
    reads one."""
    if "{z}" in source:
        if cache is None:
            sys.exit("a world read from a URL needs a cache directory")
        return TemplateWorld(source, cache)
    return sharpen.open_archive(source)


def detail_zoom(world) -> int:
    """The deepest zoom of the world's tiles that are read for heights."""
    header = world.header()
    return header.get("detail_zoom", header["max_zoom"])


def tile_cache(
    reader, size: int = 64
) -> Callable[[int, int, int], Optional[np.ndarray]]:
    """`dem.height_tile` of `reader`, keeping the last `size` tiles decoded."""
    return functools.lru_cache(maxsize=size)(functools.partial(dem.height_tile, reader))


# ── The blend ────────────────────────────────────────────────────────────────


def nearest(source: np.ndarray, pad: int) -> Tuple[np.ndarray, np.ndarray]:
    """For each pixel of the `TILE` square `pad` pixels into `source` (a square
    mask `TILE + 2 * pad` wide): the squared distance to the nearest True pixel
    no more than `pad` columns away, and its flat index. Infinity where there is
    none. Exact, and ties go to the leftmost column, then the upper row: the
    answer is the same from whichever tile a ground point is asked."""
    wide = source.shape[0]
    rows = np.arange(wide)[:, None]
    above = np.maximum.accumulate(np.where(source, rows, -(10**9)), axis=0)
    below = np.minimum.accumulate(np.where(source, rows, 10**9)[::-1], axis=0)[::-1]
    row = np.where(rows - above <= below - rows, above, below)
    gap = np.where(np.abs(row - rows) < wide, (row - rows) ** 2, np.inf)
    middle = slice(pad, pad + dem.TILE)
    best = np.full((dem.TILE, dem.TILE), np.inf)
    index = np.zeros((dem.TILE, dem.TILE), np.int64)
    cols = np.arange(pad, pad + dem.TILE)
    for dx in range(-pad, pad + 1):
        found = gap[middle, pad + dx : pad + dx + dem.TILE] + dx * dx
        closer = found < best
        if not closer.any():
            continue
        best = np.where(closer, found, best)
        at = row[middle, pad + dx : pad + dx + dem.TILE] * wide + cols + dx
        index = np.where(closer, at, index)
    return best, index


def edge_average(
    offset: np.ndarray, edge: np.ndarray, pad: int, distance: np.ndarray
) -> Tuple[np.ndarray, np.ndarray]:
    """For each pixel of the `TILE` square `pad` pixels into the grids: the
    mean `offset` of the `edge` pixels round it, weighted by a tent
    `(r - |dx|) * (r - |dy|)` of radius r twice its `distance` from the data
    (to `pad`, as far as the grids go), and whether there was one. The window widens with the distance, so detail
    along the edge dies out within a few pixels of it and only the broad
    difference reaches far. Summed from running sums, so its cost is the same
    at any radius."""

    def summed(values):
        for axis in (1, 1, 0, 0):
            values = np.cumsum(values, axis=axis, dtype=np.float64)
        return values

    weights, sums = summed(edge), summed(np.where(edge, offset, 0.0))
    at = np.arange(pad, pad + dem.TILE)
    # Whole pixels, halves up, as JavaScript rounds.
    radius = np.clip(np.floor(2 * distance + 0.5), 1, max(pad - 1, 1)).astype(np.int64)

    def tent(table):
        total = 0.0
        for dy, wy in ((radius - 1, 1), (-1, -2), (-radius - 1, 1)):
            for dx, wx in ((radius - 1, 1), (-1, -2), (-radius - 1, 1)):
                total = total + wy * wx * table[at[:, None] + dy, at[None, :] + dx]
        return total

    weight = tent(weights)
    return tent(sums) / np.maximum(weight, 1), weight > 0.5


def blend(
    own: np.ndarray,
    world: np.ndarray,
    pad: int,
    reach=None,
    outside: Optional[np.ndarray] = None,
) -> np.ndarray:
    """`own` with its missing heights (NaN) filled from `world`, for the `TILE`
    square `pad` pixels into both. A filled pixel is the world's
    height plus an offset, what the two differ by along the region's edge: at
    the join the nearest pixel's, and from `NEAR_PIXELS` out the average of the
    edge round it (`edge_average`), so a cliff the two place differently is not
    drawn out across the margin. The offset is faded by a smoothstep that is 0
    `reach` pixels away (a number, or one for each row; `pad` if not given).
    `outside` marks the pixels of the `TILE` square and `pad` round it that are
    past the margin's outer edge, where a map draws the plain world: the fade
    also reaches 0 there. A pixel the region has is not changed. `blendHeights`
    in terrainBlend.ts is the same rule."""
    middle = slice(pad, pad + dem.TILE)
    mine, under = own[middle, middle], world[middle, middle]
    out = np.where(np.isnan(mine), under, mine)
    valid = ~np.isnan(own)
    if not pad or not valid.any():
        return out
    squared, index = nearest(valid, pad)
    found = np.isfinite(squared)
    distance = np.sqrt(np.where(found, squared, 0.0))
    length = np.broadcast_to(pad if reach is None else reach, mine.shape)
    if outside is not None and outside.any():
        # 0 in the outermost pixel of the margin, so the step there is none.
        edge = np.sqrt(nearest(outside, pad)[0])
        length = np.minimum(length, distance + np.maximum(edge - 1, 0))
    near = np.clip(1 - distance / np.maximum(length, 1e-9), 0, 1)

    differs = own.astype(np.float64) - world
    missing = np.pad(~valid, 1)
    # A pixel of the region's with one it lacks beside it.
    beside = missing[:-2, 1:-1] | missing[2:, 1:-1]
    beside |= missing[1:-1, :-2] | missing[1:-1, 2:]
    broad, held = edge_average(
        differs, valid & beside & ~np.isnan(differs), pad, distance
    )
    offset = differs.ravel()[index]
    share = np.clip((distance - 1) / NEAR_PIXELS, 0, 1)
    offset = np.where(held, offset + (broad - offset) * share, offset)
    eased = under + offset * near * near * (3 - 2 * near)
    fill = found & np.isnan(mine) & ~np.isnan(eased)
    return np.where(fill, eased, out).astype(np.float32)


def outside_claim(
    ranges: Sequence[Range], z: int, x: int, y: int, pad: int
) -> np.ndarray:
    """Which pixels of tile (z, x, y) and `pad` round it lie, by their centres,
    on no ground of the claim's z15 ranges."""
    size = dem.TILE + 2 * pad
    # Pixel centres in z15 tile units.
    at = (np.arange(size) - pad + 0.5) / dem.TILE * 2.0 ** (CLAIM_ZOOM - z)
    u, v = x * 2.0 ** (CLAIM_ZOOM - z) + at, y * 2.0 ** (CLAIM_ZOOM - z) + at
    inside = np.zeros((size, size), bool)
    for x0, y0, x1, y1 in ranges:
        inside |= ((v >= y0) & (v < y1 + 1))[:, None] & ((u >= x0) & (u < x1 + 1))
    return ~inside


def blended_tile(
    get_own: Callable[[int, int, int], Optional[np.ndarray]],
    grid: Optional[np.ndarray],
    get: Callable[[int, int, int], Optional[np.ndarray]],
    top: int,
    ranges: Optional[Sequence[Range]],
    z: int,
    x: int,
    y: int,
) -> np.ndarray:
    """The heights of tile (z, x, y), `grid` the region's (None for no tile),
    blended with the world's: the region's tiles round it are read, so the fade
    is the same across a tile's edge."""
    reach = BLEND_METRES / dem.pixel_size_m(y * dem.TILE, dem.TILE, z)
    pad = min(dem.TILE, math.ceil(reach.max()))
    round_it = {
        (dx, dy): grid if not dx and not dy else get_own(z, x + dx, y + dy)
        for dy in (-1, 0, 1)
        for dx in (-1, 0, 1)
    }
    if all(tile is None for tile in round_it.values()):
        return world_window(get, top, z, x, y)
    size = dem.TILE + 2 * pad
    mosaic = np.full((3 * dem.TILE, 3 * dem.TILE), np.nan, np.float32)
    for (dx, dy), tile in round_it.items():
        if tile is not None:
            r, c = (dy + 1) * dem.TILE, (dx + 1) * dem.TILE
            mosaic[r : r + dem.TILE, c : c + dem.TILE] = tile
    first = dem.TILE - pad
    own = mosaic[first : first + size, first : first + size]
    outside = None if ranges is None else outside_claim(ranges, z, x, y, pad)
    return blend(
        own,
        world_window(get, top, z, x, y, ring=pad),
        pad,
        np.minimum(reach, pad)[:, None],
        outside,
    )


# ── The world under a tile ───────────────────────────────────────────────────


def world_window(
    get: Callable[[int, int, int], Optional[np.ndarray]],
    top: int,
    z: int,
    x: int,
    y: int,
    ring: int = 0,
) -> np.ndarray:
    """The world's heights at the pixels of tile (z, x, y) and `ring` pixels
    all round it, NaN where it has none: the world's tile at `z` where it has
    one, else its tiles at `top` read at the pixel centres through a cubic
    B-spline. Heights joined by straight lines shade as a grid of facets, because
    the shading is their slope; the spline's slope has no step. Within a pixel of
    ground the world lacks, where the spline has no value, it is bilinear. `get`
    is a world tile's heights at (zoom, x, y), or None."""
    wz = min(z, top)
    scale = 2 ** (z - wz)
    size = 2**wz * dem.TILE
    n = dem.TILE + 2 * ring

    def axis(first: int):
        """The world pixels each pixel lies between and how far past the first,
        and the world tiles a read of them touches."""
        at = np.clip((first - ring + np.arange(n) + 0.5) / scale - 0.5, 0, size - 1)
        low = np.floor(at).astype(np.int64)
        frac = at - low
        # The spline reads a pixel further each way, and only between pixels.
        reach = 1 if scale > 1 else 0
        t0 = max(low.min() - reach, 0) // dem.TILE
        t1 = min(np.ceil(at).astype(np.int64).max() + reach, size - 1) // dem.TILE
        return low, frac, t0, t1

    low_x, fx, tx0, tx1 = axis(x * dem.TILE)
    low_y, fy, ty0, ty1 = axis(y * dem.TILE)
    mosaic = np.full(
        ((ty1 - ty0 + 1) * dem.TILE, (tx1 - tx0 + 1) * dem.TILE), np.nan, np.float32
    )
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            tile = get(wz, int(tx), int(ty))
            if tile is not None:
                r, c = (ty - ty0) * dem.TILE, (tx - tx0) * dem.TILE
                mosaic[r : r + dem.TILE, c : c + dem.TILE] = tile

    def read(offsets: Sequence[int], weights) -> np.ndarray:
        """The mosaic summed over the pixels `offsets` from each one's `low`, by
        `weights(fraction)`, along the rows and then the columns."""

        def pick(low, first, o):
            return np.clip(low + o, 0, size - 1) - first * dem.TILE

        rows = sum(
            w[:, None] * mosaic[pick(low_y, ty0, o)].astype(np.float64)
            for o, w in zip(offsets, weights(fy))
        )
        return sum(
            w[None, :] * rows[:, pick(low_x, tx0, o)]
            for o, w in zip(offsets, weights(fx))
        )

    if scale == 1:
        return read((0,), lambda f: (np.ones_like(f),)).astype(np.float32)
    out = read(
        (-1, 0, 1, 2),
        lambda f: (
            (1 - f) ** 3 / 6,
            (3 * f**3 - 6 * f**2 + 4) / 6,
            (-3 * f**3 + 3 * f**2 + 3 * f + 1) / 6,
            f**3 / 6,
        ),
    )
    if np.isnan(out).any():
        out = np.where(np.isnan(out), read((0, 1), lambda f: (1 - f, f)), out)
    return out.astype(np.float32)


def fill_tile(
    kind: str,
    own: Optional[bytes],
    get: Callable[[int, int, int], Optional[np.ndarray]],
    top: int,
    z: int,
    x: int,
    y: int,
    get_own: Callable[[int, int, int], Optional[np.ndarray]] = lambda *_: None,
    ranges: Optional[Sequence[Range]] = None,
) -> Optional[bytes]:
    """The PNG of tile (z, x, y) once filled, or None where neither the region
    nor the world has a value. `own` is the region's tile: it is returned as it
    is when it has no pixel to fill, and when the world adds nothing. `get_own`
    reads the region's tiles round it and `ranges` is the claim (`blend`)."""
    grid = (
        dem.decode_terrarium(np.asarray(Image.open(io.BytesIO(own)).convert("RGB")))
        if own is not None
        else None
    )
    if grid is not None and not np.isnan(grid).any():
        return own
    if kind == "heights":
        under = blended_tile(get_own, grid, get, top, ranges, z, x, y)
    else:
        under = dem.horn_slope(
            world_window(get, top, z, x, y, ring=1),
            dem.pixel_size_m(y * dem.TILE, dem.TILE, z),
        )
    filled = under if grid is None else np.where(np.isnan(grid), under, grid)
    valid = ~np.isnan(filled)
    if not valid.any():
        return None
    if grid is not None and np.array_equal(filled, grid, equal_nan=True):
        return own
    layer = layer_at(kind, z)
    rgb = dem.encode_terrarium(filled, valid, layer.rounding)
    # Level 6, as the slope archive's (`dem.SLOPE`): 9 takes ~15 times as long
    # over the millions of tiles of a margin, for about a tenth fewer bytes.
    return dem.png_bytes(rgb, min(layer.png_level, 6))


# ── The archive ──────────────────────────────────────────────────────────────

_ctx: dict = {}


def _open(
    region_path: str,
    world_path: str,
    kind: str,
    cache: Optional[Path],
    ranges: Sequence[Range],
) -> None:
    own = sharpen.open_archive(region_path)
    world = open_world(world_path, cache)
    _ctx.update(
        own=own,
        get_own=tile_cache(own),
        get=tile_cache(world),
        kind=kind,
        top=detail_zoom(world),
        ranges=ranges,
    )


def _row(job: Tuple[int, int, int, int]) -> List[Tuple[int, int, int, bytes]]:
    z, y, x0, x1 = job
    rows = []
    for x in range(x0, x1 + 1):
        png = fill_tile(
            _ctx["kind"],
            _ctx["own"].get(z, x, y),
            _ctx["get"],
            _ctx["top"],
            z,
            x,
            y,
            _ctx["get_own"],
            _ctx["ranges"],
        )
        if png is not None:
            rows.append((z, x, y, png))
    return rows


def _jobs(ranges: Sequence[Range], zmin: int, zmax: int) -> Iterator[tuple]:
    """One row of tiles a job, (z, y, first x, last x), each tile of the claim
    in exactly one."""
    for z in range(zmin, zmax + 1):
        spans: Dict[int, List[Tuple[int, int]]] = {}
        for x0, y0, x1, y1 in ranges_at(ranges, z):
            for y in range(y0, y1 + 1):
                spans.setdefault(y, []).append((x0, x1))
        for y in sorted(spans):
            first, last = None, None
            for x0, x1 in sorted(spans[y]):
                if last is not None and x0 <= last + 1:
                    last = max(last, x1)
                    continue
                if first is not None:
                    yield z, y, first, last
                first, last = x0, x1
            yield z, y, first, last


def in_claim(spans: Dict[int, List[Range]], z: int, x: int, y: int) -> bool:
    """Whether tile (z, x, y) meets the claim, given its `ranges_at` per zoom."""
    return any(x0 <= x <= x1 and y0 <= y <= y1 for x0, y0, x1, y1 in spans[z])


def declared_tops(world_region: dict) -> List[int]:
    """The zooms the clients cut a claim at: the world's heights are read at
    `sampleZoom`, and its hillshade and slope tiers (`terrainTileSource`) at
    their `maxzoom`."""
    terrain = world_region["terrain"]
    return [terrain["heights"]["sampleZoom"]] + [
        terrain[k]["maxzoom"] for k in ("hillshade", "slope") if terrain.get(k)
    ]


def fill_archive(
    kind: str,
    source: str,
    world: str,
    out: Path,
    borders: Sequence,
    coverage: Sequence[float],
    jobs: int = 1,
    declared: Optional[Sequence[int]] = None,
    cache: Optional[Path] = None,
) -> int:
    """`source` filled from `world`, written whole at `out`. Every tile of the
    claim is filled, and every other tile of `source` is copied as it is.
    `source` and `world` are local paths or `s3://` keys, as `sharpen.open_archive`
    reads them. `declared` is the zoom(s) the clients cut the claim at
    (`declared_tops`): the fill exits unless the world's archive stops at it.
    Returns the tile count."""
    own = sharpen.open_archive(source)
    dem.refuse_filled(own, "a margin fill")
    header, meta = own.header(), own.metadata()
    zmin, zmax = header["min_zoom"], header["max_zoom"]
    world_reader = open_world(world, cache)
    top = world_reader.header()["max_zoom"]
    if declared is not None and any(t != top for t in declared):
        sys.exit(
            f"the world's archive stops at z{top} and the declaration says "
            f"{sorted(set(declared))}: the clients cut the claim at the declared zoom, "
            "so a fill cut at another leaves ground blank or drawn twice"
        )
    ranges = claim_ranges(borders, coverage, top)
    if not ranges:
        sys.exit("the region's borders and the archive's coverage share no ground")
    spans = {z: ranges_at(ranges, z) for z in range(zmin, zmax + 1)}
    west, north = dem.tile_lonlat(
        min(r[0] for r in ranges), min(r[1] for r in ranges), CLAIM_ZOOM
    )
    east, south = dem.tile_lonlat(
        max(r[2] for r in ranges) + 1, max(r[3] for r in ranges) + 1, CLAIM_ZOOM
    )
    # The archive's own bounds stay inside: a tile of its own past the claim is kept.
    own_bounds = [float(v) for v in meta.get("bounds", "").split(",") if v]
    if len(own_bounds) == 4:
        west, south = min(west, own_bounds[0]), min(south, own_bounds[1])
        east, north = max(east, own_bounds[2]), max(north, own_bounds[3])
    meta = {
        **meta,
        "bounds": f"{west},{south},{east},{north}",
        "center": f"{(west + east) / 2},{(south + north) / 2},{zmin}",
        dem.MARGIN_KEY: f"the world's heights to whole tiles of zoom {top}",
    }
    count = 0

    def rows() -> Iterator[Tuple[int, int, int, bytes]]:
        nonlocal count
        work = (source, world, kind, cache, ranges)
        if jobs <= 1:
            _open(*work)
            for job in _jobs(ranges, zmin, zmax):
                for row in _row(job):
                    count += 1
                    yield row
        else:
            # A bounded window of rows in flight, so a slow writer holds back
            # the readers instead of buffering the whole archive.
            # ponytail: a killed worker raises BrokenProcessPool here and stops
            # the run; resuming is a rerun, not a checkpoint.
            with ProcessPoolExecutor(jobs, initializer=_open, initargs=work) as pool:
                pending: deque = deque()
                for job in _jobs(ranges, zmin, zmax):
                    pending.append(pool.submit(_row, job))
                    while len(pending) >= jobs * AHEAD:
                        for row in pending.popleft().result():
                            count += 1
                            yield row
                while pending:
                    for row in pending.popleft().result():
                        count += 1
                        yield row
        # The region's own tiles past the claim, as they are: none is dropped
        # for lying outside the ranges the borders and the coverage give.
        for (z, x, y), data in all_tiles(own.get_bytes):
            if not in_claim(spans, z, x, y):
                count += 1
                yield z, x, y, data

    out.parent.mkdir(parents=True, exist_ok=True)
    sharpen.write_pmtiles(rows(), out, meta)
    return count


# ── The contour strip ────────────────────────────────────────────────────────


class StripHeights:
    """The heights the margin's contours are cut from, as `dem.write_mosaic`
    reads them: at the heights archive's deepest zoom, over the contour claim,
    where the as-built archive has no height (and `OVERLAP_PX` into where it
    has), the filled archive's height, or the world's past the filled claim.
    Nothing at 0 m or below, which is mostly the sea floor."""

    def __init__(self, built, filled, get_world, top: int, ranges, zmax: int):
        # Three rows of a block's mosaic (34 tiles wide) and their neighbours.
        self.get_built = tile_cache(built, 256)
        self.filled, self.get_world, self.top = filled, get_world, top
        self.zmax = zmax
        self.spans = {zmax: ranges_at(ranges, zmax)}

    def get(self, z: int, x: int, y: int) -> Optional[bytes]:
        if z != self.zmax or not in_claim(self.spans, z, x, y):
            return None
        t, m = dem.TILE, OVERLAP_PX
        missing = np.ones((3 * t, 3 * t), bool)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                tile = self.get_built(z, x + dx, y + dy)
                if tile is not None:
                    r, c = (dy + 1) * t, (dx + 1) * t
                    missing[r : r + t, c : c + t] = np.isnan(tile)
        near = missing[t - m : 2 * t + m, t - m : 2 * t + m]
        for axis in (0, 1):
            near = np.logical_or.reduce(
                [np.roll(near, s, axis) for s in range(-m, m + 1)]
            )
        keep = near[m:-m, m:-m]
        if not keep.any():
            return None
        grid = world_window(self.get_world, self.top, z, x, y)
        for tile in (dem.height_tile(self.filled, z, x, y), self.get_built(z, x, y)):
            if tile is not None:
                grid = np.where(np.isnan(tile), grid, tile)
        grid = np.where(keep & (grid > 0), grid, np.nan)
        valid = ~np.isnan(grid)
        if not valid.any():
            return None
        return dem.png_bytes(
            dem.encode_terrarium(grid, valid, rounding_for(z).rounding), 1
        )


def _varint(value: int) -> bytes:
    out = bytearray()
    while value > 0x7F:
        out.append(value & 0x7F | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def _read_varint(data: bytes, at: int) -> Tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            return value, at


def _fields(data: bytes) -> Iterator[Tuple[int, object]]:
    """(field number, value) of a protobuf message: an int for a varint, else
    the field's bytes. A vector tile has no fixed-width field outside a value."""
    at = 0
    while at < len(data):
        key, at = _read_varint(data, at)
        if key & 7 == 0:
            value, at = _read_varint(data, at)
        else:
            size, at = (
                _read_varint(data, at)
                if key & 7 == 2
                else (8 if key & 7 == 1 else 4, at)
            )
            value, at = data[at : at + size], at + size
        yield key >> 3, value


def _field(number: int, value) -> bytes:
    if isinstance(value, int):
        return _varint(number << 3) + _varint(value)
    return _varint(number << 3 | 2) + _varint(len(value)) + value


def merge_tiles(region: bytes, strip: bytes) -> bytes:
    """Two vector tiles of the one `contours` layer as one: the region's bytes
    as they are, with the strip's features appended to its layer and their
    `elev` re-pointed at values appended after the region's. (Two layers of one
    name are not a valid tile, so joining the bytes would not do.)"""

    def layer(tile: bytes):
        ((number, data),) = list(_fields(tile))
        parts = list(_fields(data))
        if number != 3 or (1, dem.CONTOUR_LAYER.encode()) not in parts:
            raise ValueError("not a tile of the contours layer alone")
        keys = [v for n, v in parts if n == 3]
        values = [v for n, v in parts if n == 4]
        return data, parts, keys, values, dict(parts).get(5, 4096)

    data, _, keys, values, extent = layer(region)
    _, parts, their_keys, their_values, their_extent = layer(strip)
    if keys != [b"elev"] or their_keys != [b"elev"] or extent != their_extent:
        raise ValueError("the two tiles' contours layers differ in keys or extent")
    for n, feature in parts:
        if n != 2:
            continue
        out = b""
        for number, value in _fields(feature):
            if number == 2:  # tags: key and value indexes, in turn
                at, tags = 0, []
                while at < len(value):
                    tag, at = _read_varint(value, at)
                    tags.append(tag)
                tags[1::2] = [len(values) + v for v in tags[1::2]]
                value = b"".join(map(_varint, tags))
            elif number == 1:  # an id would repeat one of the region's
                continue
            out += _field(number, value)
        data += _field(2, out)
    for value in their_values:
        data += _field(4, value)
    return _field(3, data)


def merge_contours(region, strip_path: Path, out: Path, note: str) -> int:
    """The region's contour archive with the strip's tiles merged into it, in
    tile order, written whole. Returns the tile count."""
    from pmtiles.tile import zxy_to_tileid
    from pmtiles.writer import Writer

    strip = sharpen.open_archive(str(strip_path))
    added = {zxy_to_tileid(*zxy): data for zxy, data in all_tiles(strip.get_bytes)}
    theirs = ((zxy_to_tileid(*zxy), data) for zxy, data in all_tiles(region.get_bytes))

    def rows():
        for tile_id, group in itertools.groupby(
            heapq.merge(
                ((i, 0, d) for i, d in theirs),
                ((i, 1, added[i]) for i in sorted(added)),
            ),
            key=lambda r: r[0],
        ):
            tiles = [r[2] for r in group]
            if len(tiles) == 1:
                yield tile_id, tiles[0]
            else:
                a, b = (gzip.decompress(t) for t in tiles)
                yield tile_id, gzip.compress(merge_tiles(a, b), mtime=0)

    header, meta = region.header(), {**region.metadata(), dem.MARGIN_KEY: note}
    other = strip.header()
    for end, pick in (("min", min), ("max", max)):
        for axis in ("lon", "lat"):
            key = f"{end}_{axis}_e7"
            header[key] = pick(header[key], other[key])
    count = 0
    out.parent.mkdir(parents=True, exist_ok=True)
    with written_whole(out) as part, open(part, "wb") as f:
        writer = Writer(f)
        for tile_id, data in rows():
            writer.write_tile(tile_id, data)
            count += 1
        writer.finalize(header, meta)
    return count


def fill_contours(
    source: str,
    built: str,
    filled: str,
    world: str,
    out: Path,
    borders: Sequence,
    coverage: Sequence[float],
    spec: dict,
    top: int,
    cache: Optional[Path] = None,
) -> int:
    """The region's contour archive `source` with the margin's strip added, at
    `out`. The strip's lines are cut from the heights archive `filled` where
    `built`, the archive it was filled from, has no height, over every tile of
    the contour claim: whole tiles of zoom `top`, the world contours' deepest.
    The region's own lines are not touched. Returns the tile count."""
    own = sharpen.open_archive(source)
    dem.refuse_filled(own, "a margin fill")
    built_reader, filled_reader = map(sharpen.open_archive, (built, filled))
    dem.refuse_filled(built_reader, "a contour strip's mask")
    header = built_reader.header()
    zmax = header["max_zoom"]
    world_reader = open_world(world, cache)
    world_top = detail_zoom(world_reader)
    ranges = claim_ranges(borders, coverage, top)
    if not ranges:
        sys.exit("the region's borders and the contours' coverage share no ground")
    strip = StripHeights(
        built_reader, filled_reader, tile_cache(world_reader), world_top, ranges, zmax
    )
    bzoom = dem.block_zoom(zmax)
    down = CLAIM_ZOOM - bzoom
    blocks = sorted(
        {
            (bx, by)
            for x0, y0, x1, y1 in ranges
            for bx in range(x0 >> down, (x1 >> down) + 1)
            for by in range(y0 >> down, (y1 >> down) + 1)
        }
    )
    # Block files are kept, as `contours_archive` keeps them: a changed input
    # needs a fresh directory.
    work = out.parent / f"{out.stem}.strip-work"
    work.mkdir(parents=True, exist_ok=True)
    cell = dem.archive_smoothing(header, zmax) * 2 * dem.HALF_WORLD_M
    attribution = built_reader.metadata()["attribution"]
    # ponytail: one block at a time (topo/README.md has the time); run the
    # blocks in processes if a region's run is too long.
    dem.contour_blocks(
        strip, blocks, bzoom, zmax, cell / (2**zmax * dem.TILE), attribution, work, spec
    )
    lines = work / "strip.pmtiles"
    dem.pack_contours(work, lines, dem.derived_credit("Contours", attribution))
    return merge_contours(
        own,
        lines,
        out,
        f"contours of the world's heights to whole tiles of zoom {top}",
    )


def local_name(source: str) -> str:
    """The file name an archive is written under: its last path segment."""
    return source.rstrip("/").rsplit("/", 1)[-1]


def fill_region(
    region_id: str,
    world: str,
    out: Path,
    given: Dict[str, str],
    jobs: int,
    cache: Optional[Path] = None,
) -> None:
    """The archives of `given` ({kind: source}) of one region, filled and
    written to `out`. The region must declare each archive filled (`margin`
    in shared/src/regions.ts) and the world must declare heights. Slope is
    filled only where the world declares slope, and contours need the as-built
    heights given beside them."""
    try:
        region = regions.region(region_id)
    except KeyError:
        sys.exit(
            f"no region {region_id!r} in regions.json (a simulated one needs SIM_REGIONS=1)"
        )
    world_region = regions.world()
    if not world_region["terrain"].get("heights"):
        sys.exit("the world declares no heights, so there is nothing to fill from")
    if "slope" in given and not world_region["terrain"].get("slope"):
        sys.exit("the world declares no slope, so no slope is filled")
    if "contours" in given:
        if "heights" not in given:
            sys.exit("contours are filled beside heights: give --heights too")
        if not world_region["terrain"].get("contours"):
            sys.exit("the world declares no contours, so there is no gap to fill")
        # Asked now: the strip is packed hours in, after every heights tile.
        dem.need_pmtiles("--contours")
    # `main` names contours last: they read the filled heights.
    for kind, source in given.items():
        archive = region["terrain"].get(kind)
        if not archive:
            sys.exit(f"{region_id} declares no {kind} archive")
        if not archive.get("margin"):
            sys.exit(
                f"{region_id}'s {kind} archive is not declared filled: set `margin: true` "
                "on it in shared/src/regions.ts and run `npm run topo-regions` there, "
                "so the clients read the claim as filled in the same change"
            )
        target = out / local_name(source)
        if (
            not source.startswith("s3://")
            and target.resolve() == Path(source).resolve()
        ):
            sys.exit(f"--out would write over {source}: name another directory")
        if kind == "contours":
            count = fill_contours(
                source,
                given["heights"],
                str(out / local_name(given["heights"])),
                world,
                target,
                region["borders"],
                archive["coverage"],
                region["contourSpec"],
                world_region["terrain"]["contours"]["maxzoom"],
                cache,
            )
        else:
            count = fill_archive(
                kind,
                source,
                world,
                target,
                region["borders"],
                archive["coverage"],
                jobs,
                declared_tops(world_region),
                cache,
            )
        print(
            f"{region_id} {kind}: {count} tiles, {target.stat().st_size} bytes",
            file=sys.stderr,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--region", help="an id in regions.json")
    parser.add_argument(
        "--all",
        action="store_true",
        help="every region that declares its archives filled, read from --in",
    )
    parser.add_argument("--world", required=True)
    parser.add_argument("--out", required=True, type=Path, help="a directory")
    parser.add_argument(
        "--in", dest="source", help="a directory of the as-built archives (--all)"
    )
    parser.add_argument("--heights")
    parser.add_argument("--slope")
    parser.add_argument("--contours")
    parser.add_argument(
        "--cache", type=Path, help="world tiles read from a URL (default: in --out)"
    )
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    cache = args.cache or args.out / "world-tiles"
    if bool(args.region) == args.all:
        sys.exit("name --region ID, or --all")
    if args.all:
        if not args.source:
            sys.exit("--all reads each region's archives from --in DIR")
        every = [
            r for r in regions.REGIONS if r["terrain"].get("heights", {}).get("margin")
        ]
        if not every:
            sys.exit("no region declares its archives filled")
        for region in every:
            world_slope = regions.world()["terrain"].get("slope")
            given = {
                k: f"{args.source.rstrip('/')}/{local_name(region['terrain'][k]['archivePath'])}"
                for k in (*KINDS, "contours")
                if region["terrain"].get(k, {}).get("margin")
                and (k != "slope" or world_slope)
            }
            fill_region(region["id"], args.world, args.out, given, args.jobs, cache)
        return
    given = {k: getattr(args, k) for k in (*KINDS, "contours") if getattr(args, k)}
    if not given:
        sys.exit("name --heights, --slope or --contours")
    fill_region(args.region, args.world, args.out, given, args.jobs, cache)


if __name__ == "__main__":
    main()
