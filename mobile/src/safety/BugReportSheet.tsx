// Reporting a bug without a GitHub account. The API passes the report on and
// stores nothing (api/src/routes/bugReports.ts), so what is typed lives in this
// sheet and in the request, nowhere else.
import { useRef, useState } from "react";
import { Text } from "react-native";
import {
  abandonConfirm,
  BUG_REPORT,
  BUG_REPORT_MAX_CHARS,
  bugReportSends,
  messageFromError,
  t,
} from "@logjam/shared";

import { reportBug } from "../api/friends";
import { unavailableReasonText } from "../auth/capabilities";
import { CLIENT_VERSION_LABEL } from "../config";
import { useConnectivity } from "../map/connectivity";
import { makeStyles, muted } from "../theme";
import { BottomSheet, Button, ErrorBanner, FormStack, TextField } from "../ui";

export function BugReportSheet({
  visible,
  onClose,
  onSent,
}: {
  visible: boolean;
  onClose: () => void;
  /** The report was taken, even if the sheet has been closed since. */
  onSent: () => void;
}) {
  const styles = useStyles();
  const online = useConnectivity() === "online";
  const [what, setWhat] = useState("");
  const [steps, setSteps] = useState("");
  const [missing, setMissing] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Counts the reports this sheet has shown, so the answer to one that was
  // closed while sending leaves the next one alone.
  const current = useRef(0);

  const close = () => {
    current.current += 1;
    setWhat("");
    setSteps("");
    setMissing(false);
    setSending(false);
    setFailed(null);
    onClose();
  };

  const send = () => {
    if (sending) return;
    if (!what.trim()) {
      setMissing(true);
      return;
    }
    const mine = current.current;
    setSending(true);
    setFailed(null);
    reportBug({
      surface: "gps",
      what: what.trim(),
      ...(steps.trim() ? { steps: steps.trim() } : {}),
      version: CLIENT_VERSION_LABEL,
    })
      .then(() => {
        if (mine === current.current) close();
        onSent();
      })
      .catch((err: unknown) => {
        console.error(err);
        if (mine !== current.current) return;
        setFailed(messageFromError(err, BUG_REPORT.failed));
        setSending(false);
      });
  };

  const offline = unavailableReasonText("needs-connection");
  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      title={BUG_REPORT.title}
      discard={
        what.trim() || steps.trim() ? abandonConfirm(t`report`, true) : null
      }
      // Pinned: two long answers outgrow the sheet.
      footer={
        <FormStack>
          {failed ? <ErrorBanner message={failed} /> : null}
          <Button
            label={BUG_REPORT.send}
            icon="send"
            loading={sending}
            disabled={!online}
            disabledReason={offline}
            reasonShown
            onPress={send}
          />
          {/* The button only dims: the words go under it (ui/Button.tsx). */}
          {online ? null : <Text style={styles.note}>{offline}</Text>}
        </FormStack>
      }
    >
      <FormStack>
        <Text style={styles.note}>{BUG_REPORT.intro}</Text>
        <TextField
          label={BUG_REPORT.whatLabel}
          value={what}
          onChangeText={(text) => {
            setWhat(text);
            setMissing(false);
          }}
          error={missing ? BUG_REPORT.whatMissing : undefined}
          maxLength={BUG_REPORT_MAX_CHARS}
          multiline
        />
        <TextField
          label={BUG_REPORT.stepsLabel}
          placeholder={BUG_REPORT.stepsPlaceholder}
          value={steps}
          onChangeText={setSteps}
          maxLength={BUG_REPORT_MAX_CHARS}
          multiline
        />
        <Text style={styles.note}>{bugReportSends(CLIENT_VERSION_LABEL)}</Text>
      </FormStack>
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  note: muted(theme, textRole.paragraph),
}));
