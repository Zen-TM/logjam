import type { ReactNode } from "react";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  abandonConfirm,
  defsForType,
  listedAttributeDefs,
  NEW_TYPE_ATTRIBUTES,
  placeAttributesTitle,
  SETTINGS_LIST,
  t,
  type ConfirmCopy,
  type ScopedCustomFieldDef,
} from "@logjam/shared";

import { useRegions } from "../regionsPreference";
import { spacing } from "../theme";
import { Button } from "../ui";
import { CustomFieldList, useCustomFieldForm } from "./CustomFieldsEditor";
import { useFieldDefs } from "./useFieldDefs";

/**
 * The step a new place type leads into (`stepAfterPlaceTypeSave`): the
 * attributes a place of it shows, and a form that adds one already scoped to
 * it. A hook returning the parts of a sheet, like the two forms it sits
 * between, so each host swaps its one sheet's content instead of opening a
 * second (DESIGN.md).
 *
 * The list and the form are two modes of the step, held here so both hosts
 * (Settings, and the Places rail's "New type") get the same walk.
 */
export function useTypeAttributesStep({
  type,
  onDone,
}: {
  /** null while the step is not showing. */
  type: { id: string; name: string } | null;
  onDone: () => void;
}): {
  title: string;
  body: ReactNode;
  footer: ReactNode;
  /** For the sheet's `discard`: set while the attribute form holds something
   *  typed. */
  discard: ConfirmCopy | null;
  /** Set inside the form: back to the list. */
  onBack: (() => void) | undefined;
  /** A drag or a backdrop tap: out of the form, or past the step. */
  onClose: () => void;
} {
  const { defs, setDefs } = useFieldDefs("place");
  const regionIds = useRegions();
  // null = the list; otherwise the form, adding (`editing: null`) or changing.
  const [form, setForm] = useState<{
    editing: ScopedCustomFieldDef | null;
  } | null>(null);
  const toList = () => setForm(null);

  const fieldForm = useCustomFieldForm({
    open: form !== null,
    entity: "place",
    defs,
    editing: form?.editing ?? null,
    initialTypeId: type?.id,
    // No toast: the sheet is still up and would cover it, and the row
    // appearing in the list is the confirmation.
    onSaved: (next) => setDefs(next),
    onDone: toList,
  });

  const title = form?.editing
    ? form.editing.label
    : form
      ? t`New place attribute`
      : placeAttributesTitle(type?.name ?? null);

  if (form) {
    return {
      title,
      body: fieldForm.body,
      footer: fieldForm.footer,
      discard: fieldForm.dirty
        ? abandonConfirm("attribute", form.editing === null)
        : null,
      onBack: toList,
      onClose: toList,
    };
  }
  return {
    title,
    body: (
      <CustomFieldList
        entity="place"
        defs={
          type
            ? listedAttributeDefs(defsForType(defs, type.id), {
                regions: regionIds,
              })
            : []
        }
        onEdit={(def) => setForm({ editing: def })}
        emptyHint={NEW_TYPE_ATTRIBUTES.hint}
      />
    ),
    footer: (
      <View style={styles.actions}>
        <View style={styles.action}>
          <Button
            label={NEW_TYPE_ATTRIBUTES.done}
            variant="outlineAccent"
            onPress={onDone}
          />
        </View>
        <View style={styles.action}>
          <Button
            label={SETTINGS_LIST.copy.addAttribute}
            icon="add"
            onPress={() => setForm({ editing: null })}
          />
        </View>
      </View>
    ),
    discard: null,
    onBack: undefined,
    onClose: onDone,
  };
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: spacing(1) },
  action: { flex: 1 },
});
