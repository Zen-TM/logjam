// Reporting another person, drawn in a sheet: a mode of the friend's menu and
// of a shared place's options, which swap to this and back (mobile/DESIGN.md
// §4), and the Blocked people list's own sheet. The API emails the report to the maintainer and
// stores nothing (api/src/routes/reports.ts), so the note lives in this form
// and in the request, nowhere else.
import { useState } from "react";
import { Text } from "react-native";
import {
  REPORT,
  REPORT_NOTE_MAX_CHARS,
  REPORT_PRIVACY_NOTE,
  messageFromError,
  reportAbout,
  type ReportItemType,
} from "@logjam/shared";

import { reportUser } from "../api/friends";
import { makeStyles, muted } from "../theme";
import {
  Button,
  ErrorBanner,
  FormStack,
  TextField,
  useReportDirty,
} from "../ui";

export type ReportTarget = {
  userId: string;
  /** Null where only the id is known (a mirrored place's owner). */
  username: string | null;
  /** One thing they shared with the reporter, when the report is about it. */
  item?: { type: ReportItemType; id: string };
};

export function ReportForm({
  target,
  onSent,
  onDirtyChange,
}: {
  target: ReportTarget;
  /** The report was taken: the caller says thanks and closes. */
  onSent: () => void;
  /** Whether a note is typed, for the sheet's `discard`. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const styles = useStyles();
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useReportDirty(note.trim() !== "", onDirtyChange);

  const send = () => {
    if (sending) return;
    setSending(true);
    setFailed(null);
    reportUser({
      userId: target.userId,
      ...(target.item ? { item: target.item } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    })
      .then(onSent)
      .catch((err: unknown) => {
        // Our own copy unless the API wrote one: never the error's own text.
        console.error(err);
        setFailed(messageFromError(err, REPORT.failed));
        setSending(false);
      });
  };

  return (
    <FormStack>
      <Text style={styles.about}>
        {reportAbout(target.username, target.item?.type ?? null)}
      </Text>
      <TextField
        label={REPORT.noteLabel}
        placeholder={REPORT.notePlaceholder}
        value={note}
        onChangeText={setNote}
        maxLength={REPORT_NOTE_MAX_CHARS}
        multiline
      />
      <Text style={styles.about}>{REPORT_PRIVACY_NOTE}</Text>
      {failed ? <ErrorBanner message={failed} /> : null}
      <Button
        label={REPORT.send}
        icon="send"
        loading={sending}
        onPress={send}
      />
    </FormStack>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  about: muted(theme, textRole.paragraph),
}));
