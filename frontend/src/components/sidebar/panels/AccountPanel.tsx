import { Fragment, useId, useState, type ReactNode } from "react";
import {
  ACCOUNT,
  contractSectionKeys,
  formatCreditsOf,
  SIGN_OUT_EVERYWHERE_BODY,
  SIGN_OUT_EVERYWHERE_FAILED,
  type SectionKeysOn,
  formatDayMonth,
  localDay,
  rich,
  t,
} from "@logjam/shared";

import {
  updateUsername,
  exportUserData,
  type TUser,
} from "../../../placeUtils";
import { signOut, signOutEverywhere } from "../../../useAuth";
import { hasCognitoAccount } from "../../../auth/oidc";
import BugReportDialog from "../../dialogs/BugReportDialog";
import DeleteAccountDialog from "../../dialogs/DeleteAccountDialog";
import ChangeEmailDialog from "../../dialogs/ChangeEmailDialog";
import { useToast } from "../../feedback/ToastProvider";
import { messageFromError } from "../../../errors/messageFromError";
import {
  Button,
  Dialog,
  Hero,
  IconButton,
  IconTile,
  ProgressBar,
  Row,
  SectionHeader,
  TextField,
  ErrorBanner,
  LoadingState,
} from "../../../ui";
import { Rich } from "../../../ui/rich";
import Footer from "../../Footer";
import classes from "./AccountPanel.module.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Percent used, clamped: a quota can be exceeded, and a bar past its end reads
 *  as a broken bar rather than as an over-quota account. */
function percentUsed(used: number, quota: number): number {
  if (quota <= 0) return 0;
  return Math.min(100, (used / quota) * 100);
}

/**
 * Account — "who am I here, and what am I using of it?" (shared/DESIGN.md §2).
 *
 * The two quota meters ARE the question, so they lead. Everything else is the
 * sign-in identity and the two irreversible things: signing out and deleting
 * the account. The same shape as Logjam GPS's Account screen, which is where
 * the section order comes from.
 *
 * PRIVACY: username, email and byte counts. The email appears here and nowhere
 * else — friend search and lists are username-only (api/src/__tests__/friends.test.ts).
 */
const copy = ACCOUNT.copy;

