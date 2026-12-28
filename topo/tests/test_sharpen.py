"""Unit tests for the pure pieces of sharpen.py: the zoom a ground grid
supports, the tile range, the per-pixel fill and the block grids.

sharpen.py imports pipeline.py, which imports osgeo at module top, so it is
stubbed first (the topo/tests/_native_stub.py convention).
"""

import argparse
import json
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

import build_nsw_dem as dem  # noqa: E402
import pipeline  # noqa: E402
import regions  # noqa: E402
import sharpen as sharpen_module  # noqa: E402
from sharpen import (  # noqa: E402
    CannotSharpen,
    blocks_of,
    block_grids,
    cell_for_density,
    class2_cell,
    contour_archive,
    credit,
    dem_plan,
    extraction_month,
    mosaic_bounds,
    pyramid,
    read_parts,
    sharpen_block,
    tin_workers,
    z15_mosaic,
    tile_range,
    zoom_for_cell,
    HEIGHTS,
    SLOPE,
)


class TestZoom(unittest.TestCase):
    """Mutation that turns it red: 5 m mapped to z16 (a ZIP of 5 m DEMs would
    be "sharpened" into the statewide data again)."""

    def test_a_cell_sets_the_deepest_zoom(self):
        self.assertEqual(zoom_for_cell(1.0), 17)
        self.assertEqual(zoom_for_cell(2.0), 16)
        self.assertIsNone(zoom_for_cell(5.0))

    def test_ground_density_sets_the_cell(self):
        # A Category 2 survey's class 2 holds ~0.12 pts/m² (measured on NSW tiles).
        self.assertEqual(cell_for_density(0.12), 2)
        self.assertEqual(cell_for_density(2.0), 1)


class TestTileRange(unittest.TestCase):
    """Mutation that turns it red: dropping the widening to whole z14 tiles,
    which leaves the contour range (tiles15 >> 1) wider than the rasters'."""

    def test_widened_to_whole_z14_tiles(self):
        bbox = (150.30, -33.79, 150.32, -33.77)
        x0, y0, x1, y1 = tile_range(bbox)
        self.assertEqual((x0 % 2, y0 % 2, x1 % 2, y1 % 2), (0, 0, 1, 1))
        lx0, ly0 = dem.lonlat_to_tile(bbox[0], bbox[3], 15)
        lx1, ly1 = dem.lonlat_to_tile(bbox[2], bbox[1], 15)
        self.assertTrue(x0 <= lx0 and y0 <= ly0 and x1 >= lx1 and y1 >= ly1)
        self.assertTrue(lx0 - x0 <= 1 and x1 - lx1 <= 1)

    def test_blocks_are_the_z14_tiles(self):
        self.assertEqual(blocks_of((10, 20, 13, 21)), [(5, 10), (6, 10)])


