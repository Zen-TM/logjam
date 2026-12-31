"""build_world_contours.py. The GDAL half runs in the `topo-e2e` job's image
(.github/workflows/ci.yml); the rest runs anywhere."""

import argparse
import contextlib
import gzip
import io
import math
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import _native_stub  # noqa: E402  (stubs osgeo when absent on the host)
import numpy as np  # noqa: E402
from pmtiles.reader import MmapSource, Reader, all_tiles  # noqa: E402
from pmtiles.tile import zxy_to_tileid  # noqa: E402

import build_nsw_dem as dem  # noqa: E402
import build_world_contours as world  # noqa: E402

REPO = Path(__file__).resolve().parents[2]


class TestTheTiles(unittest.TestCase):
    # Mutation: change TERRARIUM_URL's host, or the provider in the credit.
    def test_the_tiles_are_the_ones_the_clients_read(self):
        # The declaration has a module of its own once there is one.
        own = REPO / "shared/src/terrarium.ts"
        source = (
            own if own.exists() else REPO / "shared/src/demSources.ts"
        ).read_text()
        block = re.search(r"export const TERRARIUM = \{(.*?)\n\}", source, re.DOTALL)
        self.assertIsNotNone(block, "TERRARIUM declaration not found")
        self.assertIn(f'"{world.TERRARIUM_URL}"', block[1])
        credit = world.TERRARIUM_CONTOURS_CREDIT
        self.assertIn(credit.removeprefix("Contours derived from "), block[1])
        if "export const WORLD_CONTOURS" in source:
            self.assertIn(f'"{credit}"', source)


def value(number: int, payload) -> bytes:
    """A layer's Value message."""
    return world.field(number, payload)


def jaxa_tile(heights, key=b"ele", layer=b"contours"):
    """A vector tile as the JAXA set has it: one line per height, with a
    second attribute a client never reads."""
    body = world.field(15, 2) + world.field(1, layer)
    for i, _ in enumerate(heights):
        tags = world.varint(1) + world.varint(len(heights)) + world.varint(0)
        tags += world.varint(i)
        body += world.field(
            2,
            world.field(1, i + 1)
            + world.field(2, tags)
            + world.field(3, 2)
            + world.field(4, bytes([9, i, i, 10, 2, 2])),
        )
    body += world.field(3, key) + world.field(3, b"source")
    for height in heights:
        # int64, as a negative is written: ten bytes of two's complement.
        body += world.field(4, value(4, height % (1 << 64)))
    body += world.field(4, value(1, b"AW3D30"))
    body += world.field(5, 4096)
    return world.field(3, body)


def read_tile(data: bytes):
    """(layer name, keys, [(elev, geometry)], extent) of a one-layer tile."""
    ((number, layer),) = world.fields(data)
    assert number == 3
    parts = list(world.fields(layer))
    values = [world.mvt_number(v) for n, v in parts if n == 4]
    lines = []
    for n, feature in parts:
        if n == 2:
            f = dict(world.fields(feature))
            lines.append((values[f[2][1]], f[4]))
    return (
        dict(parts)[1],
        [v for n, v in parts if n == 3],
        lines,
        dict(parts)[5],
    )


class TestConvert(unittest.TestCase):
    # Mutation: keep the key `ele`, or drop the `height > 0` test.
    def test_ele_becomes_elev_and_the_rest_goes(self):
        name, keys, lines, extent = read_tile(
            world.convert_tile(jaxa_tile([10, -20, 0, 1230]))
        )
        self.assertEqual(name, b"contours")
        self.assertEqual(keys, [b"elev"])
        self.assertEqual(
            lines,
            [(10, bytes([9, 0, 0, 10, 2, 2])), (1230, bytes([9, 3, 3, 10, 2, 2]))],
        )
        self.assertEqual(extent, 4096)

    def test_nothing_to_keep_is_no_tile(self):
        self.assertIsNone(world.convert_tile(jaxa_tile([0, -10])))
        self.assertIsNone(world.convert_tile(jaxa_tile([10], layer=b"water")))

    def test_every_value_type_reads_as_a_number(self):
        cases = [
            (value(1, b"10"), 10),
            (world.varint(2 << 3 | 5) + np.float32(10).tobytes(), 10),
            (world.varint(3 << 3 | 1) + np.float64(10).tobytes(), 10),
            (value(4, 10), 10),
            (value(5, 10), 10),
            (value(6, 19), -10),
        ]
        for message, expected in cases:
            self.assertEqual(world.mvt_number(message), expected)


