#!/usr/bin/env python3
"""
build_lidar_blocks.py
---------------------
The public LiDAR heights: ELVIS ZIPs of NSW 1 m and 2 m DEMs to immutable
blocks, one z12 tile each, holding the three archives a sharpened area has
(sharpen.py writes them), with the region's 5 m heights where the LiDAR stops.

    build_lidar_blocks.py catalogue ZIP... --out CATALOGUE.json
    build_lidar_blocks.py build   --catalogue C --heights H --slope S --out DIR [--jobs 4] [--box w,s,e,n]
    build_lidar_blocks.py surveys --out DIR
    build_lidar_blocks.py index   --out DIR [--partial]
    build_lidar_blocks.py check   --catalogue C --heights H --out DIR [--box w,s,e,n]

DIR is what is published as `master/lidar/v1/` (topo/README.md, "Public LiDAR
blocks"). H and S are the region's 5 m height and slope archives as built.

    DIR/<x>-<y>-<rev>/{heights,slope,contours}.pmtiles   one block
    DIR/surveys-<hash>.pmtiles     which survey is where, z12
    DIR/index.json                 what the clients read, uploaded last
    DIR/check.json                 `check`'s figures; "ok" gates a publish

`rev` names everything a block is made from, so a rerun skips what is built
and a changed input gets a new path; only the extraction month in the credit is
left out, so that a later ZIP does not rebuild the state. A block is built in `<name>.tmp/` and
renamed when whole, so a run may be killed at any moment and run again.

Several surveys meet in a block: each unit takes, per pixel, the finest and
then newest survey that has a height there, and that pixel's slope from that
survey alone, so a step between two surveys never paints a cliff. Nothing is
blended.

NSW numbers some surveys' grids in GDA94 and others in GDA2020, about 1.5 m
apart. A file marked GDA2020 is; one marked GDA94 may be either. `catalogue`
fits the offset of every overlapping pair and moves the GDA94 ones
(`datum_offsets`).

The data are public surveys, so unlike sharpen.py nothing here is private.
Logs still name blocks by count, not by path.
"""

import argparse
import contextlib
import functools
import hashlib
import html
import json
import math
import os
import re
import shutil
import sys
import tempfile
import time
import zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timezone
from itertools import combinations
from pathlib import Path
from typing import Optional

import numpy as np

import build_nsw_dem as dem
import regions
import sharpen
from worker_common import written_whole

# Bumped when the same inputs would give different bytes.
FORMAT = 1
# A block is one tile of this zoom: about 8 km square.
BLOCK_ZOOM = 12
UNIT_ZOOM = sharpen.CONTOUR_ZOOM  # sharpen's z14 unit of work
SURVEY_ZOOM = 12
# Degrees round a block whose source tiles can reach its margin (16 m).
MARGIN_DEG = 0.0005
# What a GDA94 grid is moved by (metres east, north) to lie on a GDA2020 one.
DATUM_SHIFT = (0.48, 1.43)
# A survey's grid ramps up to 8 m off the ground in its outermost two or three
# cells (seen where two Blue Mountains deliveries abut), so this many are not
# taken, and `composite` bridges the gap that leaves from the ground either side.
TRIM_CELLS = 3
# The context a unit is composed with: more than sharpen's, so the data either
# side of the widest gap, and the void that trims it, are in hand.
CONTEXT_PX = 2 * sharpen.MARGIN_PX
# Where no overlap tells, a survey flown before this month is numbered in
# GDA94: every one that could be tested was (Blue Mountains, 34 surveys).
GDA2020_FROM = "201701"

# The two ways ELVIS names a DEM tile:
#   <name><YYYYMM>-LID<n>-AHD_<east><north>_<zone>_0002_0002_<res>m.tif
#   <name>_<YYYYMM>_LID<n>_AHD_<res>m_1km_<zone>_<east><north>.tif   (2023 on)
TILE_NAME = re.compile(
    r"([^/]+?)_?(\d{6})[-_]LID\d[-_]AHD_"
    r"(?:\d+_\d\d_\w*?_(\d+)m|(\d+)m_\d+km_\d\d_\d+)\.tif$"
)
LICENCES = {"3.0": "cc-by-3-au", "4.0": "cc-by-4"}
LICENCE_NAMES = {"cc-by-3-au": "CC BY 3.0 AU", "cc-by-4": "CC BY 4.0"}


def gdal():
    """GDAL through sharpen's import, so the tests' stub applies."""
    return sharpen.pipeline.gdal


def lonlat_transform(wkt: str, to_wkt: Optional[str] = None):
    """From a CRS to lon/lat (or to `to_wkt`), x first."""
    osr = sharpen.pipeline.osr
    a, b = osr.SpatialReference(), osr.SpatialReference()
    a.ImportFromWkt(wkt)
    if to_wkt:
        b.ImportFromWkt(to_wkt)
    else:
        b.ImportFromEPSG(4326)
    for srs in (a, b):
        srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return osr.CoordinateTransformation(a, b)


# ── catalogue ────────────────────────────────────────────────────────────────


