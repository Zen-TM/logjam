// Account sync issues — "what didn't save, and what do you want me to do?"
//
// ONE LIST: stuck changes (push failures) and conflicts (another device wrote
// the same field) are unified because both want a decision from the user.
// Both are counted (`countSyncIssues`), both are actionable, and nothing on this screen expires: a countdown to deleting the
// last copy of someone's writing is the exact failure this page exists to
// prevent.
//
// WHAT REACHES THIS SCREEN IS WHAT THE APP CANNOT DO ITSELF. A rejection the
// server might answer differently next time (503, 429, a dropped connection)
// is the engine's problem, not the user's: `flush.ts` parks it as `retrying`
// and the cycle comes back for it, for a day (`shouldGiveUpOnSyncOp`). So a row
// here is either a refusal about the request, a row deleted under the edit, a
// value another device also changed, or something the app has already retried by
// itself — which is why the sheet's retry copy can say how many attempts it
// spent before asking.
//
// PROSE IS RATIONED, NOT BANNED. This page should be rare, and a user who
// reaches it is confused by definition — so a sheet says what the change WAS
// (`opChanges`), why it failed, what happens if they ignore it, and offers the
// fix as a row rather than as an instruction to go and find something. The list
// rows stay one line of cause: the explaining happens where the deciding does.
// The converse rule holds too — where a row below the prose does the thing, the
// prose telling the user to go and do it is deleted.
//
// LAYOUT (shared/DESIGN.md §2, §2, §7): hero states the count; the rail holds the
// one-line hint and becomes the multi-select bar in place, at the same height,
// so the list cannot jump; rows carry a ⋯ that becomes the selection checkbox,
// in the same 40pt box, so nothing resizes there either.
//
// TWO GROUP VERBS, not one: a selection can hold both kinds at once now that
// one list holds both, and Try again and Restore are different verbs on
// different subsets. Each is labelled with its own tally in the count line
// (§7's amended extra-verb rule).
//
// PRIVACY: an op's own field values are what is in question here, so a name can
// appear (user-supplied text, allowed). Never a coordinate: `previewValue`
// deliberately refuses to render latitude/longitude (guard:
// `mobile/src/screens/syncIssueDisplay.test.ts`), which a place create op
// carries (§11 — a list is what ends up in a screenshot).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Text, View } from "react-native";

import { useConnectivity } from "../map/connectivity";
import { spacing, makeStyles, useTheme, muted } from "../theme";
import {
  BottomSheet,
  confirm,
  Hero,
  IconButton,
  Row,
  CHIP_RAIL_HEIGHT,
  SelectionBar,
  SelectionMark,
  StatusPill,
  Toast,
  useBulkSelection,
  type ToastMessage,
  EmptyState,
} from "../ui";
import { onMirrorChanged } from "../sync/syncDb";
import { getMirrorTrip, type MirrorTrip } from "../sync/mirrorStore";
import {
  discardParkedOp,
  dismissShelfEntry,
  getApplyFailureAt,
  keepBothShelfValue,
  listParkedOps,
  listShelfEntries,
  recreateFromDeadRemote,
  restoreShelfValue,
  resyncFromScratch,
  retryParkedOp,
  retryWithoutFields,
  type ParkedOp,
  type ShelfEntry,
} from "../sync/syncIssues";
import {
  bulkDiscardBody,
  canRecreate,
  fieldLabel,
  discardExplanation,
  opAdvice,
  opChanges,
  opTarget,
  opTitle,
  rejectedFields,
  restoreBlockReason,
  restoreConfirmBody,
  hasEarlierVersion,
  keepMineConfirmBody,
  readableValue,
  restoreSubtitle,
  salvageableFields,
  selectionCountLabel,
  shelfExplanation,
  shelfSubtitle,
  shelfTitle,
} from "./syncIssueDisplay";
import { relativeTime, syncIssuesTitle } from "./syncHealth";
import { plural, t } from "@logjam/shared";

type Issue =
  | { kind: "stuck"; key: string; op: ParkedOp }
  | { kind: "lost"; key: string; entry: ShelfEntry };

/** Everything here is discardable, so everything is pickable (§7's converse). */
const alwaysSelectable = () => true;
const issueKey = (item: Issue) => item.key;

