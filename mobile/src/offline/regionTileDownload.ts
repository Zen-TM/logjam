// Tile-pyramid region downloader — the engine behind
// "save these maps for offline use".
//
// Client-direct: tiles come straight from the provider to the phone, and NO
// part of this path talks to the Logjam API. That is a privacy property, not an
// accident — the area a user is about to walk into never reaches our server
// (mobile/AGENTS.md: region-of-interest bboxes stay off the server).
//
// POLITENESS ENVELOPE — the contract that makes bulk-ish fetching
// acceptable. Load shape, not disguise:
//   - concurrency 2 (a panning browser opens ~6 connections; we stay under it)
//   - token bucket, capacity 6 refilling 3/s with ±20 % jitter, so a burst looks
//     like a pan and the sustained rate is ~3 tiles/s
//   - default platform User-Agent, no referer spoofing, no browser impersonation
//   - NO app-identifying headers: never `x-logjam-client`, never an auth token.
//     A provider request must be a plain HTTP client, in both senses
//     (regionTileDownload.test.ts).
//   - a 403 or 429 stops the whole job immediately rather than retrying into it
//
// The ToS gate (DESIGN.md) was cleared by the operator for the three NSW SIX
// rasters and the NSW vector map, whose CC licences permit redistribution;
// `offlineCapable` in the shared basemap catalog stays the single source of
// which sources may be downloaded at all.
import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import * as FileSystem from "expo-file-system/legacy";
import { fetch as expoFetch } from "expo/fetch";
import {
  BASEMAP_CATALOG,
  NSW_STYLE,
  REGION_MIN_ZOOM,
  TERRARIUM,
  cutTile,
  nswTileSource,
  parseNswTileIndex,
  planRegionTiles,
  type DownloadableTileSourceId,
  type NswTileIndex,
  type RegionBbox,
} from "@logjam/shared";

import type { MapArtifact } from "../map/sourceResolver";
import { failureDetail } from "./failureDetail";
import { connectionAllowsMetered } from "./networkPolicy";
import {
  insertArtifact,
  notifyRegistryChanged,
  setArtifactSize,
} from "./registryDb";
import {
  classifyTileResponse,
  deadTileBudget,
  exhaustedTileOutcome,
  settledStop,
  regionPlanHash,
  regionTileSequence,
  tileUrlFrom,
  type TileVerdict,
} from "./regionTilePlanning";
import {
  closeRegionMbtiles,
  countRegionTiles,
  deleteRegionFile,
  finalizeRegionMbtiles,
  initRegionMbtiles,
  listRegionTileKeys,
  openRegionMbtiles,
  readRegionBuildState,
  readRegionTile,
  sampleRegionTilesLookRight,
  writeRegionBatch,
  type RegionBuildState,
  type RegionTile,
} from "./regionMbtiles";

/**
 * Why a job stopped without failing. `user` and `provider-backoff` are the two
 * nobody else may overturn — see `resumeJobsPausedBy` in the queue.
 */
export type PausedReason =
  "user" | "connectivity" | "background" | "provider-backoff";

export type RegionJobSpec = {
  /** uuid — also the MBTiles filename, and the artifact id on success. */
  id: string;
  /** A basemap, or the DEM that rides along with every region. */
  basemapId: DownloadableTileSourceId;
  /** User-facing name; goes in the MBTiles `name` row and the Saved list. */
  label: string;
  /** Set on an update of a saved area: its finish toast says so. */
  update?: true;
  /** The download run this job belongs to — see MapArtifact.groupId. */
  groupId: string;
  /** The name the user gave that run's area, live-editable while it downloads. */
  groupLabel: string;
  bbox: RegionBbox;
  /**
   * Shallowest level to fetch. Defaults to `REGION_MIN_ZOOM` — a basemap needs
   * the zoomed-out context levels or the offline map is blank when you pinch
   * out. The DEM sets it equal to `zMax`: it is read at exactly one zoom, so
   * every other level would be tiles nothing ever opens.
   */
  zMin?: number;
  zMax: number;
  /** Per-job opt-in; Wi-Fi-only otherwise. */
  allowCellular: boolean;
};

