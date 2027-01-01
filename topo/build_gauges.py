#!/usr/bin/env python3
"""
build_gauges.py
---------------
Publishes the river gauge files Logjam's map reads: the latest readings of
300 NSW gauges, and each gauge's daily history. Why they are public
files and where each number comes from: ADR 0044.

    python3 build_gauges.py run --bucket B   # what the 2-hourly ECS task runs
    python3 build_gauges.py registry [ID...] # add or refresh gauges in gauges.json
    python3 build_gauges.py rain-registry    # regenerate rain_gauges.json

`run` reads gauges.json (the committed list), asks WaterNSW's Water Data API
for the latest readings, and writes `latest.json` (`GaugeLatestFile` in
shared/src/gauges.ts). On the daily sweep it also extends each gauge's
`history/<id>.json` (`GaugeHistoryFile`) from the Bureau of Meteorology.
Every run also writes `rain.json` (`RainFile` in shared/src/rainGauges.ts):
the daily rain totals of the gauges in rain_gauges.json, from BoM (ADR 0050).

Sources and licences: readings, (c) State of New South Wales through
WaterNSW, which asks for that notice on every use; history from BoM's Water
Data Online, which lists WaterNSW as the owner under CC BY; rain likewise,
from WaterNSW's stations only. No request carries user input: a URL holds a
gauge or series id and constants.
"""

import argparse
import gzip
import http.client
import json
import math
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, Optional

FORMAT = 1
# GAUGE_PREFIX in shared/src/gauges.ts. Guard: tests/test_gauges.py.
S3_PREFIX = f"master/gauges/v{FORMAT}/"
ATTRIBUTION = (
    "© State of New South Wales through WaterNSW. "
    "History via the Bureau of Meteorology, © WaterNSW (CC BY)."
)
GAUGES_FILE = Path(__file__).with_name("gauges.json")

WATERNSW_URL = "https://api.waternsw.com.au/water/surface-water-data-api"
KEY_ENV = "WATERNSW_API_KEY"
KEY_HEADER = "Ocp-Apim-Subscription-Key"
LEVEL_VARIABLE = "StreamWaterLevel"  # metres
FLOW_VARIABLE = "FlowRate"  # ML/day
# Readings WaterNSW itself calls wrong: 255 Data Unavailable, which the portal
# sends as 0.000, and 59 Spike or data not replaced. Why these two: ADR 0044.
DROPPED_QUALITIES = {"59", "255"}
# The API takes up to 20 sites and 4 variables a call.
SITES_PER_CALL = 20
# The Basic tier: 29 calls per 24 h and 5 per minute.
CALLS_PER_DAY = 29
CALL_SPACING_S = 13
RUNS_PER_DAY = 12  # the schedule in infra/terraform/envs/prod/ecs.tf
MAX_HOT = 20  # one call a run
MAX_GAUGES = 300  # 20 hot and 14 sweep calls of 20: 26 a day, 3 spare
# Guard for all four: tests/test_gauges.py ("fits the quota").

