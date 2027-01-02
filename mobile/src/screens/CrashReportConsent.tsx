// The crash-report question, asked ONCE, once the user is in Logjam GPS —
// for a guest and for a signed-in user alike (App.tsx mounts it beside
// AppShell), so users decide after seeing the application rather than during
// initial entry.
//
// The guarantee it inherits is unchanged (see crashReportPreference.ts):
// `initSentry()` no-ops until the question is answered, the default is OFF, and
// an explicit "no" is never overwritten. "Not now" is a REAL answer — it stores
// an explicit off — which is what keeps this from being a launch-time nag;
// Settings → Privacy and security is where it changes afterwards. No install is
// exempt: one that already has a stored identity is asked too.
//
// A sheet rather than an `Alert`: shared/DESIGN.md keeps `Alert` for destructive
// confirms, and this is a two-option question with copy that is the point.
// Dismissing it (backdrop, handle, back gesture) is "no consent" and stores the
// off, because a consent request that is walked away from has been declined.
import { useState } from "react";
import { Text, View } from "react-native";

import {
  needsCrashReportChoice,
  releaseCrashReportWaiters,
  setCrashReportsEnabled,
} from "../sentry/crashReportPreference";
import { initSentry } from "../sentry/initSentry";
import { spacing, makeStyles, muted } from "../theme";
import { BottomSheet, Button } from "../ui";
import { t } from "@logjam/shared";

export function CrashReportConsent() {
  const styles = useStyles();

  // Read once per mount: after either answer the preference is set, so a
  // remount (sign-out and back in) finds it answered and never asks again.
  const [asking, setAsking] = useState(needsCrashReportChoice);

  const answer = (enabled: boolean) => {
    // A device that can't store the preference will be asked again next launch.
    // That is the honest outcome — the alternative is claiming a consent record
    // that does not exist — and it is bounded by the prefs DB being broken.
    setCrashReportsEnabled(enabled);
    // `initSentry` no-oped at startup because the question was unanswered, so
    // this is its FIRST call, not a second init.
    if (enabled) initSentry();
    setAsking(false);
  };

  return (
    <BottomSheet
      visible={asking}
      onClose={() => answer(false)}
      onClosed={releaseCrashReportWaiters}
      title={t`Send crash reports?`}
      footer={
        <View style={styles.actions}>
          <Button label={t`Send crash reports`} onPress={() => answer(true)} />
          <Button
            label={t`Not now`}
            variant="ghost"
            onPress={() => answer(false)}
          />
        </View>
      }
    >
      <Text
        style={styles.body}
      >{t`If Logjam GPS crashes, or signing out can't clear this phone, we get the technical details. Reports are anonymous and stripped of place names and coordinates.`}</Text>
      <Text
        style={styles.body}
      >{t`Off by default. Change it any time in Settings › Privacy and security.`}</Text>
    </BottomSheet>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: {
    ...muted(theme, textRole.paragraph),
    marginBottom: spacing(0.5),
  },
  actions: { gap: spacing(0.5) },
}));
