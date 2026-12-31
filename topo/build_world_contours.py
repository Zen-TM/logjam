#!/usr/bin/env python3
"""
build_world_contours.py
-----------------------
The world's 10 m contours as one PMTiles archive of vector tiles: layer
`contours`, one integer attribute `elev` in metres (the schema of NSW's
archive), zoom 12 only. Both clients draw contours from z12 and overzoom the
deepest tile (shared/src/overlayZoom.ts), so no other zoom is ever drawn.

    build_world_contours.py terrarium WORK OUT.pmtiles [--bbox W,S,E,N] [--jobs N]
    build_world_contours.py jaxa SRC.pmtiles WORK OUT.pmtiles --credit "…" [--bbox …]

`terrarium` contours AWS's public Terrarium height tiles (z12 of them). `jaxa`
converts a local AW3D30 contour set (layer `contours`, field `ele`). topo/README.md
"Building the world contours" has the commands.

The work unit is one zoom-8 tile (a block: 16 x 16 tiles of zoom 12), written
whole to WORK, so a killed run carries on where it stopped. A block's tiles are
one unbroken run of PMTiles tile ids, so packing the blocks in order streams
the archive without sorting it.

Lines meet across block edges because each block is contoured with one tile of
its neighbours around it: the pixels either side of an edge are the same in
both blocks.

A line at 0 m or below is dropped: the tiles carry the sea floor, and nothing in
them says which negative height is land. Land below sea level has no contours.
"""

import argparse
import functools
import gzip
import http.client
import io
import json
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Iterator, List, Optional, Tuple

import numpy as np
from PIL import Image

import build_nsw_dem as dem
from worker_common import written_whole

# shared/src/demSources.ts `TERRARIUM` (guard: tests/test_world_contours.py
# `test_the_tiles_are_the_ones_the_clients_read`).
TERRARIUM_URL = (
    "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
)
# As the clients word it (shared's `WORLD_CONTOURS`; same guard).
TERRARIUM_CONTOURS_CREDIT = (
    "Contours derived from Terrain Tiles (Mapzen / Tilezen), via AWS Open Data."
)
ZOOM = 12
BLOCK_ZOOM = 8
SPAN = 2 ** (ZOOM - BLOCK_ZOOM)  # tiles along a block edge
# Antarctica and the far north of Greenland, which web mercator stretches into
# most of the tiles there are, are left out unless --bbox asks for them.
WORLD_BBOX = (-180.0, -60.0, 180.0, 72.0)
SPEC = {"unit": "m", "interval": 10, "majorEvery": 50}
# A closed line shorter than this on the ground is a speck of noise (measured:
# topo/README.md). An open line is never dropped, so no line that leaves the
# block changes, and a ring this short lies wholly inside the margin.
MIN_RING_M = 600
# Line simplification, in web mercator metres: under a sixth of a zoom-12
# pixel, and it takes about 40% off a hilly block. Two blocks simplify a line
# they share on their own, so at a block edge its halves can be up to twice
# this apart.
SIMPLIFY_M = 5
# A zoom-12 tile is read when the zoom-8 tile says something in it is above
# this. Below it is open sea, never fetched. ponytail: an islet that zoom 8
# averages into deep water is lost; read zoom 9 if one is missed.
SEA_M = -50
FETCH_THREADS = 16
ATTEMPTS = 8


# ── Which tiles ──────────────────────────────────────────────────────────────


def blocks_in(bbox) -> List[Tuple[int, int]]:
    """Every zoom-8 tile a box touches, in PMTiles order. A block is built
    whole, so its file does not depend on the box that asked for it."""
    from pmtiles.tile import zxy_to_tileid

    west, south, east, north = bbox
    x0, y0 = dem.lonlat_to_tile(west, north, BLOCK_ZOOM)
    x1, y1 = dem.lonlat_to_tile(east, south, BLOCK_ZOOM)
    return sorted(
        ((x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)),
        key=lambda b: zxy_to_tileid(BLOCK_ZOOM, *b),
    )


