// Settings → Privacy and security: who this account has blocked, each with
// Unblock. Unblocking removes only the block: friendships and shares it ended
// stay ended (api/src/routes/blocks.ts). Drawn only for a linked account (the
// `friends` capability), online, as the rest of the account's lists are.
import { useCallback, useEffect, useState } from "react";
import { Text } from "react-native";
import {
  BLOCKED_PEOPLE,
  messageFromError,
  unblockedMessage,
  type BlockedUser,
} from "@logjam/shared";

import { getBlockedUsers, unblockUser } from "../api/friends";
import { makeStyles, muted } from "../theme";
import { Button, ErrorBanner, Row, SectionHeader } from "../ui";

export function BlockedPeopleSection({
  notify,
}: {
  notify: (text: string, tone?: "done" | "error") => void;
}) {
  const styles = useStyles();
  const [people, setPeople] = useState<BlockedUser[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Retry bumps this, which loads again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    getBlockedUsers().then(
      (list) => current && setPeople(list),
      (err: unknown) => {
        console.error(err);
        if (current)
          setFailed(messageFromError(err, BLOCKED_PEOPLE.loadFailed));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  const unblock = useCallback(
    (person: BlockedUser) => {
      setBusyId(person.id);
      unblockUser(person.id)
        .then(() => {
          setPeople((now) => now?.filter((p) => p.id !== person.id) ?? null);
          notify(unblockedMessage(person.username));
        })
        .catch((err: unknown) => {
          console.error(err);
          notify(messageFromError(err, BLOCKED_PEOPLE.unblockFailed), "error");
        })
        .finally(() => setBusyId(null));
    },
    [notify],
  );

  return (
    <>
      <SectionHeader title={BLOCKED_PEOPLE.title} />
      {failed ? (
        <ErrorBanner
          message={failed}
          onRetry={() => {
            setFailed(null);
            setAttempt((n) => n + 1);
          }}
        />
      ) : people === null ? null : people.length === 0 ? (
        <Text style={styles.note}>{BLOCKED_PEOPLE.empty}</Text>
      ) : (
        people.map((person) => (
          <Row
            key={person.id}
            icon="account"
            title={person.username}
            right={
              <Button
                label={BLOCKED_PEOPLE.unblock}
                variant="outlineAccent"
                compact
                loading={busyId === person.id}
                onPress={() => unblock(person)}
              />
            }
          />
        ))
      )}
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  note: muted(theme, textRole.paragraph),
}));
