import type { ScopedCustomFieldDef } from "@logjam/shared";

import type { CustomFieldEntity } from "../../api/queries";
import type { NewPlaceType } from "../../places/PlaceTypesEditor";
import type { MirrorPlaceType } from "../../sync/mirrorStore";

/** What Settings' one sheet shows (§6: never a second sheet — swap the content). */
export type SheetMode =
  | { kind: "closed" }
  | { kind: "fields"; entity: CustomFieldEntity }
  | {
      kind: "fieldForm";
      entity: CustomFieldEntity;
      editing: ScopedCustomFieldDef | null;
    }
  | { kind: "placeTypes" }
  | { kind: "typeAttributes"; type: NewPlaceType }
  | { kind: "placeTypeForm"; editing: MirrorPlaceType | null };

/**
 * Where leaving a form takes the sheet, by the header arrow, system Back, a
 * drag or the backdrop alike: to the list it came from. Leaving a list closes.
 */
export function sheetAfterLeaving(sheet: SheetMode): SheetMode {
  if (sheet.kind === "fieldForm")
    return { kind: "fields", entity: sheet.entity };
  if (sheet.kind === "placeTypeForm") return { kind: "placeTypes" };
  return { kind: "closed" };
}