class TestArchive(unittest.TestCase):
    # Mutation: drop the `claim_work` call in `build`.
    def test_a_work_directory_takes_one_source_and_one_set_of_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "jaxa.pmtiles"
            src.write_bytes(b"one")
            args = argparse.Namespace(command="jaxa", src=src, min_ring=600.0)
            first = world.settings(args)
            src.write_bytes(b"another")
            self.assertNotEqual(world.settings(args), first)

            args = argparse.Namespace(
                command="terrarium",
                work=Path(tmp) / "work",
                out=Path(tmp) / "out.pmtiles",
                bbox="0,0,1,1",
                jobs=1,
                min_ring=600.0,
            )
            args.work.mkdir()
            world.claim_work(args.work, "terrarium", world.settings(args))
            args.min_ring = 300.0
            with mock.patch.object(world, "blocks_in", return_value=[]):
                with self.assertRaisesRegex(SystemExit, "empty work directory"):
                    world.build(args)

    # Mutation: sort `blocks_in` by (x, y), or `block_members` by (x, y).
    def test_a_block_is_one_unbroken_run_of_tile_ids(self):
        blocks = world.blocks_in((-10, -10, 10, 10))
        ids = [t for b in blocks for t, _, _ in world.block_members(*b)]
        self.assertTrue(ids == sorted(ids), "tile ids out of order")
        for block in blocks[:4]:
            run = [t for t, _, _ in world.block_members(*block)]
            self.assertEqual(run, list(range(run[0], run[0] + 256)))

    # Mutation: in `build`, drop the `.exists()` test on the block file.
    def test_a_jaxa_set_converts_and_a_finished_block_is_not_rebuilt(self):
        from pmtiles.tile import Compression, TileType
        from pmtiles.writer import Writer

        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp) / "jaxa.pmtiles", Path(tmp) / "out.pmtiles"
            x, y = 1000, 2000
            with open(src, "wb") as f:
                writer = Writer(f)
                writer.write_tile(
                    zxy_to_tileid(11, 1, 1), gzip.compress(jaxa_tile([10]))
                )
                writer.write_tile(
                    zxy_to_tileid(12, x, y), gzip.compress(jaxa_tile([20]))
                )
                writer.finalize(
                    {
                        "tile_type": TileType.MVT,
                        "tile_compression": Compression.GZIP,
                        "min_lon_e7": 0,
                        "min_lat_e7": 0,
                        "max_lon_e7": 0,
                        "max_lat_e7": 0,
                        "center_zoom": 12,
                        "center_lon_e7": 0,
                        "center_lat_e7": 0,
                    },
                    {},
                )
            west, north = dem.tile_lonlat(x + 0.2, y + 0.2, 12)
            east, south = dem.tile_lonlat(x + 0.8, y + 0.8, 12)
            args = argparse.Namespace(
                command="jaxa",
                src=src,
                credit="© JAXA",
                work=Path(tmp) / "work",
                out=out,
                bbox=f"{west},{south},{east},{north}",
                jobs=1,
                min_ring=world.MIN_RING_M,
            )
            with contextlib.redirect_stdout(io.StringIO()):
                world.build(args)

            with open(out, "rb") as f:
                source = MmapSource(f)
                reader = Reader(source)
                header = reader.header()
                self.assertEqual((header["min_zoom"], header["max_zoom"]), (12, 12))
                self.assertEqual(
                    reader.metadata()["attribution"], "Contours derived from: © JAXA"
                )
                ((zxy, data),) = list(all_tiles(source))
            self.assertEqual(zxy, (12, x, y))
            self.assertEqual(read_tile(gzip.decompress(data))[2][0][0], 20)

            # A second run has nothing to build: it never reads a tile.
            with mock.patch.object(world, "jaxa_block", side_effect=AssertionError):
                said = io.StringIO()
                with contextlib.redirect_stdout(said):
                    world.build(args)
            self.assertIn("0 to build", said.getvalue())


class TestSea(unittest.TestCase):
    # Mutation: make on_land return True.
    def test_open_sea_is_never_read_and_a_coast_is(self):
        overview = np.full((256, 256), -3000, np.float32)
        overview[100, 100] = 5  # zoom-12 tile (6, 6) of the block
        self.assertTrue(world.on_land(overview, 6, 6))
        self.assertFalse(world.on_land(overview, 9, 9))
        overview[96 + 16, 100] = 5  # one pixel past (6, 6): read for its edge
        self.assertTrue(world.on_land(overview, 6, 6))


def hills(px: np.ndarray, py: np.ndarray) -> np.ndarray:
    """Made-up ground over global zoom-12 pixels: broad hills, so that lines
    cross every block edge, and one pimple a few pixels across."""
    broad = 505 + 297 * np.sin(px / 900) * np.cos(py / 700)
    pimple = 40 * np.exp(-((px - PIMPLE[0]) ** 2 + (py - PIMPLE[1]) ** 2) / 4)
    return broad + pimple


