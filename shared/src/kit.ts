/**
 * KIT_COMPONENTS — the component list of both UI kits, declared once.
 *
 * `both` means the kit exports it on Logjam Web AND Logjam GPS, under this
 * name and with the same prop names where the concept is the same. A
 * platform-only entry says why in one line, so a missing twin is a decision
 * somebody made, never a gap nobody noticed.
 *
 * Each client's `ui/kit.test.ts` holds its barrel to EXACTLY its set (`both`
 * plus its own). A component is a PascalCase value export of the barrel; a
 * helper (a hook, a constant, a function) is not PascalCase and a type is not a
 * value, so neither is counted. A new component starts here.
 */
export type KitPlatform = "both" | "web" | "gps";

export type KitEntry =
  { platform: "both" } | { platform: "web" | "gps"; reason: string };

const both: KitEntry = { platform: "both" };
const web = (reason: string): KitEntry => ({ platform: "web", reason });
const gps = (reason: string): KitEntry => ({ platform: "gps", reason });

export const KIT_COMPONENTS = {
  // — actions —
  Button: both,
  IconButton: both,
  Icon: both,
  TextLink: gps("Logjam Web writes a native anchor, styled by the page"),
  MapButton: web("floats over the map; Logjam GPS's map chrome is its own"),
  MapButtonGroup: web("one shadowed block of MapButtons"),
  MapPointDot: web(
    "the dot a press on the map leaves at the spot it asked about; Logjam GPS asks in a sheet and draws its cursor in the map layers",
  ),

  // — chips and filters —
  Chip: both,
  ChipPicker: both,
  ChipRail: both,
  RangePills: both,
  ColourScale: both, // a colour key as one strip with its numbers (the weather bar)
  Scrubber: both, // a bounded run of steps dragged through, over the map (the weather bar)
  AttributeFilter: both,
  DateRangeFilter: gps(
    "a date range as two bounds that open the sheet's DatePicker; Logjam Web uses two date inputs in a FilterField",
  ),
  DateRangeField: web(
    "a date range in one calendar; Logjam GPS's DatePicker takes the same range",
  ),
  FilterField: web(
    "a filter's label, summary and clear; Logjam GPS's sheet lays its own",
  ),

  // — rows, tiles and lists —
  Row: both,
  ListEnd: both,
  RowList: web("a list of rows with arrow keys; touch has no arrow keys"),
  SwitchRow: both,
  SectionHeader: both,
  Avatar: both,
  IconTile: both,
  TileCheckbox: web(
    "a card that ticks under a pointer; touch selects by press-and-hold",
  ),
  SelectionMark: gps(
    "the checkbox a row shows during a multi-select; Logjam Web uses TileCheckbox",
  ),
  SelectionBar: both,
  SelectionHint: web("the selection keys; Logjam GPS has no keyboard"),
  SelectionVerb: web(
    "a verb in the selection bar, in words; Logjam GPS's bar draws its own buttons",
  ),
  SettingsRow: web(
    "a setting as a line with its control; Logjam GPS composes Row and Toggle",
  ),
  InfoTip: web("a hover and focus tooltip; touch has no hover"),

  // — numbers and state —
  StatGrid: both,
  Meter: both,
  ActivitySpark: both,
  ForecastRail: both,
  StatusPill: both,
  ProgressBar: web("Logjam GPS draws progress as Row's bottom bar"),
  ProfileChart: both,
  Notice: both,
  MapBanner: gps(
    "a mode in the map's top row at the search button's height; Logjam Web's Notice column has room for the whole sentence",
  ),
  NavReadout: gps(
    "the distance and bearing to a place as two figures at the head of the map's notice stack; Logjam Web is used at a desk and has no navigate-to-point (mapPoint contract)",
  ),
  CardActions: gps(
    "a card footer's buttons share its width; Logjam Web's cards are wide enough that buttons keep their natural size (Row.module.css)",
  ),
  RequestRow: gps(
    "a Row that answers a request with Accept and Decline in its card; Logjam Web's rows carry the same pair as footer Buttons (NotificationsPanel)",
  ),
  RequestAnswers: gps(
    "the Accept and Decline pair inside a card; Logjam Web's rows carry the same pair as footer Buttons (NotificationsPanel)",
  ),
  SyncStatusPills: gps(
    "the offline and waiting-to-sync pair in every list hero; a phone is the one that goes offline",
  ),

  ToastHost: gps(
    "the one place a toast shows; Logjam Web's ToastProvider is its host",
  ),

  // — form controls —
  TextField: both,
  PasswordField: both, // a TextField with a button that shows what was typed
  PositionField: both, // a place's one Position text, read as the search box reads it
  Field: gps(
    "a label, control, hint and error at the form rhythm; Logjam Web's TextField and Select share one inside TextField.tsx",
  ),
  FormStack: gps(
    "a form's fields at the one field-to-field gap; Logjam Web's dialog body sets it in CSS",
  ),
  FormScroll: gps(
    "a full-screen form's scroll, which ends at the keyboard; a browser scrolls the focused field into view itself",
  ),
  Toggle: both,
  TextArea: web("Logjam GPS's TextField takes multiline"),
  NumberField: web("Logjam GPS's TextField takes a numeric keyboard"),
  LiveNumberField: web("Logjam GPS's TextField takes a numeric keyboard"),
  FieldBeside: web(
    "Logjam GPS stacks a button under the field instead of beside it",
  ),
  FieldGroup: web("Logjam GPS's Field wraps several controls under one label"),
  SearchField: both,
  Select: web("a native select; touch uses ChipRail or a sheet"),
  Checkbox: web("a native checkbox; Logjam GPS uses Toggle or a chip"),
  // One colour picker, a floating palette: a closed list with a `palette` prop,
  // any colour with opacity (a topo's cartography) without one.
  ColourField: both,
  DatePicker: gps(
    "Logjam Web uses the browser's date input, and DateRangeField for a range",
  ),
  RenameForm: gps("the phone's one-field rename sheet body"),

  // — surfaces —
  Hero: both,
  HeroAdd: gps(
    "a list hero's one add: labelled, then the glyph alone in the compact row",
  ),
  CollapsingHeader: gps(
    "the floating header of a phone list that collapses: the hero and the rows pinned under it, over a list that scrolls beneath",
  ),
  CollapsingHero: gps(
    "a phone list's pinned hero, folding to its title row on scroll; the desktop screen has room for the full one",
  ),
  HeroFlatList: gps(
    "a FlatList under a CollapsingHeader, whose scroll drives the collapse on the UI thread",
  ),
  HeroSectionList: gps(
    "a SectionList under a CollapsingHeader, whose scroll drives the collapse on the UI thread",
  ),
  HeroScrollView: gps(
    "a ScrollView under a CollapsingHeader, whose scroll drives the collapse on the UI thread",
  ),
  DataTable: web(
    "a table with a pinned first column and 2-line cells that open whole; Logjam GPS draws it as AnswersTable",
  ),
  Dialog: web("a modal over the page; Logjam GPS's equivalent is BottomSheet"),
  SideSheet: web(
    "a sheet beside the list; Logjam GPS's equivalent is BottomSheet",
  ),
  SheetSection: web("a titled group inside a SideSheet, Popover or Dialog"),
  Popover: web("anchored to a control; Logjam GPS's equivalent is BottomSheet"),
  Menu: web("a pointer menu; Logjam GPS opens a BottomSheet of verbs"),
  Tooltip: web("a hover and focus hint; touch has no hover"),
  BottomSheet: gps(
    "a sheet that rises over the map; Logjam Web's equivalents are Dialog, SideSheet and Popover",
  ),
  Screen: gps("a page's scaffold; Logjam Web's panels have their own frame"),
  ScreenScroll: gps("a scrolling page's scaffold"),
  Toast: both,
  Rich: gps(
    "a rich-text element in the catalogue; Logjam Web draws it as a React component",
  ),

  // — loading, empty and failed —
  EmptyState: both,
  LoadingState: both,
  ErrorState: both,
  ListBody: both,
  ErrorBanner: both,
  FieldError: both,

  // — glyphs —
  NorthNeedle: web(
    "the map's north needle, a drawing Logjam GPS does not have",
  ),
} as const satisfies Record<string, KitEntry>;

export type KitComponentName = keyof typeof KIT_COMPONENTS;

/** The names a client's barrel must export, sorted. */
export function kitComponentsFor(client: "web" | "gps"): string[] {
  return Object.entries(KIT_COMPONENTS as Record<string, KitEntry>)
    .filter(
      ([, entry]) => entry.platform === "both" || entry.platform === client,
    )
    .map(([name]) => name)
    .sort();
}

/** A value export of a barrel is a component when it is PascalCase. */
export const isKitComponentName = (name: string): boolean =>
  /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(name);

/**
 * The components a barrel exports, read from its source: every PascalCase
 * VALUE in an `export { … } from` (types and `export *` do not count). Reading
 * the text keeps the test free of react-native and CSS imports.
 */
export function barrelComponents(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const names: string[] = [];
  for (const [, list] of code.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const item of list.split(",")) {
      const entry = item.trim();
      if (!entry || entry.startsWith("type ")) continue;
      const exported = entry.split(/\s+as\s+/).pop() as string;
      if (isKitComponentName(exported)) names.push(exported);
    }
  }
  return names.sort();
}