class TestBlockGrids(unittest.TestCase):
    """Mutations that turn it red: Horn over the filled heights (the seam
    reads as slope), the fill taken the wrong way round, or the margin left
    on the archive grids."""

    m = 2
    size = 8

    def grids(self):
        n = self.size + 2 * self.m
        # A plane rising 1 m a pixel eastward, survey ground on the west half;
        # the statewide surface is the same plane 3 m higher.
        cols = np.tile(np.arange(n, dtype=np.float32), (n, 1))
        ground = cols.copy()
        ground[:, n // 2 :] = np.nan
        heights = cols + 3
        slope = np.full((n, n), 77.0, np.float32)
        return ground, heights, slope

    def test_heights_are_the_survey_then_the_statewide(self):
        ground, heights, slope = self.grids()
        out, _, filled = block_grids(ground, heights, slope, 0, 17, self.m)
        self.assertEqual(out.shape, (self.size, self.size))
        self.assertEqual(filled.shape, ground.shape)
        np.testing.assert_array_equal(out[:, 0], ground[self.m : -self.m, self.m])
        np.testing.assert_array_equal(
            out[:, -1], heights[self.m : -self.m, -self.m - 1]
        )

    def test_slope_never_reads_across_the_seam(self):
        ground, heights, slope = self.grids()
        _, out, _ = block_grids(ground, heights, slope, 0, 17, self.m)
        self.assertEqual(out.shape, (self.size, self.size))
        # The survey's own pixels: Horn of a 1 m-a-pixel plane, never the
        # 3 m step to the statewide surface.
        cell = dem.pixel_size_m(0, self.size, 17)[0]
        want = np.degrees(np.arctan(1 / cell))
        self.assertAlmostEqual(float(out[0, 0]), want, places=3)
        # Any pixel whose window reaches the statewide half takes its slope.
        self.assertEqual(float(out[0, self.size // 2 - self.m + 1]), 77.0)
        self.assertEqual(float(out[0, -1]), 77.0)

    # Mutation: fill the contour grid from `statewide_heights` whatever
    # `contour_heights` says (`contour = filled` in `block_grids`), and an area
    # over ground the region has no data for draws contours over the world's
    # heights that the region's archive holds there (ADR 0055).
    def test_contours_never_follow_the_worlds_heights_past_the_regions_data(self):
        ground, heights, slope = self.grids()
        n = ground.shape[1]
        # The region's heights as built have none on the far quarter; the
        # filled archive holds the world's there.
        built = heights.copy()
        built[:, 3 * n // 4 :] = np.nan
        out, _, contour = block_grids(
            ground, heights, slope, 0, 17, self.m, contour_heights=built
        )
        # The area's heights and slope may be the world's past the region's data.
        self.assertFalse(np.isnan(out).any())
        # The contour grid is the survey, then the region's own data, then nothing.
        np.testing.assert_array_equal(contour[:, : n // 2], ground[:, : n // 2])
        np.testing.assert_array_equal(
            contour[:, n // 2 : 3 * n // 4], heights[:, n // 2 : 3 * n // 4]
        )
        self.assertTrue(np.isnan(contour[:, 3 * n // 4 :]).all())
        self.assertGreater(contour.shape[1] - 3 * n // 4, 0)

    # Mutation: ignore `contour_heights` being None (`fill(ground, None)`), and
    # an archive prod builds today, which is not filled, gives no contours.
    def test_with_no_built_archive_the_contours_are_filled_as_the_heights_are(self):
        ground, heights, slope = self.grids()
        out, _, contour = block_grids(ground, heights, slope, 0, 17, self.m)
        np.testing.assert_array_equal(contour, sharpen_module.fill(ground, heights))


class TestContourSource(unittest.TestCase):
    """Where the contours' fill is read from."""

    REGION = {
        "terrain": {
            "heights": {
                "archivePath": "master/dem/simnz-heights.pmtiles",
                "margin": True,
            }
        }
    }
    PLAIN = {"terrain": {"heights": {"archivePath": "master/dem/nsw-5m.pmtiles"}}}

    def args(self, named=None):
        return argparse.Namespace(contour_heights=named)

    # Mutation: return None for a region that declares its heights filled, and
    # the contours are filled from the world's heights the archive holds.
    def test_a_filled_region_is_read_as_built_from_the_topo_bucket(self):
        with (
            mock.patch.dict(os.environ, {"S3_BUCKET_TOPO": "bkt"}),
            mock.patch.object(sharpen_module, "open_archive", mock.Mock()),
        ):
            self.assertEqual(
                sharpen_module.contour_archive_source(self.REGION, self.args(), "h"),
                "s3://bkt/as-built/master/dem/simnz-heights.pmtiles",
            )
            self.assertEqual(
                sharpen_module.contour_archive_source(
                    self.REGION, self.args("raw.pmtiles"), "h"
                ),
                "raw.pmtiles",
            )

    # Mutation: drop the `header()` call in `readable`, and a filled region whose
    # as-built archive was never kept starts the job and fails in a block's
    # worker, after the survey is unzipped and grounded. The message names the
    # archive and never the reader's own error.
    def test_an_as_built_archive_nobody_kept_stops_the_job_at_the_start(self):
        def missing(src):
            reader = mock.Mock()
            reader.header.side_effect = RuntimeError("NoSuchKey at 150.3,-33.7")
            return reader

        with (
            mock.patch.dict(os.environ, {"S3_BUCKET_TOPO": "bkt"}),
            mock.patch.object(sharpen_module, "open_archive", missing),
            self.assertRaises(SystemExit) as stop,
        ):
            sharpen_module.contour_archive_source(self.REGION, self.args(), "h")
        message = str(stop.exception)
        self.assertIn("s3://bkt/as-built/master/dem/simnz-heights.pmtiles", message)
        self.assertNotIn("NoSuchKey", message)
        self.assertNotIn("150.3", message)
        with (
            mock.patch.object(sharpen_module, "open_archive", missing),
            self.assertRaises(SystemExit),
        ):
            sharpen_module.contour_archive_source(
                self.REGION, self.args("raw.pmtiles"), "h"
            )

    # Mutation: return a path for every region, and prod's NSW, whose archive is
    # not filled, reads an as-built archive nobody kept.
    def test_an_unfilled_region_reads_the_heights_it_fills_from(self):
        with mock.patch.object(
            sharpen_module,
            "open_archive",
            lambda src: mock.Mock(metadata=lambda: {"name": "heights"}),
        ):
            self.assertIsNone(
                sharpen_module.contour_archive_source(self.PLAIN, self.args(), "h")
            )

    # Mutation: drop the `MARGIN_KEY` check, and a filled archive named by hand
    # (`--statewide-heights`) with no built one named draws contours over the
    # world's heights.
    def test_a_filled_archive_named_by_hand_needs_the_built_one_named(self):
        with (
            mock.patch.object(
                sharpen_module,
                "open_archive",
                lambda src: mock.Mock(metadata=lambda: {dem.MARGIN_KEY: "x"}),
            ),
            self.assertRaises(SystemExit) as stop,
        ):
            sharpen_module.contour_archive_source(self.PLAIN, self.args(), "h")
        self.assertIn("--contour-heights", str(stop.exception))


class TestPyramid(unittest.TestCase):
    """Mutations that turn it red: the slope pyramid by the mean (a cliff
    fades out of its band zoomed out, ADR 0039), and heights rounded to the
    same step at every zoom (terraces in the hillshade at z17, ADR 0030's
    update of 2026-10-23); and `png_level` dropped from sharpen.py's
    `HEIGHTS`, so a job goes back to spending most of its time on PNG level
    9, or the statewide `dem.HEIGHTS` moved off 9, so a rebuild changes the
    published height archive's bytes (ADR 0039)."""

    def test_heights_are_encoded_at_the_slopes_png_level(self):
        rng = np.random.default_rng(0)
        tile = (500 + rng.random((dem.TILE, dem.TILE)) * 40).astype(np.float32)
        # One z14 block at z15: four tiles, each this one.
        _, _, _, png = next(pyramid(np.tile(tile, (2, 2)), 15, 0, 0, HEIGHTS))
        rgb = dem.encode_terrarium(tile, ~np.isnan(tile), dem.ROUNDING_M)
        self.assertEqual(png, dem.png_bytes(rgb, dem.SLOPE.png_level))
        # The premise: on this tile the two levels' bytes differ.
        self.assertNotEqual(png, dem.png_bytes(rgb, 9))
        self.assertEqual(dem.HEIGHTS.png_level, 9)

    def test_heights_round_finer_with_each_zoom(self):
        import io

        from PIL import Image

        def first_pixel_per_zoom(value):
            grid = np.full((2048, 2048), value, np.float32)
            return {
                z: float(
                    dem.decode_terrarium(
                        np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
                    )[0, 0]
                )
                for z, x, y, png in pyramid(grid, 17, 0, 0, HEIGHTS)
                if (x, y) == (0, 0)
            }

        # To the nearest 1/16 m at z17, 1/8 m at z16, 1/4 m at z15.
        self.assertEqual(
            first_pixel_per_zoom(100.05), {17: 100.0625, 16: 100.0, 15: 100.0}
        )
        self.assertEqual(
            first_pixel_per_zoom(100.1), {17: 100.125, 16: 100.125, 15: 100.0}
        )

    def test_every_zoom_from_zmax_to_z15_at_the_blocks_tiles(self):
        grid = np.zeros((1024, 1024), np.float32)
        tiles = {(z, x, y) for z, x, y, _ in pyramid(grid, 16, 5, 7, HEIGHTS)}
        self.assertEqual(
            tiles,
            {(16, x, y) for x in range(20, 24) for y in range(28, 32)}
            | {(15, x, y) for x in range(10, 12) for y in range(14, 16)},
        )

    def test_slope_keeps_the_steepest(self):
        grid = np.zeros((1024, 1024), np.float32)
        grid[0, 0] = 80.0
        tiles = {(z, x, y): png for z, x, y, png in pyramid(grid, 16, 0, 0, SLOPE)}
        from PIL import Image
        import io

        z15 = dem.decode_terrarium(
            np.asarray(Image.open(io.BytesIO(tiles[(15, 0, 0)])).convert("RGB"))
        )
        self.assertEqual(float(z15[0, 0]), 80.0)


# Every region in regions.json, the simulated ones too, whatever the shell's
# SIM_REGIONS says.
with open(regions.REGIONS_FILE, encoding="utf-8") as _f:
    EVERY_REGION = json.load(_f)["regions"]
NSW, SIM_NZ, SIM_UTAH = EVERY_REGION
# Made-up boxes inside each region, and one in the Tasman Sea.
IN_NSW = (150.7, -33.8, 150.72, -33.78)
IN_SIM_NZ = (169.22, -44.08, 169.24, -44.06)
IN_SIM_UTAH = (-112.96, 37.27, -112.94, 37.29)
AT_SEA = (156.0, -33.1, 156.02, -33.08)


class TestRegion(unittest.TestCase):
    """What a job takes from the region its ground is in."""

    def setUp(self):
        patch = mock.patch.object(regions, "REGIONS", EVERY_REGION)
        patch.start()
        self.addCleanup(patch.stop)

    # Mutation: `upload_region` returning the region whatever its `mode`, and
    # a survey of ground whose heights are already 1 m is sharpened; the two
    # sentences swapped in NOT_SHARPENED; ground in no region read as
    # "already-fine".
    def test_ground_where_no_region_takes_a_survey_is_refused_with_its_reason(self):
        self.assertEqual(sharpen_module.upload_region(IN_NSW)["id"], "nsw")
        self.assertEqual(sharpen_module.upload_region(IN_SIM_UTAH)["id"], "simutah")
        for box, said in ((IN_SIM_NZ, "already at 1 m"), (AT_SEA, "isn't available")):
            with self.assertRaises(CannotSharpen) as ctx:
                sharpen_module.upload_region(box)
            self.assertIn(said, str(ctx.exception))

    # Mutation: `fill_archives` reading `regions.region("nsw")` (as the
    # defaults did), and an area in Utah is filled with NSW's heights, which
    # have no tile there; or the named archive dropped for the region's.
    def test_an_area_is_filled_from_its_regions_archives_unless_one_is_named(self):
        none = argparse.Namespace(statewide_heights=None, statewide_slope=None)
        with mock.patch.dict(os.environ, {"S3_BUCKET_TOPO": "bkt"}):
            self.assertEqual(
                sharpen_module.fill_archives(SIM_UTAH, none),
                (
                    "s3://bkt/master/dem/simutah-heights.pmtiles",
                    "s3://bkt/master/dem/simutah-slope.pmtiles",
                ),
            )
            self.assertEqual(
                sharpen_module.fill_archives(NSW, none),
                (f"s3://bkt/{dem.HEIGHT_KEY}", f"s3://bkt/{dem.SLOPE_KEY}"),
            )
            named = argparse.Namespace(statewide_heights="/h", statewide_slope=None)
            self.assertEqual(
                sharpen_module.fill_archives(SIM_UTAH, named),
                ("/h", "s3://bkt/master/dem/simutah-slope.pmtiles"),
            )

    # Mutation: `credit` returning NSW's line for every region (the text it
    # held before a region declared it), and a survey from USGS is stamped
    # "NSW Spatial Services"; or the `{extracted}` slot left in the line.
    def test_a_survey_is_credited_to_its_regions_publisher(self):
        self.assertEqual(
            credit(SIM_UTAH, "May 2026"),
            "Elevation: derived from a LiDAR survey, U.S. Geological Survey 3D "
            "Elevation Program, extracted May 2026.",
        )
        self.assertNotIn("NSW", credit(SIM_UTAH, None))
        for region in (NSW, SIM_UTAH):
            self.assertNotIn("{", credit(region, None))
            self.assertNotIn("{", credit(region, "May 2026"))

    # Mutation: `sharpen` taking `regions.region("nsw")` in place of
    # `upload_region(coverage)`: a survey is sharpened wherever its ground is.
    def test_a_refused_survey_makes_no_tile(self):
        from types import SimpleNamespace

        contents = SimpleNamespace(dem_files=[Path("a.tif")], las_files=[])
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(pipeline, "extract_elvis_zip", return_value=contents),
            mock.patch.object(sharpen_module, "extraction_month", return_value=None),
            mock.patch.object(sharpen_module, "dem_cell", return_value=1.0),
            mock.patch.object(sharpen_module, "dem_ground"),
            mock.patch.object(pipeline, "raster_has_valid_pixels", return_value=True),
            mock.patch.object(pipeline, "compute_data_footprint"),
            mock.patch.object(sharpen_module, "footprint_bbox", return_value=IN_SIM_NZ),
            mock.patch.object(
                sharpen_module,
                "ProcessPoolExecutor",
                side_effect=AssertionError("the tiles were started"),
            ),
        ):
            args = SimpleNamespace(
                zip="in.zip",
                out=tmp,
                workers=1,
                metrics_json=None,
                statewide_heights=None,
                statewide_slope=None,
            )
            with self.assertRaises(CannotSharpen) as ctx:
                sharpen_module.sharpen(args)
        self.assertEqual(
            str(ctx.exception), sharpen_module.NOT_SHARPENED["already-fine"]
        )

    # Mutation: put "from ELVIS" back into EMPTY_GROUND, or "all of NSW" into
    # ONLY_5M: a survey from another portal, of another region, is told so.
    def test_no_sentence_names_a_region_or_a_portal(self):
        sentences = [
            sharpen_module.EMPTY_GROUND,
            sharpen_module.UNKNOWN_UNIT,
            sharpen_module.ONLY_5M,
            *sharpen_module.NOT_SHARPENED.values(),
        ]
        self.assertEqual(len(sentences), 5)
        for sentence in sentences:
            self.assertNotRegex(sentence, r"ELVIS|NSW|New South Wales")


class TestCredit(unittest.TestCase):
    """Mutations that turn it red: the month taken from the oldest entry, and
    a DOS date that is no date (month 0 or 13, day 0, hour 25) taken as one
    (the job then fails after all its work)."""

    def zip_dated(self, *dates):
        tmp = tempfile.mkdtemp()
        path = os.path.join(tmp, "a.zip")
        with zipfile.ZipFile(path, "w") as zf:
            for n, when in enumerate(dates):
                zf.writestr(zipfile.ZipInfo(f"x{n}", when), b"")
        return path

    def test_the_month_elvis_packed_the_zip(self):
        path = self.zip_dated((2025, 3, 1, 0, 0, 0), (2026, 10, 2, 0, 0, 0))
        self.assertEqual(extraction_month(path), "October 2026")
        self.assertIn(
            "extracted October 2026. CC BY 3.0 AU", credit(NSW, "October 2026")
        )

    def test_an_entry_with_no_date_is_skipped(self):
        path = self.zip_dated((2025, 3, 1, 0, 0, 0), (1980, 0, 0, 0, 0, 0))
        self.assertEqual(extraction_month(path), "March 2025")
        # Fields DOS can hold that no date has: month 13, day 0, hour 25.
        for bad in (
            (2026, 13, 1, 0, 0, 0),
            (2026, 1, 0, 0, 0, 0),
            (2026, 1, 1, 25, 0, 0),
        ):
            self.assertEqual(
                extraction_month(self.zip_dated((2025, 3, 1, 0, 0, 0), bad)),
                "March 2025",
            )
        self.assertIsNone(extraction_month(self.zip_dated((1980, 0, 0, 0, 0, 0))))
        self.assertNotIn("extracted", credit(NSW, None))


class TestResult(unittest.TestCase):
    """Mutations that turn it red: a field of the result renamed or retyped
    on the worker's side, which the API's parser would then read as no area
    (api/src/services/sharpenedAreas.unit.test.ts reads the same example),
    and an example whose tile range is not its coverage's."""

    def test_the_result_is_the_example_the_api_reads(self):
        import json

        root = os.path.join(os.path.dirname(__file__), "..", "..")
        path = os.path.join(root, "shared/src/__fixtures__/sharpen-result.json")
        with open(path) as f:
            stored = json.load(f)["stored"]
        reported = sharpen_module.sharpen_result(
            stored["zmax"],
            sharpen_module.tile_range(tuple(stored["coverage"])),
            tuple(stored["coverage"]),
            stored["ground"],
            stored["extracted"],
            # The example is an area in NSW: its credit is NSW's, as it has
            # read since before a region declared it.
            credit(NSW, stored["extracted"]),
            stored["captured"],
        )
        added_by_the_worker = {"keys", "vegetation", "vegetationLeftOut"}
        self.assertEqual(
            reported, {k: v for k, v in stored.items() if k not in added_by_the_worker}
        )


class TestCaptureMonth(unittest.TestCase):
    """Mutations that turn it red: the oldest month taken, or a name with no
    survey month read as one."""

    def test_the_newest_month_the_file_names_say(self):
        names = [
            "/z/Katoomba201804-LID2-C3-AHD_2506258_56_0002_0002.laz",
            "/z/Katoomba202107-LID1-AHD_2506258_56_0002_0002_1m.tif",
            "/z/NSW_5m_DEM_56.tif",
        ]
        self.assertEqual(sharpen_module.capture_month(names), "202107")
        self.assertIsNone(sharpen_module.capture_month(names[2:]))
        names.append("/z/Picton_202412_LID1_AHD_1m_1km_56_2786220.tif")
        self.assertEqual(sharpen_module.capture_month(names), "202412")


class TestGround(unittest.TestCase):
    """Mutations that turn it red: LAZ chosen over a usable DEM, a ZIP of LAZ
    and 5 m DEMs refused, the DEMs mosaicked fine to coarse (a coarse one wins
    where they overlap), an empty DEM taken over the point clouds (or setting
    zmax), and an empty class 2 gridded anyway. `dem_cell` reporting a cell
    for a DEM with no valid pixel (its emptiness check deleted) turns
    `test_an_empty_dem_has_no_cell` red. A file's last, short part dropped,
    or two parts sharing a point, turns `test_parts_read_every_point_once`
    red."""

    def test_parts_read_every_point_once(self):
        part = sharpen_module.PART_POINTS
        self.assertEqual(read_parts(0), [])
        self.assertEqual(read_parts(part), [(0, part)])
        self.assertEqual(
            read_parts(2 * part + 7), [(0, part), (part, part), (2 * part, 7)]
        )

    def test_an_empty_dem_has_no_cell(self):
        from unittest import mock

        import sharpen

        with (
            mock.patch.object(sharpen.pipeline, "gdal") as gdal,
            mock.patch.object(sharpen, "_grid_unit", return_value=(1.0, 0.0)),
        ):
            gdal.Open.return_value.GetGeoTransform.return_value = (
                0,
                2.0,
                0,
                0,
                0,
                -2.0,
            )
            # A grid in metres: a cell is the geotransform's own.
            with mock.patch.object(
                sharpen.pipeline, "raster_has_valid_pixels", return_value=False
            ):
                self.assertIsNone(sharpen.dem_cell(Path("empty.tif")))
            with (
                mock.patch.object(sharpen, "_grid_unit", return_value=(1.0, 0.0)),
                mock.patch.object(
                    sharpen.pipeline, "raster_has_valid_pixels", return_value=True
                ),
            ):
                self.assertEqual(sharpen.dem_cell(Path("full.tif")), 2.0)

    def test_an_empty_dem_is_dropped(self):
        # None: a DEM with no height in it.
        self.assertEqual(dem_plan([None], has_laz=True), (None, []))
        self.assertEqual(dem_plan([None, 2.0], has_laz=False), (16, [1]))
        with self.assertRaises(CannotSharpen) as ctx:
            dem_plan([None], has_laz=False)
        self.assertIn("couldn't map any ground", str(ctx.exception))
        with self.assertRaises(CannotSharpen) as ctx:
            dem_plan([None, 5.0], has_laz=False)
        self.assertEqual(str(ctx.exception), sharpen_module.ONLY_5M)

    def test_a_dem_finer_than_5m_beats_the_point_clouds(self):
        self.assertEqual(dem_plan([2.0], has_laz=True), (16, [0]))

    def test_5m_dems_are_dropped_and_the_finest_drawn_last(self):
        self.assertEqual(dem_plan([5.0, 1.0, 2.0], has_laz=False), (17, [2, 1]))

    def test_laz_with_only_5m_dems_grids_the_class_2(self):
        self.assertEqual(dem_plan([5.0], has_laz=True), (None, []))
        self.assertEqual(dem_plan([], has_laz=True), (None, []))

    def test_only_5m_dems_is_refused(self):
        with self.assertRaises(CannotSharpen) as ctx:
            dem_plan([5.0, 5.0], has_laz=False)
        self.assertEqual(str(ctx.exception), sharpen_module.ONLY_5M)

    def test_no_ground_is_refused(self):
        with self.assertRaises(CannotSharpen) as ctx:
            class2_cell(0, 4e6)
        self.assertIn("couldn't map any ground", str(ctx.exception))
        self.assertEqual(class2_cell(int(0.12 * 4e6), 4e6), 2)


class TestGroundSteps(unittest.TestCase):
    """The ground steps' calls, with PDAL and GDAL mocked.

    Mutations that turn it red: SMRF run on a survey that has class 2 in any
    tile, or not run when no tile has it; SMRF on the noise or overlap
    points, or on top of the survey's own classes; the DEM mosaic at the default resolution, or a coarser
    DEM upsampled nearest (2 x 2 blocks in the hillshade), whether dem_ground
    stops asking or merge_dem_tiles stops forwarding; require_ground's call
    removed, so a ground grid with no height goes on to claim the whole area;
    a phase's results (the parts read, the strips cut, the TINs) collected
    without a progress write (the reaper fails a long dense job while it
    works); a tile read whole by one process; the
    strips cut without `--stream`, from a part of the neighbour's ground
    only, from the tile's own ground as well (its points meshed twice), or
    from a tile that is not beside it; a TIN job handed its neighbours'
    files instead of its strips, or without its own ground; the TIN pool
    sized without the strips, or by the neighbours' whole files (an area of
    dense tiles then runs out of memory, or one job at a time); and the
    ZIP's point clouds left on disk beside the strips."""

    def laz_ground(self, points, tin_workers=None, apart=False):
        """laz_ground on two tiles of 6 M points, side by side or 8 km
        `apart`, with PDAL mocked: `points(name)` is the point count of a
        ground or strips file it writes. Returns (PDAL commands, result, TIN
        jobs, files left, the files each strips cut reads)."""
        import json
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        import sharpen

        calls, tins = [], []

        def fake_run(*command):
            calls.append(command)
            return ""

        def summary(path):
            name = Path(path).name
            west = 10_000 if apart and name == "b.laz" else 2000 * (name == "b.laz")
            bounds = {"minx": west, "maxx": west + 2000, "miny": 0, "maxy": 2000}
            made = name.startswith(("ground-", "strips-"))
            return {
                "bounds": bounds,
                "num_points": points(name) if made else 6_000_000,
                "srs": {"units": {"horizontal": "metre", "vertical": ""}},
            }

        def tin(job):
            tins.append(job)
            return job[4]

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(sharpen, "run", side_effect=fake_run),
            mock.patch.object(sharpen, "las_summary", side_effect=summary),
            mock.patch.object(sharpen.pipeline, "select_surveys_by_layer") as select,
            mock.patch.object(sharpen, "ProcessPoolExecutor", ThreadPoolExecutor),
            mock.patch.object(sharpen, "_tin_tile", side_effect=tin),
            mock.patch.object(sharpen.pipeline, "available_memory", return_value=2**34),
            mock.patch.object(
                sharpen, "tin_workers", tin_workers or sharpen.tin_workers
            ),
            mock.patch.object(sharpen.pipeline, "merge_dem_tiles"),
            mock.patch.object(sharpen.pipeline, "_write_progress"),
        ):
            clouds = [Path(tmp) / "a.laz", Path(tmp) / "b.laz"]
            for cloud in clouds:
                cloud.touch()
            select.return_value = mock.Mock(terrain_tiles=[str(c) for c in clouds])
            result = sharpen.laz_ground(clouds, "g.tif", Path(tmp), 2)
            left = sorted(f.name for f in Path(tmp).iterdir())
            cuts = {
                spec.stem: [
                    Path(stage["filename"]).name
                    for stage in json.loads(spec.read_text())["pipeline"]
                    if stage["type"] == "readers.las"
                ]
                for spec in Path(tmp).glob("strips-*.json")
            }
        return [" ".join(c) for c in calls], result, tins, left, cuts

    def test_class_2_while_any_tile_has_it(self):
        # Tile b has no class 2, but a does: b is left to the fill, never SMRF.
        calls, result, *_ = self.laz_ground(
            lambda name: 500_000 if name.startswith("ground-0-") else 0
        )
        self.assertEqual(result, (16, "class-2"))
        reads = [c for c in calls if " translate " in c]
        # Each tile's 6 M points in two parts, side by side.
        part = sharpen_module.PART_POINTS
        self.assertEqual(len(reads), 4)
        for command in reads:
            self.assertIn("--filters.range.limits=Classification[2:2]", command)
            self.assertNotIn("smrf", command.lower())
        for start, count in ((0, part), (part, 6_000_000 - part)):
            ranged = f"--readers.las.start={start} --readers.las.count={count}"
            self.assertEqual(sum(ranged in c for c in reads), 2)

    def test_a_tin_job_reads_its_tile_and_its_neighbours_strips(self):
        from unittest import mock

        sized = mock.Mock(return_value=2)
        # Each tile has 6 M ground points, 400 k of its neighbour's beside it.
        calls, _, tins, left, cuts = self.laz_ground(
            lambda name: 400_000 if name.startswith("strips-") else 3_000_000,
            tin_workers=sized,
        )
        for command in (c for c in calls if " pipeline " in c):
            self.assertIn("pdal pipeline --stream", command)
        self.assertEqual(
            cuts,
            {
                "strips-0": ["ground-1-0.las", "ground-1-1.las"],
                "strips-1": ["ground-0-0.las", "ground-0-1.las"],
            },
        )
        self.assertEqual(
            sorted([Path(f).name for f in job[2]] for job in tins),
            [
                ["ground-0-0.las", "ground-0-1.las", "strips-0.las"],
                ["ground-1-0.las", "ground-1-1.las", "strips-1.las"],
            ],
        )
        self.assertEqual(sized.call_args.args[:2], (2, 6_400_000))
        self.assertNotIn("a.laz", left)
        self.assertNotIn("b.laz", left)

    def test_a_tile_with_no_neighbour_has_no_strips(self):
        calls, _, tins, _, cuts = self.laz_ground(lambda name: 3_000_000, apart=True)
        self.assertEqual(cuts, {})
        self.assertEqual([c for c in calls if " pipeline " in c], [])
        self.assertEqual(
            sorted([Path(f).name for f in job[2]] for job in tins),
            [
                ["ground-0-0.las", "ground-0-1.las"],
                ["ground-1-0.las", "ground-1-1.las"],
            ],
        )

    def test_smrf_only_when_no_tile_has_class_2(self):
        calls, result, *_ = self.laz_ground(
            lambda name: 500_000 if name.startswith("ground-smrf") else 0
        )
        self.assertEqual(result, (16, "smrf"))
        smrf = [c for c in calls if " smrf " in c]
        self.assertEqual(len(smrf), 2)
        for command in smrf:
            # Noise and overlap dropped, every class wiped before SMRF.
            self.assertIn("Classification![7:7]", command)
            self.assertIn("Classification![12:12]", command)
            self.assertIn("Classification![18:18]", command)
            self.assertIn("Classification[:]=0", command)
        # Its ground is then taken as class 2 is.
        self.assertEqual(
            sum("Classification[2:2]" in c and "smrf-" in c for c in calls), 4
        )

    def test_smrf_finding_no_ground_is_refused(self):
        with self.assertRaises(CannotSharpen) as ctx:
            self.laz_ground(lambda name: 0)
        self.assertIn("couldn't map any ground", str(ctx.exception))

    def test_dems_mosaic_at_the_finest_cell_upsampled_bilinear(self):
        from unittest import mock

        import sharpen

        files = [Path("a.tif"), Path("b.tif"), Path("c.tif")]
        with (
            mock.patch.object(sharpen.pipeline, "merge_dem_tiles") as merge,
            mock.patch.object(sharpen, "dem_zone", return_value=None),
            mock.patch.object(
                sharpen, "metric_dem", side_effect=lambda path, out, zone: path
            ),
        ):
            sharpen.dem_ground(files, [2, 0], "g.tif")
        merge.assert_called_once_with(
            [files[2], files[0]], "g.tif", resolution="highest", resample="bilinear"
        )

    def test_a_ground_grid_with_no_height_is_refused_before_the_footprint(self):
        from types import SimpleNamespace
        from unittest import mock

        import sharpen

        contents = SimpleNamespace(dem_files=[Path("a.tif")], las_files=[])
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(
                sharpen.pipeline, "extract_elvis_zip", return_value=contents
            ),
            mock.patch.object(sharpen, "extraction_month", return_value=None),
            mock.patch.object(sharpen, "dem_cell", return_value=1.0),
            mock.patch.object(sharpen, "dem_ground"),
            mock.patch.object(
                sharpen.pipeline, "raster_has_valid_pixels", return_value=False
            ),
            mock.patch.object(sharpen.pipeline, "compute_data_footprint") as footprint,
        ):
            args = SimpleNamespace(zip="in.zip", out=tmp, workers=1, metrics_json=None)
            with self.assertRaises(CannotSharpen) as ctx:
                sharpen.sharpen(args)
        self.assertIn("couldn't map any ground", str(ctx.exception))
        footprint.assert_not_called()

    def test_merge_forwards_the_cell_and_the_resampling(self):
        from unittest import mock

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(pipeline, "gdal") as gdal,
            mock.patch.object(pipeline, "_distinct_raster_crs", return_value={"one"}),
        ):
            gdal.Open.return_value.GetRasterBand.return_value.GetNoDataValue.return_value = -9999
            out = os.path.join(tmp, "g.tif")
            pipeline.merge_dem_tiles([Path("a.tif")], out)
            legacy = gdal.BuildVRT.call_args.kwargs
            pipeline.merge_dem_tiles(
                [Path("a.tif")], out, resolution="highest", resample="bilinear"
            )
            sharpened = gdal.BuildVRT.call_args.kwargs
        # The legacy pipeline's mosaic, as it was: gdalbuildvrt's defaults.
        self.assertEqual(legacy["resolution"], "average")
        self.assertNotIn("resampleAlg", legacy)
        self.assertEqual(sharpened["resolution"], "highest")
        self.assertEqual(sharpened["resampleAlg"], "bilinear")

    def test_each_phase_reports_progress_per_job(self):
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        import sharpen

        summary = {
            "bounds": {"minx": 0, "maxx": 2000, "miny": 0, "maxy": 2000},
            "num_points": 500_000,
            "srs": {"units": {"horizontal": "metre", "vertical": ""}},
        }
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(sharpen, "run", return_value=""),
            mock.patch.object(sharpen, "las_summary", return_value=summary),
            mock.patch.object(sharpen.pipeline, "select_surveys_by_layer") as select,
            mock.patch.object(sharpen, "ProcessPoolExecutor", ThreadPoolExecutor),
            mock.patch.object(sharpen, "_tin_tile", side_effect=lambda job: job[4]),
            mock.patch.object(sharpen.pipeline, "available_memory", return_value=2**34),
            mock.patch.object(sharpen.pipeline, "merge_dem_tiles"),
            mock.patch.object(sharpen.pipeline, "_write_progress") as progress,
        ):
            tiles = [Path(tmp) / name for name in ("a.laz", "b.laz", "c.laz")]
            for tile in tiles:
                tile.touch()
            select.return_value = mock.Mock(terrain_tiles=[str(t) for t in tiles])
            sharpen.laz_ground(tiles, "g.tif", Path(tmp), 2)
        by_phase = {}
        for call in progress.call_args_list:
            by_phase.setdefault(call.args[2], []).append(call.args[:2])
        # Each long phase reports as it goes: a part read, a cut, a TIN.
        self.assertEqual(
            by_phase,
            {phase: [(1, 3), (2, 3), (3, 3)] for phase in ("ground", "strips", "tin")},
        )


LEAK = "Katoomba201804-LID2-C3-AHD_2506258_56_0002_0002.laz"


def _fails_in_a_pool():
    raise RuntimeError(f"pdal failed on {LEAK}")


class TestReportFailure(unittest.TestCase):
    """A failure leaves sharpen.py as its type and code locations, never its
    message, which can quote an input's ELVIS name. Mutations that turn it
    red: print the exception itself, and leave out a pool job's own frames
    (most of the work runs in pools, and the line is all the log gets)."""

    def test_a_pool_jobs_frames_without_its_message(self):
        from concurrent.futures import ProcessPoolExecutor

        with ProcessPoolExecutor(1) as pool:
            try:
                pool.submit(_fails_in_a_pool).result()
            except RuntimeError as error:
                report = pipeline.report_failure(error, "sharpen")
        line = _fails_in_a_pool.__code__.co_firstlineno + 1
        self.assertIn(f"test_sharpen.py:{line}", report)
        for part in ("Katoomba", "2506258", "pdal failed"):
            self.assertNotIn(part, report)

    def test_main_reports_no_message(self):
        import contextlib
        import io
        import sys
        from unittest import mock

        import sharpen

        leak = "Katoomba201804-LID2-C3-AHD_2506258_56_0002_0002.laz"
        err = io.StringIO()
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(
                sharpen, "sharpen", side_effect=RuntimeError(f"pdal failed on {leak}")
            ),
            mock.patch.object(sys, "argv", ["sharpen.py", "in.zip", tmp]),
            contextlib.redirect_stderr(err),
            self.assertRaises(SystemExit) as ctx,
        ):
            sharpen.main()
        self.assertEqual(ctx.exception.code, 1)
        self.assertIn("RuntimeError at", err.getvalue())
        self.assertIn("sharpen.py:", err.getvalue())
        for part in ("Katoomba", "2506258", "pdal failed"):
            self.assertNotIn(part, err.getvalue())


class TestTinWorkers(unittest.TestCase):
    """Mutations that turn it red: the pool sized by CPUs alone, so eight
    dense TIN jobs at once run a 16 GB task out of memory; a job that fits in
    memory alone refused because it misses the pool's share; one that
    doesn't fit run anyway (an out-of-memory kill after the work); and free
    memory read with the page cache, or the half of it read more than once,
    counted as held, or below zero."""

    def test_bounded_by_memory_as_well_as_cpus(self):
        gib = 2**30
        # A job of ~45 M ground points: nine Category 1 tiles' worth.
        self.assertEqual(tin_workers(8, 45_000_000, 16 * gib), 1)
        self.assertEqual(tin_workers(8, 5_000_000, 16 * gib), 8)
        self.assertEqual(tin_workers(8, 5_000_000, 4 * gib), 2)

    def test_refused_only_when_one_job_alone_wont_fit(self):
        bpp = sharpen_module.TIN_BYTES_PER_POINT
        gib = 2**30
        # 55 M points need 11.55 GB: over the pool's 70 % of 15 GiB, under all of it.
        self.assertEqual(tin_workers(8, 55_000_000, 15 * gib), 1)
        self.assertEqual(tin_workers(8, 1000, 1000 * bpp), 1)
        with self.assertRaises(CannotSharpen) as ctx:
            tin_workers(8, 1001, 1000 * bpp)
        from worker_common import TOO_BIG

        self.assertEqual(str(ctx.exception), TOO_BIG)
        with self.assertRaises(CannotSharpen):
            tin_workers(8, 1, 0)

    def write(self, root, files):
        for name, text in files.items():
            (root / name).write_text(text)

    def test_free_memory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            meminfo = root / "meminfo"
            meminfo.write_text("MemTotal: 16000000 kB\nMemAvailable: 10000000 kB\n")
            cgroup = root / "cg"
            cgroup.mkdir()
            free = pipeline.available_memory(meminfo, cgroup)
            self.assertEqual(free, 10_000_000 * 1024)  # no cgroup files: the host's
            self.write(cgroup, {"memory.max": "max\n"})
            self.assertEqual(pipeline.available_memory(meminfo, cgroup), free)
            # A 4 GiB limit, 3 GiB charged of which 2 GiB is page cache, half
            # of it read more than once.
            self.write(
                cgroup,
                {
                    "memory.max": f"{4 * 2**30}\n",
                    "memory.current": f"{3 * 2**30}\n",
                    "memory.stat": f"anon 1\ninactive_file {2**30}\n"
                    f"active_file {2**30}\n",
                },
            )
            self.assertEqual(pipeline.available_memory(meminfo, cgroup), 3 * 2**30)
            self.write(cgroup, {"memory.current": f"{9 * 2**30}\n"})
            self.assertEqual(pipeline.available_memory(meminfo, cgroup), 0)


class TestMosaic(unittest.TestCase):
    """Mutations that turn it red: a wrong offset in the tiles the mosaic reads
    (the fill lands a tile away) or bounds that don't match them."""

    def test_each_tile_lands_in_its_place(self):
        bx, by = 1000, 2000
        grid = z15_mosaic(
            lambda x, y: np.full((256, 256), x * 10 + y, np.float32), bx, by
        )
        for row in range(4):
            for col in range(4):
                x, y = 2 * bx - 1 + col, 2 * by - 1 + row
                self.assertEqual(
                    float(grid[row * 256 + 128, col * 256 + 128]), x * 10 + y
                )

    def test_bounds_are_those_tiles(self):
        bx, by = 1000, 2000
        west, south, east, north = mosaic_bounds(bx, by)
        self.assertEqual(
            (west, north), dem.tile_bounds_3857(15, 2 * bx - 1, 2 * by - 1)[0::3]
        )
        tw, ts, te, tn = dem.tile_bounds_3857(14, bx, by)
        span = te - tw
        self.assertAlmostEqual(east - west, 2 * span)
        self.assertAlmostEqual(north - south, 2 * span)
        self.assertAlmostEqual(west, tw - span / 2)


class TestSharpenBlock(unittest.TestCase):
    """A block's work files are named by its position, never its tile: a
    traceback that prints a path then says nothing of where. Mutation that
    turns it red: name them `{bx}-{by}` again."""

    def test_work_files_name_no_tile(self):
        from unittest import mock

        import sharpen

        bx, by = 15031, 9824
        with tempfile.TemporaryDirectory() as tmp:
            reader = mock.Mock()
            reader.get.return_value = None
            sharpen._ctx.update(
                heights=reader, slope=reader, ground="g", zmax=16, work=Path(tmp)
            )
            n = 2 * 256 * 2 + 2 * sharpen.MARGIN_PX
            with (
                mock.patch.object(
                    sharpen, "_warp", return_value=np.full((n, n), 500.0, np.float32)
                ),
                mock.patch.object(sharpen.pipeline, "gdal") as gdal,
            ):
                count = sharpen_block((3, bx, by))
            names = sorted(os.listdir(tmp))
            written = [
                c.args[0]
                for c in gdal.GetDriverByName.return_value.Create.call_args_list
                if c.args[0]  # in-memory datasets have no name
            ]
        self.assertGreater(count, 0)
        self.assertEqual(names, ["block-3.sqlite"])
        self.assertEqual([os.path.basename(w) for w in written], ["contour-3.tif"])
        for name in names + written:
            self.assertNotIn(str(bx), name)
            self.assertNotIn(str(by), name)


class TestContourArchive(unittest.TestCase):
    """Mutation that turns it red: converting an empty MBTiles (pmtiles raises,
    and the job fails) instead of leaving the contours to the statewide layer."""

    def test_no_contour_crosses_the_area(self):
        import sqlite3
        from unittest import mock

        import sharpen

        def fake_run(*command):
            if "MVT" in command:
                db = sqlite3.connect(command[command.index("MVT") + 1])
                db.execute(
                    "create table tiles (zoom_level, tile_column, tile_row, tile_data)"
                )
                db.commit()
                db.close()
            return ""

        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(sharpen, "run", side_effect=fake_run),
                mock.patch.object(sharpen.pipeline, "gdal"),
                mock.patch("pmtiles.convert.mbtiles_to_pmtiles") as convert,
            ):
                made = contour_archive(
                    Path(tmp), Path(tmp), "Elevation: made up.", NSW["contourSpec"]
                )
            self.assertFalse(made)
            convert.assert_not_called()
            self.assertEqual(os.listdir(tmp), [])

    # Mutation: `attribution.replace("Elevation", "Contours")` in
    # `contour_archive` in place of renaming the leading label only: a line that
    # holds the word twice ("3D Elevation Program") reads "3D Contours Program".
    def test_only_the_leading_label_of_the_credit_becomes_contours(self):
        from unittest import mock

        import sharpen

        commands = []
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(
                    sharpen, "run", side_effect=lambda *c: commands.append(c) or ""
                ),
                mock.patch.object(sharpen.pipeline, "gdal"),
            ):
                contour_archive(
                    Path(tmp),
                    Path(tmp),
                    credit(SIM_UTAH, None),
                    SIM_UTAH["contourSpec"],
                )
        (ogr,) = [c for c in commands if "MVT" in c]
        described = [a for a in ogr if a.startswith("DESCRIPTION=")]
        self.assertEqual(
            described,
            [
                "DESCRIPTION=Contours: derived from a LiDAR survey, U.S. Geological "
                "Survey 3D Elevation Program."
            ],
        )

    # Mutation: call `contour_lines` without `spec=spec` in `contour_archive`:
    # a sharpened area in a foot region is cut in metres, and the clients label
    # its lines in feet.
    def test_the_regions_spec_cuts_the_lines(self):
        from unittest import mock

        import sharpen

        specs = []
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(sharpen, "run", return_value=""),
                mock.patch.object(sharpen.pipeline, "gdal"),
                mock.patch.object(
                    sharpen.dem,
                    "contour_lines",
                    lambda *a, **k: specs.append(k["spec"]),
                ),
            ):
                contour_archive(
                    Path(tmp), Path(tmp), "Elevation: made up.", SIM_UTAH["contourSpec"]
                )
        self.assertEqual(specs, [{"unit": "ft", "interval": 40, "majorEvery": 200}])


class TestDiskFull(unittest.TestCase):
    """A failure on a full disk reads as "too big".

    Mutation that turns it red: remove the too_big_if_disk_full line from
    sharpen(), invert its free-space comparison (`<` to `>=`), or remove its
    errno check."""

    def _sharpen_failing(self, free, failure=None):
        from types import SimpleNamespace
        from unittest import mock

        usage = SimpleNamespace(free=free)
        with tempfile.TemporaryDirectory() as out:
            args = SimpleNamespace(out=out, zip="x.zip", workers=1)
            with (
                mock.patch.object(
                    sharpen_module.pipeline,
                    "extract_elvis_zip",
                    side_effect=failure
                    or RuntimeError("pdal wrote nothing to secret.laz"),
                ),
                mock.patch.object(
                    sharpen_module.shutil, "disk_usage", return_value=usage
                ),
            ):
                sharpen_module.sharpen(args)

    def test_a_full_disk_is_too_big(self):
        with self.assertRaises(sharpen_module.CannotSharpen) as raised:
            self._sharpen_failing(free=0)
        self.assertEqual(str(raised.exception), sharpen_module.TOO_BIG)

    def test_enospc_is_too_big_whatever_the_free_space_reads(self):
        # The space can be given back as the failure unwinds.
        with self.assertRaises(sharpen_module.CannotSharpen) as raised:
            self._sharpen_failing(
                free=10**12,
                failure=OSError(sharpen_module.errno.ENOSPC, "No space left"),
            )
        self.assertEqual(str(raised.exception), sharpen_module.TOO_BIG)

    def test_another_oserror_with_room_left_is_untouched(self):
        with self.assertRaises(OSError) as raised:
            self._sharpen_failing(
                free=10**12,
                failure=OSError(sharpen_module.errno.EACCES, "Permission denied"),
            )
        self.assertEqual(raised.exception.errno, sharpen_module.errno.EACCES)

    def test_a_failure_with_room_left_is_untouched(self):
        with self.assertRaises(RuntimeError):
            self._sharpen_failing(free=sharpen_module.DISK_FULL_BYTES)


class TestWritePmtilesFailure(unittest.TestCase):
    """A conversion that fails part-way (a full disk) must not truncate or
    replace the good archive at the final name."""

    def convert_and_fail(self, raises):
        def convert(_mbtiles, out, _maxzoom):
            Path(out).write_bytes(b"partial")
            if raises:
                raise OSError("no space left on device")
            Path(out).write_bytes(b"whole")

        return mock.patch("pmtiles.convert.mbtiles_to_pmtiles", side_effect=convert)

    # Mutation: `write_pmtiles` converts to `out` in place of `part`: the half
    # file replaces `b"good"`.
    def test_the_good_archive_survives_a_failed_conversion(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            out.write_bytes(b"good")
            with self.convert_and_fail(True), self.assertRaises(OSError):
                sharpen_module.write_pmtiles([(0, 0, 0, b"png")], out, {"name": "t"})
            self.assertEqual(out.read_bytes(), b"good")
            self.assertFalse((Path(tmp) / "heights.part.pmtiles").exists())

    # Mutation: `part.replace(out)` dropped from `written_whole`: `out` keeps
    # `b"good"` and the whole file is lost with the `.part`.
    def test_a_whole_conversion_replaces_it_and_leaves_no_part(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            out.write_bytes(b"good")
            with self.convert_and_fail(False):
                sharpen_module.write_pmtiles([(0, 0, 0, b"png")], out, {"name": "t"})
            self.assertEqual(out.read_bytes(), b"whole")
            self.assertEqual(os.listdir(tmp), ["heights.pmtiles"])


if __name__ == "__main__":
    unittest.main()
