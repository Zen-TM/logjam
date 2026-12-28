import { useState } from "react";
import {
  chooseImport,
  defaultImportChoice,
  IMPORT_PREVIEW,
  importOptions,
  isImportChoiceAllowed,
  planImport,
  PLACE_POINTS_COPY,
  SYSTEM_PLACE_TYPE_IDS,
  t,
  type ImportChoice,
  type ImportContents,
  type ScopedCustomFieldDef,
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
import type { TPlace, TPlaceType } from "../../placeUtils";
import PlacePicker from "../common/PlacePicker";
import { NewPlaceTypeFlow } from "../sidebar/panels/PlaceTypeSection";
import classes from "./ImportPreviewDialog.module.css";

const NEW_TYPE = "new";

/**
 * What a picked GPX, KML or GeoJSON file becomes, when it holds more than one
 * track or any waypoints. It offers what `importOptions` lists and the Import
 * button says what `planImport` will save (ADR 0056).
 */
export default function ImportPreviewDialog({
  contents,
  fileName,
  pointsAsPlaces,
  places,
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
  pointsAsPlaces: boolean;
  /** The user's own places: points can go on one of them. */
  places: TPlace[];
  placeTypes: TPlaceType[];
  onPlaceTypesChange: (types: TPlaceType[]) => void;
  placeDefs: ScopedCustomFieldDef[];
  onPlaceDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  uiPreferences: unknown;
  /** How many Ways are saved of how many, while it saves. */
  saving: { done: number; total: number } | null;
  error: string | null;
  /** `target` is the place the points go on, where the choice says so. */
  onImport: (
    choice: ImportChoice,
    placeTypeId: string,
    target: TPlace | null,
  ) => void;
  onClose: () => void;
}) {
  const options = importOptions(contents, { onPlace: places.length > 0 });
  const [target, setTarget] = useState<TPlace | null>(null);
  const [noTarget, setNoTarget] = useState(false);
  const [choice, setChoice] = useState(() =>
    defaultImportChoice(options, pointsAsPlaces),
  );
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

  // A chip carries no note, so the hint says why one is off.
  const waysHint =
    choice.waypoints === "none" && options.ways.includes("none")
      ? IMPORT_PREVIEW.waysKept
      : undefined;
  const waypointsHint =
    options.ways.length === 0
      ? undefined
      : choice.ways === "none"
        ? IMPORT_PREVIEW.pointsKept
        : options.waypoints.includes("onWay") && choice.ways !== "one"
          ? IMPORT_PREVIEW.onWayNeedsOne
          : undefined;

  return (
    <>
      <Dialog
        open={!makingType}
        title={IMPORT_PREVIEW.title}
        size="small"
        dismissible={!saving}
        onClose={onClose}
        footer={(requestClose) => (
          <>
            <Button onClick={requestClose}>{t`Cancel`}</Button>
            <Button
              variant="filled"
              busy={saving != null}
              onClick={() => {
                if (choice.waypoints === "onPlace" && !target)
                  setNoTarget(true);
                else onImport(choice, typeId, target);
              }}
            >
              {IMPORT_PREVIEW.button(
                plan.ways.length,
                plan.places.length,
                plan.points.length,
              )}
            </Button>
          </>
        )}
      >
        <div className={classes.step}>
          <p className={classes.lede}>
            {IMPORT_PREVIEW.lede(IMPORT_PREVIEW.holds(contents))}
          </p>

          {options.ways.length > 1 && (
            <>
              <SectionHeader
                title={IMPORT_PREVIEW.ways}
                count={contents.tracks.length}
              />
              <ChipRail
                label={t`What the tracks become`}
                value={choice.ways}
                options={chips("ways", IMPORT_PREVIEW.waysChoice)}
                onChange={(value) => choose("ways", value)}
                hint={waysHint}
                wrap
              />
            </>
          )}

          {options.waypoints.length > 1 && (
            <>
              <SectionHeader
                title={IMPORT_PREVIEW.points}
                count={contents.waypoints.length}
              />
              <ChipRail
                label={t`What the points become`}
                value={choice.waypoints}
                options={chips("waypoints", IMPORT_PREVIEW.pointsChoice)}
                onChange={(value) => choose("waypoints", value)}
                hint={waypointsHint}
                wrap
              />
            </>
          )}
          {choice.waypoints === "onPlace" && (
            <>
              <PlacePicker
                label={PLACE_POINTS_COPY.pickPlace}
                places={places}
                onSelect={(picked) => {
                  setTarget(picked);
                  setNoTarget(false);
                }}
                disabled={saving != null}
                inFlow
              />
              {target && (
                <p className={classes.note} role="status">
                  {PLACE_POINTS_COPY.pointsGoOn(target.name)}
                </p>
              )}
              {noTarget && (
                <ErrorBanner message={PLACE_POINTS_COPY.choosePlace} />
              )}
            </>
          )}
          {choice.waypoints === "places" && (
            <Select
              label={IMPORT_PREVIEW.placeType}
              hint={IMPORT_PREVIEW.placeTypeHint}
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
