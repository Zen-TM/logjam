// Friends — "who can I share a place with, and who is waiting on me?"
//
// LAYOUT (shared/DESIGN.md §2, §2): hero answers with a count and owns the one
// acquisition action (Add, which opens the username search in a sheet); a pinned
// rail partitions into Friends / Requests — a true partition, because a pending
// request is not yet a friendship; one flat list under it. Per-row actions live
// in an overflow sheet titled with the username, so a mis-tap can't revoke
// anything (DESIGN.md).
//
// Online-only, deliberately: managing friendships is never a field use case, and
// the mirror handles the offline propagation of the resulting shares and
// tombstones. The More hub disables the row when offline, and this screen still
// reports the failure with a retry if it is reached another way.
//
// GUEST: gated HERE as well as on the More row that leads here. A guest has no
// friends endpoint to call, so `load()` would be a guaranteed 401 on every open
// — the More row is the only entry point today, but the gate belongs on the
// screen so a second one (a deep link, a back-stack restore) can't reopen it.
//
// PRIVACY: usernames only, everywhere. `/friends`, `/friends/requests` and
// `/friends/search` never return an email (guard: api/src/__tests__/friends.test.ts)
// and nothing here would have somewhere to put one.
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ActivityIndicator, Share, Text, View } from "react-native";
import {
  abandonConfirm,
  BLOCK,
  blockConfirm,
  blockedMessage,
  contractSectionKeys,
  friendInviteMessage,
  friendInviteUrl,
  friendInvitesLiveLabel,
  friendRemovedMessage,
  friendRemoveConfirm,
  friendRequestAnswers,
  friendRequestMadeFriend,
  friendsEmptyKind,
  friendsHeroSubtitle,
  FRIENDS,
  friendVerb,
  LEADERBOARD_SETTING,
  leaderboardButtonLabel,
  REPORT,
  selfStanding,
  type LeaderboardResponse,
  messageFromError,
  type FriendsBucket,
  type SectionKeysOn,
  loadStateOf,
  t,
} from "@logjam/shared";

import {
  acceptFriendRequest,
  blockUser,
  createFriendInvite,
  declineFriendRequest,
  getFriendInvites,
  getFriendRequests,
  getFriends,
  getLeaderboard,
  removeFriend,
  revokeFriendInvites,
  sendFriendRequest,
  type Friend,
  type FriendRequest,
  type UserSearchResult,
} from "../api/friends";
import { fetchCurrentUser, useApiQuery } from "../api/queries";
import { config } from "../config";
import { useAccountState } from "../auth/AccountStateContext";
import { capabilityScreenBlock } from "../auth/capabilities";
import { spacing, makeStyles, useTheme, useHues, muted } from "../theme";
import {
  BottomSheet,
  Button,
  EmptyState,
  ErrorBanner,
  Hero,
  confirm,
  CollapsingHeader,
  CollapsingHero,
  HeroFlatList,
  useHeroCollapse,
  HeroAdd,
  compactHeroTitle,
  IconButton,
  ListBody,
  RequestRow,
  Row,
  ChipRail,
  StatusPill,
  Toast,
  type ChipOption,
  type ToastMessage,
  mergeScrollProps,
  useRefreshFromTop,
} from "../ui";
import { ReportForm } from "../safety/ReportForm";
import { requestSync } from "../sync/syncEngine";
import { UserSearch } from "./UserSearch";

type Bucket = FriendsBucket;

const copy = FRIENDS.copy;

/**
 * One row shape for both populations, so a single renderer covers the list.
 * A request wears the heath hue a shared place wears — it is someone else
 * reaching into your account, which is the same idea (shared/DESIGN.md §8).
 */
type FriendItem =
  | {
      kind: "friend";
      key: string;
      userId: string;
      username: string;
      friendshipId: string;
    }
  | {
      kind: "request";
      key: string;
      userId: string;
      username: string;
      requestId: string;
    };

