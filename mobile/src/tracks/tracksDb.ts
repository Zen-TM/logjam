// Track + waypoint storage: recorded GPS tracks and dropped waypoints, in the
// same app-private SQLite DB as the offline registry (one store, one
// backup-exclusion posture, one app-lock trigger).
//
// PRIVACY: a recorded track is precise user location history in a place — the
// most sensitive data Logjam GPS holds. Rows are app-private, backup-excluded,
// arm the app lock, stay local until explicit sync, and never reach logs,
// telemetry or crash reports. Logging around this module is state transitions
// and counts only.
import type * as SQLite from "expo-sqlite";
import {
  RECORDED_CLIMB_METHOD,
  type RecordedTrackPoint,
  type RejectedFix,
  type TrackClimb,
  type TrackStats,
} from "@logjam/shared";

import { getOfflineDb } from "../offline/registryDb";
import { withSyncTransaction } from "../sync/syncDb";

/** recording/paused = the single active track; done = saved. */
export type TrackState = "recording" | "paused" | "done";

export type Track = {
  id: string;
  name: string;
  state: TrackState;
  color: string;
  visible: boolean;
  /** Increments on resume so the polyline breaks across pause gaps. */
  currentSegment: number;
  /** Cached stats — recomputed while Logjam GPS is in the foreground and on
   *  finish, never in the background (see trackRecorder.refreshTrackStats). */
  distanceM: number;
  durationMs: number;
  elevationGainM: number;
  elevationLossM: number;
  /**
   * Where the two figures above were read from (`CLIMB_SOURCES`); null is GPS
   * heights. Written only WITH the figures, so it cannot describe other ones.
   */
  elevationSource: string | null;
  /** How they were summed (`RECORDED_CLIMB_METHOD`); null is as read. */
  elevationMethod: number | null;
  /** Rows in `track_point`. Written ONLY by `appendTrackPoints`. */
  pointCount: number;
  startedAt: string;
  endedAt: string | null;
  /** Time already spent paused, summed at each resume. */
  pausedMs: number;
  /** Start of the pause in progress, else null. */
  pausedAt: string | null;
  /**
   * The standalone media row this finished recording was serialised into
   * (tracks/trackBackup.ts). Null while it is still recording, when it holds no
   * points, or when the backup failed and has not been retried yet.
   *
   * It is here so the recording is shown ONCE: this table is the recorder's own
   * store and stays the source of the map line and the stats, while the media
   * row is the copy that syncs, and a surface listing both has to be able to
   * tell that they are the same trip.
   */
  mediaId: string | null;
  updatedAt: string;
};

export type Waypoint = {
  id: string;
  name: string;
  lon: number;
  lat: number;
  createdAt: string;
  /** Marker hue as the GPX file gave it. Optional — a file that names no
   *  colour still renders. */
  color?: string;
};

type Listener = () => void;
const listeners = new Set<Listener>();
export function onTracksChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notifyChanged(): void {
  for (const listener of listeners) listener();
}

type TrackRow = {
  id: string;
  name: string;
  state: string;
  color: string;
  visible: number;
  currentSegment: number;
  distanceM: number;
  durationMs: number;
  elevationGainM: number;
  elevationLossM: number;
  elevationSource: string | null;
  elevationMethod: number | null;
  pointCount: number;
  startedAt: string;
  endedAt: string | null;
  pausedMs: number;
  pausedAt: string | null;
  mediaId: string | null;
  updatedAt: string;
};

function rowToTrack(row: TrackRow): Track {
  return {
    id: row.id,
    name: row.name,
    state: row.state as TrackState,
    color: row.color,
    visible: row.visible !== 0,
    currentSegment: row.currentSegment,
    distanceM: row.distanceM,
    durationMs: row.durationMs,
    elevationGainM: row.elevationGainM,
    elevationLossM: row.elevationLossM,
    elevationSource: row.elevationSource,
    elevationMethod: row.elevationMethod,
    pointCount: row.pointCount,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    pausedMs: row.pausedMs,
    pausedAt: row.pausedAt,
    mediaId: row.mediaId,
    updatedAt: row.updatedAt,
  };
}

export async function listTracks(): Promise<Track[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<TrackRow>(
    "SELECT * FROM track ORDER BY startedAt DESC",
  );
  return rows.map(rowToTrack);
}

