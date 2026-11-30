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
    margin_fill.py --all --world WORLD.pmtiles --in DIR --out DIR [--jobs N]

`--region` is an id in regions.json (a simulated region needs SIM_REGIONS=1).
`--all` fills every region that declares its archives filled, reading each
from DIR under its archive's file name. Every archive is a local path or an
`s3://bucket/key`. `--world` is the world's heights archive: its deepest zoom is
the zoom whose tiles the fill is cut to (`regionClaim` in
shared/src/terrainTiers.ts, held equal by tests/test_margin_fill.py
`TestClaim`), and it must be the one the world declares, which the clients cut
the claim at: the fill exits otherwise. Each archive is read as it was built and
written to DIR under its own file name, whole or not at all. A region must
declare an archive filled (`margin` in shared/src/regions.ts) before it is
written, and an archive that is already filled is refused: keep the archives as
built, and fill from them again when a world archive arrives or changes.

Every tile of the claim, at every zoom the archive has, is written. A pixel the
region has no height for is the world's height there, bilinear from the world's
tile at that zoom or, below its deepest, from the tile at its deepest (a
smooth surface, not new detail). A tile with no such pixel is copied byte for
byte, so the region's own pixels never change (`TestFillTile`), and so is every
tile of the archive outside the claim. The slope archive is filled the way a
sharpened area's is (`sharpen.block_grids`): the region's own slope stands, and
only the pixels it has none for read Horn's slope over the world's heights, so
the two surfaces meeting is not read as a cliff. A slope is therefore never cut
from a filled heights archive (`build_nsw_dem.refuse_filled`).

The archive says it is filled (metadata `margin`). Its attribution stays the
region's: an area export of its heights, slope or hillshade names the world's
heights beside it whatever the box, for a filled pixel can lie inside the
borders (`area_export.margin_credit`).
"""

import argparse
import io
import math
import sys
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image
from pmtiles.reader import all_tiles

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
    world_reader = sharpen.open_archive(world)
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
        work = (source, world, kind, top)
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


def local_name(source: str) -> str:
    """The file name an archive is written under: its last path segment."""
    return source.rstrip("/").rsplit("/", 1)[-1]


def fill_region(
    region_id: str,
    world: str,
    out: Path,
    given: Dict[str, str],
    jobs: int,
) -> None:
    """The archives of `given` ({kind: source}) of one region, filled and
    written to `out`. The region must declare each archive filled (`margin`
    in shared/src/regions.ts) and the world must declare heights."""
    try:
        region = regions.region(region_id)
    except KeyError:
        sys.exit(
            f"no region {region_id!r} in regions.json (a simulated one needs SIM_REGIONS=1)"
        )
    world_region = regions.world()
    if not world_region["terrain"].get("heights"):
        sys.exit("the world declares no heights, so there is nothing to fill from")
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
        count = fill_archive(
            kind,
            source,
            world,
            target,
            region["borders"],
            archive["coverage"],
            jobs,
            declared_tops(world_region),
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
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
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
            given = {
                k: f"{args.source.rstrip('/')}/{local_name(region['terrain'][k]['archivePath'])}"
                for k in KINDS
                if region["terrain"].get(k, {}).get("margin")
            }
            fill_region(region["id"], args.world, args.out, given, args.jobs)
        return
    given = {k: getattr(args, k) for k in KINDS if getattr(args, k)}
    if not given:
        sys.exit("name --heights, --slope or both")
    fill_region(args.region, args.world, args.out, given, args.jobs)


if __name__ == "__main__":
    main()
