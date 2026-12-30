"""The public LiDAR blocks (build_lidar_blocks.py).

The `Real` tests build whole blocks from made-up GeoTIFFs in a stored ZIP, so
they need GDAL and skip on a host without it; the `topo-e2e` job runs this file
in the worker image (infra/scripts/check-required-checks.py requires it there).
They build z14 blocks, one unit each, so a block takes seconds, not minutes.

Mutations that turn each red are named on its class.
"""

import json
import math
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import _native_stub  # noqa: F401,E402

import build_lidar_blocks as lb  # noqa: E402
import build_nsw_dem as dem  # noqa: E402
import sharpen  # noqa: E402

_REAL_GDAL = not _native_stub.is_stubbed("osgeo")

PAGE = """<html><h4>Spatial Reference</h4><b>EPSG Code:</b> {epsg}<br>
Data Capture Start Date:</b> 2018-04-02<br> Data Capture End Date: 2018-05-01
<p>an accuracy of 0.3m (95% Confidence Interval) vertical</p>
<p>Licence: applied the Creative Commons Attribution {version} Australia
Licence. asserts the right to be attributed in the following manner:&copy;
Department Finance, Services and Innovation. Additional terms</p></html>"""


def cat_of(*tiles):
    """A catalogue of (name, survey, res, captured, bbox, crc) tiles."""
    return {
        "surveys": {
            s: {"name": s, "res": r, "captured": c, "licence": "cc-by-4"}
            for _, s, r, c, _, _ in tiles
        },
        "tiles": {
            n: {"survey": s, "bbox": list(b), "crc": crc, "zip": "a.zip", "path": n}
            for n, s, _, _, b, crc in tiles
        },
        "extracted": ["December 2026"],
    }


# Mutations: leave the tile list, the CRC or the licence out of `made_of` in `plan` (a
# changed input keeps its old path, which is served as immutable), hash every
# tile of the catalogue (one new tile rebuilds the state), or sort surveys by
# date before cell size in `survey_order`.
class TestPlan(unittest.TestCase):
    here = ("a", "A", 2, "201804", (150.30, -33.73, 150.32, -33.71), 1)
    far = ("f", "F", 2, "201804", (151.50, -32.00, 151.52, -31.98), 2)

    def revs(self, *tiles):
        return {k: b["rev"] for k, b in lb.plan(cat_of(*tiles), [1]).items()}

    def test_a_rev_changes_only_where_an_input_does(self):
        before = self.revs(self.here, self.far)
        self.assertEqual(before, self.revs(self.here, self.far))
        new = ("n", "N", 2, "202107", (150.30, -33.73, 150.32, -33.71), 3)
        after = self.revs(self.here, self.far, new)
        near = dem.lonlat_to_tile(150.31, -33.72, 12)
        away = dem.lonlat_to_tile(151.51, -31.99, 12)
        self.assertNotEqual(before[near], after[near])
        self.assertEqual(before[away], after[away])
        relicensed = cat_of(self.here, self.far)
        relicensed["surveys"]["A"]["licence"] = "cc-by-3-au"
        self.assertNotEqual(before[near], lb.plan(relicensed, [1])[near]["rev"])
        repacked = self.here[:-1] + (9,)
        self.assertNotEqual(before[near], self.revs(repacked, self.far)[near])
        filled = lb.plan(cat_of(self.here, self.far), [2])
        self.assertNotEqual(before[near], filled[near]["rev"])

    def test_a_block_with_any_1_m_ground_is_z17(self):
        fine = ("o", "O", 1, "201501", (150.31, -33.72, 150.311, -33.719), 4)
        blocks = lb.plan(cat_of(self.here, self.far, fine), [1])
        self.assertEqual(blocks[dem.lonlat_to_tile(150.31, -33.72, 12)]["zmax"], 17)
        self.assertEqual(blocks[dem.lonlat_to_tile(151.51, -31.99, 12)]["zmax"], 16)

    def test_finer_wins_then_newer(self):
        surveys = cat_of(
            ("a", "old1", 1, "201501", (0, 0, 1, 1), 1),
            ("b", "new2", 2, "202101", (0, 0, 1, 1), 1),
            ("c", "old2", 2, "201101", (0, 0, 1, 1), 1),
        )["surveys"]
        self.assertEqual(
            sorted(surveys, key=lambda k: lb.survey_order(surveys, k)),
            ["old1", "new2", "old2"],
        )


