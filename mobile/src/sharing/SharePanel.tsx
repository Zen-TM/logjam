// THE sharing panel. One component, both verbs, every kind of item.
//
// Places, waypoints, routes, LiDAR topos, imports and recorded
// tracks all render this — from Saved's item sheet, the route sheet, the track
// sheet, the map's waypoint sheet and the place detail screen. The only
// per-kind parts are the API calls behind `target` and the sentence describing
// what the recipient gets; the layout, the search, the recipient list, the
// empty states and the offline door live here once.
//
// TWO VERBS, ONE PANEL, AND THE WORDING IS THE DIFFERENCE:
//
//   Share ("share"/"place" targets) — a LIVE, revocable view of a row the
//     sender still owns. Tapping a friend acts IMMEDIATELY, because the action
//     can be taken back; there is no confirm step and no footer button.
//   Send a copy ("copy" target) — a FILE handed over. Tapping a friend ticks a
//     box and NOTHING happens until the footer button fires, because the send
//     cannot be undone and a mis-tap must not be the whole action.
//
// A user who believes a sent file can be taken back has been misled by this
// screen, so the two never borrow each other's words: the promise banner at the
// top states which one this is, in that verb's own terms, before the list.
//
// It is a HOOK returning `{ title, body, footer }` rather than a plain
// component because a sheet's primary action belongs in `BottomSheet`'s pinned
// `footer` (DESIGN.md) — a Send button that scrolls away behind a long
// friend list leaves the drag handle as the only exit, and the handle means
// discard. Callers spread the three pieces onto the sheet they already own;
// nothing opens a second sheet.
//
// PRIVACY: usernames only, never email — the friends endpoints are
// username-only server-side and this must not become the surface that wants
// more. Error copy is OURS, never the server's message.
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  contractSectionKeys,
  friendMatches,
  messageFromError,
  noFriendsMatch,
  noFriendsMessage,
  plural,
  SEND_COPY,
  sendCopyLabel,
  SHARE_SHEET,
  selectionPromiseKind,
  sharePromise,
  type SectionKeysOn,
  type SharableEntityType,
  type SharePromiseKind,
  t,
  bulkShareButtonLabel,
  bulkShareConfirm,
  bulkShareTitle,
  bulkShareTriageLine,
  type BulkShareOutcome,
  type BulkSharePlan,
  type BulkShareProgress,
} from "@logjam/shared";

import { useAccountState } from "../auth/AccountStateContext";
import {
  capabilityStatus,
  shareCapabilityStatus,
  statusRowProps,
  unavailableReasonText,
} from "../auth/capabilities";
import { getMirrorPlace } from "../sync/mirrorStore";
import { usePendingCreateIds } from "../sync/useSyncQueries";
import {
  getFriends,
  getPlaceShares,
  sharePlace,
  unsharePlace,
  type Friend,
} from "../api/friends";
import { getShares, shareItem, unshareItem } from "../api/shares";
import { sendFileCopy } from "../api/fileSends";
import type { AssetActions } from "../saved/assetActions";
import {
  Avatar,
  Button,
  confirm,
  ErrorBanner,
  SectionHeader,
  Row,
  Icon,
} from "../ui";
import {
  radius,
  spacing,
  withAlpha,
  makeStyles,
  useTheme,
  controlSize,
  muted,
  wash,
} from "../theme";
import { friendListLoadKey } from "./friendListLoad";

import { runBulkShare, type BulkShareCandidate } from "./runBulkShare";
import {
  RecipientRows,
  SharingError,
  shareRowSubtitle,
  useSharing,
  type SharingCalls,
} from "./useSharing";

/** The picker's one-line empty state: the title and the way out. */
const noFriendsText = (purpose: "share" | "copy") => {
  const { title, body } = noFriendsMessage(purpose);
  return `${title}. ${body}`;
};

/**
 * What this panel is acting on. The three cases are the three API shapes:
 * places keep their own endpoints (the hybrid share model lives behind them),
 * every other shareable row uses `/shares`, and a file has no server row to
 * grant access to at all — it can only be copied.
 */
