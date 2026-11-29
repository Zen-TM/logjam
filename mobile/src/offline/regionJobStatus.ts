// When is a region download "done with", and when may a screen let the user go?
//
// `Done` is gated on jobs being settled, not just `ready` or `failed`: the queue
// parks jobs as `paused` for four reasons and deliberately auto-resumes only two
// of them (`background`, `connectivity`). A job halted by a provider 403/429 parks
// as `paused("provider-backoff")` and will not auto-resume; leaving Done disabled
// would trap the user on a dead end whose only exit deletes the tiles
// (regionJobStatus.test.ts).
//
// The file is a lossless checkpoint and the region is offered again in the
// layers sheet's Unfinished list, so leaving a stalled job is safe — it just
// must not be called "saved".
import {
  formatScaleStep,
  layerIn,
  REGIONS,
  soleRegion,
  t,
  type Region,
} from "@logjam/shared";
import type { RegionJob } from "./regionDownloadQueue";
import type { RegionFailureCode } from "./regionTileDownload";

/** Finished, one way or the other. A failure is a finished download too. */
export function isJobFinished(job: RegionJob): boolean {
  return job.state.kind === "ready" || job.state.kind === "failed";
}

/**
 * Parked for a reason nothing in the app will clear on its own — the user's own
 * decision, or the politeness envelope's. Neither is ours to overturn (see
 * `resumeJobsPausedBy`), so waiting on one is waiting forever.
 */
export function isJobStalled(job: RegionJob): boolean {
  return (
    job.state.kind === "paused" &&
    (job.state.reason === "user" || job.state.reason === "provider-backoff")
  );
}

/**
 * Is another attempt at this failure worth offering?
 *
 * `region-rejected` is THIS AREA refused (outside the archive; a job that
 * failed under the old API clip may also hold its over-the-cap refusal), and `source-unavailable` an archive that is missing or not served by
 * range, which stays so until an operator fixes it — Resume on
 * either repeats the same failure and teaches the user the button is a lie.
 * Everything else (a dropped connection, a locked database, a batch of tiles
 * that wouldn't load) is worth another go against the partial file, which is a
 * lossless checkpoint.
 */
export function isRetryableFailure(code: RegionFailureCode): boolean {
  return code !== "region-rejected" && code !== "source-unavailable";
}

/**
 * Why this area was refused: the old API clip's own sentence, as it is
 * (shared/DESIGN.md §11), or one of two codes, which the phone's own clip
 * uses and a job that failed before the phone kept the sentence holds. The
 * code `outside-nsw` is what jobs on phones already hold; it means outside
 * every region's archive. The sentence names the region while one has
 * terrain, and says so without a name when several do (`regionJobStatus.test.ts`).
 */
export function regionRejectedLine(
  detail: string | undefined,
  regions: readonly Region[] = REGIONS,
): string {
  // The retired API clip's 40 km edge, frozen in jobs that failed under it;
  // not the phone's area cap (`MAX_REGION_AREA_KM2`).
  if (detail === "too-large")
    return t`Pick a smaller area — up to ${formatScaleStep(40_000)} across.`;
  if (detail === "outside-nsw" || !detail) {
    const only = soleRegion(
      regions.filter((region) => layerIn(region, "heights") !== null),
    );
    return only
      ? t`Pick an area inside ${only.name}.`
      : t`Pick an area inside a region Logjam covers.`;
  }
  return detail;
}

/**
 * Why a clip's archive couldn't be read. A sharpened area's (`detail`
 * "sharpened-area") was read through a presigned URL that lasts 24 h, or the
 * area was deleted: saving the area again fetches it while the account still
 * lists it. Any other is an archive missing from the CDN, which no retry
 * fixes.
 */
export function sourceUnavailableLine(detail: string | undefined): string {
  return detail === "sharpened-area"
    ? t`This sharpened area's link expired, or the area was deleted. Saving the area again fetches it if it's still there.`
    : t`Logjam couldn't prepare this map right now. Other maps still work.`;
}

/** Nothing more will happen unless the user asks — the "may I leave?" gate. */
export function isJobSettled(job: RegionJob): boolean {
  return isJobFinished(job) || isJobStalled(job);
}

/**
 * Pause is offered on the tile-pyramid task only: a clip's runner
 * (regionDownloads.ts) stops for a cancel, not a pause (regionJobStatus.test.ts).
 */
export function canPause(job: RegionJob): boolean {
  return job.spec.taskKind === "tile-pyramid";
}