# Mutations: move the survey the fit says is ahead (flip `apart`'s sign), let a
# one-window pair outrank an eight-window one (drop the sort), ignore the
# capture month where nothing shows a step, or the datum a survey's tiles state.
class TestDatum(unittest.TestCase):
    def pair(self, a, b, north, windows=8):
        return {
            "a": a,
            "b": b,
            "east": north / 3,
            "north": north,
            "windows": windows,
        }

    def offsets(self, captured, *pairs):
        surveys = {k: {"captured": v} for k, v in captured.items()}
        got = lb.datum_offsets(list(pairs), surveys)
        self.assertTrue(all(v == lb.DATUM_SHIFT for v in got.values()))
        return sorted(got)

    def test_a_step_says_which_is_older_whatever_the_dates(self):
        got = self.offsets(
            {"new": "201904", "late": "201907", "mid": "201705", "too": "201804"},
            self.pair("new", "late", 1.43),
            self.pair("mid", "new", -1.4),
            self.pair("new", "too", 0.2),
            self.pair("too", "late", 0.0, windows=1),  # outvoted
        )
        self.assertEqual(got, ["late", "mid"])

    def test_with_no_step_the_capture_month_decides(self):
        got = self.offsets(
            {"a": "201510", "b": "201704", "c": "201804", "d": "201901", "e": "201108"},
            self.pair("a", "b", 0.1),
            self.pair("c", "d", 0.3),
            {"a": "e", "b": "c", "step_m": 0.1},  # nothing to fit
        )
        self.assertEqual(got, ["a", "b", "e"])

    # Mutation: judge a pair by its distance alone: a datum left wrong between
    # two surveys that are 0.2 m apart the other way passes.
    def test_a_wrong_datum_fails_the_check_though_it_is_near(self):
        self.assertTrue(lb.misplaced({"east": 0.42, "north": 1.24}))
        self.assertFalse(lb.misplaced({"east": 0.58, "north": -1.16}))
        self.assertTrue(lb.misplaced({"east": 1.5, "north": -0.5}))

    def test_a_survey_whose_tiles_say_gda2020_is_never_moved(self):
        new = "New 202507 1m GDA2020 z56"
        got = self.offsets({new: "202507", "a": "201505"}, self.pair(new, "a", 0.3))
        self.assertEqual(got, ["a"])


# Mutation: close a gap of any width (the 5 m fill would be drawn over).
class TestSlivers(unittest.TestCase):
    def test_only_narrow_gaps_are_closed(self):
        nan = np.nan
        wide = [nan] * 13
        row = np.array([[1, nan, 3, nan, nan, 6, *wide, 10, nan]])
        np.testing.assert_allclose(
            lb.close_slivers(row, 12), [[1, 2, 3, 4, 5, 6, *wide, 10, nan]]
        )


# Mutation: take ids from `np.roll` on the unit alone: it wraps, and the west
# edge is credited to the survey on the east one, 2 km off.
class TestBridgedSurvey(unittest.TestCase):
    def test_a_bridged_pixel_takes_a_neighbours_survey(self):
        def warp(path, bounds, wide, resampling):
            grid = np.full((wide, wide), np.nan, np.float32)
            m = (wide - 2048) // 2
            columns = {
                "a": slice(0, m),  # the margin west of the unit only
                "b": slice(m + 2, m + 100),
                "c": slice(wide - m - 8, wide),
            }[path]
            grid[:, columns] = 100
            return grid

        keys = ["a", "b", "c"]
        boxes = {k: [(-180, -90, 180, 90)] for k in keys}
        with mock.patch.object(sharpen, "_warp", warp):
            _, _, won = lb.composite(
                keys, dict(zip(keys, keys)), boxes, {k: {"res": 1} for k in keys},
                *(15000, 9800, 17),
            )  # fmt: skip
        self.assertEqual(int(won[1000, 0]), 1)


# Mutation: default a licence in `parse_metadata` when the page names none, or
# names one that is not a Creative Commons Attribution version listed.
class TestMetadata(unittest.TestCase):
    def test_reads_licence_and_dates(self):
        got = lb.parse_metadata(PAGE.format(epsg=28356, version="3.0"))
        self.assertEqual(got["licence"], "cc-by-3-au")
        self.assertEqual((got["start"], got["end"]), ("2018-04-02", "2018-05-01"))
        self.assertEqual(got["epsg"], "28356")
        self.assertTrue(got["holder"].startswith("© Department Finance"))

    def test_an_unknown_licence_is_none(self):
        self.assertIsNone(
            lb.parse_metadata(PAGE.format(epsg=1, version="9.9"))["licence"]
        )
        self.assertNotIn("licence", lb.parse_metadata("<p>no terms</p>"))


