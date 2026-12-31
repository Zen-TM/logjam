"""Unit tests for scripts/sim-regions/build.py: the parts that decide what is
retried and what counts as a finished file. The builds themselves run on a host
with docker and the network (scripts/sim-regions/README.md).
"""

import http.client
import http.server
import importlib.util
import socket
import ssl
import threading
import subprocess
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/sim-regions/build.py"
spec = importlib.util.spec_from_file_location("sim_regions_build", SCRIPT)
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("https://example.test/x", code, "no", {}, None)


def failed(stderr: str) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(1, ["pmtiles"], stderr=stderr)


class TestContoursCommand(unittest.TestCase):
    # Mutation: leave `--region` off the command: simulated Utah's contours are
    # cut in metres (the default), and its clients label every line in feet.
    # Or leave out `SIM_REGIONS=1`: the builder refuses the region it is asked for.
    def test_the_lines_are_cut_to_the_regions_own_spec(self):
        command = build.contours_command(
            "simutah", Path("h.pmtiles"), Path("blocks"), Path("o.pmtiles")
        )
        self.assertEqual(command[:2], ["env", "SIM_REGIONS=1"])
        self.assertEqual(command[command.index("--region") + 1], "simutah")
        self.assertIn("contours-archive", command)
        self.assertEqual(command[command.index("contours-archive") + 2], "blocks")

    # Mutation: keep the blocks under `{rid}-contours` again: a rebuild after a
    # region's spec changed finds the old spec's finished blocks, keeps them, and
    # writes a foot archive of metre lines.
    def test_the_blocks_are_kept_under_the_archives_own_name(self):
        from unittest import mock

        cfg = {
            "contours": {"path": "master/contours/simutah-40ft.pmtiles"},
            "heights": {"path": "master/dem/simutah.pmtiles"},
        }
        commands = []
        with (
            mock.patch.object(build, "written", lambda out, make: make(Path("t"))),
            mock.patch.object(build, "run", lambda *c: commands.append(list(c))),
            mock.patch.object(build, "need", lambda path: path),
        ):
            build.contours("simutah", cfg, Path("/out"), Path("/out/work"))
        (command,) = commands
        self.assertEqual(
            command[command.index("contours-archive") + 2],
            "/out/work/simutah-40ft-blocks",
        )


class TestHeightsParts(unittest.TestCase):
    """A box's heights are kept under work/ and reused by a rerun."""

    def rebuild(self, work, boxes):
        cfg = {"heights": {"zmax": 13, "zmin": 8, "credit": "c", "name": "n"}}
        cfg["boxes"] = boxes
        cfg["heights"]["path"] = "master/dem/simworld-heights.pmtiles"
        built, merges = [], []
        with (
            mock.patch.object(build, "run", lambda *c, **_: built.append(c)),
            mock.patch.object(build, "written", lambda t, make: (make(t), t.touch())),
            mock.patch.object(build, "merged", lambda parts, o: merges.append(parts)),
            mock.patch.object(build, "fill", lambda *a: None),
        ):
            build.heights("world", cfg, work.parent, work)
        return built, merges[0]

    # Mutation: name a part by its index in the box list again, as
    # `f"{rid}-heights-{n}.pmtiles"` in `heights`: a box inserted ahead of the
    # others finds the box that stood there before, builds nothing for itself,
    # and `pmtiles merge` meets overlapping tiles.
    def test_a_box_inserted_ahead_of_the_others_does_not_reuse_their_parts(self):
        old = [[0, 0, 1, 1], [5, 5, 6, 6]]
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "work"
            work.mkdir()
            _, first = self.rebuild(work, old)
            built, second = self.rebuild(work, [[2, 2, 3, 3], *old])
            self.assertEqual(len(built), 1, "only the new box is built")
            self.assertIn("--bbox=2,2,3,3", built[0])
            self.assertEqual(second[1:], first)
            self.assertEqual(len(set(second)), 3)