export type SharePanelTarget =
  | {
      kind: "entity";
      entityType: SharableEntityType;
      entityId: string;
      /** What to promise, when the entity type alone can't say (a LiDAR job). */
      promise?: SharePromiseKind;
    }
  | { kind: "place"; placeId: string }
  | { kind: "copy"; sendCopy: NonNullable<AssetActions["sendCopy"]> }
  /**
   * A whole multi-selection, which may need BOTH verbs at once — some rows can
   * only be shared, some can only be copied, and the user picked them in one
   * gesture. It behaves like `copy`: ticks, then a footer button, then a
   * confirm — because half of what it does cannot be taken back, and the rule
   * is that the irrevocable half sets the interaction for the whole thing.
   */
  | { kind: "bulk"; plan: BulkSharePlan<BulkShareCandidate> };

/**
 * Row props for a Share / Send a copy verb: `disabled` plus the REASON as a
 * subtitle when the verb cannot run right now.
 *
 * Both verbs need the network — a grant is not an outbox operation and a send
 * is an upload — so offline the row is dimmed and says "Needs a connection"
 * rather than disappearing or opening a panel that can only apologise
 * (DESIGN.md). Sharing is also the FIRST thing on most saved items that
 * needs a connection at all, which is why the row has to say so itself.
 *
 * One helper rather than six call sites reaching for `capabilityRowProps`,
 * because six sites is six chances to pick a different capability or forget the
 * guest case (`needs-account` beats `needs-connection`).
 *
 * `shareEntityId` is the SERVER ROW the live Share verb would grant access to.
 * A row still sitting in the outbox has none, so the verb is dimmed with
 * "Needs to sync first" — same rule, third reason. Pass NOTHING on a "Send a
 * copy" row: a copy ships a local file and works the moment the thing exists on
 * the phone, so gating it on the upload would withhold a verb that works.
 */
export function useShareRowProps(
  online: boolean,
  shareEntityId?: string | null,
): {
  disabled: boolean;
  subtitle?: string;
} {
  const { accountState } = useAccountState();
  const pendingCreates = usePendingCreateIds();
  const onServer = shareEntityId == null || !pendingCreates.has(shareEntityId);
  return statusRowProps(shareCapabilityStatus(accountState, online, onServer));
}

