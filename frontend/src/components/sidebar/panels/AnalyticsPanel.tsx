import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  activityTalliesOverlap,
  activityTallySubtitle,
  computeLogbookStats,
  contractSectionKeys,
  fieldStatDisplay,
  logbookActivityLabel,
  logbookRanges,
  STATS,
  statsCadence,
  statsEmptyActivityBody,
  statsHeadline,
  statsHeroTitle,
  statsMostReturnedLine,
  statsPlaceAttributesTitle,
  statsSpark,
  statsTruncatedNote,
  statsUnderActivitiesNote,
  tripYear,
  UNTAGGED_ACTIVITY,
  type FieldStat,
  type LoadState,
  type LogbookRange,
  logbookRangeById,
  type LogbookStats,
  type ScopedCustomFieldDef,
  type SectionKeysOn,
  type StatsSpark,
  formatLongMonthYear,
  rich,
  t,
} from "@logjam/shared";

const copy = STATS.copy;
import type { TPlace, TPlaceType, TTripLog } from "../../../placeUtils";
import { useStoredState } from "../../../useStoredState";
import {
  ActivitySpark,
  ChipRail,
  EmptyState,
  Hero,
  IconTile,
  ProgressBar,
  Row,
  SectionHeader,
  StatGrid,
  type SparkBucket,
  Icon,
  ListBody,
} from "../../../ui";
import { Rich } from "../../../ui/rich";
import { placeTypeLucideIcon } from "./placeTypeIcon";
import { tripTypeLook } from "./tripTypeIcon";
import classes from "./AnalyticsPanel.module.css";

/** Each bar named in full for assistive tech: an initial read aloud says nothing. */
function namedBuckets(spark: StatsSpark): SparkBucket[] {
  return spark.buckets.map((bucket, index) => ({
    ...bucket,
    name:
      spark.axis === "year"
        ? `${spark.firstYear + index}`
        : formatLongMonthYear({ month: index, year: spark.year }),
  }));
}

/**
 * Stats: "how much, and of what?" (Logjam GPS's `StatsScreen`). The hero leads
 * with DAYS OUT, the number the Logs list cannot give; a rail picks the window
 * every number below is read in. An activity row opens that activity in place,
 * with a back arrow in the hero. Every number is `computeLogbookStats` over the
 * loaded trips and every sentence the shared presentation helpers, so the phone
 * and the browser cannot disagree.
 *
 * Logjam GPS's "On foot" section is absent: it reads recordings on that phone,
 * which Logjam Web does not have.
 */
