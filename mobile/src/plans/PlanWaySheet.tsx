// A plan way, read: who added it, its figures and profile, and the plan place
// it is linked to. Opened from its row on the plan's On the map and from its
// line in plan mode, and works offline from the cached plan.
import { useState } from "react";
import { Text, View } from "react-native";
import {
  tripPlanAddedByLine,
  type TripPlanPlace,
  type TripPlanRoute,
} from "@logjam/shared";

import { RouteStatsBody } from "../routes/RouteStatsBody";
import { unavailableReasonText } from "../auth/capabilities";
import { makeStyles, muted, spacing, useTheme } from "../theme";
import { BottomSheet, Row } from "../ui";
import { SAVE_A_COPY, useSaveCopyPanel } from "./SaveCopySheet";

export function PlanWaySheet({
  planId,
  route,
  places,
  online,
  onClose,
  onInfo,
  onOpenPlace,
}: {
  planId: string;
  /** The way shown; null while the sheet is closed. */
  route: TripPlanRoute | null;
  /** The plan's places, for the one the way is linked to. */
  places: readonly TripPlanPlace[];
  online: boolean;
  onClose: () => void;
  onInfo: (message: string, tone?: "done" | "error") => void;
  onOpenPlace: (placeId: string) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  // Save a copy is this sheet's sub-mode, reset for each way.
  const [saving, setSaving] = useState(false);
  const [savingFor, setSavingFor] = useState(route?.id ?? null);
  if ((route?.id ?? null) !== savingFor) {
    setSavingFor(route?.id ?? null);
    setSaving(false);
  }
  const panel = useSaveCopyPanel({
    planId,
    target:
      saving && route
        ? { kind: "route", id: route.id, title: route.name }
        : null,
    online,
    onFinished: () => {
      setSaving(false);
      onClose();
    },
    onDone: onInfo,
  });
  const back = saving
    ? () => {
        if (panel.closable) setSaving(false);
      }
    : undefined;
  const place = places.find((each) => each.id === route?.placeId);
  return (
    <BottomSheet
      visible={route !== null}
      onClose={back ?? onClose}
      onBack={back}
      closable={!saving || panel.closable}
      title={saving ? panel.title : (route?.name ?? "")}
      footer={saving ? panel.footer : undefined}
    >
      {saving ? (
        panel.body
      ) : route ? (
        <View style={styles.body}>
          <Text style={styles.detail}>
            {tripPlanAddedByLine(route.addedBy)}
          </Text>
          <RouteStatsBody route={route} />
          {place ? (
            <Row
              icon="place"
              hue={theme.accent}
              title={place.name}
              onPress={() => onOpenPlace(place.id)}
            />
          ) : null}
          <Row
            icon={SAVE_A_COPY.icon}
            title={SAVE_A_COPY.label}
            subtitle={
              online ? undefined : unavailableReasonText("needs-connection")
            }
            disabled={!online}
            onPress={() => setSaving(true)}
          />
        </View>
      ) : null}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  detail: { ...muted(theme, textRole.detail) },
}));
