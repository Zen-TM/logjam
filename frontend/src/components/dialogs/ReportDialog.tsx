import { useId, useState } from "react";
import {
  REPORT,
  REPORT_NOTE_MAX_CHARS,
  abandonConfirm,
  reportAbout,
  REPORT_PRIVACY_NOTE,
  type ReportItemType,
} from "@logjam/shared";
import { Button, Dialog, ErrorBanner, TextArea } from "../../ui";
import { useToast } from "../feedback/ToastProvider";
import { messageFromError } from "../../errors/messageFromError";
import { reportUser } from "../../placeUtils";
import classes from "./ReportDialog.module.css";
import { t } from "@logjam/shared";

export type ReportTarget = {
  userId: string;
  username: string | null;
  /** One thing they shared with the reporter, when the report is about it. */
  item?: { type: ReportItemType; id: string };
};

/**
 * Report another person, optionally about one thing they shared, with a note.
 * The API emails it to the maintainer and keeps nothing
 * (api/src/routes/reports.ts), so this keeps nothing either: the note lives in
 * the form and goes with the request.
 */
export default function ReportDialog({
  target,
  onClose,
}: {
  target: ReportTarget | null;
  onClose: () => void;
}): React.JSX.Element | null {
  // The form mounts on open, so a reopened dialog never shows the last note.
  return target ? <ReportForm target={target} onClose={onClose} /> : null;
}

function ReportForm({
  target,
  onClose,
}: {
  target: ReportTarget;
  onClose: () => void;
}) {
  const toast = useToast();
  const formId = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await reportUser({
        userId: target.userId,
        ...(target.item ? { item: target.item } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast.done(REPORT.thanks);
      onClose();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, REPORT.failed));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={REPORT.title}
      onClose={onClose}
      dismissible={!busy}
      discard={note.trim() ? abandonConfirm(t`report`, true) : null}
      footer={(requestClose) => (
        <>
          <Button
            onClick={requestClose}
            disabled={busy}
            disabledReason={t`Sending…`}
          >{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="filled" busy={busy}>
            {REPORT.send}
          </Button>
        </>
      )}
    >
      <form
        id={formId}
        className={classes.form}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <p className={classes.note}>
          {reportAbout(target.username, target.item?.type ?? null)}
        </p>
        <TextArea
          label={REPORT.noteLabel}
          placeholder={REPORT.notePlaceholder}
          value={note}
          maxLength={REPORT_NOTE_MAX_CHARS}
          onChange={(event) => setNote(event.target.value)}
          minRows={4}
          data-autofocus
        />
        <p className={classes.note}>{REPORT_PRIVACY_NOTE}</p>
        {error && <ErrorBanner message={error} />}
      </form>
    </Dialog>
  );
}
