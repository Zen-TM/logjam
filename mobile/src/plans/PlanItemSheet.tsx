// A plan place's, way's or file's ⋯ (`planItemVerbs`, the declaration Logjam
// Web's menu renders from), and the form behind Edit, as modes of one sheet
// (mobile/DESIGN.md §4). Save a copy is the caller's sheet, and Download the
// system's folder picker: each opens once this one has closed. Any refused write fetches the plan again and fails
// the save with the API's sentence over the form, which keeps what was typed
// and shows the plan's value under a field the plan changed meanwhile
// (`tripPlanInPlanNow`); an item gone from the plan closes the sheet.
import { Fragment, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  abandonConfirm,
  ApiError,
  itemFieldDefs,
  itemPatch,
  itemSourcesError,
  itemWordGroups,
  itemWords,
  ITEM_ATTR,
  mediaDisplayName,
  recordedFileLabel,
  messageFromError,
  planItemDeleteConfirm,
  planDocumentKind,
  planItemVerbs,
  pointBox,
  positionText,
  positionWords,
  readPosition,
  sourcesLine,
  sourceWords,
  tripPlanAdoptTheirs,
  tripPlanInPlanNow,
  tripPlanSetAsideRows,
  tripPlanSame,
  tripPlanTheirsChanged,
  TRIP_PLAN_PAGE,
  type ItemWords,
  type PlanItemVerbId,
  type TripPlanFile,
  type TripPlanItem,
  type TripPlanRole,
  displayUnits,
  t,
  wordSources,
} from "@logjam/shared";

import { unavailableReasonText } from "../auth/capabilities";
import { AttributeTable } from "../customFields/CustomFieldValues";
import { useMapPick, type OpenPointPicker } from "../map/useMapPick";
import { SourceFields } from "../places/SourceFields";
import { makeStyles, muted, spacing, useTheme } from "../theme";
import {
  BottomSheet,
  Button,
  ErrorBanner,
  FormStack,
  Row,
  SectionHeader,
  TextField,
  confirm,
} from "../ui";
import { deletePlanItem, patchPlanItem } from "./plansApi";
import { afterPlanWrite } from "./plansCache";
import { PlanDateEditor, PlanPlaceFields } from "./PlanPlaceFields";
import { placeFormProblem } from "./planPlaceForm";

const copy = TRIP_PLAN_PAGE.copy;
const OFFLINE = unavailableReasonText("needs-connection");

export const itemTitle = (item: TripPlanItem) =>
  item.kind === "media" ? mediaDisplayName(item.item) : item.name;

