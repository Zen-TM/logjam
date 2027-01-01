"""Unit tests for the pure pieces of area_export.py: the MGA zone, which steps
a set of layers needs, the credit line, the tiles over a box, and the layer
names, formats and refusal sentence shared/src/areaExport.ts declares, and the
archive reader against one pmtiles itself wrote. The GDAL steps need the worker image, so they are not
run here (topo/AGENTS.md).
"""

import json
import math
import os
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import _native_stub  # noqa: F401,E402

import regions  # noqa: E402
from _native_stub import is_stubbed  # noqa: E402

from build_nsw_dem import NSW_CONTOURS as NSW_SPEC  # noqa: E402
from area_export import (  # noqa: E402
    AREA_CELL_M,
    CELL_M,
    FORMATS,
    MAX_SIDE_KM,
    LAYERS,
    LAYERS_BY_FORMAT,
    MBTILES_ZOOMS,
    STYLE_SLOPE_BANDS,
    ROUTED_FROM,
    Area,
    AreaOutsideTerrain,
    area_credit_line,
    area_from,
    credit_line,
    export_zoom,
    filled_borders,
    lidar_blocks,
    LIDAR_MARKER,
    margin_credit,
    HILLSHADE_FLAT,
    HILLSHADE_MAX_ALPHA,
    hillshade_colours,
    mbtiles_settings,
    mga_epsg,
    grid_extent,
    slope_colours,
    plan,
    region_keys,
    region_top_zoom,
    tile_archive,
    tile_range,
)

_AREA_EXPORT_TS = os.path.join(
    os.path.dirname(__file__), "..", "..", "shared", "src", "areaExport.ts"
)
_SHARPEN_TS = os.path.join(
    os.path.dirname(__file__), "..", "..", "shared", "src", "sharpen.ts"
)
# Simulated Utah's contour spec, read from regions.json, which holds the
# simulated regions whatever the switch says.
with open(regions.REGIONS_FILE, encoding="utf-8") as _f:
    UTAH_SPEC = next(r for r in json.load(_f)["regions"] if r["id"] == "simutah")[
        "contourSpec"
    ]
ATTRIBUTION = (
    "Derived from the NSW 5 m Digital Elevation Model, © State of New South "
    "Wales (Spatial Services), extracted October 2026. CC BY 3.0 AU."
)


class MgaZone(unittest.TestCase):
    """The zone `render_area` falls back to for a job that names no EPSG, as one
    queued before the API did."""

    # Mutation: an off-by-one in the zone, and a Katoomba export lands in
    # zone 55, a few hundred kilometres east of its own grid.
    def test_zone_of_the_box_centre(self):
        self.assertEqual(mga_epsg(150.3), 7856)  # Katoomba
        self.assertEqual(mga_epsg(147.0), 7855)
        self.assertEqual(mga_epsg(141.5), 7854)


class Plan(unittest.TestCase):
    # Mutation: read the heights only when they are asked for, and hillshade
    # or contours alone have nothing to be made from.
    def test_hillshade_and_contours_need_the_heights(self):
        self.assertTrue(plan(["hillshade"])["heights"])
        self.assertTrue(plan(["contours"])["heights"])
        self.assertFalse(plan(["slope"])["heights"])
        self.assertEqual(
            plan(["slope"]),
            {"heights": False, "slope": True, "hillshade": False, "contours": False},
        )


class Credit(unittest.TestCase):
    # Mutation: list the layers in the order asked, not the file's order.
    def test_one_line_for_every_layer_in_file_order(self):
        self.assertEqual(
            credit_line(["contours", "heights", "slope"], ATTRIBUTION),
            "Heights, slope and contours: derived from the NSW 5 m Digital "
            "Elevation Model, © State of New South Wales (Spatial Services), "
            "extracted October 2026. CC BY 3.0 AU.",
        )
        self.assertTrue(
            credit_line(["slope"], ATTRIBUTION).startswith("Slope: derived")
        )


class TestMarginCredit(unittest.TestCase):
    """The world's heights credit rides every heights, slope and hillshade layer
    of a filled region, whatever the box, and nothing else."""

    REGION = {
        "borders": [[[0, 0], [2, 0], [2, 2], [0, 2]]],
        "terrain": {"heights": {"margin": True}, "slope": {"margin": True}},
    }
    WORLD = {"terrain": {"heights": {"credit": "Elevation: the world's DEM, CC0."}}}

    def credit(self, layers=("heights", "slope"), region=None, world=None):
        return margin_credit(region or self.REGION, list(layers), world or self.WORLD)

    # Mutation: keep only `heights` and `slope` in `margin_credit`'s `held`, and
    # a hillshade, drawn from the same filled pixels, names the region alone. The
    # call takes no box: one wholly inside the borders can hold filled water or
    # a filled hole, so it is credited all the same.
    def test_a_filled_region_credits_the_world_for_any_box(self):
        self.assertEqual(
            self.credit(("heights", "slope", "hillshade")),
            "Heights, slope and hillshade: the world's DEM, CC0.",
        )

    # Mutation: ask `world_fill_credit` for the heights' declaration for the
    # slope too, and a slope nobody filled names the world.
    def test_a_slope_not_filled_is_not_credited_to_the_world(self):
        region = {
            "borders": self.REGION["borders"],
            "terrain": {"heights": {"margin": True}, "slope": {}},
        }
        self.assertEqual(
            self.credit(("heights", "slope", "hillshade"), region=region),
            "Heights and hillshade: the world's DEM, CC0.",
        )
        self.assertIsNone(self.credit(("slope",), region=region))

    # Mutation: list `contours` with the layers the world's heights can be in,
    # or credit a contours-only export, and a file whose lines are cut from the
    # region's own data names the world.
    def test_contours_are_never_credited_to_the_world(self):
        self.assertEqual(
            self.credit(("heights", "contours")), "Heights: the world's DEM, CC0."
        )
        self.assertIsNone(self.credit(("contours",)))

    # Mutation: leave `contours` out whatever the declaration says, and lines
    # cut from the world's heights (margin_fill.py's strip) go uncredited.
    def test_filled_contours_are_credited_to_the_world(self):
        region = {
            "borders": self.REGION["borders"],
            "terrain": {"heights": {"margin": True}, "contours": {"margin": True}},
        }
        self.assertEqual(
            self.credit(("contours",), region=region),
            "Contours: the world's DEM, CC0.",
        )

    # Mutation: drop the `mine.get("margin")` test in `world_fill_credit`, and
    # a region whose archive is not filled (prod's NSW) credits a world that
    # put no pixel in it; drop the world's heights test, and prod's world,
    # which declares none, fails reading a credit off nothing.
    def test_nothing_is_added_where_the_archive_is_not_filled_or_the_world_has_none(
        self,
    ):
        bare = {
            "borders": self.REGION["borders"],
            "terrain": {"heights": {"id": "built"}},
        }
        self.assertIsNone(self.credit(region=bare))
        self.assertIsNone(self.credit(world={"terrain": {}}))

    # Mutation: return the borders whatever the declaration says, and prod's
    # NSW, not filled, has its contours cut at a ring drawn a little outside the
    # real border; return None for a filled region, and the cut never happens.
    def test_the_borders_cut_contours_only_where_the_archive_is_filled(self):
        self.assertEqual(filled_borders(self.REGION), self.REGION["borders"])
        self.assertIsNone(
            filled_borders({"borders": [], "terrain": {"heights": {"id": "built"}}})
        )


class Tiles(unittest.TestCase):
    def test_the_tiles_cover_the_box(self):
        # Katoomba, about 2 km square, at z15 (~1 km tiles here).
        x0, y0, x1, y1 = tile_range((150.30, -33.73, 150.32, -33.71), 15)
        self.assertEqual((x1 - x0 + 1, y1 - y0 + 1), (3, 3))
        self.assertEqual(x0, int((150.30 + 180) / 360 * 2**15))


@unittest.skipIf(is_stubbed("pmtiles"), "needs pmtiles")
class ArchiveReads(unittest.TestCase):
    # Mutation: stop at the root directory, or read a tile without the tile
    # data offset, and tiles behind a leaf directory come back wrong.
    def test_tiles_match_pmtiles_own_reader(self):
        import io
        import random

        from pmtiles.reader import MemorySource, Reader
        from pmtiles.tile import Compression, TileType, zxy_to_tileid
        from pmtiles.writer import Writer

        from area_export import Archive

        rng = random.Random(7)
        # Scattered ids and sizes, enough that the root overflows into leaves.
        tiles = {
            (x, y): rng.randbytes(rng.randint(1, 40))
            for x, y in {
                (rng.randrange(4096), rng.randrange(4096)) for _ in range(20000)
            }
        }
        buf = io.BytesIO()
        writer = Writer(buf)
        for x, y in sorted(tiles, key=lambda xy: zxy_to_tileid(12, *xy)):
            writer.write_tile(zxy_to_tileid(12, x, y), tiles[(x, y)])
        writer.finalize(
            {
                "tile_type": TileType.PNG,
                "tile_compression": Compression.NONE,
                "min_zoom": 12,
                "max_zoom": 12,
                "min_lon_e7": 0,
                "min_lat_e7": 0,
                "max_lon_e7": 0,
                "max_lat_e7": 0,
                "center_zoom": 12,
                "center_lon_e7": 0,
                "center_lat_e7": 0,
            },
            {"attribution": "made up"},
        )
        source = MemorySource(buf.getvalue())
        self.assertGreater(Reader(source).header()["leaf_directory_length"], 0)

        archive = Archive(source)
        self.assertEqual(archive.metadata()["attribution"], "made up")
        for (x, y), data in list(tiles.items())[:500]:
            self.assertEqual(archive.get(12, x, y), data)
        absent = next(
            (x, y) for x in range(4096) for y in range(4096) if (x, y) not in tiles
        )
        self.assertIsNone(archive.get(12, *absent))