# The shape the clients parse (topo/README.md). Mutations: add, drop or rename a
# key in `build_index`, list a block that is not in plan.json or lacks a file, or
# index without `partial` while a planned block is neither built nor empty.
class TestIndex(unittest.TestCase):
    def block(self, out, x, rev, files, planned):
        info = {
            "x": x,
            "y": 2455,
            "rev": rev,
            "zmax": 17,
            "captured": "201804",
            "contours": True,
            "extracted": ["December 2026"],
            "licences": ["cc-by-3-au", "cc-by-4"],
        }
        folder = out / lb.block_name(info)
        folder.mkdir()
        (folder / "block.json").write_text(json.dumps(info))
        for name in files:
            (folder / f"{name}.pmtiles").touch()
        if planned:
            self.plan.append(folder.name)
        return info

    def test_index_lists_only_whole_current_blocks(self):
        self.plan = []
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            all3 = ["heights", "slope", "contours"]
            whole = self.block(out, 3758, "9f8e7d6c", all3, True)
            self.block(out, 3759, "11111111", ["heights", "slope"], True)
            self.block(out, 3758, "00000000", all3, False)  # an older rev
            (out / "plan.json").write_text(json.dumps(self.plan))
            surveys = lb.surveys_name([whole])
            (out / surveys).touch()
            with self.assertRaisesRegex(SystemExit, "1 of 2 planned"):
                lb.build_index(out)
            index = lb.build_index(out, built="2026-12-30T04:00:00Z", partial=True)
            self.assertEqual(index, json.loads((out / "index.json").read_text()))
        self.assertEqual(
            index,
            {
                "v": 1,
                "built": "2026-12-30T04:00:00Z",
                "credit": "Elevation: derived from LiDAR surveys, © Department of"
                " Customer Service (NSW Spatial Services) and its predecessors,"
                " extracted December 2026. CC BY 3.0 AU and CC BY 4.0.",
                "surveys": surveys,
                "blocks": [
                    {
                        "x": 3758,
                        "y": 2455,
                        "rev": "9f8e7d6c",
                        "zmax": 17,
                        "captured": "201804",
                        "contours": True,
                    }
                ],
            },
        )


# Mutation: take `gn = gy` in `fit_offset` (north is up the rows).
class TestFitOffset(unittest.TestCase):
    def test_recovers_a_shift(self):
        def surface(e, n):
            return 30 * np.sin(e / 60) + 25 * np.cos(n / 45)

        e, n = np.meshgrid(np.arange(500) * 2.0, -np.arange(500) * 2.0)
        old = surface(e, n)
        new = surface(e - 0.5, n - 1.4) + 0.2
        for got, want in zip(lb.fit_offset(new, old, 2.0), (0.5, 1.4, 0.2)):
            self.assertAlmostEqual(got, want, delta=0.05)


# ── Real builds ──────────────────────────────────────────────────────────────

# A z14 tile across 150°E, where MGA zones 55 and 56 meet.
BX, BY = dem.lonlat_to_tile(150.0, -33.7, 14)
WEST, SOUTH, EAST, NORTH = dem.tile_bounds_3857(14, BX, BY)
WIDE = EAST - WEST
FILL = 5.0


def mercator_to(epsg, points):
    osr = sharpen.pipeline.osr
    target = osr.SpatialReference()
    target.ImportFromEPSG(epsg)
    return lb.lonlat_transform(
        sharpen.mercator_wkt(), target.ExportToWkt()
    ).TransformPoints(points)