export type RegionJobProgress = {
  tilesDone: number;
  tilesTotal: number;
  /** 404 at source — uncached area. Not a failure. */
  tilesGap: number;
  /** Retries exhausted. A handful is tolerable; a lot fails the job. */
  tilesFailed: number;
  bytesDone: number;
  /** Known only for the single-file (clip) task kind; 0 means "counting tiles". */
  bytesTotal: number;
};

export type RegionRunOutcome =
  | { status: "ready"; artifact: MapArtifact; gaps: number; failed: number }
  | { status: "paused"; reason: PausedReason }
  | { status: "cancelled" }
  | { status: "failed"; code: RegionFailureCode; detail?: string };

export type RegionFailureCode =
  | "provider-errors"
  | "verify-failed"
  /**
   * A clip's archive is missing from the CDN or not served by range
   * (regionDownloads.ts, `permanent`), as against anything the phone did.
   * Separate from `unknown` because the two deserve opposite advice: "try
   * again" is right for a dropped connection and wrong for an archive that
   * stays missing until an operator fixes it.
   */
  | "source-unavailable"
  /**
   * This area is outside the vector clip's archive (regionDownloads.ts), so
   * retrying it unchanged can only fail again; the user has to reframe.
   */
  | "region-rejected"
  | "unknown";

/**
 * How a caller stops a running job. The two are NOT the same outcome: a pause
 * keeps the partial MBTiles (it is a lossless resume point), a cancel deletes
 * it. One boolean for both is how a paused download loses its tiles.
 */
export type RegionCancelToken = { stop: null | "pause" | "cancel" };

// ── Politeness ───────────────────────────────────────────────────────────────

const BUCKET_CAPACITY = 6;
const BUCKET_REFILL_PER_SECOND = 3;
const CONCURRENCY = 2;
const TILE_TIMEOUT_MS = 15_000;
/** The NSW tile index is 1.7 MB, far more than a tile. */
const INDEX_TIMEOUT_MS = 30_000;
const MAX_TILE_ATTEMPTS = 5;
const BATCH_TILES = 16;
const BATCH_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** ±20 % so the request trace isn't metronomic. */
function jitter(ms: number): number {
  return ms * (0.8 + Math.random() * 0.4);
}

class TokenBucket {
  private tokens = BUCKET_CAPACITY;
  private lastRefill = Date.now();

  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(
        BUCKET_CAPACITY,
        this.tokens +
          ((now - this.lastRefill) / 1000) * BUCKET_REFILL_PER_SECOND,
      );
      this.lastRefill = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(
        jitter((1000 * (1 - this.tokens)) / BUCKET_REFILL_PER_SECOND),
      );
    }
  }
}

/**
 * Region downloads answer to the same metered rule as every other job
 * (`networkPolicy.ts`), not to `type === "wifi"`: a tethered hotspot is Wi-Fi by
 * type and mobile data by cost, and this is the largest data cost in the app.
 * The per-job opt-in takes the place of the stored preference.
 */
export async function connectionAllows(
  allowCellular: boolean,
): Promise<boolean> {
  // refresh(), not fetch(): fetch() answers from the last state NetInfo was
  // sent, and the one sent while Android had the app's network blocked behind
  // another app calls Wi-Fi metered. Back in front that left a download
  // "waiting for Wi-Fi" on Wi-Fi for good (seen on the Android 15 emulator).
  const state = await NetInfo.refresh();
  if (state.isConnected !== true) return false;
  return connectionAllowsMetered(state, allowCellular);
}

/**
 * Where a downloadable source's tiles come from, what to credit, and what the
 * finished file IS.
 *
 * The public worldwide DEM is not in `BASEMAP_CATALOG` and must not be: the
 * catalog is the list of maps the layer picker offers, and nothing draws
 * terrarium tiles. It is still fetched by this same engine under the same
 * politeness envelope, so the only thing that differs is these three fields.
 * Where the world has an archive of its own there is no such job: that is
 * saved as a clip (`regionClipSpecs`; guard: `regionTilePlanning.test.ts`,
 * "gives every area the world's heights clip too, where the world declares an
 * archive").
 */
