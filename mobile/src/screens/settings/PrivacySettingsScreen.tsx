// Settings → Privacy and security: what guards this phone's copy of the data,
// and what leaves it.
//
// The guard switches are device-scoped and work as a guest with no signal. The
// asymmetry on the app lock is the load-bearing part: turning it OFF goes
// through the device authenticator and a cancelled prompt springs the switch
// back on (DESIGN.md, `appLockPreference.ts`, fail-closed). Without that,
// the switch is a one-tap bypass of the thing it controls.
//
// TWO ROWS HERE ARE ACCOUNT-SCOPED, because the server reads them. The friends
// leaderboard (`uiPreferences.leaderboardOptIn`) decides who sees whose count;
// it is on THIS page because what it decides is what leaves for friends to
// see, and it is where someone goes to turn that off. "Copy photos too"
// (`uiPreferences.copyPlaceMedia`) is the fallback when a copy request does not
// say, so Logjam Web follows a choice made here; it decides whether a shared
// place's photos are duplicated into this account's quota. Unlike their
// neighbours both are dead with "Needs an account" for a guest, who could link
// one, and with "Needs a connection" offline (shared/DESIGN.md §5).
//
// The closing section is not a setting — it is an answer. "What of mine is on
// this device, and what protects it?" is a fair question to have about an
// offline app, and leaving it unanswered doesn't make the answer better. It
// states WHAT KINDS of data are held and names no place and no coordinate
// (shared/DESIGN.md §13).
import { useCallback, useState } from "react";
import { Text } from "react-native";
import {
  BLOCKED_PEOPLE,
  COPY_MEDIA_SETTING,
  LEADERBOARD_SETTING,
  messageFromError,
  SETTINGS,
  t,
} from "@logjam/shared";

import { apiFetch } from "../../api/apiFetch";
import { fetchCurrentUser, useApiQuery } from "../../api/queries";
import type { TUser } from "../../api/types";
import { useAccountState } from "../../auth/AccountStateContext";
import {
  capabilityStatus,
  unavailableReasonText,
} from "../../auth/capabilities";
import { useConnectivity } from "../../map/connectivity";
import { BlockedPeopleSection } from "../../safety/BlockedPeopleSection";

import {
  isAppLockEnabled,
  setAppLockEnabled,
} from "../../offline/appLockPreference";
import {
  areCrashReportsEnabled,
  setCrashReportsEnabled,
} from "../../sentry/crashReportPreference";
import {
  savesCapturesToGallery,
  setSaveCapturesToGallery,
} from "../../media/galleryPreference";
import { spacing, makeStyles, muted } from "../../theme";
import {
  ScreenScroll,
  SectionHeader,
  Toast,
  type ToastMessage,
} from "../../ui";
import { PreferenceRow } from "./settingsKit";

