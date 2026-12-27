// Reporting a bug without a GitHub account, drawn in LegalLinks' sheet. The API
// passes the report on and stores nothing (api/src/routes/bugReports.ts), so
// what is typed lives in this form and in the request, nowhere else.
import { useState } from "react";
import { Text } from "react-native";
import {
  BUG_REPORT,
  BUG_REPORT_MAX_CHARS,
  bugReportSends,
  messageFromError,
} from "@logjam/shared";

import { reportBug } from "../api/friends";
import { CLIENT_VERSION_LABEL } from "../config";
import { makeStyles, muted } from "../theme";
import {
  Button,
  ErrorBanner,
  FormStack,
  TextField,
  useReportDirty,
} from "../ui";

export function BugReportForm({
  onSent,
  onDirtyChange,
}: {
  /** The report was taken: the caller says thanks and closes. */
  onSent: () => void;
  /** Whether anything is typed, for the sheet's `discard`. */
  onDirtyChange: (dirty: boolean) => void;
}) {
  const styles = useStyles();
  const [what, setWhat] = useState("");
  const [steps, setSteps] = useState("");
  const [missing, setMissing] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useReportDirty(what.trim() !== "" || steps.trim() !== "", onDirtyChange);

  const send = () => {
    if (sending) return;
    if (!what.trim()) {
      setMissing(true);
      return;
    }
    setSending(true);
    setFailed(null);
    reportBug({
      surface: "gps",
      what: what.trim(),
      ...(steps.trim() ? { steps: steps.trim() } : {}),
      version: CLIENT_VERSION_LABEL,
    })
      .then(onSent)
      .catch((err: unknown) => {
        console.error(err);
        setFailed(messageFromError(err, BUG_REPORT.failed));
        setSending(false);
      });
  };

  return (
    <FormStack>
      <Text style={styles.about}>{BUG_REPORT.intro}</Text>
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
      <Text style={styles.about}>{bugReportSends(CLIENT_VERSION_LABEL)}</Text>
      {failed ? <ErrorBanner message={failed} /> : null}
      <Button
        label={BUG_REPORT.send}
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