function tileSourceFor(sourceId: DownloadableTileSourceId): {
  urlTemplate: string;
  attribution: string;
  kind: MapArtifact["kind"];
  /** Set for vector tiles: the style their symbol numbers belong to. */
  styleVersion?: string;
} {
  if (sourceId === TERRARIUM.id) {
    return {
      urlTemplate: TERRARIUM.urlTemplate,
      attribution: TERRARIUM.credit,
      kind: "dem-region",
    };
  }
  const entry = BASEMAP_CATALOG.find((candidate) => candidate.id === sourceId);
  if (!entry) throw new Error(`Unknown basemap id: ${sourceId}`);
  if (!entry.offlineCapable || entry.kind === "vector") {
    // A programming error: the picker must never offer a source the catalog
    // marks online-only, nor the vector map, which is saved as clips.
    throw new Error(`Basemap ${sourceId} is not offline-capable`);
  }
  if (entry.kind === "hosted-vector") {
    return {
      urlTemplate: NSW_STYLE.tileUrlTemplate,
      attribution: entry.attribution,
      kind: "basemap-region",
      styleVersion: NSW_STYLE.version,
    };
  }
  return {
    urlTemplate: entry.urlTemplate,
    attribution: entry.attribution,
    kind: "basemap-region",
  };
}

/** Which tiles the NSW service holds; null when the answer is no index, and
 *  "backoff" when the provider pushed back. */
