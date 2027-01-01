"""The gauge builder: what a reading is allowed to be, what fits the quota,
what a request may hold, and the files it writes.

shared/src/gauges.ts reads the two fixtures in shared/src/__fixtures__/ this
test writes; it fails when the builder stops writing them and gauges.test.ts
fails when the reader stops understanding them. After a deliberate format
change, regenerate them with REGENERATE_FIXTURE=1 (then `npm run format`) and
bump the format on both sides.

Pure Python: boto3 is faked, nothing touches the network.
"""

import gzip
import http.client
import json
import os
import re
import sys
import unittest
from datetime import datetime, timezone
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
import build_gauges as g  # noqa: E402

_HERE = os.path.dirname(__file__)
_FIXTURES = os.path.join(_HERE, "..", "..", "shared", "src", "__fixtures__")
_SHARED_TS = os.path.join(_HERE, "..", "..", "shared", "src", "gauges.ts")

NOW = datetime(2026, 10, 30, 12, 0, tzinfo=timezone.utc)
FIXTURE_GAUGES = [
    {
        "id": "900001",
        "name": "MADE UP R @ ONE",
        "lat": -33.418,
        "lon": 150.726,
        "hot": True,
        "hasFlow": True,
        "bomLevelTs": "1",
        "bomFlowTs": "2",
    },
    {
        "id": "900002",
        "name": "MADE UP CK @ TWO",
        "lat": -33.5,
        "lon": 150.3,
        "hot": False,
        "hasFlow": False,
        "bomLevelTs": "3",
        "bomFlowTs": None,
    },
    {
        "id": "900003",
        "name": "MADE UP R @ THREE",
        "lat": -34.0,
        "lon": 150.6,
        "hot": False,
        "hasFlow": False,
        "bomLevelTs": "4",
        "bomFlowTs": None,
    },
]


def record(site, stamp, variable, value, quality="125"):
    return {
        "siteId": site,
        "timeStamp": stamp,
        "variableName": variable,
        "value": value,
        "unitOfMeasure": "m",
        "qualityCode": quality,
        "dataType": "autoqc",
    }


FIXTURE_RECORDS = [
    record("900001", "30-Oct-2026 19:00", g.LEVEL_VARIABLE, 0.9),
    record("900001", "30-Oct-2026 19:00", g.FLOW_VARIABLE, 110.0),
    record("900001", "30-Oct-2026 20:00", g.LEVEL_VARIABLE, 0.95),
    # Flat-lined (a still river does): kept.
    record("900001", "30-Oct-2026 20:00", g.FLOW_VARIABLE, 120.5, "55"),
    # Data Unavailable arrives as 0.000: dropped, the flow beside it kept.
    record("900001", "30-Oct-2026 21:00", g.LEVEL_VARIABLE, 0.0, "255"),
    record("900001", "30-Oct-2026 21:00", g.FLOW_VARIABLE, 130.0),
    record("900002", "30-Oct-2026 20:00", g.LEVEL_VARIABLE, 0.4),
]
FIXTURE_DAYS = {
    "2026-10-01": [0.91, 120.5],
    "2026-10-03": [0.88, 99.0],
}


def fixture_latest():
    fresh = g.parse_records(FIXTURE_RECORDS)
    return g.build_latest(FIXTURE_GAUGES, None, fresh, NOW, True)


def fixture_history():
    return g.history_doc("900001", FIXTURE_DAYS)


def check_fixture(test, name, built):
    path = os.path.join(_FIXTURES, name)
    if os.environ.get("REGENERATE_FIXTURE"):
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(built, fh, indent=2)
            fh.write("\n")
    with open(path, encoding="utf-8") as fh:
        test.assertEqual(json.load(fh), built)


