import { useId, useState } from "react";
import {
  abandonConfirm,
  BUG_REPORT,
  BUG_REPORT_MAX_CHARS,
  BUG_REPORT_VERSION_MAX_CHARS,
  bugReportSends,
  t,
} from "@logjam/shared";
import { Button, Dialog, ErrorBanner, TextArea } from "../../ui";
import { useToast } from "../feedback/ToastProvider";
import { messageFromError } from "../../errors/messageFromError";
import { reportBug } from "../../placeUtils";
import classes from "./ReportDialog.module.css";

/**
 * Report a bug without a GitHub account (api/src/routes/bugReports.ts). Nothing
 * typed here is kept: it goes with the request.
 */
export default function BugReportDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): React.JSX.Element | null {
  // The form mounts on open, so a reopened dialog never shows the last report.
  return open ? <BugReportForm onClose={onClose} /> : null;
}

function BugReportForm({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [what, setWhat] = useState("");
  const [steps, setSteps] = useState("");
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (busy) return;
    if (!what.trim()) {
      setMissing(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reportBug({
        surface: "web",
        what: what.trim(),
        ...(steps.trim() ? { steps: steps.trim() } : {}),
        version: navigator.userAgent.slice(0, BUG_REPORT_VERSION_MAX_CHARS),
      });
      toast.done(BUG_REPORT.thanks);
      onClose();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, BUG_REPORT.failed));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={BUG_REPORT.title}
      onClose={onClose}
      dismissible={!busy}
      discard={
        what.trim() || steps.trim() ? abandonConfirm(t`report`, true) : null
      }
      footer={(requestClose) => (
        <>
          <Button
            onClick={requestClose}
            disabled={busy}
            disabledReason={t`Sending…`}
          >{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="filled" busy={busy}>
            {BUG_REPORT.send}
          </Button>
        </>
      )}
    >
      <form
        id={formId}
        className={classes.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <p className={classes.note}>{BUG_REPORT.intro}</p>
        <TextArea
          label={BUG_REPORT.whatLabel}
          value={what}
          maxLength={BUG_REPORT_MAX_CHARS}
          onChange={(event) => {
            setWhat(event.target.value);
            setMissing(false);
          }}
          error={missing ? BUG_REPORT.whatMissing : null}
          required
          minRows={4}
          data-autofocus
        />
        <TextArea
          label={BUG_REPORT.stepsLabel}
          placeholder={BUG_REPORT.stepsPlaceholder}
          value={steps}
          maxLength={BUG_REPORT_MAX_CHARS}
          onChange={(event) => setSteps(event.target.value)}
          minRows={3}
        />
        <p className={classes.note}>
          {bugReportSends(t`your browser version`)}
        </p>
        {error && <ErrorBanner message={error} />}
      </form>
    </Dialog>
  );
}