def block_members(bx: int, by: int) -> List[Tuple[int, int, int]]:
    """(tile id, x, y) of a block's zoom-12 tiles, by id."""
    from pmtiles.tile import zxy_to_tileid

    return sorted(
        (zxy_to_tileid(ZOOM, x, y), x, y)
        for x in range(bx * SPAN, (bx + 1) * SPAN)
        for y in range(by * SPAN, (by + 1) * SPAN)
    )


def on_land(overview: np.ndarray, x: int, y: int) -> bool:
    """Whether the zoom-8 heights over zoom-12 tile (x, y), and a pixel round
    them, reach above the sea. A pure function of the tile, so two blocks that
    both see a tile as margin agree about it."""
    px = dem.TILE // SPAN
    col, row = (x % SPAN) * px, (y % SPAN) * px
    window = overview[max(row - 1, 0) : row + px + 1, max(col - 1, 0) : col + px + 1]
    return bool(np.nanmax(window) > SEA_M)


# ── Terrarium ────────────────────────────────────────────────────────────────


def get_tile(url: str) -> bytes:
    for attempt in range(ATTEMPTS):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as e:
            if e.code < 500 and e.code != 429:
                raise RuntimeError(f"{url}: HTTP {e.code}") from None
            error = f"HTTP {e.code}"
        except (OSError, http.client.HTTPException) as e:
            error = f"{type(e).__name__}: {e}"
        if attempt < ATTEMPTS - 1:
            time.sleep(min(2**attempt, 60))
    raise RuntimeError(f"{url}: {error}")


@functools.lru_cache(maxsize=64)
def heights_tile(z: int, x: int, y: int) -> np.ndarray:
    png = get_tile(TERRARIUM_URL.format(z=z, x=x, y=y))
    return dem.decode_terrarium(np.asarray(Image.open(io.BytesIO(png)).convert("RGB")))


