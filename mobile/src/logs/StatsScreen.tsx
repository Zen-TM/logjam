// Logbook stats — the retrospective half of the Logs tab.
//
// THE ONE QUESTION (shared/DESIGN.md §2): "am I getting out, and is it going
// anywhere?" Logs itself already answers "what have I done?" with a count, a
// spark and the list, so this screen must not lead with a trip count — it leads
// with DAYS OUT, which is the number the list cannot give you, and the sections
// under it are all about frequency, progression and ground covered.
//
// ONE COMPONENT, TWO SCOPES. `activity` null is the All screen; an activity tag
// (or `UNTAGGED_ACTIVITY`) is the drill-down. They share the hero, the range
// rail, the spark and the cadence line — a second screen would have duplicated
// all four and then drifted. What differs is what hangs underneath: All lists
// the activities and the ground covered, a drill-down opens up the attributes.
//
// EVERY NUMBER IS LOCAL. The mirror holds the trips, the places, the
// definitions and the tracks, so this screen works with no signal, on a guest
// account, in a canyon — and needs no endpoint. `computeLogbookStats` is shared
// with the API so a phone and a browser cannot disagree about a total.
//
// PRIVACY: place names appear ("most returned to", the best-of attributions) —
// the user's own data, on their own device, which the Logs list beside it
// already shows. Nothing is logged, and there is deliberately NO share or
// export affordance: a stats card is exactly the kind of thing that would
// broaden visibility by default.
import {
  Fragment,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, Text, View } from "react-native";
import {
  activityTalliesOverlap,
  activityTallySubtitle,
  computeLogbookStats,
  contractSectionKeys,
  fieldStatDisplay,
  logbookActivityLabel,
  logbookRanges,
  plural,
  STATS,
  statsCadence,
  statsEmptyActivityBody,
  statsHeadline,
  statsHeroTitle,
  statsMostReturnedLine,
  statsPlaceAttributesTitle,
  statsSpark,
  statsUnderActivitiesNote,
  tripYear,
  UNTAGGED_ACTIVITY,
  type FieldStat,
  type LogbookRange,
  logbookRangeById,
  type LogbookStats,
  type SectionKeysOn,
  t,
} from "@logjam/shared";

import { useFieldDefs } from "../customFields/useFieldDefs";
import { readPref, writePref } from "../prefsDb";
import {
  useMirrorPlaces,
  useMirrorPlaceTypes,
  useMirrorTrips,
} from "../sync/useSyncQueries";
import { useTracks } from "../tracks/useTracks";
import { spacing, makeStyles, useTheme, muted } from "../theme";
import {
  ActivitySpark,
  Chip,
  EmptyState,
  Hero,
  Meter,
  Row,
  ScreenScroll,
  SectionHeader,
  StatGrid,
} from "../ui";
import { onFootStats } from "./onFootStats";
import { tripTypeMeta } from "./tripTypeMeta";

const copy = STATS.copy;

const RANGE_PREF_KEY = "logbookStatsRange";

