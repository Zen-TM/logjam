import { useState } from "react";
import {
  chooseImport,
  defaultImportChoice,
  importOptions,
  isImportChoiceAllowed,
  planImport,
  SYSTEM_PLACE_TYPE_IDS,
  t,
  type ImportChoice,
  type ImportContents,
  type ScopedCustomFieldDef,
  type WaypointsChoice,
  type WaysChoice,
} from "@logjam/shared";
import {
  Button,
  ChipRail,
  Dialog,
  ErrorBanner,
  ProgressBar,
  SectionHeader,
  Select,
  type ChipOption,
} from "../../ui";
import type { TPlaceType } from "../../placeUtils";
import { NewPlaceTypeFlow } from "../sidebar/panels/PlaceTypeSection";
import { importButtonLabel, importHolds } from "./importPreviewModel";
import classes from "./ImportPreviewDialog.module.css";

const NEW_TYPE = "new";

const WAYS_LABELS: Record<WaysChoice, string> = {
  one: t`As one Way`,
  perTrack: t`One Way per track`,
  none: t`Don't import`,
};
const WAYPOINTS_LABELS: Record<WaypointsChoice, string> = {
  places: t`As separate Places`,
  onWay: t`On the Way`,
  none: t`Don't import`,
};

/**
 * What a picked GPX, KML or GeoJSON file becomes, when it holds more than one
 * track or any waypoints. It offers what `importOptions` lists and the Import
 * button says what `planImport` will save (ADR 0056).
 */
export default function ImportPreviewDialog({
  contents,
  fileName,
  placeTypes,
  onPlaceTypesChange,
  placeDefs,
  onPlaceDefsChange,
  uiPreferences,
  saving,
  error,
  onImport,
  onClose,
}: {
  contents: ImportContents;
  /** The name the file goes by as one Way, which a track with no name is numbered from. */
  fileName: string;
  placeTypes: TPlaceType[];
  onPlaceTypesChange: (types: TPlaceType[]) => void;
  placeDefs: ScopedCustomFieldDef[];
  onPlaceDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  uiPreferences: unknown;
  /** How many Ways are saved of how many, while it saves. */
  saving: { done: number; total: number } | null;
  error: string | null;
  onImport: (choice: ImportChoice, placeTypeId: string) => void;
  onClose: () => void;
}) {
  const options = importOptions(contents);
  const [choice, setChoice] = useState(() => defaultImportChoice(options));
  const [typeId, setTypeId] = useState<string>(
    placeTypes.some((type) => type.id === SYSTEM_PLACE_TYPE_IDS.marker)
      ? SYSTEM_PLACE_TYPE_IDS.marker
      : (placeTypes[0]?.id ?? SYSTEM_PLACE_TYPE_IDS.marker),
  );
  const [makingType, setMakingType] = useState(false);
  const plan = planImport(contents, choice, fileName);

  const chips = <F extends keyof ImportChoice>(
    field: F,
    labels: Record<ImportChoice[F], string>,
  ): ChipOption<ImportChoice[F]>[] =>
    (options[field] as ImportChoice[F][]).map((value) => ({
      value,
      label: labels[value],
      disabled: !isImportChoiceAllowed(options, choice, field, value),
    }));
  const choose = <F extends keyof ImportChoice>(
    field: F,
    value: ImportChoice[F],
  ) => setChoice((current) => chooseImport(options, current, field, value));

  // Dropping what the other section keeps is refused, and so is "On the Way"
  // off "As one Way": the hint says which, since a chip carries no note.
  const waysHint =
    choice.waypoints === "none" && options.waypoints.length > 0
      ? t`The points are left out, so the Ways stay.`
      : undefined;
  const waypointsHint =
    options.waypoints.includes("onWay") && choice.ways !== "one"
      ? t`“On the Way” needs “As one Way”.`
      : choice.ways === "none"
        ? t`The Ways are left out, so the points stay.`
        : undefined;

  return (
    <>
      <Dialog
        open
        title={t`Import this file`}
        size="small"
        dismissible={!saving}
        onClose={onClose}
        footer={(requestClose) => (
          <>
            <Button onClick={requestClose}>{t`Cancel`}</Button>
            <Button
              variant="filled"
              busy={saving != null}
              onClick={() => onImport(choice, typeId)}
            >
              {importButtonLabel(plan)}
            </Button>
          </>
        )}
      >
        <div className={classes.step}>
          <p
            className={classes.lede}
          >{t`This file holds ${importHolds(contents)}.`}</p>

          {options.ways.length > 0 && (
            <>
              <SectionHeader title={t`Ways`} count={contents.tracks.length} />
              <ChipRail
                label={t`What the tracks become`}
                value={choice.ways}
                options={chips("ways", WAYS_LABELS)}
                onChange={(value) => choose("ways", value)}
                hint={waysHint}
                wrap
              />
            </>
          )}

          {options.waypoints.length > 0 && (
            <>
              <SectionHeader
                title={t`Points`}
                count={contents.waypoints.length}
              />
              <ChipRail
                label={t`What the points become`}
                value={choice.waypoints}
                options={chips("waypoints", WAYPOINTS_LABELS)}
                onChange={(value) => choose("waypoints", value)}
                hint={waypointsHint}
                wrap
              />
              {choice.waypoints === "places" && (
                <Select
                  label={t`Place type`}
                  hint={t`Points only match places of this type.`}
                  value={typeId}
                  onChange={(event) =>
                    event.target.value === NEW_TYPE
                      ? setMakingType(true)
                      : setTypeId(event.target.value)
                  }
                >
                  {placeTypes.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.name}
                    </option>
                  ))}
                  <option value={NEW_TYPE}>{t`New type…`}</option>
                </Select>
              )}
            </>
          )}

          {saving && (
            <>
              <p className={classes.note} role="status">
                {saving.total > 1
                  ? t`Saving ${Math.min(saving.done + 1, saving.total)} of ${saving.total} Ways…`
                  : t`Saving…`}
              </p>
              <ProgressBar
                label={t`Importing`}
                value={
                  saving.total > 1
                    ? (saving.done / saving.total) * 100
                    : undefined
                }
              />
            </>
          )}
          {error && <ErrorBanner message={error} />}
        </div>
      </Dialog>

      {makingType && (
        <NewPlaceTypeFlow
          types={placeTypes}
          onTypesChange={(types) => {
            const made = types.find(
              (type) => !placeTypes.some((known) => known.id === type.id),
            );
            onPlaceTypesChange(types);
            if (made) setTypeId(made.id);
          }}
          placeDefs={placeDefs}
          onPlaceDefsChange={onPlaceDefsChange}
          uiPreferences={uiPreferences}
          onClose={() => setMakingType(false)}
        />
      )}
    </>
  );
}
