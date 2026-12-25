// "View stats" for a recording made on another device: the same body as one
// made here, from the file. Mounted only while it is shown, so it reads the
// file then and holds nothing after.
import { useEffect, useState } from "react";
import {
  computeTrackDetail,
  ELEVATION_TRACK_MAX_SAMPLES,
  t,
  toElevationLine,
  type TrackDetail,
} from "@logjam/shared";

import { useElevationProfile } from "../map/useElevationProfile";
import type { MirrorMedia } from "../sync/mirrorStore";
import { readRecordingFile } from "./recordingFile";
import { TrackStatsBody } from "./TrackStatsBody";

const NO_LINE: [number, number][][] = [];

export function RecordingFileStats({
  file,
  color,
}: {
  file: MirrorMedia;
  color: string;
}) {
  const [read, setRead] = useState<{
    detail: TrackDetail | null;
    line: [number, number][][];
    failed: boolean;
  } | null>(null);
  const { id, filename } = file;
  const { durationMs, elevationGainM, elevationLossM, elevationSource } =
    file.metadata;
  useEffect(() => {
    let current = true;
    readRecordingFile({ id, filename }).then(
      (series) => {
        if (!current) return;
        setRead({
          detail:
            series.length < 2
              ? null
              : computeTrackDetail(series, { recordedMs: durationMs }),
          line: toElevationLine(series),
          failed: false,
        });
      },
      (err: unknown) => {
        console.error(err);
        if (current) setRead({ detail: null, line: NO_LINE, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [id, filename, durationMs]);
  const { profile, loading } = useElevationProfile(read?.line ?? NO_LINE, {
    maxSamples: ELEVATION_TRACK_MAX_SAMPLES,
  });
  return (
    <TrackStatsBody
      color={color}
      detail={read?.detail ?? null}
      loading={read === null}
      elapsedMs={durationMs}
      demProfile={profile}
      demLoading={loading}
      storedClimb={
        elevationGainM === undefined || elevationLossM === undefined
          ? undefined
          : {
              gainM: elevationGainM,
              lossM: elevationLossM,
              source: elevationSource,
            }
      }
      emptyMessage={read?.failed ? t`Couldn't read that file.` : undefined}
    />
  );
}