READINGS_DAYS = 7
SWEEP_AFTER = timedelta(hours=23)
# A gauge list this much smaller than the published one is a broken
# registry, not a change; every client would lose gauges.
MIN_COUNT_RATIO = 0.8
AEST = timezone(timedelta(hours=10))  # the portal's clock, no daylight saving
# What `latest.json` says about its figures, so a reader prints and cuts days
# as this feed does (`GaugeFeedFormat` in shared/src/gauges.ts). NSW's feed:
# the levels above are metres and the flows megalitres a day.
UNITS = {"level": "m", "flow": "ML/d"}
DAY_OFFSET_MINUTES = int(AEST.utcoffset(None).total_seconds() // 60)

BOM_URL = "https://www.bom.gov.au/waterdata/services"
BOM_SERIES = "DMQaQc.Merged.DailyMean.24HR"
BOM_SPACING_S = 1
BOM_TIMEOUT_S = 180  # getStationList is slow; 40 s timed out for most basins
BOM_TRIES = 4
BOM_FROM = "1900-01-01"
BOM_RECENT_DAYS = 14
M3S_TO_MLD = 86.4

# Sites hot by choice, up to MAX_HOT: rivers canyoners, paddlers and walkers
# check before a trip. Kowmung stands in for the Kanangra canyons.
# `registry` fails if one is missing from the list.
HOT = {
    "212290": "Colo at Upper Colo",
    "212291": "Grose at Burralow",
    "212260": "Kowmung at Cedar Ford",
    "212016": "Kedumba at Crossing",
    "212280": "Nattai at Smallwoods",
    "212018": "Capertee at Glen Davis",
    "215220": "Kangaroo at Hampden Bridge",
    "212250": "Coxs at Kelpie Point",
    "212045": "Coxs at Island Hill",
    "212202": "Nepean at Wallacia",
    "2122522": "Jamison Creek at Wentworth Falls",
    "215207": "Shoalhaven at Fossickers Flat",
    "215208": "Shoalhaven at Hillview",
    "215014": "Bungonia Creek at Bungonia",
    "215004": "Corang at Hockeys",
    "204001": "Nymboida at Nymboida",
    "204004": "Mann at Jackadgery",
    "208001": "Barrington at Bobs Crossing",
    "208031": "Barrington at Relfs Road",
    "222026": "Snowy at Dalgety Weir",
}
# Water NSW's owner string in BoM's custom attributes.
OWNER = "Water NSW"
NSW_BOX = (-38.0, -27.0, 140.0, 154.0)  # BoM has stations with wrong coordinates
# Where WaterNSW's site table puts a gauge BoM places in Antarctica.
COORDS = {
    "212270": (-34.22632, 150.25412),  # Wollondilly at Jooriland
    "215240": (-35.00894, 149.93279),  # Nerrimunga Creek at Minshull Trig
}


def http_get(url: str, headers: Optional[dict] = None, timeout: int = 60):
    req = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)


def aest_epoch(stamp: str) -> int:
    """`01-Jan-2020 09:00` on the portal's AEST clock, as epoch seconds."""
    parsed = datetime.strptime(stamp, "%d-%b-%Y %H:%M")
    return int(parsed.replace(tzinfo=AEST).timestamp())


def load_gauges() -> List[dict]:
    return json.loads(GAUGES_FILE.read_text())


# ── latest readings ──────────────────────────────────────────────────────


def calls_per_day(hot: int, total: int) -> int:
    """WaterNSW calls in a day: every run fetches the hot gauges, and one
    run a day sweeps the rest."""
    chunks = lambda n: math.ceil(n / SITES_PER_CALL)  # noqa: E731
    return RUNS_PER_DAY * chunks(hot) + chunks(total - hot)


def parse_records(records: List[dict]) -> Dict[str, Dict[int, list]]:
    """{siteId: {epoch: [level, flow]}} from a Latest response's records.

    A reading with no value or a DROPPED_QUALITIES code is left out, so the
    gauge keeps its last good reading and shows that reading's age. A level
    and a flow at one time share one reading."""
    out: Dict[str, Dict[int, list]] = {}
    for rec in records:
        slot = {LEVEL_VARIABLE: 1, FLOW_VARIABLE: 2}.get(rec.get("variableName"))
        if slot is None or rec.get("value") is None:
            continue
        if str(rec.get("qualityCode")) in DROPPED_QUALITIES:
            continue
        row = out.setdefault(str(rec["siteId"]), {}).setdefault(
            aest_epoch(rec["timeStamp"]), [None, None]
        )
        row[slot - 1] = rec["value"]
    return out


