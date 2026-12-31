// "View stats" for a recording made on another device: the same body as one
// made here, from the file. Mounted only while it is shown, so it reads the
// file then and holds nothing after.
import { useEffect, useMemo, useState } from "react";
import {
  computeTrackDetail,
  ELEVATION_TRACK_MAX_SAMPLES,
  t,
  toElevationLine,
  type TrackSeriesPoint,
  toElevationGpsFixes,
} from "@logjam/shared";

import { useElevationProfile } from "../map/useElevationProfile";
import type { MirrorMedia } from "../sync/mirrorStore";
import { readRecordingFile } from "./recordingFile";
import { TrackStatsBody } from "./TrackStatsBody";

const NO_LINE: [number, number][][] = [];
const NO_SERIES: TrackSeriesPoint[] = [];

export function RecordingFileStats({
  file,
  color,
}: {
  file: MirrorMedia;
  color: string;
}) {
  const [read, setRead] = useState<{
    series: TrackSeriesPoint[];
    failed: boolean;
  } | null>(null);
  const { id, filename } = file;
  const { durationMs, elevationGainM, elevationLossM, elevationSource } =
    file.metadata;
  // Whether it is here is only asked at the first read: reading it is what
  // brings it down, and must not start it over.
  const [localDisplayPath] = useState(file.localDisplayPath);
  useEffect(() => {
    let current = true;
    readRecordingFile({ id, filename, localDisplayPath }).then(
      (series) => {
        if (current) setRead({ series, failed: false });
      },
      (err: unknown) => {
        console.error(err);
        if (current) setRead({ series: NO_SERIES, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [id, filename, localDisplayPath]);
  const series = read?.series ?? NO_SERIES;
  const { detail, line, gpsFixes } = useMemo(
    () => ({
      detail:
        series.length === 0
          ? null
          : computeTrackDetail(series, { recordedMs: durationMs }),
      line: series.length === 0 ? NO_LINE : toElevationLine(series),
      gpsFixes: toElevationGpsFixes(series),
    }),
    [series, durationMs],
  );
  const { profile, loading } = useElevationProfile(line, {
    gpsFixes,
    maxSamples: ELEVATION_TRACK_MAX_SAMPLES,
    recorded: true,
  });
  return (
    <TrackStatsBody
      color={color}
      detail={detail}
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