export function useSharePanel({
  target,
  itemLabel,
  online,
  enabled = true,
  active = true,
  onSent,
  onBulkDone,
}: {
  /** Null while the caller has nothing selected — body and footer are null. */
  target: SharePanelTarget | null;
  /** The item's own name, for the title and the confirm copy. */
  itemLabel: string;
  online: boolean;
  /** Gates the recipient load: false while the item is not on screen at all. */
  enabled?: boolean;
  /** True while the PANEL is what the sheet is showing — gates the friend load. */
  active?: boolean;
  /** A copy left the device. The caller closes the sheet and says so. */
  onSent?: (recipientCount: number) => void;
  /**
   * A bulk share finished — wholly, partly, or not at all. The caller closes
   * the sheet, clears the selection and reports; `bulkShareOutcomeMessage`
   * writes the sentence so every surface says the same thing about a run where
   * six of eight files went.
   */
  onBulkDone?: (outcome: BulkShareOutcome) => void;
}): {
  title: string;
  body: React.ReactNode;
  footer: React.ReactNode | null;
  sharing: ReturnType<typeof useSharing>;
} {
  const styles = useStyles();

  const isCopy = target?.kind === "copy";
  const bulkPlan = target?.kind === "bulk" ? target.plan : null;

  // WHAT the target is, as primitives. Every caller builds `target` as an
  // object literal in its render, so its identity changes on every pass —
  // depending on the object itself would make the reset effect below fire on
  // each render and clear the user's ticks as fast as they are made. Deps are
  // keyed on these primitives instead.
  const placeId = target?.kind === "place" ? target.placeId : null;
  const entityType = target?.kind === "entity" ? target.entityType : null;
  const entityId = target?.kind === "entity" ? target.entityId : null;
  const targetKey =
    target?.kind === "copy"
      ? `copy:${target.sendCopy.sourceKind}:${target.sendCopy.filename}`
      : target?.kind === "bulk"
        ? // The SELECTION is the identity, so changing what is picked clears
          // the ticks exactly as switching items does. Derived from content
          // rather than from the plan object, which the caller rebuilds on
          // every render — the trap the note above is about.
          `bulk:${[
            ...target.plan.shares.map(
              (item) => `${item.entityType}:${item.entityId}`,
            ),
            ...target.plan.copies.map((candidate) => candidate.key),
          ].join(",")}`
        : (placeId ?? (entityId ? `${entityType}:${entityId}` : null));

  // The API calls are the only per-kind part. A copy target has none, and its
  // sharing state is never read — `enabled` below keeps it from ever loading.
  const calls = useMemo((): SharingCalls => {
    if (placeId) {
      return {
        load: () => getPlaceShares(placeId),
        grant: (userId) => sharePlace(placeId, userId),
        revoke: (userId) => unsharePlace(placeId, userId),
      };
    }
    if (entityType && entityId) {
      return {
        load: () => getShares(entityType, entityId),
        grant: (userId) => shareItem(entityType, entityId, userId),
        revoke: (userId) => unshareItem(entityType, entityId, userId),
      };
    }
    return NO_CALLS;
  }, [placeId, entityId, entityType]);

  // Does the account hold this row yet? A route drawn in the field, a waypoint
  // dropped on the trail or a place added offline has a `create` op still in
  // the outbox, so `/shares/<kind>/<id>` 404s — the panel's door closes with
  // the reason, AND `useSharing` never fires the doomed lookup. A kind the phone
  // cannot create (a LiDAR topo) is never in this set.
  const pendingCreates = usePendingCreateIds();
  const shareRowId = placeId ?? entityId;
  const onServer = shareRowId == null || !pendingCreates.has(shareRowId);

  const sharing = useSharing({
    calls,
    online,
    onServer,
    stillHeld: async () =>
      placeId ? (await getMirrorPlace(placeId)) !== null : true,
    // Neither a copy nor a bulk has ONE item whose recipients could be listed,
    // so neither ever loads share state.
    enabled: enabled && target != null && !isCopy && bulkPlan === null,
    itemLabel,
    revokeBody: (): string =>
      placeId
        ? t`They'll lose access to ${itemLabel} and its photos.`
        : t`They'll no longer see ${itemLabel}.`,
  });

  const friends = useFriendList({ active: active && target != null, online });
  const [query, setQuery] = useState("");
  const [selected, setSelected] =
    useState<ReadonlySet<string>>(EMPTY_SELECTION);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  // A different item is a different pick. Without this, backing out of one
  // send and opening another arrives with the first one's ticks in place.
  const [pickedFor, setPickedFor] = useState(targetKey);
  if (targetKey !== pickedFor) {
    setPickedFor(targetKey);
    setSelected(EMPTY_SELECTION);
    setSendError(null);
    setQuery("");
  }

  const sendCopy = target?.kind === "copy" ? target.sendCopy : null;
  const send = useCallback(async () => {
    if (!sendCopy) return;
    setSending(true);
    setSendError(null);
    let cleanup: (() => Promise<void>) | undefined;
    try {
      const file = await sendCopy.resolveFile();
      cleanup = file.cleanup;
      await sendFileCopy({
        fileUri: file.uri,
        filename: sendCopy.filename,
        sourceKind: sendCopy.sourceKind,
        recipientIds: [...selected],
      });
      onSent?.(selected.size);
    } catch (err) {
      console.error(err);
      setSendError(messageFromError(err, t`Couldn't send that file.`));
    } finally {
      // The track scratch file goes whether the send worked or not; an
      // import's stored original has no cleanup and is never touched.
      await cleanup?.().catch(() => {});
      setSending(false);
    }
  }, [onSent, selected, sendCopy]);

  // Where the run has got to, so a multi-minute upload queue is not a spinner
  // with nothing behind it. Null while nothing is running.
  const [bulkProgress, setBulkProgress] = useState<BulkShareProgress | null>(
    null,
  );
  const runBulk = useCallback(async () => {
    if (!bulkPlan) return;
    setSending(true);
    setSendError(null);
    try {
      const outcome = await runBulkShare({
        plan: bulkPlan,
        recipientIds: [...selected],
        onProgress: setBulkProgress,
      });
      onBulkDone?.(outcome);
    } catch (err) {
      // `runBulkShare` reports per-leg rather than throwing, so reaching here
      // means something outside both legs broke. Say so plainly rather than
      // leaving the sheet looking busy forever.
      console.error(err);
      setSendError(messageFromError(err, t`Couldn't share those items.`));
    } finally {
      setBulkProgress(null);
      setSending(false);
    }
  }, [bulkPlan, onBulkDone, selected]);

  /**
   * The confirm, and the only place a user is told that part of what they
   * picked is going out for keeps. Destructive-styled because half of it is.
   */
  const confirmBulk = useCallback(async () => {
    if (!bulkPlan) return;
    const ask = bulkShareConfirm(bulkPlan, selected.size);
    if (!ask) return;
    const ok = await confirm({
      confirmTitle: ask.title,
      confirmBody: ask.body,
      confirmLabel: ask.confirmLabel,
      tone: bulkPlan.copies.length > 0 ? "destructive" : "filled",
    });
    if (ok) void runBulk();
  }, [bulkPlan, runBulk, selected.size]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  if (target == null) {
    return { title: itemLabel, body: null, footer: null, sharing };
  }

  const search = (
    <SearchField value={query} onChangeText={setQuery} disabled={sending} />
  );

  if (target.kind === "bulk") {
    const plan = target.plan;
    const title = bulkShareTitle(plan);
    if (friends.status.status === "unavailable") {
      return {
        title,
        body: (
          <ClosedDoor text={unavailableReasonText(friends.status.reason)} />
        ),
        footer: null,
        sharing,
      };
    }
    const shown = (friends.list ?? []).filter((friend) =>
      friendMatches(friend.username, query),
    );
    const triage = bulkShareTriageLine(plan);
    return {
      title,
      sharing,
      body: (
        <View style={styles.body}>
          {friends.error ? (
            <ErrorBanner message={friends.error} onRetry={friends.retry} />
          ) : null}
          {/* WHAT IS BEING SKIPPED, BEFORE THE BUTTON. Which rows a bulk share
              cannot act on is entirely predictable from what is on screen, and
              a predictable exclusion reported afterwards as a failure reads as
              the feature being broken. */}
          {triage ? <Text style={styles.muted}>{triage}</Text> : null}
          {/* BOTH promises when the selection needs both verbs, each in its own
              words and its own hue. Averaging them into one sentence is the
              single thing this whole feature could get wrong: a user who
              believes every one of the 23 can be taken back was misled here. */}
          {plan.shares.length > 0 ? (
            // The PLURAL promise: "view and export it" is right above one item
            // and wrong above twenty.
            <PromiseBanner
              tone="share"
              text={sharePromise(selectionPromiseKind(plan.shares))}
            />
          ) : null}
          {plan.copies.length > 0 ? (
            <PromiseBanner
              tone="copy"
              text={plural(
                plan.copies.length,
                "One item can only be sent as a copy — those become theirs to keep, and you can't take them back.",
                "# of these can only be sent as a copy — those become theirs to keep, and you can't take them back.",
              )}
            />
          ) : null}
          {search}
          <FriendRows
            friends={friends.list}
            shown={shown}
            query={query}
            mode="select"
            selectedIds={selected}
            disabled={sending}
            onPress={(friend) => toggle(friend.id)}
            emptyText={noFriendsText("share")}
          />
        </View>
      ),
      footer: (
        // The send failure reports directly above the button it failed under
        // (shared/DESIGN.md §11) — the form is still open, so this is not a toast.
        <View style={styles.footerStack}>
          {sendError ? <ErrorBanner message={sendError} /> : null}
          {/* No `loading`: `Button` replaces the label with a spinner, and the
              label is where the upload queue reports itself ("Sending 3 of 8 —
              Ranon.gpx"). A bulk send is minutes on trail signal, and a silent
              spinner for that long is indistinguishable from a hang. `disabled`
              still dims it and refuses taps. */}
          <Button
            label={bulkShareButtonLabel(plan, selected.size, bulkProgress)}
            icon="shareFriend"
            onPress={confirmBulk}
            disabled={
              selected.size === 0 || sending || plan.actionableCount === 0
            }
            disabledReason={
              sending
                ? t`Sending…`
                : selected.size === 0
                  ? t`Pick at least one friend`
                  : t`None of these can be shared`
            }
          />
        </View>
      ),
    };
  }

  if (target.kind === "copy") {
    // The closed door names itself rather than the panel vanishing
    // (DESIGN.md) — a feature that comes and goes is worse than one that
    // says why. Sharing's capability covers this: a guest has no friends and
    // no endpoint that would answer, and offline it cannot work at all.
    if (friends.status.status === "unavailable") {
      return {
        title: t`Send a copy of ${itemLabel}`,
        body: (
          <ClosedDoor text={unavailableReasonText(friends.status.reason)} />
        ),
        footer: null,
        sharing,
      };
    }
    const shown = (friends.list ?? []).filter((friend) =>
      friendMatches(friend.username, query),
    );
    // Exhaustive by type: a section the contract names and this panel does not
    // draw, or the reverse, fails `tsc` (`SEND_COPY`, shared/src/contracts).
    const sections: Record<
      SectionKeysOn<typeof SEND_COPY, "gps">,
      () => ReactNode
    > = {
      promise: () => (
        // The promise, stated plainly and in the warning hue, because it
        // cannot be undone: this is where a user learns Send is not Share.
        <PromiseBanner tone="copy" text={SEND_COPY.copy.promise} />
      ),
      search: () => search,
      friends: () => (
        <FriendRows
          friends={friends.list}
          shown={shown}
          query={query}
          mode="select"
          selectedIds={selected}
          disabled={sending}
          onPress={(friend) => toggle(friend.id)}
          emptyText={noFriendsText("copy")}
        />
      ),
    };
    return {
      title: t`Send a copy of ${itemLabel}`,
      sharing,
      body: (
        <View style={styles.body}>
          {friends.error ? (
            <ErrorBanner message={friends.error} onRetry={friends.retry} />
          ) : null}
          {contractSectionKeys(SEND_COPY, "gps").map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
        </View>
      ),
      footer: (
        // Same reasoning as the bulk footer above: a send that fails while
        // this sheet is still open reports here, not as a toast.
        <View style={styles.footerStack}>
          {sendError ? <ErrorBanner message={sendError} /> : null}
          <Button
            label={sendCopyLabel(selected.size)}
            icon="send"
            onPress={() => void send()}
            disabled={selected.size === 0 || sending}
            disabledReason={sending ? t`Sending…` : t`Pick at least one friend`}
            loading={sending}
          />
        </View>
      ),
    };
  }

  if (!sharing.canShare) {
    return {
      title: t`Share ${itemLabel}`,
      body: (
        <ClosedDoor
          text={shareRowSubtitle(sharing) ?? t`Sharing isn't available.`}
        />
      ),
      footer: null,
      sharing,
    };
  }

  const recipients = (sharing.recipients ?? []).filter((recipient) =>
    friendMatches(recipient.sharedWith.username, query),
  );
  // `shareable`, not every friend: someone who already has it belongs in the
  // list above with a revoke button, not in the one that grants.
  const shareable = (friends.list ?? []).filter(
    (friend) => !sharing.sharedIds.has(friend.id),
  );
  const shown = shareable.filter((friend) =>
    friendMatches(friend.username, query),
  );

  // Exhaustive by type: a section the contract names and this panel does not
  // draw, or the reverse, fails `tsc` (`SHARE_SHEET`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof SHARE_SHEET, "gps">,
    () => ReactNode
  > = {
    promise: () => (
      <PromiseBanner
        tone="share"
        text={sharePromise(
          placeId
            ? "place"
            : ((target?.kind === "entity" ? target.promise : undefined) ??
                entityType ??
                "route"),
        )}
      />
    ),
    search: () => search,
    sharedWith: () =>
      recipients.length > 0 ? (
        <>
          <SectionHeader
            title={SHARE_SHEET.copy.sharedWith}
            count={recipients.length}
          />
          <RecipientRows sharing={sharing} recipients={recipients} />
        </>
      ) : null,
    candidates: () => (
      <>
        <SectionHeader title={SHARE_SHEET.copy.shareWith} />
        <FriendRows
          friends={friends.list && shareable}
          shown={shown}
          query={query}
          mode="grant"
          busyId={sharing.busyId}
          onPress={(friend) => {
            void sharing.grant(friend);
          }}
          emptyText={
            (friends.list?.length ?? 0) === 0
              ? noFriendsText("share")
              : SHARE_SHEET.copy.allHaveAccess
          }
        />
      </>
    ),
  };

  return {
    title: t`Share ${itemLabel}`,
    sharing,
    footer: null,
    body: (
      <View style={styles.body}>
        <SharingError sharing={sharing} />
        {friends.error ? (
          <ErrorBanner message={friends.error} onRetry={friends.retry} />
        ) : null}
        {contractSectionKeys(SHARE_SHEET, "gps").map((key) => (
          <Fragment key={key}>{sections[key]()}</Fragment>
        ))}
      </View>
    ),
  };
}

/** A share target that is never called — a copy target has no share state. */
const NO_CALLS: SharingCalls = {
  load: () => Promise.reject(new Error("no share target")),
  grant: () => Promise.reject(new Error("no share target")),
  revoke: () => Promise.reject(new Error("no share target")),
};

const EMPTY_SELECTION: ReadonlySet<string> = new Set<string>();

/**
 * The friend list, loaded once the panel is on screen and not before — a
 * sheet that is closed (or a guest, who has no friends and no endpoint that
 * would answer) issues no request.
 */
function useFriendList({
  active,
  online,
}: {
  active: boolean;
  online: boolean;
}) {
  const [list, setList] = useState<Friend[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed load leaves `list` null and changes none of the other deps, so
  // without this the effect never runs again: the panel would stay stuck on
  // "Couldn't load friends." until the whole sheet was closed and reopened.
  // Bumping the attempt is the retry.
  const [attempt, setAttempt] = useState(0);
  const { accountState } = useAccountState();
  const status = capabilityStatus("sharing", accountState, online);
  const available = status.status === "available";
  // Which load — if any — should be running right now. Pure and exhaustively
  // tested in ./friendListLoad.test.ts, because a hook is a place nothing can run:
  // a failed load changes none of the effect's inputs, so the key is what the
  // retry moves.
  const loadKey = friendListLoadKey({
    active,
    available,
    loaded: list !== null,
    attempt,
  });

  useEffect(() => {
    if (loadKey === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const friends = await getFriends();
        if (!cancelled) setList(friends);
      } catch (err) {
        console.error(err);
        if (!cancelled)
          setError(messageFromError(err, t`Couldn't load friends.`));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadKey]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { list, error, status, retry };
}

function FriendRows({
  friends,
  shown,
  query,
  mode,
  selectedIds,
  busyId,
  disabled = false,
  onPress,
  emptyText,
}: {
  /** null = still loading. */
  friends: Friend[] | null;
  /** Those matching the current query. */
  shown: Friend[];
  query: string;
  mode: "grant" | "select";
  selectedIds?: ReadonlySet<string>;
  busyId?: string | null;
  disabled?: boolean;
  onPress: (friend: Friend) => void;
  /** What to say when there is nobody to offer. Per-surface wording. */
  emptyText: string;
}) {
  const theme = useTheme();
  const styles = useStyles();

  if (friends === null) {
    return <ActivityIndicator color={theme.accent} style={styles.spinner} />;
  }
  if (friends.length === 0) {
    return <Text style={styles.muted}>{emptyText}</Text>;
  }
  if (shown.length === 0) {
    // Distinct from `emptyText`: "nobody matches what you typed" is a dead end
    // you can back out of, "you have no friends" is not.
    return <Text style={styles.muted}>{noFriendsMatch(query)}</Text>;
  }
  return (
    <>
      {shown.map((friend) => {
        const selected = selectedIds?.has(friend.id) ?? false;
        const busy = busyId === friend.id;
        return (
          <Row
            key={friend.id}
            leading={<Avatar username={friend.username} selected={selected} />}
            title={friend.username}
            selected={selected}
            accessibilityLabel={
              mode === "select"
                ? selected
                  ? t`${friend.username}, selected`
                  : friend.username
                : t`Share with ${friend.username}`
            }
            onPress={
              disabled || busy || (mode === "grant" && busyId != null)
                ? undefined
                : () => onPress(friend)
            }
            right={
              busy ? (
                <ActivityIndicator color={theme.accent} />
              ) : (
                // In select mode the tick IS the state of the row; in grant
                // mode a tap is the whole interaction, and a checkbox there
                // would imply a pending one.
                <Icon
                  idea={
                    mode === "select"
                      ? selected
                        ? "success"
                        : "unselected"
                      : "add"
                  }
                  size={20}
                  color={selected ? theme.accent : theme.textMuted}
                />
              )
            }
          />
        );
      })}
    </>
  );
}

/**
 * What happens when you pick someone, before you pick them. Accent for a grant
 * you can undo, warning for a copy you cannot — the colour carries the
 * difference for anyone who reads the panel rather than the sentence.
 */
function PromiseBanner({
  tone,
  text,
}: {
  tone: "share" | "copy";
  text: string;
}) {
  const theme = useTheme();
  const styles = useStyles();

  const hue = tone === "copy" ? theme.warning : theme.accent;
  return (
    <View
      style={[
        styles.promise,
        {
          backgroundColor: withAlpha(hue, wash.selected),
          borderColor: hue,
        },
      ]}
    >
      <Icon
        idea={tone === "copy" ? "warning" : "show"}
        size={18}
        color={hue}
        style={styles.promiseIcon}
      />
      <Text style={styles.promiseText}>{text}</Text>
    </View>
  );
}

/** The reason, in place of the panel. DESIGN.md — never a blank space. */
function ClosedDoor({ text }: { text: string }) {
  const styles = useStyles();

  return <Text style={styles.muted}>{text}</Text>;
}

function SearchField({
  value,
  onChangeText,
  disabled,
}: {
  value: string;
  onChangeText: (next: string) => void;
  disabled: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles();

  return (
    <View style={styles.search}>
      <Icon idea="search" size={18} color={theme.textMuted} />
      <TextInput
        style={styles.searchInput}
        value={value}
        onChangeText={onChangeText}
        editable={!disabled}
        placeholder={t`Search friends`}
        placeholderTextColor={theme.textMuted}
        accessibilityLabel={t`Search friends`}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Clear search`}
          onPress={() => onChangeText("")}
        >
          <Icon idea="close" size={18} color={theme.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  footerStack: { gap: spacing(1.5) },
  muted: { ...muted(theme, textRole.detail) },
  spinner: { alignSelf: "flex-start" },
  promise: {
    flexDirection: "row",
    gap: spacing(1),
    alignItems: "flex-start",
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing(1.5),
  },
  promiseIcon: { marginTop: spacing(0.25) },
  promiseText: {
    flex: 1,
    ...textRole.detail,
    color: theme.text,
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing(1),
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: radius.pill,
    paddingHorizontal: spacing(1.5),
    minHeight: controlSize.lg,
  },
  searchInput: {
    ...textRole.body,
    flex: 1,
    color: theme.text,
    paddingVertical: spacing(1),
  },
}));
