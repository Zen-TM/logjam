// The state behind "share this thing with a friend": who has it, granting,
// revoking, and the door that closes when sharing is unavailable.
//
// Its only caller is `useSharePanel` (SharePanel.tsx), which is what every
// surface renders — the place screen, Saved's item sheet, the route sheet and
// the map's waypoint sheet. It exists for the reason assetActions.ts exists:
// two surfaces offering the same verb is how the two copies of "what does
// unsharing mean" drift apart (DESIGN.md). The API calls differ (places
// keep /places/:id/share, every other kind uses /shares), so they arrive as
// props; everything else — load, grant, revoke-with-confirm, busy state, the
// offline gate, the error copy — lives here once.
//
// The FRIEND list is not here: it is the panel's, because "send a copy" needs
// the same list with no share state behind it at all.
//
// ONLINE-ONLY, deliberately. Sharing is not an outbox operation: the outbox
// carries entity mutations, and queueing a permission grant to fire later
// would tell the user they had shared something when they had not. Offline the
// door is closed WITH ITS REASON in place of the subtitle (DESIGN.md)
// rather than hidden, so the feature does not appear to come and go.
//
// PRIVACY: recipients and friends are username-only (server-enforced). Error
// copy is OURS, never the server's message — interpolating a response into a
// row is how a place name reaches a screenshot (shared/DESIGN.md §13).
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator } from "react-native";

import { messageFromError, t } from "@logjam/shared";

import { useAccountState } from "../auth/AccountStateContext";
import { shareCapabilityStatus } from "../auth/capabilities";
import type { Friend } from "../api/friends";
import type { ShareRecipient } from "../api/shares";
import { Avatar, confirm, ErrorBanner, IconButton, Row } from "../ui";
import { getSyncStatus, syncNow as runSyncNow } from "../sync/syncEngine";
import { useTheme } from "../theme";
import { shareGrantNotFound } from "./notOnServer";

/**
 * The three endpoints, for whichever kind this is.
 *
 * MUST be memoised on the item's identity, not rebuilt per render: this hook
 * reloads whenever it changes, and everything below captures it. `useSharePanel`
 * is the only caller and derives it from primitive ids for exactly that reason.
 */
export type SharingCalls = {
  /** Who this item is currently shared with. */
  load: () => Promise<ShareRecipient[]>;
  /** Grant one friend access. */
  grant: (userId: string) => Promise<unknown>;
  /** Revoke one recipient's access. */
  revoke: (userId: string) => Promise<unknown>;
};

export type Sharing = ReturnType<typeof useSharing>;

export { shareRowSubtitle } from "./shareRowSubtitle";

/**
 * Share state for one item. `enabled` gates the initial load so a sheet that
 * is not open (or a guest, who has no shares and no endpoint that would
 * answer) issues no request.
 */
