// Account — "who am I on this service, and what am I using of it?"
//
// The two quota meters ARE the question this screen exists for, so unlike the
// Saved tab (where storage is context) they get real weight here (shared/DESIGN.md §2,
// §4). Everything else is the sign-in identity and the two irreversible things:
// signing out (which drops unsynced work — the confirmation lives in App.tsx)
// and deleting the account.
//
// One sheet, four modes (shared/DESIGN.md §6 — never a second sheet): rename, change email
// (two-step, the code goes to the new address), and delete.
//
// PRIVACY: username, email, byte counts and tile counts. The email appears here
// and nowhere else in Logjam GPS — friend search and lists are username-only, per
// the privacy conventions (AGENTS.md).
import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import {
  abandonConfirm,
  ACCOUNT,
  ACCOUNT_DELETE_BODY,
  contractSectionKeys,
  deleteAccountPhraseLabel,
  deleteAccountPhraseMatches,
  formatCredits,
  formatCreditsOf,
  confirmEmailChange,
  messageFromError,
  requestEmailChange,
  hasCognitoAccount,
  type SectionKeysOn,
  formatDayMonth,
  localDay,
  rich,
  t,
} from "@logjam/shared";

import type { SignOutHandler } from "../offline/signOutConfirm";
import { apiFetch } from "../api/apiFetch";
import { fetchCurrentUser, useApiQuery } from "../api/queries";
import type { TUser } from "../api/types";
import { useAccountState } from "../auth/AccountStateContext";
import { deleteAccountEverywhere } from "../auth/deleteAccount";
import { getSession } from "../auth/oidcSession";
import { capabilityRowProps, changeEmailRowProps } from "../auth/capabilities";
import { CLIENT_VERSION_LABEL, config } from "../config";
import { LegalLinks } from "./LegalLinks";
import { formatBytes } from "../format";
import { useConnectivity } from "../map/connectivity";
import { countLocalEntities, type LocalEntityCounts } from "../sync/syncDb";
import { describeLocalData, linkConfirmationMessage } from "./linkAccountCopy";
import { spacing, makeStyles, useTheme, useHues, muted } from "../theme";
import {
  BottomSheet,
  Button,
  Meter,
  confirm,
  ErrorBanner,
  ErrorState,
  Hero,
  IconButton,
  LoadingState,
  Rich,
  Row,
  ScreenScroll,
  SectionHeader,
  TextField,
  Toast,
  useReportDirty,
  type ToastMessage,
} from "../ui";

const copy = ACCOUNT.copy;

/**
 * The Account screen for a guest: what's on this phone, what an account would
 * add, and the way to get one.
 *
 * The confirmation before handing off to the sign-in flow is the load-bearing
 * part. Linking merges this device's data into whichever account is signed in
 * to, through the ordinary outbox flush, and there is no unlink — so the user
 * is told the counts and the irreversibility BEFORE they reach a password
 * field, not after.
 */
