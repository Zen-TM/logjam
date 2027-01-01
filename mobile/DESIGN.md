# Logjam GPS design

Read [`shared/DESIGN.md`](../shared/DESIGN.md) first: it holds every rule both
clients share. This file is only what a phone in the field changes: touch,
sheets, no signal, a native map. "§" means a section there.

Copy from: `src/ui/` (the kit); `src/places/` (a contract-drawn collection
with rails, a filter sheet and verbs shared with the map);
`src/saved/SavedScreen.tsx` (an inventory with per-item sheets and
multi-select); `src/screens/` (the More hub and plain settings pages).

## 1. Tokens

- **Colours come from hooks in `src/theme.ts`**: styles are
  `const useStyles = makeStyles((theme, textRole) => ({ … }))` with
  `const styles = useStyles()` in the component; a colour passed as a prop is
  `useTheme().<role>`; an identity hue is `useHues()`. A function outside a
  component takes `theme` as an argument. `radius`, `spacing(n)` (8 × n, only
  the steps of `SPACE`) and `controlSize` are plain imports; a tint is
  `withAlpha(token, wash.subtle | selected | strong)`, and a page-coloured
  surface over the map is `veil.*`; a literal alpha is a lint error.
- **A scheme change repaints the running app**, so nothing holds a colour at
  module scope (`logjam/no-launch-theme`). Text size still applies at the
  next launch, and its control says so.
- **Type scales with the OS font size (capped at 2×); spacing and radius do
  not.** Never size a box from text scale, except the two map instruments.
- **`Button` is 48 (compact 40); anything drawn smaller reaches 48 with
  `hitSlop`.**
- **No shadows.** A sheet is the page colour sliding up; the rows on it are
  cards.
- **A photo viewer's chrome is fixed**: a photo sits on black.

- **A text style is a role** from `TEXT_ROLES` (`shared/src/designTokens.ts`,
  read in `theme.ts`): `...textRole.<name>` inside `makeStyles`. A size,
  weight or line height is never written on a screen (lint). A role has no
  colour: `color: theme.text`, or `...muted(theme, textRole.detail)` for the
  muted one, is chosen where the text is drawn.

Radius: `md` tile or inline surface; `lg` card or row; `xl` sheet; `pill`
anything text-shaped that is not a card; `sm` swatch.

## 2. Screens

```
Hero            pinned · the answer + the one "add"
filter rail     pinned · ChipRail, tallies on the chips
search bar      pinned · `SearchField`, on a list you hunt through
list            the only thing that scrolls
BottomSheet     acquisition, per-item verbs, forms
```

- **A screen with a hero sets `headerShown: false`**; `Hero` carries the top
  inset and, on a pushed screen, the back arrow (`onBack`). Every destination
  under More, Settings and its pages included, leads with its `Hero`, so Back
  reads the same on all of them; a plain form or list is `Screen`/`ScreenScroll`
  under it.
- **Body padding is `spacing(2)` across, `spacing(1)` between rows,
  `spacing(4)` at the bottom.**
- **A control under the rail stays mounted** (dimmed and inert during a
  selection), so the rail's height never changes.
- **A sheet with several subjects gets a rail inside it** (`MapLayersSheet`),
  never stacked sections. It passes `steady`, so the sheet keeps one height and
  the rail stays put from tab to tab (`sheetPull.test.ts`).
- **A list of layers is one row per kind**: glyph, hue, "4 of 4 shown", a
  master switch, a chevron to its items.
- **A time-ordered list is a `SectionList` with sticky year or day headers**
  in the page colour, each with its tally.
- **A long list is a memoised `FlatList`/`SectionList`** with stable render
  callbacks.
- **A preference goes on the Settings page its storage lives on**: device
  (Display, Map, Offline and storage, Privacy and security) or account
  (Notifications). An account switch about a device page's subject goes on
  that page, which says so in its header, and needs a connection there:
  photos with copied places, the friends leaderboard.

## 3. The map

The map is the whole screen: a search pill, one column of actions, the
instruments, and badges only while true. Before changing a layer, a press
handler or a camera write, read
[ADR 0015](../docs/decisions/0015-mlrn-11-map-interaction-rules.md).

- **Which edge is which is the user's** (Settings → Map). Read it from
  `mapPreferences.ts`; chrome offsets live in `mapChrome.ts`.
- **Nothing pushes chrome around**: anything new goes in the top notice
  stack, as a `Notice`.
- **A tap drops a cursor and opens what the map knows about the spot; a hold
  offers what can go there.** The hold sheet and the Settings → Map
  long-press preference are one vocabulary.
- **A point picked beside your own location lands on it**, by any tap or hold,
  within the arrow's own 22 dp reach (`snapToFix`). Dragging a point does not
  snap. Guard: `src/map/snapWiring.test.ts`.
