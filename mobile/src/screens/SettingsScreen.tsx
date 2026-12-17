// Settings — the menu of preference pages, plus the two things that are lists
// rather than settings (your own fields) and the version.
//
// WHY PAGES RATHER THAN ONE LIST: preferences are split into pages by backend
// and failure mode. Display, map and privacy preferences are device-side —
// synchronous, no account, no signal needed — bar the account rows a page
// names in its header. Notifications live on the user
// record, requiring both an account and a connection, which
// `NotificationSettingsScreen` states once at the page level. Custom-field
// definitions are device-side rows in the local mirror written through the
// outbox (`customFields/fieldDefsStore.ts`), so they do not gate on connection
// or an account.
//
// LAYOUT: a plain list under the title-and-back Hero `AppShell` draws, as on
// every destination in More.
//
// Row subtitles: none on the page rows bar Regions, whose subtitle is what is
// chosen (§7 — a navigation row's subtitle is live STATE, never an explanation
// of what is behind it). The field rows keep theirs
// because a count IS state, and Notifications keeps the reason slot free for
// §10's "Needs an account".
//
// PRIVACY: nothing here reads place data.
import { Fragment, useCallback, useState, type ReactNode } from "react";
import { Text } from "react-native";
import {
  abandonConfirm,
  contractSectionKeys,
  isSystemFieldDef,
  listedAttributeDefs,
  ownAttributeCountLabel,
  ownTypeCountLabel,
  SETTINGS,
  SETTINGS_LIST,
  type ScopedCustomFieldDef,
  type SectionKeysOn,
  t,
} from "@logjam/shared";

import { type CustomFieldEntity } from "../api/queries";
import { useAccountState } from "../auth/AccountStateContext";
import { capabilityRowProps } from "../auth/capabilities";
import { CLIENT_VERSION_LABEL } from "../config";
import { LegalLinks } from "./LegalLinks";
import {
  CustomFieldList,
  useCustomFieldForm,
} from "../customFields/CustomFieldsEditor";
import { useFieldDefs } from "../customFields/useFieldDefs";
import {
  isSystemPlaceType,
  PlaceTypeList,
  usePlaceTypeForm,
  type NewPlaceType,
} from "../places/PlaceTypesEditor";
import { useTypeAttributesStep } from "../customFields/useTypeAttributesStep";
import { useMirrorPlaceTypes } from "../sync/useSyncQueries";
import type { MirrorPlaceType } from "../sync/mirrorStore";
import { useConnectivity } from "../map/connectivity";
import { useRegions } from "../regionsPreference";
import { regionsSettingsRow } from "./regionChoice";
import { makeStyles, muted } from "../theme";
import {
  BottomSheet,
  Button,
  Row,
  ScreenScroll,
  SectionHeader,
  Toast,
  type Glyph,
  type ToastMessage,
} from "../ui";

/** The sub-pages, in the order someone goes looking for them. */
export type SettingsPage =
  | "display"
  | "regions"
  | "map"
  | "notifications"
  | "offline"
  | "privacy";

const copy = SETTINGS.copy;

const PAGE_ICONS: Record<SettingsPage, Glyph> = {
  display: "typography",
  regions: "region",
  map: "map",
  notifications: "notifications",
  offline: "device",
  privacy: "private",
};

type SheetMode =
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