@unittest.skipUnless(
    not is_stubbed("osgeo"), "needs real GDAL/PROJ (skipped under host stub)"
)
class GridExtent(unittest.TestCase):
    # Mutation: return the box itself as `around`, or swap floor and ceil, and
    # the rectangle's corners (the box is rotated in the grid) come out no-data.
    def test_the_mosaic_reaches_every_corner_of_the_rectangle(self):
        from osgeo import osr

        boxes = [
            ((150.28, -33.75, 150.36, -33.69), 7856),  # Katoomba, MGA 56
            ((168.6, -44.7, 168.7, -44.6), 2193),  # Queenstown, NZTM
            ((-110.9, 38.2, -110.7, 38.3), 32612),  # Utah, UTM 12 north
        ]
        for box, epsg in boxes:
            with self.subTest(epsg=epsg):
                self.check_corners(osr, box, epsg)

    def check_corners(self, osr, box, epsg):
        rect, around = grid_extent(box, epsg)

        self.assertTrue(all(v % CELL_M == 0 for v in rect), rect)
        west, south, east, north = around
        self.assertTrue(
            west < box[0] and south < box[1] and east > box[2] and north > box[3],
            (around, box),
        )

        wgs84, grid = osr.SpatialReference(), osr.SpatialReference()
        wgs84.ImportFromEPSG(4326)
        grid.ImportFromEPSG(epsg)
        for srs in (wgs84, grid):
            srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        to_grid = osr.CoordinateTransformation(wgs84, grid)
        to_wgs84 = osr.CoordinateTransformation(grid, wgs84)
        for lon, lat in [(x, y) for x in (box[0], box[2]) for y in (box[1], box[3])]:
            x, y, _ = to_grid.TransformPoint(lon, lat)
            self.assertTrue(rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3])
        for x, y in [(x, y) for x in (rect[0], rect[2]) for y in (rect[1], rect[3])]:
            lon, lat, _ = to_wgs84.TransformPoint(x, y)
            self.assertTrue(west <= lon <= east and south <= lat <= north, (lon, lat))


class MbtilesColours(unittest.TestCase):
    """An MBTiles colours its slope through a colour table: a band takes
    fromDeg up to, not including, toDeg."""

    # Mutation: let a band run through toDeg, and a 60° cliff past the last
    # band is drawn in the 50–60 colour.
    def test_a_band_stops_before_its_toDeg(self):
        table = slope_colours(
            [
                {"fromDeg": 40, "toDeg": 50, "colour": "#ff000080"},
                {"fromDeg": 50, "toDeg": 60, "colour": "#0000ffff"},
            ]
        )
        clear, red, blue = (0, 0, 0, 0), (255, 0, 0, 128), (0, 0, 255, 255)
        self.assertEqual(
            [table[d] for d in (39, 40, 49, 50, 59, 60, 255)],
            [clear, red, red, blue, blue, clear, clear],
        )


class HillshadeOverlay(unittest.TestCase):
    """An MBTiles hillshade is see-through, so an app's basemap shows under
    it."""

    # Mutation: draw the shades opaque, as the job pipeline does, and the
    # file hides the basemap; or leave flat ground tinted, and a plain is a
    # grey sheet.
    def test_flat_ground_and_no_data_are_clear_and_slopes_translucent(self):
        table = hillshade_colours()
        self.assertEqual(len(table), 256)
        self.assertEqual(table[0], (0, 0, 0, 0))  # gdaldem's no-data
        self.assertEqual(table[HILLSHADE_FLAT], (0, 0, 0, 0))
        self.assertTrue(
            all(0 < a <= HILLSHADE_MAX_ALPHA < 255 for *_, a in table[1:HILLSHADE_FLAT])
        )
        self.assertTrue(
            all(0 < a <= HILLSHADE_MAX_ALPHA for *_, a in table[HILLSHADE_FLAT + 1 :])
        )

    # Mutation: shade the sunny side black or the shady side white, and the
    # relief reads inside out.
    def test_shadow_is_black_and_light_is_white_deepening_away_from_flat(self):
        table = hillshade_colours()
        self.assertEqual(table[1], (0, 0, 0, HILLSHADE_MAX_ALPHA))
        self.assertEqual(table[255], (255, 255, 255, HILLSHADE_MAX_ALPHA))
        alphas = [a for *_, a in table]
        self.assertEqual(
            alphas[1 : HILLSHADE_FLAT + 1],
            sorted(alphas[1 : HILLSHADE_FLAT + 1], reverse=True),
        )
        self.assertEqual(alphas[HILLSHADE_FLAT:], sorted(alphas[HILLSHADE_FLAT:]))


@unittest.skipUnless(
    not is_stubbed("osgeo"), "needs real GDAL (skipped under host stub)"
)
class HillshadeOfFlatGround(unittest.TestCase):
    # Mutation: get flat ground's shade wrong (truncate it, say), and every
    # plain in the file is a faint grey sheet.
    def test_gdaldem_shades_flat_ground_as_hillshade_flat(self):
        import numpy as np
        from osgeo import gdal

        from pipeline import HILLSHADE_DEFAULTS

        gdal.UseExceptions()
        dem = gdal.GetDriverByName("MEM").Create("", 8, 8, 1, gdal.GDT_Float32)
        dem.SetGeoTransform((0, 5, 0, 0, 0, -5))
        dem.GetRasterBand(1).Fill(300)
        shade = gdal.DEMProcessing(
            "", dem, "hillshade", format="MEM",
            azimuth=HILLSHADE_DEFAULTS["azimuth"],
            altitude=HILLSHADE_DEFAULTS["altitude"],
            zFactor=HILLSHADE_DEFAULTS["zFactor"], computeEdges=True,
        )  # fmt: skip
        values = np.unique(shade.GetRasterBand(1).ReadAsArray())
        self.assertEqual(values.tolist(), [HILLSHADE_FLAT])


@unittest.skipUnless(
    not is_stubbed("osgeo"), "needs real GDAL (skipped under host stub)"
)
class StyledTile(unittest.TestCase):
    # Mutation: warp an RGBA COG of the colours (gdal_translate -expand rgba)
    # instead of the degrees, and a 0° slope comes out opaque black and a
    # band's alpha is lost.
    def test_a_clear_degree_stays_clear_and_a_band_keeps_its_alpha(self):
        import tempfile

        import numpy as np
        from osgeo import gdal, osr

        from area_export import SLOPE_NODATA, styled_tile, value_cog
        from build_nsw_dem import lonlat_to_tile
        from pipeline import tile_to_bbox

        z = 13
        x, y = lonlat_to_tile(150.3, -33.7, z)
        west, south, east, north = tile_to_bbox(x, y, z)
        degrees = np.zeros((512, 512), np.uint8)
        degrees[:, 256:] = 45
        degrees[:256, :] = SLOPE_NODATA
        wgs84 = osr.SpatialReference()
        wgs84.ImportFromEPSG(4326)
        with tempfile.TemporaryDirectory() as tmp:
            source, cog = Path(tmp, "slope.tif"), Path(tmp, "slope-cog.tif")
            dataset = gdal.GetDriverByName("GTiff").Create(
                str(source), 512, 512, 1, gdal.GDT_Byte
            )
            dataset.SetProjection(wgs84.ExportToWkt())
            dataset.SetGeoTransform(
                (west, (east - west) / 512, 0, north, 0, -(north - south) / 512)
            )
            dataset.GetRasterBand(1).WriteArray(degrees)
            dataset = None
            value_cog(source, cog, SLOPE_NODATA)
            colours = np.array(
                slope_colours([{"fromDeg": 40, "toDeg": 50, "colour": "#ffff008c"}]),
                np.uint8,
            )
            tile = np.asarray(styled_tile(cog, colours, z, x, y))
        self.assertEqual(tuple(tile[200, 50]), (0, 0, 0, 0))  # 0°
        self.assertEqual(tuple(tile[200, 200]), (255, 255, 0, 0x8C))  # 45°
        self.assertEqual(tuple(tile[50, 50]), (0, 0, 0, 0))  # no data


class ClipToBox(unittest.TestCase):
    # Mutation: return the tile unclipped, and a z11 tile's contours run past
    # the box, where its slope and hillshade stop.
    def test_only_the_box_is_drawn(self):
        import numpy as np
        from PIL import Image

        from area_export import clip_to_box
        from pipeline import tile_to_bbox

        z, x, y = 11, 1879, 1227
        west, south, east, north = tile_to_bbox(x, y, z)
        # The tile's south-west quarter.
        box = (west - 1, south - 1, (west + east) / 2, (south + north) / 2)
        solid = Image.new("RGBA", (256, 256), (10, 20, 30, 255))
        alpha = np.asarray(clip_to_box(solid, box, z, x, y))[..., 3]
        self.assertEqual(int(alpha[128:, :128].min()), 255)
        self.assertEqual(int(alpha[:128, :].max()), 0)
        self.assertEqual(int(alpha[:, 128:].max()), 0)
        far = (west - 2, south - 2, west - 1, south - 1)
        self.assertEqual(clip_to_box(solid, far, z, x, y).getextrema()[3], (0, 0))


class MbtilesSettings(unittest.TestCase):
    # Mutation: ignore the snapshot's slopeBands, and an MBTiles is coloured
    # with the default bands, not the account's.
    def test_the_snapshots_bands_and_contour_style(self):
        bands = [{"fromDeg": 30, "toDeg": 90, "colour": "#ff000080"}]
        settings = mbtiles_settings(
            {STYLE_SLOPE_BANDS: bands, "contours": {"majorColour": "#112233ff"}},
            NSW_SPEC,
        )
        self.assertEqual(settings["slope"]["bands"], bands)
        self.assertEqual(settings["contours"]["majorColour"], "#112233ff")

    # Mutation: draw the 10 m lines from z11, and a zoomed-out MBTiles is a
    # brown smear the map never shows.
    def test_contours_step_as_the_map_does(self):
        from build_nsw_dem import CONTOUR_ZOOMS

        major, minor = mbtiles_settings({}, NSW_SPEC)["contours"]["zoomBands"]
        self.assertEqual(
            (major["zoomMin"], major["intervalM"]), (CONTOUR_ZOOMS["major"][0], 50)
        )
        self.assertEqual(
            (minor["zoomMin"], minor["intervalM"]), (CONTOUR_ZOOMS["minor"][0], 10)
        )
        self.assertEqual(minor["majorEveryN"], 5)
        # One band at every zoom the file can have, a 1 m area's z17 too, no
        # gap and no overlap.
        self.assertEqual(
            (major["zoomMin"], major["zoomMax"] + 1, minor["zoomMax"]),
            (MBTILES_ZOOMS[0], minor["zoomMin"], max(AREA_CELL_M)),
        )

    # Mutation: build the bands from NSW's constants (50 and 10) whatever spec is
    # passed: a foot region's lines are filtered at metre heights, and the
    # labels read in metres.
    def test_a_foot_regions_bands_and_label_unit_are_its_specs(self):
        major, minor = mbtiles_settings({}, UTAH_SPEC)["contours"]["zoomBands"]
        self.assertEqual((major["intervalM"], major["majorEveryN"]), (200, 1))
        self.assertEqual((minor["intervalM"], minor["majorEveryN"]), (40, 5))
        self.assertEqual(mbtiles_settings({}, UTAH_SPEC)["contours"]["unit"], "ft")
        self.assertEqual(mbtiles_settings({}, NSW_SPEC)["contours"]["unit"], "m")


