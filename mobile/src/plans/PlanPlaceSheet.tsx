// A plan place, read: what it is, where, its attributes, its photos, its notes
// and who added it. Opened from a place row on the plan's On the map and from its pin
// in plan mode. Read-only here: a plan place is edited in the plan, not saved
// over the caller's own, and works offline from the cached plan.
import { useEffect, useMemo, useState } from "react";
import { setFocusedPlace } from "../places/focusedPlace";
import { Text, View } from "react-native";
import {
  attributeRows,
  canyonGradeRows,
  formatElevationM,
  messageFromError,
  placeSources,
  plural,
  userFieldValues,
  PLACE_PAGE,
  SYSTEM_FIELD_DEFS,
  TRIP_PLAN_PAGE,
  tripPlanAddedByLine,
  tripPlanCopyCoordinatesLabel,
  tripPlanPlaceType,
  tripPlanSetAsideRows,
  type TripPlanPlace,
} from "@logjam/shared";

import { unavailableReasonText } from "../auth/capabilities";
import { placeTypeGlyph } from "../places/placeTypeIcon";
import { PositionRows } from "../places/PositionRows";
import { SourceRows } from "../places/SourceRows";
import { AttributeTable } from "../customFields/CustomFieldValues";
import { MediaViewer, type ViewerMedia } from "../media/MediaViewer";
import { NoteBody } from "./WriteUpBody";
import { makeStyles, muted, spacing, useTheme } from "../theme";
import { BottomSheet, Icon, Row, SectionHeader } from "../ui";
import { openPlanMedia, usePlanFilesOnPhone } from "./PlanDownload";
import { openablePlanMedia, placeFiles } from "./planFiles";
import { SAVE_A_COPY, useSaveCopyPanel } from "./SaveCopySheet";

export function PlanPlaceSheet({
  planId,
  place,
  online,
  onClose,
  onInfo,
  onTopChange,
  onBack,
}: {
  planId: string;
  /** The place shown; null while the sheet is closed. */
  place: TripPlanPlace | null;
  online: boolean;
  onClose: () => void;
  onInfo: (message: string, tone?: "done" | "error") => void;
  /** As `BottomSheet`'s, for a map behind it that keeps the pin clear. */
  onTopChange?: (top: number | null) => void;
  /** Set when it was opened from a way's sheet, which Back returns to. */
  onBack?: () => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const [viewing, setViewing] = useState<ViewerMedia[] | null>(null);
  // Opening a plan's place, from whichever list or pin, puts it in focus.
  const placeId = place?.id;
  useEffect(() => {
    if (placeId) setFocusedPlace(placeId);
  }, [placeId]);
  // Save a copy is this sheet's sub-mode, reset for each place.
  const [saving, setSaving] = useState(false);
  const [savingFor, setSavingFor] = useState(place?.id ?? null);
  if ((place?.id ?? null) !== savingFor) {
    setSavingFor(place?.id ?? null);
    setSaving(false);
  }
  const panel = useSaveCopyPanel({
    planId,
    target:
      saving && place
        ? {
            kind: "place",
            id: place.id,
            title: place.name,
          }
        : null,
    online,
    // The whole sheet closes, so the toast isn't drawn under it.
    onFinished: () => {
      setSaving(false);
      onClose();
    },
    onDone: onInfo,
  });
  // Every way out of the sub-mode backs out one layer (none while it saves:
  // `closable`).
  const back = saving
    ? () => {
        if (panel.closable) setSaving(false);
      }
    : onBack;
  // Its photos open from the phone once downloaded, else from their URLs
  // while online (`planFileSource`).
  const files = useMemo(() => (place ? placeFiles(place) : []), [place]);
  const onPhone = usePlanFilesOnPhone(planId, files);
  const photos = place
    ? openablePlanMedia(planId, place.media, files, onPhone, online)
    : [];
  const type = place ? tripPlanPlaceType(place) : null;
  const setAside = place ? tripPlanSetAsideRows(place) : [];
  const sources = place ? placeSources(place.fieldValues) : [];
  // A plan place is always of a system type, so the system definitions
  // label its attributes.
  const attributes = place
    ? canyonGradeRows(
        attributeRows(SYSTEM_FIELD_DEFS, userFieldValues(place.fieldValues)),
        place.fieldValues,
      )
    : [];
  return (
    <BottomSheet
      visible={place !== null}
      onClose={back ?? onClose}
      onBack={back}
      onTopChange={onTopChange}
      closable={!saving || panel.closable}
      title={saving ? panel.title : (place?.name ?? "")}
      footer={saving ? panel.footer : undefined}
    >
      {saving ? (
        panel.body
      ) : place ? (
        <View style={styles.body}>
          <View style={styles.typeLine}>
            {type ? (
              <Icon
                idea={placeTypeGlyph(type.iconKey)}
                size={16}
                color={theme.textMuted}
              />
            ) : null}
            <Text style={styles.detail}>
              {[type?.name, tripPlanAddedByLine(place.addedBy)]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
          {place.altNames.length > 0 ? (
            <Text style={styles.detail}>
              {PLACE_PAGE.copy.alsoKnownAs} {place.altNames.join(", ")}
            </Text>
          ) : null}
          {place.notes ? <NoteBody notes={place.notes} /> : null}
          {/* Copied in with the place: read only in the plan. */}
          {place.points.length > 0 ? (
            <>
              <SectionHeader
                title={PLACE_PAGE.copy.points}
                count={place.points.length}
              />
              {place.points.map((point) => (
                <Row
                  key={point.id}
                  icon="place"
                  title={point.name}
                  subtitle={point.note}
                />
              ))}
            </>
          ) : null}
          <SectionHeader title={PLACE_PAGE.copy.position} />
          <PositionRows
            point={place}
            onCopied={onInfo}
            coordinatesLabel={tripPlanCopyCoordinatesLabel(place.name)}
            coordinatesSubtitle={
              place.elevation != null
                ? formatElevationM(place.elevation)
                : undefined
            }
          />
          {attributes.length > 0 ? <AttributeTable rows={attributes} /> : null}
          {setAside.length > 0 ? (
            <>
              <SectionHeader
                title={TRIP_PLAN_PAGE.copy.placeSetAside}
                count={setAside.length}
              />
              <Text style={styles.detail}>
                {TRIP_PLAN_PAGE.copy.placeSetAsideHint}
              </Text>
              <AttributeTable rows={setAside} />
            </>
          ) : null}
          {sources.length > 0 ? (
            <>
              <SectionHeader
                title={PLACE_PAGE.copy.sources}
                count={sources.length}
              />
              <SourceRows
                sources={sources}
                onError={(message) => onInfo(message, "error")}
              />
            </>
          ) : null}
          {place.media.length > 0 ? (
            <>
              <SectionHeader title={PLACE_PAGE.copy.photos} />
              <Row
                icon="photo"
                title={plural(place.media.length, "# photo", "# photos")}
                subtitle={
                  photos.length > 0
                    ? undefined
                    : unavailableReasonText("needs-connection")
                }
                onPress={
                  photos.length > 0
                    ? () =>
                        void openPlanMedia(
                          planId,
                          place.media,
                          files,
                          onPhone,
                          online,
                        )
                          .then(setViewing)
                          .catch((err: unknown) =>
                            onInfo(
                              messageFromError(
                                err,
                                TRIP_PLAN_PAGE.copy.loadFailed,
                              ),
                            ),
                          )
                    : undefined
                }
              />
            </>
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
      {viewing?.length ? (
        <MediaViewer
          items={viewing}
          startIndex={0}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  typeLine: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  detail: { ...muted(theme, textRole.detail) },
}));
