// A plan's page: "what do I need to know and do for this trip?"
// (`TRIP_PLAN_PAGE`). Reads the cached GET /plans/:id, so a plan opened once
// with signal reads in a canyon; it is fetched again when it opens and the
// poll says it changed, or there is no copy yet, and on pull to refresh
// (`plansCache.ts`). Which state draws is `planPageView`'s.
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import {
  ApiError,
  importFailureMessage,
  contractSectionKeys,
  mediaDisplayName,
  messageFromError,
  PLAN_DOCUMENTS,
  planAddVerbLabel,
  planBulkSelectable,
  planDocumentKind,
  splitPlanFiles,
  tripPlanAddedMessage,
  planItemVerbs,
  TRIP_PLAN_MAX_FORMS,
  tripPlanActionsFor,
  tripPlanAtMost,
  planVerbLabel,
  planVerbsFor,
  PLAN_ADD_VERBS,
  PLAN_FORM_VERBS,
  tripPlanAddedByLine,
  tripPlanCounts,
  tripPlanDatesLine,
  tripPlanFormUnanswered,
  tripPlanFormsToAnswer,
  tripPlanFormsToAnswerLine,
  tripPlanFormTally,
  tripPlanFormTallyLines,
  tripPlanGoing,
  tripPlanIsOver,
  tripPlanNotice,
  tripTypeLabel,
  weatherAge as updatedAgo,
  TRIP_PLAN_FORMS,
  TRIP_PLAN_OFFLINE,
  TRIP_PLAN_JOIN,
  TRIP_PLAN_PAGE,
  WAY_IMPORT,
  type DateOnly,
  type PlanItemAddVerbId,
  type SectionKeysOn,
  type TripPlanFile,
  type TripPlanItem,
  type TripPlanItemGroup,
  type TripPlanPageView,
  type TripPlanView,
} from "@logjam/shared";

import { useAccountState } from "../auth/AccountStateContext";
import {
  capabilityScreenBlock,
  unavailableReasonText,
} from "../auth/capabilities";
import { importVectorFileIntoPlan } from "../imports/vectorImports";
import {
  ExportUnsupportedError,
  exportPlanFile,
  savedMessage,
} from "../fileExport";
import { useConnectivity } from "../map/connectivity";
import { NotEnoughSpaceError } from "../offline/freeSpace";
import { takePickedPoint } from "../map/pickedPoint";
import type { OpenPointPicker } from "../map/useMapPick";
import { MediaViewer, type ViewerMedia } from "../media/MediaViewer";
import { getSyncStateValue, onMirrorChanged } from "../sync/syncDb";
import {
  formRhythm,
  makeStyles,
  muted,
  spacing,
  useHues,
  useTheme,
} from "../theme";
import {
  Button,
  CardActions,
  ChipRail,
  EmptyState,
  ErrorState,
  Hero,
  IconButton,
  ListEnd,
  LoadingState,
  Notice,
  Row,
  SectionHeader,
  StatusPill,
  SyncStatusPills,
  Toast,
  todayDateKey,
  type ChipOption,
  type ToastMessage,
  useBulkSelection,
  useNow,
  useRefreshFromTop,
} from "../ui";
import { FormBuilderSheet, type FormBuilderState } from "./FormBuilderSheet";
import { FormSheet, type FormSheetState } from "./FormSheet";
import { PlanDetailsSheet } from "./PlanDetailsSheet";
import { pickable, PlanBulkBar, type PlanPicking } from "./PlanBulkBar";
import { PeopleView } from "./PeopleView";
import { WriteUpBody } from "./WriteUpBody";
import {
  openPlanMedia,
  PlanDownload,
  PlanMapPrompt,
  usePlanFilesOnPhone,
} from "./PlanDownload";
import { planFiles } from "./planFiles";
import { PdfViewer } from "./PdfViewer";
import { PlanAddFilesSheet } from "./PlanAddFilesSheet";
import {
  addPlanDocuments,
  pickPlanDocuments,
  type PlanDocumentSource,
} from "./planDocuments";
import { PlanAddMenu } from "./PlanAddMenu";
import { planAddMenuView, type PlanAddMenuView } from "./planAddMenuUtils";
import { PlanNewPlaceSheet } from "./PlanNewPlaceSheet";
import { PlanPlaceSheet } from "./PlanPlaceSheet";
import { PlanWaySheet } from "./PlanWaySheet";
import { planBbox } from "./planMap";
import { itemTitle, PlanItemSheet } from "./PlanItemSheet";
import { PlanOptionsSheet } from "./PlanOptionsSheet";
import { PlanTripLogSheet } from "./PlanTripLogSheet";
import { SaveCopySheet, type SaveCopyTarget } from "./SaveCopySheet";
import { patchPlan } from "./plansApi";
import { AddCopySheet } from "./AddCopySheet";
import { SectionSheet, type SectionSheetState } from "./SectionSheet";
import {
  afterPlanWrite,
  fetchesOnOpen,
  fetchPlan,
  planFileOnPhone,
  planMovedOn,
  readCachedPlan,
  readCachedPlanStamps,
  readPlansList,
  type CachedPlan,
} from "./plansCache";
import { planPageView } from "./planViews";

const copy = TRIP_PLAN_PAGE.copy;
const OFFLINE = unavailableReasonText("needs-connection");