def _label_texts(settings, elev):
    """What a z14 tile writes on a long major line at `elev`, from lines handed
    in as an area export hands them."""
    from unittest import mock

    import pipeline
    from pipeline import render_contours_tile, tile_to_bbox

    west, south, east, north = tile_to_bbox(15032, 9823, 14)
    mid = (south + north) / 2
    line = [[west + (east - west) * i / 8, mid] for i in range(9)]
    texts = []

    def record(draw, anchor, tile_x, tile_y, text, font):
        texts.append(text)
        return None

    with mock.patch.object(pipeline, "tile_label_box", record):
        render_contours_tile(
            {}, (west, south, east, north), 14, settings,
            [({"properties": {"elev": elev}}, line)],
        )  # fmt: skip
    return texts


@unittest.skipIf(is_stubbed("numpy") or is_stubbed("PIL"), "needs numpy and Pillow")
class ContourLabelUnit(unittest.TestCase):
    # Mutation: write "m" after every label again (`label = f"{int(elev)}m"`):
    # a foot region's MBTiles reads "1000m" on a line at 1000 ft.
    def test_a_label_is_in_the_unit_of_the_lines(self):
        self.assertEqual(
            _label_texts(mbtiles_settings({}, UTAH_SPEC), 1000), ["1000ft"]
        )
        self.assertEqual(_label_texts(mbtiles_settings({}, NSW_SPEC), 950), ["950m"])


@unittest.skipIf(is_stubbed("numpy") or is_stubbed("PIL"), "needs numpy and Pillow")
class ContoursDrawnFromLines(unittest.TestCase):
    # Mutation: have render_contours_tile ignore `contour_lines` (read its
    # contour_paths only), and an area MBTiles has no contours at all.
    def test_lines_handed_in_are_drawn(self):
        import numpy as np
        from pipeline import render_contours_tile, tile_to_bbox

        west, south, east, north = tile_to_bbox(15032, 9823, 14)
        line = [[west, (south + north) / 2], [east, (south + north) / 2]]
        tile = render_contours_tile(
            {}, (west, south, east, north), 14, mbtiles_settings({}, NSW_SPEC),
            [({"properties": {"elev": 950}}, line)],
        )  # fmt: skip
        self.assertGreater(int(np.asarray(tile)[..., 3].max()), 0)


@unittest.skipUnless(
    not is_stubbed("osgeo"), "needs real GDAL (skipped under host stub)"
)
class ContourTileLines(unittest.TestCase):
    # Mutation: get the inverse mercator wrong (or leave the lines in metres),
    # or drop one of the X/Y/Z open options, and every contour is drawn off
    # its tile.
    def test_a_tiles_lines_come_back_in_lon_lat(self):
        import tempfile

        from osgeo import gdal, ogr, osr

        from area_export import contour_lines

        from build_nsw_dem import lonlat_to_tile
        from pipeline import tile_to_bbox

        gdal.UseExceptions()
        # Well inside one z14 tile (about 2 km wide), so nothing is clipped.
        z = 14
        x, y = lonlat_to_tile(150.3, -33.7, z)
        west, south, east, north = tile_to_bbox(x, y, z)
        lon0, lat0 = (west + east) / 2, (south + north) / 2
        line = [(lon0 - 0.003, lat0), (lon0, lat0 + 0.002), (lon0 + 0.003, lat0)]
        wgs84 = osr.SpatialReference()
        wgs84.ImportFromEPSG(4326)
        wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        with tempfile.TemporaryDirectory() as tmp:
            src = gdal.GetDriverByName("Memory").Create("", 0, 0, 0, gdal.GDT_Unknown)
            layer = src.CreateLayer("contours", wgs84, ogr.wkbLineString)
            layer.CreateField(ogr.FieldDefn("elev", ogr.OFTInteger))
            feature = ogr.Feature(layer.GetLayerDefn())
            feature.SetField("elev", 950)
            geom = ogr.Geometry(ogr.wkbLineString)
            for lon, lat in line:
                geom.AddPoint_2D(lon, lat)
            feature.SetGeometry(geom)
            layer.CreateFeature(feature)
            gdal.VectorTranslate(
                f"{tmp}/tiles", src, format="MVT",
                datasetCreationOptions=["MINZOOM=14", "MAXZOOM=14", "COMPRESS=NO"],
            )  # fmt: skip
            # A lone file named by index, as fetch_contour_tiles writes it:
            # beside the writer's metadata.json, GDAL would place the tile
            # from its z/x/y path even without the open options.
            lone = Path(tmp, "contours", "0.pbf")
            lone.parent.mkdir()
            lone.write_bytes(Path(tmp, "tiles", f"{z}/{x}/{y}.pbf").read_bytes())
            lines = contour_lines(str(lone), z, x, y)
        self.assertEqual(len(lines), 1)
        props, coords = lines[0]
        self.assertEqual(props["properties"]["elev"], 950)
        for (lon, lat), (want_lon, want_lat) in zip(coords, line):
            self.assertAlmostEqual(lon, want_lon, places=4)
            self.assertAlmostEqual(lat, want_lat, places=4)


def archive_of(tiles, attribution="made up"):
    """A pmtiles archive in memory holding {(z, x, y): bytes}."""
    import io

    from pmtiles.reader import MemorySource
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    buf = io.BytesIO()
    writer = Writer(buf)
    for zxy in sorted(tiles, key=lambda t: zxy_to_tileid(*t)):
        writer.write_tile(zxy_to_tileid(*zxy), tiles[zxy])
    zooms = [z for z, _, _ in tiles]
    writer.finalize(
        {
            "tile_type": TileType.PNG,
            "tile_compression": Compression.NONE,
            "min_zoom": min(zooms),
            "max_zoom": max(zooms),
            "min_lon_e7": 0,
            "min_lat_e7": 0,
            "max_lon_e7": 0,
            "max_lat_e7": 0,
            "center_zoom": min(zooms),
            "center_lon_e7": 0,
            "center_lat_e7": 0,
        },
        {"attribution": attribution},
    )
    return MemorySource(buf.getvalue())


@unittest.skipIf(is_stubbed("pmtiles"), "needs pmtiles")
class ContourFilesNamedByIndex(unittest.TestCase):
    # Mutation: name the files z/x/y.pbf, and a GDAL error or warning about
    # one puts a tile address, and so the box, in the worker's log.
    def test_no_tile_address_in_a_file_name(self):
        import tempfile

        from area_export import Archive, fetch_contour_tiles
        from build_nsw_dem import lonlat_to_tile

        x, y = lonlat_to_tile(150.3, -33.7, 14)
        tiles = {(14, x, y): b"lines", (13, x >> 1, y >> 1): b"lines"}
        box = (150.299, -33.701, 150.301, -33.699)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp, "contours")
            files = fetch_contour_tiles(Archive(archive_of(tiles)), box, out)
            self.assertEqual(set(files), set(tiles))
            for path in files.values():
                self.assertEqual(Path(path).read_bytes(), b"lines")
                name = str(Path(path).relative_to(out))
                for number in (x, y, x >> 1, y >> 1):
                    self.assertNotIn(str(number), name)


@unittest.skipIf(
    is_stubbed("pmtiles") or is_stubbed("numpy") or is_stubbed("PIL"),
    "needs pmtiles, numpy and Pillow",
)
class ContoursAlone(unittest.TestCase):
    """Contours alone: the heights say whether the box is in the region's terrain."""

    box = (150.299, -33.701, 150.301, -33.699)

    def export(self, heights_tiles):
        """The metadata of a contours-only MBTiles of the box."""
        import sqlite3
        import tempfile
        from contextlib import closing
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        from area_export import render_mbtiles
        from build_nsw_dem import lonlat_to_tile

        far = lonlat_to_tile(145.0, -30.0, 14)
        archives = {
            "heights": archive_of(heights_tiles),
            "contours": archive_of({(14, *far): b"lines elsewhere"}),
        }
        # Threads: a worker process would import without the test's stubs.
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch("area_export.ProcessPoolExecutor", ThreadPoolExecutor),
        ):
            path = render_mbtiles(
                archives, self.box, ["contours"], {}, Path(tmp), spec=NSW_SPEC
            )
            with closing(sqlite3.connect(path)) as db:
                return dict(db.execute("SELECT name, value FROM metadata"))

    # Mutation: treat no contour tiles as outside the terrain, and a box on
    # flat ground is refused with `AreaOutsideTerrain.SENTENCE`. Or drop the
    # attribution row, and the file loses its credit.
    def test_flat_ground_is_an_export_with_its_credit(self):
        from build_nsw_dem import lonlat_to_tile

        inside = lonlat_to_tile(150.3, -33.7, 15)
        meta = self.export({(15, *inside): b"heights"})
        self.assertEqual(meta["attribution"], credit_line(["contours"], "made up"))

    # Mutation: drop the heights check, and a contours-only box outside the
    # region comes out an empty file instead of raising `AreaOutsideTerrain`.
    def test_no_heights_is_outside_terrain(self):
        from build_nsw_dem import lonlat_to_tile

        far = lonlat_to_tile(145.0, -30.0, 15)
        with self.assertRaises(AreaOutsideTerrain):
            self.export({(15, *far): b"heights"})


def made_up_area(**over) -> Area:
    """The made-up area of shared/src/sharpen.test.ts: a z15 range of two by
    two z14 tiles."""
    fields = dict(
        id="a",
        zmax=16,
        tiles15=(30100, 19400, 30103, 19403),
        coverage=(150.7, -33.8, 150.72, -33.78),
        credit="Elevation: derived from a LiDAR survey. CC BY 3.0 AU.",
        keys={"heights": "h", "slope": "s", "contours": "c"},
        footprint=None,
    )
    fields.update(over)
    return Area(**fields)