def make_tile(folder, name, epsg, res, west, east, value, nodata=-9999):
    """A GeoTIFF over the mercator x range `west`..`east` (fractions of the
    test block, whole height and 100 m beyond); `value(x, y)` in mercator.
    West or east may be an easting of the grid itself, in metres (over 10)."""
    gdal, osr = sharpen.pipeline.gdal, sharpen.pipeline.osr
    corners = [
        (WEST + f * WIDE, y)
        for f in (west if west <= 10 else 0.5, east if east <= 10 else 0.5)
        for y in (SOUTH - 100, NORTH + 100, (SOUTH + NORTH) / 2)
    ]
    native = mercator_to(epsg, corners)
    xs, ys = [p[0] for p in native], [p[1] for p in native]
    x0, y1 = math.floor(min(xs)), math.ceil(max(ys))
    x0 = west if west > 10 else x0
    x1 = east if east > 10 else max(xs)
    cols, rows = int((x1 - x0) / res), int((y1 - min(ys)) / res)
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(epsg)
    path = str(folder / name)
    ds = gdal.GetDriverByName("GTiff").Create(path, cols, rows, 1, gdal.GDT_Float32)
    ds.SetProjection(srs.ExportToWkt())
    ds.SetGeoTransform((x0, res, 0, y1, 0, -res))
    px, py = np.meshgrid(
        x0 + (np.arange(cols) + 0.5) * res, y1 - (np.arange(rows) + 0.5) * res
    )
    to_mercator = lb.lonlat_transform(srs.ExportToWkt(), sharpen.mercator_wkt())
    at = np.array(to_mercator.TransformPoints(np.c_[px.ravel(), py.ravel()].tolist()))[
        :, :2
    ]
    ds.GetRasterBand(1).SetNoDataValue(nodata)
    ds.GetRasterBand(1).WriteArray(value(at[:, 0], at[:, 1]).reshape(rows, cols))
    ds = None
    return path


def flat(height):
    return lambda x, y: np.full(x.shape, height, np.float32)


def make_zip(folder, tiles, licence="3.0"):
    """tiles: (survey, captured, zone, res, west, east, value)."""
    path = folder / "DATA_1.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as zf:
        for i, (survey, captured, zone, res, west, east, value) in enumerate(tiles):
            stem = f"{survey}{captured}-LID1-AHD_{i:07d}_{zone}_0002_0002_{res}m"
            tif = make_tile(
                folder,
                f"{stem}.tif",
                28300 + zone,
                res,
                west,
                east,
                value,
            )
            base = f"NSW Government - Spatial Services/DEM/{res} Metre/"
            zf.write(tif, f"{base}{stem}.tif")
            zf.writestr(
                f"{base}metadata/{stem}.html",
                PAGE.format(epsg=28300 + zone, version=licence),
            )
            os.remove(tif)
    return path


def make_fill(folder):
    """5 m archives: every z15 tile round the test block, at FILL and flat."""
    paths = []
    for name, layer, value in (("h", dem.HEIGHTS, FILL), ("s", dem.SLOPE, 0.0)):
        grid = np.full((dem.TILE, dem.TILE), value, np.float32)
        png = next(dem.tiles_of(grid, 0, 0, 0, layer))[3]
        rows = [
            (15, x, y, png)
            for x in range(2 * BX - 2, 2 * BX + 4)
            for y in range(2 * BY - 2, 2 * BY + 4)
        ]
        path = folder / f"{name}.pmtiles"
        sharpen.write_pmtiles(
            rows, path, {"format": "png", "minzoom": "15", "maxzoom": "15"}
        )
        paths.append(str(path))
    return paths