async function readNswTileIndex(): Promise<NswTileIndex | "backoff" | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INDEX_TIMEOUT_MS);
  try {
    // No headers, as for a tile.
    const response = await expoFetch(NSW_STYLE.tileIndexUrl, {
      signal: controller.signal,
    });
    if (response.status === 403 || response.status === 429) return "backoff";
    return response.status === 200
      ? parseNswTileIndex(await response.json())
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What came of asking for a tile; "stopped" when the job is to stop. */
type Obtained =
  { kind: "tile"; bytes: Uint8Array } | { kind: "gap" | "dead" | "stopped" };

// ── The engine ───────────────────────────────────────────────────────────────

/**
 * Download (or resume) one region. Returns rather than throws for every outcome
 * the user can act on; only a programming error propagates.
 *
 * On `ready` the region is registered in the artifact registry, at which point
 * the map resolver picks it up with no further wiring — the map renders it
 * offline from that moment.
 */
export async function runRegionDownload(
  spec: RegionJobSpec,
  onProgress: (progress: RegionJobProgress) => void,
  token: RegionCancelToken,
): Promise<RegionRunOutcome> {
  const source = tileSourceFor(spec.basemapId);
  const zMin = spec.zMin ?? REGION_MIN_ZOOM;
  const plan = planRegionTiles(spec.bbox, zMin, spec.zMax);
  const planHash = regionPlanHash({ ...spec, zMin });
  const target = await openRegionMbtiles(spec.id);

  try {
    await initRegionMbtiles(target, {
      label: spec.label,
      groupId: spec.groupId,
      groupLabel: spec.groupLabel,
      basemapId: spec.basemapId,
      kind: source.kind,
      bbox: spec.bbox,
      zMin,
      zMax: spec.zMax,
      attribution: source.attribution,
      planHash,
      styleVersion: source.styleVersion,
    });

    const checkpoint = await readRegionBuildState(target.db);
    const gaps = new Set(
      (checkpoint?.planHash === planHash ? checkpoint.gaps : []).map(
        ([z, x, y]) => `${z}/${x}/${y}`,
      ),
    );
    const done = await listRegionTileKeys(target.db);

    const queue = regionTileSequence(plan).filter(([z, x, y]) => {
      const key = `${z}/${x}/${y}`;
      return !done.has(key) && !gaps.has(key);
    });

    // Set by any worker; every worker checks it and stops. Held in an object
    // rather than a bare `let` because it is only ever assigned inside the
    // worker closure, and TS's control-flow analysis would narrow a plain local
    // to `never` at the checks below.
    const halt: {
      stop:
        | { kind: "paused"; reason: PausedReason }
        | { kind: "cancelled" }
        | { kind: "failed"; code: RegionFailureCode }
        | null;
    } = { stop: null };
    /** The pause for a request out of retries, or null if the provider failed. */
    const outOfAttempts = async () => {
      const outcome = exhaustedTileOutcome(
        AppState.currentState,
        await connectionAllows(spec.allowCellular),
      );
      return outcome === "dead"
        ? null
        : ({
            kind: "paused",
            reason: outcome === "park" ? "background" : "connectivity",
          } as const);
    };

    const vector = source.styleVersion != null;
    // The NSW service prunes its pyramid, so what it lacks is never asked for
    // (shared/src/nswTiles.ts). Without its index the save stops, resumable:
    // a missing tile can answer as an empty one, which would be kept as a hole.
    let tileIndex: NswTileIndex | null = null;
    for (
      let attempt = 1;
      vector &&
      queue.length > 0 &&
      !tileIndex &&
      halt.stop === null &&
      token.stop === null;
      attempt++
    ) {
      if (!(await connectionAllows(spec.allowCellular))) {
        halt.stop = { kind: "paused", reason: "connectivity" };
        break;
      }
      const read = await readNswTileIndex();
      if (read === "backoff") {
        halt.stop = { kind: "paused", reason: "provider-backoff" };
      } else if (read) {
        tileIndex = read;
      } else if (attempt >= MAX_TILE_ATTEMPTS) {
        halt.stop = (await outOfAttempts()) ?? {
          kind: "failed",
          code: "provider-errors",
        };
      } else {
        await sleep(jitter(1000 * 2 ** (attempt - 1)));
      }
    }
    /** The tile to read for one of the plan's, or null where none holds it. */
    const sourceOf = (z: number, x: number, y: number) =>
      tileIndex
        ? nswTileSource(tileIndex, z, x, y)
        : { z, x, y, dz: 0, dx: 0, dy: 0 };
    // The tiles that others are cut from, each asked for once and kept.
    const ancestors = new Map<string, Promise<Obtained> | null>();
    for (const [z, x, y] of queue) {
      if (z === NSW_STYLE.savedMaxZoom && vector) continue;
      const from = sourceOf(z, x, y);
      if (from?.dz) ancestors.set(`${from.z}/${from.x}/${from.y}`, null);
    }
    const bucket = new TokenBucket();
    let cursor = 0;
    let tilesDone = done.size;
    let bytesDone = 0;
    let dead = 0;
    let pending: RegionTile[] = [];
    let lastFlush = Date.now();

    const buildState = (): RegionBuildState => ({
      v: 1,
      planHash,
      gaps: [...gaps].map((key) => {
        const [z, x, y] = key.split("/").map(Number);
        return [z, x, y] as [number, number, number];
      }),
    });

    const report = () =>
      onProgress({
        tilesDone,
        tilesTotal: plan.totalTiles,
        tilesGap: gaps.size,
        tilesFailed: dead,
        bytesDone,
        bytesTotal: 0,
      });

    // Gaps are part of the checkpoint, not a side effect of writing tiles.
    // Flushing only when a TILE was fetched meant a run of 404s persisted
    // nothing and reported nothing: SIX imagery LOD coverage is blocky, so a
    // wilderness region's deepest zoom can be hundreds of consecutive 404s.
    // Killing the app in there lost the whole gap list, and the resume then
    // re-poked the provider for every one of them at 3/s — precisely what
    // regionMbtiles.ts says must not happen — while the user watched a frozen
    // counter for two minutes and reasonably concluded it had hung.
    let gapsAtLastFlush = 0;
    const writeDue = async (force: boolean) => {
      const newGaps = gaps.size !== gapsAtLastFlush;
      if (pending.length === 0 && !newGaps) return;
      if (
        !force &&
        pending.length < BATCH_TILES &&
        Date.now() - lastFlush < BATCH_MS
      ) {
        return;
      }
      const batch = pending;
      pending = [];
      lastFlush = Date.now();
      gapsAtLastFlush = gaps.size;
      await writeRegionBatch(target, batch, buildState());
      report();
    };
    // One write at a time: tiles that need no request arrive faster than a
    // transaction ends, and a second one finds the file locked.
    let written = Promise.resolve();
    const flush = (force: boolean) =>
      (written = written.then(() => writeDue(force)));

    const fetchTile = async (
      z: number,
      x: number,
      y: number,
    ): Promise<{ verdict: TileVerdict; bytes?: Uint8Array }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TILE_TIMEOUT_MS);
      try {
        // No headers at all: the platform default User-Agent and nothing else.
        const response = await expoFetch(
          tileUrlFrom(source.urlTemplate, z, x, y),
          { signal: controller.signal },
        );
        if (response.status !== 200) {
          return {
            verdict: classifyTileResponse(response.status, null, 0, vector),
          };
        }
        const bytes = await response.bytes();
        const verdict = classifyTileResponse(
          response.status,
          response.headers.get("content-type"),
          bytes.byteLength,
          vector,
        );
        return verdict === "ok" ? { verdict, bytes } : { verdict };
      } catch {
        // Timeout, DNS, TLS, socket — all retryable, and none of them get their
        // message anywhere near a log line (it can carry the URL).
        return { verdict: "retry" };
      } finally {
        clearTimeout(timer);
      }
    };

    const download = async (
      z: number,
      x: number,
      y: number,
    ): Promise<Obtained> => {
      for (let attempt = 1; ; attempt++) {
        await bucket.take();
        // The job may have stopped while this worker waited: ask for nothing
        // more.
        if (halt.stop !== null || token.stop !== null)
          return { kind: "stopped" };
        const result = await fetchTile(z, x, y);
        // An empty tile is kept as a row with no bytes: done, and drawn as
        // nothing.
        if (result.verdict === "empty")
          return { kind: "tile", bytes: new Uint8Array() };
        if (result.verdict === "ok" && result.bytes)
          return { kind: "tile", bytes: result.bytes };
        if (result.verdict === "gap") return { kind: "gap" };
        if (result.verdict === "backoff") {
          // The provider pushed back. Stop the whole job now — grinding
          // through retries is exactly what the envelope exists to prevent.
          halt.stop = { kind: "paused", reason: "provider-backoff" };
          return { kind: "stopped" };
        }
        if (attempt >= MAX_TILE_ATTEMPTS) {
          const pause = await outOfAttempts();
          if (!pause) return { kind: "dead" };
          halt.stop = pause;
          return { kind: "stopped" };
        }
        await sleep(jitter(1000 * 2 ** (attempt - 1)));
      }
    };

    /** `download`, but an ancestor is read from the file or asked for once. */
    const obtain = (z: number, x: number, y: number) => {
      const key = `${z}/${x}/${y}`;
      const held = ancestors.get(key);
      if (held === undefined) return download(z, x, y);
      if (held) return held;
      const read: Promise<Obtained> = gaps.has(key)
        ? Promise.resolve({ kind: "gap" })
        : done.has(key)
          ? readRegionTile(target.db, z, x, y).then((bytes) => ({
              kind: "tile",
              bytes,
            }))
          : download(z, x, y);
      ancestors.set(key, read);
      return read;
    };

    const worker = async () => {
      while (halt.stop === null) {
        if (token.stop === "cancel") {
          halt.stop = { kind: "cancelled" };
          return;
        }
        if (token.stop === "pause") {
          halt.stop = { kind: "paused", reason: "user" };
          return;
        }
        const index = cursor++;
        if (index >= queue.length) return;
        const [z, x, y] = queue[index];

        // Connectivity is re-checked every batch's worth of tiles rather than
        // per tile: NetInfo.fetch() is a native round-trip, and the fetch
        // itself fails fast when the connection has actually gone.
        if (
          index % BATCH_TILES === 0 &&
          !(await connectionAllows(spec.allowCellular))
        ) {
          halt.stop = { kind: "paused", reason: "connectivity" };
          return;
        }
        const keep = async (bytes: Uint8Array) => {
          pending.push({ z, x, y, bytes });
          tilesDone += 1;
          bytesDone += bytes.byteLength;
          await flush(false);
        };
        const from = sourceOf(z, x, y);
        // Nothing to cut from; and the walking tracks a z16 tile is saved for
        // are in real z16 tiles alone.
        if (!from || (from.dz && z === NSW_STYLE.savedMaxZoom && vector)) {
          await keep(new Uint8Array());
          continue;
        }
        const got = await obtain(from.z, from.x, from.y);
        if (got.kind === "tile") {
          if (!from.dz) {
            await keep(got.bytes);
            continue;
          }
          // Copied: the writer's buffer is larger than the tile in it.
          await keep(cutTile(got.bytes, from.dz, from.dx, from.dy).slice());
          // Cutting waits for nothing: let the screen have the thread.
          await sleep(0);
        } else if (got.kind === "gap") {
          gaps.add(`${z}/${x}/${y}`);
          await flush(false);
        } else if (got.kind === "dead") {
          dead += 1;
          if (dead > deadTileBudget(plan.totalTiles)) {
            halt.stop = { kind: "failed", code: "provider-errors" };
          }
        }
        // "stopped": the loop's head ends the job.
      }
    };

    report();
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    await flush(true);

    const stop = settledStop(token.stop, halt.stop);
    if (stop?.kind === "cancelled") {
      await closeRegionMbtiles(target);
      await deleteRegionFile(spec.id);
      return { status: "cancelled" };
    }
    if (stop?.kind === "failed") {
      await closeRegionMbtiles(target);
      return { status: "failed", code: stop.code };
    }
    if (stop?.kind === "paused") {
      await closeRegionMbtiles(target);
      return { status: "paused", reason: stop.reason };
    }

    // Verify before declaring it usable: every planned tile is accounted for as
    // stored, gapped or dead, and a sample of the stored blobs really is imagery.
    const stored = await countRegionTiles(target.db);
    const accounted = stored + gaps.size + dead;
    if (
      accounted < plan.totalTiles ||
      !(await sampleRegionTilesLookRight(target.db, vector))
    ) {
      await closeRegionMbtiles(target);
      return { status: "failed", code: "verify-failed" };
    }

    // The real cost on disk, not this session's byte counter — a resumed job
    // only counted the tiles IT fetched, and Saved reports storage from this
    // number (shared/DESIGN.md §11: report the true cost of a thing).
    //
    // Read TWICE, because right now the file is still in WAL and almost all of
    // its bytes are in the `-wal` sidecar: this first stat is a placeholder so
    // the row is never written with a null size, and `settledSizeBytes` below
    // replaces it with the truth once the journal has been flipped. Without the
    // second read every saved region reported ~4 KB, whatever it held.
    const info = await FileSystem.getInfoAsync(target.uri);
    const artifact: MapArtifact = {
      id: spec.id,
      kind: source.kind,
      logicalKey: spec.basemapId,
      format: "mbtiles",
      sourceType: vector ? "vector" : "raster",
      styleVersion: source.styleVersion,
      path: target.path,
      bbox: [spec.bbox.west, spec.bbox.south, spec.bbox.east, spec.bbox.north],
      minzoom: zMin,
      maxzoom: spec.zMax,
      sizeBytes: info.exists ? (info.size ?? bytesDone) : bytesDone,
      downloadedAt: new Date().toISOString(),
      label: spec.label,
      groupId: spec.groupId,
      groupLabel: spec.groupLabel,
    };
    // Registry row FIRST, then drop the build-state marker. Finalizing first
    // opened a window in which the file had neither: listUnfinishedRegions
    // skips it (no build state), listArtifacts doesn't know it, and the Saved
    // storage total is computed from registry rows — so a process kill in
    // there turned a finished 17 MB region into invisible, unusable,
    // undeletable disk. This order can only ever leave the region listed
    // twice, which is visible and recoverable.
    // Unannounced until the file is closed and out of WAL: the NSW merge
    // attaches every save it hears of, which would fail the journal flip.
    await insertArtifact(artifact, { announce: false });
    try {
      await finalizeRegionMbtiles(target, gaps.size);
    } finally {
      await closeRegionMbtiles(target);
      notifyRegistryChanged();
    }

    // Now the WAL has been checkpointed into the file and the sidecars are
    // gone, so this is what the region actually costs the user. A failure to
    // re-stat leaves the placeholder rather than the job — the region is
    // downloaded and usable either way.
    const settled = await FileSystem.getInfoAsync(target.uri).catch(() => null);
    const settledSizeBytes = settled?.exists ? (settled.size ?? null) : null;
    if (settledSizeBytes != null && settledSizeBytes !== artifact.sizeBytes) {
      await setArtifactSize(spec.id, settledSizeBytes);
      artifact.sizeBytes = settledSizeBytes;
    }
    return { status: "ready", artifact, gaps: gaps.size, failed: dead };
  } catch (err) {
    await closeRegionMbtiles(target);
    // The file stays: it is a valid resume point, and a failed job is offered
    // as resumable rather than silently discarded.
    //
    // The message travels WITH the failure. `unknown` is the catch-all, and
    // detail holds the cause (such as SQLITE_BUSY) rather than relying on
    // `console.error` alone, which in a release build is a logcat line nobody
    // is attached to.
    console.error(err);
    return { status: "failed", code: "unknown", detail: failureDetail(err) };
  }
}