# A flat spot of the hills (cos(py / 700) is 0, so the ground is 505 m), where
# nothing but the pimple makes a small ring.
BLOCK = (137, 100)  # an arbitrary block in the northern hemisphere
PIMPLE = (
    BLOCK[0] * 4096 + 2000,
    int(700 * math.pi * (math.floor(BLOCK[1] * 4096 / (700 * math.pi)) + 0.5)),
)


def fake_tile(url: str) -> bytes:
    z, x, y = (int(v) for v in url[: -len(".png")].split("/")[-3:])
    scale = 2 ** (world.ZOOM - z)
    px = (x * 256 + np.arange(256) + 0.5) * scale
    py = (y * 256 + np.arange(256) + 0.5) * scale
    heights = hills(*np.meshgrid(px, py))
    rgb = dem.encode_terrarium(heights, np.ones_like(heights, bool), 1 / 256)
    return dem.png_bytes(rgb, 1)


@unittest.skipIf(_native_stub.is_stubbed("osgeo"), "real GDAL (topo-e2e image)")
class TestTerrarium(unittest.TestCase):
    def build(self, tmp: Path, block, min_ring):
        world.heights_tile.cache_clear()
        with mock.patch.object(world, "get_tile", fake_tile):
            return world.terrarium_block(*block, min_ring, tmp)

    def segments(self, rows, column: int):
        """{(row, elev): [segment]} of the tiles in `column`, in tile units."""
        from osgeo import gdal, ogr
        from pmtiles.tile import tileid_to_zxy

        found: dict = {}
        for tile_id, data in rows:
            _, x, y = tileid_to_zxy(tile_id)
            if x != column:
                continue
            path = f"/vsimem/{x}-{y}.pbf"
            gdal.FileFromMemBuffer(path, gzip.decompress(data))
            ds = gdal.OpenEx(f"MVT:{path}", open_options=["CLIP=NO"])
            for feature in ds.GetLayerByName("contours"):
                geom = feature.GetGeometryRef()
                parts = (
                    [geom.GetGeometryRef(i) for i in range(geom.GetGeometryCount())]
                    if geom.GetGeometryType() == ogr.wkbMultiLineString
                    else [geom]
                )
                for part in parts:
                    points = [p[:2] for p in part.GetPoints()]
                    found.setdefault((y, feature["elev"]), []).extend(
                        zip(points, points[1:])
                    )
        return found

    @staticmethod
    def distance(point, segment) -> float:
        p, a, b = (np.array(v, float) for v in (point, *segment))
        ab = b - a
        t = np.clip(np.dot(p - a, ab) / max(np.dot(ab, ab), 1e-9), 0, 1)
        return float(np.linalg.norm(p - a - t * ab))

    # Mutation: build each block without its margin (drop the neighbours from
    # `want` in `mosaic`).
    def test_lines_meet_across_a_block_edge(self):
        bx, by = BLOCK
        with tempfile.TemporaryDirectory() as tmp:
            west = self.build(Path(tmp), (bx, by), world.MIN_RING_M)
        with tempfile.TemporaryDirectory() as tmp:
            east = self.build(Path(tmp), (bx + 1, by), world.MIN_RING_M)
        edge = (bx + 1) * world.SPAN
        a, b = self.segments(west, edge - 1), self.segments(east, edge)
        # Twice the simplification, and a unit of rounding on each side.
        unit_m = 2 * dem.HALF_WORLD_M / 2**world.ZOOM / 4096
        allowed = 2 * world.SIMPLIFY_M / unit_m + 2
        crossings = 0
        for (row, elev), segments in a.items():
            for (ax, ay), (cx, cy) in segments:
                if (ax - 4096) * (cx - 4096) > 0 or ax == cx:
                    continue
                at = ay + (cy - ay) * (4096 - ax) / (cx - ax)
                if not 0 < at < 4096:
                    continue
                crossings += 1
                gap = min(self.distance((0, at), s) for s in b.get((row, elev), []))
                self.assertLess(gap, allowed, (row, elev, at))
        self.assertGreater(crossings, 20)

    # Mutation: drop the ring clause of `line_filter`.
    def test_a_short_ring_goes_and_the_other_lines_stay(self):
        with tempfile.TemporaryDirectory() as tmp:
            all_lines = dict(self.build(Path(tmp), BLOCK, 0))
        with tempfile.TemporaryDirectory() as tmp:
            kept = dict(self.build(Path(tmp), BLOCK, world.MIN_RING_M))
        changed = [t for t in all_lines if all_lines[t] != kept.get(t)]
        self.assertEqual(len(changed), 1, "only the pimple's tile")


if __name__ == "__main__":
    unittest.main()