function AnalyticsPanel({
  onBack,
  tripLogs,
  tripLogsTotal,
  state,
  error,
  onRetry,
  places,
  customFieldDefs,
  placeCustomFieldDefs,
  placeTypes,
}: {
  /** Back to the logbook this page opened from. */
  onBack: () => void;
  tripLogs: TTripLog[];
  tripLogsTotal: number | null;
  state: LoadState;
  error: string | null;
  onRetry: () => void;
  /** The user's own places: `GET /places`, never the shared list. */
  places: TPlace[];
  customFieldDefs: ScopedCustomFieldDef[];
  placeCustomFieldDefs: ScopedCustomFieldDef[];
  placeTypes: TPlaceType[];
}) {
  const [activity, setActivity] = useState<string | null>(null);
  // Remembered like a preference, as on the phone: the window numbers are read
  // in should not reset every visit.
  // The id, not the label: the label is in the language of the day.
  const [rangeId, setRangeId] = useStoredState<string | null>(
    "logjam.logbookStatsRange",
    null,
  );
  const rootRef = useRef<HTMLDivElement>(null);

  const ranges = useMemo(
    // Both ends: a year can hold only the last days of a trip.
    () =>
      logbookRanges(
        tripLogs.flatMap((trip) => [
          tripYear(trip.date),
          tripYear(trip.endDate ?? trip.date),
        ]),
      ),
    [tripLogs],
  );
  const range: LogbookRange = logbookRangeById(ranges, rangeId);

  const stats = useMemo(
    () =>
      computeLogbookStats({
        trips: tripLogs.map((trip) => ({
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
          owned: true,
        })),
        tripDefs: customFieldDefs,
        placeDefs: placeCustomFieldDefs,
        placeTypes: placeTypes.map((type) => ({
          id: type.id,
          name: type.name,
          color: type.color,
        })),
        from: range.from,
        to: range.to,
        activity,
      }),
    [
      tripLogs,
      places,
      customFieldDefs,
      placeCustomFieldDefs,
      placeTypes,
      range,
      activity,
    ],
  );

  // Focus follows the step: into the activity, onto the back arrow; back out,
  // onto the row that was opened. Both are gone from the page otherwise.
  const openActivity = (type: string, index: number) => {
    setActivity(type);
    requestAnimationFrame(() =>
      rootRef.current?.querySelector<HTMLElement>("header button")?.focus(),
    );
    lastOpened.current = index;
  };
  const lastOpened = useRef(0);
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>("header button")?.focus();
  }, []);
  const closeActivity = () => {
    setActivity(null);
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector<HTMLElement>(
          `[data-activity-index="${lastOpened.current}"] button`,
        )
        ?.focus(),
    );
  };

  const loaded = state === "ready";
  const title = !loaded
    ? STATS.title
    : activity
      ? logbookActivityLabel(activity)
      : statsHeroTitle(stats.days);

  const status = (
    <ListBody
      state={state}
      loadingLabel={copy.loading}
      error={error}
      onRetry={onRetry}
      empty={
        stats.days === 0 ? (
          <EmptyState
            icon="stats"
            title={copy.emptyTitle}
            body={
              activity
                ? statsEmptyActivityBody(logbookActivityLabel(activity))
                : copy.emptyBody
            }
          />
        ) : null
      }
    >
      {null}
    </ListBody>
  );

  const showing = loaded && stats.days > 0;
  // Exhaustive by type: a section the contract names and this panel does not
  // draw, or the reverse, fails `tsc` (`STATS`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof STATS, "web">,
    () => ReactNode
  > = {
    hero: () => (
      <>
        <Hero
          title={title}
          onBack={activity ? closeActivity : onBack}
          backLabel={activity ? copy.backToActivities : t`Back to Trips`}
        />
        {tripLogs.length > 0 && (
          <div className={classes.rails}>
            <ChipRail
              label={t`Period`}
              options={ranges.map((entry) => ({
                value: entry.id,
                label: entry.label,
              }))}
              value={range.id}
              onChange={setRangeId}
            />
          </div>
        )}
      </>
    ),
    truncated: () =>
      tripLogsTotal != null && tripLogsTotal > tripLogs.length ? (
        <p className={classes.caption}>
          {statsTruncatedNote(tripLogs.length, tripLogsTotal)}
        </p>
      ) : null,
    spark: () => <SparkBlock stats={stats} range={range} activity={activity} />,
    headline: () => (
      <StatGrid
        stats={statsHeadline(
          stats,
          activity,
          range.from != null || range.to != null,
        )}
      />
    ),
    activities: () =>
      activity ? null : <Activities stats={stats} onOpen={openActivity} />,
    placesVisited: () =>
      activity ? null : <PlacesVisited stats={stats} placeTypes={placeTypes} />,
    attributes: () => <AttributeSections stats={stats} tripOnly={!activity} />,
  };
  const keys = contractSectionKeys(STATS, "web");
  const render = (key: (typeof keys)[number]) => (
    <Fragment key={key}>{sections[key]()}</Fragment>
  );

  return (
    <div ref={rootRef} className={classes.root}>
      {render("hero")}
      {showing ? (
        <div className={classes.list}>
          {keys.filter((key) => key !== "hero").map(render)}
        </div>
      ) : (
        status
      )}
    </div>
  );
}

function SparkBlock({
  stats,
  range,
  activity,
}: {
  stats: LogbookStats;
  range: LogbookRange;
  activity: string | null;
}) {
  const spark = statsSpark(stats, range);
  const { busiest, lines } = statsCadence(stats, activity);
  return (
    <div className={classes.block}>
      <ActivitySpark
        label={
          spark.axis === "year"
            ? t`Trips per year`
            : t`Trips per month in ${spark.year}`
        }
        buckets={namedBuckets(spark)}
        caption={busiest}
      />
      {lines.map((line) => (
        <p key={line} className={classes.caption}>
          {line}
        </p>
      ))}
    </div>
  );
}

function Activities({
  stats,
  onOpen,
}: {
  stats: LogbookStats;
  onOpen: (type: string, index: number) => void;
}) {
  if (stats.activityTallies.length === 0) return null;
  return (
    <section className={classes.section}>
      <SectionHeader title={copy.byActivity} />
      {stats.activityTallies.map((tally, index) => {
        const look = tripTypeLook(
          tally.type === UNTAGGED_ACTIVITY ? null : tally.type,
        );
        return (
          <Row
            key={tally.type}
            data-activity-index={index}
            title={logbookActivityLabel(tally.type)}
            subtitle={activityTallySubtitle(tally)}
            leading={<IconTile icon={look.icon} hue={look.hue} />}
            trailing={
              <Icon
                idea="disclosure"
                size={18}
                aria-hidden
                className={classes.chevron}
              />
            }
            onOpen={() => onOpen(tally.type, index)}
          />
        );
      })}
      {/* Load-bearing: a trip tagged twice counts under both tags, so without
          this the rows out-sum the trip tile above and read as a bug. */}
      {activityTalliesOverlap(stats) && (
        <p className={classes.caption}>{copy.multiTagged}</p>
      )}
    </section>
  );
}