def fetch_latest(ids: List[str], key: str) -> Dict[str, Dict[int, list]]:
    """Every page of Latest for up to SITES_PER_CALL sites."""
    out: Dict[str, Dict[int, list]] = {}
    page = 1
    while True:
        query = urllib.parse.urlencode(
            {
                "siteId": ",".join(ids),
                "frequency": "Latest",
                "variable": f"{LEVEL_VARIABLE},{FLOW_VARIABLE}",
                "pageNumber": page,
            },
            safe=",",
        )
        data = http_get(f"{WATERNSW_URL}?{query}", {KEY_HEADER: key})
        for site, times in parse_records(data.get("latestRecords") or []).items():
            out.setdefault(site, {}).update(times)
        if page >= int(data.get("totalPages") or 1):
            print(f"waternsw: {page} page(s) for {len(ids)} sites")
            return out
        page += 1
        time.sleep(CALL_SPACING_S)


def merge_readings(old: list, fresh: Dict[int, list], now: int) -> list:
    """Old `[epoch, level, flow]` rows plus fresh ones: one row per time, a
    fresh value replacing an old one, nothing past READINGS_DAYS kept."""
    rows = {r[0]: [r[1], r[2]] for r in old}
    for at, (level, flow) in fresh.items():
        row = rows.setdefault(at, [None, None])
        row[0] = level if level is not None else row[0]
        row[1] = flow if flow is not None else row[1]
    floor = now - READINGS_DAYS * 86400
    return [[at, *rows[at]] for at in sorted(rows) if at >= floor]


def build_latest(
    gauges: List[dict],
    old: Optional[dict],
    fresh: Dict[str, Dict[int, list]],
    now: datetime,
    swept: bool,
) -> dict:
    """`latest.json`: every listed gauge, with its merged readings."""
    before = {g["id"]: g["readings"] for g in (old or {}).get("gauges", [])}
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    # A first run that swept nothing stamps the epoch, so the next run sweeps.
    swept_at = (
        iso(now) if swept else old["coldSweptAt"] if old else "1970-01-01T00:00:00Z"
    )
    return {
        "version": FORMAT,
        "generatedAt": iso(now),
        "coldSweptAt": swept_at,
        "attribution": ATTRIBUTION,
        "units": UNITS,
        "dayOffsetMinutes": DAY_OFFSET_MINUTES,
        "gauges": [
            {
                "id": g["id"],
                "name": g["name"],
                "lat": g["lat"],
                "lon": g["lon"],
                "hot": g["hot"],
                "hasFlow": g["hasFlow"],
                "readings": merge_readings(
                    before.get(g["id"], []),
                    fresh.get(g["id"], {}),
                    int(now.timestamp()),
                ),
            }
            for g in gauges
        ],
    }


def needs_sweep(old: Optional[dict], now: datetime) -> bool:
    if old is None:
        return True
    swept = datetime.fromisoformat(old["coldSweptAt"].replace("Z", "+00:00"))
    return now - swept > SWEEP_AFTER


# ── history ──────────────────────────────────────────────────────────────


def bom_url(**params) -> str:
    return (
        BOM_URL
        + "?"
        + urllib.parse.urlencode(
            {
                "service": "kisters",
                "type": "QueryServices",
                "format": "json",
                "datasource": "0",
                **params,
            },
            safe=",*",
        )
    )


def bom_values_url(
    ts_ids: List[str], start: str, end: str, fields: str = "Timestamp,Value"
) -> str:
    return bom_url(
        request="getTimeseriesValues",
        ts_id=",".join(ts_ids),
        **{"from": start, "to": end},
        returnfields=fields,
    )


def fetch_daily(gauge: dict, start: str, end: str) -> Dict[str, list]:
    """{`YYYY-MM-DD`: [level m, flow ML/d]} from BoM's daily means."""
    ids = [t for t in (gauge["bomLevelTs"], gauge["bomFlowTs"]) if t]
    days: Dict[str, list] = {}
    for series in http_get(bom_values_url(ids, start, end), timeout=BOM_TIMEOUT_S):
        slot = 0 if str(series["ts_id"]) == gauge["bomLevelTs"] else 1
        for stamp, value in series["data"]:
            if value is None:
                continue
            row = days.setdefault(stamp[:10], [None, None])
            row[slot] = round(value, 3) if slot == 0 else round(value * M3S_TO_MLD, 2)
    return days


