"""
export_worker.py
----------------
ECS Fargate export worker. Processes a single TopoExportJob then exits.

Reads the export-job ID from EXPORT_JOB_ID. An export of an area renders the
terrain of its box's region over it (area_export.py). An export of a topo, which
only a row queued before Make a map can be, fetches the source TopoJob's
outputs from S3 (COGs for raster layers, raw GeoJSONs for vectors, vector
PMTiles where needed) and dispatches to the renderer for its
{format, bundling, layers}. Either way it uploads the artefact to:
    s3://$S3_BUCKET_TOPO/exports/<exportJobId>/<filename>
and emails the user a download link (see email_send.py).

Required env:
    EXPORT_JOB_ID       UUID of the TopoExportJob row
    S3_BUCKET_TOPO      bucket holding source outputs + result key
    DB_HOST, DB_NAME, DB_USER, DB_PASSWORD
                        Postgres connection parts (DB_PORT optional, default
                        5432). DB_USER/DB_PASSWORD are ECS-secrets-injected
                        from the Secrets Manager secret; the
                        connection string is composed at import time (see
                        compose_database_url below).
Optional env:
    SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, EMAIL_FROM
                        email; skipped if any is unset (see email_send.py)
    FRONTEND_URL        for the deep-link in the email body
    AWS_REGION          default ap-southeast-2
"""

from __future__ import annotations

import json
import logging
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Tuple

import boto3
import psycopg2
import psycopg2.extras
from botocore.config import Config

from renderers import (
    ExportTooLarge,
    RenderContext,
    RenderError,
    render_mbtiles,
    render_geotiff,
    render_gpkg,
)
from area_export import (
    FETCH_THREADS,
    LIDAR_INDEX_KEY,
    LIDAR_MARKER,
    Area,
    AreaExportError,
    AreaOutsideTerrain,
    area_from,
    filled_borders,
    lidar_blocks,
    margin_credit,
    region_top_zoom,
    render_area,
    s3_area_archives,
    s3_archives,
)
import regions
from worker_common import (
    compose_database_url,
    create_notification,
    get_user_email,
)
from email_send import send_email, wants_email

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("export_worker")

# The sentence the export's owner reads in both clients and in the email
# (shared/DESIGN.md §11). Why a render failed is a developer's detail: it is
# raw stderr from ogr2ogr, gdal_translate or tippecanoe, with temp paths in it,
# and stays in the worker's log.
GENERIC_FAILURE = "This map couldn't be made. Start it again."


def failure_sentence(error: Exception) -> str:
    """What the owner reads for a failed export: never the exception's text."""
    return (
        error.SENTENCE
        if isinstance(error, (ExportTooLarge, AreaOutsideTerrain))
        else GENERIC_FAILURE
    )


AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2")
BUCKET = os.environ["S3_BUCKET_TOPO"]
DATABASE_URL = compose_database_url()
FRONTEND_URL = os.environ.get("FRONTEND_URL", "")
EXPORT_JOB_ID = os.environ["EXPORT_JOB_ID"]

# An area export reads its archives FETCH_THREADS ranges at a time.
s3 = boto3.client(
    "s3",
    region_name=AWS_REGION,
    config=Config(max_pool_connections=FETCH_THREADS),
)


def db_connect():
    return psycopg2.connect(DATABASE_URL, cursor_factory=psycopg2.extras.RealDictCursor)


def get_export_job(conn, export_job_id: str) -> dict:
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM topo_export_jobs WHERE id = %s", (export_job_id,))
        row = cur.fetchone()
    if not row:
        raise RuntimeError(f"TopoExportJob {export_job_id} not found")
    return dict(row)


def get_source_jobs(conn, source_job_ids: list[str]) -> list[dict]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, user_id, status, name, s3_output_keys, footprint "
            "FROM topo_jobs WHERE id = ANY(%s)",
            (source_job_ids,),
        )
        rows = cur.fetchall() or []
    return [dict(r) for r in rows]


