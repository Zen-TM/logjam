// A plan someone is invited to by username, before they join
// (`TRIP_PLAN_PREVIEW`, GET /plans/:id/preview): who invited, the write-up
// and who is going (`tripPlanInvitePage`), with Join and Decline. Joining answers nothing: forms are answered
// from the plan afterwards. Logjam Web's twin is PlanInvitedPage. A preview is not cached: it needs a connection, unless the
// reader has joined since, when the plan opens instead (`opensAsPreview`).
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  ApiError,
  BLOCK,
  blockConfirm,
  blockedMessage,
  contractSectionKeys,
  friendVerb,
  messageFromError,
  tripPlanInvitePage,
  tripTypeLabel,
  TRIP_PLAN_JOIN,
  TRIP_PLAN_PREVIEW,
  type SectionKeysOn,
  type TripPlanInvitedPreview,
} from "@logjam/shared";

import { blockUser } from "../api/friends";
import { useAccountState } from "../auth/AccountStateContext";
import {
  capabilityScreenBlock,
  unavailableReasonText,
} from "../auth/capabilities";
import { useConnectivity } from "../map/connectivity";
import { requestSync } from "../sync/syncEngine";
import { makeStyles, muted, spacing } from "../theme";
import {
  Avatar,
  Button,
  CardActions,
  EmptyState,
  ErrorBanner,
  ErrorState,
  Hero,
  LoadingState,
  Row,
  SectionHeader,
  confirm,
} from "../ui";
import {
  getInvitedPreview,
  joinPlan,
  leavePlan,
  removeMember,
} from "./plansApi";
import { fetchPlan, opensAsPreview, pollPlans } from "./plansCache";
import { WriteUpBody } from "./WriteUpBody";

const copy = TRIP_PLAN_PREVIEW.copy;
const OFFLINE = unavailableReasonText("needs-connection");

type Loaded =
  | { kind: "loading" }
  | { kind: "preview"; preview: TripPlanInvitedPreview }
  | { kind: "gone" }
  | { kind: "failed"; message: string };