def history_doc(gauge_id: str, days: Dict[str, list]) -> dict:
    """`history/<id>.json`: one slot per day from the first to the last."""
    first = datetime.fromisoformat(min(days))
    n = (datetime.fromisoformat(max(days)) - first).days + 1
    slots = [
        days.get((first + timedelta(d)).strftime("%Y-%m-%d"), [None, None])
        for d in range(n)
    ]
    return {
        "version": FORMAT,
        "id": gauge_id,
        "start": first.strftime("%Y-%m-%d"),
        "level": [s[0] for s in slots],
        "flow": [s[1] for s in slots],
    }


def history_days(doc: dict) -> Dict[str, list]:
    first = datetime.fromisoformat(doc["start"])
    return {
        (first + timedelta(i)).strftime("%Y-%m-%d"): [lv, fl]
        for i, (lv, fl) in enumerate(zip(doc["level"], doc["flow"]))
    }


# ── rain ─────────────────────────────────────────────────────────────────

RAIN_GAUGES_FILE = Path(__file__).with_name("rain_gauges.json")
# 9am-to-9am totals, stamped at the period's end, and the tips they are summed
# from: a total is only whole once the tips reach its stamp.
RAIN_SERIES = "DMQaQc.Merged.DailyTotal.09HR"
RAIN_RAW_SERIES = "DMQaQc.Merged.AsStored.1"
RAIN_ATTRIBUTION = (
    "Rain gauges: © State of New South Wales through WaterNSW, "
    "via the Bureau of Meteorology."
)
# Only owners whose terms allow republishing; the rest and why: ADR 0050.
RAIN_OWNERS = {"NSW - Water NSW"}
# Enough for the client's seven days, from a file a few days old.
RAIN_DAYS = 10
RAIN_SERIES_PER_CALL = 20
RAIN_COVERAGE_PER_CALL = 50
# Above any day NSW has recorded: a figure past it is a fault, never rain.
RAIN_MAX_DAY_MM = 400
# WDO's marker for a missing value.
RAIN_MISSING_QUALITY = -1
# `rain-registry` drops a series whose year looks like a fault: a running
# counter (a median above zero; most days are dry) or a run of impossible days.
RAIN_FAULT_MEDIAN_MM = 1
RAIN_FAULT_BIG_MM = 100
RAIN_FAULT_BIG_DAYS = 10


def load_rain_gauges() -> List[dict]:
    return json.loads(RAIN_GAUGES_FILE.read_text())


def period_start(stamp: str) -> str:
    """The `YYYY-MM-DD` a 9am-to-9am total began on, from its end stamp, on
    the AEST clock whatever offset the stamp is written in."""
    end = datetime.fromisoformat(stamp).astimezone(AEST).date()
    return (end - timedelta(1)).isoformat()


def rain_coverage(raw_ts: List[str]) -> Dict[str, datetime]:
    """{raw ts_id: the last tip WDO holds}."""
    out: Dict[str, datetime] = {}
    for i in range(0, len(raw_ts), RAIN_COVERAGE_PER_CALL):
        rows = bom_get(
            bom_url(
                request="getTimeseriesList",
                ts_id=",".join(raw_ts[i : i + RAIN_COVERAGE_PER_CALL]),
                returnfields="ts_id,coverage",
            )
        )
        for r in rows[1:]:
            row = dict(zip(rows[0], r))
            if row["to"]:
                out[row["ts_id"]] = datetime.fromisoformat(row["to"])
    return out