def made(target: Path, make) -> None:
    """`written`, with the builder's own output standing in as an empty file."""
    make(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.touch()


class TestMargin(unittest.TestCase):
    """A region with a margin has its slope and contours cut from its heights as
    built, and the filled heights written at the final path."""

    CFG = {
        "heights": {"path": "master/dem/simnz-heights.pmtiles"},
        "slope": {"path": "master/dem/simnz-slope.pmtiles"},
        "contours": {"path": "master/contours/simnz-10m.pmtiles"},
        "margin": {"world": "https://tiles.test/{z}/{x}/{y}.png"},
        "boxes": [[0, 0, 1, 1]],
    }

    def commands(self, step, cfg=None):
        commands = []

        def run(*command, **_):
            commands.append(list(command))
            # margin_fill writes each archive it is given under its own name.
            if any(a.endswith("margin_fill.py") for a in command):
                filled = Path(command[command.index("--out") + 1])
                filled.mkdir(parents=True, exist_ok=True)
                for flag in ("--heights", "--contours"):
                    if flag in command:
                        source = command[command.index(flag) + 1]
                        (filled / Path(source).name).touch()

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / "work" / "simnz-raw").mkdir(parents=True)
            for name in ("simnz-heights.pmtiles", "simnz-slope.pmtiles"):
                (out / "work" / "simnz-raw" / name).touch()
            (out / "master/dem").mkdir(parents=True)
            # A region with no margin is cut from its archive itself.
            (out / "master/dem/simnz-heights.pmtiles").touch()
            with (
                mock.patch.object(build, "run", run),
                mock.patch.object(build, "written", made),
                mock.patch.object(build, "merged", lambda parts, o: None),
            ):
                getattr(build, step)("simnz", cfg or self.CFG, out, out / "work")
            return commands, out

    # Mutation: read the heights at their final path in `slope` (drop `as_built`
    # there), and the slope is cut from the filled archive, where the world's
    # surface meets the region's in a false cliff.
    def test_the_slope_is_cut_from_the_archive_as_built(self):
        commands, out = self.commands("slope")
        cut = next(c for c in commands if "slope" in c and "build_nsw_dem.py" in c[1])
        self.assertEqual(
            cut[cut.index("slope") + 1],
            str(out / "work/simnz-raw/simnz-heights.pmtiles"),
        )

    # Mutation: read the heights at their final path in `contours`, and lines
    # are drawn over ground the region has no data for.
    def test_the_contours_are_cut_from_the_archive_as_built(self):
        commands, out = self.commands("contours")
        cut, _ = commands
        self.assertEqual(
            cut[cut.index("contours-archive") + 1],
            str(out / "work/simnz-raw/simnz-heights.pmtiles"),
        )

    # Mutation: leave "contours" out of the kinds `contours` fills, or give
    # margin_fill.py the archives at their final paths.
    def test_the_contours_get_their_strip_from_the_archives_as_built(self):
        commands, out = self.commands("contours")
        _, filled = commands
        self.assertEqual(
            filled[filled.index("--contours") + 1],
            str(out / "work/simnz-raw/simnz-10m.pmtiles"),
        )
        self.assertEqual(
            filled[filled.index("--heights") + 1],
            str(out / "work/simnz-raw/simnz-heights.pmtiles"),
        )
        self.assertEqual(
            filled[filled.index("--world") + 1], self.CFG["margin"]["world"]
        )

    # Mutation: give the world's contours to `contours_command`, which wants
    # heights the world has none of.
    def test_the_worlds_contours_are_cut_from_the_public_tiles_box_by_box(self):
        cfg = {
            "contours": {"path": "master/contours/simworld-10m.pmtiles"},
            "boxes": [[0, 0, 1, 1], [5, 5, 6, 6]],
        }
        commands, parts = [], []
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(
                    build, "run", lambda *c, **_: commands.append(list(c))
                ),
                mock.patch.object(build, "merged", lambda p, o: parts.extend(p)),
            ):
                build.contours("world", cfg, Path(tmp), Path(tmp))
        self.assertEqual(len(commands), 2)
        self.assertTrue(all(c[1].endswith("build_world_contours.py") for c in commands))
        self.assertIn("--bbox=5,5,6,6", commands[1])
        self.assertEqual(len(set(parts)), 2)

    # Mutation: call `fill` from `slope` again, and margin_fill.py stops the
    # build: no region declares its slope filled, the world having none.
    def test_the_slope_is_not_filled(self):
        commands, out = self.commands("slope")
        self.assertFalse(any(a.endswith("margin_fill.py") for c in commands for a in c))
        self.assertEqual(
            build.as_built("slope", "simnz", self.CFG, out, out / "work"),
            out / "master/dem/simnz-slope.pmtiles",
        )

    # Mutation: give the world a margin in boxes.json, or test `"margin"` as a
    # truthy key, and the world, which has nothing under it, is filled from itself.
    def test_a_region_with_no_margin_is_built_in_place(self):
        cfg = {k: v for k, v in self.CFG.items() if k != "margin"}
        final = Path("/out/master/dem/simnz-heights.pmtiles")
        self.assertEqual(
            build.as_built("heights", "simnz", cfg, Path("/out"), Path("/out/work")),
            final,
        )
        commands, _ = self.commands("slope", cfg)
        self.assertFalse(any(a.endswith("margin_fill.py") for c in commands for a in c))

    # Mutation: drop the `exists` test in `need`, and a step cut from a file
    # that is not there fails inside the builder with a path of its own.
    def test_a_missing_input_stops_with_its_path(self):
        with self.assertRaises(SystemExit) as stop:
            build.need(Path("/nonexistent/simnz-heights.pmtiles"))
        self.assertIn("simnz-heights.pmtiles", str(stop.exception))