def update_status(
    conn,
    export_job_id: str,
    status: str,
    expected_status: Optional[str] = None,
    **kwargs,
) -> int:
    """Update the export row's status and optional extra columns. Returns rows
    updated.

    An export is not charged to the owner's storage (it is gone in 7 days and
    the owner can't see or delete the charge): this never touches users.

    With expected_status the UPDATE is guarded (`AND status = %s`), making
    transitions write-once: a reaped/deleted export matches 0
    rows and the caller must self-clean and skip notification/email.
    """
    # No `updated_at = NOW()` here, unlike worker.py's twin: topo_export_jobs
    # has no updated_at column (schema.prisma TopoExportJob / migration
    # 20260528000001) — created_at, started_at and completed_at only. The two
    # copies differ because the two tables do.
    set_clauses = ["status = %s"]
    values: list = [status]
    for col, val in kwargs.items():
        set_clauses.append(f"{col} = %s")
        values.append(val)
    values.append(export_job_id)
    where = "WHERE id = %s"
    if expected_status is not None:
        where += " AND status = %s"
        values.append(expected_status)
    with conn.cursor() as cur:
        cur.execute(
            f"UPDATE topo_export_jobs SET {', '.join(set_clauses)} {where}",
            values,
        )
        updated = cur.rowcount
    conn.commit()
    return updated


def delete_s3_prefix_best_effort(prefix: str):
    """Best-effort delete of every object under prefix (reaped-export
    self-clean). Never raises — the objects are unreferenced either way and
    the account-delete prefix sweep is the backstop."""
    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=BUCKET, Prefix=prefix):
            keys = [{"Key": obj["Key"]} for obj in page.get("Contents", [])]
            if keys:
                s3.delete_objects(Bucket=BUCKET, Delete={"Objects": keys})
        log.info(f"Cleaned up s3://{BUCKET}/{prefix}")
    except Exception as e:
        log.warning(f"Best-effort cleanup of {prefix} failed: {e}")


def send_completion_email(
    to_email: str, export_job_id: str, format_: str, ok: bool, error: Optional[str]
):
    if not FRONTEND_URL:
        return
    base = FRONTEND_URL.rstrip("/")
    logo_html = (
        '<p style="margin:0 0 16px">'
        f'<img src="{base}/email-logo-lockup.png" alt="Logjam" width="212" '
        'style="display:block" /></p>'
    )
    if ok:
        subject = f"Map ready — {format_.upper()}"
        text = (
            "Your map is ready.\n\n"
            f"Open Logjam Web to download: {base}/?export={export_job_id}"
        )
        html = (
            f"{logo_html}"
            f"<p>Your map is ready.</p>"
            f'<p><a href="{base}/?export={export_job_id}">Open Logjam Web to download</a></p>'
        )
    else:
        subject = f"Map failed — {format_.upper()}"
        safe_error = error or "Unknown error"
        text = f"Your map couldn't be made.\n\n{safe_error}\n\nOpen Logjam Web to retry: {base}"
        html = (
            f"{logo_html}"
            f"<p>Your map couldn't be made.</p>"
            f"<p><strong>{safe_error}</strong></p>"
            f'<p><a href="{base}">Open Logjam Web to retry</a></p>'
        )
    send_email(to_email, subject, text, html)


def render_job_export(conn, export_job: dict, work: Path) -> Tuple[Path, Optional[str]]:
    """An export of one LiDAR job: its stored outputs, in the requested format.
    Returns the file and the job's name."""
    source_jobs = get_source_jobs(conn, list(export_job["source_job_ids"]))
    if not source_jobs:
        raise RuntimeError("No source jobs found for this export")
    job_name = source_jobs[0].get("name")
    for sj in source_jobs:
        if sj["user_id"] != export_job["user_id"]:
            raise RuntimeError(f"Source job {sj['id']} not owned by requester")
        if sj["status"] != "complete":
            raise RuntimeError(f"Source job {sj['id']} is not complete")

    ctx = RenderContext(
        s3=s3,
        bucket=BUCKET,
        work_dir=work,
        source_jobs=source_jobs,
        layers=list(export_job["layers"]),
        bundling=export_job["bundling"],
        vector_style=export_job["vector_style_snapshot"],
    )

    # Drop layers the source job never produced (e.g. OSM features when
    # Overpass returned nothing) so one empty layer can't fail the whole
    # export. Only a request with no usable layers at all is fatal.
    available = ctx.available_layers(ctx.layers)
    dropped = [l for l in ctx.layers if l not in available]
    if dropped:
        log.info(f"Dropping layers with no data for this job: {dropped}")
    if not available:
        raise RenderError("None of the selected layers have data for this job.")
    ctx.layers = available

    fmt = export_job["format"]
    log.info(
        f"Rendering format={fmt} bundling={ctx.bundling} "
        f"layers={ctx.layers} sources={[sj['id'] for sj in source_jobs]}"
    )
    if fmt == "mbtiles":
        result_local = render_mbtiles(ctx)
    elif fmt == "geotiff":
        result_local = render_geotiff(ctx)
    elif fmt == "gpkg":
        result_local = render_gpkg(ctx)
    else:
        raise RenderError(f"Unsupported export format: {fmt}")
    return result_local, job_name


