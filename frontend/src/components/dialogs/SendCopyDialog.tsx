// The friend-picker for SENDING A COPY — a file handed over for keeps.
//
// NOT ShareDialog, and deliberately unlike it: a share is revocable, so a press
// there grants at once; a copy cannot be taken back, so here a press only
// ticks a friend and nothing leaves until the Send button. Logjam GPS draws
// the same line in `SharePanel.tsx` (ADR 0016), and the promise below is its
// sentence, word for word.
//
// A BULK share comes here too (`bulk`): one file in it is a copy, so the whole
// run waits for the button, and the promise says which part can't be undone.
//
// PRIVACY: usernames only. `TFriend` has no email field because the friends
// endpoints never send one (api src/__tests__/friends.test.ts).
import { Fragment, type ReactNode } from "react";
import {
  bulkShareButtonLabel,
  bulkSharePromises,
  bulkShareTriageLine,
  contractSectionKeys,
  noFriendsMatch,
  noFriendsMessage,
  SEND_COPY,
  sendCopyLabel,
  type BulkSharePlan,
  type BulkShareProgress,
  type SectionKeysOn,
  t,
} from "@logjam/shared";
import { useState } from "react";
import { friendMatches } from "@logjam/shared";
import classes from "./SendCopyDialog.module.css";
import { messageFromError } from "../../errors/messageFromError";
import type { TFriend } from "../../placeUtils";
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  SearchField,
  Icon,
  ErrorBanner,
} from "../../ui";

/** The list stays searchable only once it is long enough to need it. */
const SEARCH_FROM = 8;

function SendCopyDialog({
  title,
  bulk,
  friends,
  open,
  onClose,
  send,
}: {
  title: string;
  /** A selection rather than one file: its plan, and how far a run has got. */
  bulk?: { plan: BulkSharePlan; progress: BulkShareProgress | null };
  friends: TFriend[];
  open: boolean;
  onClose: () => void;
  /** Resolves once the send is recorded; a throw keeps the dialog open and
   *  says why. */
  send: (recipientIds: string[]) => Promise<void>;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each open starts with nobody ticked: a copy goes only where it was sent
  // THIS time, never to whoever was ticked the last time the dialog was open.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPicked(new Set());
      setQuery("");
      setError(null);
    }
  }

  const toggle = (id: string, on: boolean) => {
    setError(null);
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleSend = async () => {
    if (picked.size === 0) {
      setError(
        bulk ? t`Pick a friend first.` : t`Pick a friend to send the copy to.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await send([...picked]);
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't send the copy.`));
    } finally {
      setBusy(false);
    }
  };

  const searchable = friends.length >= SEARCH_FROM;
  const shown = searchable
    ? friends.filter((friend) => friendMatches(friend.username, query))
    : friends;

  const triage = bulk ? bulkShareTriageLine(bulk.plan) : null;
  const promises = bulk
    ? bulkSharePromises(bulk.plan)
    : [{ text: SEND_COPY.copy.promise, forKeeps: true }];

  const noFriends = noFriendsMessage(
    bulk && bulk.plan.copies.length === 0 ? "share" : "copy",
  );

  // Exhaustive by type: a section the contract names and this dialog does not
  // draw, or the reverse, fails `tsc` (`SEND_COPY`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof SEND_COPY, "web">,
    () => ReactNode
  > = {
    promise: () => (
      <>
        {triage && <p className={classes.note}>{triage}</p>}
        {promises.map(({ text, forKeeps }) => (
          <p key={text} className={forKeeps ? classes.promise : classes.note}>
            {forKeeps && (
              <Icon
                idea="warning"
                size={16}
                aria-hidden
                className={classes.glyph}
              />
            )}
            {text}
          </p>
        ))}
      </>
    ),
    search: () =>
      searchable ? (
        <SearchField
          label={SEND_COPY.copy.searchFriends}
          placeholder={SEND_COPY.copy.searchFriends}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null,
    friends: () =>
      shown.length === 0 ? (
        <p className={classes.note}>{noFriendsMatch(query)}</p>
      ) : (
        <>
          {shown.map((friend) => (
            <Checkbox
              key={friend.id}
              label={friend.username}
              checked={picked.has(friend.id)}
              disabled={busy}
              onChange={(on) => toggle(friend.id, on)}
            />
          ))}
        </>
      ),
  };

  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button
            onClick={onClose}
            disabled={busy}
            disabledReason={t`Sending…`}
          >{t`Cancel`}</Button>
          {friends.length > 0 && (
            <Button
              variant="filled"
              onClick={() => void handleSend()}
              busy={busy}
            >
              {bulk
                ? bulkShareButtonLabel(bulk.plan, picked.size, bulk.progress)
                : sendCopyLabel(picked.size)}
            </Button>
          )}
        </>
      }
    >
      {friends.length === 0 ? (
        <EmptyState
          icon="friends"
          title={noFriends.title}
          body={noFriends.body}
        />
      ) : (
        <div className={classes.body}>
          {error && <ErrorBanner message={error} />}
          {contractSectionKeys(SEND_COPY, "web").map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
        </div>
      )}
    </Dialog>
  );
}

export default SendCopyDialog;