function GuestAccountScreen({
  onBack,
  backLabel,
}: {
  onBack: () => void;
  backLabel: string;
}) {
  const styles = useStyles();

  const { linkAccount } = useAccountState();
  const [counts, setCounts] = useState<LocalEntityCounts | null>(null);

  useEffect(() => {
    let cancelled = false;
    countLocalEntities()
      .then((result) => {
        if (!cancelled) setCounts(result);
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, []);

  const startLinking = async () => {
    const message = counts ? linkConfirmationMessage(counts) : null;
    // Nothing recorded yet — there is nothing to warn about, so don't make
    // them dismiss a dialog about their zero places.
    if (!message) {
      linkAccount();
      return;
    }
    const ok = await confirm({
      confirmTitle: t`Add this phone's data to an account?`,
      confirmBody: message,
      confirmLabel: t`Continue`,
      tone: "filled",
    });
    if (ok) linkAccount();
  };

  const summary = counts ? describeLocalData(counts) : null;

  return (
    <View style={styles.root}>
      <Hero title={t`No account`} onBack={onBack} backLabel={backLabel}>
        <Text style={styles.email}>
          {summary
            ? t`${summary} on this phone`
            : t`Everything you record stays on this phone`}
        </Text>
      </Hero>

      <ScreenScroll padded={false} contentStyle={styles.body}>
        <SectionHeader title={t`With an account`} />
        <Row
          icon="sync"
          title={t`Backed up`}
          subtitle={t`Your places and trips survive a lost phone`}
        />
        <Row
          icon="friends"
          title={t`Sharing`}
          subtitle={t`Share individual places with friends`}
        />
        <Row
          icon="lidar"
          title={t`Sharpened areas`}
          subtitle={t`Save the areas you sharpen on Logjam Web`}
        />

        <SectionHeader title={t`Get an account`} />
        <Button
          label={t`Sign in or create an account`}
          icon="addFriend"
          onPress={startLinking}
        />
        <Text
          style={styles.guestNote}
        >{t`What's on this phone comes with you. It can't be undone — there's no way to un-upload it.`}</Text>

        <Text style={styles.version}>{CLIENT_VERSION_LABEL}</Text>
        <LegalLinks />
      </ScreenScroll>
    </View>
  );
}

function updateUsername(username: string): Promise<TUser> {
  return apiFetch<TUser>("/users/me", { method: "PATCH", body: { username } });
}

// Change email and sign out everywhere are Cognito's own calls: another
// provider has neither, so its users don't see them.
const COGNITO_ACCOUNT = hasCognitoAccount(config.authMode, config.oidcIssuer);

type SheetMode = "closed" | "username" | "email" | "delete";

const SHEET_TITLE: Record<Exclude<SheetMode, "closed">, string> = {
  username: copy.changeUsername,
  email: copy.changeEmail,
  delete: copy.deleteAccount,
};

export function AccountScreen({
  onBack,
  backLabel,
  onSignOut,
}: {
  onBack: () => void;
  backLabel: string;
  onSignOut: SignOutHandler;
}) {
  const { accountState } = useAccountState();
  // A guest has no account record, no quotas and nothing to sign out of, so
  // this is a different screen rather than the same one with everything
  // disabled — the whole point of it is the way IN.
  if (accountState === "guest")
    return <GuestAccountScreen onBack={onBack} backLabel={backLabel} />;
  return (
    <LinkedAccountScreen
      onBack={onBack}
      backLabel={backLabel}
      onSignOut={onSignOut}
    />
  );
}

function LinkedAccountScreen({
  onBack,
  backLabel,
  onSignOut,
}: {
  onBack: () => void;
  backLabel: string;
  onSignOut: SignOutHandler;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  const query = useApiQuery(fetchCurrentUser, t`Couldn't load your account.`);
  const online = useConnectivity() === "online";
  const [sheet, setSheet] = useState<SheetMode>("closed");
  const [formDirty, setFormDirty] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );

  if (query.loading && !query.data) return <LoadingState />;
  if (!query.data) {
    return (
      <ErrorState
        message={query.error ?? t`Couldn't load your account.`}
        onRetry={query.refetch}
      />
    );
  }
  const user = query.data;

  const creditsResetLabel = user.monthlyComputeResetAt
    ? formatDayMonth(localDay(new Date(user.monthlyComputeResetAt)))
    : null;

  // Exhaustive by type: a section the contract names and this screen does not
  // draw, or the reverse, fails `tsc` (`ACCOUNT`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof ACCOUNT, "gps">,
    () => ReactNode
  > = {
    hero: () => (
      <Hero
        title={user.username}
        onBack={onBack}
        backLabel={backLabel}
        actions={
          <IconButton
            icon="edit"
            accessibilityLabel={copy.changeUsername}
            color={theme.accent}
            filled
            onPress={() => setSheet("username")}
          />
        }
      >
        <Text style={styles.email}>{user.email}</Text>
      </Hero>
    ),
    storage: () => (
      <>
        {/* Two quotas, same shape. `total` on a one-segment bar is exactly the
            "used vs capacity" case Meter's remainder track is for. */}
        <SectionHeader title={copy.storage} />
        <Meter
          segments={[
            {
              label: t`Used`,
              value: user.storageUsedBytes,
              hue: theme.accent,
              display: formatBytes(user.storageUsedBytes),
            },
          ]}
          total={user.storageQuotaBytes}
          legend={false}
        />
        <Text style={styles.meterLabel}>
          <Rich
            parts={rich`${formatBytes(user.storageUsedBytes)} of ${formatBytes(user.storageQuotaBytes)}<hint> · ${copy.storageHint}</hint>`}
            tags={{
              hint: (text) => <Text style={styles.meterHint}>{text}</Text>,
            }}
          />
        </Text>
      </>
    ),
    credits: () => (
      <>
        <SectionHeader title={copy.credits} />
        <Meter
          segments={[
            {
              label: t`Used`,
              value: user.monthlyComputeUsage,
              hue: assetHue.overlay,
              display: formatCredits(user.monthlyComputeUsage),
            },
          ]}
          total={user.monthlyComputeCredits}
          legend={false}
        />
        <Text style={styles.meterLabel}>
          {creditsResetLabel ? (
            <Rich
              parts={rich`${formatCreditsOf(user.monthlyComputeUsage, user.monthlyComputeCredits)}<hint> · resets ${creditsResetLabel} · ${copy.creditsHint}</hint>`}
              tags={{
                hint: (text) => <Text style={styles.meterHint}>{text}</Text>,
              }}
            />
          ) : (
            <Rich
              parts={rich`${formatCreditsOf(user.monthlyComputeUsage, user.monthlyComputeCredits)}<hint> · ${copy.creditsHint}</hint>`}
              tags={{
                hint: (text) => <Text style={styles.meterHint}>{text}</Text>,
              }}
            />
          )}
        </Text>
      </>
    ),
    // Friends lives on More; the Email row is all that belongs under Sign-in.
    signIn: () =>
      COGNITO_ACCOUNT ? (
        <>
          <SectionHeader title={copy.signIn} />
          <Row
            icon="email"
            title={copy.email}
            subtitle={online ? user.email : undefined}
            {...changeEmailRowProps(online, config.authMode)}
            onPress={() => setSheet("email")}
            chevron
          />
        </>
      ) : null,
    leaving: () => (
      <>
        <SectionHeader title={copy.leaving} />
        <Button
          label={copy.signOut}
          variant="outlineAccent"
          icon="signOut"
          onPress={() => onSignOut()}
        />
        {COGNITO_ACCOUNT ? (
          <Button
            label={copy.signOutEverywhere}
            variant="outlineAccent"
            icon="signOut"
            disabled={!online}
            disabledReason={t`Needs a connection`}
            onPress={() => onSignOut({ everywhere: true })}
          />
        ) : null}
        <Row
          icon="delete"
          hue={theme.warning}
          title={copy.deleteAccount}
          {...capabilityRowProps("serverPrefs", "linked", online)}
          onPress={() => setSheet("delete")}
        />
      </>
    ),
    footer: () => (
      <>
        <Text style={styles.version}>{CLIENT_VERSION_LABEL}</Text>
        <LegalLinks />
      </>
    ),
  };
  const keys = contractSectionKeys(ACCOUNT, "gps");

  return (
    <View style={styles.root}>
      {sections.hero()}

      <ScreenScroll padded={false} contentStyle={styles.body}>
        {keys
          .filter((key) => key !== "hero")
          .map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
      </ScreenScroll>

      <BottomSheet
        visible={sheet !== "closed"}
        // The username and the email are typed; the delete phrase is the
        // confirmation itself, not work.
        discard={
          formDirty && (sheet === "username" || sheet === "email")
            ? abandonConfirm(sheet, false)
            : null
        }
        onClose={() => setSheet("closed")}
        title={sheet === "closed" ? "" : SHEET_TITLE[sheet]}
      >
        {sheet === "username" ? (
          <UsernameForm
            current={user.username}
            onDirtyChange={setFormDirty}
            onSaved={() => {
              query.refetch();
              setSheet("closed");
              notify(t`Username updated.`);
            }}
          />
        ) : null}
        {sheet === "email" ? (
          <EmailForm
            current={user.email}
            onDirtyChange={setFormDirty}
            onSaved={() => {
              query.refetch();
              setSheet("closed");
              notify(t`Email updated.`);
            }}
          />
        ) : null}
        {sheet === "delete" ? (
          <DeleteAccountForm
            username={user.username}
            onDeleted={() => onSignOut({ accountDeleted: true })}
          />
        ) : null}
      </BottomSheet>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

function UsernameForm({
  current,
  onSaved,
  onDirtyChange,
}: {
  current: string;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const styles = useStyles();

  const [value, setValue] = useState(current);
  useReportDirty(value !== current, onDirtyChange);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(async () => {
    const trimmed = value.trim();
    // Empty is a requirement, shown on submit (shared/DESIGN.md §11); unchanged is not
    // an error at all, just nothing to do.
    if (!trimmed) {
      setError(t`Enter a username.`);
      return;
    }
    if (trimmed === current) return;
    setSaving(true);
    setError(null);
    try {
      await updateUsername(trimmed);
      onSaved();
    } catch (err) {
      console.error(err);
      // The server's own 409 text ("Username already taken") is worth showing,
      // which is what messageFromError prefers when the API supplies one —
      // and it's this one field's problem, so it renders under it (shared/DESIGN.md §11).
      setError(messageFromError(err, t`Couldn't save that username.`));
    } finally {
      setSaving(false);
    }
  }, [current, onSaved, value]);

  return (
    <View style={styles.form}>
      <TextField
        label={t`Username`}
        value={value}
        onChangeText={(text) => {
          setValue(text);
          setError(null);
        }}
        autoCapitalize="none"
        error={error}
      />
      <Text
        style={styles.formHint}
      >{t`Friends search this name when they share a place with you.`}</Text>
      <Button
        label={t`Save username`}
        icon="done"
        loading={saving}
        onPress={() => void save()}
      />
    </View>
  );
}

const issuer = (): string => config.oidcIssuer ?? "";

async function accessToken(): Promise<string> {
  const session = await getSession();
  if (!session) throw new Error("No auth session");
  return session.accessToken;
}

/**
 * Two steps, because Cognito owns the email and verifies it: request the change,
 * then confirm with the code sent to the NEW address. The step is state, not a
 * second sheet.
 */
function EmailForm({
  current,
  onSaved,
  onDirtyChange,
}: {
  current: string;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const styles = useStyles();

  const [step, setStep] = useState<"request" | "confirm">("request");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  useReportDirty(email !== "" || code !== "", onDirtyChange);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = useCallback(async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setError(t`Enter a new email.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestEmailChange(issuer(), await accessToken(), trimmed);
      setStep("confirm");
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't start the email change.`));
    } finally {
      setBusy(false);
    }
  }, [email]);

  const confirm = useCallback(async () => {
    const trimmed = code.trim();
    if (!trimmed) {
      setError(t`Enter the code we sent you.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await confirmEmailChange(issuer(), await accessToken(), trimmed);
      onSaved();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`That code didn't work.`));
    } finally {
      setBusy(false);
    }
  }, [code, onSaved]);

  if (step === "confirm") {
    return (
      <View style={styles.form}>
        <Text
          style={styles.formHint}
        >{t`We sent a code to ${email.trim()}. Enter it to finish the change.`}</Text>
        <TextField
          label={copy.verificationCode}
          value={code}
          onChangeText={(text) => {
            setCode(text);
            setError(null);
          }}
          keyboardType="number-pad"
          error={error}
        />
        <Button
          label={copy.confirmEmail}
          icon="done"
          loading={busy}
          onPress={() => void confirm()}
        />
      </View>
    );
  }

  return (
    <View style={styles.form}>
      <Text style={styles.formHint}>{t`Signed in with ${current}.`}</Text>
      <TextField
        label={copy.newEmail}
        value={email}
        onChangeText={(text) => {
          setEmail(text);
          setError(null);
        }}
        autoCapitalize="none"
        keyboardType="email-address"
        error={error}
      />
      <Button
        label={copy.sendCode}
        icon="email"
        loading={busy}
        onPress={() => void request()}
      />
    </View>
  );
}

/**
 * Deletion confirms by typing the username, which is the web's bar and a higher
 * one than an Alert: the sheet can carry the whole consequence in readable copy,
 * where an Android Alert would ellipsise it (shared/DESIGN.md §7 — consequence copy belongs in the
 * dialog, and here the sheet IS the dialog). No second Alert on top; the typing
 * is the confirmation.
 */
function DeleteAccountForm({
  username,
  onDeleted,
}: {
  username: string;
  onDeleted: () => void;
}) {
  const styles = useStyles();

  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = deleteAccountPhraseMatches(typed, username);

  const run = useCallback(async () => {
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAccountEverywhere();
      // Sign-out is also what wipes this device's mirror and outbox.
      onDeleted();
    } catch (err) {
      console.error(err);
      setError(messageFromError(err, t`Couldn't delete your account.`));
      setBusy(false);
    }
  }, [matches, onDeleted]);

  return (
    <View style={styles.form}>
      <Text style={styles.formHint}>{ACCOUNT_DELETE_BODY}</Text>
      <TextField
        label={deleteAccountPhraseLabel(username)}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="none"
      />
      {error ? <ErrorBanner message={error} /> : null}
      <Button
        label={t`Delete my account`}
        icon="delete"
        variant="outlineAccent"
        loading={busy}
        disabled={!matches}
        disabledReason={t`Type the phrase above first`}
        onPress={() => void run()}
      />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  email: { ...muted(theme, textRole.detail) },
  body: { padding: spacing(2), gap: spacing(1), paddingBottom: spacing(4) },
  meterLabel: { ...textRole.detail, color: theme.text },
  meterHint: { color: theme.textMuted },
  form: { gap: spacing(1.5) },
  formHint: { ...muted(theme, textRole.detail) },
  version: {
    ...muted(theme, textRole.meta),
    paddingTop: spacing(1),
  },
  guestNote: { ...muted(theme, textRole.paragraph) },
}));
