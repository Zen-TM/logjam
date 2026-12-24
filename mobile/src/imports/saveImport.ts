// What an import preview saves: its Ways (vectorImports.ts) and its waypoints
// as Places, all on this phone, so it works with no signal and for a guest
// (ADR 0056, ADR 0007). A waypoint is matched only against Places of the type
// it lands in, one at a time: ten waypoints called "Anchor" are ten decisions.
//
// PRIVACY: names and coordinates are the user's own. Nothing here logs one.
import {
  defaultsToMergeOnImport,
  matchCandidatesOfType,
  matchPlace,
  PLACE_NAME_MAX_LENGTH,
  plural,
  t,
  type ImportPlan,
  type MatchCandidate,
  type PlannedPlace,
  type ScoredCandidate,
  WAY_IMPORT,
} from "@logjam/shared";

import { unionBbox, type Bbox } from "../offline/artifactGroups";
import { listMirrorPlaces } from "../sync/mirrorStore";
import { createPlaceLocal, deletePlaceLocal } from "../sync/outbox";
import {
  deleteVectorImport,
  saveImportWays,
  type ImportPreview,
} from "./vectorImports";
import type { VectorImport } from "./importsDb";

export type PlaceDecision =
  | { kind: "create"; place: PlannedPlace }
  /** Already in the user's Places, near enough that it needs no question. */
  | { kind: "existing"; place: PlannedPlace }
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
    if (result.confidence === "auto") return { kind: "existing", place };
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
 * Which waypoints become Places, and how many were already there.
 * `chosen` holds the user's answers to the review rows, by decision index.
 */
export function resolvePlaces(
  decisions: readonly PlaceDecision[],
  chosen: Readonly<Record<number, ReviewChoice>>,
): { create: PlannedPlace[]; existing: number } {
  const create: PlannedPlace[] = [];
  let existing = 0;
  decisions.forEach((decision, i) => {
    if (decision.kind === "existing") existing += 1;
    else if (
      decision.kind === "create" ||
      reviewChoiceOf(decision, chosen[i]) === "new"
    )
      create.push(decision.place);
    // "Same as" writes nothing: what Logjam Web's merge would leave of the
    // matched Place (importSplit.test.ts).
    else existing += 1;
  });
  return { create, existing };
}

export type ImportResult = {
  ways: VectorImport[];
  /** The Places this import made, for Undo. */
  placeIds: string[];
  /** Waypoints that were already in the user's Places. */
  existing: number;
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
 * import had made. Guard: saveImport.test.ts.
 */
export async function saveImport({
  preview,
  plan,
  placeTypeId,
  create,
  existing,
}: {
  preview: ImportPreview;
  plan: ImportPlan;
  placeTypeId: string;
  create: readonly PlannedPlace[];
  existing: number;
}): Promise<ImportResult> {
  const result: ImportResult = {
    ways: [],
    placeIds: [],
    existing,
    bbox: null,
  };
  try {
    result.ways = await saveImportWays(preview, plan.ways);
    for (const place of create) {
      result.placeIds.push(
        await createPlaceLocal({
          name: place.name.slice(0, PLACE_NAME_MAX_LENGTH),
          latitude: place.latitude,
          longitude: place.longitude,
          placeTypeId,
        }),
      );
    }
    result.bbox = importBbox(
      result.ways.map((way) => way.bbox),
      create,
    );
  } catch (err) {
    await undoImport(result).catch(() => {});
    throw err;
  }
  return result;
}

/**
 * Delete what an import made, and nothing else. Every delete is attempted;
 * the first failure is thrown once the rest have been tried.
 */
export async function undoImport(result: ImportResult): Promise<void> {
  const deletes = [
    ...result.placeIds.map((id) => () => deletePlaceLocal(id)),
    ...result.ways.map((way) => () => deleteVectorImport(way.id)),
  ];
  let failure: { error: unknown } | null = null;
  for (const run of deletes) {
    try {
      await run();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/** The toast line for a finished import. `fromPlaces`: Ways alone say where
 *  they went, since the list it started on won't show them. */
export function importResultText(
  result: ImportResult,
  fromPlaces = false,
): string {
  const ways = result.ways.length;
  const places = result.placeIds.length;
  if (ways > 0 && places === 0 && result.existing === 0 && fromPlaces) {
    return ways === 1
      ? WAY_IMPORT.savedInSaved(result.ways[0].name)
      : WAY_IMPORT.savedManyInSaved(ways);
  }
  if (ways === 1 && places === 0 && result.existing === 0) {
    return WAY_IMPORT.saved(result.ways[0].name);
  }
  const waysText = plural(ways, "# Way", "# Ways");
  const placesText = plural(places, "# Place", "# Places");
  const made =
    ways > 0 && places > 0
      ? t`Imported ${waysText} and ${placesText}.`
      : ways > 0
        ? t`Imported ${waysText}.`
        : places > 0
          ? t`Imported ${placesText}.`
          : t`Nothing new to import.`;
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