def rain_days(data: List[list], complete_to: Optional[datetime]) -> Dict[str, float]:
    """{period start: mm} of the whole, valid totals in a series' rows.

    A total WDO marks missing, one past the last tip it holds (the newest day
    is often summed from part of it), or one no rain could reach is left
    out: a missing day must never read as a dry one."""
    days: Dict[str, float] = {}
    for stamp, value, quality in data:
        if value is None or quality == RAIN_MISSING_QUALITY:
            continue
        if complete_to is None or datetime.fromisoformat(stamp) > complete_to:
            continue
        if not 0 <= value <= RAIN_MAX_DAY_MM:
            continue
        days[period_start(stamp)] = round(value, 1)
    return days


def build_rain(
    stations: List[dict], days: Dict[str, Dict[str, float]], now: datetime
) -> dict:
    """`rain.json`: each station's totals for the RAIN_DAYS periods that
    began before today, oldest first, null where there is none."""
    today = now.astimezone(AEST).date()
    first = today - timedelta(RAIN_DAYS)
    dates = [(first + timedelta(i)).isoformat() for i in range(RAIN_DAYS)]
    return {
        "version": FORMAT,
        "generatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "attribution": RAIN_ATTRIBUTION,
        "start": dates[0],
        "gauges": [
            {
                "id": st["id"],
                "name": st["name"],
                "lat": st["lat"],
                "lon": st["lon"],
                "mm": [days.get(st["ts"], {}).get(d) for d in dates],
            }
            for st in stations
        ],
    }


def publish_rain(s3, bucket: str, now: datetime) -> None:
    """Fetches every listed station's last RAIN_DAYS totals and publishes
    them. A request that fails every try fails the step and leaves the old file: its
    days are dated, so a client only falls back to the model for more of
    them."""
    stations = load_rain_gauges()
    coverage = rain_coverage([st["rawTs"] for st in stations])
    today = now.astimezone(AEST).date()
    start = (today - timedelta(RAIN_DAYS - 1)).isoformat()
    end = (today + timedelta(1)).isoformat()
    raw_of = {st["ts"]: st["rawTs"] for st in stations}
    days: Dict[str, Dict[str, float]] = {}
    ids = list(raw_of)
    for i in range(0, len(ids), RAIN_SERIES_PER_CALL):
        url = bom_values_url(
            ids[i : i + RAIN_SERIES_PER_CALL],
            start,
            end,
            "Timestamp,Value,Quality Code",
        )
        for series in bom_get(url):
            ts = str(series["ts_id"])
            days[ts] = rain_days(series["data"], coverage.get(raw_of[ts]))
    put_json(s3, bucket, "rain.json", build_rain(stations, days, now), 3600)
    print(f"published rain.json: {len(stations)} stations")


def rain_fault(values: List[float]) -> bool:
    if not values:
        return True
    big = sum(v > RAIN_FAULT_BIG_MM for v in values)
    return statistics.median(values) > RAIN_FAULT_MEDIAN_MM or big > RAIN_FAULT_BIG_DAYS