def parse_metadata(page: str) -> dict:
    """Licence, holder, capture dates and accuracy from a tile's ELVIS
    metadata page; a key is absent where the page does not say."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    text = " ".join(text.split())
    found = {}
    for key, pattern in (
        ("licence", r"Creative Commons (?:Australia )?Attribution (\d\.\d)"),
        ("holder", r"following manner\s*:\s*(©[^.]+)\."),
        ("start", r"Data Capture Start Date\s*:\s*(\d{4}-\d\d-\d\d|\d+ \w+ \d{4})"),
        ("end", r"Data Capture End Date\s*:\s*(\d{4}-\d\d-\d\d|\d+ \w+ \d{4})"),
        ("epsg", r"EPSG Code\s*:\s*(\d+)"),
        ("accuracy", r"accuracy of ([^.]*\.\d+[^()]*\([^)]*\) vertical)"),
    ):
        match = re.search(pattern, text)
        if match:
            found[key] = match[1].strip()
    for key in ("start", "end"):
        if " " in found.get(key, ""):
            day = datetime.strptime(found[key], "%d %B %Y")
            found[key] = day.strftime("%Y-%m-%d")
    if "licence" in found:
        found["licence"] = LICENCES.get(found["licence"])
    return found


def catalogue(zips: list) -> dict:
    """Every 1 m and 2 m DEM tile of the ZIPs, once, and what each survey's
    metadata says. A survey with no readable licence or capture date is left
    out and named. The same tile name with other bytes stops the run."""
    tiles, surveys, months, unread = {}, {}, set(), 0
    for path in (Path(z).resolve() for z in zips):
        month = sharpen.extraction_month(str(path))
        if month:
            months.add(month)
        with zipfile.ZipFile(path) as zf:
            html_of = {
                Path(n).stem: n for n in zf.namelist() if n.lower().endswith(".html")
            }
            for info in zf.infolist():
                if not info.filename.lower().endswith(".tif"):
                    continue
                name = Path(info.filename).name
                match = TILE_NAME.search(name)
                res = match and (match[3] or match[4])
                if res not in ("1", "2"):
                    if re.search(r"/[12] Metre/", info.filename):
                        sys.exit(f"a 1 or 2 m DEM whose name can't be read: {name}")
                    unread += 1
                    continue
                if name in tiles:
                    if tiles[name]["crc"] != info.CRC:
                        sys.exit(f"two different tiles are both named {name}")
                    continue
                source = f"/vsizip/{path}/{info.filename}"
                ds = gdal().Open(source)
                gt, wkt = ds.GetGeoTransform(), ds.GetProjection()
                xs = (gt[0], gt[0] + gt[1] * ds.RasterXSize)
                ys = (gt[3], gt[3] + gt[5] * ds.RasterYSize)
                corners = lonlat_transform(wkt).TransformPoints(
                    [(x, y) for x in xs for y in ys]
                )
                lons, lats = [c[0] for c in corners], [c[1] for c in corners]
                # One VRT takes one CRS. Not the EPSG code: the older tiles
                # carry an unnamed one with none.
                srs = sharpen.pipeline.osr.SpatialReference(wkt)
                datum, zone = srs.GetAttrValue("GEOGCS"), abs(srs.GetUTMZone())
                key = f"{match[1]} {match[2]} {res}m {datum} z{zone}"
                tiles[name] = {
                    "path": source,
                    "zip": path.name,
                    "crc": info.CRC,
                    "survey": key,
                    "bbox": [min(lons), min(lats), max(lons), max(lats)],
                }
                survey = surveys.setdefault(
                    key, {"name": match[1], "captured": match[2], "res": int(res)}
                )
                if "licence" not in survey:
                    # A page a tile, or from 2023 one a project and zone.
                    project = f"{match[1]}_{match[2]}_"
                    page = html_of.get(Path(name).stem) or next(
                        (p for n, p in html_of.items() if n.startswith(project)), None
                    )
                    if page:
                        text = zf.read(page).decode("utf-8", "replace")
                        survey.update(parse_metadata(text))
    refused = sorted(
        k for k, s in surveys.items() if not (s.get("licence") and s.get("start"))
    )
    for key in refused:
        print(f"NOT BUILT, no readable licence or capture date: {key}", flush=True)
        del surveys[key]
    if unread:
        print(f"NOT BUILT: {unread} .tif not named as a 1 m or 2 m DEM tile")
    return {
        "surveys": surveys,
        "tiles": {n: t for n, t in sorted(tiles.items()) if t["survey"] in surveys},
        "extracted": sorted(months, key=lambda m: datetime.strptime(m, "%B %Y")),
        "refused": refused,
    }


def in_shifts(pair: dict) -> float:
    """How far apart a pair of `survey_pairs` is along DATUM_SHIFT, in shifts."""
    apart = (pair.get("east", 0), pair.get("north", 0))
    return float(np.dot(apart, DATUM_SHIFT) / np.dot(DATUM_SHIFT, DATUM_SHIFT))


def misplaced(pair: dict) -> bool:
    """Whether two surveys as built are too far apart: a wrong datum, or worse
    than their accuracy."""
    apart = math.hypot(pair.get("east", 0), pair.get("north", 0))
    along = abs(in_shifts(pair))
    return apart > LIMITS["offset_m"] or along > LIMITS["offset_shifts"]


def datum_offsets(pairs: list, surveys: dict) -> dict:
    """{survey: (east, north)} for the surveys numbered in GDA94. A pair of
    `survey_pairs` says its two are alike or DATUM_SHIFT apart, so a group of
    overlapping surveys that holds both fixes which is which; the pairs with
    the most windows are believed first. A group that shows no step (or a
    survey alone) is GDA94 when it holds one flown before GDA2020_FROM. Tiles
    that say GDA2020 themselves (the survey's key has their datum) are."""
    edges = []
    for p in pairs:
        if "east" not in p:
            continue
        apart = max(-1, min(1, round(in_shifts(p))))
        edges.append((p["windows"], p["a"], p["b"], apart))
    edges.sort(key=lambda e: (-e[0], e[1], e[2]))
    # survey -> (its group, its frame relative to the others in it)
    group = {k: [k] for k in surveys}
    frame = dict.fromkeys(group, 0)
    for _, a, b, apart in edges:
        if group[a] is group[b]:
            continue
        move = frame[a] - apart - frame[b]
        for k in group[b]:
            frame[k] += move
        group[a] += group[b]
        for k in group[b]:
            group[k] = group[a]
    found = {}
    for key, members in group.items():
        frames = [frame[k] for k in members]
        if max(frames) > min(frames):
            old = frame[key] == min(frames)
        else:
            old = any(surveys[k]["captured"] < GDA2020_FROM for k in members)
        if old and "GDA2020" not in key:
            found[key] = DATUM_SHIFT
    return found


def apply_datum(cat: dict, work: Path) -> list:
    """Fit every overlapping pair of the catalogue's surveys and write each
    GDA94 one's offset into it. Returns the pairs."""
    for survey in cat["surveys"].values():
        survey.pop("offset", None)
    pairs = survey_pairs(cat, build_vrts(cat, work))
    for key, offset in datum_offsets(pairs, cat["surveys"]).items():
        cat["surveys"][key]["offset"] = list(offset)
    return pairs


# ── plan ─────────────────────────────────────────────────────────────────────


def survey_order(surveys: dict, key: str):
    """Which survey wins a pixel: finer, then newer, then by name."""
    survey = surveys[key]
    return survey["res"], -int(survey["captured"]), key


def tile_box(z: int, x: int, y: int, margin: float = 0.0):
    west, north = dem.tile_lonlat(x, y, z)
    east, south = dem.tile_lonlat(x + 1, y + 1, z)
    return west - margin, south - margin, east + margin, north + margin


def meets(a, b) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def fill_identity(heights: str, slope: str) -> list:
    reader = sharpen.open_archive(heights)
    dem.refuse_filled(reader, "a LiDAR block")
    return [
        os.path.getsize(heights),
        os.path.getsize(slope),
        reader.metadata().get("attribution"),
    ]


def plan(cat: dict, fill_id: list) -> dict:
    """{(x, y): block} for every block a source tile reaches: its zoom, the
    tiles that reach it or its margin, and its rev."""
    reach = {}
    for name, tile in cat["tiles"].items():
        w, s, e, n = tile["bbox"]
        x0, y0, x1, y1 = dem.tile_range(
            (w - MARGIN_DEG, s - MARGIN_DEG, e + MARGIN_DEG, n + MARGIN_DEG),
            BLOCK_ZOOM,
        )
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                reach.setdefault((x, y), []).append(name)
    blocks = {}
    for (x, y), names in sorted(reach.items()):
        inside = tile_box(BLOCK_ZOOM, x, y)
        fine = any(
            cat["surveys"][cat["tiles"][n]["survey"]]["res"] == 1
            and meets(cat["tiles"][n]["bbox"], inside)
            for n in names
        )
        zmax = 17 if fine else 16
        surveys = {n: cat["surveys"][cat["tiles"][n]["survey"]] for n in names}
        made_of = [
            FORMAT,
            zmax,
            sorted(
                (n, cat["tiles"][n]["crc"], s.get("offset"), s["licence"])
                for n, s in ((n, surveys[n]) for n in names)
            ),
            fill_id,
        ]
        blocks[(x, y)] = {
            "x": x,
            "y": y,
            "zmax": zmax,
            "tiles": names,
            "rev": hashlib.sha256(json.dumps(made_of).encode()).hexdigest()[:8],
        }
    return blocks


def block_name(block: dict) -> str:
    return f"{block['x']}-{block['y']}-{block['rev']}"


def credit(surveys: list, extracted: list) -> str:
    licences = sorted({s["licence"] for s in surveys})
    when = extracted[0] if len(extracted) < 2 else f"{extracted[0]} to {extracted[-1]}"
    return (
        "Elevation: derived from LiDAR surveys, © Department of Customer Service"
        f" (NSW Spatial Services) and its predecessors, extracted {when}. "
        + " and ".join(LICENCE_NAMES[x] for x in licences)
        + "."
    )


def build_vrts(cat: dict, out: Path) -> dict:
    """One VRT a survey over all its tiles, so neither a block's edge nor a
    2 km tile's is one."""
    folder = out / ".vrt"
    folder.mkdir(parents=True, exist_ok=True)
    paths = {}
    for i, key in enumerate(sorted(cat["surveys"])):
        sources = [t["path"] for t in cat["tiles"].values() if t["survey"] == key]
        path = str(folder / f"{i}.vrt")
        # No srcNodata: each tile's own holds (-9999, or -999999 from 2023).
        # Unreferenced, so written and closed before it is read back.
        gdal().BuildVRT(path, sources, VRTNodata=-9999)
        offset = cat["surveys"][key].get("offset")
        if offset:
            vrt = gdal().Open(path, gdal().GA_Update)
            x0, dx, rx, y0, ry, dy = vrt.GetGeoTransform()
            vrt.SetGeoTransform((x0 + offset[0], dx, rx, y0 + offset[1], ry, dy))
            vrt = None  # noqa: F841 - written on close
        listed = Path(path).read_text().count("<SourceFilename")
        # BuildVRT drops a source it can't take with only a warning.
        if listed != len(sources):
            sys.exit(f"survey {key}: {listed} of {len(sources)} tiles in its VRT")
        paths[key] = path
    return paths


def close_slivers(grid: np.ndarray, width: int) -> np.ndarray:
    """`grid` with each NaN gap up to `width` wide, in a row or a column,
    interpolated between the values either side of it."""
    out = grid.copy()
    for axis in (0, 1):
        g, filled = np.moveaxis(grid, axis, 0), np.moveaxis(out, axis, 0)
        n = len(g)
        row = np.arange(n)[:, None]
        known = ~np.isnan(g)
        before = np.maximum.accumulate(np.where(known, row, -1), axis=0)
        after = np.minimum.accumulate(np.where(known, row, n)[::-1], axis=0)[::-1]
        gap = np.isnan(filled) & (before >= 0) & (after < n)
        r, c = np.nonzero(gap & (after - before - 1 <= width))
        low, high = before[r, c], after[r, c]
        rise = (g[high, c] - g[low, c]) * (r - low) / (high - low)
        filled[r, c] = g[low, c] + rise
    return out


def trim(ground: np.ndarray, pixels: int) -> np.ndarray:
    """`ground` without what is within `pixels` steps along rows and columns of
    its no-data: a diamond, as wide along a row whatever the edge's angle, which
    is how `close_slivers` measures the gap this leaves."""
    void = np.isnan(ground)
    for _ in range(pixels):
        grown = void.copy()
        grown[1:] |= void[:-1]
        grown[:-1] |= void[1:]
        grown[:, 1:] |= void[:, :-1]
        grown[:, :-1] |= void[:, 1:]
        void = grown
    return np.where(void, np.nan, ground)


def composite(
    order: list, vrts: dict, boxes: dict, surveys: dict, bx: int, by: int, zmax: int
):
    """A z14 unit's ground (with sharpen's margin), its slope, and which survey
    of `order` (1 up, 0 none) gave each pixel."""
    size, (west, south, east, north) = sharpen.block_extent(bx, by, zmax)
    extra = CONTEXT_PX - sharpen.MARGIN_PX
    grow = extra * (east - west) / (size + 2 * sharpen.MARGIN_PX)
    outer = (west - grow, south - grow, east + grow, north + grow)
    wide = size + 2 * CONTEXT_PX
    ground = np.full((wide, wide), np.nan, np.float32)
    slope = np.full((wide - 2, wide - 2), np.nan, np.float32)
    won = np.zeros((wide, wide), np.uint8)
    cell = dem.pixel_size_m(by * size - CONTEXT_PX + 1, wide - 2, zmax)
    metres = float(np.mean(cell))
    unit = tile_box(UNIT_ZOOM, bx, by, MARGIN_DEG)
    widest = 0
    for i, key in enumerate(order, 1):
        if not any(meets(box, unit) for box in boxes[key]):
            continue
        own = sharpen._warp(vrts[key], outer, wide, "bilinear")
        rim = round(TRIM_CELLS * surveys[key]["res"] / metres)
        widest = max(widest, rim)
        own = trim(own, rim)
        take = np.isnan(ground) & ~np.isnan(own)
        inside = take[1:-1, 1:-1]
        if inside.any():
            slope[inside] = dem.horn_slope(own, cell)[inside]
            won[take] = i
        ground[take] = own[take]
        if not np.isnan(ground).any():
            break
    # Both rims of a join, a moved grid's shift, and a pixel of rounding each.
    width = 2 * widest + math.ceil(math.hypot(*DATUM_SHIFT) / metres) + 2
    closed = close_slivers(ground, width)
    valid = ~np.isnan(closed)
    # Horn has no answer beside a trimmed edge.
    slope = np.where(valid[1:-1, 1:-1], close_slivers(slope, width + 2), np.nan)
    # A bridged pixel takes a neighbour's survey: ids are at least 1. The roll
    # wraps, but only into context that is cut off below.
    for _ in range(width // 2 + 1):
        for axis in (0, 1):
            for step in (1, -1):
                new = valid & (won == 0)
                won[new] = np.roll(won, step, axis)[new]
    crop = slice(extra, -extra)
    inner = slice(CONTEXT_PX - 1, -(CONTEXT_PX - 1))
    return (
        closed[crop, crop],
        slope[inner, inner].astype(np.float32),
        won[CONTEXT_PX:-CONTEXT_PX, CONTEXT_PX:-CONTEXT_PX],
    )


def outlines(won: np.ndarray, bounds, order: list, surveys: dict) -> list:
    """GeoJSON features, in lon/lat, of the ground each survey supplied."""
    ogr, osr = sharpen.pipeline.ogr, sharpen.pipeline.osr
    west, south, east, north = bounds
    ds = gdal().GetDriverByName("MEM").Create("", *won.shape[::-1], 1, gdal().GDT_Byte)
    px = (east - west) / won.shape[1]
    ds.SetGeoTransform((west, px, 0, north, 0, -px))
    ds.GetRasterBand(1).WriteArray(won)
    mem = ogr.GetDriverByName("MEM").CreateDataSource("")
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(3857)
    layer = mem.CreateLayer("s", srs)
    layer.CreateField(ogr.FieldDefn("i", ogr.OFTInteger))
    band = ds.GetRasterBand(1)
    gdal().Polygonize(band, band, layer, 0)  # the mask drops 0, "no survey"
    parts = {}
    for feature in layer:
        many = parts.setdefault(
            feature.GetField("i"), ogr.Geometry(ogr.wkbMultiPolygon)
        )
        many.AddGeometry(feature.GetGeometryRef())
    to_lonlat = lonlat_transform(sharpen.mercator_wkt())
    features = []
    for i, shape in sorted(parts.items()):
        shape = shape.SimplifyPreserveTopology(px)
        shape.Transform(to_lonlat)
        survey = surveys[order[i - 1]]
        features.append(
            {
                "type": "Feature",
                "geometry": json.loads(shape.ExportToJson(["COORDINATE_PRECISION=6"])),
                "properties": {
                    k: survey[k] for k in ("res", "captured", "name", "licence")
                },
            }
        )
    return features


def build_block(job: tuple) -> dict:
    block, cat, vrts, heights, slope, out = job
    started = time.time()
    out = Path(out)
    name = block_name(block)
    final, tmp = out / name, out / f"{name}.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    work = tmp / "work"
    work.mkdir(parents=True)
    x, y, zmax = block["x"], block["y"], block["zmax"]
    surveys = cat["surveys"]
    order = sorted(
        {cat["tiles"][n]["survey"] for n in block["tiles"]},
        key=functools.partial(survey_order, surveys),
    )
    boxes = {
        key: [
            cat["tiles"][n]["bbox"]
            for n in block["tiles"]
            if cat["tiles"][n]["survey"] == key
        ]
        for key in order
    }
    sharpen.init_block_worker(heights, slope, None, zmax, str(work))

    units = 2 ** (UNIT_ZOOM - BLOCK_ZOOM)
    step = 2 ** (zmax - sharpen.ZMIN)  # zmax pixels to one z15 pixel
    side = 2 * dem.TILE
    won15 = np.zeros((units * side, units * side), np.uint8)
    filled = total = 0
    for i in range(units * units):
        row, col = divmod(i, units)
        bx, by = x * units + col, y * units + row
        ground, ground_slope, won = composite(
            order, vrts, boxes, cat["surveys"], bx, by, zmax
        )
        sharpen.cut_block((i, bx, by), ground, ground_slope)
        won15[row * side : (row + 1) * side, col * side : (col + 1) * side] = won[
            step // 2 :: step, step // 2 :: step
        ]
        filled += int((won == 0).sum())
        total += won.size

    used = [order[i - 1] for i in np.unique(won15) if i]
    if not used:
        shutil.rmtree(tmp)
        (out / f"{name}.empty").touch()
        return {"empty": True, "seconds": time.time() - started}

    region = regions.region("nsw")
    line = credit([surveys[k] for k in used], cat["extracted"])
    tiles15 = (x * 2 ** (15 - BLOCK_ZOOM), y * 2 ** (15 - BLOCK_ZOOM))
    tiles15 += tuple(v + 2 ** (15 - BLOCK_ZOOM) - 1 for v in tiles15)
    sharpen.raster_archives(work, tmp, tiles15, zmax, line)
    contours = sharpen.contour_archive(work, tmp, line, region["contourSpec"])
    west, _, _, north = dem.tile_bounds_3857(BLOCK_ZOOM, x, y)
    _, south, east, _ = dem.tile_bounds_3857(BLOCK_ZOOM, x, y)
    (tmp / "surveys.geojson").write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": outlines(won15, (west, south, east, north), order, surveys),
            }
        )
    )
    share = filled / total
    info = {
        "x": x,
        "y": y,
        "rev": block["rev"],
        "zmax": zmax,
        # The oldest month supplying pixels; null where 5 m fill is over 1 %.
        "captured": None if share > 0.01 else min(surveys[k]["captured"] for k in used),
        "contours": contours,
        "surveys": used,
        "extracted": cat["extracted"],
        "licences": sorted({surveys[k]["licence"] for k in used}),
        "fill": round(share, 4),
        "bytes": sum(f.stat().st_size for f in tmp.glob("*.pmtiles")),
        "seconds": round(time.time() - started, 1),
    }
    (tmp / "block.json").write_text(json.dumps(info))
    shutil.rmtree(work)
    shutil.rmtree(final, ignore_errors=True)
    tmp.rename(final)
    return info