@unittest.skipUnless(_REAL_GDAL, "needs real GDAL; runs in the topo-e2e job's image")
class Real(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.out = self.dir / "out"
        for patch in (mock.patch.object(lb, "BLOCK_ZOOM", 14),):
            patch.start()
            self.addCleanup(patch.stop)

    def build(self, tiles, box=True):
        cat = lb.catalogue([make_zip(self.dir, tiles)])
        self.fill = make_fill(self.dir)
        # Only the test block, not the slivers its neighbours get.
        inside = lb.tile_box(14, BX, BY, -0.001) if box else None
        self.assertEqual(lb.build(cat, *self.fill, self.out, 1, box=inside), 0)
        return cat

    def layer(self, name, x=BX, z=17):
        """A built block's layer at zmax as one grid."""
        folder = next(p for p in self.out.glob(f"{x}-{BY}-*") if p.is_dir())
        tiles = lb.Tiles(folder / f"{name}.pmtiles")
        n = 2 ** (z - 14)
        return np.block(
            [[tiles.get(z, x * n + i, BY * n + j) for i in range(n)] for j in range(n)]
        )


# Mutations: sort surveys coarse first or oldest first in `survey_order`; write
# the fill over the survey (`fill` the wrong way round); name `zmax` 16 where a
# block holds 1 m ground; take outlines' survey from the whole tile, not the
# pixels it won.
class TestRealOrder(Real):
    def test_finest_then_newest_then_the_5_m_heights(self):
        self.build(
            [
                ("Fine", "201501", 56, 1, 0.0, 0.3, flat(10)),
                ("Newer", "202107", 56, 2, 0.1, 0.6, flat(20)),
                ("Older", "201101", 56, 2, 0.4, 0.8, flat(30)),
            ]
        )
        heights = self.layer("heights")
        row = heights.shape[0] // 2
        for at, want in ((0.2, 10), (0.5, 20), (0.7, 30), (0.9, FILL)):
            self.assertAlmostEqual(
                float(heights[row, int(at * heights.shape[1])]), want, delta=0.1
            )
        info = json.loads(next(self.out.glob("*/block.json")).read_text())
        self.assertEqual(info["zmax"], 17)
        self.assertIsNone(info["captured"])  # a fifth of it is 5 m fill
        self.assertAlmostEqual(info["fill"], 0.2, delta=0.03)
        folder = next(self.out.glob("*/block.json")).parent
        for name in ("heights", "slope"):
            tiles = lb.Tiles(folder / f"{name}.pmtiles")
            for z in (15, 16, 17):
                n = 2 ** (z - 14)
                for i in range(n):
                    for j in range(n):
                        self.assertIsNotNone(tiles.get(z, BX * n + i, BY * n + j))
        names = {
            f["properties"]["name"]
            for f in json.loads((folder / "surveys.geojson").read_text())["features"]
        }
        self.assertEqual(names, {"Fine", "Newer", "Older"})
        # "Older" reaches 0.4 but only won east of "Newer", from 0.6.
        older = next(
            f["geometry"]
            for f in json.loads((folder / "surveys.geojson").read_text())["features"]
            if f["properties"]["name"] == "Older"
        )
        from shapely.geometry import shape

        west = shape(older).bounds[0]
        self.assertGreater(west, math.degrees((WEST + 0.55 * WIDE) / 6378137))
        report = lb.check(
            lb.catalogue([self.dir / "DATA_1.zip"]), self.fill[0], self.out
        )
        self.assertEqual(
            [r["problems"] for r in report["blocks"].values()], [[]], report
        )
        lb.build_surveys(self.out)
        # The neighbours the tiles reach were left out by the box.
        index = lb.build_index(self.out, partial=True)
        self.assertEqual(len(index["blocks"]), 1)


# Mutation: pass `cut_block` no `ground_slope`, so Horn runs over the composite
# and the 1 m step between two flat surveys reads as a 45 degree slope.
class TestRealJoin(Real):
    def test_a_step_between_surveys_is_no_cliff(self):
        self.build(
            [
                ("West", "202107", 56, 1, 0.0, 0.55, flat(100)),
                ("East", "201101", 56, 1, 0.45, 1.0, flat(101)),
            ]
        )
        heights, slope = self.layer("heights"), self.layer("slope")
        inner = slice(20, -20)
        self.assertAlmostEqual(float(heights[inner, inner].min()), 100, delta=0.1)
        self.assertAlmostEqual(float(heights[inner, inner].max()), 101, delta=0.1)
        self.assertLess(float(slope[inner, inner].max()), 1.5)


# Mutation: drop `close_slivers` from `composite`: the moved survey stops short
# of the other, and a line of 5 m heights runs down the join.
class TestRealMoved(Real):
    def test_a_moved_survey_leaves_no_sliver_of_fill(self):
        # Two tiles that meet exactly on a grid line through the block.
        middle = round(mercator_to(28356, [(WEST + WIDE / 2, SOUTH)])[0][0])
        cat = lb.catalogue(
            [
                make_zip(
                    self.dir,
                    [
                        ("Old", "201501", 56, 1, 0.0, middle, flat(100)),
                        ("New", "202107", 56, 1, middle, 1.0, flat(100)),
                    ],
                )
            ]
        )
        # Away from the other, so a gap opens whichever way the grid leans.
        next(s for s in cat["surveys"].values() if s["name"] == "Old")["offset"] = [
            -1.4,
            0,
        ]
        fill = make_fill(self.dir)
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, *fill, self.out, 1, box=box), 0)
        heights = self.layer("heights")[20:-20, 20:-20]
        self.assertAlmostEqual(float(heights.min()), 100, delta=0.1)