/**
 * Finished recordings with no account copy yet — what the backup sweep picks up.
 *
 * `pointCount > 0` because an empty recording has nothing to serialise:
 * `backUpFinishedTrack` returns null for one, leaving `mediaId` null, so
 * without this filter the sweep would re-select it every cycle for ever.
 *
 * Oldest first: if several are owed, the one the user is most likely to have
 * given up on is the one that has been waiting longest.
 */
export async function listTracksNeedingBackup(): Promise<Track[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<TrackRow>(
    `SELECT * FROM track
     WHERE state = 'done' AND mediaId IS NULL AND pointCount > 0
     ORDER BY endedAt ASC`,
  );
  return rows.map(rowToTrack);
}

/**
 * Finished recordings whose climb could come from a finer source than the one
 * stored, or was summed an older way, newest first — what the upgrade pass
 * works through (`tracks/trackClimb.ts`). A track already on `finestSource`
 * by `RECORDED_CLIMB_METHOD` is never selected, nor one the network had nothing finer for under `sourcesKey`.
 */
export async function listTracksDueClimbUpgrade(
  finestSource: string,
  sourcesKey: string,
  limit: number,
): Promise<Track[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<TrackRow>(
    `SELECT * FROM track
     WHERE state = 'done' AND pointCount > 1
       AND (elevationSource IS NULL OR elevationSource != ?
            OR COALESCE(elevationMethod, 1) < ?)
       AND elevationCheckedFor IS NOT ?
     ORDER BY endedAt DESC
     LIMIT ?`,
    finestSource,
    RECORDED_CLIMB_METHOD,
    sourcesKey,
    limit,
  );
  return rows.map(rowToTrack);
}

/**
 * Note that the network had no finer climb for this track under `sourcesKey`.
 * Does not bump `updatedAt` or notify: nothing a screen shows has changed.
 */
export async function markTrackClimbChecked(
  id: string,
  sourcesKey: string,
): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(
    "UPDATE track SET elevationCheckedFor = ? WHERE id = ?",
    sourcesKey,
    id,
  );
}

/** The single recording/paused track, if any. */
export async function findActiveTrack(): Promise<Track | null> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<TrackRow>(
    "SELECT * FROM track WHERE state IN ('recording', 'paused') LIMIT 1",
  );
  return rows.length > 0 ? rowToTrack(rows[0]) : null;
}

export async function getTrack(id: string): Promise<Track | null> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<TrackRow>(
    "SELECT * FROM track WHERE id = ? LIMIT 1",
    id,
  );
  return rows.length > 0 ? rowToTrack(rows[0]) : null;
}