class TileArchive(unittest.TestCase):
    """The same edges as `terrainTileArchive` in shared/src/sharpen.test.ts,
    for an archive whose deepest zoom is z15 unless a test gives another, over
    areas already in the router's order (the API's)."""

    a = made_up_area()

    def route(self, layer, z, x, y, areas=None, deepest=15):
        answer = tile_archive(
            [self.a] if areas is None else areas, layer, z, x, y, deepest
        )
        return answer if isinstance(answer, str) else answer.id

    # Mutation: answer "absent" past z15 whatever the archive's own top zoom
    # (`z == start`), and a region's z16 and z17 tiles outside every area are
    # read as missing; or answer "statewide" past it, and a z15 archive's
    # overzoom is drawn from tiles it does not have.
    def test_the_regions_own_archive_answers_down_to_its_top_zoom(self):
        for layer in ("heights", "slope"):
            self.assertEqual(
                self.route(layer, 16, 60198, 38800, deepest=17), "statewide"
            )
            self.assertEqual(
                self.route(layer, 17, 120396, 77600, deepest=17), "statewide"
            )
            self.assertEqual(
                self.route(layer, 18, 240792, 155200, deepest=17), "absent"
            )
            self.assertEqual(
                self.route(layer, 16, 60198, 38800, deepest=16), "statewide"
            )
            self.assertEqual(self.route(layer, 17, 120396, 77600, deepest=16), "absent")

    # Mutation: let the archive's top zoom outrank an area's zmax, and a tile
    # past the area's zmax is read from the region instead of left to the
    # area's parent.
    def test_an_areas_zmax_still_ends_its_tiles_in_a_deeper_archive(self):
        self.assertEqual(self.route("heights", 16, 60200, 38800, deepest=17), "a")
        self.assertEqual(self.route("heights", 17, 120400, 77600, deepest=17), "absent")
        self.assertEqual(self.route("slope", 17, 120400, 77600, deepest=17), "absent")

    # Mutations: an area answering below z15, or a statewide tile past z15.
    def test_statewide_below_z15_and_nothing_past_it_outside_an_area(self):
        self.assertEqual(self.route("heights", 14, 15050, 9700), "statewide")
        self.assertEqual(self.route("heights", 15, 30099, 19400), "statewide")
        self.assertEqual(self.route("heights", 16, 60198, 38800), "absent")
        self.assertEqual(self.route("slope", 17, 120396, 77600), "absent")

    # Mutation: an off-by-one at either edge of the inclusive range.
    def test_exactly_the_range_and_its_descendants(self):
        self.assertEqual(self.route("heights", 15, 30100, 19400), "a")
        self.assertEqual(self.route("heights", 15, 30103, 19403), "a")
        self.assertEqual(self.route("heights", 15, 30104, 19403), "statewide")
        self.assertEqual(self.route("heights", 15, 30103, 19404), "statewide")
        self.assertEqual(self.route("slope", 16, 30103 * 2 + 1, 19403 * 2 + 1), "a")
        self.assertEqual(self.route("slope", 16, 30104 * 2, 19403 * 2), "absent")
        self.assertEqual(self.route("slope", 16, 30100 * 2 - 1, 19400 * 2), "absent")

    # Mutation: an area answering past its zmax.
    def test_past_the_zmax_is_left_to_the_parent(self):
        self.assertEqual(self.route("heights", 16, 60200, 38800), "a")
        self.assertEqual(self.route("heights", 17, 120400, 77600), "absent")
        fine = [made_up_area(zmax=17)]
        self.assertEqual(self.route("heights", 17, 120400, 77600, fine), "a")

    # Mutation: ask the areas in some other order than the API's.
    def test_the_first_area_in_the_given_order_answers(self):
        fine = made_up_area(id="fine", zmax=17, tiles15=(30102, 19402, 30105, 19405))
        both = [fine, self.a]  # the router's order: finer first
        self.assertEqual(self.route("heights", 15, 30102, 19402, both), "fine")
        self.assertEqual(self.route("heights", 15, 30100, 19400, both), "a")
        self.assertEqual(
            self.route("heights", 17, 30100 * 4, 19400 * 4, both), "absent"
        )

    # Mutations: contours routed from z15, absent past z14, or taken from an
    # area with no contour archive.
    def test_contours_route_at_z14_and_are_never_absent(self):
        self.assertEqual(self.route("contours", 13, 7525, 4850), "statewide")
        self.assertEqual(self.route("contours", 14, 15050, 9700), "a")
        self.assertEqual(self.route("contours", 14, 15052, 9700), "statewide")
        self.assertEqual(self.route("contours", 16, 60200, 38800), "a")
        self.assertEqual(self.route("contours", 16, 60208, 38800), "statewide")
        bare = [made_up_area(keys={"heights": "h", "slope": "s", "contours": None})]
        self.assertEqual(self.route("contours", 14, 15050, 9700, bare), "statewide")


class AreaFrom(unittest.TestCase):
    row = {
        "id": "job-1",
        "sharpen": {
            "v": 1,
            "zmax": 17,
            "tiles15": [30100, 19400, 30103, 19403],
            "coverage": [150.7, -33.8, 150.72, -33.78],
            "credit": "Elevation: derived from a LiDAR survey.",
            "keys": {
                "heights": "outputs/job-1/heights.pmtiles",
                "slope": "outputs/job-1/slope.pmtiles",
                "contours": None,
            },
        },
        "footprint": {"type": "Polygon", "coordinates": []},
    }

    def test_reads_an_area(self):
        area = area_from(self.row)
        self.assertEqual((area.zmax, area.contours), (17, False))
        self.assertEqual(area.keys["heights"], "outputs/job-1/heights.pmtiles")

    # Mutation: drop the own-outputs check, and a bad row points the worker's
    # role at another job's (or any) object.
    def test_refuses_a_key_outside_the_jobs_own_outputs(self):
        import copy

        bad = copy.deepcopy(self.row)
        bad["sharpen"]["keys"]["slope"] = "outputs/someone-else/slope.pmtiles"
        self.assertIsNone(area_from(bad))
        self.assertIsNone(area_from({**self.row, "sharpen": {"v": 2}}))


class AreaCredit(unittest.TestCase):
    # Mutation: credit the survey for "Elevation", not the layers drawn.
    def test_worded_as_the_geopdf_words_it(self):
        self.assertEqual(
            area_credit_line(
                ["contours", "slope"], "Elevation: derived from a LiDAR survey."
            ),
            "Slope and contours: derived from a LiDAR survey.",
        )


def terrarium_png(value: float) -> bytes:
    """One 256 px tile of a single height or slope, as terrarium PNG."""
    import io

    import numpy as np
    from PIL import Image

    from build_nsw_dem import encode_terrarium

    grid = np.full((256, 256), value, np.float32)
    rgb = encode_terrarium(grid, np.ones_like(grid, bool), 0.25)
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="PNG")
    return buf.getvalue()


_LIDAR_FIXTURE = os.path.join(
    os.path.dirname(__file__),
    "..", "..", "shared", "src", "__fixtures__", "lidar-index.json",
)  # fmt: skip


class LidarIndex(unittest.TestCase):
    def setUp(self):
        with open(_LIDAR_FIXTURE, encoding="utf-8") as fh:
            self.index = json.load(fh)

    # Mutation: build a block's keys, tile range or coverage other than
    # `lidarBlockAreas` does, and the worker reads another block's ground.
    def test_the_shared_example(self):
        blocks = lidar_blocks(self.index)
        self.assertEqual(
            [b.id for b in blocks],
            ["b-3758-2455-9f8e7d6c", "b-3759-2455-0a1b2c3d", "b-3758-2456-5e6f7a8b"],
        )
        first = blocks[0]
        self.assertEqual(first.tiles15, (30064, 19640, 30071, 19647))
        self.assertEqual(first.zmax, 17)
        self.assertTrue(first.public)
        self.assertEqual(
            first.keys["heights"],
            "master/lidar/v1/3758-2455-9f8e7d6c/heights.pmtiles",
        )
        self.assertIsNone(blocks[2].keys["contours"])
        self.assertAlmostEqual(first.coverage[0], 3758 / 4096 * 360 - 180)

    # Mutation: skip a bad entry instead of refusing the file, and the worker
    # reads blocks the clients do not (parseLidarIndex refuses the whole file).
    def test_one_bad_entry_refuses_the_file(self):
        good = self.index["blocks"]
        bad = [
            {**good[0], "rev": "../x"},
            {**good[0], "x": 4096},
            {**good[0], "zmax": 18},
            {**good[0], "captured": "2018"},
            {k: v for k, v in good[0].items() if k != "captured"},
            {**good[0], "contours": 1},
            good[1],  # a tile twice
        ]
        for row in bad:
            self.assertIsNone(lidar_blocks({**self.index, "blocks": [good[1], row]}))
        for over in (
            {"v": 2},
            {"built": "x"},
            {"credit": ""},
            {"surveys": "a/b"},
            {"blocks": None},
        ):
            self.assertIsNone(lidar_blocks({**self.index, **over}))
        self.assertIsNone(lidar_blocks([]))