def get_sharpened_areas(conn, ids: list[str]) -> list[Area]:
    """The sharpened areas the API chose for an export, in its order (the
    router's). Deleting an area's job is refused while this export runs and
    fails it while queued (api/src/routes/topoJobs.ts), so only a race leaves
    one missing here, and it drops out."""
    if not ids:
        return []
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, sharpen, footprint FROM topo_jobs "
            "WHERE id = ANY(%s) AND status = 'complete'",
            (ids,),
        )
        rows = {r["id"]: dict(r) for r in cur.fetchall() or []}
    areas = [area_from(rows[i]) for i in ids if i in rows]
    return [a for a in areas if a is not None]


def get_lidar_blocks() -> list[Area]:
    """The public LiDAR blocks. No index, or one this build cannot read, means
    none: the file is made at 5 m."""
    try:
        body = s3.get_object(Bucket=BUCKET, Key=LIDAR_INDEX_KEY)["Body"].read()
        blocks = lidar_blocks(json.loads(body))
    except Exception as e:
        log.warning(f"No LiDAR block index ({type(e).__name__})")
        return []
    if blocks is None:
        log.warning("LiDAR block index is not one this build reads")
    return blocks or []


def render_area_export(conn, export_job: dict, work: Path) -> Path:
    """An export of an area: the terrain of the region the box is in over it,
    the public LiDAR blocks, and the sharpened areas in it the API chose
    (area_export.py). The API ranked those above or below the blocks
    (`LIDAR_MARKER`); with no marker they stay above."""
    bbox = export_job["bbox"]
    region = regions.export_region(
        (bbox["west"], bbox["south"], bbox["east"], bbox["north"])
    )
    if region is None:
        raise AreaOutsideTerrain("no region with heights touches the box")
    ids = list(export_job["source_job_ids"])
    at = ids.index(LIDAR_MARKER) if LIDAR_MARKER in ids else len(ids)
    areas = [
        *get_sharpened_areas(conn, ids[:at]),
        *get_lidar_blocks(),
        *get_sharpened_areas(conn, ids[at + 1 :]),
    ]
    log.info(
        f"Rendering area format={export_job['format']} "
        f"layers={list(export_job['layers'])}"
    )  # the box is a place: never logged (tests/test_export_worker_helpers.py)
    return render_area(
        s3_archives(s3, BUCKET, region),
        (bbox["west"], bbox["south"], bbox["east"], bbox["north"]),
        list(export_job["layers"]),
        export_job["format"],
        work,
        export_job["vector_style_snapshot"],
        [(area, s3_area_archives(s3, BUCKET, area)) for area in areas],
        epsg=bbox.get("epsg"),
        top_zoom=region_top_zoom(region),
        world_credit=margin_credit(region, list(export_job["layers"])),
        borders=filled_borders(region),
        spec=region["contourSpec"],
    )


