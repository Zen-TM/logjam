// Download files and media, in a plan's hero: priced before it runs ("14 files,
// 230 MB"), a progress row while it runs (mobile/DESIGN.md §4: long work is a
// progress card), and Downloaded, beside "Updated …", once every file the plan points
// at is on the phone. A plan that gained files since keeps its stamp but
// offers the rest. The run is `planDownloads.ts`'s, so it outlives this row.
// The same files come unasked before a trip (`plansCache.ts`), quietly; until
// they are here, a plan starting soon says so. The map for the plan's area is
// never fetched unasked: it is offered, as the region download.
import { useEffect, useState } from "react";
import { View } from "react-native";
import {
  formatBytes,
  planCountsLabel,
  t,
  todayDateKey,
  TRIP_PLAN_OFFLINE,
  tripPlanStartsSoon,
} from "@logjam/shared";

import { unavailableReasonText } from "../auth/capabilities";
import { spacing } from "../theme";
import { Row, StatusPill } from "../ui";
import { startPlanDownload, usePlanDownload } from "./planDownloads";
import {
  missingPlanFiles,
  openablePlanMedia,
  planFiles,
  type PlanFile,
} from "./planFiles";
import { useMapArtifacts } from "../offline/useMapArtifacts";
import { onMirrorChanged } from "../sync/syncDb";
import { planBbox, planMapSaved } from "./planMap";
import { planForUrls, type CachedPlan } from "./plansCache";

/** Moves when the cache says something changed: a file opened or saved on its
 *  own has landed on the phone (`planFileOnPhone`). */
function useFilesMoved(): number {
  const [moved, setMoved] = useState(0);
  useEffect(() => onMirrorChanged(() => setMoved((n) => n + 1)), []);
  return moved;
}

/** Which files of the plan are not on the phone, read again as a run ends or
 *  a file lands; null until read. */
function useMissingFiles(plan: CachedPlan["plan"], running: boolean) {
  const [missing, setMissing] = useState<PlanFile[] | null>(null);
  const moved = useFilesMoved();
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = await missingPlanFiles(plan.id, planFiles(plan));
      if (!cancelled) setMissing(next);
    })().catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [plan, running, moved]);
  return missing;
}

/** The state of the download, in the plan's hero: the progress row while it
 *  runs, then Downloaded, or for a trip starting soon that it isn't. Starting one is `PlanDownloadRows`, on the
 *  plan's ⋯. */
export function PlanDownload({ cached }: { cached: CachedPlan }) {
  const { plan } = cached;
  const progress = usePlanDownload(plan.id);
  const missing = useMissingFiles(plan, progress !== null);
  const { drawnArtifacts } = useMapArtifacts();

  if (progress)
    return (
      // Its own line in the hero's wrapping row, beside nothing.
      <View style={{ width: "100%" }}>
        <Row
          icon="saveOffline"
          title={TRIP_PLAN_OFFLINE.downloading}
          subtitle={[
            t`${formatBytes(progress.done)} of ${formatBytes(progress.total)}.`,
            TRIP_PLAN_OFFLINE.downloadKeepOpen,
          ].join(" ")}
          progress={progress.total > 0 ? progress.done / progress.total : 0}
        />
      </View>
    );
  if (!missing) return null;
  if (missing.length > 0)
    return tripPlanStartsSoon(plan, todayDateKey()) ? (
      <StatusPill label={TRIP_PLAN_OFFLINE.filesMissing} tone="outline" />
    ) : null;
  if (!cached.downloadedAt) return null;
  const bbox = planBbox(plan);
  const mapSaved = bbox !== null && planMapSaved(bbox, drawnArtifacts);
  return (
    // Beside "Updated …" in the hero (a downloaded plan keeps itself current,
    // so the stamp's own age says nothing more).
    <>
      <StatusPill
        label={TRIP_PLAN_OFFLINE.downloaded}
        tone="muted"
        icon="saveOffline"
      />
      {mapSaved ? (
        <StatusPill
          label={TRIP_PLAN_OFFLINE.mapDownloaded}
          tone="muted"
          icon="map"
        />
      ) : null}
    </>
  );
}

/** On the page of a plan starting soon: its area has no saved offline map, and
 *  a press saves one. Nothing until the phone's saves are read, so it can't
 *  flash. */