@unittest.skipIf(
    is_stubbed("osgeo") or is_stubbed("pmtiles") or is_stubbed("numpy"),
    "needs real GDAL, pmtiles and numpy",
)
class LidarBlocksInAnExport(unittest.TestCase):
    """A made-up box across the west edge of a made-up 1 m block: the region's
    5 m ground at 900 m and 5°, the block's at 950 m and 40°."""

    def setUp(self):
        from build_nsw_dem import lonlat_to_tile
        from pipeline import tile_to_bbox

        bx, by = 3756, 2458  # near Katoomba
        west, south, _, north = tile_to_bbox(bx, by, 12)
        lat = (south + north) / 2
        self.box = (west - 0.004, lat, west + 0.004, lat + 0.006)
        self.edge = west

        def tiles(zoom, value, inside):
            x0, y0 = lonlat_to_tile(self.box[0] - 0.01, self.box[3] + 0.01, zoom)
            x1, y1 = lonlat_to_tile(self.box[2] + 0.01, self.box[1] - 0.01, zoom)
            png = terrarium_png(value)
            return {
                (zoom, x, y): png
                for x in range(x0, x1 + 1)
                for y in range(y0, y1 + 1)
                if inside is None or x >> (zoom - 12) == inside
            }

        self.region = {
            "heights": archive_of(tiles(15, 900.0, None), ATTRIBUTION),
            "slope": archive_of(tiles(15, 5.0, None)),
        }
        heights, slope = {}, {}
        for zoom in (15, 16, 17):
            heights.update(tiles(zoom, 950.0, bx))
            slope.update(tiles(zoom, 40.0, bx))
        block = made_up_area(
            id="b-3756-2458-00000000",
            zmax=17,
            tiles15=(8 * bx, 8 * by, 8 * bx + 7, 8 * by + 7),
            coverage=tile_to_bbox(bx, by, 12),
            credit="Elevation: derived from LiDAR surveys.",
            public=True,
        )
        self.block = (
            block,
            {"heights": archive_of(heights), "slope": archive_of(slope)},
        )

    # Mutations: read the region's archives alone (no 950 m); warp the block's
    # mosaic alone (no 900 m, holes); keep the region's cell (5 m, not 1 m);
    # leave the block out of the credit.
    def test_a_geotiff_holds_the_blocks_ground_over_the_regions(self):
        files = RegionExportFiles()
        _, credits, rasters = files.export(
            self.box,
            self.region,
            ["heights", "slope"],
            epsg=7856,
            top_zoom=15,
            areas=[self.block],
        )
        self.assertIn("derived from LiDAR surveys", credits)
        for name, five, one in (("heights.tif", 900, 950), ("slope.tif", 5, 40)):
            cell, _, grid = rasters[name]
            self.assertEqual(cell, 1, name)
            values = set(grid.round().ravel().tolist())
            self.assertEqual(values, {five, one}, name)

    # Mutations: route a block as a user's area (no raster of its own, a
    # KeyError); end the file at z16; draw z17 from the region's mosaic.
    def test_an_mbtiles_draws_the_block_to_z17(self):
        import sqlite3
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        from PIL import Image

        from area_export import render_area

        bands = [
            {"fromDeg": 30, "toDeg": 50, "colour": "#ff0000ff"},
            {"fromDeg": 0, "toDeg": 10, "colour": "#0000ffff"},
        ]
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch("area_export.ProcessPoolExecutor", ThreadPoolExecutor),
        ):
            out = render_area(
                self.region,
                self.box,
                ["slope"],
                "mbtiles",
                Path(tmp),
                {"slopeBands": bands},
                [self.block],
                spec=NSW_SPEC,
            )
            db = sqlite3.connect(out)
            zooms = {z for (z,) in db.execute("SELECT zoom_level FROM tiles")}
            credit = db.execute(
                "SELECT value FROM metadata WHERE name = 'attribution'"
            ).fetchone()[0]
            colours = {}
            for zoom in (16, 17):
                colours[zoom] = set()
                for (data,) in db.execute(
                    "SELECT tile_data FROM tiles WHERE zoom_level = ?", (zoom,)
                ):
                    image = Image.open(__import__("io").BytesIO(data)).convert("RGBA")
                    colours[zoom] |= {
                        c[:3] for _, c in image.getcolors(70000) if c[3] == 255
                    }
            db.close()
        self.assertEqual(max(zooms), 17)
        self.assertEqual(colours[16], {(255, 0, 0), (0, 0, 255)})
        self.assertIn((255, 0, 0), colours[17])
        self.assertIn("LiDAR", credit)