def parse_box(text: str) -> tuple:
    box = tuple(float(v) for v in text.split(","))
    if len(box) != 4 or not (box[0] < box[2] and box[1] < box[3]):
        raise argparse.ArgumentTypeError("w,s,e,n in degrees")
    return box


def build(cat, heights: str, slope: str, out: Path, jobs: int, box=None) -> int:
    """Every planned block not yet built. Returns how many failed."""
    out.mkdir(parents=True, exist_ok=True)
    for left in out.glob("*.tmp"):
        shutil.rmtree(left)
    blocks = plan(cat, fill_identity(heights, slope))
    # What `index` lists: the current rev of every block, built or not.
    with written_whole(out / "plan.json") as part:
        part.write_text(json.dumps([block_name(b) for b in blocks.values()]))
    vrts = build_vrts(cat, out)
    todo = [
        b
        for (x, y), b in blocks.items()
        if (not box or meets(tile_box(BLOCK_ZOOM, x, y), box))
        and not (out / block_name(b)).is_dir()
        and not (out / f"{block_name(b)}.empty").exists()
    ]
    # A ZIP at a time, so one region is whole before the next is begun.
    todo.sort(key=lambda b: min(cat["tiles"][n]["zip"] for n in b["tiles"]))
    print(f"{len(todo)} blocks to build, of {len(blocks)} planned", flush=True)
    args = [(b, cat, vrts, heights, slope, str(out)) for b in todo]
    failed = 0

    def report(n, block, info):
        what = "empty" if info.get("empty") else f"{info['bytes'] / 1e6:.0f} MB"
        print(
            f"[{n}/{len(todo)}] z{block['zmax']} {what} {info['seconds']:.0f} s",
            flush=True,
        )

    if jobs == 1:
        for n, job in enumerate(args, 1):
            report(n, job[0], build_block(job))
        return 0
    with ProcessPoolExecutor(jobs) as pool:
        futures = {pool.submit(build_block, job): job[0] for job in args}
        for n, done in enumerate(as_completed(futures), 1):
            try:
                report(n, futures[done], done.result())
            except Exception as e:  # the others still build; a rerun retries
                failed += 1
                print(f"[{n}/{len(todo)}] FAILED {type(e).__name__}: {e}", flush=True)
    print(f"done, {failed} failed", flush=True)
    return failed