export function StatsScreen({
  activity = null,
  onBack,
  backLabel,
  onOpenActivity,
}: {
  activity?: string | null;
  onBack: () => void;
  backLabel: string;
  onOpenActivity: (activity: string) => void;
}) {
  const styles = useStyles();

  const tripsQuery = useMirrorTrips();
  const placesQuery = useMirrorPlaces();
  const placeTypesQuery = useMirrorPlaceTypes();
  const { defs: tripDefs } = useFieldDefs("tripLog");
  const { defs: placeDefs } = useFieldDefs("place");
  const { tracks } = useTracks();

  const trips = useMemo(() => tripsQuery.data ?? [], [tripsQuery.data]);
  const places = useMemo(() => placesQuery.data ?? [], [placesQuery.data]);
  const placeTypes = useMemo(
    () => placeTypesQuery.data ?? [],
    [placeTypesQuery.data],
  );

  // The rail is derived from the data: one pill per season the user actually
  // has, which is what makes a scrolling rail earn its scroll.
  const ranges = useMemo(
    // Both ends: a year can hold only the last days of a trip.
    () =>
      logbookRanges(
        trips.flatMap((trip) => [
          tripYear(trip.date),
          tripYear(trip.endDate ?? trip.date),
        ]),
      ),
    [trips],
  );
  // Remembered per install rather than per screen: a drill-down is a pushed
  // screen with its own state, and having it silently reset the window the
  // numbers are read in would make the two screens disagree on screen.
  // The id, not the label: the label is in the language of the day.
  const [rangeId, setRangeIdState] = useState(() => readPref(RANGE_PREF_KEY));
  const setRangeId = useCallback((id: string) => {
    setRangeIdState(id);
    writePref(RANGE_PREF_KEY, id);
  }, []);
  const range: LogbookRange = logbookRangeById(ranges, rangeId);

  const stats = useMemo(
    () =>
      computeLogbookStats({
        trips: trips.map((trip) => ({
          id: trip.id,
          date: trip.date,
          endDate: trip.endDate,
          types: trip.types,
          places: trip.places,
          customFields: trip.customFields,
        })),
        places: places.map((place) => ({
          id: place.id,
          name: place.name,
          placeTypeId: place.placeTypeId,
          fieldValues: place.fieldValues,
          owned: place.syncRole === "owner",
        })),
        tripDefs,
        placeDefs,
        placeTypes: placeTypes.map((type) => ({
          id: type.id,
          name: type.name,
          color: type.color,
        })),
        from: range.from,
        to: range.to,
        activity,
      }),
    [trips, places, tripDefs, placeDefs, placeTypes, range, activity],
  );

  // `data == null` rather than `loading`: that flag is false once the FIRST
  // sync of the process has happened, so a screen pushed later renders with no
  // rows for a frame — long enough to flash "nothing logged in here yet" over a
  // logbook with existing trips in it.
  const reading = tripsQuery.data == null || placesQuery.data == null;

  const title = activity
    ? logbookActivityLabel(activity)
    : statsHeroTitle(stats.days);

  const showing = stats.days > 0;
  // Exhaustive by type: a section the contract names and this screen does not
  // draw, or the reverse, fails `tsc` (`STATS`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof STATS, "gps">,
    () => ReactNode
  > = {
    hero: () => (
      <Hero
        title={title}
        titleNumberOfLines={2}
        onBack={onBack}
        backLabel={backLabel}
      >
        {/* The rail is part of the hero rather than the scroll: it is the frame
              every number below is read in, and a window control that scrolls
              away leaves the reader unsure what they are looking at. */}
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.rail}
        >
          {ranges.map((entry) => (
            <Chip
              key={entry.id}
              label={entry.label}
              active={entry.id === range.id}
              onPress={() => setRangeId(entry.id)}
            />
          ))}
        </ScrollView>
      </Hero>
    ),
    spark: () => <Spark stats={stats} range={range} activity={activity} />,
    headline: () => (
      <Headline
        stats={stats}
        activity={activity}
        bounded={range.from != null || range.to != null}
      />
    ),
    activities: () =>
      activity ? null : (
        <Activities stats={stats} onOpenActivity={onOpenActivity} />
      ),
    placesVisited: () => (activity ? null : <PlacesVisited stats={stats} />),
    onFoot: () => (activity ? null : <OnFoot tracks={tracks} range={range} />),
    attributes: () => <AttributeSections stats={stats} tripOnly={!activity} />,
  };
  const keys = contractSectionKeys(STATS, "gps");

  return (
    <View style={styles.screen}>
      {sections.hero()}

      {showing ? (
        <ScreenScroll>
          {keys
            .filter((key) => key !== "hero")
            .map((key) => (
              <Fragment key={key}>{sections[key]()}</Fragment>
            ))}
        </ScreenScroll>
      ) : (
        <EmptyState
          title={reading ? copy.loading : copy.emptyTitle}
          hint={
            reading
              ? undefined
              : activity
                ? statsEmptyActivityBody(logbookActivityLabel(activity))
                : copy.emptyBody
          }
        />
      )}
    </View>
  );
}

// ── Blocks ─────────────────────────────────────────────────────────────

/**
 * The spark and its cadence lines. Which axis it draws and every sentence under
 * it are `statsSpark` and `statsCadence` in `@logjam/shared`, which Logjam Web's
 * Stats reads too.
 */
function Spark({
  stats,
  range,
  activity,
}: {
  stats: LogbookStats;
  range: LogbookRange;
  activity: string | null;
}) {
  const styles = useStyles();

  const { buckets } = statsSpark(stats, range);
  const { busiest, lines } = statsCadence(stats, activity);

  return (
    <View style={styles.block}>
      <ActivitySpark buckets={buckets} caption={busiest} />
      {lines.map((line) => (
        <Text key={line} style={styles.caption}>
          {line}
        </Text>
      ))}
    </View>
  );
}

function Headline({
  stats,
  activity,
  bounded,
}: {
  stats: LogbookStats;
  activity: string | null;
  /** True when a range pill narrower than "All time" is selected. */
  bounded: boolean;
}) {
  const styles = useStyles();

  // Every label says what it counts (`statsHeadline` has the reasons).
  return (
    <View style={styles.block}>
      <StatGrid stats={statsHeadline(stats, activity, bounded)} />
    </View>
  );
}