# Mutation: take a survey's outermost cells (`TRIM_CELLS` = 0).
class TestRealBadRim(Real):
    def test_a_bad_rim_at_a_join_is_not_published(self):
        middle = round(mercator_to(28356, [(WEST + WIDE / 2, SOUTH)])[0][0])

        def rim(x, y):
            east = np.array(mercator_to(28356, np.c_[x, y].tolist()))[:, 0]
            return np.where(east > middle - 2, 108, 100).astype(np.float32)

        cat = lb.catalogue(
            [
                make_zip(
                    self.dir,
                    [
                        ("West", "202107", 56, 1, 0.0, middle, rim),
                        ("East", "202107", 56, 1, middle, 1.0, flat(100)),
                    ],
                )
            ]
        )
        fill = make_fill(self.dir)
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, *fill, self.out, 1, box=box), 0)
        heights = self.layer("heights")[20:-20, 20:-20]
        self.assertAlmostEqual(float(heights.max()), 100, delta=0.1)
        self.assertAlmostEqual(float(heights.min()), 100, delta=0.1)


# Two 2 m surveys that meet in a z17 block: 6 px of each is trimmed there.
# Mutations: close a fixed 12 px, or trim by a square (a diagonal edge then
# loses twice as much along a row).
class TestRealWideJoins(Real):
    def meet(self, side, offset):
        """Two surveys over the block, "Old" where `side(east, north)` < 0 and
        "New" elsewhere, "Old" moved by `offset`."""
        east, north = mercator_to(28356, [(WEST + WIDE / 2, (SOUTH + NORTH) / 2)])[0][
            :2
        ]

        def half(sign):
            def value(x, y):
                at = np.array(mercator_to(28356, np.c_[x, y].tolist()))
                s = side(at[:, 0] - east, at[:, 1] - north)
                return np.where((s < 0) == sign, 100, -9999).astype(np.float32)

            return value

        cat = lb.catalogue(
            [
                make_zip(
                    self.dir,
                    [
                        ("Old", "201501", 56, 2, -0.1, 1.1, half(True)),
                        ("New", "202107", 56, 2, -0.1, 1.1, half(False)),
                        # Makes the block z17.
                        ("Fine", "202107", 56, 1, -0.1, 0.05, flat(100)),
                    ],
                )
            ]
        )
        next(s for s in cat["surveys"].values() if s["name"] == "Old")["offset"] = (
            offset
        )
        fill = make_fill(self.dir)
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, *fill, self.out, 1, box=box), 0)
        heights = self.layer("heights")[40:-40, 200:-40]
        self.assertAlmostEqual(float(heights.min()), 100, delta=0.1)

    def test_a_moved_join_is_bridged(self):
        self.meet(lambda e, n: e, [-1.5, 0])

    def test_a_diagonal_join_is_bridged(self):
        self.meet(lambda e, n: e - n, [-1.0, 1.0])


# Mutation: leave a NaN out of the figures without counting it in `holes`.
class TestRealHoles(Real):
    def test_check_fails_a_block_with_holes(self):
        cat = self.build([("A", "201804", 56, 1, -0.1, 1.1, flat(50))])
        pixel = lb.Tiles.pixel

        def holed(tiles, z, col, row):
            return np.nan if z == 17 and col % 2 else pixel(tiles, z, col, row)

        with mock.patch.object(lb.Tiles, "pixel", holed):
            report = lb.check(cat, self.fill[0], self.out)
        self.assertFalse(report["ok"])
        self.assertIn("holes", next(iter(report["blocks"].values()))["problems"])


# Mutations: count every absent tile as missing (the sea, past the 5 m), or none.
class TestRealNoGround(Real):
    def test_a_tile_is_missing_only_where_there_is_ground(self):
        cat = lb.catalogue(
            [make_zip(self.dir, [("A", "201804", 56, 1, -0.1, 0.3, flat(50))])]
        )
        everywhere = make_fill(self.dir)
        # The same 5 m, ending at the block's middle.
        rows = []
        whole = sharpen.open_archive(everywhere[0])
        for x in range(2 * BX - 2, 2 * BX + 1):
            for y in range(2 * BY - 2, 2 * BY + 4):
                rows.append((15, x, y, whole.get(15, x, y)))
        west = str(self.dir / "west.pmtiles")
        sharpen.write_pmtiles(
            rows, Path(west), {"format": "png", "minzoom": "15", "maxzoom": "15"}
        )
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, west, everywhere[1], self.out, 1, box=box), 0)

        def problems(fill):
            report = lb.check(cat, fill, self.out)
            return next(iter(report["blocks"].values()))["problems"]

        self.assertEqual(problems(west), [])
        self.assertIn("tiles missing", " ".join(problems(everywhere[0])))