# ── surveys, index ───────────────────────────────────────────────────────────


def built_blocks(out: Path) -> list:
    """block.json of every planned block whose files are all there."""
    found = []
    for name in json.loads((out / "plan.json").read_text()):
        folder = out / name
        if not (folder / "block.json").exists():
            continue
        info = json.loads((folder / "block.json").read_text())
        layers = ["heights", "slope"] + (["contours"] if info["contours"] else [])
        if all((folder / f"{x}.pmtiles").exists() for x in layers):
            found.append(info)
    return sorted(found, key=lambda b: (b["x"], b["y"]))


def surveys_name(blocks: list) -> str:
    names = json.dumps([block_name(b) for b in blocks])
    return f"surveys-{hashlib.sha256(names.encode()).hexdigest()[:8]}.pmtiles"


def build_surveys(out: Path) -> Path:
    from pmtiles.convert import mbtiles_to_pmtiles

    blocks = built_blocks(out)
    features = []
    for b in blocks:
        with open(out / block_name(b) / "surveys.geojson") as f:
            features += json.load(f)["features"]
    target = out / surveys_name(blocks)
    merged, mbtiles = out / ".surveys.geojson", out / ".surveys.mbtiles"
    merged.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    mbtiles.unlink(missing_ok=True)
    z = SURVEY_ZOOM
    sharpen.run(
        *["ogr2ogr", "-q", "-f", "MVT", str(mbtiles), str(merged)],
        *["-nln", "surveys", "-dsco", "FORMAT=MBTILES"],
        *["-dsco", f"MINZOOM={z}", "-dsco", f"MAXZOOM={z}"],
        *["-dsco", "MAX_SIZE=5000000", "-dsco", "MAX_FEATURES=2000000"],
    )
    with written_whole(target) as part:
        mbtiles_to_pmtiles(str(mbtiles), str(part), z)
    mbtiles.unlink()
    merged.unlink()
    return target