export function FriendsScreen({
  onBack,
  backLabel,
  onOpenShares,
  onOpenLeaderboard,
}: {
  onBack: () => void;
  backLabel: string;
  /** Push the leaderboard, for someone who has joined it. */
  onOpenLeaderboard: () => void;
  /**
   * Open the per-friend sharing audit — "what does this person see?". Pushed by
   * the caller so Back returns to this list. Reached by tapping the friend's row
   * body, and also from the row's overflow sheet: the body OPENS and the ⋯ ACTS
   * (DESIGN.md), so a mis-tap lands on a read-only screen rather than near a revoke.
   */
  onOpenShares: (friend: { friendshipId: string; username: string }) => void;
}) {
  const theme = useTheme();
  const heroCollapse = useHeroCollapse();
  const pull = useRefreshFromTop();
  const { placeHue } = useHues();
  const styles = useStyles();

  const { accountState } = useAccountState();
  const guestBlock = useMemo(
    () => capabilityScreenBlock("friends", accountState),
    [accountState],
  );
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [requests, setRequests] = useState<FriendRequest[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [bucket, setBucket] = useState<Bucket>("all");
  const [addOpen, setAddOpen] = useState(false);
  const [menuItem, setMenuItem] = useState<FriendItem | null>(null);
  // The menu's one sub-mode: the report form (a second sheet over the first is
  // never opened, DESIGN.md §4).
  const [reporting, setReporting] = useState(false);
  const [reportDirty, setReportDirty] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );

  // The leaderboard button exists only for someone who has joined (Settings →
  // Privacy and security). Settings' PATCH refreshes the cached user record
  // (`api/apiFetch.ts`), so this screen, mounted fresh on each visit, reads
  // the change.
  const userQuery = useApiQuery(
    fetchCurrentUser,
    t`Couldn't load your account.`,
    !guestBlock,
  );
  const { refetch: refetchUser } = userQuery;
  const leaderboardOptIn =
    userQuery.data?.uiPreferences?.leaderboardOptIn === true;
  const [board, setBoard] = useState<LeaderboardResponse | null>(null);
  const [boardRequest, setBoardRequest] = useState(0);
  useEffect(() => {
    if (!leaderboardOptIn) return;
    let cancelled = false;
    getLeaderboard()
      .then((next) => {
        if (!cancelled) setBoard(next);
      })
      // The badge is a courtesy; the button opens without it.
      .catch((err: unknown) => console.error(err));
    return () => {
      cancelled = true;
    };
  }, [leaderboardOptIn, boardRequest]);

  const load = useCallback(async () => {
    if (guestBlock) return;
    await Promise.all([getFriends(), getFriendRequests()])
      .then(([nextFriends, nextRequests]) => {
        setFriends(nextFriends);
        setRequests(nextRequests);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        console.error(err);
        // Only surface a full-screen error when nothing has loaded yet; a later
        // refresh failure keeps the last-good lists on screen.
        setLoadError(messageFromError(err, copy.loadFailed));
      });
  }, [guestBlock]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    refetchUser();
    setBoardRequest((n) => n + 1);
    await load();
    setRefreshing(false);
  }, [load, refetchUser]);

  const runAction = useCallback(
    async (
      id: string,
      action: () => Promise<unknown>,
      fallback: string,
      done?: string,
    ) => {
      setBusyId(id);
      try {
        await action();
        await load();
        if (done) notify(done);
      } catch (err) {
        console.error(err);
        notify(messageFromError(err, fallback), "error");
      } finally {
        setBusyId(null);
      }
    },
    [load, notify],
  );

  const confirmRemove = useCallback(
    async (item: Extract<FriendItem, { kind: "friend" }>) => {
      setMenuItem(null);
      // A dialog, because the consequence is the point and it is bigger than the
      // verb suggests (DESIGN.md).
      const ok = await confirm({
        ...friendRemoveConfirm(item.username),
        confirmLabel: t`Remove`,
        tone: "destructive",
      });
      if (!ok) return;
      void runAction(
        item.friendshipId,
        () => removeFriend(item.friendshipId),
        copy.removeFailed,
        friendRemovedMessage(item.username),
      );
    },
    [runAction],
  );

  // Stable identities so the memoised rows only re-render for a change that is
  // actually theirs (DESIGN.md).
  const openFriend = useCallback(
    (item: FriendItem) => {
      if (item.kind !== "friend") return;
      onOpenShares({
        friendshipId: item.friendshipId,
        username: item.username,
      });
    },
    [onOpenShares],
  );
  const openMenu = useCallback((item: FriendItem) => {
    setReporting(false);
    setMenuItem(item);
  }, []);
  // Block asks first: it ends the friendship and every share, both ways.
  const confirmBlock = useCallback(
    async (item: FriendItem) => {
      setMenuItem(null);
      if (!(await confirm(blockConfirm(item.username)))) return;
      void runAction(
        item.kind === "friend" ? item.friendshipId : item.requestId,
        async () => {
          await blockUser(item.userId);
          // The blocked person's shares end on the server; the pull drops
          // their places from this phone.
          void requestSync().catch((err: unknown) => console.error(err));
        },
        BLOCK.failed,
        blockedMessage(item.username),
      );
    },
    [runAction],
  );
  // The same two answers, words and decline question as the Inbox row.
  const answerRequest = useCallback(
    (
      item: Extract<FriendItem, { kind: "request" }>,
      action: ReturnType<typeof friendRequestAnswers>[number],
    ) => {
      const run = () =>
        void runAction(
          item.requestId,
          () =>
            action.kind === "accept"
              ? acceptFriendRequest(item.requestId)
              : declineFriendRequest(item.requestId),
          action.failure,
          action.success,
        );
      if (!action.confirm) return run();
      void confirm({
        confirmTitle: action.confirm.title,
        confirmBody: action.confirm.body,
        confirmLabel: action.confirm.confirmLabel,
        tone: "destructive",
      }).then((ok) => ok && run());
    },
    [runAction],
  );
  const keyExtractor = useCallback((item: FriendItem) => item.key, []);
  const renderItem = useCallback(
    ({ item }: { item: FriendItem }) => (
      <FriendRow
        item={item}
        busy={
          busyId ===
          (item.kind === "friend" ? item.friendshipId : item.requestId)
        }
        onOpen={openFriend}
        onMenu={openMenu}
        onAnswer={answerRequest}
      />
    ),
    [answerRequest, busyId, openFriend, openMenu],
  );

  const items = useMemo<FriendItem[]>(() => {
    const requestItems: FriendItem[] = requests.map((request) => ({
      kind: "request",
      key: `request:${request.id}`,
      userId: request.requester.id,
      username: request.requester.username,
      requestId: request.id,
    }));
    const friendItems: FriendItem[] = (friends ?? []).map((friend) => ({
      kind: "friend",
      key: `friend:${friend.friendshipId}`,
      userId: friend.id,
      username: friend.username,
      friendshipId: friend.friendshipId,
    }));
    // Requests first in "All": they are the only entries that need a decision.
    if (bucket === "friends") return friendItems;
    if (bucket === "requests") return requestItems;
    return [...requestItems, ...friendItems];
  }, [bucket, friends, requests]);

  // Before the loading branch: with the fetch gated off, `friends` stays null
  // forever and a guest would otherwise sit on a spinner. The hero keeps the
  // back affordance — a dead-end screen with no way out is worse than the gate.
  if (guestBlock) {
    return (
      <View style={styles.root}>
        <Hero title={FRIENDS.title} onBack={onBack} backLabel={backLabel} />
        <EmptyState title={guestBlock.title} hint={guestBlock.hint} />
      </View>
    );
  }
  // With the Hero kept: a failed load must leave the way back.
  if (friends === null) {
    return (
      <View style={styles.root}>
        <Hero title={FRIENDS.title} onBack={onBack} backLabel={backLabel} />
        <ListBody
          state={loadStateOf(false, loadError)}
          error={loadError}
          onRetry={() => void load()}
        >
          {null}
        </ListBody>
      </View>
    );
  }

  const buckets: ChipOption<Bucket>[] = [
    {
      value: "all",
      label: copy.bucketAll,
      count: friends.length + requests.length,
    },
    {
      value: "friends",
      label: copy.bucketFriends,
      count: friends.length,
      disabled: friends.length === 0,
    },
    {
      value: "requests",
      label: copy.bucketRequests,
      count: requests.length,
      hue: placeHue.shared,
      disabled: requests.length === 0,
    },
  ];

  // Exhaustive by type: a section the contract names and this screen does not
  // draw, or the reverse, fails `tsc` (`FRIENDS`, shared/src/contracts).
  const page: Record<SectionKeysOn<typeof FRIENDS, "gps">, () => ReactNode> = {
    hero: () => (
      <CollapsingHero collapse={heroCollapse}>
        {(compact) => (
          <Hero
            compact={compact}
            title={
              compact
                ? compactHeroTitle(FRIENDS.title, friends.length)
                : FRIENDS.title
            }
            value={friendsHeroSubtitle(requests.length, friends.length)}
            onBack={onBack}
            backLabel={backLabel}
            actions={
              <View style={styles.heroActions}>
                {/* Nothing at all until the user joins: Settings is the only way in. */}
                {leaderboardOptIn && board?.joined !== false ? (
                  <LeaderboardButton
                    standing={board?.joined ? selfStanding(board) : null}
                    onPress={onOpenLeaderboard}
                  />
                ) : null}
                <HeroAdd
                  label={copy.addTitle}
                  icon="addFriend"
                  compact={compact}
                  onPress={() => setAddOpen(true)}
                />
              </View>
            }
          />
        )}
      </CollapsingHero>
    ),
    buckets: () => (
      <View style={styles.rail}>
        <ChipRail
          options={buckets}
          value={bucket}
          onChange={setBucket}
          scroll
        />
      </View>
    ),
    list: () => (
      <HeroFlatList
        keyboardShouldPersistTaps="handled"
        style={[styles.list, heroCollapse.listStyle]}
        {...mergeScrollProps(heroCollapse.scrollProps, pull.scrollProps)}
        contentContainerStyle={[styles.listContent, heroCollapse.inset()]}
        data={items}
        keyExtractor={keyExtractor}
        removeClippedSubviews={false}
        refreshControl={
          <pull.Refresh
            progressViewOffset={heroCollapse.refreshOffset}
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.accent}
          />
        }
        renderItem={renderItem}
        ListFooterComponent={
          friends.length > 0 &&
          !(leaderboardOptIn && board?.joined !== false) ? (
            <Text style={styles.hint}>{LEADERBOARD_SETTING.offer}</Text>
          ) : undefined
        }
        ListEmptyComponent={
          <EmptyPanel
            kind={friendsEmptyKind({
              friends: friends.length,
              requests: requests.length,
              bucket,
            })}
            onAdd={() => setAddOpen(true)}
          />
        }
      />
    ),
  };

  return (
    <View style={styles.root}>
      <CollapsingHeader collapse={heroCollapse}>
        {contractSectionKeys(FRIENDS, "gps")
          .filter((key) => key !== "list")
          .map((key) => (
            <Fragment key={key}>{page[key]()}</Fragment>
          ))}
        {/* Stays inline with a retry, because a stale list IS the problem and it
            persists until the fetch works (DESIGN.md); pinned, so a long scroll
            still shows it. */}
        {loadError ? (
          <View style={styles.banner}>
            <ErrorBanner message={loadError} onRetry={() => void load()} />
          </View>
        ) : null}
      </CollapsingHeader>
      {page.list()}

      <BottomSheet
        visible={addOpen}
        onClose={() => setAddOpen(false)}
        title={copy.addTitle}
        discard={null}
      >
        <AddFriendBody
          open={addOpen}
          existingIds={friends.map((friend) => friend.id)}
          onSent={() => void load()}
        />
      </BottomSheet>

      {/* Per-row actions, titled with the username (DESIGN.md). Report is a
          sub-mode of this sheet. */}
      <BottomSheet
        visible={menuItem !== null}
        onClose={() => (reporting ? setReporting(false) : setMenuItem(null))}
        title={reporting ? REPORT.title : (menuItem?.username ?? "")}
        onBack={reporting ? () => setReporting(false) : undefined}
        discard={
          reporting && reportDirty ? abandonConfirm(t`report`, true) : null
        }
      >
        {menuItem && reporting ? (
          <ReportForm
            target={{ userId: menuItem.userId, username: menuItem.username }}
            onDirtyChange={setReportDirty}
            onSent={() => {
              setMenuItem(null);
              setReporting(false);
              notify(REPORT.thanks);
            }}
          />
        ) : menuItem ? (
          <View style={styles.menuBody}>
            {menuItem.kind === "friend" ? (
              <>
                <Row
                  icon={friendVerb("shares").icon}
                  title={friendVerb("shares").label}
                  onPress={() => {
                    const friend = menuItem;
                    setMenuItem(null);
                    onOpenShares({
                      friendshipId: friend.friendshipId,
                      username: friend.username,
                    });
                  }}
                />
                <Row
                  icon={friendVerb("remove").icon}
                  hue={theme.warning}
                  title={friendVerb("remove").label}
                  onPress={() => confirmRemove(menuItem)}
                />
              </>
            ) : null}
            <Row
              icon={friendVerb("report").icon}
              title={friendVerb("report").label}
              onPress={() => setReporting(true)}
            />
            <Row
              icon={friendVerb("block").icon}
              hue={theme.warning}
              title={friendVerb("block").label}
              onPress={() => void confirmBlock(menuItem)}
            />
          </View>
        ) : null}
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

/**
 * The card every list in this app uses (DESIGN.md): the row's body opens the thing, the
 * ⋯ opens its actions. A friend opens to their sharing screen — read-only, so
 * the tap costs nothing, while the verbs that revoke stay behind the sheet. A
 * request has nowhere to open to, so it answers in the row, with the same
 * Accept and Decline as the Inbox.
 *
 * Memoised, with callbacks that take the item rather than closing over it — §9.
 */
const FriendRow = memo(function FriendRow({
  item,
  busy,
  onOpen,
  onMenu,
  onAnswer,
}: {
  item: FriendItem;
  busy: boolean;
  onOpen: (item: FriendItem) => void;
  onMenu: (item: FriendItem) => void;
  onAnswer: (
    item: Extract<FriendItem, { kind: "request" }>,
    action: ReturnType<typeof friendRequestAnswers>[number],
  ) => void;
}) {
  const theme = useTheme();
  const { placeHue } = useHues();

  if (item.kind === "request") {
    return (
      <RequestRow
        icon="addFriend"
        hue={placeHue.shared}
        title={item.username}
        subtitle={copy.requestSubtitle}
        answers={friendRequestAnswers(item.username).map((action) => ({
          key: action.kind,
          label: action.label,
          decline: action.kind === "decline",
          onPress: () => onAnswer(item, action),
        }))}
        disabled={busy}
        right={
          <IconButton
            icon="overflow"
            accessibilityLabel={t`Actions for ${item.username}`}
            onPress={() => onMenu(item)}
          />
        }
      />
    );
  }
  return (
    <Row
      icon="account"
      title={item.username}
      onPress={() => onOpen(item)}
      right={
        busy ? (
          <ActivityIndicator color={theme.accent} />
        ) : (
          <IconButton
            icon="overflow"
            accessibilityLabel={t`Actions for ${item.username}`}
            onPress={() => onMenu(item)}
          />
        )
      }
    />
  );
});

// Username search → send request. Already-friend / already-pending targets are
// rejected server-side (409) and the message is worth showing. Sent targets are
// locally marked so the row reflects the pending state without a reload.
function AddFriendBody({
  open,
  existingIds,
  onSent,
}: {
  open: boolean;
  existingIds: string[];
  onSent: () => void;
}) {
  const styles = useStyles();

  const [sentIds, setSentIds] = useState<string[]>([]);
  // Made a friend by sending (they had already asked), shown until the
  // reloaded list says so itself.
  const [friendedIds, setFriendedIds] = useState<string[]>([]);
  // Not this field's problem — it's the tapped "Add" row's — so it goes in a
  // banner rather than under the search box (§8, rule 2). The sheet stays open
  // on a failed send, so this is a banner, never the toast a closed form gets.
  const [sendError, setSendError] = useState<string | null>(null);

  const send = useCallback(
    async (user: UserSearchResult) => {
      setSendError(null);
      try {
        const friended = friendRequestMadeFriend(
          await sendFriendRequest(user.id),
        );
        (friended ? setFriendedIds : setSentIds)((current) => [
          ...current,
          user.id,
        ]);
        onSent();
      } catch (err) {
        console.error(err);
        setSendError(messageFromError(err, copy.sendFailed));
      }
    },
    [onSent],
  );

  // The other way to add someone: a link, handed to whichever app the user
  // sends messages with. It opens Logjam Web, so it works for someone who has
  // no Logjam GPS. Its failure is this button's, hence the same banner.
  const [inviting, setInviting] = useState(false);
  // How many links are out, and the one way to take them back: a link shared
  // into the wrong chat befriends whoever opens it. `null` once they have
  // been turned off, which is said where the count was.
  const [liveInvites, setLiveInvites] = useState<number | null>(0);
  const [revoking, setRevoking] = useState(false);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getFriendInvites()
      .then((invites) => {
        if (!cancelled) setLiveInvites(invites.length);
      })
      // The count is a courtesy; sharing works without it.
      .catch((err) => console.error(err));
    return () => {
      cancelled = true;
      setLiveInvites(0);
    };
  }, [open]);

  const shareInvite = useCallback(async () => {
    setSendError(null);
    setInviting(true);
    try {
      const { token } = await createFriendInvite();
      // Counted once it exists, whatever becomes of the share sheet.
      setLiveInvites((count) => (count ?? 0) + 1);
      await Share.share({
        message: friendInviteMessage(friendInviteUrl(config.webUrl, token)),
      });
    } catch (err) {
      console.error(err);
      setSendError(messageFromError(err, copy.inviteFailed));
    } finally {
      setInviting(false);
    }
  }, []);

  const revokeInvites = useCallback(async () => {
    setSendError(null);
    setRevoking(true);
    try {
      await revokeFriendInvites();
      setLiveInvites(null);
    } catch (err) {
      console.error(err);
      setSendError(messageFromError(err, copy.inviteRevokeFailed));
    } finally {
      setRevoking(false);
    }
  }, []);

  return (
    <View style={styles.addBody}>
      <UserSearch
        label={copy.searchField}
        failed={copy.searchFailed}
        // A fresh search supersedes whichever row's send just failed.
        onChange={() => setSendError(null)}
        right={(user) =>
          existingIds.includes(user.id) || friendedIds.includes(user.id) ? (
            <StatusPill label={copy.pillFriend} tone="muted" />
          ) : sentIds.includes(user.id) ? (
            <StatusPill label={copy.pillRequested} tone="outline" />
          ) : (
            <Button
              label={copy.addTitle}
              variant="outlineAccent"
              compact
              onPress={() => void send(user)}
            />
          )
        }
      />
      <Text style={styles.hint}>{copy.inviteHint}</Text>
      <Button
        label={copy.inviteShare}
        icon="link"
        variant="outlineAccent"
        disabled={inviting}
        disabledReason={t`Making the link…`}
        onPress={() => void shareInvite()}
      />
      {liveInvites === null ? (
        <Text style={styles.hint}>{copy.inviteRevoked}</Text>
      ) : liveInvites > 0 ? (
        <View style={styles.liveInvites}>
          <Text style={[styles.hint, styles.liveInvitesLabel]}>
            {friendInvitesLiveLabel(liveInvites)}
          </Text>
          <Button
            label={copy.inviteRevoke}
            variant="ghost"
            compact
            loading={revoking}
            onPress={() => void revokeInvites()}
          />
        </View>
      ) : null}
      {sendError ? <ErrorBanner message={sendError} /> : null}
    </View>
  );
}