# Mutations: judge a missing slope like a missing height, by one point of the
# 5 m; or expect a slope tile wherever the 5 m has any height.
class TestRealSlopeRim(Real):
    def test_heights_reach_a_pixel_past_the_slope_at_the_end_of_the_ground(self):
        """The 5 m and the LiDAR both end in the block, one z15 pixel into a
        tile: that pixel has a height and, Horn needing neighbours, no slope."""
        edge = WEST + (0.5 + 0.9 / (2 * dem.TILE)) * WIDE

        def ends(x, y):
            return np.where(x < edge, 50, -9999).astype(np.float32)

        cat = lb.catalogue(
            [make_zip(self.dir, [("A", "201804", 56, 1, -0.1, 0.6, ends)])]
        )
        paths = []
        for name, layer, value, cols in (
            ("h", dem.HEIGHTS, FILL, 1),
            ("s", dem.SLOPE, 0.0, 0),
        ):
            rows = []
            for x in range(2 * BX - 2, 2 * BX + 2):
                grid = np.full((dem.TILE, dem.TILE), value, np.float32)
                if x == 2 * BX + 1:
                    grid[:, cols:] = np.nan
                tile = next(dem.tiles_of(grid, 0, 0, 0, layer), None)
                if tile:
                    rows += [(15, x, y, tile[3]) for y in range(2 * BY - 2, 2 * BY + 4)]
            path = self.dir / f"rim-{name}.pmtiles"
            sharpen.write_pmtiles(
                rows, path, {"format": "png", "minzoom": "15", "maxzoom": "15"}
            )
            paths.append(str(path))
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, *paths, self.out, 1, box=box), 0)
        with mock.patch.object(lb, "POINTS", 20_000):
            report = lb.check(cat, paths[0], self.out)
        self.assertEqual(next(iter(report["blocks"].values()))["problems"], [])


# Mutations: count ground missing only from the right block, or drop the
# `np.isfinite` filters (a NaN hides the step).
class TestEdgeSteps(unittest.TestCase):
    def steps(self, value, rough=0, rim=lambda right: 0):
        class Drawn:
            def __init__(self, path):
                self.right = "1-0-b" in str(path)

            def pixel(self, z, col, row):
                edge = col == (4096 if self.right else 4095)
                bump = rough * self.right * (col % 2) + rim(self.right) * edge
                return value(self.right, row) + bump

        blocks = [
            {"x": x, "y": 0, "rev": r, "zmax": 16} for x, r in ((0, "a"), (1, "b"))
        ]
        with mock.patch.object(lb, "Tiles", Drawn):
            return lb.edge_steps(blocks, Path("."))

    def test_a_hole_on_either_side_of_an_edge_is_counted(self):
        for side in (False, True):
            with self.subTest(right=side):
                got = self.steps(lambda right, row: np.nan if right == side else 100.0)
                self.assertEqual(got["one_sided"], 1)

    def test_a_hole_does_not_hide_a_step(self):
        got = self.steps(
            lambda right, row: np.nan if row < 100 else 105.0 if right else 100.0
        )
        self.assertEqual(got, {"edges": 1, "worst_p99_ratio": 50.0, "one_sided": 0})

    # Mutation: take `inside` from the first block alone.
    def test_a_cliff_that_starts_at_the_edge_is_not_a_step(self):
        got = self.steps(lambda right, row: 105.0 if right else 100.0, rough=5)
        self.assertEqual(got["worst_p99_ratio"], 1.0)

    # Mutation: count the facing pixels among the steps inside.
    def test_a_bad_rim_does_not_raise_its_own_limit(self):
        for side in (False, True):
            with self.subTest(right=side):
                got = self.steps(
                    lambda right, row: 100.0, rim=lambda right: 5 * (right == side)
                )
                self.assertEqual(got["worst_p99_ratio"], 50.0)


def plane(x, y):
    return (100 + 0.2 * (x - WEST) + 0.1 * (y - SOUTH)).astype(np.float32)


# Mutations: build a VRT a block or a ZIP instead of a survey (a seam at the
# edge), or warp without the margin (`composite` over the block alone); for the
# zones, key surveys without their CRS, and BuildVRT drops one zone.
class TestRealEdges(Real):
    def test_zones_and_neighbouring_blocks_meet(self):
        cat = self.build(
            [
                ("Both", "201804", 55, 1, -0.1, 0.55, plane),
                ("Both", "201804", 56, 1, 0.45, 1.25, plane),
            ],
            box=False,
        )
        self.assertEqual(len(cat["surveys"]), 2)
        left, right = self.layer("heights"), self.layer("heights", x=BX + 1)
        row = left.shape[0] // 2
        px = WIDE / left.shape[1]
        line = np.r_[left[row, 50:], right[row, :50]].astype(float)
        steps = np.diff(line)
        self.assertLess(float(np.abs(steps - 0.2 * px).max()), 0.15)