def build_index(out: Path, built: Optional[str] = None, partial=False) -> dict:
    """index.json of the built blocks (its shape is in topo/README.md). Refuses
    while a planned block is neither built nor empty, unless `partial`."""
    blocks = built_blocks(out)
    planned = json.loads((out / "plan.json").read_text())
    done = {block_name(b) for b in blocks}
    missing = [n for n in planned if n not in done]
    missing = [n for n in missing if not (out / f"{n}.empty").exists()]
    if missing and not partial:
        sys.exit(f"{len(missing)} of {len(planned)} planned blocks are not built")
    if not blocks:
        sys.exit("no built blocks")
    name = surveys_name(blocks)
    if not (out / name).exists():
        sys.exit("run `surveys` first: none matches these blocks")
    months = sorted(
        {m for b in blocks for m in b["extracted"]},
        key=lambda m: datetime.strptime(m, "%B %Y"),
    )
    licences = sorted({x for b in blocks for x in b["licences"]})
    index = {
        "v": 1,
        "built": built or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "credit": credit([{"licence": x} for x in licences], months),
        "surveys": name,
        "blocks": [
            {k: b[k] for k in ("x", "y", "rev", "zmax", "captured", "contours")}
            for b in blocks
        ],
    }
    with written_whole(out / "index.json") as part:
        part.write_text(json.dumps(index, separators=(",", ":")))
    return index


# ── check ────────────────────────────────────────────────────────────────────

POINTS = 2000
LIMITS = {
    "height_median_m": 0.15,
    "height_p95_m": 0.5,  # on ground under 30 degrees
    "height_bias_m": 0.05,
    # The tiles take Horn over heights resampled to web mercator, which rounds
    # off metre-scale roughness: over the 644 blocks of December 2026 p95 is up
    # to 3.3, on 1 m ground with no bias, where the tiles are within 1 of the
    # slope of their own heights.
    "slope_p95_deg": 3.5,
    "slope_bias_deg": 0.5,
    "fill_p95_m": 0.25,
    # The worst of 110 surveys, Armidale 2015, is 1.31 m off a newer one (their
    # stated accuracy is 0.8 m each, 95 %), 0.61 of DATUM_SHIFT along it. The 17
    # other pairs of a survey from before 2017 and a GDA2020 one are 0.75 to 1.27
    # shifts apart unmoved, so a wrong datum shows along the shift.
    "offset_m": 1.4,
    "offset_shifts": 0.75,
    # Ground can be steepest right on an edge: of 1057, one is over 1.52, a
    # creek bank under a metre high at 2.35.
    "edge_p99_ratio": 2.5,
}