/** Per-bucket and actionable (shared/DESIGN.md §11). */
function EmptyPanel({
  kind,
  onAdd,
}: {
  kind: "firstRun" | "noRequests" | null;
  onAdd: () => void;
}) {
  if (kind === "noRequests") {
    return (
      <EmptyState title={copy.noRequestsTitle} hint={copy.noRequestsBody} />
    );
  }
  return (
    <EmptyState
      title={copy.firstRunTitle}
      hint={copy.firstRunBody}
      action={{ label: copy.addTitle, icon: "addFriend", onPress: onAdd }}
    />
  );
}

/** The way into the leaderboard. No numeric badge: a number on a button reads
 *  as an unread count, and a rank is not one. Its rank is in the name, and the
 *  board's own hero says it. */
function LeaderboardButton({
  standing,
  onPress,
}: {
  standing: { rank: number; size: number } | null;
  onPress: () => void;
}) {
  return (
    <IconButton
      icon="leaderboard"
      accessibilityLabel={leaderboardButtonLabel(standing)}
      onPress={onPress}
    />
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  heroActions: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  rail: {
    paddingHorizontal: spacing(2),
    paddingTop: spacing(1.5),
    paddingBottom: spacing(1.5),
  },
  banner: { paddingHorizontal: spacing(2), paddingBottom: spacing(1) },
  list: { flex: 1 },
  listContent: {
    paddingHorizontal: spacing(2),
    gap: spacing(1),
    paddingBottom: spacing(4),
  },
  menuBody: { gap: spacing(1) },
  addBody: { gap: spacing(1) },
  spinner: { alignSelf: "flex-start" },
  liveInvites: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  liveInvitesLabel: { flex: 1 },
  hint: { ...muted(theme, textRole.detail) },
}));
