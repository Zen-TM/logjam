// The import preview: what a picked GPX, KML, KMZ or GeoJSON file becomes.
//
// A file with one track and nothing else imports as one Way, as it always has.
// Any other file opens a sheet that asks what to make of it, offering only what
// `importOptions` says the file allows (shared/src/importSplit.ts, ADR 0056).
// Waypoints sent to Places that look like Places the user already has swap the
// sheet to a short review, never a second sheet (mobile/DESIGN.md §4).
//
// Used by the pickers on Saved and Places and the share sheet's "Open in
// Logjam". The pickers take any file: a GeoPDF goes to its own runner.
// Attaching a file to a Place, a received file and a plan import never open it:
// they stay one Way (`importVectorSource`).
//
// PRIVACY: names and coordinates are the user's own. Nothing here logs one.
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import {
  abandonConfirm,
  appendPoints,
  chooseImport,
  defaultImportChoice,
  importOptions,
  isImportChoiceAllowed,
  needsImportChoice,
  importFailureMessage,
  planImport,
  PLACE_POINTS_COPY,
  PLACES_ADD,
  PLACES_LIST,
  plural,
  ROPEWIKI_OFFER,
  SYSTEM_PLACE_TYPE_IDS,
  t,
  truncationHint,
  WAY_IMPORT,
  type ImportChoice,
  type ImportOptions,
  type Region,
  type ToastAction,
  type WaypointsChoice,
  type WaysChoice,
  IMPORT_PREVIEW,
} from "@logjam/shared";

import { importGeoPdfFile } from "../geopdf/importPipeline";
import { isGeoPdfImportRunning, runGeoPdfImport } from "../geopdf/importRunner";
import { makeStyles, muted, spacing, useTheme } from "../theme";
import { linkablePlaces } from "../places/linkablePlaces";
import type { MirrorPlace } from "../sync/mirrorStore";
import { placeTypeGlyph } from "../places/placeTypeIcon";
import { usePlaceTypeForm } from "../places/PlaceTypesEditor";
import { useMirrorPlaces, useMirrorPlaceTypes } from "../sync/useSyncQueries";
import {
  BottomSheet,
  Button,
  Chip,
  ChipRail,
  closedSheet,
  ErrorBanner,
  Field,
  FormStack,
  Row,
  TextField,
  type ChipOption,
} from "../ui";
import {
  createLiveImport,
  decidePlaces,
  importResultText,
  matchCandidatesFor,
  resolvePlaces,
  reviewChoiceOf,
  saveImport,
  undoImport,
  undoResultText,
  type ImportResult,
  type PlaceDecision,
  type ReviewChoice,
} from "./saveImport";
import type { VectorImport } from "./importsDb";
import { fetchCanyonList } from "./canyonList";
import { routePickedFile } from "./pickedRoute";
import {
  pickVectorFile,
  readImportPreview,
  type ImportPreview,
} from "./vectorImports";

type Mode = "choose" | "newType" | "review";

type Session = {
  /** Which import this is: a late answer for another one is dropped. */
  id: number;
  preview: ImportPreview;
  /** The region whose RopeWiki list this is; null for a file. */
  canyonsOf: Region | null;
  options: ImportOptions;
  choice: ImportChoice;
  placeTypeId: string;
  /** The place the points go on, and what was typed to find it. */
  target: string | null;
  query: string;
  mode: Mode;
  /** The waypoints' decisions, once the review step has been reached. */
  decisions: PlaceDecision[];
  answers: Record<number, ReviewChoice>;
  saving: boolean;
  error: string | null;
};

