"""Helpers both ECS worker entrypoints need, in one place, and the one every
PMTiles writer shares (`written_whole`).

`worker.py` and `export_worker.py` are separate entrypoints that share a
database, a notification table and a connection-string format.

DELIBERATELY NOT HERE:
  - `update_status` — the two copies must differ. `topo_jobs` has an
    `updated_at` column and `topo_export_jobs` does not, so a shared version
    would break every export status flip.
  - `delete_s3_prefix_best_effort` — reads each worker's own module-level
    `BUCKET`, `s3` and `log`, so sharing it means threading three arguments
    through for two copies that differ only in a docstring. Guarded against
    drift by a test instead (`tests/test_worker_common.py`).
"""

import contextlib
import json
import os
from pathlib import Path
from typing import Iterator, Optional
from urllib.parse import quote

# What the owner of a job too big for the task's memory or disk reads: from
# sharpen.py, which refuses a job too big for memory in advance and one that
# fills the disk when it fails, and from worker.py, which maps an out-of-memory
# kill of the job's own process to it. A kill of one of its children (pdal, a
# pool worker) still reads as the generic failure.
TOO_BIG = "This area was too big to process. Try a smaller one."

# How `pipeline.py` says it ran out of memory, and the worker then finishes
# the job without the vegetation layer. Guards: tests/test_worker_helpers.py
# `TestVegetationExit` (the worker reads it) and tests/test_pipeline_build.py
# `TestOutOfMemoryExit` (the pass exits with it).
VEGETATION_LEFT_OUT_EXIT = 3

# What the owner reads when the layer was left out, in the completion
# notification and email. shared/src/notificationLabel.ts words it the same
# (notificationLabel.test.ts holds them equal).
VEGETATION_LEFT_OUT = (
    "The area is too large for the vegetation layer, so it was left out."
)


@contextlib.contextmanager
def written_whole(out: Path) -> Iterator[Path]:
    """The path to write `out` at: a `.part` beside it (`heights.part.pmtiles`:
    the extension stays last, since tippecanoe picks its output format by it),
    renamed to `out` when
    the block ends cleanly and removed when it does not, so `out` is never half
    a file and a good one already there stays until a whole one replaces it.
    Every writer of a final `.pmtiles` goes through it (guard:
    tests/test_worker_common.py `TestEveryConversionIsWrittenWhole`)."""
    part = out.with_name(f"{out.stem}.part{out.suffix}")
    part.unlink(missing_ok=True)
    try:
        yield part
        part.replace(out)
    finally:
        part.unlink(missing_ok=True)


# The brain's Postgres certificate, which the worker image carries (Dockerfile).
BRAIN_CA_PATH = "/app/brain-ca.pem"


def compose_database_url() -> str:
    """Compose a Postgres connection string from discrete DB_* env vars.

    User and password are URL-quoted (safe="") because generated passwords
    can contain characters like "!" that aren't valid unescaped in a URL. Fails
    loud, listing missing var NAMES only (never values).

    A connect timeout and TCP keepalives are always set, so a replaced database
    host does not leave a worker on a dead socket. The connection is always
    `sslmode=verify-full` against DATABASE_SSL_CA (the path the API's own client
    also reads), or the brain's certificate the image carries when it is unset,
    so a worker never connects in the clear and a missing file stops it at
    connect ("root certificate file ... does not exist"). Only
    DATABASE_SSL=disable (local workers, whose Postgres is plain TCP) drops it,
    and with NODE_ENV=production it is refused, as the API refuses it. The prod
    task definitions set neither (guards.tftest.hcl, prod_runs_on_the_brain).
    Guard: tests/test_worker_helpers.py.
    """
    host = os.environ.get("DB_HOST")
    name = os.environ.get("DB_NAME")
    user = os.environ.get("DB_USER")
    password = os.environ.get("DB_PASSWORD")
    port = os.environ.get("DB_PORT", "5432")

    missing = [
        var_name
        for var_name, value in (
            ("DB_HOST", host),
            ("DB_NAME", name),
            ("DB_USER", user),
            ("DB_PASSWORD", password),
        )
        if not value
    ]
    if missing:
        raise RuntimeError(
            f"Missing required environment variables for database connection: {', '.join(missing)}"
        )

    params = [
        "connect_timeout=10",
        "keepalives=1",
        "keepalives_idle=30",
        "keepalives_interval=10",
        "keepalives_count=3",
    ]
    if os.environ.get("DATABASE_SSL") == "disable":
        if os.environ.get("NODE_ENV") == "production":
            raise RuntimeError("DATABASE_SSL=disable is forbidden in production.")
    else:
        ca = os.environ.get("DATABASE_SSL_CA") or BRAIN_CA_PATH
        params += ["sslmode=verify-full", f"sslrootcert={quote(ca, safe='/')}"]

    return (
        f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}"
        f"@{host}:{port}/{name}?{'&'.join(params)}"
    )


def create_notification(conn, user_id: str, notif_type: str, payload: dict):
    import uuid as _uuid

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO notifications (id, user_id, type, payload, read, created_at) "
            "VALUES (%s, %s, %s, %s, false, NOW())",
            (str(_uuid.uuid4()), user_id, notif_type, json.dumps(payload)),
        )
    conn.commit()


def get_user_email(conn, user_id: str) -> Optional[str]:
    with conn.cursor() as cur:
        cur.execute("SELECT email FROM users WHERE id = %s", (user_id,))
        row = cur.fetchone()
    return row["email"] if row else None
