// A place's details as a plan's forms ask them: other names, position,
// elevation, notes and the attributes of its system type. Shared by the edit
// form (which compares against the plan) and the new-place form.
import {
  customFieldDisplayLabel,
  ITEM_ATTR,
  itemElevationLabel,
  PLACE_FORM,
  positionText,
  positionWords,
  t,
  TRIP_PLAN_PAGE,
  type ItemWords,
  type LonLatBox,
  type TripLogCustomFieldDef,
} from "@logjam/shared";
import {
  Button,
  FieldBeside,
  NumberField,
  PositionField,
  SectionHeader,
  TextArea,
  TextField,
} from "../../ui";
import CustomFieldInput from "../dialogs/CustomFieldInput";
import classes from "./plans.module.css";

const copy = TRIP_PLAN_PAGE.copy;

/** The map's pick-a-point flow. The form hides while `picking`. */
export type PointPick = {
  onPickPoint: (
    onPicked: (latitude: number, longitude: number) => void,
  ) => void;
  picking: boolean;
};
export default function PlanPlaceFields({
  values,
  defs,
  asked,
  set,
  reference,
  onPickPoint,
  busy,
  theirsHint = () => undefined,
}: {
  values: ItemWords;
  /** Where a short grid reference in the position reads: the point the form
   *  opened with. */
  reference: LonLatBox | null;
  defs: TripLogCustomFieldDef[];
  /** A Save was tried: show what is wrong. */
  asked: boolean;
  set: (next: Record<string, string>) => void;
  onPickPoint: PointPick["onPickPoint"];
  /** A Save is in flight: it closes the form, so no pick may start. */
  busy: boolean;
  /** The plan's words under a field someone else changed, if any. */
  theirsHint?: (field: string) => string | undefined;
}) {
  return (
    <>
      <TextField
        label={copy.itemAlsoKnownAs}
        value={values.altNames}
        onChange={(event) => set({ altNames: event.target.value })}
        hint={theirsHint("altNames") ?? copy.itemAlsoKnownAsHint}
      />
      <div className={classes.position}>
        <PositionField
          className={classes.grow}
          required
          value={values.position}
          onChange={(text) => set(positionWords(text, reference))}
          reference={reference}
          showError={asked}
          hint={theirsHint("position")}
        />
        <FieldBeside>
          <Button
            icon="place"
            disabled={busy}
            disabledReason={t`Saving…`}
            onClick={() =>
              onPickPoint((latitude, longitude) =>
                set(
                  positionWords(positionText(latitude, longitude), reference),
                ),
              )
            }
          >
            {PLACE_FORM.copy.selectOnMap}
          </Button>
        </FieldBeside>
      </div>
      <NumberField
        label={itemElevationLabel()}
        value={values.elevation}
        onChange={(elevation) => set({ elevation })}
        constraints={{}}
        showError={asked}
        hint={theirsHint("elevation")}
      />
      <TextArea
        label={copy.itemNotes}
        value={values.notes}
        onChange={(event) => set({ notes: event.target.value })}
        hint={theirsHint("notes")}
      />
      {defs.length > 0 && (
        <section className={classes.form}>
          <SectionHeader title={copy.itemAttributes} />
          {defs.map((def) => (
            <div key={def.key}>
              <CustomFieldInput
                def={def}
                value={values[ITEM_ATTR + def.key] ?? ""}
                onChange={(value) => set({ [ITEM_ATTR + def.key]: value })}
                showError={asked}
              />
              {theirsHint(ITEM_ATTR + def.key) && (
                <p className={classes.note}>
                  {customFieldDisplayLabel(def)}:{" "}
                  {theirsHint(ITEM_ATTR + def.key)}
                </p>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