@unittest.skipIf(
    is_stubbed("osgeo") or is_stubbed("pmtiles") or is_stubbed("numpy"),
    "needs real GDAL, pmtiles and numpy",
)
class ContoursInTheirUnit(unittest.TestCase):
    """A GeoPackage's contours over made-up ground that climbs eastward, cut to
    a region's `contourSpec`: whole feet in a foot region, metres as before."""

    box = (150.300, -33.705, 150.320, -33.690)

    def ramp_archives(self):
        import io

        import numpy as np
        from PIL import Image

        from build_nsw_dem import encode_terrarium, lonlat_to_tile

        x0, y0 = lonlat_to_tile(self.box[0], self.box[3], 15)
        x1, y1 = lonlat_to_tile(self.box[2], self.box[1], 15)
        tiles = {}
        for x in range(x0 - 1, x1 + 2):
            for y in range(y0 - 1, y1 + 2):
                # 0.5 m of height for every pixel eastward, from 500 m: the same
                # ground whichever tile a column is in.
                columns = 500 + 0.5 * (x - x0) * 256 + 0.5 * np.arange(256)
                grid = np.tile(columns.astype(np.float32), (256, 1))
                rgb = encode_terrarium(grid, np.ones_like(grid, bool), 0.25)
                buf = io.BytesIO()
                Image.fromarray(rgb).save(buf, format="PNG")
                tiles[(15, x, y)] = buf.getvalue()
        return {"heights": archive_of(tiles, ATTRIBUTION)}

    def heights_of_lines(self, spec):
        import tempfile

        from osgeo import ogr

        from area_export import render_area

        with tempfile.TemporaryDirectory() as tmp:
            out = render_area(
                self.ramp_archives(), self.box, ["contours"], "gpkg", Path(tmp),
                epsg=7856, top_zoom=15, spec=spec,
            )  # fmt: skip
            ds = ogr.Open(str(out))  # held: the layer dies with its dataset
            layer = ds.GetLayerByName("contours")
            return sorted({f.GetField("elev") for f in layer})

    # Mutation: hand `gdal_contour` the foot spacing as it is (`-i 40`, 40 m
    # apart), or leave the lines' `elev` in metres: the heights are not multiples
    # of 40 and the foot region's GeoPackage reads like NSW's.
    def test_a_foot_region_gets_whole_feet_every_40(self):
        heights = self.heights_of_lines(UTAH_SPEC)
        # About 580 m to 820 m of ground is 1900 ft to 2690 ft: a line each 40 ft.
        self.assertGreaterEqual(len(heights), 12)
        for h in heights:
            self.assertEqual(h % 40, 0, h)
            self.assertIsInstance(h, int)
            self.assertTrue(1850 < h < 2750, h)

    # Mutation: cut at a literal spacing in `make_layers` (`-i 5` for
    # `contour_step(spec)`): NSW's lines are no longer every 10 m.
    def test_nsw_keeps_its_lines_every_10_m(self):
        heights = self.heights_of_lines(regions.region("nsw")["contourSpec"])
        self.assertGreaterEqual(len(heights), 12)
        for h in heights:
            self.assertEqual(h % 10, 0, h)
            self.assertTrue(570 <= h <= 830, h)

    BORDER_LON = 150.310  # the middle of the box
    BORDERS = [
        [[150.29, -33.72], [BORDER_LON, -33.72], [BORDER_LON, -33.68], [150.29, -33.68]]
    ]

    def border_easting(self):
        """The border's easting in the grid, at the box's far corner (the
        meridian leans in the grid, so the eastmost end of it)."""
        from osgeo import osr

        src, dst = osr.SpatialReference(), osr.SpatialReference()
        src.ImportFromEPSG(4326)
        dst.ImportFromEPSG(7856)
        for srs in (src, dst):
            srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        move = osr.CoordinateTransformation(src, dst)
        return max(
            move.TransformPoint(self.BORDER_LON, lat)[0]
            for lat in (self.box[1], self.box[3])
        )

    def made(self, layers, borders):
        """`make_layers` of the box over the ramp, its files read back: the
        eastmost easting of any contour line (the grid's, in metres), and the
        share of the heights raster's eastmost quarter that holds a height."""
        import tempfile

        import numpy as np
        from osgeo import gdal, ogr

        from area_export import make_layers

        with tempfile.TemporaryDirectory() as tmp:
            made = make_layers(
                self.ramp_archives(), self.box, layers, Path(tmp), epsg=7856,
                borders=borders, spec=regions.region("nsw")["contourSpec"],
            )  # fmt: skip
            ds = ogr.Open(str(made.contours)) if made.contours else None
            eastings = [
                x for f in ds.GetLayerByName("contours")
                for x, _ in f.GetGeometryRef().GetPoints()
            ] if ds else []  # fmt: skip
            held = None
            if "heights" in made.rasters:
                raster = gdal.Open(str(made.rasters["heights"]))
                values = raster.GetRasterBand(1).ReadAsArray()
                nodata = raster.GetRasterBand(1).GetNoDataValue()
                east = values[:, values.shape[1] * 3 // 4 :]
                held = float(np.mean(east != nodata))
        return (max(eastings) if eastings else None), held

    # Mutation: drop the `-cutline` from the 10 m smoothing warp in
    # `make_layers`, and the lines run on past the border over the world's
    # heights, credited to the region alone.
    def test_contours_stop_at_the_borders_of_a_filled_region(self):
        edge = self.border_easting()
        reach, _ = self.made(["contours"], None)
        self.assertGreater(reach, edge + 300)  # the ramp runs past it
        reach, _ = self.made(["contours"], self.BORDERS)
        self.assertLessEqual(reach, edge + 20)
        self.assertGreater(reach, edge - 300)  # and the lines before it stay

    # Mutation: leave `borders` out of `render_area`'s `make_layers` call, and
    # the worker's borders never reach the GeoPackage's contours.
    def test_render_area_hands_the_borders_to_the_contours(self):
        import tempfile

        from osgeo import ogr

        from area_export import render_area

        with tempfile.TemporaryDirectory() as tmp:
            out = render_area(
                self.ramp_archives(), self.box, ["contours"], "gpkg", Path(tmp),
                epsg=7856, top_zoom=15, borders=self.BORDERS,
                spec=regions.region("nsw")["contourSpec"],
            )  # fmt: skip
            ds = ogr.Open(str(out))
            reach = max(
                x for f in ds.GetLayerByName("contours")
                for x, _ in f.GetGeometryRef().GetPoints()
            )  # fmt: skip
        self.assertLessEqual(reach, self.border_easting() + 20)

    # Mutation: pass the borders to `warp_to_grid` for the heights too, and the
    # file loses the world's heights the maintainer's export keeps (the
    # raster's east quarter holds nothing).
    def test_the_heights_keep_the_margin_while_the_contours_stop(self):
        reach, held = self.made(["heights", "contours"], self.BORDERS)
        self.assertLessEqual(reach, self.border_easting() + 20)
        self.assertGreater(held, 0.9)


@unittest.skipIf(
    is_stubbed("osgeo") or is_stubbed("numpy"), "needs real GDAL and numpy"
)
class TestContourLinesInGdal(unittest.TestCase):
    """`contour_lines` with its own `run` over a small ground that climbs
    eastward, cut to a foot region's spec and a clip."""

    # Mutation: cut `gdal_contour` at `-i 40` (the lines are 40 m apart, so
    # none or few are found), or swap `=` and `<>` in the two layers' tests (a
    # minor line lands in `major`), or drop `-clipdst` (the cut): the lines of
    # 1640 ft to 1720 ft and 2560 ft to 2600 ft, outside the clip, are kept.
    def test_a_foot_spec_cuts_whole_feet_into_major_and_minor_layers(self):
        import tempfile

        import numpy as np
        from osgeo import gdal, ogr, osr

        from build_nsw_dem import contour_lines

        with tempfile.TemporaryDirectory() as tmp:
            tif, raw, lines = (Path(tmp) / n for n in ("r.tif", "raw.gpkg", "l.gpkg"))
            ds = gdal.GetDriverByName("GTiff").Create(
                str(tif), 100, 100, 1, gdal.GDT_Float32
            )
            ds.SetGeoTransform((150.30, 0.0002, 0, -33.69, 0, -0.0001))
            srs = osr.SpatialReference()
            srs.ImportFromEPSG(4326)
            ds.SetProjection(srs.ExportToWkt())
            # 500 m to 797 m, 3 m a column: 1640 ft to 2615 ft.
            ds.GetRasterBand(1).WriteArray(
                np.tile(500 + 3 * np.arange(100, dtype=np.float32), (100, 1))
            )
            ds = None
            contour_lines(
                tif, raw, lines, spec=UTAH_SPEC, clip=(150.302, -33.70, 150.318, -33.69)
            )
            out = ogr.Open(str(lines))
            heights = {
                name: [f.GetField("elev") for f in out.GetLayerByName(name)]
                for name in ("major", "minor")
            }
        self.assertGreaterEqual(len(heights["major"]), 3)
        self.assertGreaterEqual(len(heights["minor"]), 12)
        for name, found in heights.items():
            for h in found:
                self.assertEqual(h % 40, 0, (name, h))
                # The clip is columns 10 to 90, 530 m to 770 m at their
                # centres, and a line sits half a column (1.5 m) lower: 1734 ft
                # to 2521 ft. Unclipped, the ground has lines from 1640 ft.
                self.assertTrue(1734 <= h <= 2521, (name, h))
        for h in heights["major"]:
            self.assertEqual(h % 200, 0, h)
        for h in heights["minor"]:
            self.assertNotEqual(h % 200, 0, h)


@unittest.skipIf(
    is_stubbed("osgeo") or is_stubbed("pmtiles") or is_stubbed("numpy"),
    "needs real GDAL, pmtiles and numpy",
)
class SharpenedAreaInAnExport(unittest.TestCase):
    """A made-up area near Katoomba, its slope 40° where the statewide one is
    5°, inside a box a little larger than its z15 range."""

    def setUp(self):
        from build_nsw_dem import lonlat_to_tile

        self.box = (150.300, -33.705, 150.320, -33.690)
        sx0, sy0 = lonlat_to_tile(self.box[0], self.box[3], 15)
        sx1, sy1 = lonlat_to_tile(self.box[2], self.box[1], 15)
        # Statewide z15 tiles over the box, and the area: one z14 tile
        # (whole, as an area's range is) at the box's north-west corner.
        self.statewide = {
            "heights": archive_of(
                {(15, x, y): terrarium_png(900.0)
                 for x in range(sx0, sx1 + 1) for y in range(sy0, sy1 + 1)},
                ATTRIBUTION,
            ),
            "slope": archive_of(
                {(15, x, y): terrarium_png(5.0)
                 for x in range(sx0, sx1 + 1) for y in range(sy0, sy1 + 1)},
                ATTRIBUTION,
            ),
        }  # fmt: skip
        ax, ay = (sx0 >> 1) << 1, (sy0 >> 1) << 1
        self.tiles15 = (ax, ay, ax + 1, ay + 1)
        area_tiles = {
            (16, x, y)
            for x in range(ax * 2, ax * 2 + 4)
            for y in range(ay * 2, ay * 2 + 4)
        } | {(15, x, y) for x in (ax, ax + 1) for y in (ay, ay + 1)}
        self.area_archives = {
            "heights": archive_of({t: terrarium_png(950.0) for t in area_tiles}),
            "slope": archive_of({t: terrarium_png(40.0) for t in area_tiles}),
        }
        from pipeline import tile_to_bbox

        west, _, _, north = tile_to_bbox(ax, ay, 15)
        _, south, east, _ = tile_to_bbox(ax + 1, ay + 1, 15)
        self.area = made_up_area(
            id="job-1",
            tiles15=self.tiles15,
            coverage=(west, south, east, north),
            keys={"heights": "h", "slope": "s", "contours": None},
        )

    def empty_area(self, area_id="empty"):
        """An area over the same range whose archives have no tile in the box,
        as where neither its survey nor the 5 m it was filled from has a
        height (sea, past the border)."""
        elsewhere = {(16, 1, 1): terrarium_png(1.0)}
        area = made_up_area(
            id=area_id,
            tiles15=self.tiles15,
            coverage=self.area.coverage,
            credit="Elevation: derived from the empty survey.",
            keys={"heights": "h", "slope": "s", "contours": None},
        )
        return area, {"heights": archive_of(elsewhere), "slope": archive_of(elsewhere)}

    def mbtiles_meta(self, layers, areas, statewide=None):
        import sqlite3
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from contextlib import closing
        from unittest import mock

        from area_export import render_mbtiles

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch("area_export.ProcessPoolExecutor", ThreadPoolExecutor),
        ):
            path = render_mbtiles(
                statewide or self.statewide,
                self.box,
                layers,
                {},
                Path(tmp),
                areas,
                spec=NSW_SPEC,
            )
            with closing(sqlite3.connect(path)) as db:
                return dict(db.execute("SELECT name, value FROM metadata"))

    # Mutation: let an area with no tile in the box raise, and a box mostly
    # in the region fails with `AreaOutsideTerrain`. Its tiles go to the
    # region's archive instead.
    def test_an_area_with_no_tile_in_the_box_leaves_it_to_statewide(self):
        meta = self.mbtiles_meta(["slope"], [self.empty_area()])
        self.assertNotIn("empty survey", meta["attribution"])

    # Mutation: credit every area in the box with every layer asked, and the
    # file credits a survey for contours it has no archive of, and an area
    # every tile of which a finer one won.
    def test_an_mbtiles_credits_an_area_only_for_what_it_drew(self):
        from build_nsw_dem import lonlat_to_tile

        ax, ay = self.tiles15[0], self.tiles15[1]
        z17 = {
            (17, x, y)
            for x in range(ax * 4, ax * 4 + 8)
            for y in range(ay * 4, ay * 4 + 8)
        }
        fine = made_up_area(
            id="fine", zmax=17, tiles15=self.tiles15, coverage=self.area.coverage,
            credit="Elevation: derived from the fine survey.",
            keys={"heights": "h", "slope": "s", "contours": None},
        )  # fmt: skip
        coarse = made_up_area(
            id="coarse", tiles15=self.tiles15, coverage=self.area.coverage,
            credit="Elevation: derived from the coarse survey.",
            keys={"heights": "h", "slope": "s", "contours": None},
        )  # fmt: skip
        fine_tiles = {
            t: terrarium_png(40.0)
            for t in z17
            | {(16, x >> 1, y >> 1) for _, x, y in z17}
            | {(15, x >> 2, y >> 2) for _, x, y in z17}
        }
        far = lonlat_to_tile(145.0, -30.0, 14)
        statewide = {**self.statewide, "contours": archive_of({(14, *far): b"x"})}
        meta = self.mbtiles_meta(
            ["slope", "contours"],
            [
                (
                    fine,
                    {
                        "heights": archive_of(fine_tiles),
                        "slope": archive_of(fine_tiles),
                    },
                ),
                (coarse, self.area_archives),
            ],
            statewide,
        )
        self.assertIn("Slope: derived from the fine survey.", meta["attribution"])
        self.assertNotIn("contours: derived from the fine", meta["attribution"])
        self.assertNotIn("coarse survey", meta["attribution"])

    # Mutation: leave a dropped area's work dir behind, and the next area,

    # Mutation: join the lines without de-duplicating them, and two areas
    # extracted in the same month print the same credit twice.
    def test_two_areas_with_one_credit_list_it_once(self):
        import tempfile
        import zipfile
        from dataclasses import replace

        from area_export import render_area

        twin = replace(self.area, id="twin")
        with tempfile.TemporaryDirectory() as tmp:
            out = render_area(
                self.statewide, self.box, ["slope"], "geotiff", Path(tmp),
                areas=[(self.area, self.area_archives), (twin, self.area_archives)],
                spec=NSW_SPEC,
            )  # fmt: skip
            with zipfile.ZipFile(out) as zf:
                names = set(zf.namelist())
                credits = zf.read("CREDITS.txt").decode()
        self.assertIn("sharpened-2/slope.tif", names)
        self.assertEqual(credits.count("Slope: derived from a LiDAR survey."), 1)

    # named for the same place, fails the export on an existing dir.
    def test_a_dropped_area_leaves_the_next_one_its_name(self):
        import tempfile
        import zipfile

        from area_export import render_area

        with tempfile.TemporaryDirectory() as tmp:
            out = render_area(
                self.statewide, self.box, ["slope"], "geotiff", Path(tmp),
                areas=[self.empty_area(), (self.area, self.area_archives)],
                spec=NSW_SPEC,
            )  # fmt: skip
            with zipfile.ZipFile(out) as zf:
                names = set(zf.namelist())
                credits = zf.read("CREDITS.txt").decode()
        self.assertIn("sharpened-1/slope.tif", names)
        self.assertFalse(any(n.startswith("sharpened-2") for n in names))
        self.assertNotIn("empty survey", credits)

    # Mutation: drop the areas from the GIS export, and its files hold only
    # the 5 m terrain; or warp an area's files at 5 m.
    def test_a_geotiff_holds_the_areas_files_at_its_cell_and_credit(self):
        import tempfile
        import zipfile

        from osgeo import gdal

        from area_export import render_area

        with tempfile.TemporaryDirectory() as tmp:
            out = render_area(
                self.statewide, self.box, ["heights", "slope"], "geotiff",
                Path(tmp), areas=[(self.area, self.area_archives)], spec=NSW_SPEC,
            )  # fmt: skip
            with zipfile.ZipFile(out) as zf:
                names = set(zf.namelist())
                credits = zf.read("CREDITS.txt").decode()
                zf.extractall(tmp)
            self.assertLessEqual(
                {"heights.tif", "slope.tif", "sharpened-1/heights.tif",
                 "sharpened-1/slope.tif"}, names,
            )  # fmt: skip
            ds = gdal.Open(str(Path(tmp, "sharpened-1", "slope.tif")))
            self.assertEqual(ds.GetGeoTransform()[1], AREA_CELL_M[16])
            values = ds.GetRasterBand(1).ReadAsArray()
            self.assertEqual(set(values[values != 255].tolist()), {40})
            self.assertIn("Heights and slope: derived from a LiDAR survey.", credits)
            # Mutation: list each area's file credit whole, and the 5 m line
            # repeats after every area.
            self.assertEqual(credits.count("NSW 5 m"), 1)

    # Mutation: draw a tile inside the area from the statewide archive (or
    # the other way round), and the file shows the 5 m slope over the survey.
    def test_an_mbtiles_draws_the_areas_tiles_from_the_area(self):
        import io
        import sqlite3
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from contextlib import closing
        from unittest import mock

        from PIL import Image

        from area_export import render_mbtiles, tile_archive

        style = {"slopeBands": [
            {"fromDeg": 0, "toDeg": 20, "colour": "#00FF00FF"},
            {"fromDeg": 20, "toDeg": 90, "colour": "#FF0000FF"},
        ]}  # fmt: skip
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch("area_export.ProcessPoolExecutor", ThreadPoolExecutor),
        ):
            path = render_mbtiles(
                self.statewide, self.box, ["slope"], style, Path(tmp),
                [(self.area, self.area_archives)], spec=NSW_SPEC,
            )  # fmt: skip
            with closing(sqlite3.connect(path)) as db:
                rows = db.execute(
                    "SELECT zoom_level, tile_column, tile_row, tile_data FROM tiles "
                    "WHERE zoom_level = 16"
                ).fetchall()
        seen = set()
        for z, x, tms_y, data in rows:
            y = (1 << z) - 1 - tms_y
            centre = Image.open(io.BytesIO(data)).convert("RGBA").getpixel((128, 128))
            if centre[3] == 0:
                continue  # outside the box
            inside = tile_archive([self.area], "slope", z, x, y, 15) is self.area
            seen.add(inside)
            self.assertEqual(centre[:3], (255, 0, 0) if inside else (0, 255, 0))
        self.assertEqual(seen, {True, False})