- **Only a one-finger drag stops following you.**
- **A figure from your position reads `fixQuality`** (`gpsSignal.ts`): the
  arrow, the navigation readout, speed, anything new. Stale, it greys and says
  its age ("2 min ago"); coarse, it says "about". It never shows a
  fresh-looking number from an old fix. No accuracy halo. One constant,
  `FIX_STALE_MS`, sets the cliff.
- **A number read while moving is `instrument`** (28, bold, tabular):
  distance, bearing and a recording's time (`m:ss`). The navigation readout
  is `NavReadout`, first in the notice stack after a critical notice; a
  place's name is its second line. Speed and elevation are a glance beside
  the scale bar, a compact `control` chip, never a hero.
- **A running recording is a light, on screen in every map mode**: the record
  button pulses (a steady halo under Remove animations), its numbers are a
  sheet one tap away, and a recorder that is not saving points says so on the
  map unasked, as a `critical` notice. The button sits in the action column
  under Locate, on the edge Settings → Map picks, so a thumb reaches it. While a
  tool is armed an idle button is hidden, so a map tap cannot start a
  recording; a running one stays. Pause, Resume and Finish are full size
  (48), share the footer (`CardActions`) and are never compact.
- **A press-and-hold that commits ticks once** (`holdTick`: finishing a
  recording, dropping a point on the map, selecting a row, deleting an attachment).
  Nothing else vibrates. Guard, for a hold on a `Pressable`:
  `src/ui/holdTick.test.ts`.
- **A tool is a mode with a panel in the notice stack.** Measure and route
  draw are one implementation (`useRouteDraft`, `DraftToolPanel`); what a
  tool lacks is an absent prop. A question asked once (measure) draws dotted
  and clears without a confirm; work (a route) draws solid and confirms.
- **A tapped handle is selected and its delete rides beside the point**, no
  confirm, undoable.
- **A drawn line shows its direction** with arrows above a zoom floor.
- **An area is framed with edge handles**, not corners.

## 4. Sheets

`BottomSheet` is the one modal surface.

- **Never open a second sheet from the first.** Swap the content (a
  sub-mode) and back out to its parent, the title naming the step. Reset a
  sub-mode when the sheet opens, not only when it closes.
- **A choice that leads to a form, a permission prompt or a system picker
  parks the target and opens it from `onClosed`**, or it never resolves.
- **Content that can outgrow the sheet pins its primary action in
  `footer`.**
- **A confirm is raised only by `confirm()`** (`src/ui/confirm.ts`), which
  `ConfirmHost` draws as a dialog in the current scheme, never a white OS
  alert: Cancel on the left, the verb on the right, a warning fill and glyph
  on a destructive one. It draws Cancel and the verb (`confirm.test.ts`), bar
  the second step of removing a member who has files ("Keep files"). A list of
  choices is a sheet; an error is a toast. Only the sign-out prompt in
  `App.tsx` still calls `Alert.alert`, for its three choices.
