"""Unit tests for margin_fill.py: a region's heights and slope archives filled
past the region's own data with the world's heights.

Every height here is made up: a flat or a ramped surface, so the value a pixel
must have is known without running the code under test. margin_fill.py imports
sharpen.py, which imports osgeo, so it is stubbed first (the
topo/tests/_native_stub.py convention).
"""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import _native_stub  # noqa: F401,E402

import build_nsw_dem as dem  # noqa: E402
import margin_fill as fill  # noqa: E402
import sharpen  # noqa: E402

CASES = (
    Path(__file__).resolve().parents[2] / "shared/src/__fixtures__/margin-claims.json"
)
T = dem.TILE


def png(grid, kind="heights", z=10):
    """A tile as the archive stores it."""
    layer = fill.layer_at(kind, z)
    valid = ~np.isnan(grid)
    return dem.png_bytes(
        dem.encode_terrarium(grid, valid, layer.rounding), layer.png_level
    )


# The plane below is zero-based at this z9 pixel, so every tile the tests read
# has heights well inside what a terrarium tile can hold.
U0, V0 = 500 * T, 310 * T


def plane(u9, v9, kx=0.25, ky=0.5, base=1000.0):
    """A surface linear in the global pixel position at zoom 9."""
    return base + kx * (u9 - U0) + ky * (v9 - V0)


def ramp(z, x, y):
    """Tile (z, x, y) of the one plane at every zoom (a pixel at zoom z + 1 is
    half a pixel at zoom z, centre to centre), so the bilinear read of a
    coarser tile of it is exactly the finer tile."""
    s = 2.0 ** (z - 9)
    gx = x * T + np.arange(T)[None, :]
    gy = y * T + np.arange(T)[:, None]
    return plane((gx + 0.5) / s - 0.5, (gy + 0.5) / s - 0.5).astype(np.float32)


def snap(grid, rounding=0.25):
    return np.round(grid / rounding) * rounding


def decode(data):
    import io

    from PIL import Image

    return dem.decode_terrarium(np.asarray(Image.open(io.BytesIO(data)).convert("RGB")))


class TestClaim(unittest.TestCase):
    # Mutation: grow to z15 tiles whatever `top` is (`grown = CLAIM_ZOOM` in
    # `claim_ranges`), and every case with a coarser world reads a smaller box
    # than shared/src/terrainTiers.ts `regionClaim` routes the region's tiles
    # by: a tile it reads from the region this build never wrote.
    def test_the_boxes_are_the_ones_the_clients_route_by(self):
        cases = json.loads(CASES.read_text())["cases"]
        self.assertGreaterEqual(len(cases), 8)
        for c in cases:
            self.assertEqual(
                fill.claim_ranges(c["borders"], c["coverage"], c["top"]),
                [tuple(r) for r in c["ranges"]],
                c["name"],
            )

    # Mutation: drop the `continue`-equivalent test on an empty box in
    # `claim_ranges` (`west > east`), and a ring outside the archive's coverage
    # claims tiles it has none of.
    def test_a_ring_outside_the_coverage_has_no_tiles(self):
        ring = [[10.0, 10.0], [10.1, 10.0], [10.1, 10.1], [10.0, 10.1]]
        self.assertEqual(fill.claim_ranges([ring], [50, 50, 51, 51], 10), [])


class TestJobs(unittest.TestCase):
    # Mutation: yield each range's rows without merging (drop the `last + 1`
    # test in `_jobs`), and a tile two ranges both hold is written twice, which
    # the archive's unique tile index refuses.
    def test_every_tile_is_in_one_row_whatever_the_ranges_overlap(self):
        ranges = [(0, 0, 3, 1), (2, 0, 6, 0), (6, 1, 9, 1), (20, 5, 21, 5)]
        seen = {}
        for z, y, x0, x1 in fill._jobs(ranges, 15, 15):
            for x in range(x0, x1 + 1):
                self.assertNotIn((x, y), seen)
                seen[(x, y)] = z
        want = {
            (x, y)
            for x0, y0, x1, y1 in ranges
            for x in range(x0, x1 + 1)
            for y in range(y0, y1 + 1)
        }
        self.assertEqual(set(seen), want)
        self.assertGreater(len(want), 15)

    # Mutation: read a coarser zoom's tiles with the z15 range unshifted
    # (`ranges_at` returning the ranges as they are), and z8 holds tiles that
    # are not on the map.
    def test_a_coarser_zoom_holds_the_tiles_the_range_meets(self):
        rows = list(fill._jobs([(32768, 16384, 32770, 16448)], 8, 9))
        self.assertEqual(rows[0][0], 8)
        self.assertEqual(
            {(z, y, a, b) for z, y, a, b in rows if z == 8}, {(8, 128, 256, 256)}
        )
        self.assertEqual(
            {(y, a, b) for z, y, a, b in rows if z == 9},
            {(256, 512, 512), (257, 512, 512)},
        )