# Mutation: write into the block's final directory, or index a block with no
# block.json: a killed build leaves half a block in the index.
class TestRealKilled(Real):
    def test_a_killed_build_leaves_nothing_indexed_and_a_rerun_finishes(self):
        tiles = [("A", "201804", 56, 2, 0.0, 0.5, flat(50))]
        cat = lb.catalogue([make_zip(self.dir, tiles)])
        fill = make_fill(self.dir)
        box = lb.tile_box(14, BX, BY, -0.001)
        with mock.patch.object(sharpen, "contour_archive", side_effect=KeyError):
            with self.assertRaises(KeyError):
                lb.build(cat, *fill, self.out, 1, box=box)
        self.assertEqual(lb.built_blocks(self.out), [])
        self.assertEqual(lb.build(cat, *fill, self.out, 1, box=box), 0)
        self.assertEqual([b["zmax"] for b in lb.built_blocks(self.out)], [16])
        self.assertEqual(list(self.out.glob("*.tmp")), [])


# A project's page as ELVIS writes it from 2023: one for every tile, its dates
# in words and "Australia" in the licence's name.
PROJECT_PAGE = """<html><b>EPSG Code:</b> 7856 Data Capture Start Date: 12 December 2024
Data Capture End Date: 2 January 2025 applied the Creative Commons Australia
Attribution 4.0 Licence. attributed in the following manner: &copy; Spatial
Services, NSW, 19/09/2025. Additional terms</html>"""


# Mutations: give BuildVRT `srcNodata=-9999` (these tiles' -999999 is read as a
# height), or drop either of TILE_NAME's forms or the project page lookup.
class TestRealNewNames(Real):
    def test_a_2023_style_survey_is_read_and_its_holes_are_fill(self):
        def half(x, y):
            return np.where(x < WEST + WIDE / 2, 100, -999999).astype(np.float32)

        tif = make_tile(self.dir, "t.tif", 7856, 1, 0.0, 1.0, half, -999999)
        base = "NSW Government - Spatial Services/"
        path = self.dir / "DATA_2.zip"
        with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as zf:
            zf.write(
                tif,
                f"{base}DEM/1 Metre/Picton_202412_LID1_AHD_1m_1km_56_2786220.tif",
            )
            zf.writestr(
                f"{base}metadata/56/Picton_202412_56_Elevation_Metadata.html",
                PROJECT_PAGE,
            )
        cat = lb.catalogue([path])
        survey = next(iter(cat["surveys"].values()))
        self.assertEqual(
            {k: survey[k] for k in ("name", "captured", "res", "start", "licence")},
            {
                "name": "Picton",
                "captured": "202412",
                "res": 1,
                "start": "2024-12-12",
                "licence": "cc-by-4",
            },
        )
        fill = make_fill(self.dir)
        box = lb.tile_box(14, BX, BY, -0.001)
        self.assertEqual(lb.build(cat, *fill, self.out, 1, box=box), 0)
        heights = self.layer("heights")
        row = heights.shape[0] // 2
        self.assertAlmostEqual(float(heights[row, 100]), 100, delta=0.1)
        self.assertAlmostEqual(float(heights[row, -100]), FILL, delta=0.1)
        # The void is no-data in the VRT, not a height the warp blends from.
        vrt = sharpen.pipeline.gdal.Open(str(next(self.out.glob(".vrt/*.vrt"))))
        band = vrt.ReadAsArray()
        self.assertGreater(float(band[band != -9999].min()), 0)
        self.assertTrue((band == -9999).any())


# Mutation: build a survey whose metadata names no licence that is known.
class TestRealCatalogue(Real):
    def test_a_survey_without_a_licence_is_refused(self):
        tiles = [("A", "201804", 56, 2, 0.0, 0.2, flat(1))]
        cat = lb.catalogue([make_zip(self.dir, tiles, licence="9.9")])
        self.assertEqual(cat["tiles"], {})
        self.assertEqual(cat["refused"], ["A 201804 2m GDA94 z56"])


if __name__ == "__main__":
    unittest.main()