class TestFixture(unittest.TestCase):
    def test_builder_writes_the_shared_latest_fixture(self):
        # Mutation: rename or reorder a latest.json field → red here, and
        # gauges.test.ts would read a file the builder no longer writes.
        check_fixture(self, "gauges-latest.json", fixture_latest())

    def test_builder_writes_the_shared_history_fixture(self):
        # Mutation: rename a history field, or write one column short → red.
        check_fixture(self, "gauge-history.json", fixture_history())

    def test_prefix_matches_the_shared_constant(self):
        # Mutation: change FORMAT or S3_PREFIX on one side only → red.
        with open(_SHARED_TS, encoding="utf-8") as fh:
            ts = fh.read()
        self.assertIn("export const GAUGE_FORMAT = %d;" % g.FORMAT, ts)
        self.assertIn("`master/gauges/v${GAUGE_FORMAT}/`", ts)
        self.assertEqual(g.S3_PREFIX, "master/gauges/v%d/" % g.FORMAT)

    def test_the_feed_states_the_units_and_day_it_is_cut_in(self):
        # Mutation: change UNITS or DAY_OFFSET_MINUTES without the portal's
        # clock (`aest_epoch`) and the readers' defaults in gauges.ts → red.
        latest = fixture_latest()
        self.assertEqual(latest["units"], {"level": "m", "flow": "ML/d"})
        self.assertEqual(latest["dayOffsetMinutes"], 600)
        self.assertEqual(
            g.aest_epoch("30-Oct-2026 20:00"),
            int(datetime(2026, 10, 30, 10, 0, tzinfo=timezone.utc).timestamp()),
        )
        with open(_SHARED_TS, encoding="utf-8") as fh:
            ts = fh.read()
        self.assertIn(
            'GAUGE_UNITS_DEFAULT: GaugeUnits = { level: "m", flow: "ML/d" }', ts
        )
        self.assertIn("GAUGE_DAY_OFFSET_DEFAULT = %d;" % g.DAY_OFFSET_MINUTES, ts)


class TestReadings(unittest.TestCase):
    def test_a_q255_zero_never_becomes_a_reading(self):
        # Mutation: drop the quality 255 check → red; a dry-looking 0.000
        # would sit in the file for a river with no data.
        fresh = g.parse_records(FIXTURE_RECORDS)
        levels = [row[0] for row in fresh["900001"].values()]
        self.assertNotIn(0.0, levels)
        self.assertEqual(
            fresh["900001"][g.aest_epoch("30-Oct-2026 21:00")], [None, 130.0]
        )

    def test_a_spike_is_dropped(self):
        # Mutation: remove "59" from DROPPED_QUALITIES → red; a bad number
        # would replace the last good reading.
        spike = record("900001", "30-Oct-2026 19:00", g.LEVEL_VARIABLE, 9.9, "59")
        self.assertEqual(g.parse_records([spike]), {})

    def test_a_null_value_is_dropped(self):
        # Mutation: keep rows with value None → red.
        rec = record("900001", "30-Oct-2026 19:00", g.LEVEL_VARIABLE, None)
        self.assertEqual(g.parse_records([rec]), {})

    def test_level_and_flow_at_one_time_are_one_reading(self):
        # Mutation: key rows by (time, variable) → red.
        fresh = g.parse_records(FIXTURE_RECORDS)
        self.assertEqual(len(fresh["900001"]), 3)
        at = g.aest_epoch("30-Oct-2026 19:00")
        self.assertEqual(fresh["900001"][at], [0.9, 110.0])

    def test_a_flat_line_is_kept_and_other_variables_ignored(self):
        # Mutation: drop quality 55 as well as 255, or accept any variable → red.
        fresh = g.parse_records(
            FIXTURE_RECORDS + [record("900001", "30-Oct-2026 22:00", "Rainfall", 3)]
        )
        self.assertEqual(fresh["900001"][g.aest_epoch("30-Oct-2026 20:00")][1], 120.5)
        self.assertNotIn(g.aest_epoch("30-Oct-2026 22:00"), fresh["900001"])

    def test_the_portal_clock_is_aest(self):
        # Mutation: read the stamp as UTC → red (ten hours out).
        self.assertEqual(
            g.aest_epoch("01-Jan-2026 10:00"),
            int(datetime(2026, 1, 1, 0, 0, tzinfo=timezone.utc).timestamp()),
        )

    def test_merge_dedupes_by_time_and_prunes_past_seven_days(self):
        # Mutation: append without de-duping, or prune at 8 days → red.
        now = int(NOW.timestamp())
        old = [[now - 8 * 86400, 1.0, None], [now - 3600, 1.0, 5.0]]
        merged = g.merge_readings(old, {now - 3600: [2.0, None], now: [3.0, 6.0]}, now)
        self.assertEqual(merged, [[now - 3600, 2.0, 5.0], [now, 3.0, 6.0]])