class TestWorldWindow(unittest.TestCase):
    def world(self, missing=()):
        """The world: the plane at every zoom, but for the tiles in `missing`."""
        asked = []

        def get(z, x, y):
            asked.append((z, x, y))
            return None if (z, x, y) in missing else ramp(z, x, y)

        return get, asked

    # Mutation: read the world at `top` for every zoom (`wz = top` in
    # `world_window`), and a zoom above the world's top reads a tile the world
    # has at a finer zoom than its own, or none.
    def test_a_zoom_the_world_has_is_read_as_it_is(self):
        get, asked = self.world()
        for z, x, y in ((8, 250, 155), (9, 500, 310)):
            np.testing.assert_array_equal(
                fill.world_window(get, 9, z, x, y), ramp(z, x, y)
            )
        self.assertEqual({a[0] for a in asked}, {8, 9})

    # Mutations: take the pixel centres without the half pixel (drop the
    # `+ 0.5 ... - 0.5` in `axis`), or the nearest pixel in place of a weighted
    # four (set `frac` to 0): the plane is no longer reproduced at the zooms
    # below the world's deepest.
    def test_a_deeper_zoom_is_the_worlds_tile_read_bilinearly(self):
        get, asked = self.world()
        for z, x, y in ((10, 1000, 620), (12, 4003, 2481), (14, 16012, 9926)):
            window = fill.world_window(get, 9, z, x, y)
            np.testing.assert_allclose(window, ramp(z, x, y), atol=2e-2)
        # Only the world's own zoom was asked for.
        self.assertEqual({a[0] for a in asked}, {9})

    # Mutation: start the mosaic at 0 in place of NaN, and ground the world has
    # no tile for is read as sea level.
    def test_ground_the_world_has_no_tile_for_has_no_height(self):
        get, _ = self.world(missing={(9, 501, 310)})
        window = fill.world_window(get, 9, 9, 500, 310, ring=1)
        self.assertEqual(window.shape, (T + 2, T + 2))
        # The column past the tile's east edge, on its own rows.
        self.assertTrue(np.isnan(window[1:-1, -1]).all())
        self.assertFalse(np.isnan(window[:, :-1]).any())

    # Mutation: read the next pixel whatever the fraction (the second value `axis`
    # returns as `np.minimum(low + 1, size - 1)` for every pixel), and a world tile past
    # the tile's edge is asked for, and poisons a pixel that needs none of it.
    def test_a_pixel_that_needs_no_neighbour_ignores_it(self):
        get, asked = self.world(missing={(9, 501, 310)})
        window = fill.world_window(get, 9, 9, 500, 310)
        self.assertFalse(np.isnan(window).any())
        self.assertEqual(set(asked), {(9, 500, 310)})


