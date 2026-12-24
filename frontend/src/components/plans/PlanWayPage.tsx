// A plan way, read, as Logjam GPS's plan way sheet shows it: the counterpart
// of PlanPlacePage for a way. Read-only: editing is the row's ⋯.
import {
  formatDistanceM,
  formatHeight,
  PAIRED_STAT_LABELS,
  pairedStatLayout,
  routeLengthM,
  TRIP_PLAN_PAGE,
  tripPlanAddedByLine,
  type TripPlanPlace,
  type TripPlanRoute,
} from "@logjam/shared";
import { useElevationProfile } from "../../placeUtils";
import { Hero, IconTile, Row, StatGrid } from "../../ui";
import classes from "./plans.module.css";

export default function PlanWayPage({
  route,
  place,
  onOpenPlace,
  onBack,
}: {
  route: TripPlanRoute;
  /** The plan place it is linked to. */
  place: TripPlanPlace | undefined;
  onOpenPlace: (id: string) => void;
  onBack: () => void;
}) {
  const { profile } = useElevationProfile(route.points);
  return (
    <div className={classes.root}>
      <Hero
        title={route.name}
        onBack={onBack}
        backLabel={TRIP_PLAN_PAGE.copy.back}
      />
      <div className={classes.list}>
        <p className={classes.note}>{tripPlanAddedByLine(route.addedBy)}</p>
        <StatGrid
          stats={pairedStatLayout([
            {
              label: PAIRED_STAT_LABELS.distance,
              value: formatDistanceM(routeLengthM(route.points)),
            },
            {
              label: PAIRED_STAT_LABELS.ascent,
              value: profile ? `↑ ${formatHeight(profile.gainM)}` : "—",
            },
            {
              label: PAIRED_STAT_LABELS.descent,
              value: profile ? `↓ ${formatHeight(profile.lossM)}` : "—",
            },
          ])}
        />
        {place && (
          <Row
            title={place.name}
            leading={<IconTile icon="place" hue="var(--color-accent)" />}
            onOpen={() => onOpenPlace(place.id)}
          />
        )}
      </div>
    </div>
  );
}
