#!/usr/bin/env python3
"""
margin_fill.py
--------------
Fills a region's heights and slope archives past the region's own data with the
world's heights, out to whole tiles of the world's deepest zoom, so a map that
draws the world under a region meets no blank ground where the region's data
ends. docs/decisions/0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md

    margin_fill.py --region ID --world WORLD.pmtiles --out DIR
                   [--heights HEIGHTS.pmtiles] [--slope SLOPE.pmtiles] [--jobs N]

`--region` is an id in regions.json (a simulated region needs SIM_REGIONS=1).
`--world` is the world's heights archive: its deepest zoom is the zoom whose
tiles the fill is cut to (`regionClaim` in shared/src/terrainTiers.ts, held
equal by tests/test_margin_fill.py `TestClaim`). Each archive is read as it was
built and written to DIR under its own file name, whole or not at all. Run it
again when a world archive arrives, for every region that has none filled: the
same command fills NSW's.

Every tile of the claim, at every zoom the archive has, is written. A pixel the
region has no height for is the world's height there, bilinear from the world's
tile at that zoom or, below its deepest, from the tile at its deepest (a
smooth surface, not new detail). A tile with no such pixel is copied byte for
byte, so the region's own pixels never change (`TestFillTile`). The slope
archive is filled the way a sharpened area's is (`sharpen.block_grids`): the
region's own slope stands, and only the pixels it has none for read Horn's
slope over the world's heights, so the two surfaces meeting is not read as a
cliff. A slope is therefore never cut from a filled heights archive
(`build_nsw_dem.refuse_filled`).

The archive says it is filled (metadata `margin`) and credits the world's
heights beside the region's, which is what an area export prints
(`area_export.credit_line`).
"""

import argparse
import io
import sys
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image

import build_nsw_dem as dem
import regions
import sharpen
from build_region_dem import rounding_for

# Heights and slope, as `regions.json` names the archives and as clients read them.
KINDS = ("heights", "slope")
# The z15 tile ranges a claim is written in (`CLAIM_ZOOM` in terrainTiers.ts).
CLAIM_ZOOM = 15

Range = Tuple[int, int, int, int]
# Rows of tiles a worker is given ahead of the writer, for each worker.
AHEAD = 4


def claim_ranges(borders: Sequence, coverage: Sequence[float], top: int) -> List[Range]:
    """Each border ring's box, cut to `coverage` and grown to whole tiles of
    zoom `top` (never finer than z15), as inclusive z15 tile ranges. The same
    as `regionClaim` in shared/src/terrainTiers.ts, which
    `shared/src/__fixtures__/margin-claims.json` holds equal."""
    grown = min(top, CLAIM_ZOOM)
    d = CLAIM_ZOOM - grown
    cw, cs, ce, cn = coverage
    ranges: List[Range] = []
    for ring in borders:
        lons = [p[0] for p in ring]
        lats = [p[1] for p in ring]
        west, east = max(min(lons), cw), min(max(lons), ce)
        south, north = max(min(lats), cs), min(max(lats), cn)
        if west > east or south > north:
            continue
        x0, y0 = dem.lonlat_to_tile(west, north, grown)
        x1, y1 = dem.lonlat_to_tile(east, south, grown)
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
    one, else its tile at `top` read bilinearly at the pixel centres. `get` is
    a world tile's heights at (zoom, x, y), or None."""
    wz = min(z, top)
    scale = 2 ** (z - wz)
    size = 2**wz * dem.TILE
    n = dem.TILE + 2 * ring

    def axis(first: int):
        at = np.clip((first - ring + np.arange(n) + 0.5) / scale - 0.5, 0, size - 1)
        low = np.floor(at).astype(np.int64)
        frac = at - low
        return low, np.where(frac > 0, np.minimum(low + 1, size - 1), low), frac

    cols0, cols1, fx = axis(x * dem.TILE)
    rows0, rows1, fy = axis(y * dem.TILE)
    tx0, tx1 = cols0.min() // dem.TILE, cols1.max() // dem.TILE
    ty0, ty1 = rows0.min() // dem.TILE, rows1.max() // dem.TILE
    mosaic = np.full(
        ((ty1 - ty0 + 1) * dem.TILE, (tx1 - tx0 + 1) * dem.TILE), np.nan, np.float32
    )
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            tile = get(wz, int(tx), int(ty))
            if tile is not None:
                r, c = (ty - ty0) * dem.TILE, (tx - tx0) * dem.TILE
                mosaic[r : r + dem.TILE, c : c + dem.TILE] = tile
    ox, oy = tx0 * dem.TILE, ty0 * dem.TILE

    def at(rows, cols):
        return mosaic[np.ix_(rows - oy, cols - ox)].astype(np.float64)

    wx, wy = fx[None, :], fy[:, None]
    # NaN where any pixel it is read from has none: a neighbour is only
    # read where the pixel falls between two (`axis`).
    out = (
        (1 - wy) * (1 - wx) * at(rows0, cols0)
        + (1 - wy) * wx * at(rows0, cols1)
        + wy * (1 - wx) * at(rows1, cols0)
        + wy * wx * at(rows1, cols1)
    )
    return out.astype(np.float32)