def mosaic(bx: int, by: int) -> Optional[np.ndarray]:
    """The block's heights and one tile round them, NODATA over open sea, or
    None where the block itself is all sea."""
    n = 2**ZOOM

    def land(x: int, y: int) -> bool:
        if not 0 <= y < n:
            return False
        x %= n  # the date line
        return on_land(heights_tile(BLOCK_ZOOM, x // SPAN, y // SPAN), x, y)

    core = [(x, y) for _, x, y in block_members(bx, by) if land(x, y)]
    if not core:
        return None
    x0, y0 = bx * SPAN - 1, by * SPAN - 1
    want = [
        (x, y)
        for x in range(x0, x0 + SPAN + 2)
        for y in range(y0, y0 + SPAN + 2)
        if land(x, y)
    ]
    side = (SPAN + 2) * dem.TILE
    grid = np.full((side, side), dem.NODATA, np.float32)

    def put(tile):
        x, y = tile
        png = get_tile(TERRARIUM_URL.format(z=ZOOM, x=x % n, y=y))
        rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
        row, col = (y - y0) * dem.TILE, (x - x0) * dem.TILE
        grid[row : row + dem.TILE, col : col + dem.TILE] = np.nan_to_num(
            dem.decode_terrarium(rgb), nan=dem.NODATA
        )

    with ThreadPoolExecutor(FETCH_THREADS) as pool:
        list(pool.map(put, want))
    return grid


def write_raster(grid: np.ndarray, bx: int, by: int, path: Path) -> None:
    from osgeo import gdal, osr

    px = 2 * dem.HALF_WORLD_M / (2**ZOOM * dem.TILE)
    ds = gdal.GetDriverByName("GTiff").Create(
        str(path), grid.shape[1], grid.shape[0], 1, gdal.GDT_Float32
    )
    west = -dem.HALF_WORLD_M + (bx * SPAN - 1) * dem.TILE * px
    north = dem.HALF_WORLD_M - (by * SPAN - 1) * dem.TILE * px
    ds.SetGeoTransform((west, px, 0, north, 0, -px))
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(3857)
    ds.SetProjection(srs.ExportToWkt())
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(dem.NODATA)
    band.WriteArray(grid)
    ds = None


def line_filter(min_ring_m: float) -> str:
    """The SQL that picks and names the lines of a block. A ring's length is
    taken on the ground at its own latitude (web mercator stretches it by
    cosh(y / R)), so both blocks that see a ring decide alike."""
    ground = f"ST_Length(geom) / cosh((ST_MinY(geom) + ST_MaxY(geom)) / {2 * 6378137})"
    return (
        "select cast(elev as integer) as elev, geom from cont where elev > 0"
        f" and not (ST_IsClosed(geom) and {ground} < {min_ring_m})"
    )


def run_quietly(*command: str) -> None:
    """`dem.run` without the progress bar ogr2ogr prints for MBTiles."""
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL)


def contour_tiles(
    raster: Path, scratch: Path, bx: int, by: int, min_ring_m: float, run=run_quietly
) -> Iterator[Tuple[int, int, bytes]]:
    """(x, y, gzipped MVT) of a block's tiles that have a line."""
    raw, tiles = scratch / "raw.gpkg", scratch / "tiles.mbtiles"
    run(
        *["gdal_contour", "-q", "-a", "elev", "-i", dem.contour_step(SPEC)],
        *["-snodata", str(dem.NODATA), "-f", "GPKG", str(raster), str(raw)],
        *["-nln", "cont"],
    )
    run(
        *["ogr2ogr", "-q", "-f", "MVT", str(tiles), str(raw)],
        *["-nln", dem.CONTOUR_LAYER, "-dialect", "SQLITE"],
        *["-simplify", str(SIMPLIFY_M)],
        *["-sql", line_filter(min_ring_m)],
        *["-dsco", "FORMAT=MBTILES"],
        *["-dsco", f"MINZOOM={ZOOM}", "-dsco", f"MAXZOOM={ZOOM}"],
        # The driver's limits (500 kB, 200,000 features) coarsen or drop lines
        # to fit, which a steep tile with every 10 m line can reach.
        *["-dsco", "MAX_SIZE=10000000", "-dsco", "MAX_FEATURES=1000000"],
    )
    db = sqlite3.connect(tiles)
    try:
        # MBTiles rows count from the south. The margin's tiles are dropped:
        # each is its own block's to make.
        for x, row, data in db.execute(
            "select tile_column, tile_row, tile_data from tiles where zoom_level = ?",
            (ZOOM,),
        ):
            y = 2**ZOOM - 1 - row
            if (x // SPAN, y // SPAN) == (bx, by):
                yield x, y, data
    finally:
        db.close()


def terrarium_block(bx: int, by: int, min_ring_m: float, scratch: Path):
    """(tile id, data) rows of one block, by id."""
    from pmtiles.tile import zxy_to_tileid

    grid = mosaic(bx, by)
    if grid is None:
        return []
    raster = scratch / "heights.tif"
    write_raster(grid, bx, by, raster)
    del grid
    return sorted(
        (zxy_to_tileid(ZOOM, x, y), data)
        for x, y, data in contour_tiles(raster, scratch, bx, by, min_ring_m)
    )


# ── JAXA: a Mapbox Vector Tile rewritten field by field ──────────────────────
# Line geometry is copied byte for byte, so lines that met in the source still
# meet. https://github.com/mapbox/vector-tile-spec/tree/master/2.1


def varint(value: int) -> bytes:
    out = bytearray()
    while value > 0x7F:
        out.append(value & 0x7F | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def read_varint(data: bytes, at: int) -> Tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            return value, at


def fields(data: bytes) -> Iterator[tuple]:
    """(field number, value) of a protobuf message: an int for a varint, else
    the field's bytes."""
    at = 0
    while at < len(data):
        key, at = read_varint(data, at)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, at = read_varint(data, at)
        else:
            if wire == 2:
                size, at = read_varint(data, at)
            else:
                size = {1: 8, 5: 4}[wire]
            value, at = data[at : at + size], at + size
        yield number, value


def field(number: int, value) -> bytes:
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def mvt_number(message: bytes) -> float:
    """A layer's Value message as a number."""
    ((kind, value),) = fields(message)
    if kind == 1:
        return float(value.decode())
    if kind in (2, 3):
        return float(np.frombuffer(value, "<f4" if kind == 2 else "<f8")[0])
    if kind == 6:  # zigzag
        return value >> 1 ^ -(value & 1)
    return value - (1 << 64) if value >> 63 else value  # int64, uint64


def convert_tile(data: bytes) -> Optional[bytes]:
    """A JAXA tile as ours: layer `contours`, `ele` renamed `elev` and rounded
    to a whole metre, every other layer and attribute dropped, and so is a line
    at 0 m or below. None when nothing is left."""
    for number, layer in fields(data):
        parts = list(fields(layer)) if number == 3 else []
        if (1, dem.CONTOUR_LAYER.encode()) not in parts:
            continue
        keys = [v for n, v in parts if n == 3]
        values = [v for n, v in parts if n == 4]
        ele = keys.index(b"ele") if b"ele" in keys else None
        heights: dict = {}
        features = []
        for n, feature in parts:
            if n != 2:
                continue
            f = dict(fields(feature))
            tags, at = [], 0
            while at < len(f.get(2, b"")):
                tag, at = read_varint(f[2], at)
                tags.append(tag)
            height = next(
                (
                    round(mvt_number(values[v]))
                    for k, v in zip(tags[::2], tags[1::2])
                    if k == ele
                ),
                0,
            )
            if height > 0:
                index = heights.setdefault(height, len(heights))
                features.append(
                    field(2, varint(0) + varint(index))
                    + field(3, f[3])
                    + field(4, f[4])
                )
        if not features:
            return None
        extent = dict(parts).get(5, 4096)
        out = field(1, dem.CONTOUR_LAYER.encode())
        out += b"".join(field(2, f) for f in features)
        out += field(3, b"elev")
        out += b"".join(field(4, field(4, h)) for h in heights)
        out += field(5, extent) + field(15, 2)
        return field(3, out)
    return None


_source = None  # this process's reader of the JAXA file


def open_source(path: Path) -> None:
    global _source
    from pmtiles.reader import MmapSource, Reader

    _source = Reader(MmapSource(open(path, "rb")))


def jaxa_block(bx: int, by: int):
    from pmtiles.tile import Compression

    zipped = _source.header()["tile_compression"] == Compression.GZIP
    rows = []
    for tile_id, x, y in block_members(bx, by):
        data = _source.get(ZOOM, x, y)
        if data is None:
            continue
        converted = convert_tile(gzip.decompress(data) if zipped else data)
        if converted:
            rows.append((tile_id, gzip.compress(converted, mtime=0)))
    return rows


# ── Blocks, then the archive ─────────────────────────────────────────────────


def settings(args: argparse.Namespace) -> dict:
    """What a block's content depends on, besides its position."""
    if args.command == "jaxa":
        stat = args.src.stat()
        return {
            "source": str(args.src.resolve()),
            "size": stat.st_size,
            "modified": stat.st_mtime_ns,
        }
    return {
        "source": TERRARIUM_URL,
        "min_ring": args.min_ring,
        "simplify": SIMPLIFY_M,
        "sea": SEA_M,
        "interval": SPEC["interval"],
    }


def claim_work(work: Path, kind: str, wanted: dict) -> None:
    """Block files are named by position alone, so `work` records what made them
    and takes nothing else."""
    record = work / f"{kind}-settings.json"
    if record.exists() and json.loads(record.read_text()) != wanted:
        sys.exit(
            f"{work} holds blocks made from {record.read_text()}, not {json.dumps(wanted)}:"
            " use an empty work directory"
        )
    record.write_text(json.dumps(wanted))


def block_file(work: Path, kind: str, bx: int, by: int) -> Path:
    return work / f"{kind}-{bx}-{by}.sqlite"


def build_block(job) -> None:
    kind, bx, by, work, min_ring_m = job
    done = block_file(work, kind, bx, by)
    with tempfile.TemporaryDirectory(dir=work) as scratch:
        if kind == "jaxa":
            rows = jaxa_block(bx, by)
        else:
            rows = terrarium_block(bx, by, min_ring_m, Path(scratch))
        tmp = Path(scratch) / "block.sqlite"
        db = sqlite3.connect(tmp)
        db.execute("create table tiles (id integer primary key, data blob)")
        db.executemany("insert into tiles values (?, ?)", rows)
        db.commit()
        db.close()
        # Renamed into place whole: a block file that exists is finished.
        tmp.replace(done)


def pack(work: Path, kind: str, blocks, bbox, out: Path, credit: str) -> int:
    """The blocks as one clustered PMTiles archive; how many tiles it holds."""
    from pmtiles.tile import Compression, TileType
    from pmtiles.writer import Writer

    west, south, east, north = bbox
    header = {
        "tile_type": TileType.MVT,
        "tile_compression": Compression.GZIP,
        "min_lon_e7": int(west * 1e7),
        "min_lat_e7": int(south * 1e7),
        "max_lon_e7": int(east * 1e7),
        "max_lat_e7": int(north * 1e7),
        "center_zoom": ZOOM,
        "center_lon_e7": int((west + east) / 2 * 1e7),
        "center_lat_e7": int((south + north) / 2 * 1e7),
    }
    metadata = {
        "name": "World contours",
        "attribution": credit,
        "vector_layers": [
            {
                "id": dem.CONTOUR_LAYER,
                "fields": {"elev": "Number"},
                "minzoom": ZOOM,
                "maxzoom": ZOOM,
            }
        ],
    }
    count = 0
    out.parent.mkdir(parents=True, exist_ok=True)
    with written_whole(out) as part, open(part, "wb") as f:
        writer = Writer(f)
        for bx, by in blocks:
            db = sqlite3.connect(block_file(work, kind, bx, by))
            for tile_id, data in db.execute("select id, data from tiles order by id"):
                writer.write_tile(tile_id, data)
                count += 1
            db.close()
        if not count:
            sys.exit("no contour in any tile of the box: nothing written")
        writer.finalize(header, metadata)
    return count


def build(args: argparse.Namespace) -> None:
    bbox = tuple(float(v) for v in args.bbox.split(",")) if args.bbox else WORLD_BBOX
    if len(bbox) != 4 or bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        sys.exit("--bbox is W,S,E,N in degrees, west of east and south of north")
    args.work.mkdir(parents=True, exist_ok=True)
    if args.command == "jaxa":
        credit = dem.derived_credit("Contours", args.credit)
        opener = (open_source, (args.src,))
        open_source(args.src)  # a bad path stops here, with its own message
        _source.header()
    else:
        credit, opener = TERRARIUM_CONTOURS_CREDIT, (None, ())
    claim_work(args.work, args.command, settings(args))
    blocks = blocks_in(bbox)
    todo = [
        (args.command, bx, by, args.work, args.min_ring)
        for bx, by in blocks
        if not block_file(args.work, args.command, bx, by).exists()
    ]
    print(f"{len(blocks)} blocks, {len(todo)} to build", flush=True)
    with ProcessPoolExecutor(
        args.jobs, initializer=opener[0], initargs=opener[1]
    ) as pool:
        futures = [pool.submit(build_block, job) for job in todo]
        try:
            for n, done in enumerate(as_completed(futures), 1):
                done.result()
                if n % 10 == 0 or n == len(todo):
                    print(f"[{n}/{len(todo)}]", flush=True)
        except BaseException:
            pool.shutdown(cancel_futures=True)
            raise
    count = pack(
        args.work,
        args.command,
        blocks,
        bbox,
        args.out,
        credit,
    )
    print(f"{count} tiles, {args.out.stat().st_size} bytes")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    terrarium = sub.add_parser("terrarium", help="contour AWS's Terrarium tiles")
    jaxa = sub.add_parser("jaxa", help="convert a local AW3D30 contour archive")
    jaxa.add_argument("src", type=Path)
    jaxa.add_argument("--credit", required=True, help="the set's own credit")
    for p in (terrarium, jaxa):
        p.add_argument("work", type=Path, help="block files; keep it to resume")
        p.add_argument("out", type=Path)
        p.add_argument("--bbox", help="W,S,E,N; write --bbox=… when W is negative")
        p.add_argument("--jobs", type=int, default=4)
        p.add_argument(
            "--min-ring", type=float, default=MIN_RING_M, help="terrarium only"
        )
        p.set_defaults(run=build)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
