// What an import preview saves: its Ways (vectorImports.ts) and its waypoints
// as Places, all on this phone, so it works with no signal and for a guest
// (ADR 0056, ADR 0007). A waypoint is matched only against Places of the type
// it lands in, one at a time: ten waypoints called "Anchor" are ten decisions.
//
// PRIVACY: names and coordinates are the user's own. Nothing here logs one.
import * as Crypto from "expo-crypto";
import {
  appendPoints,
  defaultsToMergeOnImport,
  matchCandidatesOfType,
  defsForType,
  matchPlace,
  mergeAdditions,
  PLACE_MAX_ALT_NAMES,
  PLACE_NAME_MAX_LENGTH,
  PLACE_POINTS_COPY,
  plannedPlaceDetails,
  plural,
  setFieldValues,
  t,
  type ImportPlan,
  type MatchCandidate,
  type PlannedPlace,
  type ScoredCandidate,
  WAY_IMPORT,
  withoutPoints,
} from "@logjam/shared";

import { unionBbox, type Bbox } from "../offline/artifactGroups";
import { loadFieldDefs } from "../customFields/fieldDefsStore";
import { getMirrorPlace, listMirrorPlaces } from "../sync/mirrorStore";
import { withOneMirrorNotify } from "../sync/syncDb";
import {
  createPlaceLocal,
  deletePlaceLocal,
  updatePlaceLocal,
} from "../sync/outbox";
import {
  deleteVectorImport,
  saveImportWays,
  type ImportPreview,
} from "./vectorImports";
import type { VectorImport } from "./importsDb";

export type PlaceDecision =
  | { kind: "create"; place: PlannedPlace }
  /** Already in the user's Places, near enough that it needs no question. */
  | { kind: "existing"; place: PlannedPlace; placeId: string }
  | {
      kind: "review";
      place: PlannedPlace;
      match: ScoredCandidate;
      /** What `defaultsToMergeOnImport` suggests: "Same as" rather than "Add as new". */
      sameByDefault: boolean;
    };

export type ReviewChoice = "same" | "new";

/** One decision per waypoint, in file order. `candidates` are the Places of the chosen type. */
export function decidePlaces(
  places: readonly PlannedPlace[],
  candidates: MatchCandidate[],
): PlaceDecision[] {
  return places.map((place) => {
    const result = matchPlace(place, candidates);
    if (result.confidence === "auto" && result.best)
      return { kind: "existing", place, placeId: result.best.candidate.id };
    if (result.confidence === "review" && result.best) {
      return {
        kind: "review",
        place,
        match: result.best,
        sameByDefault: defaultsToMergeOnImport(result.best),
      };
    }
    return { kind: "create", place };
  });
}

/** The Places of `placeTypeId` the user owns: what a waypoint of that type may match. */
export async function matchCandidatesFor(
  placeTypeId: string,
): Promise<MatchCandidate[]> {
  const owned = (await listMirrorPlaces()).filter(
    (place) => place.syncRole === "owner",
  );
  return matchCandidatesOfType(owned, placeTypeId);
}

/** A review row's answer: the user's own, else what the match suggests. */
export function reviewChoiceOf(
  decision: PlaceDecision & { kind: "review" },
  chosen: ReviewChoice | undefined,
): ReviewChoice {
  return chosen ?? (decision.sameByDefault ? "same" : "new");
}

/**
 * Which waypoints become Places, which are Places already, and how many.
 * `chosen` holds the user's answers to the review rows, by decision index.
 */
export function resolvePlaces(
  decisions: readonly PlaceDecision[],
  chosen: Readonly<Record<number, ReviewChoice>>,
): {
  create: PlannedPlace[];
  same: SamePlace[];
  existing: number;
} {
  const create: PlannedPlace[] = [];
  const same: SamePlace[] = [];
  decisions.forEach((decision, i) => {
    if (decision.kind === "existing")
      same.push({ placeId: decision.placeId, place: decision.place });
    else if (
      decision.kind === "create" ||
      reviewChoiceOf(decision, chosen[i]) === "new"
    )
      create.push(decision.place);
    else
      same.push({
        placeId: decision.match.candidate.id,
        place: decision.place,
      });
  });
  return { create, same, existing: same.length };
}

/** A waypoint that is a Place the user already has. */
export type SamePlace = { placeId: string; place: PlannedPlace };

/** The fields an import wrote on a Place, each as it was and as written. */
export type PlaceRestore = {
  placeId: string;
  before: Record<string, unknown>;
  wrote: Record<string, unknown>;
};

export type ImportResult = {
  ways: VectorImport[];
  /** The Places this import made, for Undo. */
  placeIds: string[];
  /** Waypoints that were already in the user's Places. */
  existing: number;
  /** What this import added to Places it did not make, for Undo. */
  restores: PlaceRestore[];
  /** The points it put on a place, for Undo. */
  points?: { placeId: string; name: string; ids: string[] };
  /** West, south, east, north over every Way and Place saved; null when none was. */
  bbox: [number, number, number, number] | null;
};