def rain_registry() -> List[dict]:
    """WaterNSW's NSW rain stations with a live daily total and the tips
    behind it, less any whose last year looks like a fault."""
    since = (datetime.now(AEST) - timedelta(10)).strftime("%Y-%m-%d")
    daily = bom_list(
        request="getTimeseriesList",
        parametertype_name="Rainfall",
        ts_name=RAIN_SERIES,
        returnfields="station_no,station_longname,ts_id,coverage,"
        "station_latitude,station_longitude,ca_sta",
    )
    raw = {
        r["station_no"]: r["ts_id"]
        for r in bom_list(
            request="getTimeseriesList",
            parametertype_name="Rainfall",
            ts_name=RAIN_RAW_SERIES,
            returnfields="station_no,ts_id",
        )
    }
    out: List[dict] = []
    for r in daily:
        lat = float(r["station_latitude"] or 0)
        lon = float(r["station_longitude"] or 0)
        inside = NSW_BOX[0] < lat < NSW_BOX[1] and NSW_BOX[2] < lon < NSW_BOX[3]
        no = r["station_no"]
        if (
            r.get("DATA_OWNER_NAME") in RAIN_OWNERS
            and inside
            and no.isdigit()
            and no in raw
            and r["to"][:10] >= since
        ):
            out.append(
                {
                    "id": no,
                    "name": r["station_longname"],
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                    "ts": r["ts_id"],
                    "rawTs": raw[no],
                }
            )
    out = sorted({st["id"]: st for st in out}.values(), key=lambda st: st["id"])
    year_ago = (datetime.now(AEST) - timedelta(365)).strftime("%Y-%m-%d")
    today = datetime.now(AEST).strftime("%Y-%m-%d")
    kept: List[dict] = []
    for i in range(0, len(out), 5):  # a year of five series stays small
        chunk = {st["ts"]: st for st in out[i : i + 5]}
        time.sleep(BOM_SPACING_S)
        url = bom_values_url(
            list(chunk), year_ago, today, "Timestamp,Value,Quality Code"
        )
        for series in http_get(url, timeout=BOM_TIMEOUT_S):
            st = chunk[str(series["ts_id"])]
            values = [
                v
                for _, v, q in series["data"]
                if v is not None and q != RAIN_MISSING_QUALITY
            ]
            if rain_fault(values):
                print(f"dropped {st['id']} {st['name']}: its year looks faulty")
            else:
                kept.append(st)
    return sorted(kept, key=lambda st: st["id"])


# ── S3 ───────────────────────────────────────────────────────────────────


def encode(doc: dict) -> bytes:
    raw = json.dumps(doc, separators=(",", ":")).encode()
    return gzip.compress(raw, compresslevel=9, mtime=0)