function Activities({
  stats,
  onOpenActivity,
}: {
  stats: LogbookStats;
  onOpenActivity: (activity: string) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  if (stats.activityTallies.length === 0) return null;
  const multiTagged = activityTalliesOverlap(stats);
  return (
    <View style={styles.section}>
      <SectionHeader title={copy.byActivity} />
      {stats.activityTallies.map((tally) => {
        const meta = tripTypeMeta(
          tally.type === UNTAGGED_ACTIVITY ? null : tally.type,
          theme,
        );
        return (
          <Row
            key={tally.type}
            icon={meta.icon}
            hue={meta.hue}
            title={logbookActivityLabel(tally.type)}
            subtitle={activityTallySubtitle(tally)}
            chevron
            onPress={() => onOpenActivity(tally.type)}
          />
        );
      })}
      {/* Load-bearing, not decoration: a trip tagged twice is counted under both
          tags, so without this the rows visibly out-sum the trip tile above and
          read as a bug. */}
      {multiTagged ? (
        <Text style={styles.caption}>{copy.multiTagged}</Text>
      ) : null}
    </View>
  );
}

/**
 * How much of the library the trips in range actually reached — "Places" alone
 * leaves the reader guessing whether the bar is places stored or places been to.
 * The row reads "29 of 31", so the header only has to name the verb.
 */
function PlacesVisited({ stats }: { stats: LogbookStats }) {
  const styles = useStyles();

  if (stats.completion.length === 0) return null;
  return (
    <View style={styles.section}>
      <SectionHeader title={copy.placesVisited} />
      <View style={styles.completion}>
        {stats.completion.map((entry) => (
          <View key={entry.typeId} style={styles.meterRow}>
            <View style={styles.meterLabels}>
              <Text style={styles.meterName}>{entry.name}</Text>
              <Text
                style={styles.meterValue}
              >{t`${entry.logged} of ${entry.total}`}</Text>
            </View>
            <Meter
              segments={[
                { label: entry.name, value: entry.logged, hue: entry.color },
              ]}
              total={entry.total}
              legend={false}
            />
          </View>
        ))}
        {stats.mostReturned ? (
          <Text style={styles.cadence}>
            {statsMostReturnedLine(
              stats.mostReturned.name,
              stats.mostReturned.trips,
            )}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Recordings, and the caption is not optional.
 *
 * A `Track` carries no trip or place id — a finished recording is serialised to
 * a standalone media row and nothing links it to the trip it was recorded on —
 * so these kilometres are a PARALLEL record of the same days, not a breakdown
 * of the trips above. Presenting them without saying so invites the reader to
 * divide one by the other.
 */
function OnFoot({
  tracks,
  range,
}: {
  tracks: {
    startedAt: string;
    distanceM: number;
    durationMs: number;
    elevationGainM: number;
  }[];
  range: LogbookRange;
}) {
  const styles = useStyles();

  // A recording with no distance has nothing to say — an armed-and-cancelled
  // recorder would otherwise render a grid of zeros, the same reason
  // `TrackStatsBody` omits a cell rather than showing 0.
  const inRange = tracks.filter((track) => {
    if (!(track.distanceM > 0)) return false;
    // `startedAt` is a real instant, unlike a trip's date-only value, so its
    // calendar day is the LOCAL one — the day the user would say they recorded
    // it on.
    const started = new Date(track.startedAt);
    const key = `${started.getFullYear()}-${`${started.getMonth() + 1}`.padStart(2, "0")}-${`${started.getDate()}`.padStart(2, "0")}`;
    if (range.from && key < range.from) return false;
    if (range.to && key > range.to) return false;
    return true;
  });
  if (inRange.length === 0) return null;

  const distanceM = inRange.reduce((sum, track) => sum + track.distanceM, 0);
  const durationMs = inRange.reduce((sum, track) => sum + track.durationMs, 0);
  const ascentM = inRange.reduce((sum, track) => sum + track.elevationGainM, 0);
  const longest = inRange.reduce((top, track) =>
    track.distanceM > top.distanceM ? track : top,
  );

  return (
    <View style={styles.section}>
      <SectionHeader title={copy.onFoot} />
      <StatGrid
        stats={onFootStats({
          distanceM,
          durationMs,
          ascentM,
          longestM: longest.distanceM,
        })}
      />
      <Text style={styles.caption}>
        {plural(
          inRange.length,
          "from # recording on this phone — recordings aren't linked to trips, so these are the same days seen another way",
          "from # recordings on this phone — recordings aren't linked to trips, so these are the same days seen another way",
        )}
      </Text>
    </View>
  );
}

/**
 * The generic half: every attribute the user has answered, rendered by the
 * SHAPE of its definition rather than by its name. A bounded number is a rating
 * and gets a distribution; an open one is a quantity and gets a total; a yes/no
 * gets a count; a short vocabulary gets its tally. Nothing here knows what a
 * canyon is.
 *
 * PLACE attributes are grouped by the type of place they belong to. A canyoning
 * trip that also stopped at a campsite carries the campsite's fields too, which
 * is correct and unavoidable — so "Capacity" sitting under "Longest pitch" is
 * not a fault to fix but a fact to LABEL, and the type heading is the label.
 */
function AttributeSections({
  stats,
  tripOnly = false,
}: {
  stats: LogbookStats;
  tripOnly?: boolean;
}) {
  const styles = useStyles();

  const groups = tripOnly ? [] : stats.placeFieldStats;
  const underActivities = stats.tripFieldsUnderActivities;
  if (
    groups.length === 0 &&
    stats.tripFieldStats.length === 0 &&
    underActivities === 0
  ) {
    return null;
  }
  return (
    <View style={styles.section}>
      {groups.map((group) => (
        <View key={group.typeId} style={styles.section}>
          <SectionHeader title={statsPlaceAttributesTitle(group.name)} />
          {group.stats.map((entry) => (
            <AttributeStat key={`${group.typeId}:${entry.key}`} stat={entry} />
          ))}
        </View>
      ))}
      {stats.tripFieldStats.length > 0 || underActivities > 0 ? (
        <View style={styles.section}>
          <SectionHeader title={copy.tripAttributes} />
          {stats.tripFieldStats.map((entry) => (
            <AttributeStat key={`trip:${entry.key}`} stat={entry} />
          ))}
          {/* Load-bearing, like the multi-tag caption: an attribute scoped to
              one activity is summarised on that activity's screen only, so
              without this it reads as having vanished from the logbook. */}
          {underActivities > 0 ? (
            <Text style={styles.caption}>
              {statsUnderActivitiesNote(underActivities)}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * EVERY attribute is a `Row`, distribution or not.
 *
 * `Card` and `Row` differ by four points of corner radius and by whether the
 * parent supplies a gap, which would leave a mixed list unevenly spaced.
 * `Row`'s `footer` slot exists for exactly this: full-width content pinned
 * under the row's own line, inside the same card.
 */
function AttributeStat({ stat }: { stat: FieldStat }) {
  // What a stat of each shape says — and why a quantity has no total — is
  // `fieldStatDisplay` in `@logjam/shared`, which Logjam Web reads too.
  const display = fieldStatDisplay(stat);
  return (
    <Row
      title={stat.label}
      titleNumberOfLines={1}
      subtitle={display.subtitle}
      right={
        display.metric ? (
          <RowMetric
            value={display.metric.value}
            suffix={display.metric.suffix}
          />
        ) : undefined
      }
      footer={
        display.buckets ? (
          <ActivitySpark
            buckets={display.buckets.map((bucket) => ({
              label: `${bucket.value}`,
              count: bucket.count,
            }))}
            caption={display.caption}
          />
        ) : undefined
      }
    />
  );
}

/** A number with a dimmed unit beside it. A bare figure on the right edge
 *  reads as disconnected from the words explaining it — this puts the word that
 *  names it in the same breath, and lets the subtitle be about something else. */
function RowMetric({ value, suffix }: { value: string; suffix: string }) {
  const styles = useStyles();

  return (
    <View style={styles.metric}>
      <Text style={styles.rowValue}>{value}</Text>
      <Text style={styles.metricSuffix}>{suffix}</Text>
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  screen: { flex: 1, backgroundColor: theme.page },
  // `ScreenScroll` gaps its own direct children; a section wrapping several
  // rows has to repeat that or its rows sit flush against each other.
  section: { gap: spacing(1) },
  metric: { flexDirection: "row", alignItems: "baseline", gap: spacing(0.5) },
  metricSuffix: { ...muted(theme, textRole.detail) },
  rail: { flexDirection: "row", gap: spacing(0.5), paddingRight: spacing(2) },
  block: { marginTop: spacing(1) },
  caption: {
    ...muted(theme, textRole.meta),
    marginTop: spacing(0.5),
  },
  cadence: {
    ...muted(theme, textRole.detail),
    marginTop: spacing(0.25),
  },
  rowValue: { ...textRole.rowTitle, color: theme.text },
  // Read-only, so it sits on the page: a card fill would say "press me".
  completion: { gap: spacing(1) },
  meterRow: { marginBottom: spacing(1) },
  meterLabels: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: spacing(0.5),
  },
  meterName: { ...textRole.detail, color: theme.text },
  meterValue: { ...muted(theme, textRole.meta) },
}));