class TestRetriable(unittest.TestCase):
    """What waiting can cure, and nothing else."""

    def test_a_refusal_or_a_dropped_connection_is_retried(self):
        # Mutation: return False from retriable() for every error.
        for error in (
            http_error(429),
            http_error(503),
            urllib.error.URLError(ConnectionRefusedError()),
            urllib.error.URLError(TimeoutError()),
            # A name that does not resolve: also a dropped network mid-run.
            urllib.error.URLError(socket.gaierror(-2, "Name or service not known")),
            http.client.IncompleteRead(b""),
            http.client.RemoteDisconnected("closed"),
            http.client.BadStatusLine(""),
            ConnectionResetError(),
            TimeoutError(),
            # go-pmtiles' own wording, read from a local server that answered
            # 429 and from a socket that was closed.
            failed("Failed to extract, Failed to create range reader, HTTP error: 429"),
            failed("fetching chunks 50%\nFailed, HTTP error: 503"),
            failed('Get "https://h/x.pmtiles": EOF'),
            failed("dial tcp 1.2.3.4:443: connect: connection refused"),
            failed("read tcp 1.2.3.4:5->6:443: read: connection reset by peer"),
            failed("dial tcp: i/o timeout"),
        ):
            with self.subTest(error=error):
                self.assertTrue(build.retriable(error))

    def test_a_wrong_url_a_bad_argument_or_a_missing_binary_is_not(self):
        # Mutation: return True from retriable() for every error, retry every
        # URLError whatever its reason, or search stderr for a bare "429" or
        # "503" in place of RETRY_STDERR.
        for error in (
            http_error(404),
            http_error(403),
            urllib.error.URLError(ssl.SSLCertVerificationError("bad certificate")),
            urllib.error.URLError("unknown url type: htp"),
            http.client.InvalidURL("nonnumeric port"),
            FileNotFoundError("pmtiles"),
            ValueError("bad"),
            failed("pmtiles: error: unknown flag --nope"),
            failed("HTTP error: 404"),
            failed(None),
            # Digits and words that are not a refusal: a permanent failure.
            failed("fetching 1500/3000 chunks\nno space left on device"),
            failed("wrote 5030 bytes; 503 tiles left: no space left on device"),
            failed("Failed to extract: archive 4290 tiles, timeout flag unknown"),
        ):
            with self.subTest(error=error):
                self.assertFalse(build.retriable(error))

    def test_a_refusal_waits_longer_each_time_and_gives_up(self):
        # Mutation: sleep 0 s between tries, or never raise after the last.
        calls, waits = [], []

        def refuse():
            calls.append(1)
            raise http_error(429)

        with mock.patch.object(build.time, "sleep", waits.append):
            with self.assertRaises(urllib.error.HTTPError):
                build.retrying("x", refuse, tries=4)
        self.assertEqual(len(calls), 4)
        self.assertEqual(waits, [build.WAIT_S, 2 * build.WAIT_S, 4 * build.WAIT_S])

    def test_anything_else_fails_at_once_without_waiting(self):
        # Mutation: catch every Exception in retrying() and wait.
        calls = []

        def broken():
            calls.append(1)
            raise http_error(404)

        with mock.patch.object(build.time, "sleep") as sleep:
            with self.assertRaises(urllib.error.HTTPError):
                build.retrying("x", broken)
        self.assertEqual(len(calls), 1)
        sleep.assert_not_called()


