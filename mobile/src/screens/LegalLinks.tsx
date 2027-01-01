import { useState } from "react";
import { View } from "react-native";

import {
  ACCOUNT_FOOTER_LINKS,
  BUG_REPORT,
  BUG_REPORT_MAILTO,
  DOCS_URL,
  type AccountFooterLinkId,
} from "@logjam/shared";

import { useAccountState } from "../auth/AccountStateContext";
import { capabilityStatus } from "../auth/capabilities";
import {
  PRIVACY_POLICY_URL,
  TERMS_URL,
  openLegalDocument,
} from "../legalLinks";
import { BugReportSheet } from "../safety/BugReportSheet";
import { spacing, makeStyles } from "../theme";
import { TextLink, Toast, type ToastMessage } from "../ui";

// Typed by id, so a link added to the Account contract has to be given a
// destination here.
const URLS: Record<AccountFooterLinkId, string> = {
  help: DOCS_URL,
  terms: TERMS_URL,
  privacy: PRIVACY_POLICY_URL,
  reportBug: BUG_REPORT_MAILTO,
};

/**
 * Help, Terms, Privacy and Report a bug, as Logjam Web's footer has them.
 * Report a bug is a form for a linked account and an email for a guest, who
 * sends our API nothing (ADR 0007).
 */
export function LegalLinks() {
  const styles = useStyles();
  const { accountState } = useAccountState();
  // Asked as if online: with no signal the form opens and says what it needs.
  const hasForm =
    capabilityStatus("bugReport", accountState, true).status === "available";
  const [reporting, setReporting] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  return (
    <>
      <View style={styles.row}>
        {ACCOUNT_FOOTER_LINKS.map(({ id, label }) => (
          <TextLink
            key={id}
            label={label}
            onPress={() => {
              if (id === "reportBug" && hasForm) setReporting(true);
              else openLegalDocument(URLS[id]);
            }}
          />
        ))}
      </View>
      <BugReportSheet
        visible={reporting}
        onClose={() => setReporting(false)}
        onSent={() =>
          setToast({ text: BUG_REPORT.thanks, tone: "done", nonce: Date.now() })
        }
      />
      <Toast message={toast} onDismissed={() => setToast(null)} />
    </>
  );
}

const useStyles = makeStyles(() => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: spacing(1),
  },
}));
