"""The worker helpers that are still duplicated must stay identical.

`worker.py` and `export_worker.py` share three helpers via `worker_common.py`.
Two more cannot be shared and stay duplicated:

  - `update_status` — MUST differ: `topo_jobs` has an `updated_at` column and
    `topo_export_jobs` does not, so one shared version would break every export
    status flip. Not checked here.
  - `delete_s3_prefix_best_effort` — reads each module's own `BUCKET`, `s3` and
    `log` globals, so sharing it means threading three arguments through for no
    behavioural gain. It IS meant to stay identical, so it gets this guard
    instead of a comment.

Docstrings are excluded: each copy names its own job type ("reaped-job" vs
"reaped-export"), which is deliberate.
"""

import ast
import glob
import os
import sys
import tempfile
import unittest
from pathlib import Path

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, _ROOT)

from worker_common import written_whole  # noqa: E402

# Function name -> why it may not live in worker_common.py.
DUPLICATED_BUT_MUST_MATCH = {
    "delete_s3_prefix_best_effort": "reads each worker's own BUCKET/s3/log globals",
}


def _body_without_docstring(path, name):
    tree = ast.parse(open(path, encoding="utf-8").read())
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            body = node.body
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
                and isinstance(body[0].value.value, str)
            ):
                body = body[1:]
            return "\n".join(ast.dump(stmt) for stmt in body)
    return None


class TestDuplicatedWorkerHelpers(unittest.TestCase):
    def test_duplicated_helpers_have_not_drifted(self):
        for name, why in DUPLICATED_BUT_MUST_MATCH.items():
            a = _body_without_docstring(os.path.join(_ROOT, "worker.py"), name)
            b = _body_without_docstring(os.path.join(_ROOT, "export_worker.py"), name)
            self.assertIsNotNone(a, f"{name} missing from worker.py")
            self.assertIsNotNone(b, f"{name} missing from export_worker.py")
            self.assertEqual(
                a,
                b,
                f"{name} has drifted between worker.py and export_worker.py "
                f"(it stays duplicated because it {why}) — re-sync the two "
                f"copies, or move it into worker_common.py if it no longer "
                f"needs those globals.",
            )

    def test_shared_helpers_are_not_redefined_locally(self):
        """A copy pasted back into a worker would shadow the shared one."""
        shared = {"compose_database_url", "create_notification", "get_user_email"}
        for filename in ("worker.py", "export_worker.py"):
            tree = ast.parse(
                open(os.path.join(_ROOT, filename), encoding="utf-8").read()
            )
            local = {
                node.name
                for node in tree.body
                if isinstance(node, ast.FunctionDef) and node.name in shared
            }
            self.assertEqual(
                local,
                set(),
                f"{filename} redefines {sorted(local)}, shadowing worker_common.py",
            )


class TestWrittenWhole(unittest.TestCase):
    # Mutation: `written_whole` yields `out` in place of the `.part` beside it:
    # the half file replaces `b"good"`.
    def test_a_failed_write_keeps_the_good_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            out.write_bytes(b"good")
            with self.assertRaises(OSError):
                with written_whole(out) as part:
                    part.write_bytes(b"partial")
                    raise OSError("no space left on device")
            self.assertEqual(out.read_bytes(), b"good")
            self.assertEqual(os.listdir(tmp), ["heights.pmtiles"])

    # Mutation: the `finally` removing the `.part` dropped: it stays beside
    # where `out` would be.
    def test_a_failed_write_leaves_no_file_where_there_was_none(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            with self.assertRaises(OSError):
                with written_whole(out) as part:
                    part.write_bytes(b"partial")
                    raise OSError("no space left on device")
            self.assertEqual(os.listdir(tmp), [])

    # Mutation: `part.replace(out)` dropped: `out` keeps `b"old"`.
    def test_a_whole_write_replaces_the_file_and_leaves_no_part(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            out.write_bytes(b"old")
            with written_whole(out) as part:
                part.write_bytes(b"new")
            self.assertEqual(out.read_bytes(), b"new")
            self.assertEqual(os.listdir(tmp), ["heights.pmtiles"])

    # Mutations: a stale `.part` from a killed run is not removed before the
    # write (the `part.unlink(missing_ok=True)` before the `try` dropped):
    # the converter then sees an existing output; or the `.part` no longer
    # keeps the extension last (`heights.pmtiles.part`), which tippecanoe
    # would not write as PMTiles.
    def test_a_stale_part_is_cleared_before_the_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "heights.pmtiles"
            stale = Path(tmp) / "heights.part.pmtiles"
            stale.write_bytes(b"left by a killed run")
            with written_whole(out) as part:
                self.assertEqual(part, stale)
                self.assertFalse(part.exists())
                part.write_bytes(b"new")
            self.assertEqual(out.read_bytes(), b"new")


def _converter_calls(tree):
    """(line, inside a `written_whole` block) of every PMTiles writer in a
    module: the library conversion, the `pmtiles convert` CLI, a
    `tippecanoe_command` run and the pmtiles library's `Writer`."""
    found = []

    def visit(node, guarded):
        if isinstance(node, ast.With):
            guarded = guarded or any(
                isinstance(item.context_expr, ast.Call)
                and getattr(item.context_expr.func, "id", "") == "written_whole"
                for item in node.items
            )
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", "")
            cli = [a.value for a in node.args if isinstance(a, ast.Constant)][:2]
            if name in ("mbtiles_to_pmtiles", "tippecanoe_command", "Writer") or (
                name == "run" and cli == ["pmtiles", "convert"]
            ):
                found.append((node.lineno, guarded))
        for child in ast.iter_child_nodes(node):
            visit(child, guarded)

    visit(tree, False)
    return found


class TestEveryConversionIsWrittenWhole(unittest.TestCase):
    # Mutation: `write_pmtiles` calls `mbtiles_to_pmtiles(str(mbtiles),
    # str(out), None)` outside its `written_whole` block, or the `with` is
    # removed from `pack_contours`, or a builder runs `tippecanoe_command(…,
    # out, …)` outside one, or build_weather.py opens its `Writer` on `path`.
    def test_no_conversion_writes_straight_to_the_final_name(self):
        calls = {}
        for path in sorted(glob.glob(os.path.join(_ROOT, "*.py"))):
            tree = ast.parse(open(path, encoding="utf-8").read())
            for line, guarded in _converter_calls(tree):
                calls[f"{os.path.basename(path)}:{line}"] = guarded
        # worker.py, sharpen.py x2 (write_pmtiles, contour_archive),
        # build_nsw_dem.py x2 (pack, pack_contours), the tippecanoe runs of
        # build_coverage.py, build_fire_history.py and build_land_tenure.py,
        # and build_weather.py's Writer.
        self.assertGreaterEqual(len(calls), 9, calls)
        self.assertEqual(
            [where for where, guarded in calls.items() if not guarded],
            [],
            "a PMTiles conversion writes to its final name: wrap it in "
            "`written_whole` (worker_common.py) so a failure keeps the good file",
        )


if __name__ == "__main__":
    unittest.main()