def bilinear(window: np.ndarray, fx: float, fy: float) -> float:
    a, b, c, d = window.ravel()
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


class Source:
    """A survey's own grid, read at points given in web mercator."""

    def __init__(self, vrt: str):
        self.ds = gdal().Open(vrt)
        self.gt = self.ds.GetGeoTransform()
        self.to_native = lonlat_transform(
            sharpen.mercator_wkt(), self.ds.GetProjection()
        )

    def deep(self, point, cells: int) -> bool:
        """Whether there is data `cells` all round a web mercator point: ground
        a block has, whatever was trimmed off the survey's rim."""
        x, y, *_ = self.to_native.TransformPoint(*point)
        i = int((x - self.gt[0]) / self.gt[1]) - cells
        j = int((y - self.gt[3]) / self.gt[5]) - cells
        side = 2 * cells + 1
        ds = self.ds
        if not (0 <= i <= ds.RasterXSize - side and 0 <= j <= ds.RasterYSize - side):
            return False
        return bool((ds.ReadAsArray(i, j, side, side) > -9998).all())

    def at(self, points):
        """For each point: "none", "edge" (partly no-data) or (height, slope)."""
        gt, out = self.gt, []
        for x, y, *_ in self.to_native.TransformPoints(points):
            px, py = (x - gt[0]) / gt[1] - 0.5, (y - gt[3]) / gt[5] - 0.5
            i, j = math.floor(px), math.floor(py)
            wide, high = self.ds.RasterXSize, self.ds.RasterYSize
            if not (1 <= i < wide - 2 and 1 <= j < high - 2):
                # Within the window's reach of the raster there may be data.
                near = -2 <= i < wide + 1 and -2 <= j < high + 1
                out.append("edge" if near else "none")
                continue
            w = self.ds.ReadAsArray(i - 1, j - 1, 4, 4).astype(np.float64)
            if (w <= -9998).all():
                out.append("none")
            elif (w <= -9998).any():
                out.append("edge")
            else:
                cell = np.full(2, abs(gt[1]))
                out.append(
                    (
                        bilinear(w[1:3, 1:3], px - i, py - j),
                        bilinear(dem.horn_slope(w, cell), px - i, py - j),
                    )
                )
        return out


