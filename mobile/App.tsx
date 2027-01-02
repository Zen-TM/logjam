import { useEffect, useState } from "react";
import {
  Alert,
  AppState,
  Linking,
  Platform,
  StatusBar,
  Text,
} from "react-native";
import Constants from "expo-constants";
import { NavigationBar } from "@zoontek/react-native-navigation-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { ACCOUNT, SIGN_OUT_EVERYWHERE_FAILED, t } from "@logjam/shared";

import { CLIENT_VERSION } from "./src/config";
import { useMinVersionGate } from "./src/useMinVersionGate";
import { storeListingUrl } from "./src/version";
import {
  assertCanSignOutEverywhere,
  signOutEverywhereAtProvider,
} from "./src/auth/oidcSession";
import { runSignOut } from "./src/auth/signOutSequence";
import { mountsAppShell, useAuth } from "./src/auth/useAuth";
import { scheduleUpdateCheck } from "./src/dailyUpdateCheck";
import { requestSync } from "./src/sync/syncEngine";
import { isReachableNow } from "./src/map/connectivity";
import { countSignOutLosses } from "./src/offline/signOutCounts";
import {
  signOutConfirm,
  signOutConfirmBody,
  type SignOutConfirm,
} from "./src/offline/signOutConfirm";
import { wipeAllLocalData } from "./src/offline/wipeLocalData";
import { reportWipeFailure } from "./src/sentry/reportWipeFailure";
import { unregisterPushNotifications } from "./src/notifications/pushRegistration";
import { LandingScreen } from "./src/screens/LandingScreen";
import { CrashReportConsent } from "./src/screens/CrashReportConsent";
import { AppShell, dropPendingNotificationTap } from "./src/AppShell";
import { AppLockGate } from "./src/offline/AppLockGate";
import { applyScreenCapturePolicy } from "./src/offline/appLockPreference";
import { excludeLocalDataFromBackup } from "./src/offline/localStores";
import { dropRetiredSaves } from "./src/offline/retiredSaves";
import { Button, LoadingState } from "./src/ui";
import { makeStyles, muted, spacing, useThemeMode } from "./src/theme";

// The blocked build's only way out. The rule itself — Android only,
// from app.json's package id, https so it resolves without the Play app — is
// `storeListingUrl` in ./src/version, pure and tested, because mobile/ has no
// React Native test environment and a rule inside a component is a rule nothing
// can run. This file keeps only the platform values it is fed.
const storeUrl = storeListingUrl({
  os: Platform.OS,
  androidPackage: Constants.expoConfig?.android?.package,
});

type SignOutChoice = "cancel" | "syncFirst" | "signOut";