/** How much of each kind of place the trips in range reached. The row says
 *  "29 of 31"; the bar under it is that fraction for the eye. */
function PlacesVisited({
  stats,
  placeTypes,
}: {
  stats: LogbookStats;
  placeTypes: TPlaceType[];
}) {
  if (stats.completion.length === 0) return null;
  return (
    <section className={classes.section}>
      <SectionHeader title={copy.placesVisited} />
      {stats.completion.map((entry) => {
        const type = placeTypes.find(
          (candidate) => candidate.id === entry.typeId,
        );
        return (
          <Row
            key={entry.typeId}
            title={entry.name}
            leading={
              type ? (
                <IconTile
                  icon={placeTypeLucideIcon(type.iconKey)}
                  hue={entry.color}
                />
              ) : undefined
            }
            trailing={
              <span className={classes.metric}>
                <Rich
                  parts={rich`<b>${entry.logged}</b> of ${entry.total}`}
                  tags={{
                    b: (text) => <b className={classes.metricValue}>{text}</b>,
                  }}
                />
              </span>
            }
            footer={
              <div className={classes.bar}>
                <ProgressBar
                  label={t`${entry.name}: ${entry.logged} of ${entry.total} visited`}
                  value={
                    entry.total === 0 ? 0 : (entry.logged / entry.total) * 100
                  }
                />
              </div>
            }
          />
        );
      })}
      {stats.mostReturned && (
        <p className={classes.caption}>
          {statsMostReturnedLine(
            stats.mostReturned.name,
            stats.mostReturned.trips,
          )}
        </p>
      )}
    </section>
  );
}

/**
 * Every attribute the user has answered, drawn by the SHAPE of its definition,
 * never its name. Place attributes are grouped by the type of place they belong
 * to: a canyoning trip that also stopped at a campsite carries the campsite's
 * fields too, and the type heading is what labels that.
 */
function AttributeSections({
  stats,
  tripOnly = false,
}: {
  stats: LogbookStats;
  tripOnly?: boolean;
}) {
  const groups = tripOnly ? [] : stats.placeFieldStats;
  const underActivities = stats.tripFieldsUnderActivities;
  return (
    <>
      {groups.map((group) => (
        <section key={group.typeId} className={classes.section}>
          <SectionHeader title={statsPlaceAttributesTitle(group.name)} />
          {group.stats.map((entry) => (
            <AttributeStat key={`${group.typeId}:${entry.key}`} stat={entry} />
          ))}
        </section>
      ))}
      {(stats.tripFieldStats.length > 0 || underActivities > 0) && (
        <section className={classes.section}>
          <SectionHeader title={copy.tripAttributes} />
          {stats.tripFieldStats.map((entry) => (
            <AttributeStat key={`trip:${entry.key}`} stat={entry} />
          ))}
          {/* Load-bearing, as on Logjam GPS: an attribute scoped to one
              activity is summarised on that activity's view only, so without
              this it reads as having vanished from the logbook. */}
          {underActivities > 0 && (
            <p className={classes.caption}>
              {statsUnderActivitiesNote(underActivities)}
            </p>
          )}
        </section>
      )}
    </>
  );
}

function AttributeStat({ stat }: { stat: FieldStat }) {
  const display = fieldStatDisplay(stat);
  return (
    <Row
      title={stat.label}
      subtitle={display.subtitle}
      trailing={
        display.metric && (
          <span className={classes.metric}>
            <b className={classes.metricValue}>{display.metric.value}</b>{" "}
            {display.metric.suffix}
          </span>
        )
      }
      footer={
        display.buckets && (
          <div className={classes.bar}>
            <ActivitySpark
              label={t`${stat.label}: trips at each value`}
              buckets={display.buckets.map((bucket) => ({
                label: `${bucket.value}`,
                name: `${bucket.value}`,
                count: bucket.count,
              }))}
              caption={display.caption}
            />
          </div>
        )
      }
    />
  );
}

export default AnalyticsPanel;
