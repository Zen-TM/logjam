// Ways: every line the user has — routes they drew, tracks they recorded, files
// they imported, and the tracks on places friends shared with them.
//
// The page answers "what lines have I got?" (shared/DESIGN.md §2). One pinned rail
// narrows it by kind, using the kinds `WAY_KIND_WORDS` declares for both clients; what each kind IS is `waysModel.ts`.
//
// A row OPENS — whatever kind it is — and its ⋯ acts. Which verbs it offers is
// `wayActions.ts`, the same list the way's own page offers: a row shows the
// full list and hands the ones needing a form (share, rename, delete) to the
// page with that verb armed, so the two surfaces can never offer different
// things.
import { useMemo, useState } from "react";
import {
  bulkShareOutcomeMessage,
  bulkShareTitle,
  formatDistanceM,
  incomingLabel,
  listSelectionLabel,
  MAX_BULK_SHARE_ITEMS,
  planBulkShareSelection,
  plural,
  runBulkShare,
  type BulkSharePlan,
  type BulkShareProgress,
  type StandaloneFile,
  WAY_IMPORT,
  WAY_KIND_WORDS,
  WAY_KINDS,
  t,
} from "@logjam/shared";
import type { TFriend, TPlace, TRoute, PlaceTrack } from "../../../placeUtils";
import {
  bulkShare,
  deleteMedia,
  deleteRoute,
  ownerUsername,
  sendCopyOfMedia,
} from "../../../placeUtils";
import { messageFromError } from "../../../errors/messageFromError";
import ConfirmDialog from "../../dialogs/ConfirmDialog";
import SendCopyDialog from "../../dialogs/SendCopyDialog";
import { useToast } from "../../feedback/ToastProvider";
import { useStoredState } from "../../../useStoredState";
import {
  Button,
  ChipRail,
  EmptyState,
  Hero,
  IconButton,
  IconTile,
  ListEnd,
  Menu,
  Row,
  RowList,
  SearchField,
  SelectionBar,
  SelectionVerb,
  StatusPill,
  TileCheckbox,
  type MenuEntry,
  type Glyph,
  ErrorState,
  LoadingState,
} from "../../../ui";
import { useShowOnMap } from "../showOnMap";
import { useWayFileVerbs } from "./downloadWayFile";
import { useRowSelection } from "./useRowSelection";
import {
  waysDeleteConfirm,
  wayShareCandidate,
  wayVerbEntries,
  type WayVerbId,
} from "./wayActions";
import {
  buildWays,
  wayKindCounts,
  wayMatchesSearch,
  type WayItem,
  type WayKind,
} from "./waysModel";
import classes from "./RoutesPanel.module.css";

const ANY_KIND = "any";

/** Deletes in flight at once: each is its own request, and a selection can be
 *  the whole list. ponytail: past the API's 300 requests a minute the rest fail
 *  and stay picked for a retry; a bulk endpoint if lists get that long. */
const DELETES_AT_ONCE = 6;

/** A kind's glyph and hue, from `ASSET_HUES` — the same identity Logjam GPS
 *  gives it on its Saved tab (shared/DESIGN.md §8). */
const KIND_IDENTITY: Record<WayKind, { icon: Glyph; hue: string }> = {
  route: { icon: "route", hue: "var(--hue-route)" },
  track: { icon: "track", hue: "var(--hue-track)" },
  import: { icon: "importedFile", hue: "var(--hue-import)" },
};