export function PrivacySettingsScreen() {
  const styles = useStyles();

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback(
    (text: string, tone: ToastMessage["tone"] = "done") => {
      setToast({ text, tone, nonce: Date.now() });
    },
    [],
  );

  // Device-scoped and readable synchronously, so this row never renders in the
  // wrong position while a read resolves.
  const [appLockEnabled, setAppLockEnabledState] = useState(isAppLockEnabled);

  const toggleAppLock = useCallback(async () => {
    const next = !appLockEnabled;
    const outcome = await setAppLockEnabled(next);
    if (outcome.status === "changed") {
      setAppLockEnabledState(outcome.enabled);
      notify(
        outcome.enabled ? t`App lock on.` : t`App lock off for this phone.`,
      );
      return;
    }
    // Cancelled or unreachable: the switch springs back, which is the truth.
    setAppLockEnabledState(isAppLockEnabled());
    if (outcome.status === "failed") notify(outcome.message, "error");
  }, [appLockEnabled, notify]);

  // The one place the entry chooser's crash-report question can be revisited
  // (the chooser says so).
  const [crashReports, setCrashReportsState] = useState(areCrashReportsEnabled);
  const toggleCrashReports = useCallback(() => {
    const next = !crashReports;
    if (!setCrashReportsEnabled(next)) {
      notify(t`This phone wouldn't store that setting.`, "error");
      return;
    }
    setCrashReportsState(next);
    // The hint has room for the promise, not the timing: Sentry starts once,
    // at launch (initSentry.ts).
    notify(t`Applies the next time Logjam GPS opens.`);
  }, [crashReports, notify]);

  // Off by default — see galleryPreference.ts for why that default is a
  // privacy decision and not a taste one.
  const [saveToGallery, setSaveToGalleryState] = useState(
    savesCapturesToGallery,
  );
  const toggleSaveToGallery = useCallback(() => {
    const next = !saveToGallery;
    if (!setSaveCapturesToGallery(next)) {
      notify(t`This phone wouldn't store that setting.`, "error");
      return;
    }
    setSaveToGalleryState(next);
    // Where the copies go, said once as the switch turns on; the hint keeps
    // the part that matters every time it is read.
    if (next)
      notify(t`Copies go to your camera roll, where other apps can see them.`);
  }, [saveToGallery, notify]);

  // ── The one account-scoped row (see the header) ──────────────────────────
  const { accountState } = useAccountState();
  const isGuest = accountState === "guest";
  const online = useConnectivity() === "online";
  const userQuery = useApiQuery(
    fetchCurrentUser,
    t`Couldn't load your settings.`,
    !isGuest,
  );
  // Re-seeded on the VALUE, as on Offline and storage, so a change made on
  // another device and pulled in by a refetch is not dropped.
  const [leaderboard, setLeaderboard] = useState<boolean | null>(null);
  const serverLeaderboard = userQuery.data
    ? userQuery.data.uiPreferences?.leaderboardOptIn === true
    : null;
  const [seededFor, setSeededFor] = useState<boolean | null>(null);
  if (serverLeaderboard !== seededFor) {
    setSeededFor(serverLeaderboard);
    if (serverLeaderboard !== null) setLeaderboard(serverLeaderboard);
  }
  const [savingLeaderboard, setSavingLeaderboard] = useState(false);
  // Optimistic with rollback. The PATCH's answer refreshes the cached user
  // record (`api/apiFetch.ts`), which is what Friends reads its row from.
  const toggleLeaderboard = useCallback(() => {
    if (leaderboard === null) return;
    const next = !leaderboard;
    setLeaderboard(next);
    setSavingLeaderboard(true);
    apiFetch<TUser>("/users/me", {
      method: "PATCH",
      body: { leaderboardOptIn: next },
    })
      .then(() =>
        notify(next ? LEADERBOARD_SETTING.joined : LEADERBOARD_SETTING.left),
      )
      .catch((err: unknown) => {
        console.error(err);
        setLeaderboard(!next);
        notify(messageFromError(err, LEADERBOARD_SETTING.saveFailed), "error");
      })
      .finally(() => setSavingLeaderboard(false));
  }, [leaderboard, notify]);

  // Same shape as the leaderboard: optimistic, re-seeded on the VALUE. On
  // unless the account says otherwise, as the server reads it.
  const [copyMedia, setCopyMedia] = useState<boolean | null>(null);
  const serverCopyMedia = userQuery.data
    ? (userQuery.data.uiPreferences?.copyPlaceMedia ?? true)
    : null;
  const [seededCopyFor, setSeededCopyFor] = useState<boolean | null>(null);
  if (serverCopyMedia !== seededCopyFor) {
    setSeededCopyFor(serverCopyMedia);
    if (serverCopyMedia !== null) setCopyMedia(serverCopyMedia);
  }
  const [savingCopyMedia, setSavingCopyMedia] = useState(false);
  const toggleCopyMedia = useCallback(() => {
    if (copyMedia === null) return;
    const next = !copyMedia;
    setCopyMedia(next);
    setSavingCopyMedia(true);
    apiFetch<TUser>("/users/me", {
      method: "PATCH",
      body: { copyPlaceMedia: next },
    })
      .catch((err: unknown) => {
        console.error(err);
        setCopyMedia(!next);
        notify(messageFromError(err, COPY_MEDIA_SETTING.saveFailed), "error");
      })
      .finally(() => setSavingCopyMedia(false));
  }, [copyMedia, notify]);
  // Both account rows are dead for the same reasons (guest, offline, no answer).
  const serverPrefs = capabilityStatus("serverPrefs", accountState, online);
  const friends = capabilityStatus("friends", accountState, online);
  const leaderboardBlocked: string | undefined =
    serverPrefs.status === "unavailable"
      ? unavailableReasonText(serverPrefs.reason)
      : userQuery.error
        ? t`Couldn't reach your account`
        : undefined;

  return (
    <>
      <ScreenScroll>
        <SectionHeader title={t`This phone`} />
        <PreferenceRow
          icon="private"
          title={t`App lock`}
          // No trailing pill beside the switch: the switch is already the
          // trailing element, and a pill next to it would force this
          // sentence to ellipsise.
          subtitle={t`Fingerprint or PIN to open.`}
          value={appLockEnabled}
          ready
          onToggle={() => void toggleAppLock()}
        />
        <PreferenceRow
          icon="warning"
          title={t`Send crash reports`}
          // Names what is scrubbed, because "anonymous" alone is a claim the
          // user has no way to check and this app's whole premise is that
          // place locations don't leave it (scrubEvent.ts does the work,
          // guard: `mobile/src/sentry/scrubEvent.test.ts`).
          subtitle={t`No place names or coordinates.`}
          value={crashReports}
          ready
          onToggle={toggleCrashReports}
        />

        {/* Its own section, because it is not a guard like the two above it —
            it is the one control on this page that sends a copy of your data
            OUT of Logjam, which is why it lives on the privacy page at all and
            why it must not read as a third security setting. */}
        <SectionHeader title={t`Photos and videos`} />
        <PreferenceRow
          icon="photo"
          title={t`Save to gallery`}
          // The consequence, which a switch label can't say: the copy leaves
          // Logjam's storage for one other apps read. Where it goes is the
          // toast on turning it on.
          subtitle={t`Other apps can see the copies.`}
          value={saveToGallery}
          ready
          onToggle={toggleSaveToGallery}
        />

        <SectionHeader title={SETTINGS.copy.copying} />
        <PreferenceRow
          icon="photo"
          title={COPY_MEDIA_SETTING.label}
          subtitle={leaderboardBlocked ?? COPY_MEDIA_SETTING.hint}
          subtitleNumberOfLines={2}
          value={copyMedia ?? true}
          ready={
            leaderboardBlocked === undefined &&
            copyMedia !== null &&
            !savingCopyMedia
          }
          onToggle={toggleCopyMedia}
        />

        <SectionHeader title={SETTINGS.copy.friends} />
        <PreferenceRow
          icon="leaderboard"
          title={LEADERBOARD_SETTING.label}
          subtitle={leaderboardBlocked ?? LEADERBOARD_SETTING.hint}
          value={leaderboard ?? false}
          ready={
            leaderboardBlocked === undefined &&
            leaderboard !== null &&
            !savingLeaderboard
          }
          onToggle={toggleLeaderboard}
        />

        {/* Only a linked account has anyone to have blocked. */}
        {friends.status === "unavailable" ? (
          <>
            <SectionHeader title={BLOCKED_PEOPLE.title} />
            <Text style={styles.note}>
              {unavailableReasonText(friends.reason)}
            </Text>
          </>
        ) : (
          <BlockedPeopleSection notify={notify} />
        )}

        <SectionHeader title={t`What's on this phone`} />
        <Text style={styles.note}>
          {t`Your places, trips, notes, photos and maps are stored on this device, outside your phone's cloud backup.`}{" "}
          {t`App lock protects them if someone else uses your phone.`}
        </Text>
      </ScreenScroll>

      <Toast message={toast} onDismissed={() => setToast(null)} />
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  note: {
    ...muted(theme, textRole.paragraph),
    marginBottom: spacing(2),
  },
}));