class TestWritten(unittest.TestCase):
    """A file at its final name is a whole one."""

    def test_the_target_exists_only_after_the_build_returns(self):
        # Mutation: pass `target` itself to build() and drop the rename.
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "deep" / "a.pmtiles"
            seen = []

            def build_file(part: Path) -> None:
                seen.append((target.exists(), part.name))
                part.write_bytes(b"whole")

            build.written(target, build_file)
            self.assertEqual(seen, [(False, "a.pmtiles.part")])
            self.assertEqual(target.read_bytes(), b"whole")
            self.assertFalse(target.with_name("a.pmtiles.part").exists())

    def test_a_build_that_fails_leaves_no_target(self):
        # Mutation: rename the part to target in a `finally`.
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "a.pmtiles"

            def die(part: Path) -> None:
                part.write_bytes(b"half")
                raise OSError("no space left on device")

            with self.assertRaises(OSError):
                build.written(target, die)
            self.assertFalse(target.exists())

    def test_a_part_left_by_a_killed_run_is_not_built_on(self):
        # Mutation: skip the `part.unlink` before build().
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "a.pmtiles"
            target.with_name("a.pmtiles.part").write_bytes(b"stale")
            starts = []
            build.written(
                target, lambda part: (starts.append(part.exists()), part.touch())
            )
            self.assertEqual(starts, [False])


BODY = bytes(range(256)) * 4  # 1,024 bytes


class TestDownload(unittest.TestCase):
    """A file at its final name is a whole one, for a download too: a server
    that drops the connection short of its Content-Length is a failure."""

    def serve(self, short_first: int):
        """A local server: its first `short_first` replies stop at 300 bytes."""
        asked = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                self.send_response(200)
                self.send_header("Content-Length", str(len(BODY)))
                self.end_headers()
                cut = len(asked) <= short_first
                self.wfile.write(BODY[:300] if cut else BODY)
                self.close_connection = True

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}/f.laz", asked

    def test_a_whole_body_lands(self):
        # Mutation: make download() reject a body of exactly Content-Length bytes.
        url, asked = self.serve(short_first=0)
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(build.time, "sleep"),
        ):
            dest = Path(tmp) / "f.laz"
            build.download(url, dest)
            self.assertEqual(dest.read_bytes(), BODY)
            self.assertEqual(len(asked), 1)

    def test_a_short_body_is_retried_until_whole(self):
        # Mutation: drop the comparison with Content-Length in download().
        url, asked = self.serve(short_first=2)
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(build.time, "sleep"),
        ):
            dest = Path(tmp) / "f.laz"
            build.download(url, dest)
            self.assertEqual(dest.read_bytes(), BODY)
            self.assertEqual(len(asked), 3)

    def test_a_body_that_stays_short_leaves_no_file_at_the_final_name(self):
        # Mutation: drop the comparison with Content-Length in download().
        url, asked = self.serve(short_first=99)
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(build.time, "sleep"),
        ):
            dest = Path(tmp) / "f.laz"
            with self.assertRaises(http.client.IncompleteRead):
                build.download(url, dest)
            self.assertFalse(dest.exists())
            self.assertEqual(len(asked), 5)


if __name__ == "__main__":
    unittest.main()
