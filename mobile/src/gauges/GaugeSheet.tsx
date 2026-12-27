// A river gauge's last reading, drawn from `GAUGES` (shared/contracts): the
// level, the flow where the gauge has one, how old the reading is, the week as
// a chart, and the credit. Readings only; it never says what they mean.
import { Fragment, type ReactNode } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import {
  GAUGES,
  contractSectionKeys,
  formatGaugeFlow,
  formatGaugeLevel,
  gaugeAges,
  gaugeDisplayName,
  gaugeFileNote,
  gaugePageUrl,
  gaugeStats,
  gaugeWeekCharts,
  latestGaugeReading,
  type Gauge,
  type GaugeUnits,
  type SectionKeysOn,
  t,
} from "@logjam/shared";

import { hitSlop, makeStyles, muted, spacing } from "../theme";
import { BottomSheet, ProfileChart, StatGrid } from "../ui";

const DAY_FORMAT = new Intl.DateTimeFormat("en-AU", {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

type Props = {
  gauge: Gauge;
  attribution: string;
  generatedAt: string;
  units: GaugeUnits;
  now: number;
};

/** One drawing per contract section; `tsc` and gauges.test.ts hold the set. */
export const GAUGE_SECTIONS: Record<
  SectionKeysOn<typeof GAUGES, "gps">,
  (props: Props & { styles: ReturnType<typeof useStyles> }) => ReactNode
> = {
  reading: ({ gauge, units, now }) => {
    const latest = latestGaugeReading(gauge, now);
    return latest ? (
      <StatGrid stats={gaugeStats(gauge, latest, now, units)} />
    ) : null;
  },
  age: ({ gauge, generatedAt, now, styles }) => {
    const latest = latestGaugeReading(gauge, now);
    const note = gaugeFileNote(generatedAt, now);
    const line = latest ? gaugeAges(latest, now).line : GAUGES.copy.noRecent;
    const text = [line, note].filter(Boolean).join(" · ");
    return text ? <Text style={styles.note}>{text}</Text> : null;
  },
  graph: ({ gauge, units, now, styles }) => {
    const week = gaugeWeekCharts(gauge, latestGaugeReading(gauge, now));
    return week.length > 0 ? (
      <>
        <Text style={styles.title}>{GAUGES.copy.graph}</Text>
        {week.map(({ charted, series }) => (
          <ProfileChart
            key={charted}
            series={series}
            formatValue={(v) =>
              charted === "level"
                ? formatGaugeLevel(v, units)
                : formatGaugeFlow(v, units)
            }
            formatX={(x) => DAY_FORMAT.format(x)}
            hint={
              charted === "level"
                ? t`Level. Press or drag for readings.`
                : t`Flow. Press or drag for readings.`
            }
            accessibilityLabel={`${GAUGES.copy[charted]}, ${GAUGES.copy.graph.toLowerCase()}`}
          />
        ))}
      </>
    ) : null;
  },
  credit: ({ gauge, attribution, styles }) => {
    const pageUrl = gaugePageUrl(gauge);
    return (
      <>
        <Text style={styles.note}>{attribution || GAUGES.copy.credit}</Text>
        {pageUrl && (
          <Pressable
            accessibilityRole="link"
            hitSlop={hitSlop}
            onPress={() => void Linking.openURL(pageUrl)}
          >
            <Text style={styles.link}>{GAUGES.copy.viewOnSource}</Text>
          </Pressable>
        )}
      </>
    );
  },
};

/** The gauge's sections in a column: the sheet's body, and a place page's. */
export function GaugeBody(props: Props) {
  const styles = useStyles();
  return (
    <View style={styles.stack}>
      {contractSectionKeys(GAUGES, "gps").map((key) => (
        <Fragment key={key}>
          {GAUGE_SECTIONS[key]({ ...props, styles })}
        </Fragment>
      ))}
    </View>
  );
}

export function GaugeSheet({
  gauge,
  onClose,
  onTopChange,
  ...rest
}: Omit<Props, "gauge"> & {
  gauge: Gauge | null;
  onClose: () => void;
  onTopChange?: (top: number | null) => void;
}) {
  return (
    <BottomSheet
      visible={gauge !== null}
      onClose={onClose}
      onTopChange={onTopChange}
      title={gauge ? gaugeDisplayName(gauge.name) : GAUGES.title}
    >
      {gauge ? <GaugeBody {...rest} gauge={gauge} /> : null}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  stack: { gap: spacing(1.5) },
  note: { ...muted(theme, textRole.detail) },
  link: { ...muted(theme, textRole.detail), textDecorationLine: "underline" },
  title: { ...textRole.rowTitle, color: theme.text },
}));