class Tiles:
    def __init__(self, path: Path):
        self.reader = sharpen.open_archive(str(path))
        self.get = functools.lru_cache(maxsize=256)(
            functools.partial(dem.height_tile, self.reader)
        )

    def pixel(self, z: int, col: int, row: int) -> float:
        """The value at a global pixel of zoom z, NaN where there is none."""
        tile = self.get(z, col // dem.TILE, row // dem.TILE)
        return np.nan if tile is None else float(tile[row % dem.TILE, col % dem.TILE])

    def at(self, z: int, x: float, y: float) -> float:
        """Bilinear at a web mercator point."""
        scale = 2**z * dem.TILE / (2 * dem.HALF_WORLD_M)
        px = (x + dem.HALF_WORLD_M) * scale - 0.5
        py = (dem.HALF_WORLD_M - y) * scale - 0.5
        i, j = math.floor(px), math.floor(py)
        w = np.array([[self.pixel(z, i + a, j + b) for a in (0, 1)] for b in (0, 1)])
        return bilinear(w, px - i, py - j)


def spread(values: list) -> Optional[dict]:
    if not values:
        return None
    a = np.array(values)
    return {
        "n": len(a),
        "bias": round(float(np.median(a)), 3),
        "median": round(float(np.median(np.abs(a))), 3),
        "p95": round(float(np.percentile(np.abs(a), 95)), 3),
    }


def check_block(info: dict, cat: dict, vrts: dict, fill: Tiles, out: Path) -> dict:
    """One block's tiles against each survey's own grid and the 5 m fill: their
    errors, its completeness, its holes and its outlines."""
    from shapely.geometry import Point, shape
    from shapely.ops import unary_union

    x, y, zmax = info["x"], info["y"], info["zmax"]
    folder = out / block_name(info)
    heights = Tiles(folder / "heights.pmtiles")
    slopes = Tiles(folder / "slope.pmtiles")
    surveys = cat["surveys"]
    order = sorted(info["surveys"], key=functools.partial(survey_order, surveys))
    problems = []

    def ground(z, col, row, sloping):
        """Whether the 5 m has ground under a tile, or a slope if `sloping`: a
        pixel has one only with ground all round it. Past the 5 m (the sea) a
        tile is only LiDAR's, and `holes` answers for that."""
        k = 2 ** (z - sharpen.ZMIN)
        tile = fill.get(sharpen.ZMIN, col // k, row // k)
        if tile is None:
            return False
        n = dem.TILE // k
        part = tile[row % k * n :][:n, col % k * n :][:, :n]
        solid = np.isfinite(part)
        if sloping:
            solid = np.lib.stride_tricks.sliding_window_view(solid, (3, 3))
            return bool(solid.all((2, 3)).any())
        return bool(solid.any())

    missing = 0
    for archive in (heights, slopes):
        for z in range(sharpen.ZMIN, zmax + 1):
            n = 2 ** (z - BLOCK_ZOOM)
            missing += sum(
                archive.get(z, x * n + i, y * n + j) is None
                and ground(z, x * n + i, y * n + j, archive is slopes)
                for i in range(n)
                for j in range(n)
            )
    if missing:
        problems.append(f"{missing} tiles missing")

    size = 2 ** (zmax - BLOCK_ZOOM) * dem.TILE
    rng = np.random.default_rng(x * 100_000 + y)
    cols = x * size + rng.integers(1, size - 1, POINTS)
    rows = y * size + rng.integers(1, size - 1, POINTS)
    px = 2 * dem.HALF_WORLD_M / (2**zmax * dem.TILE)
    points = [
        (-dem.HALF_WORLD_M + (c + 0.5) * px, dem.HALF_WORLD_M - (r + 0.5) * px)
        for c, r in zip(cols.tolist(), rows.tolist())
    ]
    sources = {key: Source(vrts[key]) for key in order}
    seen = {key: sources[key].at(points) for key in order}
    with open(folder / "surveys.geojson") as f:
        polygons = {}
        for feature in json.load(f)["features"]:
            p = feature["properties"]
            polygons.setdefault((p["res"], p["captured"]), []).append(
                shape(feature["geometry"])
            )
    polygons = {k: unary_union(v) for k, v in polygons.items()}
    # Once: a boundary made at every point is most of the check's time.
    boundaries = {k: v.boundary for k, v in polygons.items()}
    to_lonlat = lonlat_transform(sharpen.mercator_wkt())
    lonlats = to_lonlat.TransformPoints(points)

    height_errors, gentle, slope_errors, edges, fill_errors = [], [], [], [], []
    wrong_outline = outline_checked = holes = 0
    for i, (col, row) in enumerate(zip(cols.tolist(), rows.tolist())):
        winner = None
        for key in order:
            got = seen[key][i]
            if got != "none":
                winner = key if got != "edge" else "edge"
                break
        value = heights.pixel(zmax, col, row)
        filled = fill.at(sharpen.ZMIN, *points[i]) if winner in (None, "edge") else None
        if winner in (None, "edge"):
            if not math.isnan(filled):
                holes += math.isnan(value)
                if winner is None and not math.isnan(value):
                    fill_errors.append(value - filled)
            continue
        want, want_slope = seen[winner][i]
        slope = slopes.pixel(zmax, col, row)
        if math.isnan(value) or math.isnan(slope):
            # A trimmed rim with no fill behind it (the coast) is no hole. A
            # slope needs ground all round, so it ends inside the heights.
            bare = math.isnan(value)
            reach = (
                0 if bare else 3 * 2 * dem.HALF_WORLD_M / (2**sharpen.ZMIN * dem.TILE)
            )
            mx, my = points[i]
            holes += sources[winner].deep(
                points[i], TRIM_CELLS + (1 if bare else 3)
            ) or not any(
                math.isnan(fill.at(sharpen.ZMIN, mx + dx, my + dy))
                for dx in (-reach, 0, reach)
                for dy in (-reach, 0, reach)
            )
            continue
        height_errors.append(value - want)
        if want_slope < 30:
            gentle.append(value - want)
        slope_errors.append(slope - want_slope)
        # Within 3 px of a source tile's edge.
        res = surveys[winner]["res"]
        nx, ny = sources[winner].to_native.TransformPoint(*points[i])[:2]
        # Tiles are 2 km, and 1 km from 2023.
        if min(nx % 1000, 1000 - nx % 1000, ny % 1000, 1000 - ny % 1000) < 3 * res:
            edges.append(value - want)
        here = Point(lonlats[i][:2])
        key = (res, surveys[winner]["captured"])
        polygon = polygons.get(key)
        if polygon is None or boundaries[key].distance(here) > 10 / 111_000:
            outline_checked += 1
            wrong_outline += polygon is None or not polygon.contains(here)

    figures = {
        "height": spread(height_errors),
        "height_gentle": spread(gentle),
        "slope": spread(slope_errors),
        "tile_edges": spread(edges),
        "fill": spread(fill_errors),
        "outlines": {"n": outline_checked, "wrong": int(wrong_outline)},
        "holes": int(holes),
    }
    g, s, f = figures["height_gentle"], figures["slope"], figures["fill"]
    if g and (
        g["median"] > LIMITS["height_median_m"]
        or g["p95"] > LIMITS["height_p95_m"]
        or abs(g["bias"]) > LIMITS["height_bias_m"]
    ):
        problems.append("heights")
    if s and (
        s["p95"] > LIMITS["slope_p95_deg"] or abs(s["bias"]) > LIMITS["slope_bias_deg"]
    ):
        problems.append("slope")
    if f and f["p95"] > LIMITS["fill_p95_m"]:
        problems.append("fill")
    if wrong_outline:
        problems.append("outlines")
    if holes:
        problems.append("holes")
    return figures | {"problems": problems}


def edge_steps(blocks: list, out: Path) -> dict:
    """Across each edge two built blocks of one zoom share: the step between
    the facing pixels against the p99 step between neighbours inside the rougher
    of the two (a cliff may start at an edge), and how
    many edges have ground on one side only at more than 1 % of samples (a
    coast may cross one here and there)."""
    at = {(b["x"], b["y"]): b for b in blocks}
    worst = 0.0
    edges = one_sided = 0
    for (x, y), a in at.items():
        for other, axis in (((x + 1, y), 1), ((x, y + 1), 0)):
            b = at.get(other)
            if not b or b["zmax"] != a["zmax"]:
                continue
            zmax = a["zmax"]
            size = 2 ** (zmax - BLOCK_ZOOM) * dem.TILE
            left = Tiles(out / block_name(a) / "heights.pmtiles")
            right = Tiles(out / block_name(b) / "heights.pmtiles")
            across, inside, lone = [], [], 0
            for t in range(0, size, 7):
                if axis:
                    row = y * size + t
                    edge = (x + 1) * size
                    v = [left.pixel(zmax, edge - k, row) for k in (3, 2, 1)]
                    w = [right.pixel(zmax, edge + k, row) for k in (0, 1, 2)]
                else:
                    col = x * size + t
                    edge = (y + 1) * size
                    v = [left.pixel(zmax, col, edge - k) for k in (3, 2, 1)]
                    w = [right.pixel(zmax, col, edge + k) for k in (0, 1, 2)]
                across.append(abs(w[0] - v[2]))
                # Not the facing pixels: a bad rim would raise its own limit.
                inside.append((abs(v[1] - v[0]), abs(w[2] - w[1])))
                lone += math.isnan(w[0]) != math.isnan(v[2])
            across, inside = np.array(across), np.array(inside)
            one_sided += lone > len(across) / 100
            across = across[np.isfinite(across)]
            sides = [side[np.isfinite(side)] for side in inside.T]
            if across.size and any(side.size for side in sides):
                limit = max(float(np.percentile(s, 99)) for s in sides if s.size)
                worst = max(worst, float(np.percentile(across, 99)) / max(limit, 0.1))
            edges += 1
    ratio = round(worst, 2)
    return {"edges": edges, "worst_p99_ratio": ratio, "one_sided": int(one_sided)}


def fit_offset(new: np.ndarray, old: np.ndarray, cell_m: float) -> Optional[tuple]:
    """(east, north, up) by which `new` sits off `old` (grids of one window,
    north first), by trimmed least squares on the slopes; None where the two
    share too little sloping ground to say."""
    gy, gx = np.gradient(old, cell_m)
    gn = -gy
    diff = new - old
    steep = np.hypot(gx, gn)
    usable = np.isfinite(diff) & np.isfinite(steep) & (steep < 1.5) & (steep > 0.1)
    ok = usable
    for _ in range(6):
        if ok.sum() < 5000:
            return None
        a = np.c_[-gx[ok], -gn[ok], np.ones(ok.sum())]
        solved, *_ = np.linalg.lstsq(a, diff[ok], rcond=None)
        rest = diff + gx * solved[0] + gn * solved[1] - solved[2]
        k = 2.5 * 1.4826 * np.nanmedian(np.abs(rest[ok]))
        ok = usable & (np.abs(rest) < k)
    return tuple(float(v) for v in solved)


# Of three, one bad fit moves a pair by a quarter of a metre.
PAIR_WINDOWS = 8


def survey_pairs(cat: dict, vrts: dict, box=None) -> list:
    """For each pair of surveys that cover common ground: the fitted offset and
    the height step between them, over up to PAIR_WINDOWS 2 km windows."""
    by_survey = {}
    for tile in cat["tiles"].values():
        if not box or meets(tile["bbox"], box):
            by_survey.setdefault(tile["survey"], []).append(tile["bbox"])
    order = sorted(by_survey, key=functools.partial(survey_order, cat["surveys"]))
    found = []
    for a, b in combinations(order, 2):
        shared = []
        for p in by_survey[a]:
            for q in by_survey[b]:
                w, s = max(p[0], q[0]), max(p[1], q[1])
                e, n = min(p[2], q[2]), min(p[3], q[3])
                if e - w > 0.008 and n - s > 0.008:
                    shared.append(((e - w) * (n - s), (w + e) / 2, (s + n) / 2))
        fits, steps = [], []
        for _, lon, lat in sorted(shared, reverse=True)[:12]:
            scale = math.cos(math.radians(lat))
            cx = math.radians(lon) * 6378137
            cy = math.asinh(math.tan(math.radians(lat))) * 6378137
            half = 1000 / scale
            bounds = (cx - half, cy - half, cx + half, cy + half)
            new = sharpen._warp(vrts[a], bounds, 1000, "bilinear")
            old = sharpen._warp(vrts[b], bounds, 1000, "bilinear")
            diff = (new - old)[np.isfinite(new - old)]
            if diff.size < 50_000:
                continue
            steps.append(float(np.median(diff)))
            fit = fit_offset(new.astype(np.float64), old.astype(np.float64), 2.0)
            if fit:
                fits.append(fit)
            if len(fits) >= PAIR_WINDOWS:
                break
        if not steps:
            continue
        row = {"a": a, "b": b, "step_m": round(float(np.median(steps)), 3)}
        if fits:
            e, n, u = np.median(np.array(fits), axis=0)
            row |= {"east": round(float(e), 2), "north": round(float(n), 2)}
            row |= {"up": round(float(u), 2), "windows": len(fits)}
        found.append(row)
    return found


def check_job(job: tuple) -> tuple:
    info, cat, vrts, heights, out = job
    figures = check_block(info, cat, vrts, Tiles(Path(heights)), Path(out))
    return block_name(info), figures


def check(cat: dict, heights: str, out: Path, box=None, jobs: int = 1) -> dict:
    vrts = build_vrts(cat, out)
    blocks = [
        b
        for b in built_blocks(out)
        if not box or meets(tile_box(BLOCK_ZOOM, b["x"], b["y"]), box)
    ]
    args = [(b, cat, vrts, heights, str(out)) for b in blocks]
    results = {}
    with ProcessPoolExecutor(jobs) if jobs > 1 else contextlib.nullcontext() as pool:
        done = pool.map(check_job, args) if pool else map(check_job, args)
        for n, (name, figures) in enumerate(done, 1):
            results[name] = figures
            print(f"[{n}/{len(blocks)}] {figures['problems']}", flush=True)
    pairs = survey_pairs(cat, vrts, box)
    edges = edge_steps(blocks, out)
    offset = [p for p in pairs if misplaced(p)]
    ok = (
        bool(blocks)
        and not any(r["problems"] for r in results.values())
        and not offset
        and edges["worst_p99_ratio"] <= LIMITS["edge_p99_ratio"]
        and not edges["one_sided"]
    )
    report = {
        "ok": ok,
        "limits": LIMITS,
        "edges": edges,
        "pairs": pairs,
        "offset_pairs": offset,
        "blocks": results,
    }
    (out / "check.json").write_text(json.dumps(report, indent=1))
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("catalogue")
    p.add_argument("zips", nargs="+")
    p.add_argument("--out", type=Path, required=True)
    for command in ("build", "surveys", "index", "check"):
        p = sub.add_parser(command)
        p.add_argument("--out", type=Path, required=True)
        if command in ("build", "check"):
            p.add_argument("--catalogue", type=Path, required=True)
            p.add_argument("--heights", required=True, help="the 5 m heights")
            p.add_argument("--box", type=parse_box, help="w,s,e,n: only these blocks")
        if command in ("build", "check"):
            p.add_argument("--jobs", type=int, default=4)
        if command == "build":
            p.add_argument("--slope", required=True, help="the 5 m slope")
        if command == "index":
            p.add_argument("--partial", action="store_true", help="leave unbuilt out")
    args = parser.parse_args()
    if args.command == "catalogue":
        found = catalogue(args.zips)
        with tempfile.TemporaryDirectory() as tmp:
            pairs = apply_datum(found, Path(tmp))
        with written_whole(args.out) as part:
            part.write_text(json.dumps(found))
        counts = {}
        for tile in found["tiles"].values():
            counts[tile["survey"]] = counts.get(tile["survey"], 0) + 1
        for key, s in sorted(found["surveys"].items()):
            print(f"{key}: {counts[key]} tiles, {s['start']} to {s.get('end')},")
            print(f"    {s['licence']}, {s.get('holder')}, {s.get('accuracy')}")
            if "offset" in s:
                print(f"    GDA94: moved {s['offset']} m")
        for p in pairs:
            print(json.dumps(p))
        print(f"{len(found['surveys'])} surveys, {len(found['tiles'])} tiles")
        return
    if args.command in ("surveys", "index"):
        if args.command == "surveys":
            print(build_surveys(args.out).name)
        else:
            index = build_index(args.out, partial=args.partial)
            print(f"{len(index['blocks'])} blocks indexed")
        return
    cat = json.loads(args.catalogue.read_text())
    if args.command == "build":
        failed = build(cat, args.heights, args.slope, args.out, args.jobs, box=args.box)
        sys.exit(1 if failed else 0)
    report = check(cat, args.heights, args.out, box=args.box, jobs=args.jobs)
    print(json.dumps({k: report[k] for k in ("ok", "edges", "offset_pairs")}))
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
