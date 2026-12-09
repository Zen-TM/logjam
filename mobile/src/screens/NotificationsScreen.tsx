// Inbox — "what happened while I was away?"
//
// LAYOUT (shared/DESIGN.md §2, §2): hero answers the question with a count and carries
// the one bulk action; a pinned rail partitions into Unread / Read; the list is a
// `SectionList` grouped by local calendar day with sticky headers, because a
// notification list is chronological and dates are an ordering aid, not a second
// filter.
//
// Cache-first (§4.7): the last fetch is cached so the inbox reads offline; a live
// fetch refreshes it. Mark-read goes through the outbox like every other mutation
// so it survives offline, patching the cache first for an immediate read state.
//
// A notification that REFERS to something is a way in to that thing: tapping a
// place share opens the place, rather than leaving the inbox a dead end you have
// to navigate out of by hand.
//
// A notification that ASKS something is answered HERE, in the row (§5's inline
// action slot): a friend request and a file a friend sent both carry accept /
// decline under the row. Which pair a notification carries, and every word of
// the copy, is `notifications/notificationActions.ts` — the screen renders what
// that returns and knows nothing about friendships or sends. An accepted file
// becomes an ordinary Saved import through the same pipeline any picked file
// goes through, so it does not need a page of its own.
//
// PRIVACY: rows show the server-resolved label (which may include a place NAME —
// user-supplied text, allowed) and a timestamp. Never a coordinate. Tapping
// through passes an opaque id and the detail screen fetches over the authed API,
// so a share revoked since the notification lands on the 404-not-403 path.
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import {
  batchKeyFromRowId,
  batchKeyOf,
  batchLabel,
  batchPendingFileSends,
  bulkReadAction,
  collapseBatches,
  CLEAR_READ_CONFIRM,
  contractSectionKeys,
  countBatchRows,
  expandBatchSelection,
  findNotificationBatches,
  groupNotificationsByDay,
  INBOX,
  inboxHeroTitle,
  inboxTruncatedNote,
  inboxVerb,
  isResolvedElsewhereError,
  messageFromError,
  newestNotificationsFirst,
  notificationActions,
  notificationAnnouncement,
  notificationVerb,
  notificationDeleteConfirm,
  notificationHaystack,
  notificationLabel,
  notificationPlaceId,
  notificationPlanTarget,
  notificationsTruncated,
  plural,
  selectionCountLabel,
  tallyNotifications,
  type SectionKeysOn,
  type NotificationActionKind,
  type NotificationActions,
  type NotificationBatch,
  type NotificationInlineAction,
  type NotificationPlanTarget,
  loadStateOf,
  t,
} from "@logjam/shared";

import { acceptFriendRequest, declineFriendRequest } from "../api/friends";
import { declineFileSend } from "../api/fileSends";
import type { TNotification } from "../api/types";
import { useAccountState } from "../auth/AccountStateContext";
import { capabilityScreenBlock } from "../auth/capabilities";
import { acceptReceivedFile } from "../imports/acceptReceivedFile";
import { useConnectivity } from "../map/connectivity";
import {
  approveMember,
  joinPlan,
  leavePlan,
  removeMember,
} from "../plans/plansApi";
import {
  batchFileActionMessage,
  runBatchFileAction,
  type BatchFileActionKind,
  type BatchFileActionProgress,
} from "../notifications/batchFileAction";
import {
  notificationDestination,
  type NotificationDestination,
} from "../notifications/notificationDestination";
import { AnnouncementSheet } from "../notifications/AnnouncementSheet";
import { NotificationOptionsSheet } from "../notifications/NotificationOptionsSheet";
import {
  commitNotificationDelete,
  pendingDeletes,
} from "../notifications/pendingNotificationDeletes";
import { SwipeToDelete } from "../notifications/SwipeToDelete";
import type { SavedCategory } from "../saved/savedKeys";
import { spacing, makeStyles, useTheme, muted } from "../theme";
import { enqueueNotificationRead } from "../sync/outbox";
import {
  fetchAndCacheNotifications,
  patchCachedPayload,
  patchCachedRead,
  readNotificationsCache,
  removeCachedNotifications,
} from "../sync/notificationsCache";
import { onMirrorChanged } from "../sync/syncDb";
import { clearReadNotifications } from "../api/queries";
import {
  BottomSheet,
  Button,
  CardActions,
  confirm,
  CollapsingHeader,
  CollapsingHero,
  HeroSectionList,
  compactHeroTitle,
  EmptyState,
  Hero,
  IconButton,
  ListBody,
  RequestAnswers,
  Row,
  ChipRail,
  SelectionBar,
  SelectionMark,
  StatusPill,
  SearchField,
  Toast,
  useBulkSelection,
  useHeroCollapse,
  type ChipOption,
  type ToastMessage,
  mergeScrollProps,
  useRefreshFromTop,
} from "../ui";
import { notificationMeta } from "./notificationMeta";

type NotificationsState = {
  notifications: TNotification[];
  /**
   * The server's count of EVERYTHING, which can exceed the list: the endpoint
   * caps its response (500 rows) and reports the true total beside it. Null
   * when nothing has been fetched yet.
   */
  total: number | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
};