def fill_tile(
    kind: str,
    own: Optional[bytes],
    get: Callable[[int, int, int], Optional[np.ndarray]],
    top: int,
    z: int,
    x: int,
    y: int,
) -> Optional[bytes]:
    """The PNG of tile (z, x, y) once filled, or None where neither the region
    nor the world has a value. `own` is the region's tile: it is returned as it
    is when it has no pixel to fill, and when the world adds nothing."""
    grid = (
        dem.decode_terrarium(np.asarray(Image.open(io.BytesIO(own)).convert("RGB")))
        if own is not None
        else None
    )
    if grid is not None and not np.isnan(grid).any():
        return own
    if kind == "heights":
        under = world_window(get, top, z, x, y)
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
    return dem.png_bytes(rgb, layer.png_level)


# ── The archive ──────────────────────────────────────────────────────────────

_ctx: dict = {}


def _open(region_path: str, world_path: str, kind: str, top: int) -> None:
    world = sharpen.open_archive(world_path)
    cache: dict = {}

    def get(z: int, x: int, y: int):
        key = (z, x, y)
        if key not in cache:
            if len(cache) >= 64:
                cache.pop(next(iter(cache)))
            cache[key] = dem.height_tile(world, z, x, y)
        return cache[key]

    _ctx.update(own=sharpen.open_archive(region_path), get=get, kind=kind, top=top)


def _row(job: Tuple[int, int, int, int]) -> List[Tuple[int, int, int, bytes]]:
    z, y, x0, x1 = job
    rows = []
    for x in range(x0, x1 + 1):
        png = fill_tile(
            _ctx["kind"], _ctx["own"].get(z, x, y), _ctx["get"], _ctx["top"], z, x, y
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


def fill_archive(
    kind: str,
    source: Path,
    world: Path,
    out: Path,
    borders: Sequence,
    coverage: Sequence[float],
    jobs: int = 1,
) -> int:
    """`source` filled from `world`, written whole at `out`. Returns the tile
    count."""
    own = sharpen.open_archive(str(source))
    header, meta = own.header(), own.metadata()
    zmin, zmax = header["min_zoom"], header["max_zoom"]
    world_reader = sharpen.open_archive(str(world))
    top = world_reader.header()["max_zoom"]
    ranges = claim_ranges(borders, coverage, top)
    if not ranges:
        sys.exit("the region's borders and the archive's coverage share no ground")
    world_meta = world_reader.metadata()
    if not world_meta.get("attribution"):
        sys.exit("the world's archive carries no attribution to credit")
    attribution = meta.get("attribution", "")
    if world_meta["attribution"] not in attribution:
        attribution = f"{attribution} {world_meta['attribution']}".strip()
    west, north = dem.tile_lonlat(
        min(r[0] for r in ranges), min(r[1] for r in ranges), CLAIM_ZOOM
    )
    east, south = dem.tile_lonlat(
        max(r[2] for r in ranges) + 1, max(r[3] for r in ranges) + 1, CLAIM_ZOOM
    )
    meta = {
        **meta,
        "bounds": f"{west},{south},{east},{north}",
        "center": f"{(west + east) / 2},{(south + north) / 2},{zmin}",
        "attribution": attribution,
        dem.MARGIN_KEY: f"the world's heights to whole tiles of zoom {top}",
    }
    count = 0

    def rows() -> Iterator[Tuple[int, int, int, bytes]]:
        nonlocal count
        work = (str(source), str(world), kind, top)
        if jobs <= 1:
            _open(*work)
            for job in _jobs(ranges, zmin, zmax):
                for row in _row(job):
                    count += 1
                    yield row
            return
        # A bounded window of rows in flight, so a slow writer holds back the
        # readers instead of buffering the whole archive.
        # ponytail: a killed worker raises BrokenProcessPool here and stops the
        # run; resuming is a rerun, not a checkpoint.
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

    out.parent.mkdir(parents=True, exist_ok=True)
    sharpen.write_pmtiles(rows(), out, meta)
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--region", required=True, help="an id in regions.json")
    parser.add_argument("--world", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path, help="a directory")
    parser.add_argument("--heights", type=Path)
    parser.add_argument("--slope", type=Path)
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    given = {k: getattr(args, k) for k in KINDS if getattr(args, k)}
    if not given:
        sys.exit("name --heights, --slope or both")
    try:
        region = regions.region(args.region)
    except KeyError:
        sys.exit(
            f"no region {args.region!r} in regions.json (a simulated one needs SIM_REGIONS=1)"
        )
    for kind, source in given.items():
        archive = region["terrain"].get(kind)
        if not archive:
            sys.exit(f"{args.region} declares no {kind} archive")
        target = args.out / source.name
        if target.resolve() == source.resolve():
            sys.exit(f"--out would write over {source}: name another directory")
        count = fill_archive(
            kind,
            source,
            args.world,
            target,
            region["borders"],
            archive["coverage"],
            args.jobs,
        )
        print(f"{kind}: {count} tiles, {target.stat().st_size} bytes", file=sys.stderr)


if __name__ == "__main__":
    main()
