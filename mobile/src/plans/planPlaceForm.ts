// What a plan place's form checks and keeps, for the edit sheet and the new
// place sheet (`PlanPlaceFields.tsx` draws both).
import {
  ITEM_ATTR,
  itemPositionProblem,
  itemSourcesError,
  itemWords,
  lengthFromInput,
  newPlaceFromWords,
  PLACE_FORM,
  SYSTEM_FIELD_DEFS,
  validatePlacePayload,
  type ItemWords,
  type TripLogCustomFieldDef,
  type TripPlanItem,
} from "@logjam/shared";

import { coerceCustomFields } from "../customFields/fieldValueCoercion";
import { addPlanItem } from "./plansApi";
import { afterPlanWrite } from "./plansCache";

const blank = (text: string) => text.trim() === "";

/** The banner's sentence for what is wrong with a place's position, elevation,
 *  sources or attributes, or null when it can be sent. The Position and source
 *  link fields say their own problem under them, so for those the banner only
 *  points there. `seen` is the place being edited; absent for a new one. */
export function placeFormProblem(
  values: ItemWords,
  defs: TripLogCustomFieldDef[],
  seen?: TripPlanItem,
): string | null {
  if (
    itemPositionProblem(values) ||
    itemSourcesError(values, seen && itemWords(seen))
  )
    return PLACE_FORM.copy.fixFields;
  const attrs = Object.fromEntries(
    defs.map((def) => [def.key, values[ITEM_ATTR + def.key] ?? ""]),
  );
  return validatePlacePayload(
    {
      latitude: blank(values.latitude) ? undefined : Number(values.latitude),
      longitude: blank(values.longitude) ? undefined : Number(values.longitude),
      elevation: blank(values.elevation)
        ? null
        : lengthFromInput(Number(values.elevation)),
      fieldValues: Object.fromEntries(
        Object.entries(coerceCustomFields(attrs, defs)).filter(
          ([, value]) => value != null,
        ),
      ),
    },
    { requireCoords: true, defs: [...SYSTEM_FIELD_DEFS, ...defs] },
  );
}

/** Makes the form's place in the plan, in no account. Throws on a refusal or
 *  no connection. */
export async function addNewPlaceToPlan(
  planId: string,
  typeId: string,
  words: ItemWords,
): Promise<void> {
  await addPlanItem(planId, {
    kind: "place",
    new: newPlaceFromWords(typeId, words),
  });
  await afterPlanWrite(planId);
}