/** The box round `boxes` and `points`, or null when there is nothing in them. */
export function importBbox(
  boxes: readonly (readonly [number, number, number, number])[],
  points: readonly { latitude: number; longitude: number }[],
): Bbox | null {
  return unionBbox([
    ...boxes.map((box): Bbox => [...box]),
    ...points.map(
      ({ latitude, longitude }): Bbox => [
        longitude,
        latitude,
        longitude,
        latitude,
      ],
    ),
  ]);
}

/**
 * Save the Ways, then the Places. All or none: a failure removes whatever this
 * import had made. The screens reload once, at the end. Guard: saveImport.test.ts.
 */
export function saveImport(request: SaveRequest): Promise<ImportResult> {
  return withOneMirrorNotify(() => saveAll(request));
}

type SaveRequest = {
  preview: ImportPreview;
  plan: ImportPlan;
  placeTypeId: string;
  create: readonly PlannedPlace[];
  same: readonly SamePlace[];
  /** The place `plan.points` go on. */
  onto?: string | null;
};

/** The place's freshest points with the file's after them. Throws when there
 *  is no such place any more, or they don't all fit. */
async function withFilePoints(placeId: string, planned: ImportPlan["points"]) {
  const place = await getMirrorPlace(placeId);
  if (!place) throw new Error("The place for the points has gone");
  const added = appendPoints(place.points ?? [], planned, () =>
    Crypto.randomUUID(),
  );
  if ("error" in added) throw new Error("The points don't fit on the place");
  return { ...added, name: place.name };
}

async function saveAll({
  preview,
  plan,
  placeTypeId,
  create,
  same,
  onto,
}: SaveRequest): Promise<ImportResult> {
  const result: ImportResult = {
    ways: [],
    placeIds: [],
    existing: same.length,
    restores: [],
    bbox: null,
  };
  const points = plan.points.length > 0 ? onto : null;
  // Before anything is written: points that don't fit save nothing.
  if (points) await withFilePoints(points, plan.points);
  try {
    result.ways = await saveImportWays(preview, plan.ways);
    const defs =
      create.length + same.length > 0
        ? defsForType(await loadFieldDefs("place"), placeTypeId)
        : [];
    for (const place of create) {
      result.placeIds.push(
        await createPlaceLocal({
          name: place.name.slice(0, PLACE_NAME_MAX_LENGTH),
          latitude: place.latitude,
          longitude: place.longitude,
          placeTypeId,
          ...plannedPlaceDetails(place, defs),
        }),
      );
    }
    await addToSamePlaces(result, same, defs);
    if (points) {
      // Read again: the Ways took a while, and a sync may have landed.
      const next = await withFilePoints(points, plan.points);
      await updatePlaceLocal(points, { points: next.points });
      result.points = { placeId: points, name: next.name, ids: next.added };
    }
    result.bbox = importBbox(
      result.ways.map((way) => way.bbox),
      points ? [...create, ...plan.points] : create,
    );
  } catch (err) {
    await undoImport(result).catch(() => {});
    throw err;
  }
  return result;
}

/**
 * Fill what a matched Place lacks from its waypoint, never changing what it
 * has: Logjam Web's merge under its default policy.
 */
async function addToSamePlaces(
  result: ImportResult,
  same: readonly SamePlace[],
  defs: Parameters<typeof plannedPlaceDetails>[1],
): Promise<void> {
  for (const { placeId, place } of same) {
    // Read each time: two waypoints may be the same Place.
    const stored = await getMirrorPlace(placeId);
    if (!stored) continue;
    const additions = mergeAdditions(stored, plannedPlaceDetails(place, defs));
    if (!additions) continue;
    const fields = {
      ...additions,
      ...(additions.altNames && {
        altNames: additions.altNames.slice(0, PLACE_MAX_ALT_NAMES),
      }),
    };
    const before: Record<string, unknown> = {
      notes: stored.notes ?? null,
      altNames: stored.altNames,
      fieldValues: stored.fieldValues ?? {},
    };
    await updatePlaceLocal(placeId, fields);
    result.restores.push({ placeId, before, wrote: fields });
  }
}

// A missing value and a null one are the same value: setFieldValues drops a
// key set to null.
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const asMap = (value: unknown) => (value ?? {}) as Record<string, unknown>;

/**
 * Put back each field, and each attribute, that still holds what the import
 * wrote; one changed since is kept and added to `kept` (ADR 0037), once however
 * many waypoints wrote to it.
 */
