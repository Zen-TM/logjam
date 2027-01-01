import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  areaExportFailed,
  inSourceLanguage,
  batchKeyFromRowId,
  batchKeyOf,
  batchLabel,
  batchPendingFileSends,
  bulkReadAction,
  collapseBatches,
  countBatchRows,
  expandBatchSelection,
  findNotificationBatches,
  CLEAR_READ_CONFIRM,
  contractSectionKeys,
  groupNotificationsByDay,
  INBOX,
  inboxVerb,
  inboxTruncatedNote,
  isResolvedElsewhereError,
  newestNotificationsFirst,
  notificationAnnouncement,
  notificationActions,
  notificationDeleteConfirm,
  notificationHaystack,
  notificationKind,
  notificationLabel,
  type NotificationPlanTarget,
  notificationsTruncated,
  notificationVerb,
  selectionCountLabel,
  type SectionKeysOn,
  tallyNotifications,
  type NotificationActions,
  type ConfirmCopy,
  type NotificationBatch,
  type NotificationInlineAction,
  type NotificationKind,
  plural,
  t,
  WAY_IMPORT,
} from "@logjam/shared";
import type { TNotification } from "../../../placeUtils";
import {
  acceptFileSend,
  acceptFriendRequest,
  clearReadNotifications,
  declineFileSend,
  declineFriendRequest,
  deleteNotification,
  getTopoExport,
  markAllNotificationsRead,
  markNotificationRead,
} from "../../../placeUtils";
import {
  approveMember,
  joinPlan,
  leavePlan,
  removeMember,
} from "../../../plansApi";
import { triggerDownload } from "../../../download";
import type { PanelId } from "../panels";
import type { GeoJsonPolygonal } from "../../dialogs/TopoDialog";
import ConfirmDialog from "../../dialogs/ConfirmDialog";
import AnnouncementDialog from "../../dialogs/AnnouncementDialog";
import BugReportDialog from "../../dialogs/BugReportDialog";
import { useToast } from "../../feedback/ToastProvider";
import { messageFromError } from "../../../errors/messageFromError";
import {
  Button,
  ChipRail,
  EmptyState,
  Hero,
  IconButton,
  IconTile,
  Menu,
  Row,
  RowList,
  SearchField,
  SectionHeader,
  SelectionBar,
  SelectionHint,
  SelectionVerb,
  TileCheckbox,
  type MenuEntry,
  type Glyph,
  ErrorState,
  LoadingState,
} from "../../../ui";
import { idRange } from "./placesModel";
import { inboxDestination, type InboxDestination } from "./inboxModel";
import classes from "./NotificationsPanel.module.css";

// Glyphs match Logjam GPS's Feather set, drawn in lucide.
const KIND_GLYPH: Record<NotificationKind, Glyph> = {
  share: "shareFriend",
  file: "importedFile",
  people: "friends",
  topo: "lidar",
  export: "export",
  plan: "plan",
  message: "info",
  problem: "warning",
};

// Borrowed, not invented (shared/DESIGN.md §8): each kind wears the hue of the thing it
// is about, where that thing lives. A file you accept becomes an import, so it
// wears the import blue; a failure takes the one hue that means "look".
const KIND_HUE: Record<NotificationKind, string> = {
  share: "var(--hue-shared)",
  file: "var(--hue-import)",
  people: "var(--color-accent)",
  topo: "var(--hue-overlay)",
  export: "var(--hue-import)",
  plan: "var(--hue-plan)",
  message: "var(--color-accent)",
  problem: "var(--color-warning)",
};

type Bucket = "all" | "unread" | "read";

type PendingConfirm = {
  copy: ConfirmCopy;
  run: () => Promise<void>;
};

const NO_KEYS: ReadonlySet<string> = new Set<string>();