/** The sheet as it opens; `canyonsOf` for a region's RopeWiki list. */
function newSession(
  id: number,
  preview: ImportPreview,
  pointsAsPlaces: boolean,
  canyonsOf: Region | null,
  onPlace: boolean,
): Session {
  const options = importOptions(preview.contents, {
    // A region's list is of canyons: it makes places.
    onPlace: onPlace && !canyonsOf,
  });
  return {
    id,
    preview,
    canyonsOf,
    options,
    choice: defaultImportChoice(options, pointsAsPlaces),
    placeTypeId: canyonsOf
      ? SYSTEM_PLACE_TYPE_IDS.canyon
      : SYSTEM_PLACE_TYPE_IDS.marker,
    target: null,
    query: "",
    mode: "choose",
    decisions: [],
    answers: {},
    saving: false,
    error: null,
  };
}

export function useImportFlow({
  report,
  open,
  onSaved,
  fromPlaces = false,
}: {
  /** The screen's toast. */
  report: (text: string, tone: "done" | "error", action?: ToastAction) => void;
  /** Offered after an import that made only Ways, to show the first on the map. */
  open?: (record: VectorImport) => void;
  onSaved?: (result: ImportResult) => void;
  /** Points start as Places, and Ways say they are in Saved. */
  fromPlaces?: boolean;
}): {
  /** Read the picked file, then import it or open the preview. Throws what the parser throws. */
  begin: (uri: string, name: string) => Promise<void>;
  /**
   * Pick any file and send it where its contents say. Answers where it went,
   * null when nothing was imported or a pick is already under way. `onVector`
   * runs before a vector file is parsed, which can take seconds. Throws what
   * `begin` throws.
   */
  pick: (onVector?: () => void) => Promise<"geoPdf" | "vector" | null>;
  /**
   * Fetch a region's RopeWiki list and offer it as Canyons. Does nothing while
   * one is being fetched, and drops the answer when `wanted` says the user has
   * moved on. Throws when the list can't be had.
   */
  beginCanyons: (region: Region, wanted: () => boolean) => Promise<void>;
  sheet: ReactNode;
} {
  const styles = useStyles();
  const types = useMirrorPlaceTypes();
  // Points can only go on a place of the user's own.
  const places = useMirrorPlaces();
  const owned = useMemo(
    () => (places.data ?? []).filter((place) => place.syncRole === "owner"),
    [places.data],
  );
  const hasPlaces = owned.length > 0;
  const [session, setSession] = useState<Session | null>(null);

  const announce = useCallback(
    (result: ImportResult) => {
      const first = result.ways[0];
      let action: ToastAction | undefined;
      if (
        result.points ||
        result.placeIds.length + result.restores.length > 0
      ) {
        action = {
          label: t`Undo`,
          onPress: () => {
            undoImport(result).then(
              (kept) => report(undoResultText(kept), "done"),
              (err: unknown) => {
                console.error(err);
                report(t`Couldn't undo that import.`, "error");
              },
            );
          },
        };
      } else if (open && first) {
        action = { label: t`Open`, onPress: () => open(first) };
      }
      report(importResultText(result, fromPlaces), "done", action);
      onSaved?.(result);
    },
    [fromPlaces, onSaved, open, report],
  );

  // The import that owns the sheet (or is being read), null when none does.
  // A second `begin` while one is under way is refused, and an await that
  // finishes for an import that has since closed changes nothing.
  const [live] = useState(createLiveImport);
  const close = () => {
    live.release();
    setSession(null);
  };

  const begin = useCallback(
    async (uri: string, name: string) => {
      const id = live.tryClaim();
      if (id === null) {
        report(t`Finish the import that is open first.`, "error");
        return;
      }
      try {
        const preview = await readImportPreview(uri, name);
        if (!needsImportChoice(preview.contents)) {
          const choice = defaultImportChoice(
            importOptions(preview.contents),
            fromPlaces,
          );
          const plan = planImport(preview.contents, choice, preview.baseName);
          const result = await saveImport({
            preview,
            plan,
            placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
            create: [],
            same: [],
          });
          live.release();
          announce(result);
          return;
        }
        setSession(newSession(id, preview, fromPlaces, null, hasPlaces));
      } catch (err) {
        live.release();
        throw err;
      }
    },
    [announce, fromPlaces, hasPlaces, live, report],
  );

  const fetching = useRef(false);
  const beginCanyons = useCallback(
    async (region: Region, wanted: () => boolean) => {
      if (fetching.current) return;
      const id = live.tryClaim();
      if (id === null) {
        report(t`Finish the import that is open first.`, "error");
        return;
      }
      fetching.current = true;
      try {
        const preview = await fetchCanyonList(region);
        if (wanted()) setSession(newSession(id, preview, true, region, false));
        else live.release();
      } catch (err) {
        live.release();
        throw err;
      } finally {
        fetching.current = false;
      }
    },
    [live, report],
  );

  // Held from the tap until the file is read: the OS picker rejects a second
  // call, and a second picker would open over a file still being parsed.
  const picking = useRef(false);
  const pick = useCallback(
    async (onVector?: () => void) => {
      if (picking.current) return null;
      picking.current = true;
      try {
        const asset = await pickVectorFile();
        if (!asset) return null;
        // The head only: a GeoPDF is too big to read into JS (ADR 0008).
        const head = await FileSystem.readAsStringAsync(asset.uri, {
          encoding: FileSystem.EncodingType.Base64,
          position: 0,
          length: 4096,
        });
        const route = routePickedFile(
          asset.name,
          Uint8Array.from(atob(head), (c) => c.charCodeAt(0)),
        );
        if (route.to === "csv" || route.to === "unknown") {
          report(
            route.to === "csv" ? WAY_IMPORT.csvOnWeb : WAY_IMPORT.unknownOnGps,
            "error",
          );
          return null;
        }
        if (route.to === "geoPdf") {
          // Read first: a second import is refused, with its own toast.
          const refused = isGeoPdfImportRunning();
          // Not awaited: it runs in the background and toasts its own outcome.
          void runGeoPdfImport("GeoPDF", (onProgress, token) =>
            importGeoPdfFile(asset.name, asset.uri, onProgress, token),
          );
          return refused ? null : "geoPdf";
        }
        onVector?.();
        await begin(asset.uri, route.name);
        return "vector";
      } finally {
        picking.current = false;
      }
    },
    [begin, report],
  );

  /** `id` names the import a late answer belongs to: another one's is left alone. */
  const update = (changes: Partial<Session>, id = live.id()) =>
    setSession((current) =>
      current && current.id === id ? { ...current, ...changes } : current,
    );

  const typeForm = usePlaceTypeForm({
    open: session?.mode === "newType",
    editing: null,
    onSaved: (message) => report(message, "done"),
    onDone: () => update({ mode: "choose" }),
    onAdded: (type) => update({ placeTypeId: type.id, mode: "choose" }),
  });

  if (!session) return { begin, pick, beginCanyons, sheet: closedSheet };
  const { preview, options, choice, mode, saving } = session;

  const plan = planImport(preview.contents, choice, preview.baseName);
  const resolved = resolvePlaces(session.decisions, session.answers);
  const target = owned.find((place) => place.id === session.target) ?? null;

  const failed = (err: unknown) => {
    console.error(err);
    update(
      { saving: false, error: importFailureMessage(err, WAY_IMPORT.failed) },
      session.id,
    );
  };

  const save = async (decisions: PlaceDecision[]) => {
    update({ saving: true, error: null });
    try {
      const { create, same } = resolvePlaces(decisions, session.answers);
      const result = await saveImport({
        preview,
        plan,
        placeTypeId: session.placeTypeId,
        create,
        same,
        onto: target?.id,
      });
      if (live.isLive(session.id)) close();
      announce(result);
    } catch (err) {
      failed(err);
    }
  };

  // Matching runs before anything is written, so a review can still be backed
  // out of with nothing made. Everything on the sheet is locked while it runs
  // (`saving`), and an answer for a sheet that has since closed is dropped.
  const submit = async () => {
    if (choice.waypoints === "onPlace") {
      // Said here, before anything is written.
      const fits = target
        ? appendPoints(target.points ?? [], plan.points, Crypto.randomUUID)
        : { error: PLACE_POINTS_COPY.choosePlace };
      if ("error" in fits) return update({ error: fits.error });
    }
    if (plan.places.length === 0) return save([]);
    update({ saving: true, error: null });
    try {
      const decisions = decidePlaces(
        plan.places,
        await matchCandidatesFor(session.placeTypeId),
      );
      if (!live.isLive(session.id)) return;
      if (decisions.some((decision) => decision.kind === "review")) {
        update(
          { decisions, answers: {}, mode: "review", saving: false },
          session.id,
        );
        return;
      }
      await save(decisions);
    } catch (err) {
      failed(err);
    }
  };

  const choose = <F extends keyof ImportChoice>(
    field: F,
    value: ImportChoice[F],
  ) =>
    update({
      choice: chooseImport(options, choice, field, value),
      error: null,
    });

  const waysOptions: ChipOption<WaysChoice>[] = options.ways.map((value) => ({
    value,
    label: IMPORT_PREVIEW.waysChoice[value],
    disabled: saving || !isImportChoiceAllowed(options, choice, "ways", value),
  }));
  const pointsOptions: ChipOption<WaypointsChoice>[] = options.waypoints.map(
    (value) => ({
      value,
      label: IMPORT_PREVIEW.pointsChoice[value],
      disabled:
        saving || !isImportChoiceAllowed(options, choice, "waypoints", value),
    }),
  );
  const typeOptions: ChipOption[] = (types.data ?? []).map((type) => ({
    value: type.id,
    label: type.name,
    icon: placeTypeGlyph(type.iconKey),
    hue: type.color,
    disabled: saving,
  }));

  const holds = IMPORT_PREVIEW.holds(preview.contents);

  const importLabel = IMPORT_PREVIEW.button(
    plan.ways.length,
    mode === "review" ? resolved.create.length : plan.places.length,
    plan.points.length,
  );
  const importButton = (onPress: () => void) => (
    <View style={styles.footer}>
      {session.error ? <ErrorBanner message={session.error} /> : null}
      <Button label={importLabel} onPress={onPress} loading={saving} />
    </View>
  );

  let title: string = WAY_IMPORT.file;
  let back: (() => void) | undefined;
  let footer: ReactNode = importButton(() => void submit());
  let body: ReactNode;

  if (mode === "newType") {
    title = PLACES_LIST.copy.newType;
    back = () => update({ mode: "choose", error: null });
    footer = typeForm.footer;
    body = typeForm.body;
  } else if (mode === "review") {
    title = t`Already in your Places?`;
    back = () => update({ mode: "choose", error: null });
    footer = importButton(() => void save(session.decisions));
    body = (
      <FormStack>
        <Text style={styles.hint}>
          {plural(
            session.decisions.filter((d) => d.kind === "review").length,
            "# point looks like a Place you already have.",
            "# points look like Places you already have.",
          )}
        </Text>
        {session.decisions.map((decision, i) =>
          decision.kind === "review" ? (
            <Field key={i} label={decision.place.name}>
              <ChipRail<ReviewChoice>
                options={[
                  {
                    value: "same",
                    label: t`Same as ${decision.match.candidate.name}`,
                    disabled: saving,
                  },
                  {
                    value: "new",
                    label: t`Add as a new Place`,
                    disabled: saving,
                  },
                ]}
                value={reviewChoiceOf(decision, session.answers[i])}
                onChange={(answer) =>
                  update({ answers: { ...session.answers, [i]: answer } })
                }
              />
            </Field>
          ) : null,
        )}
      </FormStack>
    );
  } else if (session.canyonsOf) {
    title = PLACES_ADD.copy.importRopewiki;
    body = (
      <Text style={styles.hint}>
        {ROPEWIKI_OFFER.confirmBodyGps(session.canyonsOf)}
      </Text>
    );
  } else {
    body = (
      <FormStack>
        <Text style={styles.hint}>{holds}</Text>
        {waysOptions.length > 1 ? (
          <Field
            label={IMPORT_PREVIEW.ways}
            hint={
              choice.waypoints === "none" && options.waypoints.length > 0
                ? IMPORT_PREVIEW.waysKept
                : undefined
            }
          >
            <ChipRail
              options={waysOptions}
              value={choice.ways}
              onChange={(value) => choose("ways", value)}
            />
          </Field>
        ) : null}
        {pointsOptions.length > 1 ? (
          <Field
            label={IMPORT_PREVIEW.points}
            hint={
              choice.ways === "none" && options.ways.length > 0
                ? IMPORT_PREVIEW.pointsKept
                : options.waypoints.includes("onWay") && choice.ways !== "one"
                  ? IMPORT_PREVIEW.onWayNeedsOne
                  : undefined
            }
          >
            <ChipRail
              options={pointsOptions}
              value={choice.waypoints}
              onChange={(value) => choose("waypoints", value)}
            />
          </Field>
        ) : null}
        {choice.waypoints === "places" ? (
          <Field label={IMPORT_PREVIEW.placeType}>
            <ChipRail
              options={typeOptions}
              value={session.placeTypeId}
              onChange={(placeTypeId) => update({ placeTypeId })}
              trailing={
                <Chip
                  label={PLACES_LIST.copy.newType}
                  icon="add"
                  dashed
                  disabled={saving}
                  onPress={() => update({ mode: "newType" })}
                />
              }
            />
          </Field>
        ) : null}
        {choice.waypoints === "onPlace" ? (
          <PlaceChoice
            places={owned}
            target={target}
            query={session.query}
            onQuery={(query) => update({ query })}
            onPick={(id) => update({ target: id, error: null })}
            disabled={saving}
          />
        ) : null}
      </FormStack>
    );
  }

  return {
    begin,
    pick,
    beginCanyons,
    sheet: (
      <BottomSheet
        visible
        title={title}
        // Choices only, bar the new type's form: its name is typed.
        discard={
          mode === "newType" && typeForm.dirty
            ? abandonConfirm("type", true)
            : null
        }
        onBack={back && (() => !saving && back())}
        onClose={back ? () => !saving && back() : close}
        closable={!saving}
        footer={footer}
      >
        {body}
      </BottomSheet>
    ),
  };
}

