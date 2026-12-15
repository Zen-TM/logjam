import {
  ITEM_ATTR,
  type ItemWords,
  type TripLogCustomFieldDef,
} from "@logjam/shared";
import { customFieldValueError } from "../dialogs/CustomFieldInput";
import { numericFieldError } from "../../numberInput";

/** Whether a place's position, elevation or attributes can't be sent yet. The
 *  latitude and longitude words are blank while the Position text does not
 *  read (`positionWords`), and in range when it does. */
export function placeDetailsInvalid(
  values: ItemWords,
  defs: TripLogCustomFieldDef[],
): boolean {
  return (
    values.latitude.trim() === "" ||
    values.longitude.trim() === "" ||
    numericFieldError(values.elevation, {}) != null ||
    defs.some(
      (def) => customFieldValueError(def, values[ITEM_ATTR + def.key]) != null,
    )
  );
}