def main():
    log.info(f"Export worker started — job {EXPORT_JOB_ID}")
    conn = db_connect()

    try:
        export_job = get_export_job(conn, EXPORT_JOB_ID)
    except Exception as e:
        log.error(f"Could not load export job: {e}")
        sys.exit(1)

    # Guarded on `queued`: if the export was reaped or deleted
    # while the task spun up, claim nothing and exit cleanly. started_at
    # anchors the reaper's running-timeout (mirrors topo_jobs.started_at).
    claimed = update_status(
        conn,
        EXPORT_JOB_ID,
        "running",
        expected_status="queued",
        started_at=datetime.now(timezone.utc),
    )
    if claimed == 0:
        log.warning(
            f"Export {EXPORT_JOB_ID} is no longer queued (reaped or "
            "deleted) — exiting without rendering."
        )
        conn.close()
        return

    error_msg: Optional[str] = None
    result_key: Optional[str] = None
    result_bytes: Optional[int] = None
    job_name: Optional[str] = None

    try:
        with tempfile.TemporaryDirectory(prefix="export_") as tmp:
            if export_job.get("bbox"):
                result_local = render_area_export(conn, export_job, Path(tmp))
            else:
                result_local, job_name = render_job_export(conn, export_job, Path(tmp))

            if not result_local.exists():
                raise RenderError(
                    f"Renderer reported success but {result_local} is missing"
                )

            result_key = f"exports/{EXPORT_JOB_ID}/{result_local.name}"
            log.info(f"Uploading result → s3://{BUCKET}/{result_key}")
            s3.upload_file(str(result_local), BUCKET, result_key)
            result_bytes = result_local.stat().st_size

    except AreaExportError as e:
        log.error(f"AreaExportError: {e}")  # detail stays in worker logs
        error_msg = failure_sentence(e)
    except RenderError as e:
        raw = str(e)
        log.error(f"RenderError: {raw}")  # full detail stays in worker logs
        error_msg = failure_sentence(e)
    except Exception as e:
        log.error(f"Unexpected failure: {e}", exc_info=True)
        error_msg = failure_sentence(e)

    # Terminal write guarded on `running`.
    if error_msg or result_key is None:
        updated = update_status(
            conn,
            EXPORT_JOB_ID,
            "failed",
            expected_status="running",
            error_message=error_msg or GENERIC_FAILURE,
            completed_at=datetime.now(timezone.utc),
        )
        ok = False
    else:
        updated = update_status(
            conn,
            EXPORT_JOB_ID,
            "completed",
            expected_status="running",
            result_key=result_key,
            result_bytes=result_bytes,
            completed_at=datetime.now(timezone.utc),
        )
        ok = True

    if updated == 0:
        # Export was reaped or deleted mid-render: nothing references the
        # uploaded artefact and self-clean and skip
        # notification/email. Exit 0 either way (the outcome is moot).
        log.warning(
            f"Export {EXPORT_JOB_ID} was reaped or deleted mid-run — "
            "cleaning up and skipping notification/email."
        )
        delete_s3_prefix_best_effort(f"exports/{EXPORT_JOB_ID}/")
        conn.close()
        return

    # Everything past the terminal flip is best-effort: the row is
    # already correct and the artefact uploaded, so a transient DB blip in the
    # notification tail must not kill the process or skip the email.
    try:
        create_notification(
            conn,
            export_job["user_id"],
            "topo_export_complete",
            {
                "exportJobId": EXPORT_JOB_ID,
                "format": export_job["format"],
                "jobName": job_name,
                "resultBytes": result_bytes,
                "status": "completed" if ok else "failed",
                "errorMessage": None if ok else (error_msg or GENERIC_FAILURE),
            },
        )
        # Push — generic title + opaque IDs only (format/status/error stay in
        # the in-app notification, never in a push).
        from push_send import send_push

        send_push(
            conn,
            export_job["user_id"],
            {"type": "topo_export_complete", "exportId": EXPORT_JOB_ID},
        )
    except Exception as e:
        log.warning(f"Export {EXPORT_JOB_ID}: notification/push failed: {e}")

    try:
        email = get_user_email(conn, export_job["user_id"])
        if email and wants_email(conn, export_job["user_id"], "exportEmail"):
            send_completion_email(
                email, EXPORT_JOB_ID, export_job["format"], ok, error_msg
            )
    except Exception as e:
        log.warning(f"Export {EXPORT_JOB_ID}: completion email failed: {e}")
    finally:
        conn.close()

    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
