// Matching place rows to the places the user already has, shared by the CSV
// Places import and a file's waypoints sent to Places (both run through
// UnifiedImportDialog). Pure, so each decision is testable without the dialog.
import {
  defaultsToMergeOnImport,
  haversineMeters,
  matchPlace,
  plannedPlaceDetails,
  type MatchCandidate,
  type PlannedPlace,
} from "@logjam/shared";
import type { ReviewDecision } from "../components/dialogs/MatchReview";
import type { BulkPlaceRow } from "../placeUtils";
import { placeRowDecision, type PreparedPlaceRow } from "./prepareRows";

/** What the review step shows and the import sends, each keyed by `placeRowKey`. */
export type PlaceRowMatches = {
  decisions: Record<string, ReviewDecision>;
  options: Record<string, MatchCandidate[]>;
  /** Metres from the row to each option, aligned with `options`. */
  distances: Record<string, (number | null)[]>;
  bestGuessId: Record<string, string | null>;
  /** The name as the file wrote it, shown in the review. */
  displayName: Record<string, string>;
  /** Rows that matched confidently and merge without being shown. */
  autoMergeId: Record<string, string>;
};

/**
 * One key per row, never per name: a waypoint file often repeats a name
 * ("Anchor") at different spots, and each is its own place. Guard:
 * matchPlaceRows.test.ts.
 */
export const placeRowKey = (row: PreparedPlaceRow): string =>
  String(row.rowIndex);

/**
 * A file's waypoints as the rows the Places import prepares from a CSV.
 * `defs` are the attributes of the type they land in.
 */
export function waypointRows(
  places: readonly PlannedPlace[],
  defs: Parameters<typeof plannedPlaceDetails>[1],
): PreparedPlaceRow[] {
  return places.map((place, rowIndex) => {
    const { name, latitude, longitude } = place;
    return {
      rowIndex,
      sourceName: name,
      input: {
        name,
        latitude,
        longitude,
        ...plannedPlaceDetails(place, defs),
      },
    };
  });
}

/** `candidates` are the places the rows may merge into: those of their own type. */
export function matchPlaceRows(
  rows: readonly PreparedPlaceRow[],
  candidates: MatchCandidate[],
): PlaceRowMatches {
  const matches: PlaceRowMatches = {
    decisions: {},
    options: {},
    distances: {},
    bestGuessId: {},
    displayName: {},
    autoMergeId: {},
  };
  for (const row of rows) {
    const key = placeRowKey(row);
    matches.displayName[key] = row.sourceName;
    const result = matchPlace(
      {
        name: row.sourceName,
        altNames: row.input.altNames,
        latitude: row.input.latitude,
        longitude: row.input.longitude,
      },
      candidates,
    );
    const decision = placeRowDecision(result);
    if (decision === "merge" && result.best) {
      matches.autoMergeId[key] = result.best.candidate.id;
    } else if (decision === "create") {
      matches.decisions[key] = { kind: "create" };
    } else {
      matches.options[key] = result.candidates.map((c) => c.candidate);
      // matchPlace reports Infinity for candidates beyond its coarse bbox (a
      // matching-logic guard, not a distance), so the true one is computed.
      matches.distances[key] = result.candidates.map((c) =>
        haversineMeters(
          row.input.latitude,
          row.input.longitude,
          c.candidate.latitude,
          c.candidate.longitude,
        ),
      );
      matches.bestGuessId[key] = result.best?.candidate.id ?? null;
      // The guess is offered, but only a match the coordinates corroborate
      // arrives chosen: merging is the destructive direction.
      matches.decisions[key] =
        result.best && defaultsToMergeOnImport(result.best)
          ? { kind: "link", id: result.best.candidate.id }
          : { kind: "create" };
    }
  }
  return matches;
}

/** The rows to post: each merges into the place its own key resolved to, or is created. */
export function resolvePlaceRows(
  rows: readonly PreparedPlaceRow[],
  matches: Pick<PlaceRowMatches, "decisions" | "autoMergeId">,
): BulkPlaceRow[] {
  return rows.map((row) => {
    const key = placeRowKey(row);
    const autoId = matches.autoMergeId[key];
    const decision = matches.decisions[key];
    const resolution: BulkPlaceRow["resolution"] = autoId
      ? { kind: "merge", placeId: autoId }
      : decision?.kind === "link"
        ? { kind: "merge", placeId: decision.id }
        : { kind: "create" };
    return { data: row.input, resolution };
  });
}