export function PlanItemSheet({
  item,
  current,
  planId,
  role,
  me,
  archived,
  online,
  onPickOnMap,
  onClose,
  onSave,
  onDownload,
  onPhone,
  onInfo,
  onError,
}: {
  /** The item whose ⋯ this is; null while closed. */
  item: TripPlanItem | null;
  /** That item as the plan now has it, once fetched again. */
  current: TripPlanItem | null;
  planId: string;
  role: TripPlanRole;
  /** The caller's user id: a member changes only what they added. */
  me: string | null;
  archived: boolean;
  online: boolean;
  onPickOnMap: OpenPointPicker;
  onClose: () => void;
  /** Save a copy: the caller opens its sheet. */
  onSave: (item: TripPlanItem) => void;
  /** Download: the caller writes the file to a folder the user picks. */
  onDownload: (file: TripPlanFile) => void;
  /** The file is on this phone, so Download needs no connection. */
  onPhone: boolean;
  onInfo: (message: string) => void;
  onError: (message: string) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<ItemWords>({ name: "", notes: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The attribute whose date the picker is choosing, drawn in this sheet in
  // place of the form, as the place edit does.
  const [dateKey, setDateKey] = useState<string | null>(null);
  // Reset for each item the sheet opens on.
  const [shownFor, setShownFor] = useState<string | null>(null);
  // What a Save compares against: the item as opened, then as the plan was
  // fetched again. `opened` is what "changed meanwhile" is measured from.
  const [seen, setSeen] = useState<TripPlanItem | null>(null);
  const [opened, setOpened] = useState<ItemWords | null>(null);
  const [moved, setMoved] = useState(false);
  // A Save was tried: the Position shows what is wrong with it.
  const [asked, setAsked] = useState(false);
  // The units are in the key: the form's length text and its conversion are in
  // one unit, so a change of units reseeds it (dropping what was typed) rather
  // than saving feet as metres. Guard: `lengthFieldClients.test.ts` ("every form
  // of a length field converts it").
  const key = item ? `${item.kind}:${item.id}|${displayUnits()}` : null;
  if (key !== shownFor) {
    setShownFor(key);
    setEditing(false);
    setDateKey(null);
    setError(null);
    setAsked(false);
    setSeen(item);
    setMoved(false);
    setOpened(item ? itemWords(item) : null);
    if (item) setValues(itemWords(item));
  } else if (seen && current && !tripPlanSame(current, seen)) {
    setValues(
      tripPlanAdoptTheirs(
        itemWords(seen),
        values,
        itemWords(current),
        itemWordGroups(seen),
      ).values,
    );
    setSeen(current);
    setMoved(true);
  }
  const nowWords = current ? itemWords(current) : null;
  /** The plan's words under a field the user edited and the plan changed. */
  const theirs = (field: string) =>
    moved &&
    nowWords &&
    opened &&
    tripPlanTheirsChanged([field], values, nowWords, opened)
      ? tripPlanInPlanNow(nowWords[field])
      : undefined;
  // A Save a copy is parked and opened from `onClosed`: a sheet can't open
  // while this one is closing.
  const parked = useRef<(() => void) | null>(null);

  const file = item?.kind === "media" ? item : null;
  const isDocument =
    file != null && planDocumentKind(file.item.mediaType) != null;
  const runs = (id: PlanItemVerbId) => online || (id === "download" && onPhone);
  const verbs = item
    ? planItemVerbs(
        role,
        {
          kind: item.kind,
          mine: item.addedBy?.id === me,
          mediaType: file?.item.mediaType,
        },
        { archived },
      )
    : [];

  const confirmDelete = async (target: TripPlanItem) => {
    const ok = await confirm(
      planItemDeleteConfirm(
        itemTitle(target),
        target.kind === "place" ? target.media.length : 0,
      ),
    );
    if (!ok) return;
    deletePlanItem(planId, target.kind, target.id)
      .then(() => afterPlanWrite(planId))
      .then(() => onInfo(copy.itemDeleted))
      .catch((err: unknown) => {
        if (err instanceof ApiError) void afterPlanWrite(planId);
        onError(messageFromError(err, copy.itemDeleteFailed));
      });
  };

  const run = (id: PlanItemVerbId, target: TripPlanItem) => {
    if (id === "edit") return setEditing(true);
    if (id === "save") parked.current = () => onSave(target);
    if (id === "download" && target.kind === "media")
      parked.current = () => onDownload(target);
    onClose();
    if (id === "delete") confirmDelete(target);
  };

  async function submit(target: TripPlanItem) {
    // The list the form draws (`attrDefs`), checked here and handed to the
    // patch: the plan may have moved the place since `seen` was fetched.
    const defs = target.kind === "place" ? itemFieldDefs(target) : [];
    if (target.kind === "place") {
      setAsked(true);
      const problem = placeFormProblem(values, defs, seen ?? target);
      if (problem) return setError(problem);
    }
    const base = seen ?? target;
    const patch = itemPatch(base, values, defs);
    if (!patch) return onClose();
    setBusy(true);
    try {
      await patchPlanItem(planId, base.kind, base.id, patch);
      await afterPlanWrite(planId);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        // Changed, gone, or no longer theirs: fetched again, so the form
        // shows the plan's words; gone or not theirs closes it.
        await afterPlanWrite(planId);
        const message = messageFromError(err, copy.itemSaveFailed);
        if (err.status === 409) setError(message);
        else {
          onClose();
          onError(message);
        }
      } else setError(messageFromError(err, copy.itemSaveFailed));
    } finally {
      setBusy(false);
    }
  }

  const attrDefs = item?.kind === "place" ? itemFieldDefs(item) : [];
  const sourcesError =
    asked && editing && seen?.kind === "place"
      ? itemSourcesError(values, itemWords(seen))
      : null;
  const set = (next: Record<string, string>) => {
    setValues((was) => ({ ...was, ...next }));
    setError(null);
    setAsked(false);
  };
  const reference =
    item?.kind === "place" ? pointBox(item.longitude, item.latitude) : null;
  const mapPick = useMapPick((point) =>
    set(
      positionWords(positionText(point.latitude, point.longitude), reference),
    ),
  );
  const pickOnMap = () => {
    const read = readPosition(values.position ?? "", reference);
    mapPick.leave(() => onPickOnMap("error" in read ? null : read));
  };
  // Inside Edit, every way out is back to the ⋯, not away with what was typed.
  const back = dateKey
    ? () => setDateKey(null)
    : editing
      ? () => setEditing(false)
      : undefined;
  const dateDef = attrDefs.find((def) => def.key === dateKey);
  const dateValue = dateKey ? (values[ITEM_ATTR + dateKey] ?? "") : "";
  const dirty =
    editing &&
    !dateKey &&
    seen != null &&
    !tripPlanSame(values, itemWords(seen));
  return (
    <BottomSheet
      visible={item !== null && !mapPick.away}
      discard={
        dirty
          ? abandonConfirm(
              item?.kind === "place" ? "place" : isDocument ? "file" : "way",
              false,
            )
          : null
      }
      onClose={back ?? onClose}
      onBack={back}
      closable={!busy}
      onClosed={() => {
        const open = parked.current;
        parked.current = null;
        open?.();
      }}
      title={
        dateKey
          ? (dateDef?.label ?? t`Date`)
          : editing
            ? item?.kind === "place"
              ? copy.itemEditPlace
              : isDocument
                ? copy.itemEditFile
                : copy.itemEditWay
            : item
              ? itemTitle(item)
              : ""
      }
      footer={
        editing && !dateKey && item ? (
          <FormStack>
            {error ? <ErrorBanner message={error} /> : null}
            <Button
              label={copy.sectionSave}
              icon="done"
              loading={busy}
              disabled={!online}
              disabledReason={OFFLINE}
              reasonShown
              onPress={() => void submit(item)}
            />
            {/* The button only dims: the words go under it (ui/Button.tsx). */}
            {online ? null : <Text style={styles.note}>{OFFLINE}</Text>}
          </FormStack>
        ) : undefined
      }
    >
      {item && !editing ? (
        <View style={styles.verbs}>
          {item.kind === "media" && recordedFileLabel(item.item) ? (
            <Text style={styles.note}>{recordedFileLabel(item.item)}</Text>
          ) : null}
          {verbs.map((verb, at, all) => (
            <Fragment key={verb.id}>
              {verb.separated && at > 0 && !all[at - 1].separated ? (
                <View style={styles.rule} />
              ) : null}
              <Row
                icon={verb.icon}
                hue={verb.danger ? theme.warning : undefined}
                title={verb.label}
                subtitle={runs(verb.id) ? verb.disabledReason : OFFLINE}
                disabled={!runs(verb.id) || verb.disabledReason != null}
                onPress={() => run(verb.id, item)}
              />
            </Fragment>
          ))}
        </View>
      ) : null}
      {item && editing && dateKey ? (
        <PlanDateEditor
          value={dateValue}
          onChange={(day) => set({ [ITEM_ATTR + dateKey]: day })}
          onClear={() => {
            set({ [ITEM_ATTR + dateKey]: "" });
            setDateKey(null);
          }}
        />
      ) : null}
      {item && editing && !dateKey ? (
        <FormStack>
          <TextField
            label={copy.itemName}
            value={values.name}
            hint={theirs("name")}
            autoCapitalize="sentences"
            onChangeText={(name) => set({ name })}
          />
          {item.kind === "place" ? (
            <>
              <PlanPlaceFields
                values={values}
                defs={attrDefs}
                set={set}
                onPickDate={setDateKey}
                onPickOnMap={pickOnMap}
                // A short grid reference reads at the point the form opened with.
                reference={pointBox(item.longitude, item.latitude)}
                asked={asked}
                theirs={theirs}
              />
              <SourceFields
                rows={wordSources(values)}
                error={
                  sourcesError && {
                    index: sourcesError.index,
                    message: sourcesError.error,
                    field: sourcesError.field,
                  }
                }
                onChange={(rows) => set(sourceWords(rows))}
              />
              {theirs("sources") != null && nowWords ? (
                <Text style={styles.note}>
                  {tripPlanInPlanNow(sourcesLine(nowWords))}
                </Text>
              ) : null}
              {item?.kind === "place" &&
              tripPlanSetAsideRows(item).length > 0 ? (
                <>
                  <SectionHeader title={copy.placeSetAside} />
                  <Text style={styles.note}>{copy.placeSetAsideHint}</Text>
                  <AttributeTable rows={tripPlanSetAsideRows(item)} />
                </>
              ) : null}
            </>
          ) : null}
        </FormStack>
      ) : null}
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  verbs: { gap: spacing(1) },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: theme.line },
  note: { ...muted(theme, textRole.detail) },
}));
