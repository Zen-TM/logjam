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
import regions  # noqa: E402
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
    half a pixel at zoom z, centre to centre), so a smooth read of a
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
    def test_the_rectangles_are_the_ones_the_clients_route_by(self):
        cases = json.loads(CASES.read_text())["cases"]
        self.assertGreaterEqual(len(cases), 17)
        for c in cases:
            self.assertEqual(
                fill.claim_ranges(c["borders"], c["coverage"], c["top"]),
                [tuple(r) for r in c["ranges"]],
                c["name"],
            )

    # Mutation: change a vertex of NSW's border in regions.ts and leave the
    # fixture's: the claim the clients are held to is no longer NSW's.
    def test_the_fixtures_nsw_cases_are_nsws_declaration(self):
        nsw = regions.region("nsw")
        cases = [
            c
            for c in json.loads(CASES.read_text())["cases"]
            if c["name"].startswith("NSW's declared")
        ]
        self.assertEqual(len(cases), 3)
        for c in cases:
            self.assertEqual(c["borders"], nsw["borders"])
            self.assertEqual(c["coverage"], nsw["terrain"]["heights"]["coverage"])

    # Mutation: drop the `continue` on a ring with no rows in `claim_ranges`
    # (`if not rows`), and a ring outside the archive's coverage fails cutting
    # no rows into strips.
    def test_a_ring_outside_the_coverage_has_no_tiles(self):
        ring = [[10.0, 10.0], [10.1, 10.0], [10.1, 10.1], [10.0, 10.1]]
        self.assertEqual(fill.claim_ranges([ring], [50, 50, 51, 51], 10), [])

    # Mutation: make `cut_into_strips` close a strip at the first row whose
    # width changes, or let `CLAIM_STRIPS` stand for the number of rows: the
    # cut is no longer the cheapest, which the brute force below finds.
    def test_the_cut_is_the_cheapest_into_at_most_the_cap_strips(self):
        import itertools
        import random

        def cost(rows, cuts):
            bounds = [0, *cuts, len(rows)]
            total = 0
            for i, j in zip(bounds, bounds[1:]):
                run = rows[i:j]
                total += (max(r[2] for r in run) - min(r[1] for r in run) + 1) * (
                    run[-1][0] - run[0][0] + 1
                )
            return total

        rng = random.Random(7)
        checked = 0
        with mock.patch.object(fill, "CLAIM_STRIPS", 3):
            for _ in range(60):
                n = rng.randint(1, 8)
                y = 100
                rows = []
                for _ in range(n):
                    y += rng.choice([1, 1, 1, 2])
                    x0 = rng.randint(0, 20)
                    rows.append((y, x0, x0 + rng.randint(0, 20)))
                strips = fill.cut_into_strips(rows)
                self.assertLessEqual(len(strips), 3)
                got = sum((x1 - x0 + 1) * (y1 - y0 + 1) for x0, y0, x1, y1 in strips)
                best = min(
                    cost(rows, cuts)
                    for k in range(0, min(3, n))
                    for cuts in itertools.combinations(range(1, n), k)
                )
                self.assertEqual(got, best, rows)
                checked += 1
        self.assertEqual(checked, 60)

    # Mutation: set `CLAIM_STRIPS` to 100, and NSW's wiggly border is a
    # rectangle for each row of tiles: hundreds of map sources on Logjam GPS.
    def test_nsws_ring_is_at_most_the_cap_rectangles(self):
        nsw = regions.region("nsw")
        for top in (8, 10, 12, 13, 15):
            ranges = fill.claim_ranges(
                nsw["borders"], nsw["terrain"]["heights"]["coverage"], top
            )
            self.assertLessEqual(len(ranges), fill.CLAIM_STRIPS * len(nsw["borders"]))
        self.assertEqual(fill.CLAIM_STRIPS, 4)
        self.assertEqual(len(ranges), 4)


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
    # sixteen (set `frac` to 0): the plane is no longer reproduced at the zooms
    # below the world's deepest.
    def test_a_deeper_zoom_is_the_worlds_tiles_read_smoothly(self):
        get, asked = self.world()
        for z, x, y in ((10, 1000, 620), (12, 4003, 2481), (14, 16012, 9926)):
            window = fill.world_window(get, 9, z, x, y)
            np.testing.assert_allclose(window, ramp(z, x, y), atol=2e-2)
        # Only the world's own zoom was asked for.
        self.assertEqual({a[0] for a in asked}, {9})

    # Mutation: read with the straight-line weights alone (`(0, 1)`), and the
    # slope steps at every world pixel: the shading draws a grid.
    def test_the_slope_has_no_step_at_the_worlds_pixels(self):
        bumps = np.sin(np.arange(T) * 1.1)[None, :] * 20 + np.zeros((T, 1))

        def get(z, x, y):
            return bumps.astype(np.float32)

        window = fill.world_window(get, 9, 11, 2001, 1241)
        bend = np.abs(np.diff(window[100, 8:-8].astype(np.float64), 2)).max()
        # The straight lines bend by 5.6 m at a world pixel and nowhere else.
        self.assertLess(bend, 2.0)

    # Mutation: drop the bilinear read of what the spline leaves NaN, and a
    # strip beside ground the world lacks has no height though the world has.
    def test_beside_ground_the_world_lacks_it_is_still_filled(self):
        get, _ = self.world(missing={(9, 501, 310)})
        window = fill.world_window(get, 9, 10, 1001, 620)
        # Half a pixel from the missing tile's edge has no second neighbour.
        self.assertFalse(np.isnan(window[:, :-1]).any())
        np.testing.assert_allclose(
            window[:, :-1], ramp(10, 1001, 620)[:, :-1], atol=2e-2
        )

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
        # Past the fade (a few pixels here) it is the world's alone.
        world = fill.world_window(self.get, 9, 10, 1000, 620)
        np.testing.assert_array_equal(
            got[:, T // 2 + 8 :], snap(world)[:, T // 2 + 8 :]
        )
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


BLEND_CASES = CASES.with_name("terrain-blend.json")


def reach_rows(z, y):
    """The fade's length in pixels on each row of tile row `y`."""
    return fill.BLEND_METRES / dem.pixel_size_m(y * T, T, z)


def smooth(near):
    near = np.clip(near, 0, 1)
    return near * near * (3 - 2 * near)


class TestBlend(unittest.TestCase):
    """The region stands 30 m above a flat world as far as a global pixel
    column (or row) of zoom 15, so the height every filled pixel must have is
    known from its distance to that line."""

    Z, X, Y = 15, 30000, 20000
    WORLD, OFFSET = 100.0, 30.0

    def world(self, z, x, y):
        return np.full((T, T), self.WORLD, np.float32)

    def own(self, end_u=None, end_v=None, zoom=15):
        """The region's tiles: data west of global pixel column `end_u`, or
        north of row `end_v`, both of zoom 15."""

        def get(z, x, y):
            s = 2 ** (15 - zoom)
            u = x * T + np.arange(T)[None, :] + np.zeros((T, 1))
            v = y * T + np.arange(T)[:, None] + np.zeros((1, T))
            held = u * s < end_u if end_u is not None else v * s < end_v
            if not held.any():
                return None
            return np.where(held, self.WORLD + self.OFFSET, np.nan).astype(np.float32)

        return get

    def filled(self, get_own, x, y, z=15, ranges=None, top=13):
        return fill.blended_tile(
            get_own, get_own(z, x, y), self.world, top, ranges, z, x, y
        )

    # Mutations: read the region's pixels of the tile alone (no `get_own`, or
    # `nearest` over the middle square), and the tile past the data starts at
    # the world's height, 30 m under the column beside it; drop the smoothstep
    # or let the fade end elsewhere than `BLEND_METRES`, and a pixel in the
    # band is not this height.
    def test_the_fade_is_the_same_across_a_tile_edge(self):
        end = self.X * T + T - 20  # the data ends 20 px short of the tile's edge
        get = self.own(end_u=end)
        reach = reach_rows(self.Z, self.Y)[:, None]
        for x in (self.X, self.X + 1):
            u = x * T + np.arange(T)[None, :]
            distance = np.maximum(u - (end - 1), 0)
            want = self.WORLD + self.OFFSET * smooth(1 - distance / reach)
            np.testing.assert_allclose(self.filled(get, x, self.Y), want, atol=1e-3)
        self.assertGreater(reach.min(), 60)  # so the band does cross the edge

    # Mutation: read the region's tiles to the left and right alone (`for dy in
    # (0,)` in `blended_tile`), and the tile below the data starts at the
    # world's height.
    def test_the_fade_is_the_same_across_a_row_of_tiles(self):
        end = self.Y * T + T - 20
        get = self.own(end_v=end)
        for y in (self.Y, self.Y + 1):
            v = y * T + np.arange(T)[:, None]
            distance = np.maximum(v - (end - 1), 0)
            want = self.WORLD + self.OFFSET * smooth(
                1 - distance / reach_rows(self.Z, y)[:, None]
            )
            np.testing.assert_allclose(
                self.filled(get, self.X, y)[:, 0:1], want, atol=1e-3
            )

    # Mutation: take `BLEND_METRES` as a number of pixels, and the fade is
    # twice as long on the ground a zoom out.
    def test_the_fade_is_the_same_at_every_zoom(self):
        end = self.X * T + 40
        fine = np.concatenate(
            [self.filled(self.own(end_u=end), x, self.Y) for x in (self.X, self.X + 1)],
            axis=1,
        )
        coarse = self.filled(
            self.own(end_u=end, zoom=14), self.X // 2, self.Y // 2, z=14
        )
        # A z14 pixel against the mean of the two z15 pixels under it, along a
        # row: the fade is 30 m over some 120 px, so a pixel is under 0.4 m.
        pairs = (fine[0, 0::2] + fine[0, 1::2]) / 2
        np.testing.assert_allclose(coarse[0], pairs, atol=0.4)

    # Mutations: drop the `outside` term in `blend`, and the margin's last
    # pixel is still metres above the plain world tile beside it; measure to
    # the pixel rather than one short of it, and it is not exactly the world's.
    def test_the_fade_is_nothing_by_the_margins_outer_edge(self):
        end = self.X * T + 200
        # The claim is this z15 tile and no other: its edge is 56 px past the data.
        claim = [(self.X, self.Y, self.X, self.Y)]
        got = self.filled(self.own(end_u=end), self.X, self.Y, ranges=claim)
        row = got[128]
        self.assertEqual(row[199], self.WORLD + self.OFFSET)
        self.assertEqual(row[255], self.WORLD)
        self.assertTrue((np.diff(row[199:]) <= 1e-4).all())
        # And continuous where the data ends: no step of its own.
        self.assertLess(row[199] - row[200], 2.0)

    # Mutation: let each rectangle replace the claim so far (`inside =` for
    # `inside |=`), and two strips side by side fade as though one were all.
    def test_two_rectangles_side_by_side_have_no_edge_between_them(self):
        end = self.X * T + 200
        x, y = self.X, self.Y
        one = self.filled(self.own(end_u=end), x, y, ranges=[(x, y, x + 1, y)])
        two = self.filled(
            self.own(end_u=end), x, y, ranges=[(x, y, x, y), (x + 1, y, x + 1, y)]
        )
        np.testing.assert_array_equal(one, two)

    # Mutation: give a filled pixel the offset of its nearest region pixel
    # alone (`share = 0` in `blend`), and the step the region has and the world
    # does not is carried out across the margin, a cliff 100 px long.
    def test_a_cliff_meeting_the_edge_is_not_drawn_out_from_it(self):
        pad = 120
        at = np.arange(T + 2 * pad) - pad
        x, y = np.meshgrid(at, at)
        # The region steps 60 m up at row 128 where the world does not.
        own = np.where(x < 80, np.where(y < 128, 100.0, 160.0), np.nan)
        got = fill.blend(own, np.full(x.shape, 100.0), pad)
        steps = np.abs(np.diff(got, axis=0))
        # At the join it is the region's step, so the two surfaces meet.
        self.assertGreater(steps[127, 80], 55)
        # Ten pixels out, and farther, hardly any of it is left.
        self.assertLess(steps[:, 90].max(), 4.0)
        self.assertLess(steps[:, 100:].max(), 2.0)

    # Mutation: change the rule or `BLEND_METRES` here or in `blendHeights`
    # (frontend/src/components/map/terrainBlend.ts) alone.
    def test_it_is_the_rule_logjam_webs_3d_terrain_draws(self):
        shared = json.loads(BLEND_CASES.read_text())
        self.assertEqual(fill.BLEND_METRES, shared["blendMetres"])
        cases = shared["cases"]
        self.assertGreaterEqual(len(cases), 3)
        for case in cases:
            pad = case["pad"]
            at = np.arange(T + 2 * pad) - pad
            x, y = np.meshgrid(at, at)
            own = np.full(x.shape, np.nan)
            for r in case["region"]:
                held = (x >= r["x0"]) & (x < r["x1"]) & (y >= r["y0"]) & (y < r["y1"])
                own[held] = (r["height"] + r["kx"] * x + r["ky"] * y)[held]
            w = case["world"]
            got = fill.blend(own, w["height"] + w["kx"] * x + w["ky"] * y, pad)
            self.assertGreaterEqual(len(case["expect"]), 6, case["name"])
            for px, py, want in case["expect"]:
                self.assertAlmostEqual(
                    float(got[py, px]), want, 2, f"{case['name']} at {px},{py}"
                )


class TestTemplateWorld(unittest.TestCase):
    URL = "https://world.test/{z}/{x}/{y}.png"
    PNG = b"\x89PNG-a tile"

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.world = fill.open_world(self.URL, Path(self.dir.name))
        self.asked = []

    def answer(self, *replies):
        replies = list(replies)

        def get(url, timeout):
            self.asked.append(url)
            reply = replies.pop(0) if len(replies) > 1 else replies[0]
            if isinstance(reply, Exception):
                raise reply
            return mock.Mock(content=reply)

        return mock.patch.object(fill.requests, "get", get)

    # Mutations: drop the retry loop, and one reset connection stops the run;
    # never read the cache, and every tile is fetched again.
    def test_a_tile_is_retried_then_kept(self):
        with self.answer(fill.requests.ConnectionError("reset"), self.PNG):
            with mock.patch.object(fill.time, "sleep"):
                self.assertEqual(self.world.get(13, 7, 5), self.PNG)
            self.assertEqual(self.world.get(13, 7, 5), self.PNG)
        self.assertEqual(self.asked, ["https://world.test/13/7/5.png"] * 2)
        self.assertEqual(self.world.header()["max_zoom"], 13)

    # Mutations: cut the claim at the detail zoom, and it is not the clients'
    # any more; read the heights at the claim's, and the margin is coarser than
    # the tiles a map draws beside it.
    def test_the_zooms_are_the_ones_the_world_declares(self):
        with mock.patch.dict(os.environ, {"SIM_REGIONS": "1"}):
            shade = regions.world()["terrain"]["hillshade"]
        self.assertEqual(self.world.header()["max_zoom"], shade["maxzoom"])
        self.assertEqual(fill.detail_zoom(self.world), shade["onlineMaxzoom"])

    # Mutations: return None once the attempts are spent, and the archive has
    # a hole where the tile was; keep whatever answered, and an error page is
    # read as a tile from then on.
    def test_a_tile_that_cannot_be_had_stops_the_run(self):
        for reply in (fill.requests.ConnectionError("down"), b"<Error/>"):
            with self.answer(reply), mock.patch.object(fill.time, "sleep"):
                with self.assertRaises(RuntimeError) as stop:
                    self.world.get(13, 1, 2)
            self.assertIn("/13/1/2.png", str(stop.exception))
        self.assertEqual(len(self.asked), 2 * fill.ATTEMPTS)
        self.assertEqual(list(Path(self.dir.name).rglob("*.png")), [])


def tile_of(features, values, extent=4096):
    """A vector tile of one `contours` layer: (value index, geometry) features."""
    f = fill._field
    body = f(1, b"contours")
    for index, geometry in features:
        body += f(
            2, f(2, fill._varint(0) + fill._varint(index)) + f(3, 2) + f(4, geometry)
        )
    body += f(3, b"elev") + b"".join(f(4, f(4, v)) for v in values)
    return f(3, body + f(5, extent) + f(15, 2))


def lines_of(tile):
    """(elev, geometry) of each feature of a tile, in order."""
    ((_, layer),) = list(fill._fields(tile))
    parts = list(fill._fields(layer))
    values = [dict(fill._fields(v))[4] for n, v in parts if n == 4]
    out = []
    for n, v in parts:
        if n == 2:
            f = dict(fill._fields(v))
            out.append((values[f[2][1]], f[4]))
    return out


class TestMergeTiles(unittest.TestCase):
    # Mutations: append the strip's features with their own value indexes, and
    # they read the region's heights; join the two tiles' bytes, and there are
    # two layers of one name, of which a client draws one.
    def test_the_regions_lines_stand_and_the_strips_keep_their_heights(self):
        region = tile_of([(0, b"aa"), (1, b"bb")], [710, 720])
        strip = tile_of([(0, b"cc")], [650])
        merged = fill.merge_tiles(region, strip)
        self.assertEqual(lines_of(merged), [(710, b"aa"), (720, b"bb"), (650, b"cc")])
        # The region's own layer is a prefix, byte for byte.
        ((_, mine),) = list(fill._fields(region))
        ((_, both),) = list(fill._fields(merged))
        self.assertTrue(both.startswith(mine))

    # Mutation: drop the extent test, and the strip's lines are drawn at the
    # wrong scale in the region's tile.
    def test_a_tile_of_another_shape_is_refused(self):
        with self.assertRaises(ValueError):
            fill.merge_tiles(tile_of([], [1]), tile_of([], [1], extent=512))


class TestStripHeights(unittest.TestCase):
    Z, X, Y = 15, 30000, 20000

    def strip(self, built, filled=None, world=500.0, ranges=None):
        def reader(tiles):
            made = mock.Mock()
            made.get = lambda z, x, y: (
                png(tiles[(x, y)], z=z) if (x, y) in tiles else None
            )
            return made

        claim = ranges or [(self.X - 1, self.Y, self.X + 1, self.Y)]
        return fill.StripHeights(
            reader(built),
            reader(filled or {}),
            lambda z, x, y: np.full((T, T), world, np.float32),
            13,
            claim,
            15,
        )

    def read(self, strip, x=None):
        data = strip.get(15, self.X if x is None else x, self.Y)
        return None if data is None else decode(data)

    # Mutations: keep the region's whole tile (no `keep`), and every line of
    # the region is drawn twice; drop the overlap, and a gap is left between
    # its lines and the strip's; look at the tile alone, and a tile whose data
    # ends at its edge has no overlap.
    def test_it_is_the_missing_ground_and_a_little_of_the_regions(self):
        half = np.full((T, T), 800.0, np.float32)
        half[:, 100:] = np.nan
        eased = half.copy()
        eased[:, 100:] = 650.0
        full = np.full((T, T), 800.0, np.float32)
        at = (self.X, self.Y)
        got = self.read(self.strip({at: half}, {at: eased}))
        m = fill.OVERLAP_PX
        # A row away from the tile's top and bottom, past which there is no data.
        self.assertTrue(np.isnan(got[128, m : 100 - m]).all())
        self.assertTrue((got[128, 100 - m : 100] == 800).all())
        self.assertTrue((got[128, 100:] == 650).all())
        # A whole tile beside one with no data: its edge alone.
        got = self.read(self.strip({at: full, (self.X - 1, self.Y): full}))
        self.assertTrue(np.isnan(got[m:-m, : T - m]).all())
        self.assertFalse(np.isnan(got[:, T - m :]).any())

    # Mutations: read the filled archive alone, and ground past the heights'
    # claim has no line; read the world first and always, and the strip does
    # not follow the blend.
    def test_it_is_the_filled_height_or_past_the_fill_the_worlds(self):
        self.assertTrue((self.read(self.strip({})) == 500).all())

    # Mutations: drop `grid > 0`, and the sea floor is contoured; answer any
    # zoom or any tile, and lines are cut outside the contour claim.
    def test_it_holds_no_sea_and_nothing_outside_the_claim(self):
        self.assertIsNone(self.read(self.strip({}, world=-20.0)))
        strip = self.strip({})
        self.assertIsNone(self.read(strip, self.X + 2))
        self.assertIsNone(strip.get(14, self.X // 2, self.Y // 2))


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
        # A tile of the region's own far outside the claim (a ring cut short of
        # the data): the fill keeps it as it is.
        self.far = (self.ZR, x - 40, y)
        self.far_png = png(snap(ramp(self.ZR, x - 40, y)))
        region_rows.append((*self.far, self.far_png))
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

    def run_fill(self, jobs=1, kind="heights", source=None, out=None, declared=None):
        return fill.fill_archive(
            kind,
            str(source or self.region),
            str(self.world),
            out or self.out,
            self.borders,
            self.coverage,
            jobs,
            declared,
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

    def deeper_world(self):
        """The world read to z10 for heights while its claim is cut at z9: the
        two zooms of a `TemplateWorld`. Its z10 is 50 m above the plane."""
        world = mock.Mock()
        world.header.return_value = {"max_zoom": self.TOP, "detail_zoom": self.ZR}
        world.get = lambda z, x, y: png(ramp(z, x, y) + 50.0 * (z == self.ZR), z=z)
        return mock.patch.object(fill, "open_world", return_value=world)

    # Mutations: read the heights at the claim's zoom (`header()["max_zoom"]`
    # for `detail_zoom` in `_open`), and the margin is the plane, coarser than
    # what a map draws beside it; cut the claim at `detail_zoom` in
    # `fill_archive`, and the margin stops at the region's own z10 tile.
    def test_the_heights_are_read_deeper_than_the_claim_is_cut(self):
        with self.deeper_world():
            self.run_fill()
        _, found = self.tiles()
        x, y = self.TILE
        self.assertEqual(
            {k for k in found if k[0] == 10},
            {(10, a, b) for a in (x, x + 1) for b in (y, y + 1)},
        )
        # The row furthest from the region's data, past the blend.
        np.testing.assert_array_equal(
            decode(found[(10, x, y + 1)])[-1], snap(ramp(10, x, y + 1) + 50.0)[-1]
        )

    # Mutation: hand `StripHeights` the claim's zoom in `fill_contours`, and
    # the strip's lines are cut from coarser heights than the margin's.
    def test_the_contour_strip_reads_the_same_zoom(self):
        class Made(Exception):
            pass

        region = str(self.region)
        with self.deeper_world():
            with mock.patch.object(fill, "StripHeights", side_effect=Made) as strip:
                with self.assertRaises(Made):
                    fill.fill_contours(
                        region,
                        region,
                        region,
                        "world",
                        self.out,
                        self.borders,
                        self.coverage,
                        {},
                        self.TOP,
                    )
        self.assertEqual(strip.call_args.args[3], self.ZR)

    # Mutation: fill from anything but the world's archive, and a margin pixel
    # is not the world's height there.
    def test_a_margin_pixel_is_the_worlds_height_there(self):
        self.run_fill()
        _, found = self.tiles()
        x, y = self.TILE
        # The tile below the region's, one the region has no tile for: the
        # world's plane at this zoom, to the archive's quarter metre.
        # Its first rows are eased into the region's, 2 m higher (`blend`).
        got = decode(found[(10, x, y + 1)])
        np.testing.assert_allclose(got[8:], snap(ramp(10, x, y + 1))[8:], atol=0.13)
        self.assertGreater((got[0] - ramp(10, x, y + 1)[0]).mean(), 1.0)
        # Where the region's coarse tile has a height it stands; elsewhere it
        # is the world's tile at the world's own zoom.
        coarse = decode(found[(9, x // 2, y // 2)])
        self.assertTrue((coarse[: T // 2, : T // 2] == 1123.0).all())
        np.testing.assert_array_equal(
            coarse[T // 2 + 8 :, :], snap(ramp(9, x // 2, y // 2))[T // 2 + 8 :, :]
        )

    # Mutation: drop the `margin` key from the metadata in `fill_archive`, and
    # the archive does not say it is filled, so a slope or contours is cut
    # from it; or let the world's attribution into `attribution`, and the
    # region's own line names the world even where nothing is filled
    # (`area_export.margin_credit` says where the world is named).
    def test_it_says_it_is_filled_and_keeps_the_regions_attribution(self):
        self.run_fill()
        reader, _ = self.tiles()
        meta = reader.metadata()
        self.assertIn(dem.MARGIN_KEY, meta)
        self.assertEqual(meta["attribution"], "Elevation: the region's own survey.")
        self.assertEqual((meta["minzoom"], meta["maxzoom"]), ("9", "10"))
        west, north = dem.tile_lonlat(500, 310, 9)
        east, south = dem.tile_lonlat(501, 311, 9)
        got = [float(v) for v in meta["bounds"].split(",")]
        # The claim's, grown to take in the region's own tile past it.
        far_west, _ = dem.tile_lonlat(self.far[1], self.far[2], self.far[0])
        self.assertLessEqual(got[0], far_west + 1e-6)
        self.assertLessEqual(got[1], south + 1e-6)
        self.assertGreaterEqual(got[2], east - 1e-6)
        self.assertGreaterEqual(got[3], north - 1e-6)

    # Mutation: write only the claim's tiles (drop the loop over `all_tiles` in
    # `fill_archive`), and a tile of the region's own that lies past the claim
    # is dropped without a word.
    def test_a_tile_of_the_regions_past_the_claim_is_kept_as_it_is(self):
        count = self.run_fill()
        reader = sharpen.open_archive(str(self.out))
        self.assertEqual(reader.get(*self.far), self.far_png)
        # The claim's five tiles and the one past it, each written once.
        self.assertEqual(count, 6)

    # Mutation: drop the `refuse_filled` call from `fill_archive`, and an
    # archive that is already filled is accepted: its fully valid tiles copy as
    # bytes, so a margin from an older world survives under a newer one.
    def test_a_filled_archive_is_not_filled_again(self):
        self.run_fill()
        again = Path(self.dir.name) / "again" / "simnz-heights.pmtiles"
        with self.assertRaises(SystemExit) as stop:
            self.run_fill(source=self.out, out=again)
        self.assertIn("as it was built", str(stop.exception))
        self.assertFalse(again.exists())

    # Mutation: drop either `refuse_filled` call in `fill_contours`, and a strip
    # is merged into an archive that has one, or masked by filled heights.
    def test_a_strip_is_not_added_twice_or_masked_by_filled_heights(self):
        self.run_fill()
        d = Path(self.dir.name)
        for source, built in ((self.out, self.region), (self.region, self.out)):
            with self.assertRaises(SystemExit) as stop:
                fill.fill_contours(
                    str(source),
                    str(built),
                    str(self.out),
                    str(self.world),
                    d / "c.pmtiles",
                    self.borders,
                    self.coverage,
                    {},
                    self.TOP,
                )
            self.assertIn("as it was built", str(stop.exception))

    # Mutation: drop the `declared` comparison in `fill_archive`, and a fill
    # cut at the world archive's zoom is read by clients that cut the claim at
    # another: ground blank or drawn twice.
    def test_a_world_that_stops_where_the_declaration_does_not_say_is_refused(self):
        for declared in ([13], [9, 13], [13, 9]):
            with self.assertRaises(SystemExit) as stop:
                self.run_fill(declared=declared)
            self.assertIn("z9", str(stop.exception))
            self.assertFalse(self.out.exists())
        self.run_fill(declared=[9, 9])
        self.assertTrue(self.out.exists())

    # Mutation: wrap the paths in `Path` in `fill_archive`/`_open` again, and an
    # `s3://` key reaches `open_archive` as `s3:/bucket/key`, which opens a
    # local file of that name.
    def test_an_s3_key_reaches_open_archive_whole(self):
        opened = []

        def record(path):
            opened.append(path)
            raise RuntimeError("stop")

        with mock.patch.object(sharpen, "open_archive", record):
            with self.assertRaises(RuntimeError):
                fill.fill_archive(
                    "heights",
                    "s3://topo-bucket/master/dem/nsw-5m.pmtiles",
                    "s3://topo-bucket/master/dem/world.pmtiles",
                    Path("out"),
                    self.borders,
                    self.coverage,
                )
        self.assertEqual(opened, ["s3://topo-bucket/master/dem/nsw-5m.pmtiles"])
        # The world's key is passed on whole too.
        opened.clear()
        real = sharpen.open_archive

        def own_then_record(path):
            if path.startswith("s3://"):
                opened.append(path)
                raise RuntimeError("stop")
            return real(path)

        with mock.patch.object(sharpen, "open_archive", own_then_record):
            with self.assertRaises(RuntimeError):
                fill.fill_archive(
                    "heights",
                    str(self.region),
                    "s3://topo-bucket/master/dem/world.pmtiles",
                    Path("out"),
                    self.borders,
                    self.coverage,
                )
        self.assertEqual(opened, ["s3://topo-bucket/master/dem/world.pmtiles"])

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

    # Mutation: invert the test in `refuse_filled` (`MARGIN_KEY not in`), and
    # every archive prod builds today, which has no `margin` metadata, is
    # refused: no slope and no contours can be cut again.
    def test_an_archive_with_no_margin_is_cut_from_as_before(self):
        d = Path(self.dir.name)
        for cut in (
            lambda: dem.build_slope(self.region, d / "s.pmtiles", d / "w", 1),
            lambda: dem.contours_archive(self.region, d / "c", d / "c.pmtiles"),
        ):
            try:
                cut()
            except SystemExit as stop:
                # The cut may stop for what the stubbed GDAL cannot do, never
                # for the margin.
                self.assertNotIn("world's heights", str(stop))
            except Exception:  # noqa: BLE001 - past the refusal is all this asks
                pass


class TestMain(unittest.TestCase):
    """`main` against a made-up region and world, so no archive is opened."""

    ARCHIVE = {
        "archivePath": "master/dem/simnz-heights.pmtiles",
        "coverage": [0, 0, 1, 1],
        "margin": True,
    }
    REGION = {
        "id": "simnz",
        "borders": [[[0, 0], [1, 0], [1, 1], [0, 1]]],
        "terrain": {
            "heights": ARCHIVE,
            "slope": {**ARCHIVE, "archivePath": "m/slope.pmtiles"},
        },
    }
    WORLD = {
        "terrain": {
            "heights": {"sampleZoom": 13},
            "hillshade": {"maxzoom": 13},
            "slope": {"maxzoom": 13},
        }
    }

    def run_main(self, argv, region=None, world=None, every=None):
        calls = []

        def fake(
            kind, source, world_path, target, borders, coverage, jobs, declared, cache
        ):
            calls.append((kind, source, world_path, target, declared))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"x")
            return 1

        with (
            mock.patch.object(sys, "argv", ["margin_fill.py", *argv]),
            mock.patch.object(regions, "region", lambda _id: region or self.REGION),
            mock.patch.object(regions, "world", lambda: world or self.WORLD),
            mock.patch.object(regions, "REGIONS", every or [region or self.REGION]),
            mock.patch.object(fill, "fill_archive", fake),
        ):
            fill.main()
        return calls

    # Mutation: drop the `resolve()` comparison in `fill_region`, and an
    # output directory that is the input's replaces it.
    def test_it_never_writes_over_its_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "simnz-heights.pmtiles"
            with self.assertRaises(SystemExit) as stop:
                self.run_main(
                    [
                        "--region",
                        "simnz",
                        "--world",
                        "w.pmtiles",
                        "--heights",
                        str(source),
                        "--out",
                        tmp,
                    ]
                )
            self.assertIn("write over", str(stop.exception))

    # Mutation: read `--heights` as a `Path` again (`type=Path` on the
    # argument), and a key reaches the fill as `s3:/b/...`, which
    # `open_archive` opens as a local file.
    def test_an_s3_source_is_a_key_not_a_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = self.run_main(
                [
                    "--region",
                    "simnz",
                    "--world",
                    "s3://b/world.pmtiles",
                    "--heights",
                    "s3://b/master/dem/simnz-heights.pmtiles",
                    "--out",
                    tmp,
                ]
            )
            self.assertEqual(calls[0][1], "s3://b/master/dem/simnz-heights.pmtiles")
            self.assertEqual(calls[0][2], "s3://b/world.pmtiles")
            self.assertEqual(calls[0][3], Path(tmp) / "simnz-heights.pmtiles")

    # Mutation: leave the region id unchecked, and a mistyped one is a KeyError
    # traceback in place of a sentence.
    def test_an_unknown_region_is_a_sentence(self):
        with (
            mock.patch.object(
                sys,
                "argv",
                [
                    "margin_fill.py",
                    "--region",
                    "nowhere",
                    "--world",
                    "w.pmtiles",
                    "--heights",
                    "h.pmtiles",
                    "--out",
                    "out",
                ],
            ),
            self.assertRaises(SystemExit) as stop,
        ):
            fill.main()
        self.assertIn("nowhere", str(stop.exception))

    # Mutation: drop the `margin` test in `fill_region`, and an archive nobody
    # declared filled is written filled: the clients, which read the
    # declaration, route it as the region's own data only.
    def test_an_archive_not_declared_filled_is_refused(self):
        bare = {
            **self.REGION,
            "terrain": {"heights": {**self.ARCHIVE, "margin": False}},
        }
        with (
            tempfile.TemporaryDirectory() as tmp,
            self.assertRaises(SystemExit) as stop,
        ):
            self.run_main(
                [
                    "--region",
                    "simnz",
                    "--world",
                    "w",
                    "--heights",
                    "h.pmtiles",
                    "--out",
                    tmp,
                ],
                region=bare,
            )
        self.assertIn("margin: true", str(stop.exception))

    # Mutation: drop the world-heights test in `fill_region`, and prod's world,
    # which declares none, is "filled" from whatever archive was named.
    def test_a_world_with_no_heights_is_refused(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            self.assertRaises(SystemExit) as stop,
        ):
            self.run_main(
                [
                    "--region",
                    "simnz",
                    "--world",
                    "w",
                    "--heights",
                    "h.pmtiles",
                    "--out",
                    tmp,
                ],
                world={"terrain": {}},
            )
        self.assertIn("no heights", str(stop.exception))

    # Mutation: pass no `declared` zooms from `fill_region`, and the world's
    # zoom is never held to the declaration.
    def test_the_declared_zooms_are_the_worlds_heights_and_tiers(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = self.run_main(
                [
                    "--region",
                    "simnz",
                    "--world",
                    "w",
                    "--heights",
                    "h.pmtiles",
                    "--out",
                    tmp,
                ]
            )
        self.assertEqual(calls[0][4], [13, 13, 13])

    # Mutation: read the archives from the wrong place or fill only the first
    # region in `--all`, and a refill after the world changes leaves a region's
    # old margin.
    def test_all_fills_every_declared_region_from_one_directory(self):
        other = {
            **self.REGION,
            "id": "simutah",
            "terrain": {
                "heights": {
                    **self.ARCHIVE,
                    "archivePath": "master/dem/simutah-heights.pmtiles",
                }
            },
        }
        unfilled = {
            "id": "nsw",
            "terrain": {"heights": {"archivePath": "master/dem/nsw.pmtiles"}},
        }
        with tempfile.TemporaryDirectory() as tmp:
            region_by_id = {r["id"]: r for r in (self.REGION, other, unfilled)}
            calls = []
            with (
                mock.patch.object(
                    sys,
                    "argv",
                    [
                        "margin_fill.py",
                        "--all",
                        "--world",
                        "w",
                        "--in",
                        "/built",
                        "--out",
                        tmp,
                    ],
                ),
                mock.patch.object(regions, "region", lambda i: region_by_id[i]),
                mock.patch.object(regions, "world", lambda: self.WORLD),
                mock.patch.object(regions, "REGIONS", list(region_by_id.values())),
                mock.patch.object(
                    fill,
                    "fill_archive",
                    lambda *a: (
                        calls.append(a)
                        or (
                            Path(a[3]).parent.mkdir(parents=True, exist_ok=True),
                            Path(a[3]).write_bytes(b"x"),
                            1,
                        )[2]
                    ),
                ),
            ):
                fill.main()
        self.assertEqual(
            sorted((c[0], c[1]) for c in calls),
            [
                ("heights", "/built/simnz-heights.pmtiles"),
                ("heights", "/built/simutah-heights.pmtiles"),
                ("slope", "/built/slope.pmtiles"),
            ],
        )

    # Mutations: fill the slope of a world that declares none, or contours
    # without the heights they are cut from or a world that draws contours.
    def test_it_fills_only_what_the_world_has(self):
        contours = {**self.ARCHIVE, "archivePath": "m/contours.pmtiles"}
        region = {
            **self.REGION,
            "contourSpec": {},
            "terrain": {**self.REGION["terrain"], "contours": contours},
        }
        world = {"terrain": {**self.WORLD["terrain"], "slope": None}}
        base = ["--region", "simnz", "--world", "w/{z}/{x}/{y}", "--out", "out"]
        for argv, why in (
            (["--slope", "a/s.pmtiles"], "no slope"),
            (["--contours", "a/c.pmtiles"], "--heights too"),
            (["--heights", "a/h.pmtiles", "--contours", "a/c.pmtiles"], "no contours"),
        ):
            with self.assertRaises(SystemExit) as stop:
                self.run_main(base + argv, region=region, world=world)
            self.assertIn(why, str(stop.exception))

    # Mutation: name contours first in `main`'s given archives, or cut the strip
    # from the as-built heights, and there is no filled archive to cut it from.
    def test_the_contours_follow_the_heights_they_are_cut_from(self):
        contours = {**self.ARCHIVE, "archivePath": "m/contours.pmtiles"}
        region = {
            **self.REGION,
            "contourSpec": {},
            "terrain": {**self.REGION["terrain"], "contours": contours},
        }
        world = {"terrain": {**self.WORLD["terrain"], "contours": {"maxzoom": 12}}}
        cut = []

        def fake(source, built, filled, _world, target, _b, _c, _spec, top, _cache):
            self.assertTrue(Path(filled).exists(), "cut before the fill")
            cut.append((source, built, filled, target, top))
            target.write_bytes(b"x")
            return 1

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(fill, "fill_contours", fake),
            mock.patch.object(dem, "need_pmtiles"),
        ):
            calls = self.run_main(
                [
                    "--region",
                    "simnz",
                    "--world",
                    "w/{z}/{x}/{y}",
                    "--out",
                    tmp,
                    "--contours",
                    "a/contours.pmtiles",
                    "--heights",
                    "a/h.pmtiles",
                ],
                region=region,
                world=world,
            )
        self.assertEqual([c[0] for c in calls], ["heights"])
        self.assertEqual(
            cut,
            [
                (
                    "a/contours.pmtiles",
                    "a/h.pmtiles",
                    f"{tmp}/h.pmtiles",
                    Path(tmp) / "contours.pmtiles",
                    12,
                )
            ],
        )

    # Mutation: drop the `need_pmtiles` call in `fill_region`, and a machine
    # without the binary finds out after every heights tile is written.
    def test_a_missing_pmtiles_binary_stops_it_before_any_fill(self):
        contours = {**self.ARCHIVE, "archivePath": "m/contours.pmtiles"}
        region = {
            **self.REGION,
            "contourSpec": {},
            "terrain": {**self.REGION["terrain"], "contours": contours},
        }
        world = {"terrain": {**self.WORLD["terrain"], "contours": {"maxzoom": 12}}}
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(dem.shutil, "which", lambda _: None),
        ):
            with self.assertRaises(SystemExit) as stop:
                self.run_main(
                    [
                        "--region",
                        "simnz",
                        "--world",
                        "w/{z}/{x}/{y}",
                        "--out",
                        tmp,
                        "--heights",
                        "a/h.pmtiles",
                        "--contours",
                        "a/c.pmtiles",
                    ],
                    region=region,
                    world=world,
                )
            self.assertIn("pmtiles", str(stop.exception))
            self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
