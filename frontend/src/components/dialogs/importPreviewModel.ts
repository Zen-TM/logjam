// The words the import preview says about a file and about what pressing
// Import will do. What it offers and what it saves is `importSplit.ts`.
import {
  plural,
  t,
  type ImportContents,
  type ImportPlan,
} from "@logjam/shared";

/** What the file holds: "3 tracks · 28 points", or one of them. */
export function importHolds(contents: ImportContents): string {
  const parts = [];
  if (contents.tracks.length > 0)
    parts.push(plural(contents.tracks.length, "# track", "# tracks"));
  if (contents.waypoints.length > 0)
    parts.push(plural(contents.waypoints.length, "# point", "# points"));
  return parts.join(" · ");
}

const waysOf = (count: number) => plural(count, "# Way", "# Ways");
const placesOf = (count: number) => plural(count, "# Place", "# Places");

/** The Import button, saying what it will make: "Import 3 Ways and 28 Places". */
export function importButtonLabel(plan: ImportPlan): string {
  const ways = plan.ways.length;
  const places = plan.places.length;
  if (ways > 0 && places > 0)
    return t`Import ${waysOf(ways)} and ${placesOf(places)}`;
  return t`Import ${ways > 0 ? waysOf(ways) : placesOf(places)}`;
}

/** The toast for several Ways saved at once; one is told by name (`WAY_IMPORT.saved`). */
export const waysSaved = (count: number): string =>
  plural(
    count,
    "# Way is saved under Imports.",
    "# Ways are saved under Imports.",
  );