function askSignOut(confirm: SignOutConfirm): Promise<SignOutChoice> {
  return new Promise((resolve) => {
    Alert.alert(
      confirm.title,
      signOutConfirmBody(confirm),
      [
        {
          text: t`Cancel`,
          style: "cancel",
          onPress: () => resolve("cancel"),
        },
        ...(confirm.canSyncFirst
          ? [{ text: t`Sync first`, onPress: () => resolve("syncFirst") }]
          : []),
        {
          text: t`Sign out`,
          style: "destructive" as const,
          onPress: () => resolve("signOut"),
        },
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    );
  });
}

/**
 * True when the user chose Sign out.
 * "Sync first" runs a sync and asks again with the counts as they now are.
 */
async function confirmSignOut(everywhere: boolean): Promise<boolean> {
  for (;;) {
    const confirm = signOutConfirm(
      await countSignOutLosses(),
      await isReachableNow(),
      everywhere,
    );
    const choice = await askSignOut(confirm);
    if (choice === "syncFirst") {
      await requestSync().catch(console.error);
      continue;
    }
    return choice === "signOut";
  }
}

// React Native's edge-to-edge (edgeToEdgeEnabled, which the prebuild template sets)
// draws the app behind BOTH system bars, so each needs light icons on a dark
// theme: StatusBar only styles the top one, which left the gesture area a
// black strip below the tab bar.
function SystemBars({
  barStyle,
}: {
  barStyle: "light-content" | "dark-content";
}) {
  return (
    <>
      <StatusBar barStyle={barStyle} />
      <NavigationBar barStyle={barStyle} />
    </>
  );
}

export default function App() {
  const styles = useStyles();
  const systemBarStyle =
    useThemeMode() === "dark" ? "light-content" : "dark-content";

  const minVersionGate = useMinVersionGate();
  const auth = useAuth();

  // Two process-scoped privacy settings that have to be re-applied on every
  // launch because neither survives one: FLAG_SECURE (follows the app-lock
  // preference — see applyScreenCapturePolicy) and the iOS backup exclusion
  // on the documents tree (a no-op on Android, which has allowBackup=false).
  useEffect(() => {
    void applyScreenCapturePolicy().catch(console.error);
    void excludeLocalDataFromBackup().catch(console.error);
  }, []);

  // SIX Maps Base Map saves still on this phone.
  useEffect(() => {
    void dropRetiredSaves();
  }, []);

  // An OTA update, at most once a day; it applies on the next cold launch.
  useEffect(() => scheduleUpdateCheck(), []);

  // The hard block is for a build that is too old AND on a
  // connection where the update is free and to hand. Everything else shows the
  // same screen with a way past it and keeps working — a dead app in a place
  // holds the user's offline maps and their in-progress track hostage to a Play
  // Store they may have no way to reach.
  const upgradeEnforcement =
    minVersionGate.status === "upgradeRequired"
      ? minVersionGate.enforcement
      : "none";
  const openStore = storeUrl
    ? () => {
        void Linking.openURL(storeUrl).catch(console.error);
      }
    : undefined;

  // The warn screen is the same screen as the block, plus a way past it, and
  // the way past lasts only until the app is next foregrounded. Not sticky on
  // purpose: a build below the minimum stays below it, and the one gesture that
  // dismisses this screen and leaves — tapping through to the Play Store — is
  // exactly the one after which it should be shown again. `block` never reads
  // this flag; it renders no dismiss button, so nothing can set it.
  const [warnDismissed, setWarnDismissed] = useState(false);
  useEffect(() => {
    if (upgradeEnforcement !== "warn") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") setWarnDismissed(false);
    });
    return () => subscription.remove();
  }, [upgradeEnforcement]);

  const warning = upgradeEnforcement === "warn";
  if (
    minVersionGate.status === "upgradeRequired" &&
    !(warning && warnDismissed)
  ) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.blockingContainer}>
          <SystemBars barStyle={systemBarStyle} />
          <Text style={styles.blockingTitle}>{t`Update required`}</Text>
          {/* The warn copy says "over mobile data, or on Wi-Fi later" and NOT
              "connect to Wi-Fi to install it", because the update is perfectly
              installable over mobile data — the metered check governs whether
              we may take the app away, not whether they can act. */}
          <Text style={styles.blockingLine}>
            {warning
              ? t`This version (${CLIENT_VERSION}) is no longer supported. You can update now over mobile data, or on Wi-Fi later.`
              : t`This version (${CLIENT_VERSION}) is no longer supported. Update Logjam GPS to version ${minVersionGate.minVersion} or later to continue.`}
          </Text>
          {openStore ? (
            <Button
              label={t`Open the Play Store`}
              icon="openExternal"
              onPress={openStore}
            />
          ) : null}
          {warning ? (
            <Button
              label={t`Continue for now`}
              variant="ghost"
              onPress={() => setWarnDismissed(true)}
            />
          ) : null}
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SystemBars barStyle={systemBarStyle} />
      {/* App lock: active once offline map data exists on-device. */}
      <AppLockGate>
        {auth.state === "loading" ? (
          <LoadingState />
        ) : mountsAppShell(auth.state) ? (
          <>
            {/* Asked once, on the first arrival INTO the app — guest or signed in.
            It sits beside the shell rather than inside it so the question is
            not owned by any one screen. */}
            <CrashReportConsent />
            <AppShell
              accountState={auth.accountState}
              newAccount={auth.newAccount}
              onNewAccountDone={auth.finishNewAccount}
              onLinkAccount={auth.linkAccount}
              onSignOut={(options) =>
                // Sign-out wipes this phone's data, and what the account does
                // not have goes with it: ask once, saying what goes and what
                // stays (offline/wipedStores.ts declares what that can be).
                runSignOut({
                  everywhere: options?.everywhere === true,
                  accountDeleted: options?.accountDeleted === true,
                  assertCanSignOutEverywhere,
                  confirm: () => confirmSignOut(options?.everywhere === true),
                  signOutEverywhereAtProvider,
                  // A phone that can't reach the provider can't end the other
                  // sessions, and must stay signed in with its data.
                  reportEverywhereFailed: (err) => {
                    console.error(err);
                    Alert.alert(
                      ACCOUNT.copy.signOutEverywhere,
                      SIGN_OUT_EVERYWHERE_FAILED,
                    );
                  },
                  // Unregister the push token BEFORE tokens are cleared (the
                  // DELETE needs an authenticated request); best-effort inside.
                  unregisterPush: unregisterPushNotifications,
                  dropNotificationTap: dropPendingNotificationTap,
                  wipe: wipeAllLocalData,
                  // The privacy line held only partly. Say so — the next person
                  // to use this phone would otherwise inherit the remains
                  // silently.
                  reportWipeIncomplete: ({ failed, reasons }) => {
                    reportWipeFailure(reasons);
                    Alert.alert(
                      t`Some data couldn't be removed`,
                      t`This phone kept your ${failed.join(" and ")}. Signing out anyway; clear Logjam GPS's storage in Android settings to be sure.\n\nReason: ${reasons.join("; ")}`,
                    );
                  },
                  finish: () => auth.signOut(),
                })
              }
            />
          </>
        ) : (
          // One screen for chooser and signIn: the landing screen IS the
          // sign-in screen, and the only thing the two states change is whether
          // "continue without an account" is on offer.
          <SafeAreaView
            // LandingScreen takes the bottom inset, which the keyboard covers.
            edges={["top", "left", "right"]}
            style={styles.authSafeArea}
          >
            <LandingScreen auth={auth} />
          </SafeAreaView>
        )}
      </AppLockGate>
    </SafeAreaProvider>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  blockingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing(3),
    gap: spacing(1),
    backgroundColor: theme.page,
  },
  blockingTitle: {
    ...textRole.title,
    color: theme.text,
  },
  blockingLine: {
    ...muted(theme, textRole.detail),
    textAlign: "center",
  },
  authSafeArea: { flex: 1, backgroundColor: theme.page },
}));
