// The kinds of line a user keeps: Logjam Web's Ways page rail and Logjam GPS's
// Saved tab. Guard: `ways.test.ts`.
import type { IconIdea } from "../icons.js";
import { plural, t } from "../i18n.js";
import type {
  ImportContents,
  WaypointsChoice,
  WaysChoice,
} from "../importSplit.js";

/** In the order Logjam Web's rail offers them. Routes first: the only kind
 *  authored there. */
export const WAY_KINDS = ["route", "track", "import"] as const;

export type WayKind = (typeof WAY_KINDS)[number];

/**
 * What each kind IS, never where it lives. `label` is one of them, `plural`
 * a chip that labels the group.
 */
export const WAY_KIND_WORDS: Record<
  WayKind,
  { label: string; plural: string; icon: IconIdea }
> = {
  route: { label: t`Route`, plural: t`Routes`, icon: "route" },
  // Not named for a format ("GPX & KML"), and not for lines ("Ways"): a row is
  // a whole file the user brought in, and may hold points and polygons as
  // readily as lines.
  import: { label: t`Import`, plural: t`Imports`, icon: "importedFile" },
  track: { label: t`Track`, plural: t`Tracks`, icon: "track" },
};

/**
 * Adding a file of lines, named the same on both clients. `menu` says what it
 * takes, for Logjam Web's Ways menu; `file` is the short name, for a way in
 * that takes more than lines or where the format is already clear.
 */
export const WAY_IMPORT = {
  menu: t`Import GPX, KML or GeoJSON`,
  file: t`Import a file`,
  saved: (name: string) => t`“${name}” is saved under Imports.`,
  /** `saved` and `savedMany` for an import started from another list, which
   *  has to say where the lines went. */
  savedInWays: (name: string) => t`“${name}” is saved in Ways, under Imports.`,
  savedManyInWays: (count: number) =>
    plural(
      count,
      "# Way is saved in Ways, under Imports.",
      "# Ways are saved in Ways, under Imports.",
    ),
  /** `saved` and `savedMany` on Logjam GPS for an import started from Places,
   *  where Ways are listed in the Saved tab. */
  savedInSaved: (name: string) =>
    t`“${name}” is in the Saved tab, under Imports.`,
  savedManyInSaved: (count: number) =>
    plural(
      count,
      "# Way is in the Saved tab, under Imports.",
      "# Ways are in the Saved tab, under Imports.",
    ),
  /** Logjam GPS has no CSV importer. */
  csvOnWeb: t`Logjam GPS can't read CSV files. Import this one on Logjam Web.`,
  /** A file that is none of what Logjam GPS takes, wherever it came from. */
  unknownOnGps: t`Can't open this file. Logjam GPS can import GeoPDF, GPX, KML/KMZ and GeoJSON files.`,
  /** An import made straight into a plan, not into the account. */
  addedToPlan: (name: string) => t`“${name}” is in the plan.`,
  failed: t`Couldn't import that file.`,
  running: t`Another file is still importing. Try again when it finishes.`,
  /** Several Ways saved at once; one is told by name (`saved`). */
  savedMany: (count: number) =>
    plural(
      count,
      "# Way is saved under Imports.",
      "# Ways are saved under Imports.",
    ),
} as const;

/**
 * The import preview's words, the same on both clients. What it offers and
 * saves is `importSplit.ts`. "Points", not "waypoints": the glossary
 * (`copyRules.ts`).
 */
const ON_WAY = t`On the Way`;
const AS_ONE_WAY = t`As one Way`;

export const IMPORT_PREVIEW = {
  title: t`Import this file`,
  /** "This file holds 3 tracks · 28 points." */
  lede: (holds: string) => t`This file holds ${holds}.`,
  ways: t`Ways`,
  points: t`Points`,
  placeType: t`Place type`,
  waysChoice: {
    one: AS_ONE_WAY,
    perTrack: t`One Way per track`,
    none: t`Don't import`,
  } satisfies Record<WaysChoice, string>,
  pointsChoice: {
    places: t`As separate Places`,
    onWay: ON_WAY,
    onPlace: t`As points on a place`,
    none: t`Don't import`,
  } satisfies Record<WaypointsChoice, string>,
  /** Why a disabled chip is disabled, said where the chips are. */
  waysKept: t`The points are left out, so the Ways stay.`,
  pointsKept: t`The Ways are left out, so the points stay.`,
  onWayNeedsOne: t`“${ON_WAY}” needs “${AS_ONE_WAY}”.`,
  placeTypeHint: t`Points only match places of this type.`,
  /** What the file holds: "3 tracks · 28 points", or one of them. */
  holds: (contents: ImportContents): string =>
    [
      contents.tracks.length > 0
        ? plural(contents.tracks.length, "# track", "# tracks")
        : null,
      contents.waypoints.length > 0
        ? plural(contents.waypoints.length, "# point", "# points")
        : null,
    ]
      .filter((part) => part !== null)
      .join(" · "),
  /** The Import button, saying what it will make: "Import 3 Ways and 28 Places",
   *  or "Done" when every point is already a Place and nothing is left to make. */
  button: (ways: number, places: number, points = 0): string => {
    if (ways === 0 && places === 0 && points === 0) return t`Done`;
    const waysText = plural(ways, "# Way", "# Ways");
    const placesText = plural(places, "# Place", "# Places");
    const pointsText = plural(points, "# point", "# points");
    // The points go to one place or to Places, never both.
    const other = points > 0 ? pointsText : places > 0 ? placesText : null;
    if (ways > 0 && other) return t`Import ${waysText} and ${other}`;
    return t`Import ${ways > 0 ? waysText : (other ?? placesText)}`;
  },
} as const;