function AccountPanel({
  currentUser,
  error,
  onRetry,
  onUserSaved,
}: {
  currentUser: TUser | null;
  /** The user record's own fetch failed. The page cannot answer its question
   *  without that row, so this replaces the loading state rather than sitting
   *  beside it — otherwise "Loading…" is what a user sees for good. */
  error: string | null;
  onRetry: () => void;
  onUserSaved: (user: TUser) => void;
}) {
  const toast = useToast();
  const [username, setUsername] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [reportingBug, setReportingBug] = useState(false);
  const [changeEmailOpen, setChangeEmailOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [signOutEverywhereOpen, setSignOutEverywhereOpen] = useState(false);
  const [signingOutEverywhere, setSigningOutEverywhere] = useState(false);

  // Seeded from the signed-in user, during render, each time that changes.
  // `null` until the first render has done so.
  const userId = currentUser?.id;
  const [seededFor, setSeededFor] = useState<string | undefined | null>(null);
  if (userId !== seededFor) {
    setSeededFor(userId);
    if (currentUser) {
      setUsername(currentUser.username);
      setEmail(currentUser.email);
    }
  }

  async function handleSignOutEverywhere() {
    setSigningOutEverywhere(true);
    try {
      await signOutEverywhere();
    } catch (err) {
      console.error(err);
      toast.error(SIGN_OUT_EVERYWHERE_FAILED);
      setSigningOutEverywhere(false);
      setSignOutEverywhereOpen(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      const blob = await exportUserData();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `logjam-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.done(
        t`Your data was downloaded as a JSON file. Photos and videos aren't in it.`,
      );
    } catch (err) {
      console.error(err);
      toast.error(
        messageFromError(err, t`Couldn't download your data. Try again.`),
      );
    } finally {
      setExporting(false);
    }
  }

  const creditsResetLabel = currentUser?.monthlyComputeResetAt
    ? formatDayMonth(localDay(new Date(currentUser.monthlyComputeResetAt)))
    : null;

  const credits = currentUser
    ? formatCreditsOf(
        currentUser.monthlyComputeUsage,
        currentUser.monthlyComputeCredits,
      )
    : "";

  // Exhaustive by type: a section the contract names and this panel does not
  // draw, or the reverse, fails `tsc` (`ACCOUNT`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof ACCOUNT, "web">,
    () => ReactNode
  > = {
    hero: () => (
      <Hero
        title={username ?? t`Account`}
        actions={
          username !== null && (
            <IconButton
              icon="edit"
              label={copy.changeUsername}
              onClick={() => setRenameOpen(true)}
            />
          )
        }
      />
    ),
    storage: () =>
      currentUser ? (
        <>
          <SectionHeader title={copy.storage} />
          <ProgressBar
            label={t`Storage used`}
            value={percentUsed(
              currentUser.storageUsedBytes,
              currentUser.storageQuotaBytes,
            )}
          />
          <p className={classes.meterLabel}>
            {t`${formatBytes(currentUser.storageUsedBytes)} of ${formatBytes(currentUser.storageQuotaBytes)}`}
            <span className={classes.meterHint}> · {copy.storageHint}</span>
          </p>
        </>
      ) : null,
    credits: () =>
      currentUser ? (
        <>
          <SectionHeader title={copy.credits} />
          <ProgressBar
            label={t`Processing credits used`}
            value={percentUsed(
              currentUser.monthlyComputeUsage,
              currentUser.monthlyComputeCredits,
            )}
          />
          <p className={classes.meterLabel}>
            <Rich
              parts={
                creditsResetLabel
                  ? rich`${credits} <hint>· resets ${creditsResetLabel} · ${copy.creditsHint}</hint>`
                  : rich`${credits} <hint>· ${copy.creditsHint}</hint>`
              }
              tags={{
                hint: (text) => (
                  <span className={classes.meterHint}>{text}</span>
                ),
              }}
            />
          </p>
        </>
      ) : null,
    signIn: () =>
      currentUser ? (
        <>
          <SectionHeader title={copy.signIn} />
          {/* The pencil, not the card: a whole row that opens something is
                      how this page moves BETWEEN places, and this one edits a value
                      in place. The same verb, the same glyph and the same position
                      as the username's, two rows above it. */}
          <Row
            leading={<IconTile icon="email" hue="var(--color-accent)" />}
            title={copy.email}
            subtitle={email ?? undefined}
            trailing={
              // Cognito's own call; other providers manage the address on
              // their own page.
              hasCognitoAccount() ? (
                <IconButton
                  icon="edit"
                  label={copy.changeEmail}
                  onClick={() => setChangeEmailOpen(true)}
                />
              ) : undefined
            }
          />
        </>
      ) : null,
    yourData: () =>
      currentUser ? (
        <>
          <SectionHeader title={copy.yourData} />
          <Button
            variant="outline"
            icon="download"
            busy={exporting}
            onClick={handleExport}
          >{t`Download my data`}</Button>
          <p
            className={classes.state}
          >{t`A JSON file of your places, trips and shares for this account. Photos and videos aren't in it, so it isn't a full backup.`}</p>
        </>
      ) : null,
    leaving: () =>
      currentUser ? (
        <>
          <SectionHeader title={copy.leaving} />
          <Button variant="outline" icon="signOut" onClick={signOut}>
            {copy.signOut}
          </Button>
          {hasCognitoAccount() && (
            <Button
              variant="outline"
              icon="signOut"
              onClick={() => setSignOutEverywhereOpen(true)}
            >
              {copy.signOutEverywhere}
            </Button>
          )}
          <Row
            leading={<IconTile icon="delete" hue="var(--color-accent)" />}
            title={copy.deleteAccount}
            onOpen={() => setDeleteAccountOpen(true)}
          />
        </>
      ) : null,
    footer: () => <Footer onReportBug={() => setReportingBug(true)} />,
  };
  const keys = contractSectionKeys(ACCOUNT, "web");

  return (
    <div className={classes.root}>
      {sections.hero()}

      <div className={classes.body}>
        {!currentUser ? (
          error ? (
            <ErrorBanner message={error} onRetry={onRetry} />
          ) : (
            <LoadingState />
          )
        ) : null}
        {keys
          .filter((key) => key !== "hero")
          .map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
      </div>

      {username !== null && (
        <>
          <UsernameDialog
            open={renameOpen}
            current={username}
            onClose={() => setRenameOpen(false)}
            onSaved={(user) => {
              setUsername(user.username);
              onUserSaved(user);
              setRenameOpen(false);
            }}
          />
          <DeleteAccountDialog
            open={deleteAccountOpen}
            onClose={() => setDeleteAccountOpen(false)}
            username={username}
            onDeleted={signOut}
          />
        </>
      )}
      <Dialog
        open={signOutEverywhereOpen}
        title={copy.signOutEverywhere}
        onClose={() => setSignOutEverywhereOpen(false)}
        dismissible={!signingOutEverywhere}
        footer={
          <>
            <Button
              onClick={() => setSignOutEverywhereOpen(false)}
              disabled={signingOutEverywhere}
              disabledReason={t`Signing out…`}
            >{t`Cancel`}</Button>
            <Button
              variant="filled"
              busy={signingOutEverywhere}
              onClick={handleSignOutEverywhere}
            >
              {copy.signOutEverywhere}
            </Button>
          </>
        }
      >
        {SIGN_OUT_EVERYWHERE_BODY}
      </Dialog>
      <BugReportDialog
        open={reportingBug}
        onClose={() => setReportingBug(false)}
      />
      <ChangeEmailDialog
        open={changeEmailOpen}
        onClose={() => setChangeEmailOpen(false)}
        onSuccess={(newEmail) => setEmail(newEmail)}
        currentEmail={email ?? ""}
      />
    </div>
  );
}

/** Renaming yourself. A dialog rather than an inline field: the one line under
 *  it — that this is the name friends search — is what makes the choice, and it
 *  has nowhere to live on a hero. */
function UsernameDialog({
  open,
  current,
  onClose,
  onSaved,
}: {
  open: boolean;
  current: string;
  onClose: () => void;
  onSaved: (user: TUser) => void;
}) {
  return open ? (
    <UsernameForm current={current} onClose={onClose} onSaved={onSaved} />
  ) : null;
}

function UsernameForm({
  current,
  onClose,
  onSaved,
}: {
  current: string;
  onClose: () => void;
  onSaved: (user: TUser) => void;
}) {
  const formId = useId();
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmed = value.trim();
    // Empty is a requirement, reported on submit (shared/DESIGN.md §11); unchanged is
    // not an error at all, just nothing to do.
    if (!trimmed) {
      setError(t`Enter a username.`);
      return;
    }
    if (trimmed === current) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await updateUsername(trimmed);
      onSaved(updated);
    } catch (err) {
      console.error(err);
      // The server's own 409 text ("Username already taken") is worth showing,
      // which is what messageFromError prefers when the API supplies one.
      setError(messageFromError(err, t`Couldn't save that username.`));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      title={t`Change username`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button
            onClick={onClose}
            disabled={saving}
            disabledReason={t`Saving…`}
          >{t`Cancel`}</Button>
          <Button
            type="submit"
            form={formId}
            variant="filled"
            busy={saving}
          >{t`Save`}</Button>
        </>
      }
    >
      <form
        id={formId}
        className={classes.form}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <TextField
          label={t`Username`}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError(null);
          }}
          hint={t`Friends search this name when they share a place with you.`}
          maxLength={32}
          disabled={saving}
          data-autofocus
        />
        {error && <ErrorBanner message={error} />}
      </form>
    </Dialog>
  );
}

export default AccountPanel;