// Cache-first inbox load: render the cache immediately, then live-fetch. A
// failed fetch with a populated cache is silent (offline); only an empty
// cache surfaces the error.
//
// `blocked` is the guest gate: a guest has no inbox to fetch, and neither the
// cache read nor the fetch may fire (mobile/AGENTS.md, guard:
// mobile/src/auth/capabilities.test.ts — a guaranteed 401 per screen open).
// It is a parameter rather than a hook read so this stays one
// decision made by the screen.
function useNotifications(blocked: boolean): NotificationsState {
  const [notifications, setNotifications] = useState<TNotification[] | null>(
    null,
  );
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);

  useEffect(() => {
    if (blocked) return;
    let cancelled = false;
    (async () => {
      const cache = await readNotificationsCache().catch(() => null);
      if (!cancelled && cache) {
        setNotifications(cache.notifications);
        setTotal(cache.total);
      }
      try {
        const fresh = await fetchAndCacheNotifications();
        if (!cancelled) {
          setNotifications(fresh.notifications);
          setTotal(fresh.total);
          setError(null);
        }
      } catch (err) {
        if (!cancelled && !cache) {
          setError(messageFromError(err, INBOX.copy.loadFailed));
          setNotifications([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [blocked, fetchCount]);

  // markRead patches the cache and fires notifyMirrorChanged; re-read it.
  useEffect(() => {
    if (blocked) return;
    const unsubscribe = onMirrorChanged(() => {
      readNotificationsCache()
        .then((cache) => {
          if (!cache) return;
          setNotifications(cache.notifications);
          setTotal(cache.total);
        })
        // A failed cache read leaves a stale list on screen; say so somewhere
        // rather than losing the only trace of it.
        .catch(console.error);
    });
    return unsubscribe;
  }, [blocked]);

  const refetch = useCallback(() => setFetchCount((n) => n + 1), []);
  return {
    notifications: notifications ?? [],
    total,
    loading: notifications === null,
    error,
    refetch,
  };
}

function formatTime(iso: string): string {
  // True timestamp (not date-only), and the day is already the section header —
  // so the row only needs the clock.
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

type Bucket = "all" | "unread" | "read";

// Stable identities for the selection hook — an inline arrow rebuilds its
// memos on every render of the screen.
const notificationKey = (n: TNotification): string => n.id;
/** Every notification can be picked: both group verbs act on any of them. */
const alwaysSelectable = (): boolean => true;

const EMPTY_BATCH_KEYS: ReadonlySet<string> = new Set<string>();

export function NotificationsScreen({
  onBack,
  backLabel,
  onUnreadChanged,
  onOpenPlace,
  onOpenPlan,
  onOpenSaved,
  onOpenFriends,
  openAnnouncement,
}: {
  onBack: () => void;
  backLabel: string;
  onUnreadChanged?: () => void;
  onOpenPlace: (placeId: string) => void;
  /** A plan notification: its plan, as Logjam Web's inbox opens it. */
  onOpenPlan: (target: NotificationPlanTarget) => void;
  /**
   * "View in Saved" — the tab, on the filter the subject lives under, with that
   * row pulsed on arrival. `highlightKey` is null when the notification names
   * the thing but not the row (see `notificationDestination.ts`), and the
   * filter alone is then the whole pointer.
   */
  onOpenSaved: (filter: SavedCategory, highlightKey: string | null) => void;
  onOpenFriends: () => void;
  /**
   * A tapped announcement push: open that message once its row is in the
   * list. `nonce` so tapping the same push twice opens it twice.
   */
  openAnnouncement?: { announcementId: string; nonce: number };
}) {
  const theme = useTheme();
  const pull = useRefreshFromTop();
  const styles = useStyles();

  const { accountState } = useAccountState();
  const guestBlock = useMemo(
    () => capabilityScreenBlock("inbox", accountState),
    [accountState],
  );
  const query = useNotifications(guestBlock !== null);
  const refetch = query.refetch;
  // ONE toast channel for every action outcome (DESIGN.md): an inline banner
  // reflows the list under the user's thumb and then lingers with no owner, and
  // on a scrolled list it lands off screen entirely.
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );
  const heroCollapse = useHeroCollapse();
  const [bucket, setBucket] = useState<Bucket>("all");
  const [search, setSearch] = useState("");
  /** Which row's ⋯ sheet is open, by id — the row itself is looked up from the
   *  live list, so a refetch can't leave the sheet holding a stale copy. */
  const [menuId, setMenuId] = useState<string | null>(null);
  /** Which announcement's message sheet is open, by notification id. */
  const [messageId, setMessageId] = useState<string | null>(null);
  // Accept / decline are ONLINE-ONLY and dimmed rather than hidden (DESIGN.md): the
  // list itself reads from the cache offline, so the row is there either way
  // and a vanishing button would read as "this one can't be answered".
  const online = useConnectivity() === "online";
  const [busy, setBusy] = useState<{
    id: string;
    kind: NotificationActionKind;
  } | null>(null);
  // Rows whose question is answered, hidden before the refetch lands. Every
  // action here except a file ACCEPT deletes the notification server-side, so
  // without this the row sits with live buttons until the fetch returns.
  const [actionedIds, setActionedIds] = useState<Set<string>>(new Set());
  // Newest first and never re-sorted by read state — `newestNotificationsFirst`
  // (@logjam/shared) says why, and the web inbox reads the same rule.
  const swipedIds = useSyncExternalStore(
    pendingDeletes.subscribe,
    pendingDeletes.hidden,
  );
  const notifications = useMemo(
    () =>
      newestNotificationsFirst(
        query.notifications.filter(
          (n) => !actionedIds.has(n.id) && !swipedIds.has(n.id),
        ),
      ),
    [actionedIds, query.notifications, swipedIds],
  );

  const needle = search.trim().toLowerCase();
  // EVERY COUNT ON THIS SCREEN COLLAPSES BATCHES, because the list does: a
  // friend sharing twelve items leaves one row, so a hero saying "12 unread"
  // over a single row is the screen disagreeing with itself. Same arithmetic
  // behind the tab badge (`getCachedUnreadCount`) and the day headers
  // (`countBatchRows`).
  const tally = useMemo(
    () => tallyNotifications(notifications),
    [notifications],
  );
  const unreadCount = tally.unread;

  // The rail's tallies come from the OTHER axis only (the search), so a chip
  // answers "how many would I get if I tapped this" rather than restating the
  // bucket already showing — the rule the Places rail follows. The HERO keeps
  // counting the whole inbox: it answers a question about the inbox, not about
  // the filter being held.
  const searched = useMemo(
    () =>
      needle === ""
        ? notifications
        : notifications.filter((n) => notificationHaystack(n).includes(needle)),
    [needle, notifications],
  );
  // One per bucket, each counting the list that bucket will actually show, so a
  // chip answers "how many would I get if I tapped this" in the same units the
  // rows are in.
  const bucketCounts = useMemo(
    () => ({
      all: tallyNotifications(searched).total,
      unread: tallyNotifications(searched.filter((n) => !n.read)).total,
      read: tallyNotifications(searched.filter((n) => n.read)).total,
    }),
    [searched],
  );

  const visible = useMemo(
    () =>
      bucket === "all"
        ? searched
        : searched.filter((n) => (bucket === "unread" ? !n.read : n.read)),
    [bucket, searched],
  );
  // --- Bulk-share batches ---------------------------------------------------
  // A friend who shares 23 things in one gesture creates 23 notifications, and
  // they stay 23 notifications — each is separately answerable and separately
  // dropped when its share is revoked (see notifications/notificationBatches.ts
  // for why an aggregate ROW server-side would break both). The collapse is
  // here, over the ALREADY-FILTERED list, so a batch header counts the rows the
  // user can actually see under it rather than promising twelve and opening on
  // four.
  const [expandedBatches, setExpandedBatches] =
    useState<ReadonlySet<string>>(EMPTY_BATCH_KEYS);
  const batches = useMemo(() => findNotificationBatches(visible), [visible]);
  const rows = useMemo(
    () => collapseBatches(visible, batches, expandedBatches),
    [batches, expandedBatches, visible],
  );
  const sections = useMemo(() => groupNotificationsByDay(rows), [rows]);

  // --- Multi-select (DESIGN.md) -----------------------------------------
  // The same hook and the same bar as Places, Logs and Saved: press and hold a
  // row to start, tap to toggle, the last row deselected leaves the mode. Every
  // notification is selectable — unlike a shared place, there is no row the
  // group verbs cannot act on.
  const {
    selectedKeys,
    clearSelection,
    selectItem,
    selectAll,
    selectedItems,
    selectableItems,
    selecting,
  } = useBulkSelection({
    items: rows,
    keyOf: notificationKey,
    isDeletable: alwaysSelectable,
  });
  /**
   * The selection as the group verbs act on it: a picked BATCH HEADER stands
   * for every row under it, collapsed or not.
   *
   * Selecting a row that says "bob shared 12 items with you" and then deleting
   * one notification would leave eleven orphans in the list with nothing left
   * to group them — the header IS the twelve rows, so it has to select as them.
   */
  const selectedNotifications = useMemo(
    () => expandBatchSelection(selectedItems, batches),
    [batches, selectedItems],
  );
  // A selection is a transient mode over rows you can see (DESIGN.md). Also drops the
  // per-row sheet: a sheet does not outlive the tab.
  useFocusEffect(
    useCallback(() => {
      clearSelection();
      setMenuId(null);
    }, [clearSelection]),
  );
  // A bucket change can narrow a selected row out of the list, which would let
  // a bulk verb reach rows the user can no longer see — the same rule the other
  // screens apply to a filter change.
  const changeBucket = useCallback(
    (next: Bucket) => {
      clearSelection();
      setBucket(next);
    },
    [clearSelection],
  );

  /**
   * The server caps its list (500 rows) and reports the true total beside it,
   * so an inbox past the cap is showing a WINDOW. Say so at the bottom of the
   * list rather than letting the count in the hero quietly disagree with the
   * rows. `notificationsTruncated` reads the total alone: comparing it with the
   * rows claimed a window whenever the server dropped a revoked share.
   */
  const truncated = notificationsTruncated(query.total);

  /** Which way the bar's single read/unread button goes for this selection. */
  const readAction = useMemo(
    () => bulkReadAction(selectedNotifications),
    [selectedNotifications],
  );

  // ONE read-state writer, in both directions and for any number of rows: the
  // cache patch and the outbox op have to agree about which ids and which
  // value, and a second copy of that pairing is how the badge and the list end
  // up disagreeing. Marking is offline-safe — the op flushes later, and the
  // next fetch replays the queue over the response rather than undoing it
  // (`pendingInboxOps` in notificationsCache).
  const setRead = useCallback(
    async (ids: string[], read: boolean) => {
      if (ids.length === 0) return;
      try {
        await patchCachedRead(ids, read);
        await enqueueNotificationRead(ids, read);
        onUnreadChanged?.();
      } catch (err) {
        console.error(err);
        notify(
          messageFromError(
            err,
            read
              ? t`Couldn't mark that as read.`
              : t`Couldn't mark that as unread.`,
          ),
          "error",
        );
      }
    },
    [notify, onUnreadChanged],
  );

  const markRead = useCallback(
    async (n: TNotification) => {
      if (n.read) return;
      await setRead([n.id], true);
    },
    [setRead],
  );

  /**
   * Open or shut a batch — and, opening it, READ it.
   *
   * Expanding is the group's version of tapping a row, and a tap has always
   * marked a notification read. Every member's own words are on screen from
   * that moment, so leaving twelve of them New would mean the badge counting
   * things the user is looking at. Collapsing marks nothing: shutting a drawer
   * is not unreading what was in it.
   *
   * NOT IN THE UNREAD BUCKET. That filter is live — a row marked read leaves
   * the list — so marking here would delete the twelve rows the user just asked
   * to see, header and all, as the animation opened them. A single row's tap
   * gets away with the same thing only because it is on its way somewhere else.
   * Working through the Unread bucket is the one case where the user is telling
   * us they will say when they are done.
   */
  const toggleBatch = useCallback(
    (key: string) => {
      const expanding = !expandedBatches.has(key);
      setExpandedBatches((prev) => {
        const next = new Set(prev);
        if (expanding) next.add(key);
        else next.delete(key);
        return next;
      });
      if (!expanding || bucket === "unread") return;
      const unreadIds =
        batches
          .get(key)
          ?.items.filter((item) => !item.read)
          .map((item) => item.id) ?? [];
      void setRead(unreadIds, true);
    },
    [batches, bucket, expandedBatches, setRead],
  );

  /**
   * Delete, for one row or a selection. The cache drops them first so the list
   * answers the tap immediately, then the ops queue; nothing refetches, because
   * the fetch is the authority on what exists and would simply hand the rows
   * back until the queue flushes.
   */
  const deleteNotifications = useCallback(
    async (targets: TNotification[]) => {
      const ids = targets.map((n) => n.id);
      if (ids.length === 0) return;
      try {
        await commitNotificationDelete(ids);
        onUnreadChanged?.();
        notify(
          plural(
            ids.length,
            "Notification deleted.",
            "Deleted # notifications.",
          ),
        );
      } catch (err) {
        console.error(err);
        notify(messageFromError(err, t`Couldn't delete that.`), "error");
      }
    },
    [notify, onUnreadChanged],
  );

  /**
   * A swipe (or the row's Delete action) hides the row and offers Undo: no
   * confirm, because this one can come back (DESIGN.md). Nothing is deleted
   * until the toast has gone, whatever screen is showing by then; each swipe
   * has its own toast, in order, so Undo undoes the one it sits on.
   */
  // One toast per ticket, kept in a list: a second swipe before React has
  // published the first toast must not replace it, or the first row would stay
  // hidden with no toast to end its ticket. Guard: swipeDelete.test.ts.
  const [undoToasts, setUndoToasts] = useState<
    { message: ToastMessage; ticket: number }[]
  >([]);
  const swipeDelete = useCallback((n: TNotification) => {
    const ticket = pendingDeletes.hide([n.id]);
    const message: ToastMessage = {
      text: plural(1, "Notification deleted.", "Deleted # notifications."),
      tone: "done",
      nonce: Date.now(),
      action: {
        label: t`Undo`,
        onPress: () => pendingDeletes.undo(ticket),
      },
    };
    setUndoToasts((now) => [...now, { ticket, message }]);
  }, []);
  const undoToastEnded = (ticket: number) => {
    setUndoToasts((now) => now.filter((each) => each.ticket !== ticket));
    // The badge follows the cache write (`notifyMirrorChanged`), so nothing
    // here refreshes it: a settle after a sign-out must not reach the API.
    pendingDeletes.settle(ticket).catch((err) => {
      console.error(err);
      notify(messageFromError(err, t`Couldn't delete that.`), "error");
    });
  };

  // --- The two group verbs, over the current selection ----------------------

  // The selection SURVIVES this one. Marking is not destructive and the rows
  // are all still there, so dropping the picks would make the button feel like
  // it had done something more than it had — leaving the obvious follow-up
  // (mark these, now delete them) needing the whole selection built again.
  // Delete clears because those rows are gone.
  const applyReadAction = useCallback(() => {
    if (!readAction) return;
    void (async () => {
      await setRead(readAction.ids, readAction.read);
      notify(readAction.success);
    })();
  }, [notify, readAction, setRead]);

  const deleteSelected = useCallback(async () => {
    const targets = selectedNotifications;
    const ok = await confirm({
      ...notificationDeleteConfirm(targets.length),
      confirmLabel: t`Delete`,
      tone: "destructive",
    });
    if (!ok) return;
    await deleteNotifications(targets);
    clearSelection();
  }, [clearSelection, deleteNotifications, selectedNotifications]);

  const markAll = useCallback(async () => {
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    try {
      await patchCachedRead(unreadIds);
      await enqueueNotificationRead(unreadIds);
      onUnreadChanged?.();
      notify(INBOX.copy.markedAllRead, "done");
    } catch (err) {
      console.error(err);
      notify(messageFromError(err, t`Couldn't mark those as read.`), "error");
    }
  }, [notifications, notify, onUnreadChanged]);

  // The hero's ⋯: the verbs that act on the whole inbox (`INBOX_VERBS`).
  const [actionsOpen, setActionsOpen] = useState(false);
  const readCount = notifications.filter((n) => n.read).length;

  const clearRead = useCallback(async () => {
    const ok = await confirm({ ...CLEAR_READ_CONFIRM, tone: "destructive" });
    if (!ok) return;
    try {
      await clearReadNotifications();
      // The mirror follows the server: the read ones this phone holds
      // go from the cache too, so they stay gone offline. From the whole
      // cache, not the list: a swiped read row is hidden from the list but
      // the server has just deleted it, and an Undo must not bring it back
      // (guard: swipeDelete.test.ts).
      await removeCachedNotifications(
        query.notifications.filter((n) => n.read).map((n) => n.id),
      );
      clearSelection();
      onUnreadChanged?.();
      query.refetch();
    } catch (err) {
      console.error(err);
      notify(CLEAR_READ_CONFIRM.failed, "error");
    }
  }, [clearSelection, notify, onUnreadChanged, query]);

  /**
   * Answer a notification's question, then let the refetch settle the row.
   *
   * Which call runs is the descriptor's `type`; nothing here knows what a
   * friendship or a send IS beyond the id to pass. Only a file accept leaves
   * the notification alive (as a finished row, or "Try again" if the bytes
   * did not land: the download URL is issued before they do); the other three are purged server-side,
   * so the row is hidden the moment the call succeeds.
   *
   * `silent` is for a batch run, which answers eight rows through this same
   * path: eight toasts and eight refetches for one tap is noise, and the
   * partial-run sentence can only be written once the whole queue has finished
   * (`batchFileAction.ts`). It suppresses the REPORTING, never the cache
   * patching or the read state — those are per row and must still happen — and
   * it re-throws so the queue can count the failure.
   */
  const runAction = useCallback(
    async (
      n: TNotification,
      target: NotificationActions,
      action: NotificationInlineAction,
      { silent = false }: { silent?: boolean } = {},
    ) => {
      setBusy({ id: n.id, kind: action.kind });
      const survives = target.type === "file_sent" && action.kind === "accept";
      const clear = () => setActionedIds((prev) => new Set([...prev, n.id]));
      try {
        if (target.type === "friend_request") {
          await (action.kind === "accept"
            ? acceptFriendRequest
            : declineFriendRequest)(target.targetId);
        } else if (target.type === "plan_invite") {
          await (action.kind === "accept" ? joinPlan : leavePlan)(
            target.targetId,
          );
        } else if (target.type === "plan_join_request") {
          // Told the status the leader saw, so it acts on no one who has since
          // moved on (a 409, which clears the row below).
          await (action.kind === "accept"
            ? approveMember(target.targetId, target.requesterId!)
            : removeMember(target.targetId, target.requesterId!, "requested"));
        } else if (action.kind === "accept") {
          await acceptReceivedFile(target.targetId, target.sender);
        } else {
          await declineFileSend(target.targetId);
        }
        if (survives) {
          // Answering a notification IS reading it. Both patches go to the
          // CACHE and there is deliberately no refetch: `GET /notifications` is
          // the authority on `read`, so re-fetching here would race the outbox
          // push and write `read: false` straight back over the mark-read. The
          // row settles in place — same position, "Saved", no longer New.
          await patchCachedPayload(n.id, { fileSendStatus: "accepted" });
          await markRead(n);
        } else {
          // The other three are purged server-side, so there is no row left to
          // mark read — and queueing one for a deleted notification would park
          // a 404 on the sync issues screen. Hiding it drops it out of the
          // unread count immediately, which is the visible half anyway.
          clear();
          onUnreadChanged?.();
          if (!silent) refetch();
        }
        if (!silent) notify(action.success);
      } catch (err) {
        console.error(err);
        if (!silent) notify(messageFromError(err, action.failure), "error");
        if (isResolvedElsewhereError(err)) {
          // Answered somewhere else (the Friends screen, the web, another
          // device), or the send is gone. The buttons are dead rather than
          // retryable, so clear the row like a success would instead of
          // restoring live buttons that will only fail again.
          clear();
          onUnreadChanged?.();
          if (!silent) refetch();
        }
        // A batch run counts what failed and reports once at the end, so the
        // failure has to reach it rather than being swallowed here.
        if (silent) throw err;
      } finally {
        setBusy(null);
      }
    },
    [markRead, notify, onUnreadChanged, refetch],
  );

  /** A destructive action is a dialog first, and the dialog carries the why (DESIGN.md). */
  const requestAction = useCallback(
    async (
      n: TNotification,
      target: NotificationActions,
      action: NotificationInlineAction,
    ) => {
      if (action.confirm) {
        const ok = await confirm({
          confirmTitle: action.confirm.title,
          confirmBody: action.confirm.body,
          confirmLabel: action.confirm.confirmLabel,
          tone: "filled",
        });
        if (!ok) return;
      }
      void runAction(n, target, action);
    },
    [runAction],
  );

  // --- Answering a whole batch of sent files --------------------------------
  //
  // The other half of collapsing eight sends into one row: a grouped row that
  // cannot be answered as a group just moves the tedium, and the recipient
  // still opens eight rows and taps sixteen times.
  //
  // It runs through `runAction` per member (silently), so nothing about what an
  // accept IS lives twice — only the queueing, the progress and the one
  // sentence at the end are new.
  const [batchBusy, setBatchBusy] = useState<{
    key: string;
    kind: BatchFileActionKind;
    progress: BatchFileActionProgress;
  } | null>(null);

  const runBatch = useCallback(
    async (batch: NotificationBatch, kind: BatchFileActionKind) => {
      const pending = batchPendingFileSends(batch);
      if (pending.length === 0) return;
      setBatchBusy({
        key: batch.key,
        kind,
        progress: { done: 0, total: pending.length },
      });
      try {
        const result = await runBatchFileAction({
          items: pending,
          onProgress: (progress) =>
            setBatchBusy((prev) => (prev ? { ...prev, progress } : prev)),
          run: async (notification) => {
            const target = notificationActions(notification, "gps");
            // No target means the row is not answerable any more (expired, or
            // already taken) — nothing to do, and not a failure either.
            if (!target) return;
            const action = target.actions.find(
              (candidate) => candidate.kind === kind,
            );
            if (!action) return;
            await runAction(notification, target, action, { silent: true });
          },
        });
        const report = batchFileActionMessage({ kind, ...result });
        notify(report.text, report.tone === "error" ? "error" : undefined);
      } finally {
        setBatchBusy(null);
        // ONE refetch for the whole run rather than one per file: the fetch is
        // the authority on what still exists, and declines purge their rows
        // server-side.
        onUnreadChanged?.();
        refetch();
      }
    },
    [notify, onUnreadChanged, refetch, runAction],
  );

  /**
   * Turning a whole batch down confirms; accepting does not.
   *
   * Same asymmetry every single send already has, and for the same reason —
   * a decline cannot be undone and there is no way back but asking the sender
   * again — except that here it is eight files at once, so the dialog says how
   * many rather than which.
   */
  const requestBatchAction = useCallback(
    async (batch: NotificationBatch, kind: BatchFileActionKind) => {
      const pending = batchPendingFileSends(batch);
      if (pending.length === 0) return;
      if (kind !== "accept") {
        const who = batch.sender ?? "them";
        const ok = await confirm({
          confirmTitle: t`Decline ${pending.length} files?`,
          confirmBody: t`You won't get copies of any of them. If you want them, you'd have to ask ${who} to send them again.`,
          confirmLabel: t`Decline`,
          tone: "destructive",
        });
        if (!ok) return;
      }
      void runBatch(batch, kind);
    },
    [runBatch],
  );

  /**
   * "View in Saved" / "View in Friends" — the other half of a notification
   * being a way in to the thing it is about.
   *
   * Reading it is what marks it read, exactly as the row's own tap does: the
   * user has followed this notification through to its subject, which is the
   * most complete thing they can do with it short of answering it.
   */
  const viewNotification = useCallback(
    (n: TNotification, destination: NotificationDestination) => {
      void markRead(n);
      if (destination.tab === "friends") onOpenFriends();
      else onOpenSaved(destination.filter, destination.highlightKey);
    },
    [markRead, onOpenFriends, onOpenSaved],
  );

  // Reading it is what marks it read, so both happen on one tap; the place
  // or the plan then opens on top. A message is the exception: it opens over
  // the inbox and is read when it closes, so in Unread its row stays put until
  // then (as `toggleBatch` explains).
  const openNotification = useCallback(
    (n: TNotification) => {
      if (notificationAnnouncement(n)) {
        setMessageId(n.id);
        return;
      }
      const placeId = notificationPlaceId(n);
      const plan = notificationPlanTarget(n);
      // Every other row opens what it is about, as its ⋯ sheet's "View in" does.
      const destination = notificationDestination(n);
      if (!placeId && !plan && destination)
        return viewNotification(n, destination);
      void markRead(n);
      if (placeId) onOpenPlace(placeId);
      else if (plan) onOpenPlan(plan);
    },
    [markRead, onOpenPlace, onOpenPlan, viewNotification],
  );

  const closeMessage = useCallback(() => {
    const n = notifications.find((row) => row.id === messageId);
    if (n) void markRead(n);
    setMessageId(null);
  }, [markRead, messageId, notifications]);

  // A push can land while a sheet is up, and a second Modal must not stack on
  // the first: that sheet closes, and its `onClosed` opens the message.
  const parkedMessage = useRef<TNotification | null>(null);
  const openParked = useCallback(() => {
    const parked = parkedMessage.current;
    parkedMessage.current = null;
    if (parked) openNotification(parked);
  }, [openNotification]);
  const showMessage = useCallback(
    (n: TNotification) => {
      if (menuId === null && !actionsOpen && messageId === null) {
        return openNotification(n);
      }
      parkedMessage.current = n;
      setMenuId(null);
      setActionsOpen(false);
      if (messageId !== null) closeMessage();
    },
    [actionsOpen, closeMessage, menuId, messageId, openNotification],
  );

  // The push named the announcement, not the row. The message opens as soon
  // as the cached or live list holds its row; when neither does, one refetch
  // per push asks for it, since an inbox already on screen fetches nothing on
  // its own. A retracted one never arrives, and the inbox is where the tap
  // lands.
  const openedNonce = useRef<number | null>(null);
  const fetchedNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!openAnnouncement || openedNonce.current === openAnnouncement.nonce) {
      return;
    }
    const { announcementId, nonce } = openAnnouncement;
    const row = query.notifications.find(
      (n) => notificationAnnouncement(n)?.id === announcementId,
    );
    if (!row) {
      if (fetchedNonce.current === nonce) return;
      fetchedNonce.current = nonce;
      refetch();
      return;
    }
    openedNonce.current = nonce;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a navigation param consumed once by nonce, once the list holds its row
    showMessage(row);
  }, [openAnnouncement, query.notifications, refetch, showMessage]);

  const openMenu = useCallback((n: TNotification) => setMenuId(n.id), []);

  const renderItem = useCallback(
    ({ item }: { item: TNotification }) => {
      // Three shapes from one component: the HEADER of a batch (a synthetic
      // row standing for the group), a MEMBER of an expanded one (indented,
      // otherwise an ordinary row), and an ordinary row.
      const headerKey = batchKeyFromRowId(item.id);
      const batch = headerKey ? (batches.get(headerKey) ?? null) : null;
      const memberKey = headerKey ? null : batchKeyOf(item);
      return (
        <NotificationRow
          item={item}
          batch={batch}
          expanded={batch != null && expandedBatches.has(batch.key)}
          member={memberKey != null && batches.has(memberKey)}
          onToggleBatch={toggleBatch}
          onBatchAction={requestBatchAction}
          batchBusy={
            batch != null && batchBusy?.key === batch.key ? batchBusy : null
          }
          onPress={openNotification}
          onAction={requestAction}
          onMenu={openMenu}
          onSwipeDelete={swipeDelete}
          selecting={selecting}
          selected={selectedKeys.includes(item.id)}
          onToggle={selectItem}
          busyKind={busy?.id === item.id ? busy.kind : null}
          // The row's own accept / decline go inert while a selection is running:
          // a tap meant for a checkbox must not answer a friend request, and the
          // pair stays mounted (dimmed) so the row cannot change height mid-mode.
          // A batch run disables every row's buttons for the same reason it
          // disables the header's: one queue at a time.
          actionsDisabled={
            busy !== null || batchBusy !== null || !online || selecting
          }
          online={online}
        />
      );
    },
    [
      batchBusy,
      batches,
      busy,
      expandedBatches,
      online,
      openMenu,
      openNotification,
      requestAction,
      requestBatchAction,
      selectItem,
      selecting,
      selectedKeys,
      swipeDelete,
      toggleBatch,
    ],
  );

  const renderSectionHeader = useCallback(
    ({ section }: { section: { title: string; data: TNotification[] } }) => (
      <View style={styles.dayHeader}>
        <Text style={styles.dayLabel}>{section.title}</Text>
        {/* Rows, with a batch counted as the ONE thing that happened rather
            than as its members — otherwise opening a group of twelve took the
            day from 3 to 14 and shutting it took it back, which reads as
            notifications arriving while you look at them. */}
        <Text style={styles.dayCount}>
          {countBatchRows(section.data, batches)}
        </Text>
      </View>
    ),
    [batches, styles],
  );

  // UNREAD + READ CAN EXCEED ALL, and that is correct rather than a rounding
  // slip: a batch with some of its members read appears in both buckets, as one
  // row in each, because a group that is partly read is genuinely still in both
  // piles. The collapsed row already says so — it keeps its New pill while any
  // member is unread.
  const buckets: ChipOption<Bucket>[] = [
    { value: "all", label: INBOX.copy.bucketAll, count: bucketCounts.all },
    {
      value: "unread",
      label: INBOX.copy.bucketUnread,
      count: bucketCounts.unread,
      // A bucket the search has emptied stays in place but is not a tap into a
      // dead end — a rail that reshuffles on every keystroke is worse.
      disabled: bucketCounts.unread === 0 && bucket !== "unread",
    },
    {
      value: "read",
      label: INBOX.copy.bucketRead,
      count: bucketCounts.read,
      disabled: bucketCounts.read === 0 && bucket !== "read",
    },
  ];

  // Before the loading branch: with both effects gated off nothing ever
  // resolves, so a guest would sit on a spinner. The hero keeps the back
  // affordance.
  if (guestBlock) {
    return (
      <View style={styles.root}>
        <Hero title={INBOX.title} onBack={onBack} backLabel={backLabel} />
        <EmptyState title={guestBlock.title} hint={guestBlock.hint} />
      </View>
    );
  }
  const nothingYet = notifications.length === 0;
  if (nothingYet && (query.loading || query.error)) {
    // With the Hero kept: a failed load must leave the way back.
    return (
      <View style={styles.root}>
        <Hero title={INBOX.title} onBack={onBack} backLabel={backLabel} />
        <ListBody
          state={loadStateOf(false, query.loading ? null : query.error)}
          loadingLabel={INBOX.copy.loading}
          error={query.error}
          onRetry={query.refetch}
        >
          {null}
        </ListBody>
      </View>
    );
  }

  // Exhaustive by type: a section the contract names and this screen does not
  // draw, or the reverse, fails `tsc` (`INBOX`, shared/src/contracts).
  // The truncation note scrolls in the list's header; every other section is
  // drawn in place, so the chips and search stay pinned under the hero.
  const headKeys: readonly string[] = ["truncated"];
  const head = contractSectionKeys(INBOX, "gps").filter((key) =>
    headKeys.includes(key),
  );
  const page: Record<SectionKeysOn<typeof INBOX, "gps">, () => ReactNode> = {
    // The hero is pinned and folds to its title row once the list scrolls;
    // the chips and search stay pinned under it. A multi-select's bar
    // takes the compact row's slot (DESIGN.md).
    //
    // The answer to "what happened while I was away?" is a NUMBER of things
    // that did (shared/DESIGN.md §2), rather than a line that says the same
    // words for one notification and for forty. The tally beside it stays the
    // whole inbox, so the two never restate each other.
    hero: () => (
      <CollapsingHero collapse={heroCollapse}>
        {(compact) => (
          <Hero
            compact={compact}
            // The unread count is what the row says once the summary is gone.
            title={
              compact && unreadCount > 0
                ? compactHeroTitle(INBOX.title, unreadCount)
                : INBOX.title
            }
            value={inboxHeroTitle(unreadCount, notifications.length)}
            valueSuffix={plural(
              tally.total,
              "# notification",
              "# notifications",
            )}
            onBack={onBack}
            backLabel={backLabel}
            actions={
              <IconButton
                icon="overflow"
                accessibilityLabel={t`Inbox actions`}
                onPress={() => setActionsOpen(true)}
              />
            }
          >
            {selecting && readAction ? (
              <SelectionBar
                countLabel={selectionCountLabel(selectedNotifications)}
                showSelectAll={selectedItems.length < selectableItems.length}
                // ONE read/unread button, not a pair: which way it goes follows the
                // selection (all read → unread, anything unread → read), and the
                // bar's count line states the unread tally so the direction can be
                // read off the screen rather than remembered.
                extra={
                  <IconButton
                    icon={readAction.icon}
                    accessibilityLabel={readAction.label}
                    color={theme.accent}
                    onPress={applyReadAction}
                  />
                }
                onClear={clearSelection}
                onSelectAll={selectAll}
                onDelete={deleteSelected}
              />
            ) : undefined}
          </Hero>
        )}
      </CollapsingHero>
    ),
    buckets: () =>
      notifications.length > 0 ? (
        <View style={styles.pinnedRail}>
          <ChipRail
            options={buckets}
            value={bucket}
            onChange={changeBucket}
            scroll
          />
          {/* Inert while picking rather than unmounted — a keystroke could
              narrow a selected row out of the list — and dimmed to say so, the
              treatment Saved's field already uses. */}
          <View style={styles.searchField}>
            <SearchField
              label={INBOX.copy.searchField}
              value={search}
              onChangeText={setSearch}
              editable={!selecting}
            />
          </View>
        </View>
      ) : null,
    truncated: () =>
      truncated ? (
        <Text style={styles.truncation}>
          {inboxTruncatedNote(query.notifications.length, query.total ?? 0)}
        </Text>
      ) : null,
    list: () => (
      <HeroSectionList
        style={[styles.list, heroCollapse.listStyle]}
        contentContainerStyle={[styles.listContent, heroCollapse.inset()]}
        sections={sections}
        keyExtractor={keyExtractor}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
        removeClippedSubviews={false}
        keyboardShouldPersistTaps="handled"
        {...mergeScrollProps(heroCollapse.scrollProps, pull.scrollProps)}
        ListHeaderComponent={
          <View>
            {head.map((key) => (
              <Fragment key={key}>{page[key]()}</Fragment>
            ))}
          </View>
        }
        refreshControl={
          <pull.Refresh
            progressViewOffset={heroCollapse.refreshOffset}
            refreshing={false}
            onRefresh={query.refetch}
            tintColor={theme.accent}
          />
        }
        renderSectionHeader={renderSectionHeader}
        renderItem={renderItem}
        ListEmptyComponent={
          <EmptyPanel
            bucket={bucket}
            searching={needle !== ""}
            onShowAll={() => {
              setSearch("");
              setBucket("all");
            }}
          />
        }
      />
    ),
  };

  return (
    <View style={styles.root}>
      <CollapsingHeader collapse={heroCollapse}>
        {contractSectionKeys(INBOX, "gps")
          .filter((key) => !head.includes(key) && key !== "list")
          .map((key) => (
            <Fragment key={key}>{page[key]()}</Fragment>
          ))}
      </CollapsingHeader>
      {page.list()}

      {/* Per-row verbs. Looked up from the live list, so a refetch that drops
          or restyles the row cannot leave the sheet acting on a stale copy. */}
      <NotificationOptionsSheet
        notification={notifications.find((n) => n.id === menuId) ?? null}
        visible={menuId !== null}
        onClose={() => setMenuId(null)}
        onClosed={openParked}
        onOpen={openNotification}
        onView={viewNotification}
        onSetRead={(n, read) => void setRead([n.id], read)}
        onDelete={(n) => void deleteNotifications([n])}
      />

      <AnnouncementSheet
        notification={notifications.find((n) => n.id === messageId) ?? null}
        visible={messageId !== null}
        onClose={closeMessage}
        onClosed={openParked}
      />

      <BottomSheet
        visible={actionsOpen}
        onClose={() => setActionsOpen(false)}
        onClosed={openParked}
        title={t`Inbox actions`}
      >
        <View style={styles.actionsBody}>
          <Row
            icon={inboxVerb("markAllRead").icon}
            title={inboxVerb("markAllRead").label}
            // Disabled, with its reason, when it could apply but not now (UX §5).
            disabled={unreadCount === 0}
            subtitle={
              unreadCount === 0 ? t`Nothing to mark as read` : undefined
            }
            onPress={() => {
              setActionsOpen(false);
              void markAll();
            }}
          />
          <Row
            icon={inboxVerb("clearRead").icon}
            hue={theme.warning}
            title={inboxVerb("clearRead").label}
            disabled={readCount === 0 || !online}
            subtitle={
              !online
                ? t`Needs a connection`
                : readCount === 0
                  ? t`No read notifications`
                  : undefined
            }
            onPress={() => {
              setActionsOpen(false);
              clearRead();
            }}
          />
        </View>
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
      {undoToasts.map(({ message, ticket }) => (
        <Toast
          key={ticket}
          message={message}
          onDismissed={() => undoToastEnded(ticket)}
        />
      ))}
    </View>
  );
}

/** Why a row's buttons are dimmed, for the press that asks. */
function actionsDisabledReason(online: boolean, selecting: boolean): string {
  if (!online) return t`Needs a connection`;
  return selecting ? t`Finish picking first` : t`Working…`;
}

function keyExtractor(item: TNotification): string {
  return item.id;
}

// Memoised, with a callback that takes the item rather than closing over it —
// so the list does not re-render every mounted cell on change (§9).
const NotificationRow = memo(function NotificationRow({
  item,
  batch,
  expanded,
  member,
  onToggleBatch,
  onBatchAction,
  batchBusy,
  onPress,
  onAction,
  onMenu,
  onSwipeDelete,
  selecting,
  selected,
  onToggle,
  busyKind,
  actionsDisabled,
  online,
}: {
  item: TNotification;
  /**
   * Non-null when this row IS a batch — it stands for every notification one
   * bulk share created, and wears the batch's words instead of its own.
   */
  batch: NotificationBatch | null;
  expanded: boolean;
  /** This row is one of an expanded batch's members: indented, otherwise itself. */
  member: boolean;
  onToggleBatch: (key: string) => void;
  onBatchAction: (batch: NotificationBatch, kind: BatchFileActionKind) => void;
  /** This batch's run, while one is going. */
  batchBusy: {
    kind: BatchFileActionKind;
    progress: BatchFileActionProgress;
  } | null;
  onPress: (item: TNotification) => void;
  onAction: (
    item: TNotification,
    target: NotificationActions,
    action: NotificationInlineAction,
  ) => void;
  /** Open this row's ⋯ sheet. */
  onMenu: (item: TNotification) => void;
  /** Delete this row at once, with Undo: a swipe, or the Delete action. */
  onSwipeDelete: (item: TNotification) => void;
  /** A selection is running somewhere in the list. */
  selecting: boolean;
  selected: boolean;
  onToggle: (item: TNotification) => void;
  /** Which of this row's actions is in flight, if any. */
  busyKind: NotificationActionKind | null;
  /** Any action anywhere in the list is running, or there is no connection. */
  actionsDisabled: boolean;
  online: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  if (batch) {
    return (
      <BatchRow
        item={item}
        batch={batch}
        expanded={expanded}
        onToggleBatch={onToggleBatch}
        onBatchAction={onBatchAction}
        batchBusy={batchBusy}
        selecting={selecting}
        selected={selected}
        onToggle={onToggle}
        actionsDisabled={actionsDisabled}
        online={online}
      />
    );
  }
  const label = notificationLabel(item);
  const meta = notificationMeta(item, theme);
  const target = notificationActions(item, "gps");
  const subtitle = [label.detail, formatTime(item.createdAt)]
    .filter(Boolean)
    .join(" · ");
  // The row's own STATE beats the unread flag in the one trailing slot: unread
  // is already carried by the accent EDGE, "Saved" is carried by nothing else.
  const pill = target?.pill ? (
    <StatusPill label={target.pill} tone="muted" />
  ) : !item.read ? (
    <StatusPill label={INBOX.copy.unreadMark} tone="accent" />
  ) : undefined;
  // A finished send has nothing to answer: a quiet way to its copy, and to
  // fetch it again.
  const quietActions = target?.actions.filter((action) => action.quiet) ?? [];
  const answers = target?.actions.filter((action) => !action.quiet) ?? [];
  const showInSaved =
    target?.type === "file_sent" && answers.length === 0
      ? notificationDestination(item)
      : null;
  return (
    <SwipeToDelete enabled={!selecting} onDelete={() => onSwipeDelete(item)}>
      <Row
        icon={meta.icon}
        hue={meta.hue}
        title={label.text}
        subtitle={subtitle}
        titleNumberOfLines={2}
        right={
          <View style={styles.rowTrailing}>
            {pill}
            {selecting ? (
              // Exactly the ⋯ button's box, so the row cannot resize when a
              // selection starts.
              <SelectionMark selected={selected} />
            ) : (
              <IconButton
                icon="overflow"
                accessibilityLabel={t`Notification actions`}
                onPress={() => onMenu(item)}
              />
            )}
          </View>
        }
        selected={selected}
        onPress={() => (selecting ? onToggle(item) : onPress(item))}
        onLongPress={() => onToggle(item)}
        // A screen reader has no swipe: the same delete, offered as an action
        // (the ⋯ sheet's Delete, with its confirm, is still there).
        accessibilityActions={
          selecting ? undefined : [{ name: "delete", label: t`Delete` }]
        }
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "delete") onSwipeDelete(item);
        }}
        // EVERY row carries the 3pt left edge; only its COLOUR says unread. The
        // width is deliberately constant: a row whose border width changed as it
        // was marked read rendered as an empty card — frame, no content — until
        // something else forced it to redraw (Fabric on Android re-derives the
        // clip bounds of a rounded, `overflow: hidden` card from its border box,
        // and drops the children when it does). Colour changes are free; widths
        // are not. A selected row lights the edge too, so it never looks like the
        // selection has un-marked it.
        // A member of an expanded batch is INDENTED, so the header above it reads
        // as what the indented rows belong to. Members are grouped beneath the
        // header (`collapseBatches`), and the indent makes clear on screen that
        // they belong together.
        style={[
          !item.read || selected ? styles.rowEdgeAccent : styles.rowEdgeIdle,
          ...(member ? [styles.batchMember] : []),
        ]}
        // INSIDE the card. Sitting below it, the pair would read as a caption for
        // the next notification down.
        footer={
          target && answers.length > 0 ? (
            <RequestAnswers
              answers={answers.map((action) => ({
                key: action.kind,
                label: action.label,
                decline: action.kind === "decline",
                loading: busyKind === action.kind,
                onPress: () => onAction(item, target, action),
              }))}
              disabled={actionsDisabled}
              disabledReason={actionsDisabledReason(online, selecting)}
              reasonShown={!online}
              // The reason on the thing that is dimmed, not on the screen (DESIGN.md).
              hint={!online ? t`Needs a connection` : undefined}
            />
          ) : showInSaved || quietActions.length > 0 ? (
            <CardActions>
              {showInSaved ? (
                <Button
                  label={showInSaved.label}
                  variant="ghost"
                  disabled={selecting}
                  disabledReason={actionsDisabledReason(true, selecting)}
                  onPress={() => onPress(item)}
                />
              ) : null}
              {target
                ? quietActions.map((action) => (
                    <Button
                      key={action.kind}
                      label={action.label}
                      variant="ghost"
                      loading={busyKind === action.kind}
                      disabled={actionsDisabled}
                      disabledReason={actionsDisabledReason(online, selecting)}
                      onPress={() => onAction(item, target, action)}
                    />
                  ))
                : null}
            </CardActions>
          ) : notificationAnnouncement(item) ? (
            // A button, not only the row: nothing else says a row opens a message.
            <CardActions>
              <Button
                label={notificationVerb("readMessage").label}
                variant="outlineAccent"
                disabled={selecting}
                disabledReason={t`Finish picking first`}
                onPress={() => onPress(item)}
              />
            </CardActions>
          ) : undefined
        }
      />
    </SwipeToDelete>
  );
});

/**
 * The header of a collapsed bulk share — "bob sent you 8 files" — with the
 * whole batch's answer under it.
 *
 * IT EXPANDS IN PLACE rather than opening a page of its own. The per-file rows
 * already exist, complete with their own accept/decline, their "Saved" pill and
 * their expired-with-a-reason state; a separate screen would have to
 * re-implement all of that, and would then have to answer "what does the header
 * say now?" for a batch where three are saved, two turned down and three still
 * waiting. Expanded rows just show it.
 *
 * NO ⋯ MENU. That sheet's verbs (mark read, delete) act on one notification,
 * and offering them from a row that stands for twelve would mean either a lie
 * or a second set of copy. The bulk bar already does both over a selection, and
 * a picked header selects as its whole batch.
 */
const BatchRow = memo(function BatchRow({
  item,
  batch,
  expanded,
  onToggleBatch,
  onBatchAction,
  batchBusy,
  selecting,
  selected,
  onToggle,
  actionsDisabled,
  online,
}: {
  /** The SYNTHETIC header row — what the list and the selection key on. */
  item: TNotification;
  batch: NotificationBatch;
  expanded: boolean;
  onToggleBatch: (key: string) => void;
  onBatchAction: (batch: NotificationBatch, kind: BatchFileActionKind) => void;
  batchBusy: {
    kind: BatchFileActionKind;
    progress: BatchFileActionProgress;
  } | null;
  selecting: boolean;
  selected: boolean;
  onToggle: (item: TNotification) => void;
  actionsDisabled: boolean;
  online: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const meta = notificationMeta(batch.representative, theme);
  const pending = batchPendingFileSends(batch);
  const subtitle = [
    batch.unreadCount > 0 ? t`${batch.unreadCount} unread` : null,
    // Named, because a batch of files whose members are partly answered is
    // otherwise a row whose buttons act on a number the user cannot see.
    batch.group === "files" && pending.length !== batch.items.length
      ? t`${pending.length} still to answer`
      : null,
    formatTime(batch.representative.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row
      icon={meta.icon}
      hue={meta.hue}
      title={batchLabel(batch)}
      subtitle={subtitle}
      titleNumberOfLines={2}
      right={
        <View style={styles.rowTrailing}>
          {batch.unreadCount > 0 ? (
            <StatusPill label={INBOX.copy.unreadMark} tone="accent" />
          ) : undefined}
          {selecting ? (
            <SelectionMark selected={selected} />
          ) : (
            <IconButton
              icon={expanded ? "collapse" : "expand"}
              accessibilityLabel={
                expanded ? INBOX.copy.collapseGroup : INBOX.copy.expandGroup
              }
              onPress={() => onToggleBatch(batch.key)}
            />
          )}
        </View>
      }
      selected={selected}
      onPress={() => (selecting ? onToggle(item) : onToggleBatch(batch.key))}
      onLongPress={() => onToggle(item)}
      style={
        batch.unreadCount > 0 || selected
          ? styles.rowEdgeAccent
          : styles.rowEdgeIdle
      }
      footer={
        // Shares have nothing to answer — a grant simply IS — so only a batch of
        // sent files gets buttons, and only while some are still unanswered.
        batch.group === "files" && pending.length > 0 ? (
          <>
            <CardActions>
              {/* THE COUNT IS THE PROGRESS INDICATOR, so neither of these
                  passes `loading`: `Button` swaps the whole label out for a
                  spinner, which would discard the one thing worth showing — a
                  batch accept is a download queue, and "Accepting 2 of 3" is the
                  difference between waiting and wondering whether it hung.
                  `actionsDisabled` covers the run, so the pair still dims and
                  refuses taps. */}
              <Button
                label={
                  batchBusy?.kind === "accept"
                    ? t`Accepting ${batchBusy.progress.done + 1} of ${batchBusy.progress.total}`
                    : t`Accept all ${pending.length}`
                }
                disabled={actionsDisabled}
                disabledReason={actionsDisabledReason(online, selecting)}
                reasonShown={!online}
                onPress={() => onBatchAction(batch, "accept")}
              />
              <Button
                label={
                  batchBusy?.kind === "decline" ? t`Declining…` : t`Decline all`
                }
                variant="outlineAccent"
                disabled={actionsDisabled}
                disabledReason={actionsDisabledReason(online, selecting)}
                reasonShown={!online}
                onPress={() => onBatchAction(batch, "decline")}
              />
            </CardActions>
            {/* Accepting a batch is a DOWNLOAD QUEUE — each one presigns, pulls
                the bytes and runs the import — so the row says so rather than
                spinning silently for a minute on trail signal. */}
            {!online ? (
              <Text style={styles.actionHint}>{t`Needs a connection`}</Text>
            ) : null}
          </>
        ) : null
      }
    />
  );
});

/** Per-bucket, and actionable where there is an action (shared/DESIGN.md §11). */
function EmptyPanel({
  bucket,
  searching,
  onShowAll,
}: {
  bucket: Bucket;
  /** Emptied by the search rather than by the bucket — a different problem
   *  with a different way out, so it gets its own panel. */
  searching: boolean;
  onShowAll: () => void;
}) {
  const copy = INBOX.copy;
  if (searching) {
    return (
      <EmptyState
        title={copy.noMatchTitle}
        hint={copy.noMatchBody}
        action={{
          label: copy.clearSearch,
          variant: "ghost",
          onPress: onShowAll,
        }}
      />
    );
  }
  if (bucket !== "all") {
    return (
      <EmptyState
        title={bucket === "unread" ? copy.noUnreadTitle : copy.noReadTitle}
        hint={bucket === "unread" ? copy.noUnreadBody : copy.noReadBody}
        action={{
          label: copy.showEverything,
          variant: "ghost",
          onPress: onShowAll,
        }}
      />
    );
  }
  return <EmptyState title={copy.firstRunTitle} hint={copy.firstRunBody} />;
}

const useStyles = makeStyles((theme, textRole) => ({
  actionsBody: { gap: spacing(1) },
  root: { flex: 1, backgroundColor: theme.page },
  // Pinned outside the list, so it carries the list's gutter itself; the chips
  // run off the right edge.
  pinnedRail: {
    paddingLeft: spacing(2),
    paddingTop: spacing(1.5),
    paddingBottom: spacing(1.5),
  },
  list: { flex: 1 },
  listContent: {
    paddingHorizontal: spacing(2),
    gap: spacing(1),
    paddingBottom: spacing(4),
  },
  // The page colour, so rows don't ghost through the sticky header.
  dayHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: theme.page,
    paddingVertical: spacing(1),
  },
  dayLabel: { ...muted(theme, textRole.section) },
  dayCount: { ...muted(theme, textRole.meta) },
  // The field carries its own right pad because the rail has none — the bucket
  // chips are meant to scroll off the edge; an input running into it just looks
  // clipped. Same treatment as Saved's search.
  searchField: { paddingTop: spacing(1.5), paddingRight: spacing(2) },
  truncation: {
    ...muted(theme, textRole.meta),
    textAlign: "center",
    paddingTop: spacing(1.5),
    paddingHorizontal: spacing(2),
  },
  // Unread is an accent EDGE, not an accent border all round — that border is
  // `Row`'s `selected` treatment; otherwise, while a multi-select is running
  // the two states would be drawn the same way on the same card. A left edge
  // reads as a property of the row (and survives a row that is BOTH unread and
  // picked, which is most of them), the way an unread marker does in any
  // inbox. Both states declare the same WIDTH — see the note at the call site.
  rowEdgeAccent: { borderLeftWidth: 3, borderLeftColor: theme.accent },
  rowEdgeIdle: { borderLeftWidth: 3, borderLeftColor: theme.line },
  // One step in, so an expanded batch's rows read as belonging to the header
  // above them. Margin, never a border width change — the row's left edge is
  // 3pt in EVERY state for the Fabric clip-bounds reason at `rowEdgeIdle`.
  batchMember: { marginLeft: spacing(2) },
  rowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
  },
  // `IconButton`'s own box, so the checkbox standing in for ⋯ occupies exactly
  // that box.
  actionHint: {
    ...muted(theme, textRole.meta),
    textAlign: "center",
    paddingTop: spacing(0.5),
  },
}));
