// A plan way, read: who added it, its figures and profile, and the plan place
// it is linked to. Opened from its row on the plan's On the map and from its
// line in plan mode, and works offline from the cached plan.
import { Text, View } from "react-native";
import {
  tripPlanAddedByLine,
  type TripPlanPlace,
  type TripPlanRoute,
} from "@logjam/shared";

import { RouteStatsBody } from "../routes/RouteStatsBody";
import { makeStyles, muted, spacing } from "../theme";
import { BottomSheet, Row } from "../ui";

export function PlanWaySheet({
  route,
  places,
  onClose,
  onOpenPlace,
}: {
  /** The way shown; null while the sheet is closed. */
  route: TripPlanRoute | null;
  /** The plan's places, for the one the way is linked to. */
  places: readonly TripPlanPlace[];
  onClose: () => void;
  onOpenPlace: (placeId: string) => void;
}) {
  const styles = useStyles();
  const place = places.find((each) => each.id === route?.placeId);
  return (
    <BottomSheet
      visible={route !== null}
      onClose={onClose}
      title={route?.name ?? ""}
    >
      {route ? (
        <View style={styles.body}>
          <Text style={styles.detail}>
            {tripPlanAddedByLine(route.addedBy)}
          </Text>
          <RouteStatsBody route={route} />
          {place ? (
            <Row
              icon="place"
              title={place.name}
              onPress={() => onOpenPlace(place.id)}
            />
          ) : null}
        </View>
      ) : null}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  detail: { ...muted(theme, textRole.detail) },
}));
