import { useEffect, useState } from "react";
import {
  BLOCKED_PEOPLE,
  friendVerb,
  t,
  unblockedMessage,
  type BlockedUser,
} from "@logjam/shared";
import { getBlockedUsers, unblockUser } from "../../../placeUtils";
import { messageFromError } from "../../../errors/messageFromError";
import { useToast } from "../../feedback/ToastProvider";
import { Button, ErrorState, LoadingState, Row, RowList } from "../../../ui";
import ReportDialog, { type ReportTarget } from "../../dialogs/ReportDialog";
import classes from "./SettingsPanel.module.css";

/**
 * The people this account has blocked, each with Unblock. Unblocking removes
 * only the block: friendships and shares it ended stay ended
 * (api/src/routes/blocks.ts). Report sends the person alone, no item.
 */
export default function BlockedPeopleList() {
  const toast = useToast();
  const [people, setPeople] = useState<BlockedUser[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);

  // Retry bumps `attempt`, which runs the load again.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    getBlockedUsers().then(
      (list) => current && setPeople(list),
      (err) => {
        console.error(err);
        if (current)
          setFailed(messageFromError(err, BLOCKED_PEOPLE.loadFailed));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  async function unblock(person: BlockedUser) {
    setBusyId(person.id);
    try {
      await unblockUser(person.id);
      setPeople((now) => now?.filter((p) => p.id !== person.id) ?? null);
      toast.done(unblockedMessage(person.username));
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, BLOCKED_PEOPLE.unblockFailed));
    } finally {
      setBusyId(null);
    }
  }

  if (failed)
    return (
      <ErrorState
        message={failed}
        onRetry={() => {
          setFailed(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  if (!people) return <LoadingState />;
  if (people.length === 0)
    return <p className={classes.privacy}>{BLOCKED_PEOPLE.empty}</p>;
  return (
    <>
      <RowList>
        {people.map((person) => (
          <Row
            key={person.id}
            title={person.username}
            trailing={
              <>
                <Button
                  variant="outline"
                  onClick={() =>
                    setReporting({
                      userId: person.id,
                      username: person.username,
                    })
                  }
                >
                  {friendVerb("report").label}
                </Button>
                <Button
                  variant="outline"
                  busy={busyId === person.id}
                  disabled={busyId != null}
                  disabledReason={t`Unblocking…`}
                  onClick={() => void unblock(person)}
                >
                  {BLOCKED_PEOPLE.unblock}
                </Button>
              </>
            }
          />
        ))}
      </RowList>
      <ReportDialog target={reporting} onClose={() => setReporting(null)} />
    </>
  );
}