export function SyncIssuesScreen({
  onBack,
  backLabel,
  onOpenPlace,
  onOpenTrip,
}: {
  onBack: () => void;
  backLabel: string;
  /** The "open it and make the change a way that works" a permanent rejection
   *  needs — pushed inside the More stack, so Back comes back here. */
  onOpenPlace: (placeId: string) => void;
  onOpenTrip: (trip: MirrorTrip) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const [parked, setParked] = useState<ParkedOp[]>([]);
  const [shelf, setShelf] = useState<ShelfEntry[]>([]);
  // Not an outbox row: the server sent something this app version can't apply,
  // which stops every incoming change until it is resolved. It has no Retry —
  // retrying re-fetches the same page — so it gets its own affordance.
  const [applyFailedAt, setApplyFailedAt] = useState<string | null>(null);
  // The rows' "x ago" is measured from the load that fetched them, so a render
  // stays pure and every reload refreshes it.
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [menuIssue, setMenuIssue] = useState<Issue | null>(null);
  // ONE toast channel for every outcome (DESIGN.md). A row leaving the list
  // is the only feedback most of these actions have, and "it vanished" is not
  // the same message as "it worked" — especially for Try again, where the row
  // disappearing means the change finally landed.
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") =>
      setToast({ text, tone, nonce: Date.now() }),
    [],
  );
  // Nothing on this screen is disabled offline, and that is deliberate: every
  // action here is a LOCAL write. Discard, Recreate, Restore and Keep both
  // never touch the network, and Try again only flips the op back to `queued`
  // for the next cycle. What offline changes is what Try again can promise.
  const online = useConnectivity() === "online";

  // Every action fires SEVERAL loads — the write's own `notifyMirrorChanged`,
  // the enqueue's, and the explicit one in `act` — and they are not guaranteed
  // to resolve in the order they started. Without this, an earlier load resolving
  // after a newer one would leave a stale row on screen after Keep both had
  // already deleted it. Last load STARTED wins.
  const loadToken = useRef(0);
  const load = useCallback(() => {
    const token = (loadToken.current += 1);
    Promise.all([listParkedOps(), listShelfEntries(), getApplyFailureAt()])
      .then(([parkedOps, shelfEntries, failedAt]) => {
        if (token !== loadToken.current) return;
        setParked(parkedOps);
        setShelf(shelfEntries);
        setApplyFailedAt(failedAt);
        setLoadedAt(Date.now());
      })
      .catch((err: unknown) => console.error(err));
  }, []);

  const confirmResync = useCallback(async () => {
    if (
      !(await confirm({
        confirmTitle: t`Get a fresh copy?`,
        confirmBody: t`Re-downloads your places, trips and photos from scratch. Uploads still waiting are kept.`,
        confirmLabel: t`Download again`,
        tone: "filled",
      }))
    )
      return;
    void resyncFromScratch()
      .then(() => {
        notify(t`Downloading a fresh copy…`);
        load();
      })
      .catch((err: unknown) => console.error(err));
  }, [load, notify]);

  useEffect(() => {
    load();
    return onMirrorChanged(load);
  }, [load]);

  const act = useCallback(
    (
      run: Promise<unknown>,
      done: string,
      tone: ToastMessage["tone"] = "done",
    ) => {
      setMenuIssue(null);
      void run
        .then(() => {
          notify(done, tone);
          load();
        })
        .catch((err: unknown) => {
          console.error(err);
          notify(t`Couldn't do that. Try again in a moment.`, "error");
        });
    },
    [load, notify],
  );

  // Stuck first, then lost: a change that still wants to happen is worth more of
  // the reader's attention than one that already went.
  const items = useMemo<Issue[]>(
    () => [
      ...parked.map(
        (op): Issue => ({
          kind: "stuck",
          key: `stuck:${op.seq}`,
          op,
        }),
      ),
      ...shelf.map(
        (entry): Issue => ({
          kind: "lost",
          key: `lost:${entry.id}`,
          entry,
        }),
      ),
    ],
    [parked, shelf],
  );

  // Multi-select: the same hook and bar as Places, Logs, Saved and the Inbox.
  const {
    selectedKeys,
    clearSelection,
    selectItem,
    selectAll,
    selectedItems,
    selectableItems,
    selecting,
  } = useBulkSelection({
    items,
    keyOf: issueKey,
    isDeletable: alwaysSelectable,
  });

  const selectedStuck = useMemo(
    () =>
      selectedItems.flatMap((item) => (item.kind === "stuck" ? [item.op] : [])),
    [selectedItems],
  );
  const selectedLost = useMemo(
    () =>
      selectedItems.flatMap((item) =>
        item.kind === "lost" ? [item.entry] : [],
      ),
    [selectedItems],
  );
  const retryable = useMemo(
    () => selectedStuck.filter((op) => opAdvice(op).canRetry),
    [selectedStuck],
  );
  const restorable = useMemo(
    () => selectedLost.filter((entry) => entry.restoreBlock === null),
    [selectedLost],
  );

  const runRetry = useCallback(() => {
    // Not destructive, so the selection stays: the rows are all still there and
    // the obvious next move is another verb on the same set (DESIGN.md).
    void Promise.all(retryable.map((op) => retryParkedOp(op.seq)))
      .then(() => {
        notify(
          online
            ? plural(
                retryable.length,
                "Change sent again.",
                "# changes sent again.",
              )
            : plural(
                retryable.length,
                "Change queued. They go up when you have signal.",
                "# changes queued. They go up when you have signal.",
              ),
        );
        load();
      })
      .catch((err: unknown) => console.error(err));
  }, [load, notify, online, retryable]);

  const confirmBulkRestore = useCallback(async () => {
    // Restoring is a clobber on every device, and in bulk it is a clobber the
    // user cannot read one value at a time — so it confirms, like the delete
    // beside it, and the body says what it costs.
    const ok = await confirm({
      confirmTitle: plural(
        restorable.length,
        "Restore the earlier version?",
        "Restore # earlier versions?",
      ),
      // A one-row selection gets the same quoted value the sheet's own confirm
      // gives it: the bar is a different route to the same irreversible write,
      // not a reason to say less about it.
      confirmBody: restoreConfirmBody(
        restorable.length,
        restorable.length === 1
          ? readableValue(restorable[0].field, restorable[0].currentValue)
          : undefined,
      ),
      confirmLabel: t`Restore`,
      tone: "destructive",
    });
    if (!ok) return;
    void Promise.all(restorable.map((entry) => restoreShelfValue(entry.id)))
      .then(() => {
        notify(
          plural(
            restorable.length,
            "Earlier version restored.",
            "# earlier versions restored.",
          ),
        );
        clearSelection();
        load();
      })
      .catch((err: unknown) => {
        console.error(err);
        notify(t`Couldn't restore those.`, "error");
      });
  }, [clearSelection, load, notify, restorable]);

  /** The bulk delete: discard for stuck rows, forget for lost ones. */
  const discardSelected = useCallback(async () => {
    const uploadCount = selectedStuck.filter(
      (op) => op.entity === "media",
    ).length;
    const body = bulkDiscardBody({
      editCount: selectedStuck.length - uploadCount,
      uploadCount,
      lostCount: selectedLost.length,
    });
    const total = selectedStuck.length + selectedLost.length;
    const ok = await confirm({
      confirmTitle: plural(total, "Discard this?", "Discard # entries?"),
      confirmBody: body,
      confirmLabel: t`Discard`,
      tone: "destructive",
    });
    if (!ok) return;
    void Promise.all([
      ...selectedStuck.map((op) => discardParkedOp(op.seq)),
      ...selectedLost.map((entry) => dismissShelfEntry(entry.id)),
    ])
      .then(() => {
        clearSelection();
        notify(plural(total, "Discarded.", "# entries discarded."));
        load();
      })
      .catch((err: unknown) => console.error(err));
  }, [clearSelection, load, notify, selectedLost, selectedStuck]);

  /**
   * Send the fields the server did not object to, and drop the ones it did.
   * Confirms, because the dropped values are deleted — the sheet behind the
   * dialog is showing them, which is the whole reason this is safe to offer.
   */
  const confirmSendRest = useCallback(
    async (op: ParkedOp) => {
      setMenuIssue(null);
      const dropped = rejectedFields(op);
      const kept = salvageableFields(op);
      const ok = await confirm({
        confirmTitle: t`Send the rest?`,
        confirmBody: [
          kept.length === 1
            ? t`${listFields(kept)} is saved to your account.`
            : t`${listFields(kept)} are saved to your account.`,
          dropped.length === 1
            ? t`${listFields(dropped)} is deleted — it's what your account refused.`
            : t`${listFields(dropped)} are deleted — they're what your account refused.`,
        ].join(" "),
        confirmLabel: t`Send the rest`,
        tone: "destructive",
      });
      if (!ok) return;
      void retryWithoutFields(op.seq, dropped)
        .then(() => {
          notify(
            online
              ? t`Sending the rest of that change…`
              : t`Queued. It goes up when you have signal.`,
          );
          load();
        })
        .catch((err: unknown) => {
          console.error(err);
          notify(t`Couldn't do that. Try again in a moment.`, "error");
        });
    },
    [load, notify, online],
  );

  const confirmDiscard = useCallback(
    async (op: ParkedOp) => {
      setMenuIssue(null);
      const ok = await confirm({
        confirmTitle: t`Discard this change?`,
        confirmBody: discardExplanation(op),
        confirmLabel: t`Discard`,
        tone: "destructive",
      });
      if (!ok) return;
      void discardParkedOp(op.seq)
        .then(() => {
          notify(
            op.entity === "media"
              ? t`Upload deleted from this phone.`
              : t`Change discarded.`,
          );
          load();
        })
        .catch((err: unknown) => console.error(err));
    },
    [load, notify],
  );

  const keepMine = useCallback(
    async (entry: ShelfEntry) => {
      setMenuIssue(null);
      // Your text is already the account's, so there is nothing to send: the
      // only thing this deletes is the earlier text, and that can't come back.
      // With nothing replaced there is nothing to lose, so no dialog.
      if (hasEarlierVersion(entry)) {
        const ok = await confirm({
          confirmTitle: t`Keep my version?`,
          confirmBody: keepMineConfirmBody(
            readableValue(entry.field, entry.serverValue),
          ),
          confirmLabel: t`Keep mine`,
          tone: "destructive",
        });
        if (!ok) return;
      }
      void dismissShelfEntry(entry.id)
        .then(() => {
          notify(t`Kept your version.`);
          load();
        })
        .catch((err: unknown) => console.error(err));
    },
    [load, notify],
  );

  const confirmRestore = useCallback(
    async (entry: ShelfEntry) => {
      setMenuIssue(null);
      // The value about to be destroyed (the user's own) is quoted in the
      // dialog: this is the last moment it exists anywhere, and the sheet that
      // was showing it has closed behind the alert.
      const replacing = readableValue(entry.field, entry.currentValue);
      const ok = await confirm({
        confirmTitle: t`Restore the earlier version?`,
        confirmBody: restoreConfirmBody(1, replacing),
        confirmLabel: t`Restore`,
        tone: "destructive",
      });
      if (!ok) return;
      void restoreShelfValue(entry.id)
        .then(() => {
          notify(
            online
              ? t`Earlier version restored. It'll reach your other devices next sync.`
              : t`Earlier version restored on this phone. It syncs when you have signal.`,
          );
          load();
        })
        .catch((err: unknown) => {
          console.error(err);
          notify(t`Couldn't restore that version.`, "error");
        });
    },
    [load, notify, online],
  );

  const openTarget = useCallback(
    (op: ParkedOp) => {
      const target = opTarget(op);
      if (!target) return;
      setMenuIssue(null);
      if (target.kind === "place") {
        onOpenPlace(target.id);
        return;
      }
      void getMirrorTrip(target.id).then((trip) => {
        // The row can outlive the trip — the mirror is refetched under it — so
        // say so rather than pushing a screen with nothing in it.
        if (trip) onOpenTrip(trip);
        else notify(t`That trip isn't on this phone any more.`, "error");
      });
    },
    [notify, onOpenPlace, onOpenTrip],
  );

  // Stable identities so the memoised rows don't all re-render on an unrelated
  // state change (DESIGN.md).
  const openMenu = useCallback((item: Issue) => setMenuIssue(item), []);
  const renderItem = useCallback(
    ({ item }: { item: Issue }) => (
      <IssueRow
        item={item}
        now={loadedAt}
        onMenu={openMenu}
        onToggle={selectItem}
        selecting={selecting}
        selected={selectedKeys.includes(item.key)}
      />
    ),
    [loadedAt, openMenu, selectItem, selectedKeys, selecting],
  );

  const total = parked.length + shelf.length + (applyFailedAt ? 1 : 0);

  return (
    <View style={styles.root}>
      <Hero
        title={syncIssuesTitle(total)}
        onBack={onBack}
        backLabel={backLabel}
        value={plural(total, "# change", "# changes")}
      />

      {total > 0 ? (
        // ONE rail, always the same height: the hint when idle, the bar while
        // selecting. Rendering the bar only when it appears would make the
        // list jump under the finger that started the selection.
        <View style={styles.rail}>
          {selecting ? (
            <SelectionBar
              countLabel={selectionCountLabel({
                selected: selectedItems.length,
                retryCount: retryable.length,
                restoreCount: restorable.length,
              })}
              showSelectAll={selectedItems.length < selectableItems.length}
              extra={
                <>
                  {retryable.length > 0 ? (
                    <IconButton
                      icon="refresh"
                      accessibilityLabel={
                        online
                          ? t`Try ${retryable.length} selected changes again`
                          : t`Queue ${retryable.length} selected changes again`
                      }
                      color={theme.accent}
                      onPress={runRetry}
                    />
                  ) : null}
                  {restorable.length > 0 ? (
                    <IconButton
                      icon="undo"
                      accessibilityLabel={t`Restore ${restorable.length} earlier versions`}
                      color={theme.accent}
                      onPress={confirmBulkRestore}
                    />
                  ) : null}
                </>
              }
              onClear={clearSelection}
              onSelectAll={selectAll}
              onDelete={discardSelected}
            />
          ) : (
            <View style={styles.railHint}>
              <Text
                style={styles.railHintText}
                numberOfLines={2}
              >{t`Tap one to see what happened and what you can do.`}</Text>
            </View>
          )}
        </View>
      ) : null}

      {applyFailedAt ? (
        <View style={styles.rail}>
          <Row
            icon="warning"
            hue={theme.warning}
            title={t`This phone couldn't apply an update`}
            subtitle={t`Nothing new is arriving. Download a fresh copy to fix it.`}
            titleNumberOfLines={2}
            onPress={confirmResync}
            right={<StatusPill label={t`Stuck`} tone="warning" />}
          />
        </View>
      ) : null}

      <FlatList
        keyboardShouldPersistTaps="handled"
        style={styles.list}
        contentContainerStyle={styles.listContent}
        data={items}
        keyExtractor={issueKey}
        renderItem={renderItem}
        ListEmptyComponent={<EmptyPanel />}
      />

      {/* Per-entry actions, titled with the entry (DESIGN.md). */}
      <BottomSheet
        visible={menuIssue !== null}
        onClose={() => setMenuIssue(null)}
        title={menuIssue ? issueTitle(menuIssue) : ""}
      >
        {menuIssue?.kind === "stuck" ? (
          <StuckMenu
            op={menuIssue.op}
            online={online}
            onOpen={openTarget}
            onRetry={(op) =>
              act(
                retryParkedOp(op.seq),
                online
                  ? t`Sending it again…`
                  : t`Queued. It goes up when you have signal.`,
              )
            }
            onRecreate={(op) =>
              act(
                recreateFromDeadRemote(op.seq),
                op.entity === "place"
                  ? t`Place recreated with your change.`
                  : t`Place recreated with your change.`,
              )
            }
            onSendRest={confirmSendRest}
            onDiscard={confirmDiscard}
          />
        ) : null}
        {menuIssue?.kind === "lost" ? (
          <LostMenu
            entry={menuIssue.entry}
            onRestore={confirmRestore}
            onKeepBoth={(entry) =>
              act(
                keepBothShelfValue(entry.id),
                t`Both kept — the earlier text is above yours.`,
              )
            }
            onKeepMine={keepMine}
          />
        ) : null}
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

function StuckMenu({
  op,
  online,
  onOpen,
  onRetry,
  onRecreate,
  onSendRest,
  onDiscard,
}: {
  op: ParkedOp;
  online: boolean;
  onOpen: (op: ParkedOp) => void;
  onRetry: (op: ParkedOp) => void;
  onRecreate: (op: ParkedOp) => void;
  onSendRest: (op: ParkedOp) => void;
  onDiscard: (op: ParkedOp) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const advice = opAdvice(op);
  const changes = opChanges(op);
  const target = opTarget(op);
  const salvageable = salvageableFields(op);
  return (
    <View style={styles.menuBody}>
      {/* What the change actually WAS. Without it every sentence on this screen
          is about an edit the user is being asked to judge unseen. */}
      {changes.length > 0 ? (
        <View style={styles.valueBlock}>
          <Text style={styles.menuLabel}>{t`What you changed`}</Text>
          {changes.map((change) => (
            <Text
              key={change.label}
              style={[
                styles.menuValue,
                change.rejected && styles.menuValueRejected,
              ]}
              selectable
            >
              {change.label}: {change.value}
            </Text>
          ))}
        </View>
      ) : null}
      <Text style={styles.menuCause}>{advice.line}</Text>
      {advice.hint ? <Text style={styles.menuCause}>{advice.hint}</Text> : null}
      {/* Offered only when it will really recreate — `recreateFromDeadRemote`
          quietly discards anything it can't rebuild, and a button that says
          "recreated" while deleting the change is the worst row on the page. */}
      {canRecreate(op) ? (
        <Row
          icon="retry"
          title={t`Recreate place`}
          subtitle={t`Makes a new place from this phone's copy, with your change.`}
          onPress={() => onRecreate(op)}
        />
      ) : null}
      {/* The good half of a rejected edit. Only when we can NAME the bad field
          (`rejectedFields` runs the shared range rules rather than reading the
          server's English), so this never re-sends something that parks again. */}
      {salvageable.length > 0 ? (
        <Row
          icon="send"
          title={
            salvageable.length === 1
              ? t`Send the other change`
              : t`Send the other changes`
          }
          subtitle={t`Saves ${listFields(salvageable)}, and drops ${listFields(rejectedFields(op))}.`}
          onPress={() => onSendRest(op)}
        />
      ) : null}
      {/* The action instead of the instruction: a permanent rejection names a
          field, and this is the screen the user has to fix it on. */}
      {target && !advice.canRetry && op.state !== "deadRemote" ? (
        <Row
          icon="openExternal"
          title={
            target.kind === "place"
              ? t`Open the place and fix it`
              : t`Open the trip and fix it`
          }
          subtitle={t`Change it there, and it'll save.`}
          onPress={() => onOpen(op)}
        />
      ) : null}
      {/* Absent, not dimmed, when a retry could only fail the same way. */}
      {advice.canRetry ? (
        <Row
          icon="refresh"
          title={online ? t`Try again` : t`Queue it again`}
          subtitle={online ? undefined : t`It goes up when you have signal.`}
          onPress={() => onRetry(op)}
        />
      ) : null}
      <Row
        icon="delete"
        hue={theme.warning}
        title={t`Discard this change`}
        onPress={() => onDiscard(op)}
      />
    </View>
  );
}

function LostMenu({
  entry,
  onRestore,
  onKeepBoth,
  onKeepMine,
}: {
  entry: ShelfEntry;
  onRestore: (entry: ShelfEntry) => void;
  onKeepBoth: (entry: ShelfEntry) => void;
  onKeepMine: (entry: ShelfEntry) => void;
}) {
  const styles = useStyles();

  // The earlier text is absent when the account had nothing there — a block
  // reading "(empty)" would be three lines of chrome around nothing.
  const hasEarlier = hasEarlierVersion(entry);
  return (
    <View style={styles.menuBody}>
      <Text style={styles.menuCause}>{shelfExplanation(entry)}</Text>
      {/* Labelled by which value is LIVE: yours is saved, the other is the only
          copy left. Selectable rather than a Copy button: RN's own text
          selection is the platform's copy affordance and costs no dependency. */}
      <View style={styles.valueBlock}>
        <Text style={styles.menuLabel}>
          {entry.changedSince ? t`Saved now` : t`Yours (saved)`}
        </Text>
        <Text style={styles.menuValue} selectable>
          {readableValue(entry.field, entry.currentValue)}
        </Text>
      </View>
      {hasEarlier ? (
        <View style={styles.valueBlock}>
          <Text style={styles.menuLabel}>{t`Replaced`}</Text>
          <Text style={styles.menuValue} selectable>
            {readableValue(entry.field, entry.serverValue)}
          </Text>
        </View>
      ) : null}
      <Text style={styles.menuCause}>
        {hasEarlier
          ? t`Press and hold either value to copy it.`
          : t`Press and hold the value to copy it.`}
      </Text>
      {/* Keep both first: it is the only way out of this sheet that destroys
          nothing. */}
      {entry.canKeepBoth ? (
        <Row
          icon="merge"
          title={t`Keep both`}
          subtitle={t`Puts the earlier text above yours.`}
          onPress={() => onKeepBoth(entry)}
        />
      ) : null}
      <Row
        icon="done"
        title={t`Keep my version`}
        subtitle={
          hasEarlier ? t`Already saved. Deletes the earlier text.` : undefined
        }
        onPress={() => onKeepMine(entry)}
      />
      {entry.restoreBlock === null ? (
        <Row
          icon="undo"
          title={t`Restore the earlier version`}
          subtitle={restoreSubtitle()}
          onPress={() => onRestore(entry)}
        />
      ) : hasEarlier ? (
        <Text style={styles.menuCause}>{restoreBlockReason(entry)}</Text>
      ) : null}
    </View>
  );
}

/** "notes and longest abseil" — field labels for a sentence. */
function listFields(fields: string[]): string {
  const labels = fields.map(fieldLabel);
  if (labels.length === 0) return t`nothing`;
  if (labels.length === 1) return labels[0];
  return t`${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

function issueTitle(issue: Issue): string {
  if (issue.kind === "stuck") return opTitle(issue.op);
  return shelfTitle(issue.entry);
}

// Memoised, with callbacks that take the item rather than closing over it —
// DESIGN.md.
const IssueRow = memo(function IssueRow({
  item,
  now,
  onMenu,
  onToggle,
  selecting,
  selected,
}: {
  item: Issue;
  now: number;
  onMenu: (item: Issue) => void;
  onToggle: (item: Issue) => void;
  selecting: boolean;
  selected: boolean;
}) {
  const theme = useTheme();

  const openOrToggle = () => (selecting ? onToggle(item) : onMenu(item));
  // The ⋯ and the checkbox share one 40pt box, so entering the mode cannot
  // resize a row and shift the list under the finger that started it (DESIGN.md).
  const trailing = selecting ? (
    <SelectionMark selected={selected} />
  ) : (
    <IconButton
      icon="overflow"
      accessibilityLabel={t`What can I do about this?`}
      onPress={() => onMenu(item)}
    />
  );
  if (item.kind === "stuck") {
    const advice = opAdvice(item.op);
    return (
      <Row
        icon="warning"
        hue={theme.warning}
        title={opTitle(item.op)}
        subtitle={`${advice.line} · ${relativeTime(item.op.createdAt, now)}`}
        titleNumberOfLines={2}
        selected={selected}
        onPress={openOrToggle}
        onLongPress={() => onToggle(item)}
        right={trailing}
      />
    );
  }
  return (
    <Row
      icon="warning"
      hue={theme.warning}
      title={shelfTitle(item.entry)}
      subtitle={shelfSubtitle(item.entry, now)}
      titleNumberOfLines={2}
      selected={selected}
      onPress={openOrToggle}
      onLongPress={() => onToggle(item)}
      right={trailing}
    />
  );
});

function EmptyPanel() {
  return (
    <EmptyState
      title={t`Nothing to sort out`}
      hint={t`Every change you've made has reached your account.`}
    />
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  rail: {
    paddingHorizontal: spacing(2),
    paddingTop: spacing(1.5),
    paddingBottom: spacing(1.5),
  },
  // Matches the SelectionBar it swaps with, so the list below cannot move.
  railHint: { height: CHIP_RAIL_HEIGHT, justifyContent: "center" },
  railHintText: {
    ...muted(theme, textRole.detail),
  },
  list: { flex: 1 },
  listContent: {
    paddingHorizontal: spacing(2),
    gap: spacing(1),
    paddingBottom: spacing(4),
  },
  menuBody: { gap: spacing(1) },
  menuCause: { ...muted(theme, textRole.detail) },
  valueBlock: { gap: spacing(0.25) },
  menuLabel: { ...muted(theme, textRole.meta) },
  menuValue: { ...textRole.body, color: theme.text },
  // The line the rejection is about, so two changes over one complaint stop
  // being a guessing game.
  menuValueRejected: { ...textRole.rowTitle },
}));