class NswExportUnchanged(unittest.TestCase):
    """An export of a box over New South Wales reads what it read before
    regions: these are the keys and the zoom of its archives."""

    @classmethod
    def setUpClass(cls):
        import regions

        cls.nsw = regions.region("nsw")

    # Mutation: change a key in `region_keys` (read the contours from another
    # archive, or drop the slope), and an NSW export is made from a different
    # archive than the map draws.
    def test_the_archives_are_the_ones_it_always_read(self):
        self.assertEqual(
            region_keys(self.nsw),
            {
                "heights": "master/dem/nsw-5m.pmtiles",
                "slope": "master/dem/nsw-5m-slope.pmtiles",
                "contours": "master/contours/nsw-10m.pmtiles",
            },
        )
        self.assertEqual(region_top_zoom(self.nsw), 15)

    # Mutation: let a box under the cell budget go finer than z15 for an
    # archive that ends at z15 (drop the `zoom <= top` test), and a small NSW
    # box is asked for z16 tiles the archive does not have.
    def test_every_box_over_nsw_is_read_at_z15_and_5_m(self):
        for box in (
            (150.30, -33.72, 150.32, -33.70),  # 2 km
            (149.5, -34.2, 150.5, -33.2),  # 1 degree
            (146.0, -34.0, 148.0, -33.0),  # past the API's limit
        ):
            self.assertEqual(export_zoom(15, box), (15, CELL_M), box)


class ExportZoom(unittest.TestCase):
    wanaka = (169.25, -44.055)

    def box(self, side_km):
        lon, lat = self.wanaka
        d_lat = side_km / 110.57 / 2
        d_lon = side_km / (111.32 * math.cos(math.radians(lat))) / 2
        return (lon - d_lon, lat - d_lat, lon + d_lon, lat + d_lat)

    # Mutation: ignore the box's size (return the deepest zoom the archive
    # has), and a 100 km box at 1 m is 25 times the cells the export task is
    # sized for; or compare cells against a limit of another size.
    def test_a_finer_archive_is_read_as_deep_as_the_box_allows(self):
        self.assertEqual(export_zoom(17, self.box(5)), (17, 1))
        self.assertEqual(export_zoom(17, self.box(19)), (17, 1))
        self.assertEqual(export_zoom(17, self.box(21)), (16, 2))
        self.assertEqual(export_zoom(17, self.box(39)), (16, 2))
        self.assertEqual(export_zoom(17, self.box(41)), (15, CELL_M))
        self.assertEqual(export_zoom(17, self.box(MAX_SIDE_KM)), (15, CELL_M))

    # Mutation: give a z16 archive z17 (drop the `zoom <= top` test).
    def test_an_archive_ending_at_z16_is_not_read_at_z17(self):
        self.assertEqual(export_zoom(16, self.box(5)), (16, 2))


@unittest.skipIf(
    is_stubbed("osgeo") or is_stubbed("pmtiles") or is_stubbed("numpy"),
    "needs real GDAL, pmtiles and numpy",
)
class RegionExportFiles(unittest.TestCase):
    """The files of an export of a made-up box over New South Wales and over
    New Zealand, from made-up archives."""

    nsw_box = (150.300, -33.705, 150.320, -33.690)
    nz_box = (169.250, -44.056, 169.254, -44.053)
    nz_credit = "Elevation: simulated data for New Zealand, not a real survey."

    @staticmethod
    def archives(box, zoom, heights_attribution):
        from build_nsw_dem import lonlat_to_tile

        x0, y0 = lonlat_to_tile(box[0], box[3], zoom)
        x1, y1 = lonlat_to_tile(box[2], box[1], zoom)
        xy = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
        return {
            "heights": archive_of(
                {(zoom, x, y): terrarium_png(900.0) for x, y in xy},
                heights_attribution,
            ),
            "slope": archive_of({(zoom, x, y): terrarium_png(7.0) for x, y in xy}),
        }

    def export(self, box, archives, layers, **kwargs):
        import tempfile
        import zipfile

        from osgeo import gdal

        from area_export import render_area

        with tempfile.TemporaryDirectory() as tmp:
            kwargs = {"spec": NSW_SPEC, **kwargs}
            out = render_area(archives, box, layers, "geotiff", Path(tmp), **kwargs)
            with zipfile.ZipFile(out) as zf:
                names = set(zf.namelist())
                credits = zf.read("CREDITS.txt").decode()
                zf.extractall(tmp)
            rasters = {}
            for name in names:
                if name.endswith(".tif"):
                    ds = gdal.Open(str(Path(tmp, name)))
                    srs = ds.GetSpatialRef()
                    rasters[name] = (
                        ds.GetGeoTransform()[1],
                        srs.GetAuthorityCode(None),
                        ds.GetRasterBand(1).ReadAsArray(),
                    )
        return names, credits, rasters

    # Mutation: warp an NSW box to a cell, grid, credit or file name other than
    # what the export made before regions: 5 m, the EPSG the API named, the
    # archive's own attribution, "heights.tif" and "slope.tif".
    def test_a_box_over_nsw_is_5_m_in_mga_with_its_credit(self):
        names, credits, rasters = self.export(
            self.nsw_box,
            self.archives(self.nsw_box, 15, ATTRIBUTION),
            ["heights", "slope"],
            epsg=7856,
            top_zoom=15,
        )
        self.assertEqual(names, {"heights.tif", "slope.tif", "CREDITS.txt"})
        for name in ("heights.tif", "slope.tif"):
            self.assertEqual(rasters[name][:2], (CELL_M, "7856"), name)
        self.assertIn("Heights and slope: derived from the NSW 5 m", credits)

    # Mutation: read the archives at z15 whatever `top_zoom` says, and a New
    # Zealand box finds no tile (or a 5 m cell from a 1 m archive); or take the
    # cell from the grid, and an NZTM file is not 1 m.
    def test_a_box_over_a_1_m_region_is_1_m_in_its_own_grid_with_its_credit(self):
        archives = self.archives(self.nz_box, 17, self.nz_credit)
        names, credits, rasters = self.export(
            self.nz_box, archives, ["heights", "slope"], epsg=2193, top_zoom=17
        )
        self.assertEqual(names, {"heights.tif", "slope.tif", "CREDITS.txt"})
        for name in ("heights.tif", "slope.tif"):
            self.assertEqual(rasters[name][:2], (1, "2193"), name)
        heights = rasters["heights.tif"][2]
        self.assertEqual(set(heights[heights > -1000].round().tolist()), {900})
        self.assertIn("simulated data for New Zealand", credits)

    # Mutation: read the MBTiles mosaics at `export_zoom` alone (drop the
    # `min(..., MBTILES_ZOOMS[1])`), and a 1 m region's file builds z17
    # mosaics that no tile of it (they end at z16) draws from. A z15 region is
    # read at z15 either way, which is what the NSW pin above shows.
    def test_an_mbtiles_reads_its_mosaics_no_deeper_than_its_tiles(self):
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock

        import area_export
        from build_nsw_dem import lonlat_to_tile

        def tiles(box, zoom, value):
            x0, y0 = lonlat_to_tile(box[0], box[3], zoom)
            x1, y1 = lonlat_to_tile(box[2], box[1], zoom)
            return {
                (zoom, x, y): terrarium_png(value)
                for x in range(x0, x1 + 1)
                for y in range(y0, y1 + 1)
            }

        def zooms_read(box, top, tile_zooms, credit):
            archives = {
                "heights": archive_of(
                    {t: b for z in tile_zooms for t, b in tiles(box, z, 900.0).items()},
                    credit,
                ),
                "slope": archive_of(
                    {t: b for z in tile_zooms for t, b in tiles(box, z, 7.0).items()}
                ),
            }
            with (
                tempfile.TemporaryDirectory() as tmp,
                mock.patch("area_export.ProcessPoolExecutor", ThreadPoolExecutor),
                mock.patch.object(
                    area_export, "write_mosaic", wraps=area_export.write_mosaic
                ) as mosaic,
            ):
                area_export.render_mbtiles(
                    archives,
                    box,
                    ["slope"],
                    {},
                    Path(tmp),
                    top_zoom=top,
                    spec=NSW_SPEC,
                )
            return {call.args[5] for call in mosaic.call_args_list}

        self.assertEqual(
            zooms_read(self.nz_box, 17, (16, 17), self.nz_credit), {MBTILES_ZOOMS[1]}
        )
        self.assertEqual(zooms_read(self.nsw_box, 15, (15,), ATTRIBUTION), {15})

    # Mutation: drop the refusal in `write_mosaic` (the `== 0` check), and a
    # box the region's archives hold no tile of comes out an empty file.
    def test_a_box_the_archives_hold_no_tile_of_is_outside_terrain(self):
        archives = self.archives(self.nz_box, 17, self.nz_credit)
        with self.assertRaises(AreaOutsideTerrain):
            self.export(self.nsw_box, archives, ["heights"], epsg=7856, top_zoom=17)


