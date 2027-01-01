// A plan place, read: what it is, where, its notes, attributes and photos,
// as Logjam GPS's plan place sheet shows it. One step inside the Map view, so
// the map stays beside it (shared/DESIGN.md §10: a page is for looking).
// Read-only: editing is the row's ⋯.
import {
  attributeRows,
  canyonGradeRows,
  formatElevationM,
  formatFieldValue,
  mediaCategory,
  PLACE_PAGE,
  placeSources,
  positionFacts,
  SYSTEM_FIELD_DEFS,
  TRIP_PLAN_PAGE,
  tripPlanAddedByLine,
  tripPlanPlaceType,
  tripPlanSetAsideRows,
  userFieldValues,
  type TripPlanPlace,
  t,
} from "@logjam/shared";
import { Hero, SectionHeader, StatGrid, type Stat } from "../../ui";
import { useFactStat } from "../map/useFactStat";
import { PlaceTypeIcon } from "../sidebar/panels/placeTypeIcon";
import PlaceSlideshow from "../media/PlaceSlideshow";
import SourceRows from "../sidebar/panels/SourceRows";
import PlacePointsSection from "../sidebar/panels/PlacePointsSection";
import { NoteBody } from "./WriteUpBody";
import classes from "./plans.module.css";

const copy = PLACE_PAGE.copy;
const planCopy = TRIP_PLAN_PAGE.copy;

export default function PlanPlacePage({
  place,
  onBack,
}: {
  place: TripPlanPlace;
  onBack: () => void;
}) {
  const factStat = useFactStat();
  const type = tripPlanPlaceType(place);
  const setAside = tripPlanSetAsideRows(place);
  const attributes = canyonGradeRows(
    attributeRows(SYSTEM_FIELD_DEFS, userFieldValues(place.fieldValues)),
    place.fieldValues,
  );
  const sources = placeSources(place.fieldValues);
  const photos = place.media.filter(
    (item) => mediaCategory(item.mediaType) !== "track",
  );

  const positionStats: Stat[] = [
    ...positionFacts(place).map(factStat),
    ...(place.elevation != null
      ? [{ label: t`Elevation`, value: formatElevationM(place.elevation) }]
      : []),
  ];

  return (
    <div className={classes.root}>
      <Hero title={place.name} onBack={onBack} backLabel={planCopy.back} />
      <div className={classes.list}>
        <p className={classes.note}>
          <PlaceTypeIcon iconKey={type.iconKey} />{" "}
          {[type.name, tripPlanAddedByLine(place.addedBy)]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {place.altNames.length > 0 && (
          <p className={classes.note}>
            {copy.alsoKnownAs} {place.altNames.join(", ")}
          </p>
        )}
        {place.notes && <NoteBody notes={place.notes} />}
        {photos.length > 0 && <PlaceSlideshow media={photos} />}
        <SectionHeader title={copy.position} />
        <StatGrid stats={positionStats} />
        {!!place.points?.length && (
          <PlacePointsSection place={place} hue="var(--color-accent)" />
        )}
        {attributes.length > 0 && (
          <dl className={classes.facts}>
            {attributes.map(([key, label, value, type]) => (
              <div key={key} className={classes.fact}>
                <dt>{label}</dt>
                <dd>{formatFieldValue(value, type)}</dd>
              </div>
            ))}
          </dl>
        )}
        {setAside.length > 0 && (
          <>
            <SectionHeader
              title={planCopy.placeSetAside}
              count={setAside.length}
            />
            <p className={classes.note}>{planCopy.placeSetAsideHint}</p>
            <dl className={classes.facts}>
              {setAside.map(([key, label, value, type]) => (
                <div key={key} className={classes.fact}>
                  <dt>{label}</dt>
                  <dd>{formatFieldValue(value, type)}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
        {sources.length > 0 && (
          <>
            <SectionHeader title={copy.sources} count={sources.length} />
            <SourceRows sources={sources} />
          </>
        )}
      </div>
    </div>
  );
}