async function takeBack(
  { placeId, before, wrote }: PlaceRestore,
  kept: Set<string>,
): Promise<void> {
  const stored = await getMirrorPlace(placeId);
  if (!stored) return;
  const fields: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(wrote)) {
    const now = (stored as unknown as Record<string, unknown>)[field];
    if (field === "fieldValues") {
      const patch: Record<string, unknown> = {};
      for (const [key, written] of Object.entries(asMap(value))) {
        const was = asMap(before[field])[key];
        if (same(written, was)) continue;
        if (same(asMap(now)[key], written)) patch[key] = was ?? null;
        else if (!same(asMap(now)[key], was))
          kept.add(JSON.stringify([placeId, field, key]));
      }
      if (Object.keys(patch).length > 0)
        fields[field] = setFieldValues(now, patch);
    } else if (same(now, value)) fields[field] = before[field];
    else if (!same(now, before[field]))
      kept.add(JSON.stringify([placeId, field]));
  }
  if (Object.keys(fields).length > 0) await updatePlaceLocal(placeId, fields);
}

/**
 * Delete what an import made and take back what it added, and nothing else.
 * Every step is attempted; the first failure is thrown once the rest have been
 * tried. Returns how many fields were kept because they changed since.
 */
export async function undoImport(result: ImportResult): Promise<number> {
  const kept = new Set<string>();
  const { points } = result;
  const steps = [
    ...(points
      ? [
          async () => {
            const stored = await getMirrorPlace(points.placeId);
            if (stored)
              await updatePlaceLocal(points.placeId, {
                points: withoutPoints(stored.points ?? [], points.ids),
              });
          },
        ]
      : []),
    // Newest first, so a Place added to twice ends as it began.
    ...[...result.restores]
      .reverse()
      .map((restore) => () => takeBack(restore, kept)),
    ...result.placeIds.map((id) => () => deletePlaceLocal(id)),
    ...result.ways.map((way) => () => deleteVectorImport(way.id)),
  ];
  const failures: unknown[] = [];
  await withOneMirrorNotify(async () => {
    for (const run of steps) {
      try {
        await run();
      } catch (error) {
        failures.push(error);
      }
    }
  });
  if (failures.length > 0) throw failures[0];
  return kept.size;
}

/** The toast line for an Undo that kept `kept` fields. */
export function undoResultText(kept: number): string {
  const done = t`Import undone.`;
  if (kept === 0) return done;
  const stayed = plural(
    kept,
    "# field you changed since stays as you left it.",
    "# fields you changed since stay as you left them.",
  );
  return t`${done} ${stayed}`;
}

/** The toast line for a finished import. `fromPlaces`: Ways alone say where
 *  they went, since the list it started on won't show them. */
export function importResultText(
  result: ImportResult,
  fromPlaces = false,
): string {
  const ways = result.ways.length;
  const places = result.placeIds.length;
  if (result.points) {
    const added = PLACE_POINTS_COPY.imported(
      result.points.ids.length,
      result.points.name,
    );
    if (ways === 0) return added;
    const imported = t`Imported ${plural(ways, "# Way", "# Ways")}.`;
    return t`${imported} ${added}`;
  }
  if (ways > 0 && places === 0 && result.existing === 0 && fromPlaces) {
    return ways === 1
      ? WAY_IMPORT.savedInSaved(result.ways[0].name)
      : WAY_IMPORT.savedManyInSaved(ways);
  }
  const added = new Set(result.restores.map((r) => r.placeId)).size;
  if (ways === 1 && places === 0 && result.existing === 0) {
    return WAY_IMPORT.saved(result.ways[0].name);
  }
  const waysText = plural(ways, "# Way", "# Ways");
  const placesText = plural(places, "# Place", "# Places");
  const addedText =
    added > 0
      ? plural(added, "Added details to # Place.", "Added details to # Places.")
      : "";
  const imported =
    ways > 0 && places > 0
      ? t`Imported ${waysText} and ${placesText}.`
      : ways > 0
        ? t`Imported ${waysText}.`
        : places > 0
          ? t`Imported ${placesText}.`
          : "";
  const made =
    imported && addedText
      ? t`${imported} ${addedText}`
      : imported || addedText || t`Nothing new to import.`;
  if (result.existing === 0) return made;
  const already = plural(
    result.existing,
    "# was already in your Places.",
    "# were already in your Places.",
  );
  return t`${made} ${already}`;
}

/**
 * Which import owns the sheet. A second one is refused while this is held, and
 * an await that finishes for an import that has since closed is told so.
 */
export function createLiveImport() {
  let issued = 0;
  let current: number | null = null;
  return {
    id: () => current,
    /** The new import's id, or null while another one holds the sheet. */
    tryClaim: () => (current === null ? (current = ++issued) : null),
    release: () => {
      current = null;
    },
    isLive: (id: number) => current === id,
  };
}