class AreaCells(unittest.TestCase):
    # Mutation: give a zoom a cell sharpen.py would not make that zoom from,
    # and an area's files are warped coarser (or finer) than its survey.
    def test_each_areas_cell_is_the_one_its_zoom_was_made_from(self):
        from sharpen import zoom_for_cell

        for zoom, cell in AREA_CELL_M.items():
            self.assertEqual(zoom_for_cell(cell), zoom)


class ExportGrid(unittest.TestCase):
    """The grid an export is warped to is the one the API stored with the box,
    for the statewide files and for each area's."""

    def render(self, spec=NSW_SPEC, **kwargs):
        from unittest import mock

        import area_export

        box = (168.6, -44.7, 168.7, -44.6)
        statewide = area_export.Made(rasters={}, contours=None, credit="c")
        with (
            mock.patch.object(
                area_export, "make_layers", return_value=statewide
            ) as layers,
            mock.patch.object(area_export, "area_made", return_value=None) as area,
            mock.patch.object(area_export, "package"),
        ):
            area_export.render_area(
                {}, box, ["heights"], "geotiff", Path("/work"),
                areas=[(made_up_area(), {})], spec=spec, **kwargs,
            )  # fmt: skip
        return layers, area

    # Mutation: warp to `mga_epsg(centre)` whatever the job says, and a New
    # Zealand export is warped to an MGA zone 12,000 km from its ground.
    def test_a_box_is_warped_to_the_epsg_the_job_names(self):
        layers, area = self.render(epsg=2193)
        self.assertEqual(layers.call_args.kwargs["epsg"], 2193)
        self.assertEqual(area.call_args.args[5], 2193)

    # Mutation: pass None when the job names no grid, and make_layers warps to
    # a zone of its own while the areas take another.
    def test_a_job_with_no_epsg_keeps_the_zone_of_its_centre(self):
        layers, area = self.render()
        self.assertEqual(layers.call_args.kwargs["epsg"], mga_epsg(168.65))
        self.assertEqual(area.call_args.args[5], mga_epsg(168.65))

    # Mutation: drop `spec=spec` from render_area's make_layers call, or its
    # area_made call, or its render_mbtiles call, and a foot region's
    # contours are cut in metres. The mocks accept any arguments, so the
    # forwarded spec is read off them.
    def test_the_regions_contour_spec_reaches_every_step(self):
        from unittest import mock

        import area_export

        layers, area = self.render(spec=UTAH_SPEC)
        self.assertIs(layers.call_args.kwargs["spec"], UTAH_SPEC)
        self.assertIs(area.call_args.args[8], UTAH_SPEC)
        with mock.patch.object(area_export, "render_mbtiles") as mbtiles:
            area_export.render_area(
                {}, (0, 0, 1, 1), ["contours"], "mbtiles", Path("/work"),
                spec=UTAH_SPEC,
            )  # fmt: skip
        self.assertIs(mbtiles.call_args.kwargs["spec"], UTAH_SPEC)

    # Mutation: give `render_area`'s `spec` a default (`spec: dict = NSW_SPEC`),
    # and a caller that forgets it cuts a foot region's lines in metres.
    def test_an_export_must_name_the_spec_it_is_cut_at(self):
        import area_export

        with self.assertRaises(TypeError):
            area_export.render_area(
                {}, (0, 0, 1, 1), ["heights"], "geotiff", Path("/w")
            )


class CutlineErrors(unittest.TestCase):
    # Mutation: keep GDAL's stderr when a warp reads a footprint, and a bad
    # geometry's coordinates ("Self-intersection at or near point 150.0051
    # -33.0051") reach the worker's log.
    def test_a_failed_cut_says_nothing_of_the_footprint(self):
        from unittest import mock

        from area_export import AreaExportError, warp_to_grid

        failed = mock.Mock(
            returncode=1, stderr="Self-intersection at 150.0051 -33.0051"
        )
        with mock.patch("area_export.subprocess.run", return_value=failed):
            with self.assertRaises(AreaExportError) as raised:
                warp_to_grid(
                    Path("in.tif"), Path("out.tif"), (0, 0, 2, 2), 7856, "near",
                    2, Path("footprint.geojson"),
                )  # fmt: skip
            self.assertNotIn("150.0051", str(raised.exception))
            with self.assertRaises(AreaExportError) as raised:
                warp_to_grid(
                    Path("in.tif"), Path("out.tif"), (0, 0, 5, 5), 7856, "near"
                )
            self.assertIn("150.0051", str(raised.exception))


class SyncWithShared(unittest.TestCase):
    """shared/src/areaExport.ts is what the API checks a request against, and
    this worker's declarations must say the same."""

    @classmethod
    def setUpClass(cls):
        with open(_AREA_EXPORT_TS, encoding="utf-8") as fh:
            cls.src = fh.read()

    def names(self, pattern: str):
        match = re.search(pattern, self.src, re.DOTALL)
        self.assertIsNotNone(match, f"{pattern} not found in areaExport.ts")
        return tuple(re.findall(r'"([a-z]+)"', match.group("body")))

    # Mutation: add a layer to AREA_EXPORT_LAYERS only, and the API queues a
    # layer this worker refuses.
    def test_layer_names_match(self):
        self.assertEqual(
            self.names(r"AREA_EXPORT_LAYERS = \[(?P<body>[^\]]*)\]"), LAYERS
        )

    # Mutation: add a format to AREA_EXPORT_FORMATS only, or let a GeoTIFF hold
    # contours on one side only, and the API queues an export this worker
    # refuses.
    def test_formats_and_their_layers_match(self):
        self.assertEqual(
            self.names(r"AREA_EXPORT_FORMATS = \[(?P<body>[^\]]*)\]"), FORMATS
        )
        self.assertEqual(
            self.names(r"\bgeotiff: \[(?P<body>[^\]]*)\]"), LAYERS_BY_FORMAT["geotiff"]
        )
        self.assertRegex(self.src, r"\bgpkg: AREA_EXPORT_LAYERS\b")
        self.assertEqual(
            self.names(r"\bmbtiles: \[(?P<body>[^\]]*)\]"), LAYERS_BY_FORMAT["mbtiles"]
        )
        self.assertEqual(LAYERS_BY_FORMAT["gpkg"], LAYERS)
        self.assertEqual(tuple(LAYERS_BY_FORMAT), FORMATS)

    # Mutation: reword one copy of the sentence, and a box past NSW reads
    # differently refused at submit and failed by the worker.
    def test_outside_terrain_sentence_matches(self):
        match = re.search(
            r"function areaExportOutsideTerrain\(\): UserSentence \{\s*return say`([^`]*)`",
            self.src,
        )
        self.assertIsNotNone(
            match, "areaExportOutsideTerrain() not found in areaExport.ts"
        )
        self.assertEqual(match.group(1), AreaOutsideTerrain.SENTENCE)

    # Mutation: reword the marker on one side, and the worker ranks every
    # area above the blocks, superseded ones too.
    def test_the_blocks_marker_matches(self):
        with open(
            os.path.join(os.path.dirname(_AREA_EXPORT_TS), "lidarBlocks.ts"),
            encoding="utf-8",
        ) as fh:
            self.assertIn(f'LIDAR_SOURCE_MARKER = "{LIDAR_MARKER}";', fh.read())

    # Mutation: change the limit on one side only, and a box the API admits is
    # sized for a cell count the worker's `export_zoom` does not expect.
    def test_the_longest_side_matches(self):
        match = re.search(r"AREA_EXPORT_MAX_SIDE_KM = (\d+);", self.src)
        self.assertIsNotNone(match, "AREA_EXPORT_MAX_SIDE_KM not found")
        self.assertEqual(int(match.group(1)), MAX_SIDE_KM)

    # Mutation: rename the key on one side only, and every MBTiles is drawn
    # in the default bands, not the account's.
    def test_the_slope_bands_key_matches(self):
        match = re.search(
            r"function areaExportStyleSnapshot\((?P<body>.*?)\n}\n", self.src, re.DOTALL
        )
        self.assertIsNotNone(match, "areaExportStyleSnapshot not found")
        self.assertRegex(
            match.group("body"),
            rf"\n\s+{STYLE_SLOPE_BANDS}: normalizeUserUiPreferences",
        )

    # Mutation: route one layer from another zoom on one side only, and an
    # export draws a tile from a different archive than the map does.
    def test_the_routed_zooms_match(self):
        with open(_SHARPEN_TS, encoding="utf-8") as fh:
            src = fh.read()
        match = re.search(r"TERRAIN_ROUTED_FROM = \{(?P<body>[^}]*)\}", src)
        self.assertIsNotNone(match, "TERRAIN_ROUTED_FROM not found in sharpen.ts")
        declared = {k: int(v) for k, v in re.findall(r"(\w+): (\d+)", match["body"])}
        self.assertEqual(declared, ROUTED_FROM)


if __name__ == "__main__":
    unittest.main()