export function PlanPreview({
  planId,
  name,
  onBack,
  backLabel,
  onJoined,
  onDeclined,
  onBlocked,
}: {
  planId: string;
  /** The row's name, for the hero before the preview is read. */
  name: string;
  onBack: () => void;
  backLabel: string;
  /** In the plan now: open the member's page. */
  onJoined: () => void;
  onDeclined: (message: string) => void;
  /** The person who invited them was blocked, which ends the invite. */
  onBlocked: (message: string) => void;
}) {
  const styles = useStyles();
  const online = useConnectivity() === "online";
  // An invite push tapped after sign-out can open this for a guest: no read,
  // no fetch, as on Plans.
  const { accountState } = useAccountState();
  const block = capabilityScreenBlock("plans", accountState);
  // The list first: joined since (on Logjam Web, or here), it opens the plan.
  const [checked, setChecked] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState<"join" | "decline" | "block" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The caller's arrow, recreated on each of its renders: not a reason to
  // read the preview again.
  const joined = useEffectEvent(() => onJoined());

  useEffect(() => {
    if (block) return;
    let alive = true;
    opensAsPreview(planId, online)
      .then((stillInvited) => {
        if (!alive) return;
        if (stillInvited) setChecked(true);
        else joined();
      })
      .catch((err: unknown) => {
        console.error(err);
        if (alive) setChecked(true);
      });
    return () => {
      alive = false;
    };
  }, [planId, block, online]);

  useEffect(() => {
    if (block || !checked || !online) return;
    let alive = true;
    getInvitedPreview(planId).then(
      (preview) => {
        if (alive) setLoaded({ kind: "preview", preview });
      },
      async (err: unknown) => {
        if (!alive) return;
        if (!(err instanceof ApiError && err.status === 404)) {
          setLoaded({
            kind: "failed",
            message: messageFromError(err, copy.loadFailed),
          });
          return;
        }
        // Not invited any more: joined meanwhile, or the invite went. The
        // list, just polled, says which.
        await pollPlans().catch(console.error);
        const stillInvited = await opensAsPreview(planId, false).catch(
          (failed: unknown) => {
            console.error(failed);
            return true;
          },
        );
        if (!alive) return;
        if (stillInvited) setLoaded({ kind: "gone" });
        else joined();
      },
    );
    return () => {
      alive = false;
    };
  }, [planId, block, checked, online, reads]);

  async function join() {
    setBusy("join");
    setError(null);
    try {
      await joinPlan(planId);
      await Promise.all([pollPlans(), fetchPlan(planId)]).catch(console.error);
      onJoined();
    } catch (err) {
      setError(messageFromError(err, TRIP_PLAN_JOIN.copy.joinFailed));
    } finally {
      setBusy(null);
    }
  }

  // Asked once: a decline can't be undone.
  const askDecline = async () => {
    const ok = await confirm({
      confirmTitle: TRIP_PLAN_JOIN.copy.declineTitle,
      confirmBody: TRIP_PLAN_JOIN.copy.declineBody,
      confirmLabel: copy.decline,
      tone: "filled",
    });
    if (ok) void decline();
  };

  async function decline() {
    setBusy("decline");
    try {
      await leavePlan(planId);
      await pollPlans().catch(console.error);
      onDeclined(copy.declined);
    } catch (err) {
      setError(messageFromError(err, copy.declineFailed));
    } finally {
      setBusy(null);
    }
  }

  const blockInviter = async (person: { id: string; username: string }) => {
    if (!(await confirm(blockConfirm(person.username)))) return;
    setBusy("block");
    setError(null);
    try {
      await blockUser(person.id);
      // The block drops the invite only while the inviter is still in the
      // plan; one who has left it leaves the invite standing. `invited`, so a
      // plan joined since on another device is never left (409).
      await removeMember(planId, "me", "invited").catch((err: unknown) => {
        if (!(err instanceof ApiError && [404, 409].includes(err.status)))
          console.error(err);
      });
      // Their shared places leave this phone on the pull.
      void requestSync().catch(console.error);
      await pollPlans().catch(console.error);
      onBlocked(blockedMessage(person.username));
    } catch (err) {
      setError(messageFromError(err, BLOCK.failed));
    } finally {
      setBusy(null);
    }
  };

  if (block)
    return (
      <View style={styles.screen}>
        <Hero title={block.title} onBack={onBack} backLabel={backLabel} />
        <EmptyState title={block.title} hint={block.hint} icon="plan" />
      </View>
    );

  const preview = loaded.kind === "preview" ? loaded.preview : null;
  const inviter = preview?.invitedBy ?? null;
  const page = preview ? tripPlanInvitePage(preview, tripTypeLabel) : null;
  const sections: Record<
    SectionKeysOn<typeof TRIP_PLAN_PREVIEW, "gps">,
    ReactNode
  > | null =
    preview && page
      ? {
          // The name is the screen's hero; its line is here.
          hero: <Text style={styles.muted}>{page.facts}</Text>,
          notice: (
            <>
              <Row
                icon="plan"
                title={page.inviteTitle}
                subtitle={page.inviteHint}
                titleNumberOfLines={3}
                footer={
                  <CardActions>
                    <Button
                      label={copy.join}
                      loading={busy === "join"}
                      disabled={!online}
                      disabledReason={OFFLINE}
                      reasonShown
                      onPress={() => void join()}
                    />
                    <Button
                      label={copy.decline}
                      variant="outlineAccent"
                      loading={busy === "decline"}
                      disabled={!online}
                      disabledReason={OFFLINE}
                      reasonShown
                      onPress={askDecline}
                    />
                    {inviter ? (
                      <Button
                        label={friendVerb("block").label}
                        icon={friendVerb("block").icon}
                        variant="ghost"
                        loading={busy === "block"}
                        disabled={!online}
                        disabledReason={OFFLINE}
                        reasonShown
                        onPress={() => void blockInviter(inviter)}
                      />
                    ) : null}
                  </CardActions>
                }
              />
              {online ? null : <Text style={styles.offline}>{OFFLINE}</Text>}
              {error ? <ErrorBanner message={error} /> : null}
            </>
          ),
          writeUp: page.writeUpEmpty ? (
            <Text style={styles.muted}>{page.writeUpEmpty}</Text>
          ) : (
            page.sections.map((section) => (
              <View key={section.id} style={styles.section}>
                <SectionHeader title={section.title} />
                {section.body ? (
                  <WriteUpBody title={section.title} body={section.body} />
                ) : null}
              </View>
            ))
          ),
          people: (
            <>
              <SectionHeader
                title={page.going.title}
                count={page.going.count}
              />
              {preview.members.map((member) => (
                <Row
                  key={member.id}
                  title={member.username}
                  leading={<Avatar username={member.username} />}
                />
              ))}
            </>
          ),
        }
      : null;

  return (
    <View style={styles.screen}>
      <Hero
        title={preview?.name ?? name}
        onBack={onBack}
        backLabel={backLabel}
      />
      {!checked ? (
        <LoadingState label={copy.loading} />
      ) : !online && !preview ? (
        <EmptyState icon="offline" title={OFFLINE} />
      ) : loaded.kind === "loading" ? (
        <LoadingState label={copy.loading} />
      ) : loaded.kind === "gone" ? (
        <EmptyState icon="plan" title={copy.gone} />
      ) : loaded.kind === "failed" ? (
        <ErrorState
          message={loaded.message}
          onRetry={() => setReads((n) => n + 1)}
        />
      ) : preview && sections ? (
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          {contractSectionKeys(TRIP_PLAN_PREVIEW, "gps").map((key) => (
            <View key={key} style={styles.block}>
              {sections[key]}
            </View>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  screen: { flex: 1, backgroundColor: theme.page },
  body: {
    paddingHorizontal: spacing(2),
    paddingBottom: spacing(4),
    gap: spacing(1.5),
  },
  block: { gap: spacing(1) },
  muted: { ...muted(theme, textRole.detail) },
  offline: { ...muted(theme, textRole.detail), textAlign: "center" },
  section: { gap: spacing(1) },
}));
