import { lastStatIsAlone, type GridReferencePart } from "@logjam/shared";

import { Icon } from "./Icon";
import classes from "./Stats.module.css";
import { t } from "@logjam/shared";

export type SparkBucket = {
  /** The axis label under the bar: a month's initial, a year's last digits. */
  label: string;
  /** What the bar is, spoken in full ("March", "2024"): an initial read aloud
   *  says nothing. */
  name: string;
  count: number;
  /** "You are here": its axis label is emphasised. */
  current?: boolean;
};

/**
 * A small bar chart of how often something happened — Logjam GPS's
 * `ActivitySpark`. Not interactive: it offers no filter, and a chart that looks
 * pressable and is not is a broken promise. Bars are proportional to the
 * busiest bucket; an empty bucket is only its track, since a floor height would
 * make "none" read as "one".
 *
 * The bars are for sighted readers. Assistive tech reads a list of the same
 * numbers in words, named by `label`.
 */
export function ActivitySpark({
  label,
  buckets,
  caption,
}: {
  /** What the chart counts ("Trips per month"). */
  label: string;
  buckets: readonly SparkBucket[];
  caption?: string;
}) {
  const peak = Math.max(1, ...buckets.map((bucket) => bucket.count));
  return (
    <figure className={classes.spark}>
      <div className={classes.bars} aria-hidden>
        {buckets.map((bucket, index) => (
          <div key={`${bucket.name}-${index}`} className={classes.column}>
            <div className={classes.track}>
              {bucket.count > 0 && (
                <div
                  className={classes.fill}
                  style={{ height: `${(bucket.count / peak) * 100}%` }}
                />
              )}
            </div>
            <span
              className={`${classes.axis} ${bucket.current ? classes.axisCurrent : classes.axisIdle}`}
            >
              {bucket.label}
            </span>
          </div>
        ))}
      </div>
      <ul className="visually-hidden" aria-label={label}>
        {buckets.map((bucket, index) => (
          <li key={`${bucket.name}-${index}`}>
            {bucket.name}: {bucket.count}
          </li>
        ))}
      </ul>
      {caption && (
        <figcaption className={classes.caption}>{caption}</figcaption>
      )}
    </figure>
  );
}

export type Stat = {
  label: string;
  value: string;
  /**
   * Take the whole row rather than one column. For the figure that is the
   * headline among its neighbours — a route's distance, with climb and descent
   * paired beneath it, because those two are one fact about the line and
   * reading them side by side is what makes them comparable.
   */
  span?: boolean;
  /** Under the value, muted: why there is no figure. */
  note?: string;
  /** Makes the cell copy its value on press, and draws a copy glyph beside the
   *  value so the press can be found. The cell is on the card colour only then:
   *  the fill means "press me" (UX §4), a read-out sits on the page. */
  onCopy?: () => void;
  /** `value` in runs: a grid reference's 100 km square figures and its 10 m
   *  and 1 m figures, a size down and dimmed, so the figures a guidebook
   *  gives stand out. Visual only: the button's label reads the plain value. */
  parts?: readonly GridReferencePart[];
};

function StatText({ stat }: { stat: Stat }) {
  if (!stat.parts) return <>{stat.value}</>;
  return (
    <>
      {stat.parts.map((part, index) =>
        part.square || part.metres ? (
          <span
            key={index}
            className={part.square ? classes.square : classes.metres}
          >
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** Headline numbers in a two-column grid, each a label over its value. A
 *  definition list, so each value is read with the words that name it. A last
 *  stat that would sit alone in its row takes the whole row. */
export function StatGrid({ stats }: { stats: readonly Stat[] }) {
  const loneLast = lastStatIsAlone(stats);
  return (
    <dl className={classes.grid}>
      {stats.map((stat, index) => (
        <div
          key={stat.label}
          className={classes.cell}
          data-span={
            stat.span || (loneLast && index === stats.length - 1) || undefined
          }
        >
          <dt className={classes.statLabel}>{stat.label}</dt>
          <dd className={classes.statValue}>
            {stat.onCopy ? (
              <button
                type="button"
                className={classes.copy}
                onClick={stat.onCopy}
                aria-label={t`${stat.label}: ${stat.value}. Copy`}
              >
                <span>
                  <StatText stat={stat} />
                </span>
                <Icon idea="copy" size={14} />
              </button>
            ) : (
              <StatText stat={stat} />
            )}
            {stat.note && <span className={classes.statNote}>{stat.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