function payloadString(n: TNotification, key: string): string | null {
  const value = n.payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The day is the section heading, so a row only needs the clock. */
function formatTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/**
 * Inbox: "what happened while I was away?" The hero answers with what is
 * unread; one rail splits All / Unread / Read; the list runs newest first in
 * day sections, with a bulk share collapsed to one row. A notification that
 * ASKS something (a friend request, a file a friend sent) is answered in its
 * row; one that reports something opens it, and its ⋯ says where that thing
 * lives. Logjam GPS's inbox (`NotificationsScreen`) is the counterpart, and
 * every rule the two share is in @logjam/shared.
 */
function NotificationsPanel({
  notifications,
  notificationsLoaded,
  notificationsError,
  notificationsTotal,
  onRefetchNotifications,
  onOverrideRead,
  onRefetchFriends,
  onRefetchPlans,
  setSelectedPlaceID,
  setActivePanel,
  onTopoFlyTarget,
  onOpenPlan,
  onOpenRoute,
  onShowSharpened,
  onImportFile,
  importRunning,
}: {
  notifications: TNotification[];
  notificationsLoaded: boolean;
  notificationsError: string | null;
  /** The server's count before its list cap; null until known. */
  notificationsTotal: number | null;
  onRefetchNotifications: () => void;
  /** Show a read state now, ahead of its write (`null` takes it back). */
  onOverrideRead: (ids: string[], read: boolean | null) => void;
  onRefetchFriends: () => void;
  onRefetchPlans: () => void;
  setSelectedPlaceID: (id: string | null) => void;
  setActivePanel: (panel: PanelId | null) => void;
  onTopoFlyTarget: (footprint: GeoJsonPolygonal) => void;
  onOpenPlan: (target: NotificationPlanTarget) => void;
  /** Open a route's page; false when the user no longer holds it. */
  onOpenRoute: (routeId: string) => Promise<boolean>;
  /** Opens the Layers popover on Terrain → Sharpened areas. */
  onShowSharpened: () => void;
  /** Saves a file a friend sent as a Way (`useWayImport`). */
  onImportFile: (file: File, sentBy: string | null) => boolean;
  importRunning: () => boolean;
}) {
  const toast = useToast();
  const dayIdPrefix = useId();
  const [bucket, setBucket] = useState<Bucket>("all");
  const [query, setQuery] = useState("");
  const [expandedBatches, setExpandedBatches] =
    useState<ReadonlySet<string>>(NO_KEYS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectionAnchor = useRef<string | null>(null);
  // Rows answered or deleted here, hidden before the refetch lands, so a row
  // does not sit with live buttons until the server says it has gone.
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(NO_KEYS);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [reportingBug, setReportingBug] = useState(false);
  const [messageOf, setMessageOf] = useState<TNotification | null>(null);
  // Where focus goes once a closed message's row has left the list: a row id,
  // or null for the page's title.
  const refocus = useRef<{ rowId: string | null } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Refetch on every open — notifications are otherwise only fetched at boot, so
  // ones received mid-session (or resolved elsewhere) stay stale until
  // a full reload.
  useEffect(() => {
    onRefetchNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── The list ─────────────────────────────────────────────────────────
  const live = useMemo(
    () =>
      newestNotificationsFirst(
        notifications.filter((n) => !hiddenIds.has(n.id)),
      ),
    [notifications, hiddenIds],
  );
  // Every count collapses batches, because the list does: a friend sharing
  // twelve items leaves one row, and "12 unread" over one row disagrees with it.
  const tally = useMemo(() => tallyNotifications(live), [live]);
  const readCount = live.length - live.filter((n) => !n.read).length;

  const needle = query.trim().toLowerCase();
  const searched = useMemo(
    () =>
      needle
        ? live.filter((n) => notificationHaystack(n).includes(needle))
        : live,
    [live, needle],
  );
  // A chip's count applies the search but not its own axis: "how many would I
  // get if I pressed this".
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
    [searched, bucket],
  );
  // Gathered over the FILTERED list, so a header counts the rows it opens onto.
  const batches = useMemo(() => findNotificationBatches(visible), [visible]);
  const rows = useMemo(
    () => collapseBatches(visible, batches, expandedBatches),
    [visible, batches, expandedBatches],
  );
  const sections = useMemo(() => groupNotificationsByDay(rows), [rows]);

  // ── Selection ────────────────────────────────────────────────────────
  // Every notification is selectable: both group verbs act on any of them.
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const pickedRows = useMemo(() => {
    const picked = new Set(selectedIds);
    return rows.filter((row) => picked.has(row.id));
  }, [rows, selectedIds]);
  // A picked batch header stands for every notification under it.
  const selected = useMemo(
    () => expandBatchSelection(pickedRows, batches),
    [pickedRows, batches],
  );
  const selecting = pickedRows.length > 0;
  const readAction = useMemo(() => bulkReadAction(selected), [selected]);

  const clearSelection = useCallback(() => {
    setSelectedIds([]);
    selectionAnchor.current = null;
  }, []);

  const toggleSelected = (id: string, extendRange: boolean) => {
    if (extendRange && selectionAnchor.current) {
      const range = idRange(rowIds, selectionAnchor.current, id);
      setSelectedIds((current) => [...new Set([...current, ...range])]);
    } else {
      setSelectedIds((current) =>
        current.includes(id)
          ? current.filter((other) => other !== id)
          : [...current, id],
      );
    }
    selectionAnchor.current = id;
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !selecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, [role='menu']")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        clearSelection();
      } else if (
        event.key.toLowerCase() === "a" &&
        (event.ctrlKey || event.metaKey)
      ) {
        event.preventDefault();
        setSelectedIds(rowIds);
      }
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [selecting, rowIds, clearSelection]);

  // A bucket change can narrow a picked row out of view, and a group verb must
  // not reach rows the user can no longer see.
  const changeBucket = (next: Bucket) => {
    clearSelection();
    setBucket(next);
  };

  // ── Verbs ────────────────────────────────────────────────────────────
  const hide = useCallback(
    (ids: string[]) => setHiddenIds((prev) => new Set([...prev, ...ids])),
    [],
  );
  const unhide = useCallback(
    (ids: string[]) =>
      setHiddenIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      }),
    [],
  );

  // ONE read-state writer, for a row, a batch and a selection, in both
  // directions. The rows change at once; the refetch confirms, and a failed
  // write takes the change back.
  const setRead = useCallback(
    async (ids: string[], read: boolean): Promise<boolean> => {
      if (ids.length === 0) return true;
      onOverrideRead(ids, read);
      try {
        // ponytail: one PATCH per notification — a selection is a screenful. A
        // bulk endpoint when marking hundreds at once is normal.
        await Promise.all(ids.map((id) => markNotificationRead(id, read)));
        return true;
      } catch (err) {
        console.error(err);
        toast.error(
          messageFromError(
            err,
            read
              ? t`Couldn't mark that as read.`
              : t`Couldn't mark that as unread.`,
          ),
        );
        onOverrideRead(ids, null);
        return false;
      } finally {
        onRefetchNotifications();
      }
    },
    [onOverrideRead, onRefetchNotifications, toast],
  );

  // Reading it is what marks it read; a place it is about opens on top. A
  // message is read once its dialog closes (`closeMessage`), so its row is
  // still there while it is open.
  const openNotification = (n: TNotification) => {
    if (notificationAnnouncement(n)) {
      setMessageOf(n);
      return;
    }
    // Every row opens what it is about, as its ⋯ menu's first entry does.
    const destination = inboxDestination(n);
    if (destination) goTo(n, destination);
    else if (!n.read) void setRead([n.id], true);
  };

  // In Unread, the read row leaves as the dialog closes and takes the focus
  // the dialog hands back with it: the row that takes its place gets it, else
  // the previous one, else the page's title (NotificationsPanel.test.tsx).
  const closeMessage = () => {
    if (messageOf && !messageOf.read) {
      void setRead([messageOf.id], true);
      if (bucket === "unread") {
        const i = rowIds.indexOf(messageOf.id);
        refocus.current = { rowId: rowIds[i + 1] ?? rowIds[i - 1] ?? null };
      }
    }
    setMessageOf(null);
  };

  // After the dialog's own restore, which runs as it unmounts.
  useEffect(() => {
    const to = refocus.current;
    const root = rootRef.current;
    if (messageOf || !to || !root) return;
    refocus.current = null;
    const target = to.rowId
      ? root.querySelector<HTMLElement>(
          // The row's open button: its checkbox is the button with a role.
          `[data-row-id="${CSS.escape(to.rowId)}"] button:not([role])`,
        )
      : root.querySelector<HTMLElement>("h2");
    if (target && !to.rowId) target.tabIndex = -1;
    target?.focus();
  }, [messageOf]);

  // Following a notification through to its subject reads it, as opening does.
  const goTo = (n: TNotification, destination: InboxDestination) => {
    if (!n.read) void setRead([n.id], true);
    if (destination.kind === "place") {
      setSelectedPlaceID(destination.placeId);
      setActivePanel("place-detail");
      return;
    }
    if (destination.kind === "plan") return onOpenPlan(destination.target);
    if (destination.kind === "way") {
      // A failed lookup is not "removed": it keeps its own error.
      void onOpenRoute(destination.routeId).then(
        (found) => {
          if (!found) toast.error(copy.removed);
        },
        (err) => {
          console.error(err);
          toast.error(messageFromError(err, t`Couldn't open that route.`));
        },
      );
      return;
    }
    if (destination.kind === "sharpened") {
      onShowSharpened();
    } else {
      setActivePanel(destination.panel);
    }
    // Opening a topo fits the map to it, from here as from its own row: the map
    // sits beside the page, so there is no verb for it (shared/DESIGN.md §3).
    const footprint = n.payload.footprint as GeoJsonPolygonal | undefined;
    if (n.type === "topo_complete" && footprint) onTopoFlyTarget(footprint);
  };

  // Opening a batch reads it, as opening a row does — except in the Unread
  // bucket, where marking would take the rows away as they opened (Logjam GPS's
  // `toggleBatch` has the whole reasoning). Shutting one marks nothing.
  const toggleBatch = (batch: NotificationBatch) => {
    const expanding = !expandedBatches.has(batch.key);
    setExpandedBatches((prev) => {
      const next = new Set(prev);
      if (expanding) next.add(batch.key);
      else next.delete(batch.key);
      return next;
    });
    if (!expanding || bucket === "unread") return;
    void setRead(
      batch.items.filter((item) => !item.read).map((item) => item.id),
      true,
    );
  };

  const deleteNotifications = async (ids: string[]) => {
    hide(ids);
    try {
      await Promise.all(ids.map((id) => deleteNotification(id)));
      toast.done(
        plural(ids.length, "Notification deleted.", "Deleted # notifications."),
      );
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't delete that.`));
      // The refetch says which went; show the rest again.
      unhide(ids);
    } finally {
      onRefetchNotifications();
    }
  };

  const confirmDelete = (ids: string[]) =>
    setPendingConfirm({
      copy: {
        ...notificationDeleteConfirm(ids.length),
        confirmLabel: t`Delete`,
        tone: "destructive",
      },
      run: async () => {
        await deleteNotifications(ids);
        clearSelection();
      },
    });

  // The selection survives: marking is not destructive and the rows are all
  // still there, so the obvious follow-up (mark these, now delete them) needs
  // no second selection.
  const applyReadAction = async () => {
    if (!readAction) return;
    if (await setRead(readAction.ids, readAction.read))
      toast.done(readAction.success);
  };

  const markAllRead = async () => {
    const unreadIds = live.filter((n) => !n.read).map((n) => n.id);
    onOverrideRead(unreadIds, true);
    try {
      await markAllNotificationsRead();
      toast.done(INBOX.copy.markedAllRead);
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't mark notifications read.`));
      onOverrideRead(unreadIds, null);
    } finally {
      onRefetchNotifications();
    }
  };

  const confirmClearRead = () =>
    setPendingConfirm({
      copy: {
        confirmTitle: CLEAR_READ_CONFIRM.confirmTitle,
        confirmBody: CLEAR_READ_CONFIRM.confirmBody,
        confirmLabel: CLEAR_READ_CONFIRM.confirmLabel,
        tone: "destructive",
      },
      run: async () => {
        try {
          await clearReadNotifications();
          clearSelection();
        } catch (err) {
          console.error(err);
          toast.error(messageFromError(err, CLEAR_READ_CONFIRM.failed));
        } finally {
          onRefetchNotifications();
        }
      },
    });

  // Answer a notification's question. Which calls run is the descriptor's
  // `type`; the words are all `notificationActions`'.
  const answer = (
    n: TNotification,
    target: NotificationActions,
    action: NotificationInlineAction,
  ) => {
    const run = async () => {
      setBusyId(n.id);
      // Only a file ACCEPT or IMPORT leaves the notification alive (as the finished row);
      // the server purges the notification on the other three.
      const survives = target.type === "file_sent" && action.kind !== "decline";
      try {
        if (target.type === "friend_request") {
          await (action.kind === "accept"
            ? acceptFriendRequest
            : declineFriendRequest)(target.targetId);
          onRefetchFriends();
        } else if (target.type === "plan_invite") {
          await (action.kind === "accept" ? joinPlan : leavePlan)(
            target.targetId,
          );
          onRefetchPlans();
        } else if (target.type === "plan_join_request") {
          // Told the status the leader saw, so it acts on no one who has since
          // moved on (a 409, which clears the row below).
          await (action.kind === "accept"
            ? approveMember(target.targetId, target.requesterId!)
            : removeMember(target.targetId, target.requesterId!, "requested"));
          onRefetchPlans();
        } else if (action.kind === "accept") {
          const { downloadUrl, filename } = await acceptFileSend(
            target.targetId,
          );
          triggerDownload(downloadUrl);
          // Logjam Web has no Saved: accepting a copy here IS the download, so
          // the phone's "find it in Saved" would send the user looking for nothing.
          toast.done(t`Downloading ${filename}.`);
        } else if (action.kind === "import") {
          // Before accepting: a send spent on a file nothing takes is lost.
          if (importRunning()) {
            toast.error(WAY_IMPORT.running);
            return;
          }
          const { downloadUrl, filename } = await acceptFileSend(
            target.targetId,
          );
          const response = await fetch(downloadUrl);
          // Status only: the URL names the file.
          if (!response.ok)
            throw new Error(`Couldn't fetch the file (${response.status})`);
          const file = new File([await response.blob()], filename);
          // A pick can start one during the fetch.
          if (!onImportFile(file, target.sender))
            toast.error(WAY_IMPORT.running);
        } else {
          await declineFileSend(target.targetId);
        }
        if (survives) {
          // Answering it is reading it.
          if (!n.read) void setRead([n.id], true);
        } else {
          hide([n.id]);
          toast.done(action.success);
        }
      } catch (err) {
        console.error(err);
        toast.error(messageFromError(err, action.failure));
        if (isResolvedElsewhereError(err)) {
          // Answered somewhere else (Friends, Logjam GPS, another tab), or the
          // send is gone: the buttons are dead, not retryable, so clear the row
          // as a success would rather than bring them back.
          hide([n.id]);
          // Best-effort: the server has usually purged it already, which is a 404.
          deleteNotification(n.id).catch((deleteErr) =>
            console.error(deleteErr),
          );
        }
      } finally {
        setBusyId(null);
        onRefetchNotifications();
      }
    };
    if (action.confirm) {
      setPendingConfirm({
        // Declining an invite or a request loses nothing of the user's own.
        copy: {
          confirmTitle: action.confirm.title,
          confirmBody: action.confirm.body,
          confirmLabel: action.confirm.confirmLabel,
          tone: "filled",
        },
        run,
      });
    } else {
      void run();
    }
  };

  const downloadJobFile = async (
    n: TNotification,
    presign: () => Promise<string | null | undefined>,
    failure: string,
  ) => {
    try {
      const url = await presign();
      if (!url) throw new Error("The job has no download URL");
      triggerDownload(url);
      if (!n.read) void setRead([n.id], true);
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, failure));
    }
  };

  // ── Render ───────────────────────────────────────────────────────────
  const copy = INBOX.copy;
  const rowEntries = (n: TNotification): MenuEntry[] => {
    const destination = inboxDestination(n);
    const entries: MenuEntry[] = [];
    if (notificationAnnouncement(n)) {
      entries.push(
        {
          id: "read-message",
          label: notificationVerb("readMessage").label,
          icon: "forward",
          onSelect: () => openNotification(n),
        },
        { id: "sep-message", separator: true },
      );
    }
    if (destination) {
      entries.push(
        {
          id: "go",
          label: destination.label,
          icon: "forward",
          onSelect: () => goTo(n, destination),
        },
        { id: "sep-go", separator: true },
      );
    }
    entries.push(
      n.read
        ? {
            id: "unread",
            label: t`Mark as unread`,
            icon: "hide",
            onSelect: () => void setRead([n.id], false),
          }
        : {
            id: "read",
            label: t`Mark as read`,
            icon: "show",
            onSelect: () => void setRead([n.id], true),
          },
      { id: "sep-delete", separator: true },
      {
        id: "delete",
        label: notificationVerb("delete").label,
        icon: "delete",
        danger: true,
        onSelect: () => confirmDelete([n.id]),
      },
    );
    return entries;
  };

  // The row's own answer, inside the card. Inert while a selection runs: a
  // press meant for a checkbox must not accept a friend request.
  const rowFooter = (n: TNotification): ReactNode => {
    const target = notificationActions(n, "web");
    if (target) {
      // One filled button: Import where it is offered, over the download.
      const importable = target.actions.some(({ kind }) => kind === "import");
      return target.actions.map((action) => (
        <Button
          key={action.kind}
          compact
          // Decline is the outline: two filled buttons side by side make "no"
          // look like the thing to press. A second fetch of a finished send
          // is plain: it is not the thing to press.
          variant={
            action.quiet
              ? "plain"
              : action.kind === "decline" ||
                  (importable && action.kind === "accept")
                ? "outline"
                : "filled"
          }
          disabled={selecting || busyId !== null}
          disabledReason={selecting ? t`Not while selecting` : t`Working…`}
          onClick={() => answer(n, target, action)}
        >
          {action.label}
        </Button>
      ));
    }
    const exportJobId = payloadString(n, "exportJobId");
    if (
      n.type === "topo_export_complete" &&
      n.payload.status === "completed" &&
      exportJobId
    ) {
      return (
        <Button
          compact
          variant="outline"
          icon="download"
          disabled={selecting}
          disabledReason={t`Not while selecting`}
          onClick={() =>
            void downloadJobFile(
              n,
              async () => (await getTopoExport(exportJobId)).downloadUrl,
              t`Couldn't download the map.`,
            )
          }
        >{t`Download`}</Button>
      );
    }
    // A failed export has no support to contact; the bug form is the way on,
    // for the failure that tells the owner nothing to do. Too large, outside
    // NSW and the rest say their own next step. The worker stored its sentence
    // in English, so the comparison is made in English.
    if (
      n.type === "topo_export_complete" &&
      n.payload.errorMessage === inSourceLanguage(areaExportFailed)
    ) {
      return (
        <Button
          compact
          variant="outline"
          disabled={selecting}
          disabledReason={t`Not while selecting`}
          onClick={() => setReportingBug(true)}
        >{t`Report a bug`}</Button>
      );
    }
    // A button, not only the row: nothing else says a row opens a message.
    if (notificationAnnouncement(n)) {
      return (
        <Button
          compact
          variant="outline"
          disabled={selecting}
          disabledReason={t`Not while selecting`}
          onClick={() => openNotification(n)}
        >
          {notificationVerb("readMessage").label}
        </Button>
      );
    }
    return null;
  };

  const renderRow = (row: TNotification) => {
    const headerKey = batchKeyFromRowId(row.id);
    const batch = headerKey ? (batches.get(headerKey) ?? null) : null;
    const memberKey = batch ? null : batchKeyOf(row);
    const member = memberKey != null && batches.has(memberKey);
    const kind = notificationKind(batch ? batch.representative : row);
    const unread = batch ? batch.unreadCount > 0 : !row.read;
    const isSelected = selectedIds.includes(row.id);
    const expanded = batch != null && expandedBatches.has(batch.key);

    let title: string;
    let subtitle: string;
    if (batch) {
      const pending = batchPendingFileSends(batch);
      title = batchLabel(batch);
      subtitle = [
        batch.unreadCount > 0 ? t`${batch.unreadCount} unread` : null,
        // Named, because a partly answered batch otherwise hides what is left.
        batch.group === "files" && pending.length !== batch.items.length
          ? t`${pending.length} still to answer`
          : null,
        formatTime(batch.representative.createdAt),
      ]
        .filter(Boolean)
        .join(" · ");
    } else {
      const label = notificationLabel(row);
      title = label.text;
      subtitle = [
        label.detail,
        notificationActions(row, "web")?.pill,
        formatTime(row.createdAt),
      ]
        .filter(Boolean)
        .join(" · ");
    }

    return (
      <Row
        key={row.id}
        data-row-id={row.id}
        className={member ? classes.member : undefined}
        title={title}
        subtitle={subtitle || undefined}
        description={unread ? copy.unreadMark : undefined}
        accentEdge={unread}
        selected={isSelected}
        onOpen={() => (batch ? toggleBatch(batch) : openNotification(row))}
        leading={
          <TileCheckbox
            tile={<IconTile icon={KIND_GLYPH[kind]} hue={KIND_HUE[kind]} />}
            label={t`Select ${title}`}
            checked={isSelected}
            selecting={selecting}
            onToggle={(extendRange) => toggleSelected(row.id, extendRange)}
          />
        }
        trailing={
          batch ? (
            // No ⋯ on a batch: its verbs act on one notification, and the
            // selection bar already acts on all of them through the header.
            <IconButton
              icon={expanded ? "collapse" : "expand"}
              label={expanded ? copy.collapseGroup : copy.expandGroup}
              aria-expanded={expanded}
              onClick={() => toggleBatch(batch)}
            />
          ) : selecting ? undefined : (
            <Menu
              label={t`Actions for ${title}`}
              title={title}
              placement="right-start"
              entries={rowEntries(row)}
              trigger={(props) => (
                <IconButton
                  {...props}
                  icon="overflow"
                  label={t`Actions for ${title}`}
                />
              )}
            />
          )
        }
        footer={batch ? undefined : rowFooter(row)}
      />
    );
  };

  const hero = (
    <Hero
      title={INBOX.title}
      actions={
        <Menu
          label={t`Inbox actions`}
          placement="bottom-end"
          entries={[
            {
              id: "read-all",
              label: inboxVerb("markAllRead").label,
              icon: "selectAll",
              disabled: tally.unread === 0,
              onSelect: () => void markAllRead(),
            },
            {
              id: "clear-read",
              label: inboxVerb("clearRead").label,
              icon: "delete",
              danger: true,
              disabled: readCount === 0,
              onSelect: confirmClearRead,
            },
          ]}
          trigger={(props) => (
            <IconButton {...props} icon="overflow" label={t`Inbox actions`} />
          )}
        />
      }
    />
  );

  const emptyArea = (children: ReactNode) => (
    <div className={classes.emptyArea}>{children}</div>
  );
  const showEverything = (
    <Button compact variant="outline" onClick={() => changeBucket("all")}>
      {copy.showEverything}
    </Button>
  );

  const list = !notificationsLoaded ? (
    <div className={classes.emptyArea} role="status">
      <LoadingState label={copy.loading} />
    </div>
  ) : notificationsError && live.length === 0 ? (
    emptyArea(
      <ErrorState message={copy.loadFailed} onRetry={onRefetchNotifications} />,
    )
  ) : live.length === 0 ? (
    emptyArea(
      <EmptyState
        icon="notifications"
        title={copy.firstRunTitle}
        body={copy.firstRunBody}
      />,
    )
  ) : rows.length === 0 ? (
    emptyArea(
      needle ? (
        <EmptyState
          icon="search"
          title={copy.noMatchTitle}
          body={copy.noMatchBody}
          actions={
            <Button compact variant="outline" onClick={() => setQuery("")}>
              {copy.clearSearch}
            </Button>
          }
        />
      ) : bucket === "unread" ? (
        <EmptyState
          icon="selectAll"
          title={copy.noUnreadTitle}
          body={copy.noUnreadBody}
          actions={showEverything}
        />
      ) : (
        <EmptyState
          icon="notifications"
          title={copy.noReadTitle}
          body={copy.noReadBody}
          actions={showEverything}
        />
      ),
    )
  ) : (
    <div className={classes.list}>
      {sections.map((section) => {
        const headingId = `${dayIdPrefix}-${section.key}`;
        return (
          <section
            key={section.key}
            className={classes.day}
            aria-labelledby={headingId}
          >
            {/* A batch counts as the one thing that happened, so opening a
                group does not make the day's count jump. */}
            <SectionHeader
              id={headingId}
              title={section.title}
              count={countBatchRows(section.data, batches)}
              className={classes.dayHead}
            />
            <RowList>{section.data.map(renderRow)}</RowList>
          </section>
        );
      })}
    </div>
  );

  // Exhaustive by type: a section the contract names and this panel does not
  // draw, or the reverse, fails `tsc` (`INBOX`, shared/src/contracts).
  const page: Record<SectionKeysOn<typeof INBOX, "web">, () => ReactNode> = {
    hero: () => hero,
    buckets: () =>
      live.length > 0 ? (
        <>
          {/* The selection bar takes the rail's slot at the rail's height, so
                the list does not move when a selection starts (DESIGN.md). */}
          <div className={classes.rails}>
            {selecting ? (
              <SelectionBar
                countLabel={selectionCountLabel(selected)}
                onClear={clearSelection}
              >
                {/* ONE read/unread button: which way it goes follows the
                      selection, and the count line says the unread tally that
                      decides it. */}
                {readAction && (
                  <SelectionVerb onClick={() => void applyReadAction()}>
                    {readAction.label}
                  </SelectionVerb>
                )}
                <SelectionVerb
                  danger
                  onClick={() => confirmDelete(selected.map((n) => n.id))}
                >{t`Delete`}</SelectionVerb>
              </SelectionBar>
            ) : (
              <ChipRail
                label={t`Show`}
                options={[
                  {
                    value: "all",
                    label: copy.bucketAll,
                    count: bucketCounts.all,
                  },
                  // A bucket the search has emptied stays in place, disabled.
                  {
                    value: "unread",
                    label: copy.bucketUnread,
                    count: bucketCounts.unread,
                    disabled: bucketCounts.unread === 0 && bucket !== "unread",
                  },
                  {
                    value: "read",
                    label: copy.bucketRead,
                    count: bucketCounts.read,
                    disabled: bucketCounts.read === 0 && bucket !== "read",
                  },
                ]}
                value={bucket}
                onChange={changeBucket}
              />
            )}
            <SearchField
              label={copy.searchField}
              value={query}
              disabled={selecting}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || query === "") return;
                event.stopPropagation();
                setQuery("");
              }}
            />
          </div>
        </>
      ) : null,
    truncated: () =>
      notificationsTruncated(notificationsTotal) ? (
        <p className={classes.note}>
          {inboxTruncatedNote(notifications.length, notificationsTotal ?? 0)}
        </p>
      ) : null,
    list: () => list,
  };

  return (
    <div ref={rootRef} className={classes.root}>
      {contractSectionKeys(INBOX, "web").map((key) => (
        <Fragment key={key}>{page[key]()}</Fragment>
      ))}
      {selecting && <SelectionHint />}

      <ConfirmDialog
        open={pendingConfirm != null}
        copy={pendingConfirm?.copy}
        busy={confirming}
        onConfirm={() => {
          if (!pendingConfirm) return;
          setConfirming(true);
          void pendingConfirm.run().finally(() => {
            setConfirming(false);
            setPendingConfirm(null);
          });
        }}
        onClose={() => setPendingConfirm(null)}
      />
      <BugReportDialog
        open={reportingBug}
        onClose={() => setReportingBug(false)}
      />
      <AnnouncementDialog
        message={messageOf && notificationAnnouncement(messageOf)}
        onClose={closeMessage}
      />
    </div>
  );
}

export default NotificationsPanel;
