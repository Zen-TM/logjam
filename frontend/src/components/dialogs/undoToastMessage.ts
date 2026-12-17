import { plural, t } from "@logjam/shared";
import type { UndoImportResult } from "../../placeUtils";

/** "3 Ways and 2 places", "3 trips", or null when every count is zero. */
const nouns = (
  places: number | undefined,
  trips: number | undefined,
  ways = 0,
) => {
  const [a, b, c] = [
    ways ? plural(ways, "# Way", "# Ways") : null,
    places ? plural(places, "# place", "# places") : null,
    trips ? plural(trips, "# trip", "# trips") : null,
  ].filter((noun): noun is string => noun !== null);
  return c ? t`${a}, ${b} and ${c}` : b ? t`${a} and ${b}` : (a ?? null);
};

/**
 * The toast after Undo. `ways` is how many Ways the import saved and Undo
 * deleted, which the API's result does not count. A count an older API leaves
 * out reads as zero.
 */
export function undoToastMessage(result: UndoImportResult, ways = 0): string {
  const removed = nouns(result.deletedPlaces, result.deletedTrips, ways);
  const restored = nouns(result.restoredPlaces, result.restoredTrips);
  const head =
    removed && restored
      ? t`Import undone — ${removed} removed, ${restored} restored.`
      : removed
        ? t`Import undone — ${removed} removed.`
        : restored
          ? t`Import undone — ${restored} restored.`
          : t`Import undone.`;
  const kept = result.keptFields
    ? plural(
        result.keptFields,
        "# field you changed since stays as you left it.",
        "# fields you changed since stay as you left them.",
      )
    : "";
  return [head, kept].filter(Boolean).join(" ");
}