export async function insertTrack(track: Track): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(
    `INSERT INTO track
       (id, name, state, color, visible, currentSegment,
        distanceM, durationMs, elevationGainM, elevationLossM, pointCount,
        startedAt, endedAt, pausedMs, pausedAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    track.id,
    track.name,
    track.state,
    track.color,
    track.visible ? 1 : 0,
    track.currentSegment,
    track.distanceM,
    track.durationMs,
    track.elevationGainM,
    track.elevationLossM,
    track.pointCount,
    track.startedAt,
    track.endedAt,
    track.pausedMs,
    track.pausedAt,
    track.updatedAt,
  );
  notifyChanged();
}

/** Partial update; always bumps updatedAt and notifies. */
export async function updateTrack(
  id: string,
  patch: Partial<
    Pick<
      Track,
      | "name"
      | "state"
      | "visible"
      | "currentSegment"
      | "endedAt"
      | "pausedMs"
      | "pausedAt"
      | "color"
      | "mediaId"
    >
  > & {
    /**
     * `elevationSource` says where the climb in these stats was read from, and
     * is written with them every time: stats without one are the recorder's
     * own GPS figures, so the column goes back to null.
     */
    stats?: TrackStats & {
      elevationSource?: string | null;
      elevationMethod?: number | null;
    };
    /** A climb read again, better than the stored one; every other stat stays. */
    climb?: TrackClimb;
  },
): Promise<void> {
  const db = await getOfflineDb();
  const sets: string[] = ["updatedAt = ?"];
  const args: (string | number | null)[] = [new Date().toISOString()];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    args.push(patch.name);
  }
  if (patch.color !== undefined) {
    sets.push("color = ?");
    args.push(patch.color);
  }
  if (patch.state !== undefined) {
    sets.push("state = ?");
    args.push(patch.state);
  }
  if (patch.visible !== undefined) {
    sets.push("visible = ?");
    args.push(patch.visible ? 1 : 0);
  }
  if (patch.currentSegment !== undefined) {
    sets.push("currentSegment = ?");
    args.push(patch.currentSegment);
  }
  if (patch.endedAt !== undefined) {
    sets.push("endedAt = ?");
    args.push(patch.endedAt);
  }
  if (patch.pausedMs !== undefined) {
    sets.push("pausedMs = ?");
    args.push(patch.pausedMs);
  }
  if (patch.pausedAt !== undefined) {
    sets.push("pausedAt = ?");
    args.push(patch.pausedAt);
  }
  if (patch.mediaId !== undefined) {
    sets.push("mediaId = ?");
    args.push(patch.mediaId);
  }
  if (patch.stats !== undefined) {
    // `pointCount` is deliberately NOT written here, even though TrackStats
    // carries one. `appendTrackPoints` owns that column and maintains it in the
    // same transaction as the insert; a stats write is a read-then-write from
    // outside the recorder's serialised queue, so an absolute value computed
    // before a batch landed would clobber the increment and leave the row
    // claiming fewer points than the table holds — which the map layer reads as
    // "the series was rewritten" and answers with a full reload.
    // The check mark goes with the figures it was about: a recording
    // continued and finished again is a longer line nobody has asked about.
    sets.push(
      "distanceM = ?, durationMs = ?, elevationGainM = ?, elevationLossM = ?, elevationSource = ?, elevationMethod = ?, elevationCheckedFor = NULL",
    );
    args.push(
      patch.stats.distanceM,
      patch.stats.durationMs,
      patch.stats.elevationGainM,
      patch.stats.elevationLossM,
      patch.stats.elevationSource ?? null,
      patch.stats.elevationMethod ?? null,
    );
  }
  if (patch.climb !== undefined) {
    sets.push(
      "elevationGainM = ?, elevationLossM = ?, elevationSource = ?, elevationMethod = ?",
    );
    args.push(
      patch.climb.elevationGainM,
      patch.climb.elevationLossM,
      patch.climb.elevationSource,
      patch.climb.elevationMethod ?? null,
    );
  }
  await db.runAsync(
    `UPDATE track SET ${sets.join(", ")} WHERE id = ?`,
    ...args,
    id,
  );
  notifyChanged();
}

/** The account renamed or recoloured the backup of a recording made on this
 *  phone. */
export async function relabelBackedUpTrack(
  mediaId: string,
  {
    name = null,
    color = null,
  }: { name?: string | null; color?: string | null },
): Promise<void> {
  if (name === null && color === null) return;
  const db = await getOfflineDb();
  const { changes } = await db.runAsync(
    `UPDATE track SET name = COALESCE(?, name), color = COALESCE(?, color),
       updatedAt = ? WHERE mediaId = ?`,
    name,
    color,
    new Date().toISOString(),
    mediaId,
  );
  if (changes > 0) notifyChanged();
}

export async function deleteTrack(id: string): Promise<void> {
  const db = await getOfflineDb();
  // All three or none — a crash between them must not leave orphaned
  // track_point / track_point_rejected rows (location history) with no track
  // row to delete them.
  await withSyncTransaction(db, async () => {
    await db.runAsync("DELETE FROM track_point WHERE trackId = ?", id);
    await db.runAsync("DELETE FROM track_point_rejected WHERE trackId = ?", id);
    await db.runAsync("DELETE FROM track WHERE id = ?", id);
  });
  notifyChanged();
}

/**
 * A track's points, optionally only those from `fromSeq` on.
 *
 * `seq` is dense and starts at 0 (see `appendTrackPoints`), so a caller holding
 * N points asks for `fromSeq = N` to get exactly what it is missing. The map
 * layer uses that to follow a live recording without re-reading the whole
 * series on every written batch — which is O(points) of I/O per fix, and
 * quadratic over a recording, on the screen that is open for the whole trip.
 */
export async function listTrackPoints(
  trackId: string,
  fromSeq = 0,
): Promise<RecordedTrackPoint[]> {
  const db = await getOfflineDb();
  return db.getAllAsync<RecordedTrackPoint>(
    `SELECT segment, lon, lat, altitudeM, accuracyM, timestampMs,
            suppressedCount, stationaryMs, speedMps, headingDeg,
            altitudeAccuracyM
       FROM track_point WHERE trackId = ? AND seq >= ? ORDER BY seq`,
    trackId,
    fromSeq,
  );
}

/** Last accepted point — the acceptance filter's `prev` across batches. */
export async function lastTrackPoint(
  trackId: string,
): Promise<RecordedTrackPoint | null> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<RecordedTrackPoint>(
    `SELECT segment, lon, lat, altitudeM, accuracyM, timestampMs,
            suppressedCount, stationaryMs, speedMps, headingDeg,
            altitudeAccuracyM
       FROM track_point WHERE trackId = ? ORDER BY seq DESC LIMIT 1`,
    trackId,
  );
  return rows.length > 0 ? rows[0] : null;
}

// One statement for the whole batch, not one per row: each call into SQLite
// costs 10 ms or more in the headless recorder, and Android meters its job
// time. Chunked to stay under SQLite's limit on bound parameters.
async function insertRows(
  db: SQLite.SQLiteDatabase,
  insert: string,
  rows: SQLite.SQLiteBindValue[][],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    const placeholders = chunk
      .map((row) => `(${row.map(() => "?").join(",")})`)
      .join(",");
    await db.runAsync(`${insert} VALUES ${placeholders}`, chunk.flat());
  }
}

/**
 * Keep the fixes `rejectTrackFix` threw away.
 *
 * DIAGNOSTIC ONLY — nothing draws or measures these, no file made from the
 * track holds them, and no code path outside this function writes them. They
 * leave the phone one way, to the account's own copy (`rejectedFixes.ts`, and its test). That isolation is the point: the accepted
 * series and the filter's reference (`lastTrackPoint`) live in `track_point`
 * and cannot see this table, so a bug here cannot corrupt a recording.
 *
 * Deliberately does NOT `notifyChanged()`: no screen observes rejected fixes,
 * and a notify per batch on a path nothing reads would trigger unnecessary
 * listener renders.
 *
 * Failure is swallowed by the caller, not here — see `handleLocationBatch`.
 */
export async function appendRejectedFixes(
  trackId: string,
  fixes: RejectedFix[],
): Promise<void> {
  if (fixes.length === 0) return;
  const db = await getOfflineDb();
  await withSyncTransaction(db, async () => {
    const maxRow = await db.getFirstAsync<{ maxSeq: number | null }>(
      "SELECT MAX(seq) AS maxSeq FROM track_point_rejected WHERE trackId = ?",
      trackId,
    );
    let seq = (maxRow?.maxSeq ?? -1) + 1;
    await insertRows(
      db,
      `INSERT INTO track_point_rejected
         (trackId, seq, reason, segment, lon, lat, altitudeM, accuracyM,
          timestampMs, speedMps, headingDeg, altitudeAccuracyM)`,
      fixes.map((fix) => [
        trackId,
        seq++,
        fix.reason,
        fix.segment,
        fix.lon,
        fix.lat,
        fix.altitudeM,
        fix.accuracyM,
        fix.timestampMs,
        fix.speedMps ?? null,
        fix.headingDeg ?? null,
        fix.altitudeAccuracyM ?? null,
      ]),
    );
  });
}

/**
 * Finished recordings whose account file has not had its refused fixes sent
 * beside it, newest first. A recording that was continued has a new file, so
 * it is due again.
 */
export async function listTracksOwingRejectedFixes(): Promise<
  { id: string; mediaId: string }[]
> {
  const db = await getOfflineDb();
  return db.getAllAsync<{ id: string; mediaId: string }>(
    `SELECT id, mediaId FROM track
     WHERE state = 'done' AND mediaId IS NOT NULL
       AND rejectedSentFor IS NOT mediaId
       AND EXISTS (SELECT 1 FROM track_point_rejected WHERE trackId = track.id)
     ORDER BY endedAt DESC`,
  );
}

/** Up to `limit` refused fixes from `fromSeq` on; `seq` is dense from 0. */
export async function listRejectedFixes(
  trackId: string,
  fromSeq: number,
  limit: number,
): Promise<RejectedFix[]> {
  const db = await getOfflineDb();
  return db.getAllAsync<RejectedFix>(
    `SELECT reason, segment, lon, lat, altitudeM, accuracyM, timestampMs,
            speedMps, headingDeg, altitudeAccuracyM
       FROM track_point_rejected WHERE trackId = ? AND seq >= ?
       ORDER BY seq LIMIT ?`,
    trackId,
    fromSeq,
    limit,
  );
}

/** Note which account file has them. No notify: no screen shows it. */
export async function markRejectedFixesSent(
  trackId: string,
  mediaId: string,
): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(
    "UPDATE track SET rejectedSentFor = ? WHERE id = ?",
    mediaId,
    trackId,
  );
}

/**
 * Append a batch in one transaction. Seq continues from the stored max.
 *
 * It carries `pointCount` and `updatedAt` with it, in the SAME transaction.
 * The stats write is a foreground-only job (see `refreshTrackStats`), so
 * updating pointCount here ensures a recording made with the screen off
 * keeps the row count accurate so the map layer reloads and draws them.
 */
export async function appendTrackPoints(
  trackId: string,
  points: RecordedTrackPoint[],
): Promise<void> {
  if (points.length === 0) return;
  const db = await getOfflineDb();
  await withSyncTransaction(db, async () => {
    const maxRow = await db.getFirstAsync<{ maxSeq: number | null }>(
      "SELECT MAX(seq) AS maxSeq FROM track_point WHERE trackId = ?",
      trackId,
    );
    let seq = (maxRow?.maxSeq ?? -1) + 1;
    await insertRows(
      db,
      `INSERT INTO track_point
         (trackId, seq, segment, lon, lat, altitudeM, accuracyM, timestampMs,
          suppressedCount, stationaryMs, speedMps, headingDeg,
          altitudeAccuracyM)`,
      points.map((p) => [
        trackId,
        seq++,
        p.segment,
        p.lon,
        p.lat,
        p.altitudeM,
        p.accuracyM,
        p.timestampMs,
        p.suppressedCount ?? null,
        p.stationaryMs ?? null,
        p.speedMps ?? null,
        p.headingDeg ?? null,
        p.altitudeAccuracyM ?? null,
      ]),
    );
    await db.runAsync(
      "UPDATE track SET pointCount = pointCount + ?, updatedAt = ? WHERE id = ?",
      points.length,
      new Date().toISOString(),
      trackId,
    );
  });
  notifyChanged();
}

/**
 * Add suppression evidence to a track's LAST stored point.
 *
 * The recorder learns that someone stood still by the fixes it refuses, and a
 * whole delivery can be nothing but refusals — so the evidence has to attach
 * to the point it was measured against, which is already written, rather than
 * to a point that may never arrive.
 *
 * Accumulating, not replacing, because that same point can collect refusals
 * across several deliveries: the count sums, and the span is a MAX because it
 * is measured from that point's own timestamp and only ever grows.
 *
 * Callers must be inside the recorder's write queue — this is a read-modify-
 * write against whatever row is last, and a batch landing between the two
 * halves would move the target.
 */
export async function addTrackPointSuppression(
  trackId: string,
  suppressedCount: number,
  stationaryMs: number,
): Promise<void> {
  if (suppressedCount <= 0) return;
  const db = await getOfflineDb();
  await db.runAsync(
    `UPDATE track_point
        SET suppressedCount = COALESCE(suppressedCount, 0) + ?,
            stationaryMs    = MAX(COALESCE(stationaryMs, 0), ?)
      WHERE trackId = ?
        AND seq = (SELECT MAX(seq) FROM track_point WHERE trackId = ?)`,
    suppressedCount,
    stationaryMs,
    trackId,
    trackId,
  );
  notifyChanged();
}

// --- Waypoints ---
//
// Waypoints are synced entities; `migrateLegacyWaypoints` drains and drops any
// legacy local-only table. The `Waypoint` shape serves as the map layer's
// contract — mirror rows are mapped into it.
