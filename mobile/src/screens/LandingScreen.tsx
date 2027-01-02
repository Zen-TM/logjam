// First thing a fresh install shows, and the sign-in screen for the rest of the
// app's life. One screen, two states: the sign-in button, and the explainer
// that stands between "continue without an account" and actually doing it.
//
// It renders for both `chooser` and `signIn`. The only difference is which way
// out is offered: a fresh install can go on without an account, while a guest
// linking one (or a rejected session) goes back to where they came from.
//
// Under a Cognito issuer the screen signs in, signs up and resets a password
// itself (`AccountForms`, ADR 0045); under any other issuer it is one button to
// the provider's page.
//
// Load-bearing rather than decorative:
//
//  1. **The storage warning.** Guest data is on this phone and nowhere else —
//     `allowBackup: false` (app.json) means not even Android's cloud backup
//     holds a copy, which is the correct privacy posture and also means a lost
//     phone is total loss. It is a STATE here, not a card below the fold: by
//     the time someone has a season of trips recorded it is too late to
//     mention, so "continue without an account" shows it and asks again.
//  2. Sign-in errors arrive pre-mapped through `messageFromError` — never raw
//     text in the banner. A closed browser sheet is no error at all.
//
// Crash-report consent is asked once the user is inside Logjam GPS
// (`CrashReportConsent`, mounted from App.tsx), for a guest and a signed-in
// user alike.
import { useState } from "react";
import { Image, Text, View } from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { useAuth } from "../auth/useAuth";
import { radius, spacing, makeStyles, muted } from "../theme";
import { Button, ErrorBanner, FormScroll, FormStack } from "../ui";
import { AccountForms } from "./AccountForms";
import { t } from "@logjam/shared";

type Auth = ReturnType<typeof useAuth>;

export function LandingScreen({ auth }: { auth: Auth }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();

  // A guest LINKING an account is the only visitor with somewhere else to go,
  // so they get "Back"; everyone else can still go on without an account.
  // Not `auth.state === "chooser"`: this screen renders for `signIn` too, and
  // keying on the state would show a "Back" that goes to the screen it is
  // already on (see useAuth.offersGuestEntry).
  const offersGuest = auth.offersGuestEntry;
  const [mode, setMode] = useState<"signIn" | "guestExplainer">("signIn");

  return (
    <View style={styles.root}>
      <FormScroll
        contentStyle={[
          styles.scroll,
          { paddingBottom: insets.bottom + spacing(3) },
        ]}
      >
        <View style={styles.mark}>
          <Image
            source={require("../../assets/logo.png")}
            style={styles.logo}
            accessibilityIgnoresInvertColors
          />
          <Text style={styles.appTitle}>{t`Logjam`}</Text>
          <Text
            style={styles.tagline}
          >{t`Your private map and logbook for off-track trips.`}</Text>
        </View>

        {mode === "signIn" && auth.ownForms ? (
          <AccountForms
            auth={auth}
            offersGuest={offersGuest}
            onExplainGuest={() => setMode("guestExplainer")}
          />
        ) : mode === "signIn" ? (
          <SignInPanel
            auth={auth}
            offersGuest={offersGuest}
            onExplainGuest={() => setMode("guestExplainer")}
          />
        ) : (
          <GuestExplainer
            auth={auth}
            onBack={() => setMode("signIn")}
            onContinue={auth.chooseGuest}
          />
        )}
      </FormScroll>
    </View>
  );
}

function SignInPanel({
  auth,
  offersGuest,
  onExplainGuest,
}: {
  auth: Auth;
  offersGuest: boolean;
  onExplainGuest: () => void;
}) {
  const styles = useStyles();

  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    setSubmitting(true);
    await auth.signIn();
    setSubmitting(false);
  };

  return (
    <FormStack>
      {/* Directly above the submit it belongs to, not at the top of the
          screen — never at the top of the form (shared/DESIGN.md §11). */}
      {auth.error ? <ErrorBanner message={auth.error} /> : null}
      <Button
        label={t`Sign in or create an account`}
        onPress={submit}
        loading={submitting}
      />

      {/* Everything below the rule is deliberately quieter than Sign in. */}
      <View style={styles.secondary}>
        {offersGuest ? (
          <Button
            label={t`Continue without an account`}
            variant="ghost"
            onPress={onExplainGuest}
          />
        ) : (
          <Button
            label={t`Back`}
            variant="ghost"
            onPress={auth.backToChooser}
          />
        )}
      </View>
    </FormStack>
  );
}

function GuestExplainer({
  auth,
  onBack,
  onContinue,
}: {
  auth: Auth;
  onBack: () => void;
  /** Returns false when the choice could not be stored (auth.error says why). */
  onContinue: () => boolean;
}) {
  const styles = useStyles();

  return (
    <FormStack>
      <Text style={styles.heading}>{t`Without an account`}</Text>
      <Text
        style={styles.body}
      >{t`Everything you record stays on this phone and is never uploaded or backed up. If you lose the phone, it's gone. An account later keeps what you've already recorded.`}</Text>
      <Text
        style={styles.body}
      >{t`Sharing with friends and sharpened areas from Logjam Web need an account. Downloaded maps work without one.`}</Text>
      {/* "Continue anyway" is this panel's submit — a failure to store the
          choice belongs directly above it (shared/DESIGN.md §11). */}
      {auth.error ? <ErrorBanner message={auth.error} /> : null}
      <View style={styles.secondary}>
        <Button
          label={t`Continue anyway`}
          variant="outlineAccent"
          onPress={onContinue}
        />
        <Button label={t`Back to sign in`} variant="ghost" onPress={onBack} />
      </View>
    </FormStack>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  root: { flex: 1, backgroundColor: theme.page },
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: spacing(3),
  },
  mark: { alignItems: "center", gap: spacing(0.5) },
  // The app icon is a mark, not a wordmark: it carries its own dark ground, so
  // it needs the rounded-square crop the launcher gives it to stop reading as a
  // stray photo on the page.
  //
  // It is its OWN COPY of that file (assets/logo.png), not `assets/icon.png`,
  // and that is load-bearing rather than untidy: app.json claims icon.png as
  // the launcher icon, so the icon pipeline consumes it and expo-updates never
  // registers it in the embedded asset map. The drawable ships, the runtime
  // cannot resolve it, and the Image renders 88pt of nothing — which is
  // exactly what a release build did, silently, while debug was fine. Do not
  // "de-duplicate" these two files (LandingScreen.test.ts).
  logo: {
    width: 88,
    height: 88,
    borderRadius: radius.xl,
    marginBottom: spacing(1),
  },
  appTitle: { ...textRole.title, color: theme.text },
  tagline: {
    ...muted(theme, textRole.detail),
    textAlign: "center",
  },
  heading: { ...textRole.heading, color: theme.text },
  body: { ...muted(theme, textRole.paragraph) },
  secondary: { gap: spacing(0.5) },
}));