export function useSharing({
  calls,
  online,
  onServer = true,
  enabled = true,
  itemLabel,
  revokeBody,
  stillHeld,
}: {
  calls: SharingCalls;
  online: boolean;
  /**
   * Does the ACCOUNT hold this row yet? False while its `create` op is still in
   * the outbox — the item exists on this phone only, so every endpoint below
   * answers 404. It closes the door with `needs-upload` in place of the
   * subtitle AND keeps the load from firing: a dimmed row that still fetches
   * has fixed half of it. Defaults true for the kinds that can only come from
   * the server (a LiDAR topo).
   */
  onServer?: boolean;
  enabled?: boolean;
  /** The item's name, for the revoke confirm. */
  itemLabel: string;
  /** Whether this phone's mirror still holds the item, for a grant that 404s. */
  stillHeld?: () => Promise<boolean>;
  /** What the recipient loses, in this kind's words. */
  revokeBody: (username: string) => string;
}) {
  const [recipients, setRecipients] = useState<ShareRecipient[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // The grant 404ed for the sharer's own item: offer the sync that fixes it.
  const [syncFixes, setSyncFixes] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const { accountState } = useAccountState();
  const shareStatus = shareCapabilityStatus(accountState, online, onServer);
  const canShare = shareStatus.status === "available";

  const load = useCallback(async () => {
    await calls
      .load()
      .then((next) => {
        setRecipients(next);
        setLoadFailed(false);
      })
      .catch((err: unknown) => {
        // Degrade to a note rather than a hard error: the surface around this
        // renders offline, and sharing being unreachable must not block a read.
        console.error(err);
        setLoadFailed(true);
      });
    // Depends on `calls`, which is memoised on the item's ids — so switching
    // items reloads and nothing else does. Capturing only the first render's
    // calls would break when callers mount this hook above the item (the panel
    // would load from the placeholder and report "no share target" on open).
  }, [calls]);

  useEffect(() => {
    if (canShare && enabled) void load();
  }, [load, canShare, enabled]);

  // Every new attempt starts clean, so a banner and its Sync now never outlive
  // the failure they were raised for.
  const clearError = useCallback(() => {
    setActionError(null);
    setSyncFixes(false);
  }, []);

  const grant = useCallback(
    async (friend: Friend) => {
      setBusyId(friend.id);
      clearError();
      try {
        await calls.grant(friend.id);
        await load();
        return true;
      } catch (err) {
        console.error(err);
        const missing = shareGrantNotFound(
          err,
          stillHeld ? await stillHeld().catch(() => true) : true,
        );
        setSyncFixes(missing?.syncFixes ?? false);
        setActionError(
          missing?.message ?? messageFromError(err, t`Couldn't share that.`),
        );
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [calls, load, stillHeld, clearError],
  );

  const confirmRevoke = useCallback(
    async (recipient: ShareRecipient) => {
      const ok = await confirm({
        confirmTitle: t`Stop sharing with ${recipient.sharedWith.username}?`,
        confirmBody: revokeBody(recipient.sharedWith.username),
        confirmLabel: t`Stop sharing`,
        tone: "destructive",
      });
      if (!ok) return;
      setBusyId(recipient.id);
      clearError();
      Promise.resolve(calls.revoke(recipient.sharedWith.id))
        .then(() => load())
        .catch((err: unknown) => {
          console.error(err);
          setActionError(messageFromError(err, t`Couldn't stop sharing that.`));
        })
        .finally(() => setBusyId(null));
    },
    [calls, load, revokeBody, clearError],
  );

  return {
    recipients,
    /** Ids that already have it — the panel drops them from the pick list. */
    sharedIds: new Set((recipients ?? []).map((r) => r.sharedWith.id)),
    busyId,
    actionError,
    syncFixes,
    clearError,
    loadFailed,
    canShare,
    shareStatus,
    itemLabel,
    load,
    grant,
    confirmRevoke,
  };
}

/**
 * Current recipients, each revocable. Empty render when there are none.
 *
 * `recipients` overrides the hook's own list so the panel can pass the ones
 * matching its search box; the place screen's at-a-glance section passes
 * nothing and gets them all.
 */
export function RecipientRows({
  sharing,
  recipients = sharing.recipients ?? [],
}: {
  sharing: Sharing;
  recipients?: ShareRecipient[];
}) {
  const theme = useTheme();

  return (
    <>
      {recipients.map((recipient) => (
        <Row
          key={recipient.id}
          leading={<Avatar username={recipient.sharedWith.username} />}
          title={recipient.sharedWith.username}
          right={
            sharing.busyId === recipient.id ? (
              <ActivityIndicator color={theme.accent} />
            ) : (
              <IconButton
                icon="close"
                color={theme.warning}
                accessibilityLabel={t`Stop sharing with ${recipient.sharedWith.username}`}
                onPress={() => sharing.confirmRevoke(recipient)}
              />
            )
          }
        />
      ))}
    </>
  );
}

/** Whatever went wrong with the last grant/revoke, in our words. */
export function SharingError({ sharing }: { sharing: Sharing }) {
  const [syncing, setSyncing] = useState(false);
  // A clean cycle clears the banner, so the user can share again; a failed one
  // keeps it, and the sync's own health line says why.
  const syncNow = async () => {
    setSyncing(true);
    await runSyncNow();
    setSyncing(false);
    if (getSyncStatus().state !== "error") sharing.clearError();
  };
  return sharing.actionError ? (
    <ErrorBanner
      message={sharing.actionError}
      onRetry={
        sharing.syncFixes
          ? syncing
            ? () => {}
            : () => void syncNow()
          : undefined
      }
      retryLabel={syncing ? t`Syncing…` : t`Sync now`}
    />
  ) : null;
}