def read_json(s3, bucket: str, key: str) -> Optional[dict]:
    """The object, or None when absent. Listed first: S3 answers a GetObject
    for a missing key with AccessDenied unless the caller may list the whole
    bucket, and the task role may list only master/gauges/."""
    listed = s3.list_objects_v2(Bucket=bucket, Prefix=key, MaxKeys=1)
    if listed.get("KeyCount", 0) == 0:
        return None
    return json.loads(
        gzip.decompress(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
    )


def put_json(s3, bucket: str, key: str, doc: dict, max_age: int) -> None:
    # Content-Encoding lets browsers and OkHttp gunzip it natively.
    s3.put_object(
        Bucket=bucket,
        Key=S3_PREFIX + key,
        Body=encode(doc),
        ContentType="application/json",
        ContentEncoding="gzip",
        CacheControl=f"public, max-age={max_age}",
    )


def history_ids(s3, bucket: str) -> set:
    """Gauges that already have a history file."""
    ids = set()
    for page in s3.get_paginator("list_objects_v2").paginate(
        Bucket=bucket, Prefix=S3_PREFIX + "history/"
    ):
        for obj in page.get("Contents", []):
            ids.add(obj["Key"].rsplit("/", 1)[1].removesuffix(".json"))
    return ids


def sweep_history(s3, bucket: str, gauges: List[dict], today: datetime) -> None:
    """A gauge without a history file gets its full series, the rest their
    last BOM_RECENT_DAYS merged in. One gauge failing is left for tomorrow."""
    have = history_ids(s3, bucket)
    end = today.strftime("%Y-%m-%d")
    recent = (today - timedelta(BOM_RECENT_DAYS)).strftime("%Y-%m-%d")
    for g in gauges:
        time.sleep(BOM_SPACING_S)
        try:
            if g["id"] in have:
                key = f"history/{g['id']}.json"
                days = history_days(read_json(s3, bucket, S3_PREFIX + key))
                for day, new in fetch_daily(g, recent, end).items():
                    # Per slot: BoM may have one variable for a recent day.
                    old = days.get(day, [None, None])
                    days[day] = [n if n is not None else o for n, o in zip(new, old)]
            else:
                days = fetch_daily(g, BOM_FROM, end)
            if days:
                put_json(
                    s3,
                    bucket,
                    f"history/{g['id']}.json",
                    history_doc(g["id"], days),
                    3600,
                )
        except Exception as err:  # noqa: BLE001
            print(f"history for {g['id']} left for tomorrow: {err}")


# ── run ──────────────────────────────────────────────────────────────────


def run(bucket: str) -> None:
    import boto3

    key = os.environ.get(KEY_ENV)
    if not key:
        raise SystemExit(f"{KEY_ENV} is not set")
    gauges = load_gauges()
    s3 = boto3.client("s3")
    now = datetime.now(timezone.utc)
    # First and apart: BoM's rain spends none of WaterNSW's quota, and a
    # failure on either side leaves the other's file published.
    rain_failed = False
    try:
        publish_rain(s3, bucket, now)
    except Exception as err:  # noqa: BLE001
        print(f"rain left for the next run: {err}")
        rain_failed = True
    old = read_json(s3, bucket, S3_PREFIX + "latest.json")
    if old is not None and len(gauges) < len(old["gauges"]) * MIN_COUNT_RATIO:
        raise SystemExit(
            f"refusing to publish {len(gauges)} gauges over {len(old['gauges'])}: "
            "check gauges.json"
        )
    sweep = needs_sweep(old, now)
    hot = [g["id"] for g in gauges if g["hot"]]
    # A failed hot fetch exits non-zero with the old file in place; clients
    # show its age and the failed-run alarm fires.
    fresh = fetch_latest(hot, key)
    if not fresh:
        raise SystemExit("WaterNSW returned no usable hot readings")
    chunks_done, cold_failed = 0, False
    if sweep:
        rest = [g["id"] for g in gauges if not g["hot"]]
        for i in range(0, len(rest), SITES_PER_CALL):
            time.sleep(CALL_SPACING_S)
            try:
                for site, times in fetch_latest(
                    rest[i : i + SITES_PER_CALL], key
                ).items():
                    fresh.setdefault(site, {}).update(times)
                chunks_done += 1
            except Exception as err:  # noqa: BLE001
                # Stop: more calls would spend the day's quota, and the hot
                # gauges' runs with it.
                print(f"cold chunk {i // SITES_PER_CALL} failed, sweep stopped: {err}")
                cold_failed = True
                break
    # A sweep that got no chunk through is not stamped, so the next run tries
    # again; one that got some through waits for tomorrow for the rest.
    swept = sweep and (chunks_done > 0 or not cold_failed)
    put_json(
        s3, bucket, "latest.json", build_latest(gauges, old, fresh, now, swept), 300
    )
    print(f"published latest.json: {len(gauges)} gauges, sweep={sweep}")
    if swept:
        sweep_history(s3, bucket, gauges, now.astimezone(AEST))
    if cold_failed:
        # After publishing, so the failed-run alarm fires with the hot
        # readings already out.
        raise SystemExit("the cold sweep failed part way")
    if rain_failed:
        raise SystemExit("the rain step failed")


# ── registry ─────────────────────────────────────────────────────────────


def bom_get(url: str):
    """BoM's answer to `url`, retried with a growing pause; the last error
    is raised once every try has failed."""
    for attempt in range(BOM_TRIES):
        time.sleep(BOM_SPACING_S * (attempt + 1))
        try:
            return http_get(url, timeout=BOM_TIMEOUT_S)
        except (OSError, http.client.HTTPException, ValueError) as err:
            print(f"BoM try {attempt + 1} failed: {err}", flush=True)
            last = err
    raise last


def bom_list(**params) -> list:
    # `registry` is a run-once tool, so it retries; a list it cannot finish
    # fails the command rather than writing a short one.
    try:
        rows = bom_get(bom_url(**params))
    except (OSError, http.client.HTTPException, ValueError):
        raise SystemExit("BoM did not answer: not writing a short registry")
    if isinstance(rows, dict):  # BoM's error body
        raise SystemExit(f"BoM refused: {rows.get('message')}")
    return [dict(zip(rows[0], r)) for r in rows[1:]]


def live_series(ids: List[str], parameter: str, since: str) -> Dict[str, str]:
    """{station_no: ts_id} of the daily-mean series reaching `since`."""
    rows = bom_list(
        request="getTimeseriesList",
        station_no=",".join(ids),
        ts_name=BOM_SERIES,
        parametertype_name=parameter,
        returnfields="station_no,ts_id,coverage",
    )
    return {r["station_no"]: r["ts_id"] for r in rows if r["to"][:10] >= since}


def registry(ids: List[str]) -> List[dict]:
    """The committed list with `ids` added or refreshed from BoM, or every
    gauge on it refreshed when none are named. The list is chosen by hand
    (ADR 0044), so a gauge joins only by being named here."""
    since = (datetime.now(AEST) - timedelta(10)).strftime("%Y-%m-%d")
    listed = {g["id"]: g for g in load_gauges()}
    wanted = list(ids or listed)
    found: Dict[str, dict] = {}
    for i in range(0, len(wanted), 10):  # a long reply is cut at 16 KB
        chunk = wanted[i : i + 10]
        level = live_series(chunk, "Water Course Level", since)
        if not level:
            continue
        flow = live_series(chunk, "Water Course Discharge", "")
        for st in bom_list(
            request="getStationList",
            station_no=",".join(sorted(level)),
            returnfields="station_no,station_longname,station_latitude,station_longitude,custom_attributes",
        ):
            no = st["station_no"]
            lat, lon = COORDS.get(no) or (
                float(st["station_latitude"] or 0),
                float(st["station_longitude"] or 0),
            )
            inside = NSW_BOX[0] < lat < NSW_BOX[1] and NSW_BOX[2] < lon < NSW_BOX[3]
            if OWNER not in st["DATA_OWNER_NAME"] or not inside:
                continue
            found[no] = {
                "id": no,
                "name": st["station_longname"],
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "hot": no in HOT,
                "hasFlow": no in flow,
                "bomLevelTs": level[no],
                "bomFlowTs": flow.get(no),
            }
        print(f"{len(found)} of {len(wanted)} gauges found", flush=True)
    gone = [no for no in wanted if no not in found]
    if gone:
        raise SystemExit(f"no live WaterNSW level series at BoM for: {gone}")
    # HOT decides every row, not only the ones fetched now.
    out = {no: {**g, "hot": no in HOT} for no, g in {**listed, **found}.items()}
    if len(out) > MAX_GAUGES:
        raise SystemExit(f"{len(out)} gauges is over the limit of {MAX_GAUGES}")
    missing = set(HOT) - set(out)
    if missing:
        raise SystemExit(f"hot gauges not in the registry: {sorted(missing)}")
    return sorted(out.values(), key=lambda g: (not g["hot"], g["id"]))


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run", help="fetch readings and publish to S3")
    r.add_argument("--bucket", default=os.environ.get("S3_BUCKET_TOPO"))
    reg = sub.add_parser("registry", help="add or refresh gauges in gauges.json")
    reg.add_argument("ids", nargs="*", metavar="ID")
    sub.add_parser("rain-registry", help="regenerate rain_gauges.json from BoM")
    args = parser.parse_args(argv)
    if args.command == "run":
        if not args.bucket:
            parser.error("run needs --bucket or S3_BUCKET_TOPO")
        run(args.bucket)
        return 0
    target, rows = (
        (GAUGES_FILE, registry(args.ids))
        if args.command == "registry"
        else (RAIN_GAUGES_FILE, rain_registry())
    )
    target.write_text(
        "[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n]\n"
    )
    print(f"wrote {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