/** Which place the points go on: a search over the user's own. */
function PlaceChoice({
  places,
  target,
  query,
  onQuery,
  onPick,
  disabled,
}: {
  places: MirrorPlace[];
  target: MirrorPlace | null;
  query: string;
  onQuery: (query: string) => void;
  onPick: (placeId: string) => void;
  disabled: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const { visible, hiddenCount } = linkablePlaces(places, query);
  const hint = truncationHint(visible.length, hiddenCount);
  return (
    <>
      <TextField
        label={PLACE_POINTS_COPY.pickPlace}
        value={query}
        onChangeText={onQuery}
        autoCapitalize="none"
      />
      {target ? (
        <Text style={styles.hint} accessibilityLiveRegion="polite">
          {PLACE_POINTS_COPY.pointsGoOn(target.name)}
        </Text>
      ) : null}
      {visible.map((place) => (
        <Row
          key={place.id}
          icon={place.id === target?.id ? "done" : "place"}
          hue={theme.accent}
          title={place.name}
          selected={place.id === target?.id}
          disabled={disabled}
          onPress={() => onPick(place.id)}
        />
      ))}
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      {visible.length === 0 ? (
        <Text style={styles.hint}>{t`No place of yours matches that.`}</Text>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  hint: { ...muted(theme, textRole.detail) },
  footer: { gap: spacing(1) },
}));