class TestQuota(unittest.TestCase):
    def test_hot_and_cold_fit_the_daily_quota(self):
        # Mutation: raise MAX_HOT or MAX_GAUGES past the ceiling of 20 hot and
        # 300 gauges (26 calls a day), past what 29 calls cover, or run the job
        # more often than the schedule → red.
        self.assertLessEqual(g.calls_per_day(g.MAX_HOT, g.MAX_GAUGES), g.CALLS_PER_DAY)
        gauges = g.load_gauges()
        self.assertLessEqual(
            g.calls_per_day(sum(x["hot"] for x in gauges), len(gauges)), g.CALLS_PER_DAY
        )

    def test_the_registry_never_exceeds_the_limits(self):
        # Mutation: mark a 21st gauge hot, or list a 301st → red.
        gauges = g.load_gauges()
        self.assertLessEqual(sum(x["hot"] for x in gauges), g.MAX_HOT)
        self.assertLessEqual(len(gauges), g.MAX_GAUGES)
        self.assertEqual(len({x["id"] for x in gauges}), len(gauges))

    def test_the_schedule_runs_as_often_as_the_quota_assumes(self):
        # Mutation: change the schedule to hourly without RUNS_PER_DAY → red.
        tf = os.path.join(
            _HERE, "..", "..", "infra", "terraform", "envs", "prod", "ecs.tf"
        )
        with open(tf, encoding="utf-8") as fh:
            self.assertIn('"rate(%d hours)"' % (24 // g.RUNS_PER_DAY), fh.read())

    def test_the_hot_list_is_in_the_registry(self):
        # Mutation: name a hot id that is not listed → red.
        hot = {x["id"] for x in g.load_gauges() if x["hot"]}
        self.assertEqual(hot, set(g.HOT))

    def _registry(self, ids, listed, stations):
        """`registry(ids)` over a made-up list and made-up BoM answers."""
        asked = []

        def bom(**kw):
            want = set(kw["station_no"].split(","))
            asked.extend(want)
            return [s for s in stations if s["station_no"] in want]

        with (
            mock.patch.object(g, "HOT", {}),
            mock.patch.object(g, "load_gauges", lambda: listed),
            mock.patch.object(g, "bom_list", bom),
        ):
            return g.registry(ids), set(asked)

    STATION = {
        "station_no": "900009",
        "ts_id": "1",
        "to": "2999-01-01",
        "station_longname": "MADE UP RIVER",
        "station_latitude": "-33",
        "station_longitude": "150",
        "DATA_OWNER_NAME": "NSW - Water NSW",
    }

    def test_registry_adds_only_the_gauges_it_is_given(self):
        # Mutation: ask BoM for whole basins again, or return only what was
        # found → red: the hand-picked list would be lost.
        rows, asked = self._registry(["900009"], FIXTURE_GAUGES, [self.STATION])
        self.assertEqual(asked, {"900009"})
        self.assertEqual(
            {r["id"] for r in rows}, {x["id"] for x in FIXTURE_GAUGES} | {"900009"}
        )

    def test_registry_marks_every_gauge_by_the_hot_list(self):
        # Mutation: keep a listed gauge's own `hot` → red. HOT is empty here.
        rows, _ = self._registry(["900009"], FIXTURE_GAUGES, [self.STATION])
        self.assertTrue(any(x["hot"] for x in FIXTURE_GAUGES))
        self.assertFalse(any(r["hot"] for r in rows))

    def test_registry_refuses_a_gauge_bom_does_not_have(self):
        # Mutation: skip a gauge that is not found → red.
        with self.assertRaises(SystemExit):
            self._registry(["900009"], FIXTURE_GAUGES, [])


class TestRequests(unittest.TestCase):
    def test_urls_hold_only_gauge_ids_and_constants(self):
        # Mutation: add any other value (a place, a user, a coordinate) to a
        # query → red.
        urls = []

        def fake(url, headers=None, timeout=60):
            urls.append(url)
            if url.startswith(g.WATERNSW_URL):
                return {"latestRecords": [], "totalPages": 1}
            return []

        gauge = FIXTURE_GAUGES[0]
        with mock.patch.object(g, "http_get", fake):
            g.fetch_latest(["900001", "900002"], "KEY")
            g.fetch_daily(gauge, "2026-10-01", "2026-10-30")
        allowed = {
            "siteId": r"\d+(,\d+)*",
            "frequency": "Latest",
            "pageNumber": r"\d+",
            "variable": f"{g.LEVEL_VARIABLE},{g.FLOW_VARIABLE}",
            "service": "kisters",
            "type": "QueryServices",
            "format": "json",
            "datasource": "0",
            "request": "getTimeseriesValues",
            "ts_id": r"\d+(,\d+)*",
            "from": r"\d{4}-\d\d-\d\d",
            "to": r"\d{4}-\d\d-\d\d",
            "returnfields": "Timestamp,Value",
        }
        self.assertEqual(len(urls), 2)
        for url in urls:
            self.assertNotIn("KEY", url)
            for key, value in re.findall(r"[?&]([^=]+)=([^&]*)", url):
                self.assertIn(key, allowed)
                self.assertRegex(value, "^(%s)$" % allowed[key])

    def test_every_listed_id_is_a_station_number(self):
        # Mutation: list an id with a dot or letters → red.
        for gauge in g.load_gauges():
            self.assertRegex(gauge["id"], r"^\d+$")

    def test_a_later_page_is_read(self):
        # Mutation: stop after page one → red.
        pages = iter(
            [
                {"latestRecords": [], "totalPages": 2},
                {"latestRecords": [], "totalPages": 2},
            ]
        )
        with (
            mock.patch.object(g, "http_get", lambda *a, **k: next(pages)),
            mock.patch.object(g.time, "sleep"),
        ):
            g.fetch_latest(["900001"], "KEY")

    def test_bom_flow_is_converted_to_megalitres_a_day(self):
        series = [
            {
                "ts_id": "2",
                "data": [
                    ["2026-10-01T00:00:00.000+10:00", 1.0],
                    ["2026-10-02T00:00:00.000+10:00", None],
                ],
            }
        ]
        with mock.patch.object(g, "http_get", lambda *a, **k: series):
            days = g.fetch_daily(FIXTURE_GAUGES[0], "a", "b")
        self.assertEqual(days, {"2026-10-01": [None, 86.4]})


class FakeS3:
    def __init__(self):
        self.store = {}
        self.puts = []

    def list_objects_v2(self, Bucket, Prefix, MaxKeys):
        return {"KeyCount": int(Prefix in self.store)}

    def get_object(self, Bucket, Key):
        if Key not in self.store:
            raise PermissionError("AccessDenied")  # Mutation: skip the list → red
        body = self.store[Key]
        return {"Body": type("B", (), {"read": lambda _s: body})()}

    def put_object(self, Bucket, Key, Body, **kw):
        self.store[Key] = Body
        self.puts.append((Key, kw))

    def get_paginator(self, _name):
        s3 = self
        return type(
            "P",
            (),
            {
                "paginate": lambda _s, Bucket, Prefix: [
                    {"Contents": [{"Key": k} for k in s3.store if k.startswith(Prefix)]}
                ]
            },
        )()

    def doc(self, key):
        return json.loads(gzip.decompress(self.store[g.S3_PREFIX + key]))


class FrozenDatetime(datetime):
    """`run` reads the real clock; the fixtures are stamped at NOW."""

    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz)


def run_with(s3, gauges, fetch, bom=None, env=True, rain=None):
    fake_boto3 = mock.Mock()
    fake_boto3.client.return_value = s3
    patches = [
        mock.patch.dict(sys.modules, {"boto3": fake_boto3}),
        mock.patch.dict(os.environ, {g.KEY_ENV: "KEY"} if env else {}),
        mock.patch.object(g, "load_gauges", lambda: gauges),
        mock.patch.object(g, "fetch_latest", fetch),
        mock.patch.object(
            g, "fetch_daily", bom or (lambda *a: {"2026-10-01": [1.0, 2.0]})
        ),
        mock.patch.object(g, "publish_rain", rain or (lambda *a: None)),
        mock.patch.object(g.time, "sleep"),
        # Without it the fixtures' readings age past READINGS_DAYS a week after
        # NOW and are dropped.
        mock.patch.object(g, "datetime", FrozenDatetime),
    ]
    for p in patches:
        p.start()
    try:
        g.run("bucket")
    finally:
        mock.patch.stopall()


class TestRun(unittest.TestCase):
    def fresh(self, ids, key):
        return {i: {int(NOW.timestamp()): [1.0, None]} for i in ids}

    def test_a_first_run_writes_latest_and_history_for_every_gauge(self):
        s3 = FakeS3()
        run_with(s3, FIXTURE_GAUGES, self.fresh)
        latest = s3.doc("latest.json")
        self.assertEqual(
            [x["id"] for x in latest["gauges"]], ["900001", "900002", "900003"]
        )
        self.assertEqual(s3.doc("history/900003.json")["start"], "2026-10-01")
        keys = dict(s3.puts)
        self.assertEqual(
            keys[g.S3_PREFIX + "latest.json"]["CacheControl"], "public, max-age=300"
        )
        self.assertEqual(keys[g.S3_PREFIX + "latest.json"]["ContentEncoding"], "gzip")
        self.assertEqual(
            keys[g.S3_PREFIX + "history/900001.json"]["CacheControl"],
            "public, max-age=3600",
        )

    def test_a_failed_hot_fetch_exits_and_leaves_the_old_file(self):
        # Mutation: catch the hot error and publish anyway → red.
        s3 = FakeS3()
        s3.store[g.S3_PREFIX + "latest.json"] = g.encode(fixture_latest())

        def boom(ids, key):
            raise OSError("down")

        with self.assertRaises(OSError):
            run_with(s3, FIXTURE_GAUGES, boom)
        self.assertEqual(s3.puts, [])

    def test_no_hot_readings_is_a_failure(self):
        # Mutation: publish an empty hot result → red.
        with self.assertRaises(SystemExit):
            run_with(FakeS3(), FIXTURE_GAUGES, lambda ids, key: {})

    def run_failing_on(self, bad, s3):
        calls = []

        def fetch(ids, key):
            calls.append(ids)
            if bad in ids:
                raise OSError("down")
            return self.fresh(ids, key)

        with mock.patch.object(g, "SITES_PER_CALL", 1):
            with self.assertRaises(SystemExit):
                run_with(s3, FIXTURE_GAUGES, fetch)
        return calls

    def test_a_chunk_failing_midway_stops_the_sweep_and_exits_non_zero(self):
        # Mutation: carry on after a failed chunk → red (a third call, and
        # the quota spent on a sweep that is already broken); swallow the
        # failure so the run exits 0 → red (the alarm never fires); skip the
        # publish → red (the hot readings are lost).
        s3 = FakeS3()
        calls = self.run_failing_on("900002", s3)
        self.assertEqual(calls, [["900001"], ["900002"]])
        self.assertTrue(s3.doc("latest.json")["gauges"][0]["readings"])

    def test_a_sweep_with_one_chunk_through_is_stamped(self):
        # Mutation: never advance coldSweptAt after a partial sweep → red;
        # the next run would spend the sweep's calls again.
        s3 = FakeS3()
        self.run_failing_on("900003", s3)
        self.assertNotEqual(
            s3.doc("latest.json")["coldSweptAt"], "1970-01-01T00:00:00Z"
        )

    def test_a_sweep_with_no_chunk_through_is_not_stamped(self):
        # Mutation: advance coldSweptAt regardless → red; the cold gauges
        # would wait a day for a sweep that got nothing.
        s3 = FakeS3()
        s3.store[g.S3_PREFIX + "latest.json"] = g.encode(
            {**fixture_latest(), "coldSweptAt": "2026-10-01T00:00:00Z"}
        )
        self.run_failing_on("900002", s3)
        self.assertEqual(s3.doc("latest.json")["coldSweptAt"], "2026-10-01T00:00:00Z")
        # A first run that swept nothing is swept again by the next.
        first = FakeS3()
        self.run_failing_on("900002", first)
        # Mutation: drop the `if swept` guard around sweep_history → red; a
        # total failure would make about 280 BoM calls on every retry.
        self.assertFalse([k for k in first.store if "/history/" in k])
        self.assertTrue(g.needs_sweep(first.doc("latest.json"), NOW))

    def test_the_cold_sweep_runs_once_a_day(self):
        # Mutation: sweep on every run → red; 14 more calls each run.
        s3 = FakeS3()
        run_with(s3, FIXTURE_GAUGES, self.fresh)
        calls = []
        run_with(
            s3,
            FIXTURE_GAUGES,
            lambda ids, key: calls.append(ids) or self.fresh(ids, key),
        )
        self.assertEqual(calls, [["900001"]])

    def test_refuses_a_registry_far_smaller_than_the_published_one(self):
        # Mutation: drop the count check → red.
        s3 = FakeS3()
        run_with(s3, FIXTURE_GAUGES, self.fresh)
        s3.puts.clear()
        with self.assertRaises(SystemExit):
            run_with(s3, FIXTURE_GAUGES[:1], self.fresh)
        self.assertEqual(s3.puts, [])

    def test_a_bom_failure_for_one_gauge_is_not_fatal(self):
        # Mutation: let the BoM error escape → red; latest.json is already
        # written, but the other gauges' history would stop.
        def bom(gauge, start, end):
            if gauge["id"] == "900002":
                raise OSError("502")
            return {"2026-10-01": [1.0, None]}

        s3 = FakeS3()
        run_with(s3, FIXTURE_GAUGES, self.fresh, bom)
        self.assertIn(g.S3_PREFIX + "history/900003.json", s3.store)
        self.assertNotIn(g.S3_PREFIX + "history/900002.json", s3.store)

    def test_an_existing_history_gets_only_recent_days_merged(self):
        # Mutation: refetch the full series for a gauge that has a file → red.
        s3 = FakeS3()
        s3.store[g.S3_PREFIX + "history/900001.json"] = g.encode(fixture_history())
        starts = []

        def bom(gauge, start, end):
            starts.append((gauge["id"], start))
            return {"2026-10-03": [9.0, None]}

        run_with(s3, FIXTURE_GAUGES, self.fresh, bom)
        self.assertNotIn(("900001", g.BOM_FROM), starts)
        self.assertIn(("900002", g.BOM_FROM), starts)
        merged = s3.doc("history/900001.json")
        self.assertEqual(merged["level"], [0.91, None, 9.0])
        self.assertEqual(merged["flow"], [120.5, None, 99.0])

    def test_a_partly_null_recent_day_keeps_the_stored_value(self):
        # Mutation: replace the stored row with days.update → red; a day BoM
        # has only a level for would lose its stored flow.
        s3 = FakeS3()
        doc = g.history_doc("900001", {"2026-10-01": [1.0, 5.0]})
        s3.store[g.S3_PREFIX + "history/900001.json"] = g.encode(doc)
        run_with(s3, FIXTURE_GAUGES, self.fresh, lambda *a: {"2026-10-01": [2.0, None]})
        merged = s3.doc("history/900001.json")
        self.assertEqual((merged["level"], merged["flow"]), ([2.0], [5.0]))

    def test_a_missing_key_stops_before_any_request(self):
        with self.assertRaises(SystemExit):
            run_with(FakeS3(), FIXTURE_GAUGES, self.fresh, env=False)


FIXTURE_RAIN = [
    {
        "id": "900101",
        "name": "MADE UP TBRG",
        "lat": -33.7,
        "lon": 150.3,
        "ts": "11",
        "rawTs": "12",
    },
    {
        "id": "900102",
        "name": "Made Up Dam",
        "lat": -33.9,
        "lon": 150.1,
        "ts": "21",
        "rawTs": "22",
    },
]


def wdo_day(day, value, quality=140):
    """A WDO daily total, stamped at the end of its 9am-to-9am period."""
    return [f"{day}T09:00:00.000+10:00", value, quality]


# Tips reach 29 Oct 09:00:01 AEST: the total stamped 29 Oct is whole, the
# one stamped 30 Oct (summed from part of its day) is not.
RAIN_COMPLETE_TO = datetime.fromisoformat("2026-10-29T09:00:01.000+10:00")
FIXTURE_RAIN_DATA = [
    wdo_day("2026-10-21", 0.0),
    wdo_day("2026-10-22", 12.5, 10),
    wdo_day("2026-10-23", None),
    wdo_day("2026-10-24", 3.0, -1),
    wdo_day("2026-10-25", 5000.0),
    wdo_day("2026-10-26", 0.5),
    wdo_day("2026-10-27", 0.0),
    wdo_day("2026-10-28", 41.0),
    wdo_day("2026-10-29", 2.0),
    wdo_day("2026-10-30", 0.5),
]


def fixture_rain():
    days = {"11": g.rain_days(FIXTURE_RAIN_DATA, RAIN_COMPLETE_TO), "21": {}}
    return g.build_rain(FIXTURE_RAIN, days, NOW)


class TestRain(unittest.TestCase):
    def test_builder_writes_the_shared_rain_fixture(self):
        # Mutation: rename a rain.json field, or shift `start` a day → red,
        # and rainGauges.test.ts would read a file the builder no longer
        # writes.
        check_fixture(self, "rain.json", fixture_rain())

    def test_a_day_without_a_whole_total_is_null_never_dry(self):
        # Mutation: drop the null, missing-quality, coverage or range check
        # → red; a gauge with no data, or half a day of it, would read as a
        # dry day.
        days = g.rain_days(FIXTURE_RAIN_DATA, RAIN_COMPLETE_TO)
        self.assertEqual(
            days,
            {
                "2026-10-20": 0.0,
                "2026-10-21": 12.5,
                "2026-10-25": 0.5,
                "2026-10-26": 0.0,
                "2026-10-27": 41.0,
                "2026-10-28": 2.0,
            },
        )
        self.assertEqual(g.rain_days(FIXTURE_RAIN_DATA, None), {})

    def test_a_total_is_dated_by_the_morning_it_began(self):
        # Mutation: date a total by its end stamp → red; the storm of one
        # afternoon would be drawn on the next day.
        self.assertEqual(g.period_start("2026-11-04T09:00:00.000+10:00"), "2026-11-03")
        # Mutation: date by the stamp's own offset → red; the same moment
        # written in UTC would land a day early.
        self.assertEqual(g.period_start("2026-11-03T23:00:00.000Z"), "2026-11-03")

    def test_the_file_holds_the_days_before_today_in_aest(self):
        doc = fixture_rain()
        # NOW is 30 Oct 22:00 AEST: the newest period began 29 Oct.
        self.assertEqual(doc["start"], "2026-10-20")
        self.assertEqual(len(doc["gauges"][0]["mm"]), g.RAIN_DAYS)
        self.assertEqual(doc["gauges"][1]["mm"], [None] * g.RAIN_DAYS)

    def test_a_faulty_year_is_dropped_from_the_registry(self):
        # Mutation: drop either test in rain_fault → red; a running counter
        # (Stonequarry Creek's, 2026) or a gauge of daily spikes (Cobbong's)
        # would draw thousands of millimetres.
        dry_year = [0.0] * 300 + [5.0] * 60 + [120.0] * 2
        self.assertFalse(g.rain_fault(dry_year))
        self.assertTrue(g.rain_fault([float(3000 + i) for i in range(360)]))
        self.assertTrue(g.rain_fault([0.0] * 300 + [150.0] * 11))
        self.assertTrue(g.rain_fault([]))

    def test_the_registry_keeps_only_cleared_owners(self):
        # Mutation: drop the owner check in rain_registry, or add an owner to
        # RAIN_OWNERS without reading its terms into ADR 0050 → red.
        self.assertEqual(
            g.RAIN_OWNERS,
            {"NSW - Water NSW"},
            "a new owner's terms go in ADR 0050 first",
        )

        def station(no, owner):
            return {
                "station_no": no,
                "station_longname": f"MADE UP {no}",
                "ts_id": f"{no}1",
                "station_latitude": "-33.7",
                "station_longitude": "150.3",
                "to": "2026-10-29T09:00:00.000+10:00",
                "DATA_OWNER_NAME": owner,
            }

        daily = [
            station("900201", "NSW - Water NSW"),
            station("900202", ""),
            station("900203", "NSW - Snowy Hydro Limited"),
        ]
        raw = [
            {"station_no": n, "ts_id": f"{n}2"} for n in ("900201", "900202", "900203")
        ]
        lists = iter([daily, raw])
        dry_year = [["2026-01-01T09:00:00.000+10:00", 0.0, 140]] * 300

        def values(url, timeout=60):
            ids = re.search(r"ts_id=([\d,]+)", url).group(1).split(",")
            return [{"ts_id": i, "data": dry_year} for i in ids]

        with (
            mock.patch.object(g, "bom_list", lambda **kw: next(lists)),
            mock.patch.object(g, "http_get", values),
            mock.patch.object(g, "datetime", FrozenDatetime),
            mock.patch.object(g.time, "sleep"),
        ):
            kept = g.rain_registry()
        self.assertEqual([x["id"] for x in kept], ["900201"])

    def test_every_listed_rain_gauge_is_a_station_with_series(self):
        # Mutation: list an id with letters, a duplicate, or a series id that
        # is not a number → red; each lands in a WDO query.
        listed = g.load_rain_gauges()
        self.assertGreater(len(listed), 100)
        self.assertEqual(len({x["id"] for x in listed}), len(listed))
        for x in listed:
            self.assertRegex(x["id"], r"^\d+$")
            self.assertRegex(x["ts"], r"^\d+$")
            self.assertRegex(x["rawTs"], r"^\d+$")

    def test_rain_urls_hold_only_series_ids_and_constants(self):
        # Mutation: add any other value (a place, a user, a coordinate) to a
        # rain query → red.
        urls = []

        def fake(url, timeout=60):
            urls.append(url)
            if "getTimeseriesList" in url:
                return [
                    ["ts_id", "from", "to"],
                    ["12", "", "2026-10-29T09:00:01.000+10:00"],
                ]
            return [{"ts_id": "11", "data": FIXTURE_RAIN_DATA}]

        with (
            mock.patch.object(g, "http_get", fake),
            mock.patch.object(g, "load_rain_gauges", lambda: FIXTURE_RAIN),
            mock.patch.object(g.time, "sleep"),
        ):
            g.publish_rain(FakeS3(), "bucket", NOW)
        allowed = {
            "service": "kisters",
            "type": "QueryServices",
            "format": "json",
            "datasource": "0",
            "request": "getTimeseriesList|getTimeseriesValues",
            "ts_id": r"\d+(,\d+)*",
            "from": r"\d{4}-\d\d-\d\d",
            "to": r"\d{4}-\d\d-\d\d",
            "returnfields": r"ts_id,coverage|Timestamp,Value,Quality\+Code",
        }
        self.assertEqual(len(urls), 2)
        for url in urls:
            for key, value in re.findall(r"[?&]([^=]+)=([^&]*)", url):
                self.assertIn(key, allowed)
                self.assertRegex(value, "^(%s)$" % allowed[key])

    def test_publish_writes_rain_json_with_the_whole_days(self):
        s3 = FakeS3()

        def fake(url, timeout=60):
            if "getTimeseriesList" in url:
                return [
                    ["ts_id", "from", "to"],
                    ["12", "", "2026-10-29T09:00:01.000+10:00"],
                ]
            return [{"ts_id": "11", "data": FIXTURE_RAIN_DATA}]

        with (
            mock.patch.object(g, "http_get", fake),
            mock.patch.object(g, "load_rain_gauges", lambda: FIXTURE_RAIN),
            mock.patch.object(g.time, "sleep"),
        ):
            g.publish_rain(s3, "bucket", NOW)
        self.assertEqual(s3.doc("rain.json"), fixture_rain())
        self.assertEqual(
            dict(s3.puts)[g.S3_PREFIX + "rain.json"]["CacheControl"],
            "public, max-age=3600",
        )

    def test_a_rain_failure_still_publishes_latest_and_exits_non_zero(self):
        # Mutation: let the rain error escape before latest.json → red (the
        # river readings stop with it); swallow it → red (the alarm never
        # fires).
        def boom(*a):
            raise OSError("BoM down")

        s3 = FakeS3()
        with self.assertRaises(SystemExit):
            run_with(
                s3, FIXTURE_GAUGES, lambda i, k: TestRun.fresh(None, i, k), rain=boom
            )
        self.assertIn(g.S3_PREFIX + "latest.json", s3.store)

    def test_one_failed_bom_call_in_the_rain_step_is_retried(self):
        # Mutation: call BoM once, without bom_get's retry, in either
        # `rain_coverage` or `publish_rain`; or retry only OSError and
        # ValueError, not HTTPException → red (one blip fails the run and
        # pages).
        calls = []
        blipped = set()

        def flaky(url, timeout=60):
            calls.append(url)
            kind = "list" if "getTimeseriesList" in url else "values"
            if kind not in blipped:
                blipped.add(kind)
                raise (
                    OSError("BoM blip")
                    if kind == "list"
                    else http.client.IncompleteRead(b"")
                )
            if kind == "list":
                return [
                    ["ts_id", "from", "to"],
                    ["12", "", "2026-10-29T09:00:01.000+10:00"],
                ]
            return [{"ts_id": "11", "data": FIXTURE_RAIN_DATA}]

        s3 = FakeS3()
        with (
            mock.patch.object(g, "http_get", flaky),
            mock.patch.object(g, "load_rain_gauges", lambda: FIXTURE_RAIN),
            mock.patch.object(g.time, "sleep"),
        ):
            g.publish_rain(s3, "bucket", NOW)
        self.assertEqual(len(calls), 4)
        self.assertEqual(s3.doc("rain.json"), fixture_rain())

    def test_a_rain_call_failing_every_try_still_fails_the_run(self):
        # Mutation: swallow the last error after the tries, or stop retrying
        # early → red (a stale rain.json would go unnoticed, or the tries
        # would not all be spent).
        calls = []
        real_publish_rain = g.publish_rain

        def down(url, timeout=60):
            # The coverage call answers, so it is the values call that is
            # retried to the end.
            calls.append(url)
            if "getTimeseriesList" in url:
                return [
                    ["ts_id", "from", "to"],
                    ["12", "", "2026-10-29T09:00:01.000+10:00"],
                ]
            raise OSError("BoM down")

        s3 = FakeS3()
        with (
            mock.patch.object(g, "http_get", down),
            mock.patch.object(g, "load_rain_gauges", lambda: FIXTURE_RAIN),
            self.assertRaises(SystemExit),
        ):
            run_with(
                s3,
                FIXTURE_GAUGES,
                lambda i, k: TestRun.fresh(None, i, k),
                rain=real_publish_rain,
            )
        self.assertEqual(len(calls), 1 + g.BOM_TRIES)
        self.assertIn(g.S3_PREFIX + "latest.json", s3.store)
        self.assertNotIn(g.S3_PREFIX + "rain.json", s3.store)

    def test_rain_is_published_even_when_waternsw_fails(self):
        # Mutation: publish rain after the hot fetch → red.
        published = []

        def down(ids, key):
            raise OSError("WaterNSW down")

        with self.assertRaises(OSError):
            run_with(
                FakeS3(), FIXTURE_GAUGES, down, rain=lambda *a: published.append(1)
            )
        self.assertEqual(published, [1])


if __name__ == "__main__":
    unittest.main()