- **A form sheet guards its own exits.** `BottomSheet` takes `discard`
  (`abandonConfirm`): while it is non-null, ×, the back gesture, the backdrop
  and a drag all raise the confirm, and a drag springs back meanwhile. A
  sub-mode that only picks passes null and backs out to its form; a mode that
  is a form itself (Settings' place type and attribute forms) passes `discard`
  while it holds something typed. In a file with a form sheet, every other
  sheet says `discard={null}` (`formDiscard.test.ts`); a search box is not
  typed work.
- **Give every sheet a title**: it draws the × and names the screen-reader
  dismiss.
- **There is one toast host.** `<Toast>` draws nothing; `ToastHost` (mounted
  once in `AppShell`) shows one toast at a time, centred above the tab bar,
  and the rest wait in order (`toastStore.test.ts`): an error or an action is
  never replaced, and a message already showing or waiting is not added
  twice, bar one that offers an action (its action undoes that event only).
  Its place is fixed: centred, one max width, its bottom edge just above the
  tab bar, on every screen, sheet and the map; nothing moves it
  (`toastHost.test.ts`). A background job's toast is at the shell
  (`BackgroundToast.tsx`), never on the screen that started it.
- **Long work is a progress card, not a screen**, unless leaving would break
  it.

## 5. Rows, verbs and selection

- **A row with a kind takes `icon` and `hue`.** One `IconButton` per row
  action, never a bare `Pressable`.
- **Every kind has one options sheet, mounted by both the map and its list**
  (`PlaceOptionsSheet`, `RouteOptionsSheet`, `TrackOptionsSheet`,
  `ImportOptionsSheet`, `WaypointSheet`). A verb whose panel fits is a
  sub-mode of the sheet; a verb that needs the map hands over by a nonce'd
  navigation param.
- **A tapped pin or line opens that sheet**, Open place first on a place.
- **One picker for "which place?"** (`usePlacePicker`) **and one for
  people** (`useSharePanel`). Extend them.
- **Share and Send a copy are dimmed offline, never withheld.**
- **A place holds routes, never files**: a recording, import or file added to
  one becomes routes through `places/placeRoutes.ts`, which holds the route cap.
- **Multi-select starts with press-and-hold**; tap toggles, the last
  deselect ends it. The bar's last slot is the screen's one irreversible
  verb. A row the verb cannot act on is not selectable and says why on long
  press.
- **A bulk confirm counts each consequence** (`bulkDeleteConfirm.ts`).
- **A notification row deletes on a sideways swipe, either way, and offers
  Undo** (`SwipeToDelete`): 40% of the row's width or a flick, no confirm
  because it can come back. The row is hidden, and nothing reaches the cache or
  the outbox until its toast ends (`pendingDeletes.test.ts`). The ⋯ sheet's
  Delete still confirms, and a screen reader gets a Delete action on the row.
  No other row swipes.

## 6. Forms

- **Edit in a sheet, not in the row**: a field in a list ends up under the
  keyboard.
- **A form is a `FormStack` of `Field`s** (`TextField` is one). A form
  sets no `gap` of its own.
- **One control's problem is its `error` prop; the whole form's is an
  `ErrorBanner` above submit**, in the pinned footer. The sheet scrolls to
  the first error out of view.
- **Seed a form when its sheet opens**, not on a prop's identity.
- **A bounded range is `RangePills`, never a slider**: a thumb is smaller
  than a fingertip and its drag fights the sheet's. The one exception is a
  run of steps dragged through over the map, off any sheet (the weather
  bar's hours): that is the `Scrubber`, with Earlier and Later beside it for
  the fingertip.
- **`DatePicker` for a date or a range.**
- **An unavailable cell in a swipeable grid stays a `Pressable` with a no-op
  press**, so the grid still swipes.

## 7. Kit gotchas

- **Import the kit only through its barrel** (`src/ui`).
- **A card's border width never changes with state**: Fabric drops the
  children of a rounded `overflow: hidden` card. Change its colour.
- **A view whose background changes after layout loses its corner radius on
  Android.** Remount it (`ui/pill.ts`).
- **A primitive's `alignSelf` belongs to it**; fix the axis where it is used.
- **A rail cues its own scroll with an edge fade** and nudges a cut-off chip
  into view, never recentres.
- **`ChipPicker` keeps vocabulary order**; a selection whose order matters
  stars its first (`primaryValue`).

## 8. Offline and guests

Reads come from the on-device mirror and writes queue in the outbox.

- **Offline is one muted `StatusPill` in the hero**; a second counts what is
  waiting to sync (`SyncStatusPills`). The map has no hero and never says
  "Offline": Logjam GPS is built to be used so. Its stack says only that the
  view has no saved map, or that Logjam has no map data there
  (`shared/DESIGN.md` §15); the waiting count is not on the map (a Saved row's up arrow says it). Never a banner on a hero screen.
  A Saved row is marked only when its create has not reached the account.
- **A network-only action is disabled with "Needs a connection" as its
  subtitle.** A map tool has no subtitle: it dims and a press says so. These need a connection: a
  guest's RopeWiki import; downloading offline maps and sharpened areas and a
  plan's files for the trip; sharing and reading who a place
  is shared with; adopting or discarding a value from a copy;
  full-resolution media not yet on the phone; notification preferences;
  username, email, deleting the account; reporting a bug; creating or changing a plan, its
  sections or its people, and answering its forms (a plan is fetched and
  cached, not synced); saving a copy of anything in a plan, the places
  picked for a trip log from it included. Everything else works offline.
- **`src/auth/capabilities.ts` owns the guest matrix and both strings.** A
  screen whose data needs an account gates itself with
  `capabilityScreenBlock`: hero and back arrow over an `EmptyState`, no
  fetch.
- **A screen whose every action is a local write stays live offline** and
  rewords what it cannot promise ("It goes up when you have signal").
- **Unasked work runs only at app start, on return to the foreground and on
  regained signal**, never on a timer, and goes through
  `offline/networkPolicy.ts`. Sync now always runs.
- **A plan's files come unasked on Wi-Fi within 2 weeks of its trip**
  (`plans/plansCache.ts`); its map area is only ever offered.
- **Route files follow each sync** (`sync/mediaCache.ts`), in the foreground,
  under the sync row's mobile-data setting. Photos and videos at full size
  wait to be opened.
- **Show an empty state on `data == null`**, never on
  `MirrorQueryState.loading`.
- **Not downloaded yet is a state, not an error.**

## 9. Privacy on the phone

- **Form state lives in component state and leaves only through the
  outbox**: nothing is autosaved outside the app's storage.
- **Sync issues never shows a coordinate** (`syncIssueDisplay.ts`): it is the
  screen most likely to be screenshotted into a bug report.
- **"Today" is the local day** (`todayDateKey`).
- **A default name never needs the network or says where an area is**
  (`map/regionName.ts`).