function usePlan(planId: string, online: boolean, blocked: boolean) {
  const [cached, setCached] = useState<CachedPlan | null | undefined>(
    undefined,
  );
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Lost while this page had it, or a 404 on opening: no Try again helps.
  const [gone, setGone] = useState(false);
  const held = useRef(false);
  // A Leave or Delete under way: the plan stays drawn while the page goes.
  const leaving = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  // "Updated 3 days ago" is relative to it, and ticks while the page is open.
  const now = useNow();

  const reread = useCallback(async () => {
    const [plan, list, stamps] = await Promise.all([
      readCachedPlan(planId),
      readPlansList(),
      readCachedPlanStamps(),
    ]);
    const moved = plan != null && planMovedOn(planId, list, stamps);
    if (!plan && leaving.current) return { leaving: true };
    if (plan) held.current = true;
    else if (held.current) setGone(true);
    // Same copy (a mirror signal about something else): keep the object, so
    // the page does not draw again for nothing.
    setCached((was) =>
      was &&
      plan &&
      was.fetchedAt === plan.fetchedAt &&
      was.downloadedAt === plan.downloadedAt
        ? was
        : plan,
    );
    setChanged(moved);
    return { leaving: false };
  }, [planId]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchPlan(planId);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else setError(messageFromError(err, copy.loadFailed));
    } finally {
      setRefreshing(false);
    }
  }, [planId]);

  useEffect(() => {
    if (blocked) return;
    let cancelled = false;
    void (async () => {
      const state = await reread();
      if (!cancelled && fetchesOnOpen(online, state.leaving)) await refresh();
    })().catch(console.error);
    const unsubscribe = onMirrorChanged(
      () => void reread().catch(console.error),
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
    // Opening is the moment that fetches; coming back online is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, reread, refresh, blocked]);

  const setLeaving = useCallback((next: boolean) => {
    leaving.current = next;
  }, []);

  return {
    cached,
    changed,
    error,
    gone,
    refreshing,
    refresh,
    now,
    setLeaving,
  };
}

export function PlanScreen({
  planId,
  name,
  onRenamed,
  initialView,
  joined,
  arrival,
  onArrivalShown,
  onBack,
  backLabel,
  onShowOnMap,
  onDownloadMap,
  onDrawRoute,
  onPickPoint,
  onGone,
}: {
  planId: string;
  /** The list row's name, for the hero before the cache is read. */
  name: string;
  /** The plan's name has moved on from `name`, which a screen pushed over this
   *  one reads as its way back. */
  onRenamed: (name: string) => void;
  /** The tab it opens on; the write-up when absent. */
  initialView?: TripPlanPageView;
  /** Arrived by joining from an invite: say so once. */
  joined?: boolean;
  /** Said once as a toast (a route drawn for the plan was added), whether this
   *  page was just opened or was already open. */
  arrival?: string;
  /** `arrival` was said: the caller clears it, so it is not said again. */
  onArrivalShown: () => void;
  onBack: () => void;
  backLabel: string;
  /** The map in plan mode, framed on the plan's items when it has any. */
  onShowOnMap: (
    planId: string,
    bbox: [number, number, number, number] | null,
  ) => void;
  /** The region download, framed on the plan's items. */
  onDownloadMap: (bbox: [number, number, number, number]) => void;
  /** The map with the pen armed; the finished route is made in this plan, in
   *  a colour not in `routeColors`. */
  onDrawRoute: (planId: string, routeColors: string[]) => void;
  /** The map's full-screen point picker; the answer is `takePickedPoint`'s. */
  onPickPoint: OpenPointPicker;
  /** The caller left or deleted the plan: back to Plans, saying so. */
  onGone: (message: string) => void;
}) {
  const online = useConnectivity() === "online";
  const styles = useStyles();
  // A plan push tapped after sign-out can open this for a guest: no read, no
  // fetch, as on Plans.
  const { accountState } = useAccountState();
  const block = capabilityScreenBlock("plans", accountState);
  const { cached, changed, error, gone, refreshing, refresh, now, setLeaving } =
    usePlan(planId, online, block !== null);
  const planName = cached?.plan.name;
  const reportName = useEffectEvent(onRenamed);
  useEffect(() => {
    if (planName && planName !== name) reportName(planName);
  }, [planName, name]);
  const [view, setView] = useState<TripPlanPageView>(initialView ?? "writeUp");
  // Read once for the whole page; it draws after it, so nothing pops in
  // (a leader's tally, a member's own-item ⋯). Null: no mirror account.
  const [myId, setMyId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    getSyncStateValue("userId")
      .then(setMyId)
      .catch((err: unknown) => {
        console.error(err);
        setMyId(null);
      });
  }, []);

  if (block)
    return (
      <View style={styles.screen}>
        <Hero title={block.title} onBack={onBack} backLabel={backLabel} />
        <EmptyState title={block.title} hint={block.hint} icon="plan" />
      </View>
    );
  const shown = planPageView({
    cached,
    gone,
    refreshing,
    failure: error,
    online,
  });
  if (shown.kind !== "page" || !cached || myId === undefined)
    return (
      <View style={styles.screen}>
        <Hero title={name} onBack={onBack} backLabel={backLabel} />
        {shown.kind === "gone" ? (
          <EmptyState icon="plan" title={TRIP_PLAN_OFFLINE.gone} />
        ) : shown.kind === "failed" ? (
          <ErrorState message={shown.message} onRetry={() => void refresh()} />
        ) : shown.kind === "notDownloaded" ? (
          <EmptyState icon="offline" title={TRIP_PLAN_OFFLINE.notDownloaded} />
        ) : (
          <LoadingState label={copy.loading} />
        )}
      </View>
    );

  return (
    <PlanPage
      myId={myId}
      cached={cached}
      now={now}
      changed={changed}
      online={online}
      refreshing={refreshing}
      view={view}
      onView={setView}
      onRefresh={() => void refresh()}
      onBack={onBack}
      backLabel={backLabel}
      onShowOnMap={() => onShowOnMap(planId, planBbox(cached.plan))}
      onDownloadMap={onDownloadMap}
      onDrawRoute={onDrawRoute}
      onPickPoint={onPickPoint}
      onGone={onGone}
      onLeaving={setLeaving}
      joined={joined}
      arrival={arrival}
      onArrivalShown={onArrivalShown}
    />
  );
}

function PlanPage({
  myId,
  cached,
  now,
  changed,
  online,
  refreshing,
  view,
  onView,
  onRefresh,
  onBack,
  backLabel,
  onShowOnMap,
  onDownloadMap,
  onDrawRoute,
  onPickPoint,
  onGone,
  onLeaving,
  joined,
  arrival,
  onArrivalShown,
}: {
  myId: string | null;
  cached: CachedPlan;
  now: number;
  changed: boolean;
  online: boolean;
  refreshing: boolean;
  view: TripPlanPageView;
  onView: (view: TripPlanPageView) => void;
  onRefresh: () => void;
  onBack: () => void;
  backLabel: string;
  onShowOnMap: () => void;
  onDownloadMap: (bbox: [number, number, number, number]) => void;
  onDrawRoute: (planId: string, routeColors: string[]) => void;
  onPickPoint: OpenPointPicker;
  onGone: (message: string) => void;
  onLeaving: (leaving: boolean) => void;
  joined?: boolean;
  arrival?: string;
  onArrivalShown: () => void;
}) {
  const theme = useTheme();
  const pull = useRefreshFromTop();
  const { assetHue } = useHues();
  const styles = useStyles();
  const { plan } = cached;
  const [menuOpen, setMenuOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [tripLogOpen, setTripLogOpen] = useState(false);
  const [sectionSheet, setSectionSheet] = useState<SectionSheetState>(null);
  const [formSheet, setFormSheet] = useState<FormSheetState>(null);
  const [formBuilder, setFormBuilder] = useState<FormBuilderState>(null);
  const [toast, setToast] = useState<ToastMessage | null>(
    joined
      ? { text: TRIP_PLAN_JOIN.copy.joined, tone: "done", nonce: 1 }
      : null,
  );
  const notify = (text: string, tone: ToastMessage["tone"] = "done") =>
    setToast({ text, tone, nonce: Date.now() });
  // Not the initial state: the page may already be open when the map hands
  // it back. Said when `arrival` appears, then cleared by the caller.
  const [seenArrival, setSeenArrival] = useState<string | undefined>();
  if (arrival !== seenArrival) {
    setSeenArrival(arrival);
    if (arrival)
      setToast({ text: arrival, tone: "done", nonce: (toast?.nonce ?? 0) + 1 });
  }
  useEffect(() => {
    if (arrival) onArrivalShown();
  }, [arrival, onArrivalShown]);
  // Stable: FormSheet hands a refusal over from an effect.
  const notifyError = useCallback(
    (text: string) => setToast({ text, tone: "error", nonce: Date.now() }),
    [],
  );
  // Press and hold a row to select; the bar takes the view rail's slot.
  const selectable = useMemo(
    () => planBulkSelectable(plan, view, myId),
    [plan, view, myId],
  );
  const selection = useBulkSelection({
    items: selectable,
    keyOf: sameId,
    isDeletable: anyRow,
  });
  const { selecting } = selection;
  // While a bulk run is under way the selection is its own: nothing clears or
  // changes it, so the same rows can't be sent twice.
  const [bulkBusy, setBulkBusy] = useState(false);
  const clearSelection = () => {
    if (!bulkBusy) selection.clearSelection();
  };
  // As it was last drawn: the focus effect must not run again as a run ends,
  // or it clears what failed.
  const clearOnFocus = useRef(clearSelection);
  useEffect(() => {
    clearOnFocus.current = clearSelection;
  });
  useFocusEffect(useCallback(() => clearOnFocus.current(), []));
  const changeView = (next: TripPlanPageView) => {
    clearSelection();
    onView(next);
  };
  const picking: PlanPicking = {
    selectable,
    selectedIds: selection.selectedItems,
    selecting,
    toggle: (id) => {
      if (!bulkBusy) selection.toggleSelected(id);
    },
  };
  const archived = plan.archivedAt != null;
  // Add ▾'s verbs this caller may run; the page draws each where it belongs.
  const adds = useMemo(
    () =>
      new Set(
        planVerbsFor(PLAN_ADD_VERBS, "gps", plan.myRole, { archived }).map(
          (verb) => verb.id,
        ),
      ),
    [plan.myRole, archived],
  );
  // The two sheets that read the whole mirror mount on first use, not with
  // the page.
  const tripLogMounted = useOnceOpened(tripLogOpen);
  const today = todayDateKey();
  const notice = tripPlanNotice({
    archived: plan.archivedAt != null,
    over: tripPlanIsOver(plan, today),
  });
  const toAnswer = tripPlanFormsToAnswer(plan, today);
  const going = tripPlanGoing(plan.members);
  const counts = tripPlanCounts(plan);
  const itemCount = counts.places + counts.ways + counts.files;
  const views: ChipOption<TripPlanPageView>[] = [
    { value: "writeUp", label: copy.viewWriteUp },
    // A zero is left out (shared/DESIGN.md §11).
    { value: "items", label: copy.viewItems, count: itemCount || undefined },
    {
      value: "forms",
      label: copy.viewForms,
      count: plan.forms.length || undefined,
    },
    {
      value: "people",
      label: copy.viewPeople,
      count: going.length || undefined,
    },
  ];

  const sections: Record<
    SectionKeysOn<typeof TRIP_PLAN_PAGE, "gps">,
    ReactNode
  > = {
    hero: (
      <Hero
        title={plan.name}
        titleNumberOfLines={2}
        onBack={onBack}
        backLabel={backLabel}
        actions={
          <IconButton
            icon="overflow"
            accessibilityLabel={copy.actions}
            onPress={() => setMenuOpen(true)}
          />
        }
      >
        <View style={styles.pills}>
          <Text style={styles.age}>
            {updatedAgo(Date.parse(cached.fetchedAt), now)}
          </Text>
          <PlanDownload cached={cached} />
          {changed || !online ? (
            <SyncStatusPills online={online} pendingCount={0} />
          ) : null}
          {changed ? (
            <StatusPill label={TRIP_PLAN_OFFLINE.changed} tone="warning" />
          ) : null}
        </View>
      </Hero>
    ),
    notices: (
      <>
        {/* The Forms tab lists the same forms, each marked: no second list there. */}
        {notice || (toAnswer.forms.length > 0 && view !== "forms") ? (
          <View style={styles.notice}>
            {notice?.kind === "over" ? (
              // A prompt that opens something is a pressable row, as every
              // other thing here that opens something.
              <Row
                icon={notice.icon}
                title={notice.text}
                titleNumberOfLines={3}
                subtitle={planVerbLabel("tripLog")}
                onPress={() => setTripLogOpen(true)}
              />
            ) : notice ? (
              <Notice icon={notice.icon}>{notice.text}</Notice>
            ) : (
              // Nothing gates on a form: this only nudges, in the warning tone
              // from a week before the trip.
              <Row
                icon="form"
                hue={toAnswer.urgent ? theme.warning : assetHue.plan}
                // A card with its own controls fills like one (UX §4); a press
                // on its body goes to the forms.
                onPress={() => changeView("forms")}
                title={tripPlanFormsToAnswerLine(toAnswer.forms.length)}
                subtitle={online ? undefined : OFFLINE}
                footer={
                  <CardActions>
                    {toAnswer.forms.map((form) => (
                      <Button
                        key={form.id}
                        label={form.title}
                        variant="outlineAccent"
                        disabled={!online}
                        disabledReason={OFFLINE}
                        onPress={() =>
                          setFormSheet({
                            formId: form.id,
                            mode: "answer",
                            direct: true,
                          })
                        }
                      />
                    ))}
                  </CardActions>
                }
              />
            )}
          </View>
        ) : null}
        <PlanMapPrompt
          plan={plan}
          online={online}
          onDownloadMap={onDownloadMap}
        />
      </>
    ),
    views: (
      <View style={[styles.rail, selecting && styles.railPinned]}>
        {selecting ? (
          <PlanBulkBar
            plan={plan}
            view={view}
            me={myId}
            online={online}
            picking={picking}
            busy={bulkBusy}
            onBusy={setBulkBusy}
            onClear={clearSelection}
            onSelectAll={() => {
              if (!bulkBusy) selection.selectAll();
            }}
            onSelectOnly={selection.selectOnly}
            onDone={notify}
          />
        ) : (
          <ChipRail scroll options={views} value={view} onChange={changeView} />
        )}
      </View>
    ),
    writeUp:
      view === "writeUp" ? (
        <WriteUp
          plan={plan}
          myRole={plan.myRole}
          canWrite={adds.has("section")}
          online={online}
          onSection={setSectionSheet}
        />
      ) : null,
    showOnMap:
      view === "items" && plan.places.length + plan.routes.length > 0 ? (
        <Button
          label={copy.showOnMap}
          icon="map"
          variant="outlineAccent"
          onPress={onShowOnMap}
        />
      ) : null,
    items:
      view === "items" ? (
        <Items
          plan={plan}
          picking={picking}
          online={online}
          addMenu={planAddMenuView(plan.myRole, archived)}
          me={myId}
          onInfo={notify}
          onError={(text) => notify(text, "error")}
          onDrawRoute={() =>
            onDrawRoute(
              plan.id,
              plan.routes.map((route) => route.color),
            )
          }
          onPickPoint={onPickPoint}
        />
      ) : null,
    forms:
      view === "forms" ? (
        <>
          <Forms
            plan={plan}
            picking={picking}
            me={myId}
            today={today}
            onOpen={(formId, mode) =>
              setFormSheet({ formId, mode, direct: mode === "verbs" })
            }
          />
          {adds.has("form") ? (
            <ListEnd>
              <Button
                label={planAddVerbLabel("form")}
                icon="add"
                variant="outlineAccent"
                disabled={!online || plan.forms.length >= TRIP_PLAN_MAX_FORMS}
                disabledReason={
                  online
                    ? tripPlanAtMost(TRIP_PLAN_MAX_FORMS, "forms")
                    : OFFLINE
                }
                onPress={() => setFormBuilder({ mode: "new" })}
              />
            </ListEnd>
          ) : null}
        </>
      ) : null,
    people:
      view === "people" ? (
        <PeopleView
          plan={plan}
          picking={picking}
          myId={myId}
          canInvite={adds.has("invite")}
          online={online}
          onInfo={notify}
          onError={(text) => notify(text, "error")}
          onLeaving={onLeaving}
          onGone={onGone}
        />
      ) : null,
  };

  const keys = contractSectionKeys(TRIP_PLAN_PAGE, "gps");
  // The bar stays in reach however far down the list the selection starts; the
  // rail leaving the scroll makes up its height, so no row moves.
  const pinned = (key: (typeof keys)[number]) =>
    PINNED.includes(key) || (selecting && key === "views");
  return (
    <View style={styles.screen}>
      {keys.filter(pinned).map((key) => (
        <Fragment key={key}>{sections[key]}</Fragment>
      ))}
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        {...pull.scrollProps}
        refreshControl={
          <pull.Refresh
            refreshing={refreshing}
            onRefresh={online ? onRefresh : undefined}
            enabled={online}
            tintColor={theme.accent}
          />
        }
      >
        {keys
          .filter((key) => !pinned(key))
          .map((key) => (
            <Fragment key={key}>{sections[key]}</Fragment>
          ))}
      </ScrollView>

      <PlanOptionsSheet
        cached={menuOpen ? cached : null}
        online={online}
        me={myId}
        onDownloadMap={onDownloadMap}
        onClose={() => setMenuOpen(false)}
        onEdit={() => setEditOpen(true)}
        onTripLog={() => setTripLogOpen(true)}
        onInfo={notify}
        onError={(text) => notify(text, "error")}
        onGone={onGone}
        onLeaving={onLeaving}
      />
      {tripLogMounted ? (
        <PlanTripLogSheet
          plan={tripLogOpen ? plan : null}
          online={online}
          onClose={() => setTripLogOpen(false)}
          // A toast only: the form closes itself after Log trip, and an
          // attribute added inside it saves without closing it.
          onSaved={(text, tone, action) =>
            setToast({ text, tone, action, nonce: Date.now() })
          }
          onReopen={() => setTripLogOpen(true)}
        />
      ) : null}
      <PlanDetailsSheet
        visible={editOpen}
        plan={plan}
        onClose={() => setEditOpen(false)}
        onSubmit={async (_values, patch) => {
          try {
            await patchPlan(plan.id, patch);
          } catch (err) {
            // Someone else's change, or the plan gone: fetch it, so the form
            // shows theirs, or the page goes.
            if (err instanceof ApiError) {
              const lost = err.status === 404;
              await afterPlanWrite(plan.id, lost);
              if (lost) {
                setEditOpen(false);
                return onGone(TRIP_PLAN_OFFLINE.gone);
              }
            }
            throw err;
          }
          await afterPlanWrite(plan.id);
          setEditOpen(false);
        }}
      />
      <SectionSheet
        // Closed when the caller can no longer write (archived, demoted).
        state={adds.has("section") ? sectionSheet : null}
        planId={plan.id}
        role={plan.myRole}
        sections={plan.sections}
        online={online}
        onState={setSectionSheet}
        onInfo={notify}
        onError={(text) => notify(text, "error")}
      />
      <FormSheet
        state={formSheet}
        plan={plan}
        me={myId}
        online={online}
        onState={setFormSheet}
        onInfo={notify}
        onError={notifyError}
        onEdit={(formId) => setFormBuilder({ mode: "edit", formId })}
      />
      <FormBuilderSheet
        state={adds.has("form") ? formBuilder : null}
        plan={plan}
        online={online}
        onState={setFormBuilder}
        onInfo={notify}
      />
      <Toast message={toast} onDismissed={() => setToast(null)} />
    </View>
  );
}

const sameId = (id: string) => id;
const anyRow = () => true;

/** True from the first time `open` is, for sheets that cost a mirror read. */
function useOnceOpened(open: boolean): boolean {
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return seen || open;
}

/** Above the scroll: the title and its ⋯. The notices, dates and tabs scroll
 *  with the content, so a tall nudge never eats the page. */
const PINNED: readonly SectionKeysOn<typeof TRIP_PLAN_PAGE, "gps">[] = ["hero"];

function WriteUp({
  plan,
  myRole,
  canWrite,
  online,
  onSection,
}: {
  plan: TripPlanView;
  myRole: TripPlanView["myRole"];
  /** The caller may add, edit, move and delete sections (and it's live). */
  canWrite: boolean;
  online: boolean;
  onSection: (state: SectionSheetState) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const addButton = (
    <Button
      label={planAddVerbLabel("section")}
      icon="add"
      variant="outlineAccent"
      disabled={!online}
      disabledReason={OFFLINE}
      reasonShown
      onPress={() => onSection({ mode: "add" })}
    />
  );
  // The button only dims: the words go under it (ui/Button.tsx).
  const add = canWrite ? (
    <ListEnd>
      {addButton}
      {online ? null : <Text style={styles.offline}>{OFFLINE}</Text>}
    </ListEnd>
  ) : null;
  // Dates, trip types and the caller's role: out of the header, so the body
  // has the screen.
  const dates = (
    <Text style={styles.dates}>
      {tripPlanDatesLine(plan, myRole, tripTypeLabel)}
    </Text>
  );
  if (plan.sections.length === 0)
    return (
      <>
        {dates}
        <EmptyState
          icon="notes"
          title={copy.writeUpEmptyTitle}
          hint={copy.writeUpEmptyBody}
        />
        {add}
      </>
    );
  return (
    <>
      {dates}
      {plan.sections.map((section) => (
        <View key={section.id} style={styles.section}>
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.title}
            </Text>
            {canWrite ? (
              <IconButton
                icon="overflow"
                accessibilityLabel={tripPlanActionsFor(section.title)}
                color={theme.textMuted}
                onPress={() =>
                  onSection({ mode: "verbs", sectionId: section.id })
                }
              />
            ) : null}
          </View>
          {section.body ? (
            <WriteUpBody title={section.title} body={section.body} />
          ) : (
            <Text style={styles.sectionBody}>{copy.writeUpEmpty}</Text>
          )}
        </View>
      ))}
      {add}
    </>
  );
}

function Items({
  plan,
  picking,
  online,
  addMenu,
  me,
  onInfo,
  onError,
  onDrawRoute,
  onPickPoint,
}: {
  plan: TripPlanView;
  picking: PlanPicking;
  online: boolean;
  /** The one Add a place, way or file button's menu; none on an archived plan. */
  addMenu: PlanAddMenuView | null;
  /** The caller's user id: a member changes only what they added. */
  me: string | null;
  onInfo: (message: string, tone?: "done" | "error") => void;
  onError: (message: string) => void;
  onDrawRoute: () => void;
  onPickPoint: OpenPointPicker;
}) {
  const theme = useTheme();
  const [saving, setSaving] = useState<SaveCopyTarget | null>(null);
  const [adding, setAdding] = useState(false);
  const [addGroup, setAddGroup] = useState<TripPlanItemGroup>("places");
  const addingMounted = useOnceOpened(adding);
  const [newPlaceAt, setNewPlaceAt] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  // Set while the point picker is up; its answer is taken when this page
  // is focused again, once (`takePickedPoint`). A cancelled pick answers
  // nothing.
  const atPicker = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!atPicker.current) return;
      atPicker.current = false;
      const point = takePickedPoint();
      if (point) setNewPlaceAt(point);
    }, []),
  );
  const openCopies = (group: TripPlanItemGroup) => {
    setAddGroup(group);
    setAdding(true);
  };
  const [importing, setImporting] = useState(false);
  const importWay = () => {
    setImporting(true);
    importVectorFileIntoPlan(plan.id)
      .then((outcome) => {
        if (outcome.status === "added")
          onInfo(WAY_IMPORT.addedToPlan(outcome.name));
      })
      .catch((err: unknown) => {
        console.error(err);
        onError(importFailureMessage(err, WAY_IMPORT.failed));
      })
      .finally(() => setImporting(false));
  };
  const [addingFiles, setAddingFiles] = useState(false);
  const addFiles = (source: PlanDocumentSource) => {
    pickPlanDocuments(source)
      .then(async (picked) => {
        if (picked.length === 0) return;
        setImporting(true);
        const outcome = await addPlanDocuments(plan.id, picked);
        if (outcome) onInfo(outcome.message, outcome.tone);
      })
      .catch((err: unknown) => {
        console.error(err);
        onError(PLAN_DOCUMENTS.addFailed);
      })
      .finally(() => setImporting(false));
  };
  const run: Record<PlanItemAddVerbId, () => void> = {
    copyPlace: () => openCopies("places"),
    copyWay: () => openCopies("ways"),
    newPlace: () => {
      atPicker.current = true;
      onPickPoint(null);
    },
    route: onDrawRoute,
    import: importWay,
    file: () => setAddingFiles(true),
  };
  const add = addMenu ? (
    <ListEnd>
      <PlanAddMenu
        menu={addMenu}
        online={online}
        busy={importing}
        onPick={(id) => run[id]()}
      />
      {addingMounted ? (
        <AddCopySheet
          plan={plan}
          visible={adding}
          startGroup={addGroup}
          online={online}
          me={me}
          onClose={() => setAdding(false)}
          onDone={onInfo}
        />
      ) : null}
      <PlanAddFilesSheet
        visible={addingFiles}
        onClose={() => setAddingFiles(false)}
        onPick={addFiles}
      />
      <PlanNewPlaceSheet
        planId={plan.id}
        at={newPlaceAt}
        online={online}
        onPickOnMap={onPickPoint}
        onClose={() => setNewPlaceAt(null)}
        onAdded={() => {
          setNewPlaceAt(null);
          onInfo(tripPlanAddedMessage(1, 1));
        }}
      />
    </ListEnd>
  ) : null;
  const [menuItem, setMenuItem] = useState<TripPlanItem | null>(null);
  /** The item's ⋯ (`PlanItemSheet`): its row's trailing control. */
  const menu = (item: TripPlanItem) =>
    // A leader's own item on an archived plan has no verb: no ⋯.
    planItemVerbs(
      plan.myRole,
      {
        kind: item.kind,
        mine: item.addedBy?.id === me,
        mediaType: item.kind === "media" ? item.item.mediaType : undefined,
      },
      { archived: plan.archivedAt != null },
    ).length === 0 ? undefined : (
      <IconButton
        icon="overflow"
        accessibilityLabel={tripPlanActionsFor(itemTitle(item))}
        color={theme.textMuted}
        onPress={() => setMenuItem(item)}
      />
    );
  const { assetHue } = useHues();
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [wayId, setWayId] = useState<string | null>(null);
  const [viewing, setViewing] = useState<ViewerMedia[] | null>(null);
  // A downloaded file opens from the phone; one that isn't, from its URL
  // while online (`planFileSource`).
  const files = useMemo(() => planFiles(plan), [plan]);
  const onPhone = usePlanFilesOnPhone(plan.id, files);
  const failed = (err: unknown) =>
    onInfo(messageFromError(err, TRIP_PLAN_PAGE.copy.loadFailed));
  const { ways: wayFiles, documents } = splitPlanFiles(plan.files);
  const [reading, setReading] = useState<{ uri: string; title: string } | null>(
    null,
  );
  // The file being brought to the phone to open or save, one at a time.
  const [fetching, setFetching] = useState<string | null>(null);
  const withFile = (
    file: TripPlanFile,
    failure: string,
    use: (uri: string) => Promise<void>,
  ) => {
    if (fetching) return;
    setFetching(file.id);
    planFileOnPhone(plan.id, file.id)
      .then((uri) => (uri ? use(uri) : onError(copy.itemGone)))
      .catch((err: unknown) => {
        console.error(err);
        onError(
          err instanceof NotEnoughSpaceError ||
            err instanceof ExportUnsupportedError
            ? err.message
            : messageFromError(err, failure),
        );
      })
      .finally(() => setFetching(null));
  };
  // Your own items need no byline.
  const addedBy = (item: TripPlanItem) =>
    item.addedBy?.id === me ? undefined : tripPlanAddedByLine(item.addedBy);
  // Offline, what can't open says why under its name.
  const subtitle = (addedBy: string | undefined, opens: boolean) =>
    opens || online ? addedBy : [addedBy, OFFLINE].filter(Boolean).join(" · ");
  const { places, ways, files: documentCount } = tripPlanCounts(plan);
  const counts = [places, ways, documentCount];
  if (counts.every((n) => n === 0))
    return (
      <>
        {/* An archived plan takes no add, so it doesn't invite one. */}
        {plan.archivedAt == null && (
          <EmptyState icon="place" title={copy.itemsEmpty} />
        )}
        {add}
      </>
    );
  // A heading needs a second group to divide from (shared/DESIGN.md §2).
  const headed = counts.filter((n) => n > 0).length > 1;
  return (
    <>
      {headed && plan.places.length > 0 ? (
        <SectionHeader title={copy.itemsPlaces} count={plan.places.length} />
      ) : null}
      {plan.places.map((each) => (
        <Row
          key={each.id}
          icon="place"
          hue={theme.accent}
          title={each.name}
          subtitle={addedBy(each)}
          {...pickable(picking, each.id, {
            right: menu(each),
            onPress: () => setPlaceId(each.id),
          })}
        />
      ))}
      <PlanPlaceSheet
        planId={plan.id}
        place={plan.places.find((each) => each.id === placeId) ?? null}
        online={online}
        // Opened from a way's sheet: Back returns there.
        onBack={
          plan.routes.some((each) => each.id === wayId)
            ? () => setPlaceId(null)
            : undefined
        }
        onClose={() => {
          setPlaceId(null);
          setWayId(null);
        }}
        onInfo={onInfo}
      />
      <PlanWaySheet
        planId={plan.id}
        route={
          plan.places.some((each) => each.id === placeId)
            ? null
            : (plan.routes.find((each) => each.id === wayId) ?? null)
        }
        places={plan.places}
        online={online}
        onClose={() => setWayId(null)}
        onInfo={onInfo}
        onOpenPlace={setPlaceId}
      />
      {headed && ways > 0 ? (
        <SectionHeader title={copy.itemsWays} count={ways} />
      ) : null}
      {plan.routes.map((route) => (
        <Row
          key={route.id}
          icon="route"
          hue={assetHue.route}
          title={route.name}
          // Its actions all need a connection.
          subtitle={subtitle(addedBy(route), false)}
          {...pickable(picking, route.id, {
            right: menu(route),
            onPress: () => setWayId(route.id),
          })}
        />
      ))}
      {wayFiles.map((file) => (
        <Row
          key={file.id}
          icon="importedFile"
          hue={assetHue.import}
          title={mediaDisplayName(file.item)}
          // It has no viewer that keeps it out of the caller's account: its
          // actions are its ⋯, and only Download works offline.
          subtitle={subtitle(addedBy(file), onPhone.has(file.id))}
          {...pickable(picking, file.id, {
            right: menu(file),
            onPress: () => setMenuItem(file),
          })}
        />
      ))}
      {headed && documentCount > 0 ? (
        <SectionHeader title={PLAN_DOCUMENTS.title} count={documentCount} />
      ) : null}
      {documents.map((file) => {
        const photo = planDocumentKind(file.item.mediaType) === "photo";
        const opens = online || onPhone.has(file.id);
        const open = () =>
          photo
            ? void openPlanMedia(plan.id, [file.item], files, onPhone, online)
                .then(setViewing)
                .catch(failed)
            : withFile(file, PLAN_DOCUMENTS.openFailed, async (uri) =>
                setReading({ uri, title: mediaDisplayName(file.item) }),
              );
        return (
          <Row
            key={file.id}
            icon={photo ? "photo" : "attachment"}
            hue={assetHue.import}
            title={mediaDisplayName(file.item)}
            subtitle={
              fetching === file.id
                ? PLAN_DOCUMENTS.fetching
                : subtitle(addedBy(file), opens)
            }
            {...pickable(picking, file.id, {
              right: menu(file),
              onPress: opens ? open : () => setMenuItem(file),
            })}
          />
        );
      })}
      {add}
      <PlanItemSheet
        item={liveItem(plan, menuItem) ? menuItem : null}
        current={liveItem(plan, menuItem)}
        planId={plan.id}
        role={plan.myRole}
        me={me}
        archived={plan.archivedAt != null}
        online={online}
        onPickOnMap={onPickPoint}
        onClose={() => setMenuItem(null)}
        onDownload={(file) =>
          withFile(file, PLAN_DOCUMENTS.downloadFailed, async (uri) => {
            const saved = await exportPlanFile(uri, file.item);
            if (saved) onInfo(savedMessage(saved));
          })
        }
        onPhone={menuItem != null && onPhone.has(menuItem.id)}
        onSave={(item) =>
          setSaving({
            kind: item.kind,
            id: item.id,
            title: itemTitle(item),
          })
        }
        onInfo={onInfo}
        onError={onError}
      />
      <SaveCopySheet
        planId={plan.id}
        target={saving}
        online={online}
        onClose={() => setSaving(null)}
        onDone={onInfo}
      />
      {reading ? (
        <PdfViewer
          uri={reading.uri}
          title={reading.title}
          onClose={() => setReading(null)}
        />
      ) : null}
      {viewing?.length ? (
        <MediaViewer
          items={viewing}
          startIndex={0}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </>
  );
}

/** An item as the plan now has it; null once it is gone. */
function liveItem(
  plan: TripPlanView,
  item: TripPlanItem | null,
): TripPlanItem | null {
  if (!item) return null;
  const rows: readonly TripPlanItem[] =
    item.kind === "place"
      ? plan.places
      : item.kind === "route"
        ? plan.routes
        : plan.files;
  return rows.find((each) => each.id === item.id) ?? null;
}

function Forms({
  plan,
  picking,
  me,
  today,
  onOpen,
}: {
  plan: TripPlanView;
  picking: PlanPicking;
  /** The caller's user id, for a leader's tally. */
  me: string | null;
  /** For `tripPlanFormUnanswered`: an archived or finished plan marks none. */
  today: DateOnly;
  /** The form's sheet, read or on its ⋯ (`verbs`). */
  onOpen: (formId: string, mode: "read" | "verbs") => void;
}) {
  const theme = useTheme();
  const { assetHue } = useHues();
  // The row offers the form's verbs as its sheet does (shared/DESIGN.md §9).
  const verbs = planVerbsFor(PLAN_FORM_VERBS, "gps", plan.myRole, {
    archived: plan.archivedAt != null,
  });
  if (plan.forms.length === 0)
    return (
      <EmptyState
        icon="form"
        title={copy.formsEmpty}
        hint={
          plan.myRole === "leader"
            ? copy.formsEmptyBodyLeader
            : copy.formsEmptyBody
        }
      />
    );
  return plan.forms.map((form) => {
    const tally = me ? tripPlanFormTally(plan, form, me) : null;
    const pending = tripPlanFormUnanswered(plan, form, today);
    return (
      <Row
        key={form.id}
        icon="form"
        hue={assetHue.plan}
        title={form.title}
        subtitle={
          form.visibleTo === "leaders" ? copy.seenByLeaders : copy.seenByMembers
        }
        // The pills sit under the line: beside the ⋯ they squeezed the title.
        footer={
          pending || tally ? (
            <FormFooter pending={pending} tally={tally} me={me} />
          ) : undefined
        }
        {...pickable(picking, form.id, {
          onPress: () => onOpen(form.id, "read"),
          right:
            verbs.length > 0 ? (
              <IconButton
                icon="overflow"
                accessibilityLabel={`${TRIP_PLAN_FORMS.copy.actions}: ${form.title}`}
                color={theme.textMuted}
                onPress={() => onOpen(form.id, "verbs")}
              />
            ) : undefined,
        })}
      />
    );
  });
}

/** Under a form's line: whether the caller still owes it, and a leader's
 *  tally with who hasn't. The pills sit under the line: beside the ⋯ they
 *  squeezed the title. */
function FormFooter({
  pending,
  tally,
  me,
}: {
  pending: boolean;
  tally: ReturnType<typeof tripPlanFormTally>;
  me: string | null;
}) {
  const styles = useStyles();
  return (
    <View style={styles.formFooter}>
      {pending ? (
        <View style={styles.pills}>
          <StatusPill label={copy.pillNotAnswered} tone="warning" />
        </View>
      ) : null}
      {tally
        ? tripPlanFormTallyLines(tally, me ?? undefined, pending).map(
            (line) => (
              <Text key={line} style={styles.age}>
                {line}
              </Text>
            ),
          )
        : null}
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  screen: { flex: 1, backgroundColor: theme.page },
  formFooter: { gap: spacing(0.5) },
  age: { ...muted(theme, textRole.detail) },
  offline: { ...muted(theme, textRole.detail), textAlign: "center" },
  pills: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing(1),
  },
  // The scroll content already pads the sides; padding here doubled them.
  notice: { paddingTop: spacing(1) },
  dates: { ...muted(theme, textRole.detail), paddingTop: spacing(1) },
  rail: { paddingVertical: spacing(1) },
  // Out of the scroll: its side padding is the bar's own, and the gap under it.
  railPinned: { paddingHorizontal: spacing(2), paddingBottom: spacing(2) },
  body: { flex: 1 },
  bodyContent: {
    paddingHorizontal: spacing(2),
    gap: spacing(1),
    paddingBottom: spacing(4),
  },
  section: { gap: spacing(1) },
  // A section's title is a real title (Logjam Web's h3), larger than the bold
  // line a Markdown heading demotes to, so it stays above its own body.
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: formRhythm.section,
  },
  sectionTitle: { ...textRole.heading, color: theme.text, flex: 1 },
  sectionBody: { ...textRole.body, color: theme.text },
}));