export function SettingsScreen({
  onOpenPage,
}: {
  onOpenPage: (page: SettingsPage) => void;
}) {
  const styles = useStyles();

  const { accountState } = useAccountState();
  const online = useConnectivity() === "online";
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );

  // ── custom fields ────────────────────────────────────────────────────────
  // Two lists rather than a page: two rows behind a chevron would be a page
  // whose whole content is the two rows above it.
  const [sheet, setSheet] = useState<SheetMode>({ kind: "closed" });
  const tripFields = useFieldDefs("tripLog");
  const placeFields = useFieldDefs("place");

  const defsFor = (entity: CustomFieldEntity) =>
    entity === "tripLog" ? tripFields.defs : placeFields.defs;
  const setDefsFor = (
    entity: CustomFieldEntity,
    next: ScopedCustomFieldDef[],
  ) => {
    if (entity === "tripLog") tripFields.setDefs(next);
    else placeFields.setDefs(next);
  };

  const placeTypes = useMirrorPlaceTypes();
  const placeTypeForm = usePlaceTypeForm({
    open: sheet.kind === "placeTypeForm",
    editing: sheet.kind === "placeTypeForm" ? sheet.editing : null,
    onSaved: (message) => notify(message),
    onDone: () => setSheet({ kind: "placeTypes" }),
    onAdded: (type) => setSheet({ kind: "typeAttributes", type }),
  });
  const typeAttributes = useTypeAttributesStep({
    type: sheet.kind === "typeAttributes" ? sheet.type : null,
    onDone: () => setSheet({ kind: "placeTypes" }),
  });

  // Called unconditionally — it is a hook. The entity it is bound to is
  // whichever list is open; with the sheet closed the values are unused.
  const formEntity =
    sheet.kind === "fields" || sheet.kind === "fieldForm"
      ? sheet.entity
      : "place";
  const fieldForm = useCustomFieldForm({
    open: sheet.kind === "fieldForm",
    entity: formEntity,
    defs: defsFor(formEntity),
    editing: sheet.kind === "fieldForm" ? sheet.editing : null,
    onSaved: (next, message) => {
      setDefsFor(formEntity, next);
      notify(message);
    },
    onDone: () => setSheet({ kind: "fields", entity: formEntity }),
  });

  const regionIds = useRegions();
  const pageRow = (page: SettingsPage, subtitle?: string) => (
    <Row
      key={page}
      icon={PAGE_ICONS[page]}
      title={copy[page]}
      subtitle={subtitle}
      // Notifications is an account-backed page, so it says so on the way
      // in rather than after the tap (DESIGN.md). Offline and storage
      // opens for a guest and sorts its own rows.
      {...(page === "notifications"
        ? capabilityRowProps("serverPrefs", accountState, online)
        : {})}
      onPress={() => onOpenPage(page)}
      chevron
    />
  );

  // Exhaustive by type: a section the contract names and this screen does not
  // draw, or the reverse, fails `tsc` (`SETTINGS`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof SETTINGS, "gps">,
    () => ReactNode
  > = {
    display: () => pageRow("display"),
    regions: () => {
      const row = regionsSettingsRow(regionIds);
      return row && pageRow("regions", row.subtitle);
    },
    map: () => pageRow("map"),
    notifications: () => pageRow("notifications"),
    offline: () => pageRow("offline"),
    privacy: () => pageRow("privacy"),
    categories: () => (
      <>
        {/* A list you keep, not a preference you set — which is why the LIST
            sits here with the attribute lists. The form is also one tap from
            the Places tab's type rail ("New type", the chip at the end of it),
            because that is where a user notices they want another one; editing
            and deleting stay here, with the list of them. */}
        <SectionHeader title={copy.categories} />
        <Row
          icon="place"
          title={copy.placeTypes}
          subtitle={ownTypeCountLabel(
            (placeTypes.data ?? []).filter((type) => !isSystemPlaceType(type))
              .length,
          )}
          onPress={() => setSheet({ kind: "placeTypes" })}
          chevron
        />
      </>
    ),
    attributes: () => (
      <>
        <SectionHeader title={copy.attributes} />
        <Row
          icon="tag"
          title={copy.tripAttributes}
          subtitle={ownAttributeCountLabel(ownCount(tripFields.defs))}
          onPress={() => setSheet({ kind: "fields", entity: "tripLog" })}
          chevron
        />
        <Row
          icon="tag"
          title={copy.placeAttributes}
          subtitle={ownAttributeCountLabel(ownCount(placeFields.defs))}
          onPress={() => setSheet({ kind: "fields", entity: "place" })}
          chevron
        />
      </>
    ),
    about: () => (
      <>
        <SectionHeader title={copy.about} />
        <Text style={styles.version}>{CLIENT_VERSION_LABEL}</Text>
        <LegalLinks />
      </>
    ),
  };

  return (
    <>
      <ScreenScroll>
        {contractSectionKeys(SETTINGS, "gps").map((key) => (
          <Fragment key={key}>{sections[key]()}</Fragment>
        ))}
      </ScreenScroll>

      {/* One sheet, two modes (§6: never a second sheet — swap the content). */}
      <BottomSheet
        visible={sheet.kind !== "closed"}
        // Only a form holds typed work; the lists and the attributes step
        // (whose own form says so) back out without asking.
        discard={
          sheet.kind === "placeTypeForm" && placeTypeForm.dirty
            ? abandonConfirm("type", sheet.editing === null)
            : sheet.kind === "fieldForm" && fieldForm.dirty
              ? abandonConfirm("attribute", sheet.editing === null)
              : sheet.kind === "typeAttributes"
                ? typeAttributes.discard
                : null
        }
        // Inside the form, a drag or a backdrop tap means "back to the list".
        onClose={() => {
          if (sheet.kind === "typeAttributes") {
            typeAttributes.onClose();
            return;
          }
          setSheet((current) =>
            current.kind === "fieldForm"
              ? { kind: "fields", entity: current.entity }
              : { kind: "closed" },
          );
        }}
        title={
          sheet.kind === "typeAttributes"
            ? typeAttributes.title
            : sheetTitle(sheet)
        }
        // A sub-mode gets an arrow back to the list it came from, rather than
        // only a button at the far end of a scroll.
        onBack={
          sheet.kind === "fieldForm"
            ? () => setSheet({ kind: "fields", entity: sheet.entity })
            : sheet.kind === "placeTypeForm"
              ? () => setSheet({ kind: "placeTypes" })
              : sheet.kind === "typeAttributes"
                ? typeAttributes.onBack
                : undefined
        }
        footer={
          sheet.kind === "typeAttributes" ? (
            typeAttributes.footer
          ) : sheet.kind === "placeTypeForm" ? (
            placeTypeForm.footer
          ) : sheet.kind === "placeTypes" ? (
            <Button
              label={SETTINGS_LIST.copy.addPlaceType}
              icon="add"
              onPress={() => setSheet({ kind: "placeTypeForm", editing: null })}
            />
          ) : sheet.kind === "fieldForm" ? (
            fieldForm.footer
          ) : sheet.kind === "fields" ? (
            // PINNED, not the last row of the list: "add" is what this screen is
            // for, and a list long enough to need scrolling is exactly the list
            // you came here to add to.
            <Button
              label={SETTINGS_LIST.copy.addAttribute}
              icon="add"
              onPress={() =>
                setSheet({
                  kind: "fieldForm",
                  entity: sheet.entity,
                  editing: null,
                })
              }
            />
          ) : null
        }
      >
        {sheet.kind === "fields" ? (
          <CustomFieldList
            entity={sheet.entity}
            defs={listedAttributeDefs(defsFor(sheet.entity), {
              regions: regionIds,
            })}
            onEdit={(def) =>
              setSheet({
                kind: "fieldForm",
                entity: sheet.entity,
                editing: def,
              })
            }
          />
        ) : null}
        {sheet.kind === "fieldForm" ? fieldForm.body : null}
        {sheet.kind === "placeTypes" ? (
          <PlaceTypeList
            types={placeTypes.data ?? []}
            onEdit={(type) =>
              setSheet({ kind: "placeTypeForm", editing: type })
            }
          />
        ) : null}
        {sheet.kind === "placeTypeForm" ? placeTypeForm.body : null}
        {sheet.kind === "typeAttributes" ? typeAttributes.body : null}
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </>
  );
}

function sheetTitle(sheet: SheetMode): string {
  // The attributes step titles itself (`useTypeAttributesStep`).
  if (sheet.kind === "closed" || sheet.kind === "typeAttributes") return "";
  if (sheet.kind === "placeTypes") return t`Place types`;
  if (sheet.kind === "placeTypeForm") {
    return sheet.editing ? sheet.editing.name : t`New place type`;
  }
  if (sheet.kind === "fields") {
    return sheet.entity === "tripLog"
      ? copy.tripAttributes
      : copy.placeAttributes;
  }
  return sheet.editing
    ? sheet.editing.label
    : sheet.entity === "tripLog"
      ? t`New trip attribute`
      : t`New place attribute`;
}

/** Only the user's OWN attributes are counted: a built-in is not theirs. */
const ownCount = (defs: ScopedCustomFieldDef[]) =>
  defs.filter((def) => !isSystemFieldDef(def)).length;

const useStyles = makeStyles((theme, textRole) => ({
  version: { ...muted(theme, textRole.meta) },
}));