export default function RoutesPanel({
  routes,
  waysLoaded,
  currentUserId,
  friends,
  placeTracks,
  standaloneFiles,
  standaloneFilesError,
  onRetryStandaloneFiles,
  places,
  sharedPlaces,
  onStartDrawingRoute,
  onImportWay,
  onOpenWay,
  onOpenPlace,
  onWaysChanged,
}: {
  routes: TRoute[];
  /** False until the first fetches settle — an empty list before then is not
   *  "nothing yet", and saying so flashes a first-run screen at every user. */
  waysLoaded: boolean;
  currentUserId: string | null;
  /** To name the owner of something shared with the user. */
  friends: TFriend[];
  placeTracks: PlaceTrack[];
  standaloneFiles: StandaloneFile[];
  standaloneFilesError: string | null;
  onRetryStandaloneFiles: () => void;
  /** Owned + shared, for naming the place a way belongs to. */
  places: TPlace[];
  /** The places shared WITH the user — what tells a route shared on its own
   *  from one seen through somebody's place, and so which verbs it offers
   *  (`WayItem.viaPlace`). */
  sharedPlaces: TPlace[];
  onStartDrawingRoute: () => void;
  onImportWay: () => void;
  /**
   * Open a way's own page, which also centres the map on it. `verb` arms one
   * of that page's actions — how a row offers Share, Rename and Delete without
   * hosting a second copy of each form.
   */
  onOpenWay: (way: WayItem, verb?: WayVerbId) => void;
  onOpenPlace: (placeId: string) => void;
  /** Ways were deleted: refetch everything the list is built from. */
  onWaysChanged: () => void;
}): React.JSX.Element {
  const showOnMap = useShowOnMap();
  // Session-scoped, like every other page's search: a query remembered for a
  // month reads as "my lines are missing" rather than as a favour.
  const [query, setQuery] = useStoredState(
    "logjam.waySearch",
    "",
    sessionStorage,
  );
  const [kind, setKind] = useStoredState<WayKind | typeof ANY_KIND>(
    "logjam.wayKind",
    ANY_KIND,
    sessionStorage,
  );

  const placeById = useMemo(
    () => new Map(places.map((place) => [place.id, place])),
    [places],
  );
  const routeById = useMemo(
    () => new Map(routes.map((route) => [route.id, route])),
    [routes],
  );

  const sharedPlaceIds = useMemo(
    () => new Set(sharedPlaces.map((place) => place.id)),
    [sharedPlaces],
  );

  // `places` is owned plus shared: what is not shared is owned, and a shared
  // list still loading leaves those places out of both.
  const ownPlaceIds = useMemo(
    () =>
      new Set(places.filter((p) => !sharedPlaceIds.has(p.id)).map((p) => p.id)),
    [places, sharedPlaceIds],
  );

  const ways = useMemo(
    () =>
      buildWays({
        routes,
        standaloneFiles,
        placeTracks,
        currentUserId,
        sharedPlaceIds,
        ownPlaceIds,
      }),
    [
      routes,
      standaloneFiles,
      placeTracks,
      currentUserId,
      sharedPlaceIds,
      ownPlaceIds,
    ],
  );

  const searched = useMemo(
    () => ways.filter((way) => wayMatchesSearch(way, query)),
    [ways, query],
  );
  const visible = useMemo(
    () =>
      kind === ANY_KIND
        ? searched
        : searched.filter((way) => way.kind === kind),
    [searched, kind],
  );
  // Counts apply every axis but the rail's own, so a chip answers "how many
  // would I get if I pressed this" (shared/DESIGN.md §8).
  const counts = useMemo(() => wayKindCounts(searched), [searched]);

  // The bar's verbs are the owner's alone.
  const selectable = visible.filter((way) => !way.shared);
  const { rootRef, selectedIds, selecting, toggle, clear } = useRowSelection(
    selectable.map((way) => way.key),
  );
  const [pendingDelete, setPendingDelete] = useState<WayItem[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  // The plan as it was when Share was pressed.
  const [sharing, setSharing] = useState<{
    plan: BulkSharePlan<ReturnType<typeof wayShareCandidate>>;
    progress: BulkShareProgress | null;
  } | null>(null);
  const toast = useToast();
  const selected = selectable.filter((way) => selectedIds.includes(way.key));
  const sharePlan = planBulkShareSelection(selected.map(wayShareCandidate));

  const tooManyRoutes = sharePlan.shares.length > MAX_BULK_SHARE_ITEMS;

  async function shareWith(
    plan: BulkSharePlan<ReturnType<typeof wayShareCandidate>>,
    recipientIds: string[],
  ) {
    const batchId = crypto.randomUUID();
    const outcome = await runBulkShare({
      plan,
      recipientIds,
      batchId,
      sendCopy: ({ mediaId }) =>
        sendCopyOfMedia(mediaId, recipientIds, batchId),
      share: bulkShare,
      onProgress: (progress) => setSharing({ plan, progress }),
      onError: (err) => console.error(err),
    });
    // Once anything went, the selection goes too: sending it again would hand
    // over a second copy, so the toast names what didn't go.
    setSharing(null);
    const { text, tone } = bulkShareOutcomeMessage(outcome);
    if (tone === "done" || outcome.granted + outcome.copiesSent > 0) clear();
    toast[tone](text);
  }

  async function confirmDelete(targets: WayItem[]) {
    setDeleting(true);
    const errors: unknown[] = [];
    for (let i = 0; i < targets.length; i += DELETES_AT_ONCE) {
      const results = await Promise.allSettled(
        targets
          .slice(i, i + DELETES_AT_ONCE)
          .map((way) =>
            way.kind === "route" ? deleteRoute(way.id) : deleteMedia(way.id),
          ),
      );
      for (const result of results)
        if (result.status === "rejected") errors.push(result.reason);
    }
    const total = targets.length;
    const done = total - errors.length;
    if (errors.length === 0) {
      toast.done(plural(total, "Deleted # way.", "Deleted # ways."));
      clear();
    } else {
      // The ones that failed stay picked, to try again.
      for (const error of errors) console.error(error);
      toast.error(
        done === 0
          ? messageFromError(
              errors[0],
              total === 1
                ? t`Couldn't delete that way.`
                : t`Couldn't delete those ways.`,
            )
          : plural(
              total,
              "Deleted {0} of # way. The rest didn't go through.",
              "Deleted {0} of # ways. The rest didn't go through.",
              done,
            ),
      );
    }
    setDeleting(false);
    setPendingDelete(null);
    onWaysChanged();
  }

  /** The places these ways are the route of, once each. */
  const placesLosingRoute = (targets: WayItem[]): string[] =>
    [...new Set(targets.map((way) => way.placeId))].flatMap(
      (id) => (id && placeById.get(id)?.name) || [],
    );

  /** What a row says under its title: how long it is, then where it lives. */
  const subtitleOf = (way: WayItem): string | undefined => {
    const place = way.placeId ? placeById.get(way.placeId)?.name : null;
    return (
      [
        way.distanceM != null ? formatDistanceM(way.distanceM) : null,
        place ?? null,
      ]
        .filter(Boolean)
        .join(" · ") || undefined
    );
  };

  const runFileVerb = useWayFileVerbs(routes);

  /**
   * A row's ⋯ — the SAME list the way's page offers (wayActions.ts).
   *
   * Verbs that act on the spot run here; the ones that need a form go to the
   * page with the verb armed. Which is which is invisible to the user, and it
   * is what lets one list serve both surfaces.
   */
  const entriesFor = (way: WayItem): MenuEntry[] =>
    wayVerbEntries(
      way,
      "row",
      (id) => {
        if (runFileVerb(way, id)) return;
        switch (id) {
          case "open":
            onOpenWay(way);
            return;
          case "show":
            if (way.bounds) showOnMap?.({ kind: "bounds", bounds: way.bounds });
            return;
          case "openPlace":
            if (way.placeId) onOpenPlace(way.placeId);
            return;
          default:
            onOpenWay(way, id);
        }
      },
      showOnMap != null,
    );

  const hero = (
    <Hero
      title={t`Ways`}
      actions={
        <Menu
          label={t`Add a way`}
          placement="bottom-end"
          entries={[
            {
              id: "draw",
              label: t`Draw a route`,
              icon: "draw",
              onSelect: onStartDrawingRoute,
            },
            {
              id: "import",
              label: WAY_IMPORT.menu,
              icon: "upload",
              onSelect: onImportWay,
            },
          ]}
          trigger={(props) => (
            <Button
              {...props}
              compact
              variant="filled"
              icon="add"
              trailingIcon="expand"
            >{t`Add`}</Button>
          )}
        />
      }
    />
  );

  const rails = (
    <div className={classes.rails}>
      {selecting ? (
        <SelectionBar
          countLabel={listSelectionLabel(selectedIds.length)}
          onClear={clear}
        >
          <SelectionVerb
            // The API refuses more, and by then the copies would have gone.
            disabled={sharePlan.actionableCount === 0 || tooManyRoutes}
            disabledReason={
              tooManyRoutes
                ? t`You can share up to ${MAX_BULK_SHARE_ITEMS} routes at once`
                : t`These can't be shared`
            }
            onClick={() => setSharing({ plan: sharePlan, progress: null })}
          >{t`Share`}</SelectionVerb>
          <SelectionVerb
            danger
            onClick={() => setPendingDelete(selected)}
          >{t`Delete`}</SelectionVerb>
        </SelectionBar>
      ) : (
        <ChipRail
          label={t`Kind`}
          options={[
            { value: ANY_KIND, label: t`All`, count: counts.all },
            ...WAY_KINDS.map((each) => ({
              value: each,
              label: WAY_KIND_WORDS[each].plural,
              count: counts[each],
              icon: KIND_IDENTITY[each].icon,
              hue: KIND_IDENTITY[each].hue,
              disabled: counts[each] === 0 && kind !== each,
            })),
          ]}
          value={kind}
          onChange={(next) => setKind(next as WayKind | typeof ANY_KIND)}
        />
      )}
      {ways.length > 0 && (
        <SearchField
          label={t`Search ways`}
          value={query}
          disabled={selecting}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || query === "") return;
            event.stopPropagation();
            setQuery("");
          }}
        />
      )}
    </div>
  );

  // The same buttons are the empty state's and the end of the list's.
  const addWayButtons = (
    <>
      <Button
        compact
        variant="filled"
        icon="draw"
        onClick={onStartDrawingRoute}
      >{t`Draw a route`}</Button>
      <Button compact variant="outline" icon="upload" onClick={onImportWay}>
        {WAY_IMPORT.file}
      </Button>
    </>
  );

  const list = !waysLoaded ? (
    <div className={classes.emptyArea} role="status">
      <LoadingState label={t`Loading your ways…`} />
    </div>
  ) : ways.length === 0 ? (
    <div className={classes.emptyArea}>
      <EmptyState
        icon="route"
        title={t`No ways yet`}
        body={t`Draw a route on the map. Tracks you record in Logjam GPS appear here too.`}
        actions={addWayButtons}
      />
    </div>
  ) : visible.length === 0 ? (
    <div className={classes.emptyArea}>
      <EmptyState
        icon="filter"
        title={t`No ways match`}
        body={t`Nothing matches your search and the kind you picked.`}
        actions={
          <Button
            compact
            variant="outline"
            onClick={() => {
              setQuery("");
              setKind(ANY_KIND);
            }}
          >{t`Clear filters`}</Button>
        }
      />
    </div>
  ) : (
    <RowList className={classes.list}>
      {visible.map((way) => {
        const identity = KIND_IDENTITY[way.kind];
        // A file seen through a shared place is the place owner's.
        const ownerId =
          way.kind === "route"
            ? routeById.get(way.id)?.ownerId
            : placeById.get(way.placeId ?? "")?.ownerId;
        const owner =
          way.shared && ownerId ? ownerUsername(friends, ownerId) : null;
        const isSelected = selectedIds.includes(way.key);
        const tile = (
          <IconTile
            icon={identity.icon}
            hue={identity.hue}
            label={WAY_KIND_WORDS[way.kind].plural}
          />
        );
        return (
          <Row
            key={way.key}
            data-way-key={way.key}
            data-way-kind={way.kind}
            title={way.title}
            subtitle={subtitleOf(way)}
            description={WAY_KIND_WORDS[way.kind].plural}
            leading={
              way.shared ? (
                tile
              ) : (
                <TileCheckbox
                  tile={tile}
                  label={t`Select ${way.title}`}
                  checked={isSelected}
                  selecting={selecting}
                  onToggle={(extendRange) => toggle(way.key, extendRange)}
                />
              )
            }
            selected={isSelected}
            disabled={selecting && way.shared}
            disabledReason={t`Shared with you, so you can't select it`}
            // Every kind opens, and opening centres the map on it.
            onOpen={() => onOpenWay(way)}
            trailing={
              <>
                {way.shared && (
                  <StatusPill
                    label={incomingLabel(owner)}
                    icon="friends"
                    tone="outline"
                  />
                )}
                {!selecting && (
                  <Menu
                    label={t`Actions for ${way.title}`}
                    title={way.title}
                    placement="right-start"
                    entries={entriesFor(way)}
                    trigger={(props) => (
                      <IconButton
                        {...props}
                        icon="overflow"
                        label={t`Actions for ${way.title}`}
                      />
                    )}
                  />
                )}
              </>
            }
          />
        );
      })}
      <ListEnd>{addWayButtons}</ListEnd>
    </RowList>
  );

  return (
    <div ref={rootRef} className={classes.root}>
      {hero}
      {rails}
      {standaloneFilesError && (
        <div className={classes.banner}>
          <ErrorState
            message={standaloneFilesError}
            onRetry={onRetryStandaloneFiles}
          />
        </div>
      )}
      {list}
      {sharing && (
        <SendCopyDialog
          open
          title={bulkShareTitle(sharing.plan)}
          bulk={sharing}
          friends={friends}
          onClose={() => setSharing(null)}
          send={(recipientIds) => shareWith(sharing.plan, recipientIds)}
        />
      )}
      <ConfirmDialog
        open={pendingDelete != null}
        copy={
          pendingDelete &&
          waysDeleteConfirm(pendingDelete, placesLosingRoute(pendingDelete))
        }
        busy={deleting}
        onConfirm={() => pendingDelete && void confirmDelete(pendingDelete)}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