class TestFillTile(unittest.TestCase):
    def get(self, z, x, y):
        return ramp(z, x, y)

    # Mutations: re-encode a tile with nothing to fill (drop both `return own`
    # in `fill_tile`), and the region's own tile is not the same bytes (its
    # level, and with it the archive, changes where nothing was added); drop
    # the first, and the world's tiles are read and decoded for every tile of
    # a region's data, which a region of any size cannot afford.
    def test_a_tile_with_nothing_to_fill_is_the_regions_own_bytes(self):
        grid = snap(ramp(10, 1000, 620))
        own = dem.png_bytes(dem.encode_terrarium(grid, np.ones((T, T), bool), 0.25), 1)
        asked = []

        def get(z, x, y):
            asked.append((z, x, y))
            return ramp(z, x, y)

        self.assertIs(fill.fill_tile("heights", own, get, 9, 10, 1000, 620), own)
        # And the world's tiles are never read for it: most of a region's tiles.
        self.assertEqual(asked, [])

    # Mutation: write the world's height over the region's (swap the two
    # arguments of the `np.where` in `fill_tile`), and the region's own pixels,
    # the high-detail ones, are replaced by the world's.
    def test_a_height_the_region_has_stands_and_the_rest_is_the_worlds(self):
        mine = snap(ramp(10, 1000, 620) + 3.0)
        mine[:, T // 2 :] = np.nan
        got = decode(fill.fill_tile("heights", png(mine), self.get, 9, 10, 1000, 620))
        np.testing.assert_array_equal(got[:, : T // 2], mine[:, : T // 2])
        world = fill.world_window(self.get, 9, 10, 1000, 620)
        np.testing.assert_array_equal(got[:, T // 2 :], snap(world)[:, T // 2 :])
        self.assertFalse(np.isnan(got).any())

    # Mutation: return None for a tile the region has none of (drop the `grid
    # is None` branch of `np.where`), and the margin has no tile where the
    # world has a height.
    def test_a_tile_the_region_lacks_is_the_worlds(self):
        got = decode(fill.fill_tile("heights", None, self.get, 9, 10, 1000, 621))
        np.testing.assert_array_equal(
            got, snap(fill.world_window(self.get, 9, 10, 1000, 621))
        )

    # Mutation: return an all-NaN tile's PNG (drop the `valid.any()` test), and
    # the archive holds tiles with no height in them; return a tile the world
    # added nothing to as a new PNG (drop the `array_equal` test), and the
    # region's bytes change for no reason.
    def test_a_tile_with_no_height_anywhere_is_not_written(self):
        nothing = lambda z, x, y: None  # noqa: E731
        self.assertIsNone(fill.fill_tile("heights", None, nothing, 9, 10, 1000, 620))
        half = np.full((T, T), np.nan, np.float32)
        half[:, :10] = 5.0
        own = png(half)
        self.assertIs(fill.fill_tile("heights", own, nothing, 9, 10, 1000, 620), own)

    # Mutation: fill a slope tile from the world's heights as a heights tile
    # (`under = world_window(...)` for every kind), and a margin pixel reads as
    # a slope of hundreds of degrees.
    def test_a_slope_the_region_has_stands_and_the_rest_is_horn_over_the_world(self):
        flat = lambda z, x, y: np.full((T, T), 400.0, np.float32)  # noqa: E731
        mine = np.full((T, T), 7.0, np.float32)
        mine[:, T // 2 :] = np.nan
        got = decode(
            fill.fill_tile("slope", png(mine, "slope"), flat, 9, 10, 1000, 620)
        )
        self.assertTrue((got[:, : T // 2] == 7.0).all())
        self.assertTrue((got[:, T // 2 :] == 0.0).all())

    # Mutation: pass the tile's row in place of its first pixel row to
    # `pixel_size_m` (`y` for `y * dem.TILE`), and the slope is sized by a
    # ground cell near the pole.
    def test_a_slope_is_sized_by_the_ground_under_the_tile(self):
        # 0.25 m of height a pixel along x, on a tile with ~4 m pixels.
        z, x, y = 15, 30000, 20000
        plane_x = lambda zz, xx, yy: (  # noqa: E731
            0.25 * (xx * T + np.arange(T)[None, :] - 30000 * T) + np.zeros((T, 1))
        ).astype(np.float32)
        got = decode(fill.fill_tile("slope", None, plane_x, 15, z, x, y))
        cell = float(dem.pixel_size_m(y * T, 1, z)[0])
        self.assertGreater(cell, 3.0)
        want = np.degrees(np.arctan(0.25 / cell))
        self.assertAlmostEqual(float(got[100, 100]), round(want), delta=0.01)


class TestFillArchive(unittest.TestCase):
    """The whole fill on archives of a few tiles: a region of one z10 tile in
    the middle of a z9 world tile."""

    ZR = 10  # the region's zoom
    TOP = 9  # the world's deepest zoom
    TILE = (1000, 620)  # the region's data, a z10 tile; its z9 parent is the margin

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        d = Path(self.dir.name)
        x, y = self.TILE
        full = snap(ramp(self.ZR, x, y) + 2.0)
        half = snap(ramp(self.ZR, x + 1, y) + 2.0)
        half[:, 100:] = np.nan
        self.full, self.half = full, half
        # At a level the fill does not use, so a tile it re-encodes differs.
        self.own_png = dem.png_bytes(
            dem.encode_terrarium(full, np.ones((T, T), bool), 0.25), 1
        )
        region_rows = [(self.ZR, x, y, self.own_png), (self.ZR, x + 1, y, png(half))]
        # A coarser zoom the region has, filled out to the whole tile.
        coarse = np.full((T, T), np.nan, np.float32)
        coarse[: T // 2, : T // 2] = 1123.0
        region_rows.append((self.TOP, x // 2, y // 2, png(coarse, z=9)))
        self.region = d / "simnz-heights.pmtiles"
        sharpen.write_pmtiles(
            iter(region_rows),
            self.region,
            {
                "name": "Region heights",
                "format": "png",
                "type": "baselayer",
                "encoding": "terrarium",
                "bounds": "0,0,1,1",
                "center": "0,0,9",
                "minzoom": "9",
                "maxzoom": "10",
                "attribution": "Elevation: the region's own survey.",
            },
        )
        world_rows = [
            (z, wx, wy, png(ramp(z, wx, wy), z=z))
            for z, (cx, cy) in ((8, (250, 155)), (9, (500, 310)))
            for wx in range(cx - 1, cx + 2)
            for wy in range(cy - 1, cy + 2)
        ]
        self.world = d / "world.pmtiles"
        sharpen.write_pmtiles(
            iter(world_rows),
            self.world,
            {
                "name": "World",
                "format": "png",
                "type": "baselayer",
                "encoding": "terrarium",
                "bounds": "0,0,1,1",
                "center": "0,0,8",
                "minzoom": "8",
                "maxzoom": "9",
                "attribution": "Elevation: the world's model.",
            },
        )
        west, north = dem.tile_lonlat(x, y, self.ZR)
        east, south = dem.tile_lonlat(x + 1, y + 1, self.ZR)
        e = 1e-4
        self.borders = [
            [
                [west + e, south + e],
                [east - e, south + e],
                [east - e, north - e],
                [west + e, north - e],
            ]
        ]
        self.coverage = [west - 1, south - 1, east + 1, north + 1]
        self.out = d / "out" / "simnz-heights.pmtiles"

    def run_fill(self, jobs=1, kind="heights", source=None, out=None):
        return fill.fill_archive(
            kind,
            source or self.region,
            self.world,
            out or self.out,
            self.borders,
            self.coverage,
            jobs,
        )

    def tiles(self, path=None):
        """The archive's header-level view, and every tile near the region."""
        reader = sharpen.open_archive(str(path or self.out))
        found = {}
        for z in (9, 10):
            x0, y0 = self.TILE[0] >> (self.ZR - z), self.TILE[1] >> (self.ZR - z)
            for x in range(x0 - 3, x0 + 5):
                for y in range(y0 - 3, y0 + 5):
                    data = reader.get(z, x, y)
                    if data is not None:
                        found[(z, x, y)] = data
        return reader, found

    # Mutation: grow the claim only to z15 tiles (`CLAIM_ZOOM` for `top` in
    # `fill_archive`'s `claim_ranges` call), and the margin is not there.
    def test_the_archive_holds_every_tile_of_the_claim_and_no_other(self):
        self.run_fill()
        _, found = self.tiles()
        x, y = self.TILE
        self.assertEqual(
            {k for k in found if k[0] == 10},
            {(10, a, b) for a in (x, x + 1) for b in (y, y + 1)},
        )
        self.assertEqual({k for k in found if k[0] == 9}, {(9, x // 2, y // 2)})
        self.assertEqual(len(found), 5)

    # Mutation: re-encode every tile (drop both `return own` in `fill_tile`),
    # and the region's own tile is not its own bytes.
    def test_the_regions_own_pixels_are_byte_identical(self):
        self.run_fill()
        _, found = self.tiles()
        self.assertEqual(found[(10, *self.TILE)], self.own_png)

    # Mutation: swap the arguments of the `np.where` in `fill_tile`, and the
    # half-tile's own pixels are the world's.
    def test_a_half_filled_tile_keeps_its_own_half(self):
        self.run_fill()
        _, found = self.tiles()
        x, y = self.TILE
        got = decode(found[(10, x + 1, y)])
        np.testing.assert_array_equal(got[:, :100], self.half[:, :100])
        self.assertFalse(np.isnan(got).any())

    # Mutation: fill from anything but the world's archive, and a margin pixel
    # is not the world's height there.
    def test_a_margin_pixel_is_the_worlds_height_there(self):
        self.run_fill()
        _, found = self.tiles()
        x, y = self.TILE
        # The tile below the region's, one the region has no tile for: the
        # world's plane at this zoom, to the archive's quarter metre.
        got = decode(found[(10, x, y + 1)])
        np.testing.assert_allclose(got, snap(ramp(10, x, y + 1)), atol=0.13)
        # Where the region's coarse tile has a height it stands; elsewhere it
        # is the world's tile at the world's own zoom.
        coarse = decode(found[(9, x // 2, y // 2)])
        self.assertTrue((coarse[: T // 2, : T // 2] == 1123.0).all())
        np.testing.assert_array_equal(
            coarse[T // 2 :, :], snap(ramp(9, x // 2, y // 2))[T // 2 :, :]
        )

    # Mutation: leave the world's credit out of `attribution`, and an area
    # export of the margin credits the region for the world's heights.
    def test_it_says_it_is_filled_and_credits_both(self):
        self.run_fill()
        reader, _ = self.tiles()
        meta = reader.metadata()
        self.assertIn(dem.MARGIN_KEY, meta)
        self.assertIn("the region's own survey", meta["attribution"])
        self.assertIn("the world's model", meta["attribution"])
        self.assertEqual((meta["minzoom"], meta["maxzoom"]), ("9", "10"))
        west, north = dem.tile_lonlat(500, 310, 9)
        east, south = dem.tile_lonlat(501, 311, 9)
        got = [float(v) for v in meta["bounds"].split(",")]
        np.testing.assert_allclose(got, [west, south, east, north], atol=1e-6)

    # Mutation: append the world's credit again on every run (drop the `not
    # in` test), and a refill credits it twice.
    def test_a_filled_archive_can_be_filled_again(self):
        self.run_fill()
        again = Path(self.dir.name) / "again" / "simnz-heights.pmtiles"
        self.run_fill(source=self.out, out=again)
        reader, found = self.tiles(again)
        self.assertEqual(reader.metadata()["attribution"].count("the world's model"), 1)
        self.assertEqual(found, self.tiles()[1])

    # Mutations: drop the rows a worker returns where the writer drains the
    # pool as it goes (the loop on `AHEAD` in `fill_archive`), or at its end;
    # give the workers another `kind` than the run's.
    def test_workers_write_what_one_process_does(self):
        self.run_fill(jobs=1)
        one = self.tiles()[1]
        for ahead in (1, fill.AHEAD):
            two = Path(self.dir.name) / f"two{ahead}" / "simnz-heights.pmtiles"
            with mock.patch.object(fill, "AHEAD", ahead):
                self.run_fill(jobs=2, out=two)
            self.assertEqual(self.tiles(two)[1], one, ahead)
        self.assertEqual(len(one), 5)

    # Mutation: drop the `sys.exit` on a world with no attribution in
    # `fill_archive`, and the archive credits the region alone for heights that
    # are partly the world's.
    def test_a_world_with_no_credit_is_refused(self):
        real = sharpen.open_archive

        def open_(path):
            reader = real(path)
            if path == str(self.world):
                reader.metadata = lambda: {}
            return reader

        with (
            mock.patch.object(sharpen, "open_archive", open_),
            self.assertRaises(SystemExit) as stop,
        ):
            self.run_fill()
        self.assertIn("attribution", str(stop.exception))
        self.assertFalse(self.out.exists())

    # Mutation: skip the `refuse_filled` call in `build_slope`, and a slope
    # is cut from the filled heights, where the two surfaces meet in a cliff;
    # skip it in `contours_archive`, and lines are drawn over the world's
    # heights.
    def test_a_filled_archive_is_not_cut_from(self):
        self.run_fill()
        d = Path(self.dir.name)
        with self.assertRaises(SystemExit) as stop:
            dem.build_slope(self.out, d / "s.pmtiles", d / "w", 1)
        self.assertIn("world's heights", str(stop.exception))
        with self.assertRaises(SystemExit) as stop:
            dem.contours_archive(self.out, d / "c", d / "c.pmtiles")
        self.assertIn("world's heights", str(stop.exception))
        # The archive as it was built is not refused.
        dem.refuse_filled(sharpen.open_archive(str(self.region)), "a slope archive")


class TestMain(unittest.TestCase):
    # Mutation: drop the `resolve()` comparison in `main`, and an output
    # directory that is the input's replaces it.
    def test_it_never_writes_over_its_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "nsw-5m.pmtiles"
            argv = [
                "margin_fill.py",
                "--region",
                "nsw",
                "--world",
                "w.pmtiles",
                "--heights",
                str(source),
                "--out",
                tmp,
            ]
            with (
                mock.patch.object(sys, "argv", argv),
                self.assertRaises(SystemExit) as stop,
            ):
                fill.main()
            self.assertIn("write over", str(stop.exception))

    # Mutation: leave the region id unchecked, and a mistyped one is a KeyError
    # traceback in place of a sentence.
    def test_an_unknown_region_is_a_sentence(self):
        argv = [
            "margin_fill.py",
            "--region",
            "nowhere",
            "--world",
            "w.pmtiles",
            "--heights",
            "h.pmtiles",
            "--out",
            "out",
        ]
        with (
            mock.patch.object(sys, "argv", argv),
            self.assertRaises(SystemExit) as stop,
        ):
            fill.main()
        self.assertIn("nowhere", str(stop.exception))


if __name__ == "__main__":
    unittest.main()