export function PlanMapPrompt({
  plan,
  online,
  onDownloadMap,
}: {
  plan: CachedPlan["plan"];
  online: boolean;
  onDownloadMap: (bbox: [number, number, number, number]) => void;
}) {
  const { drawnArtifacts, loaded } = useMapArtifacts();
  const bbox = planBbox(plan);
  if (
    !loaded ||
    !bbox ||
    !tripPlanStartsSoon(plan, todayDateKey()) ||
    planMapSaved(bbox, drawnArtifacts)
  )
    return null;
  return (
    <View style={{ paddingTop: spacing(1) }}>
      <Row
        icon="map"
        title={TRIP_PLAN_OFFLINE.mapMissing}
        subtitle={
          online
            ? TRIP_PLAN_OFFLINE.downloadMap
            : unavailableReasonText("needs-connection")
        }
        disabled={!online}
        onPress={() => onDownloadMap(bbox)}
      />
    </View>
  );
}

/** The plan's ⋯ rows that start work: Download files and media, priced before
 *  it runs ("14 files, 230 MB"), or what a downloaded plan lacks (a plan that
 *  gained files since offers the rest), and the map for its area. Draws
 *  nothing while a run is going: the hero shows that. */
export function PlanDownloadRows({
  cached,
  online,
  onDownloadMap,
  onStarted,
}: {
  cached: CachedPlan;
  online: boolean;
  onDownloadMap: (bbox: [number, number, number, number]) => void;
  /** A row was pressed: the sheet holding them closes. */
  onStarted: () => void;
}) {
  const { plan } = cached;
  const running = usePlanDownload(plan.id) !== null;
  const missing = useMissingFiles(plan, running);
  const { drawnArtifacts } = useMapArtifacts();
  if (running || missing === null) return null;
  const reason = online ? undefined : unavailableReasonText("needs-connection");

  const bbox = planBbox(plan);
  const bytes = missing.reduce((sum, file) => sum + file.sizeBytes, 0);
  const price = planCountsLabel(
    { files: missing.length },
    missing.length > 0 ? formatBytes(bytes) : undefined,
  );
  return (
    <>
      {cached.downloadedAt && missing.length === 0 ? null : (
        <Row
          icon="saveOffline"
          title={TRIP_PLAN_OFFLINE.download}
          subtitle={reason ?? (price || undefined)}
          disabled={!online}
          onPress={() => {
            onStarted();
            void startPlanDownload(plan.id);
          }}
        />
      )}
      {!bbox || planMapSaved(bbox, drawnArtifacts) ? null : (
        <Row
          icon="map"
          title={TRIP_PLAN_OFFLINE.downloadMap}
          subtitle={reason}
          disabled={!online}
          onPress={() => {
            onStarted();
            onDownloadMap(bbox);
          }}
        />
      )}
    </>
  );
}

/** Which of these files of a plan are on the phone, read again as a download
 *  ends or a file lands. `files` is memoised by the caller. */
export function usePlanFilesOnPhone(
  planId: string,
  files: readonly PlanFile[],
): ReadonlySet<string> {
  const running = usePlanDownload(planId) !== null;
  const moved = useFilesMoved();
  const [onPhone, setOnPhone] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    void missingPlanFiles(planId, files)
      .then((missing) => {
        if (cancelled) return;
        const absent = new Set(missing.map((file) => file.id));
        setOnPhone(
          new Set(
            files.filter((file) => !absent.has(file.id)).map((file) => file.id),
          ),
        );
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [planId, files, running, moved]);
  return onPhone;
}

/** The files to open these from. A URL from a copy fetched long ago may have
 *  expired, so the plan is fetched again first (`planForUrls`); downloaded
 *  files, or offline, need nothing. */
async function filesForOpening(
  planId: string,
  ids: readonly string[],
  files: readonly PlanFile[],
  onPhone: ReadonlySet<string>,
  online: boolean,
): Promise<readonly PlanFile[]> {
  if (!online || ids.every((id) => onPhone.has(id))) return files;
  return planFiles(await planForUrls(planId));
}

/** The media that opens now, each with where it opens from. */
export async function openPlanMedia<T extends { id: string }>(
  planId: string,
  items: readonly T[],
  files: readonly PlanFile[],
  onPhone: ReadonlySet<string>,
  online: boolean,
) {
  const ids = items.map((item) => item.id);
  const fresh = await filesForOpening(planId, ids, files, onPhone, online);
  return openablePlanMedia(planId, items, fresh, onPhone, online);
}
