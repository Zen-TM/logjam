// A plan's page: "what do I need to know and do for this trip?" Drawn from
// `TRIP_PLAN_PAGE` and rendered from the one full fetch (GET /plans/:id).
// Every write refetches it: the plan is shared, and what someone else changed
// meanwhile is part of the answer. Verbs are `planVerbs.ts`, by role.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  contractSectionKeys,
  PLAN_FORM_VERBS,
  planDeleteConfirm,
  formatBytes,
  planLeaveConfirm,
  planAddVerbLabel,
  tripPlanAddedMessage,
  TRIP_PLAN_MAX_FORMS,
  planLeaveDeleteAddedLabel,
  planFormDeleteConfirm,
  planSectionDeleteConfirm,
  planVerbs,
  planVerbsFor,
  PLAN_ADD_VERBS,
  planItemAddMenu,
  planBulkSelectable,
  PLAN_VERBS,
  planSectionsMoved,
  planSectionVerbs,
  todayDateKey,
  TRIP_PLAN_FORMS,
  TRIP_PLAN_OFFLINE,
  TRIP_PLAN_PAGE,
  tripPlanCounts,
  tripPlanGoing,
  tripPlanLeaveState,
  tripPlanDatesLine,
  tripPlanIsDated,
  tripPlanIsOver,
  tripPlanFormUnanswered,
  tripPlanFormsToAnswer,
  tripPlanFormsToAnswerLine,
  tripPlanFormTally,
  tripPlanFormTallyLines,
  tripPlanNotice,
  tripTypeLabel,
  type PlanAddVerbId,
  type TripPlanItemGroup,
  type PlanFormVerbId,
  type PlanSectionVerbId,
  type PlanVerb,
  type PlanVerbId,
  type SectionKeysOn,
  type TripPlanPageView,
  type StandaloneFile,
  type TripPlanFormView,
  type TripPlanItem,
  type TripPlanSectionView,
  type TripPlanView,
  t,
} from "@logjam/shared";
import {
  Button,
  Checkbox,
  ChipRail,
  EmptyState,
  ErrorState,
  Hero,
  IconButton,
  IconTile,
  ListEnd,
  LoadingState,
  Menu,
  Row,
  StatusPill,
  useEscape,
  SelectionHint,
} from "../../ui";
import { useToast } from "../feedback/ToastProvider";
import { messageFromError } from "../../errors/messageFromError";
import ConfirmDialog from "../dialogs/ConfirmDialog";
import {
  archivePlan,
  createForm,
  createSection,
  deleteForm,
  deletePlan,
  deleteSection,
  leavePlan,
  patchForm,
  patchPlan,
  patchSection,
  putAnswer,
  type RefetchPlan,
  reorderSections,
} from "../../plansApi";
import PlanDetailsDialog from "./PlanDetailsDialog";
import PlanSectionDialog from "./PlanSectionDialog";
import PlanAnswerDialog from "./PlanAnswerDialog";
import PlanFormBuilderDialog from "./PlanFormBuilderDialog";
import PlanFormPage from "./PlanFormPage";
import PlanPrintDialog from "./PlanPrintDialog";
import PlanBulkBar, { PlanPickTile, type PlanPicking } from "./PlanBulkBar";
import PlanPeople from "./PlanPeople";
import PlanInvitePage from "./PlanInvitePage";
import PlanItems from "./PlanItems";
import PlanPlacePage from "./PlanPlacePage";
import PlanWayPage from "./PlanWayPage";
import PlanAddCopyDialog from "./PlanAddCopyDialog";
import PlanAddFilesDialog from "./PlanAddFilesDialog";
import PlanNewPlaceDialog from "./PlanNewPlaceDialog";
import { useRowSelection } from "../sidebar/panels/useRowSelection";
import { useWayImport } from "../sidebar/panels/useWayImport";
import type { PlanViewed } from "./plansModel";
import PlanTripLogPlacesDialog from "./PlanTripLogPlacesDialog";
import type { TPlace, TRoute, TUser } from "../../placeUtils";
import { addedBy } from "./plansModel";
import { menuEntries } from "./planMenu";
import { useShowOnMap } from "../sidebar/showOnMap";
import WriteUpBody from "./WriteUpBody";
import classes from "./plans.module.css";

const copy = TRIP_PLAN_PAGE.copy;
const formsCopy = TRIP_PLAN_FORMS.copy;

export default function PlanDetailPanel({
  view,
  error,
  gone = false,
  name,
  refetch,
  own,
  currentUser,
  onOwnChanged,
  onOpenItem,
  viewRequest = null,
  onViewRequestConsumed,
  onViewChange,
  initialViewing = null,
  onViewingChange,
  onPickPoint,
  pickingPoint,
  onDrawRoute,
  onBack,
  backLabel = copy.back,
  onBlocked,
  onPlansChanged,
  onStartTripLog,
  myUserId,
  initialView = "writeUp",
}: {
  /** The full fetch (App holds it: the map draws the plan's items too). */
  view: TripPlanView | null;
  error: string | null;
  /** The first load found no such plan for the caller: nothing to retry. */
  gone?: boolean;
  /** The plan's name from the list, for the hero while the page loads. */
  name?: string;
  /** Fetch the plan again; `quiet` after a write whose failure was just said. */
  refetch: RefetchPlan;
  /** The caller's own lists, for Add a place or way. */
  own: {
    places: TPlace[];
    routes: TRoute[];
    files: StandaloneFile[];
  };
  currentUser: TUser | null;
  /** A copy saved out of the plan landed in the caller's own lists. */
  onOwnChanged: () => void;
  /** Fit the map to a plan item. */
  onOpenItem: (item: TripPlanItem) => void;
  /** A plan place or way pressed on the map: show its page. */
  viewRequest?: PlanViewed | null;
  onViewRequestConsumed?: () => void;
  /** The view shown, for coming back to it. */
  onViewChange?: (view: TripPlanPageView) => void;
  /** The place or way page open, for coming back to it. */
  initialViewing?: PlanViewed | null;
  onViewingChange?: (viewing: PlanViewed | null) => void;
  /** The map's pick-a-point flow: `onPicked` hears the point chosen. */
  onPickPoint: (
    onPicked: (latitude: number, longitude: number) => void,
  ) => void;
  pickingPoint: boolean;
  /** Hand the map to the route tool; a save adds the way to this plan. */
  onDrawRoute: (plan: TripPlanView) => void;
  onBack: () => void;
  /** What the arrow says when the page was opened from elsewhere: "Back to <where>". */
  backLabel?: string;
  /** Someone in the plan was blocked: every share between the two is gone. */
  onBlocked: () => void;
  /** Something the list shows changed (name, dates, archive, membership). */
  onPlansChanged: () => void;
  /** The real trip form, pre-filled; `placeIds` are the caller's copies,
   *  `placeTypeIds` their types. */
  onStartTripLog: (
    plan: TripPlanView,
    places: { placeIds: string[]; placeTypeIds: string[] },
  ) => void;
  myUserId: string | null;
  initialView?: TripPlanPageView;
}) {
  const toast = useToast();
  const showOnMap = useShowOnMap();
  const [copyOn, setCopyOn] = useState<TripPlanItemGroup>("places");
  const [addingCopy, setAddingCopy] = useState(false);
  const [newPlaceAt, setNewPlaceAt] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  // An import into the plan is charged to the importer, so their meter moves.
  const wayImport = useWayImport(() => {
    refetch();
    onOwnChanged();
  }, view?.id);
  const [tab, setTabState] = useState<TripPlanPageView>(initialView);
  const [editing, setEditing] = useState(false);
  const [sectionOpen, setSectionOpen] = useState<{ id: string | null } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<
    | { kind: "delete" | "leave" }
    | { kind: "section"; section: TripPlanSectionView }
    | { kind: "form"; form: TripPlanFormView }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [pickingTripPlaces, setPickingTripPlaces] = useState(false);
  const [deleteAdded, setDeleteAdded] = useState(false);
  // A form's page, one step inside the Forms view; and its two dialogs.
  const [openFormId, setOpenFormId] = useState<string | null>(null);
  // A place's or way's page, one step inside the plan.
  const [viewing, setViewing] = useState<PlanViewed | null>(initialViewing);
  const [requestSeen, setRequestSeen] = useState<PlanViewed | null>(null);
  if (viewRequest !== requestSeen) {
    setRequestSeen(viewRequest);
    if (viewRequest) {
      setViewing(viewRequest);
      setInviting(false);
    }
  }
  const inStep = inviting || viewing != null || openFormId != null;
  // A step inside the plan covers the list, so its keys pick nothing there.
  const selectable =
    view && !inStep ? planBulkSelectable(view, tab, myUserId) : [];
  const { rootRef, selectedIds, selecting, toggle, clear, selectOnly } =
    useRowSelection(selectable);
  const picking: PlanPicking = { selectable, selectedIds, selecting, toggle };
  const setTab = (next: TripPlanPageView) => {
    if (next !== tab) clear();
    setTabState(next);
  };
  // Focus follows a step inside the plan (a form's page, Invite people): in,
  // onto its back arrow; out, onto what opened it. Both are gone from the
  // page otherwise.
  const lastOpenedForm = useRef<string | null>(null);
  const focusSoon = (selector: string) =>
    requestAnimationFrame(() =>
      rootRef.current?.querySelector<HTMLElement>(selector)?.focus(),
    );
  const openFormPage = (id: string) => {
    lastOpenedForm.current = id;
    setOpenFormId(id);
    focusSoon("header button");
  };
  const closeFormPage = () => {
    setOpenFormId(null);
    focusSoon(
      `[data-form-id="${lastOpenedForm.current}"] button:not([role=checkbox])`,
    );
  };
  // What opening a place's or way's page does besides showing it, so every
  // way there fits the map.
  const arriveAt = ({ kind, id }: PlanViewed) => {
    const items: readonly TripPlanItem[] =
      (kind === "place" ? view?.places : view?.routes) ?? [];
    const item = items.find((each) => each.id === id);
    if (item) onOpenItem(item);
    focusSoon("header button");
  };
  const openItemPage = (next: PlanViewed) => {
    setViewing(next);
    arriveAt(next);
  };
  const closeItemPage = () => {
    setViewing(viewing?.from ?? null);
    if (viewing?.from) focusSoon("header button");
  };
  useEffect(() => {
    if (!viewRequest || !view) return;
    arriveAt(viewRequest);
    onViewRequestConsumed?.();
  });
  useEffect(() => onViewingChange?.(viewing), [viewing, onViewingChange]);
  useEffect(() => onViewChange?.(tab), [tab, onViewChange]);
  const openInvite = () => {
    setTab("people");
    setInviting(true);
    focusSoon("header button");
  };
  const closeInvite = () => {
    setInviting(false);
    focusSoon("[data-invite-people]");
  };
  // Escape steps back out of a form's page, a place's page or Invite people,
  // as the back arrow does. Only while one is open: on the plan's own page
  // the press is left to whatever holds it.
  useEscape(inStep ? rootRef : null, () => {
    if (inviting) closeInvite();
    else if (viewing != null) closeItemPage();
    else closeFormPage();
  });
  const [addingFiles, setAddingFiles] = useState(false);
  const [answering, setAnswering] = useState<string | null>(null);
  const [building, setBuilding] = useState<{ id: string | null } | null>(null);

  if (!view) {
    return (
      <div className={classes.root}>
        <Hero
          title={name ?? copy.loading}
          onBack={onBack}
          backLabel={backLabel}
        />
        <div className={classes.emptyArea} role="status">
          {gone ? (
            <EmptyState icon="plan" title={TRIP_PLAN_OFFLINE.gone} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => refetch()} />
          ) : (
            <LoadingState label={copy.loading} />
          )}
        </div>
      </div>
    );
  }

  const plan = view;
  const role = plan.myRole;
  const today = todayDateKey();
  const archived = plan.archivedAt != null;
  const over = tripPlanIsOver(plan, today);
  const notice = tripPlanNotice({ archived, over });
  const toAnswer = tripPlanFormsToAnswer(plan, today);
  /** A form's "3 of 5 answered" lines, for a leader. */
  const tallyLines = (form: TripPlanFormView) => {
    const tally = myUserId ? tripPlanFormTally(plan, form, myUserId) : null;
    return tally ? tripPlanFormTallyLines(tally) : [];
  };

  async function run(
    action: () => Promise<unknown>,
    failure: string,
    success?: string,
  ) {
    setBusy(true);
    try {
      await action();
      if (success) toast.done(success);
      refetch();
      return true;
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, failure));
      refetch({ quiet: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  // A step that asks nothing is skipped: no places, straight to the form.
  const startTripLog = () =>
    plan.places.length > 0
      ? setPickingTripPlaces(true)
      : onStartTripLog(plan, { placeIds: [], placeTypeIds: [] });

  const planVerbRunners: Record<PlanVerbId, () => void> = {
    edit: () => setEditing(true),
    print: () => setPrinting(true),
    tripLog: startTripLog,
    archive: () =>
      void run(
        () => archivePlan(plan.id, true),
        copy.archiveFailed,
        copy.archived,
      ).then((ok) => ok && onPlansChanged()),
    unarchive: () =>
      void run(
        () => archivePlan(plan.id, false),
        copy.archiveFailed,
        copy.unarchived,
      ).then((ok) => ok && onPlansChanged()),
    leave: () => {
      setDeleteAdded(false);
      setConfirm({ kind: "leave" });
    },
    delete: () => setConfirm({ kind: "delete" }),
  };

  const addRunners: Record<PlanAddVerbId, () => void> = {
    section: () => setSectionOpen({ id: null }),
    copyPlace: () => {
      setTab("items");
      setCopyOn("places");
      setAddingCopy(true);
    },
    copyWay: () => {
      setTab("items");
      setCopyOn("ways");
      setAddingCopy(true);
    },
    newPlace: () => {
      setTab("items");
      onPickPoint((latitude, longitude) =>
        setNewPlaceAt({ latitude, longitude }),
      );
    },
    route: () => onDrawRoute(plan),
    import: () => {
      setTab("items");
      wayImport.openPicker();
    },
    file: () => {
      setTab("items");
      setAddingFiles(true);
    },
    form: () => {
      setTab("forms");
      setBuilding({ id: null });
    },
    invite: () => openInvite(),
  };

  const moveSection = (index: number, by: -1 | 1) => {
    const ids = planSectionsMoved(
      plan.sections.map((section) => section.id),
      index,
      by,
    );
    if (ids)
      void run(() => reorderSections(plan.id, ids), copy.sectionMoveFailed);
  };

  const sectionVerbs = (index: number) =>
    planSectionVerbs("web", role, {
      archived,
      index,
      count: plan.sections.length,
    });
  const sectionRunners = (
    section: TripPlanSectionView,
    index: number,
  ): Record<PlanSectionVerbId, () => void> => ({
    edit: () => setSectionOpen({ id: section.id }),
    moveUp: () => moveSection(index, -1),
    moveDown: () => moveSection(index, 1),
    delete: () => setConfirm({ kind: "section", section }),
  });

  const itemAdd = planItemAddMenu("web", role, archived);
  const addVerbs = planVerbsFor(PLAN_ADD_VERBS, "web", role, {
    archived,
  }) as PlanVerb<PlanAddVerbId>[];
  const canAddSection = addVerbs.some((verb) => verb.id === "section");
  const heroVerbs = planVerbs("web", role, {
    archived,
    dated: tripPlanIsDated(plan),
    over,
    ...tripPlanLeaveState(plan),
  });
  // The empty state's button and the end of the write-up's are the same one.
  const addSectionButton = canAddSection && (
    <Button
      variant="filled"
      icon="add"
      onClick={() => setSectionOpen({ id: null })}
    >
      {planAddVerbLabel("section")}
    </Button>
  );
  const canBuildForms = addVerbs.some((verb) => verb.id === "form");
  const formsFull = plan.forms.length >= TRIP_PLAN_MAX_FORMS;
  const formsFullReason = t`${TRIP_PLAN_MAX_FORMS} forms at most`;
  // The empty state's button and the end of the forms' are the same one.
  const addFormButton = canBuildForms && (
    <Button
      variant="filled"
      icon="add"
      disabled={formsFull}
      disabledReason={formsFullReason}
      onClick={() => setBuilding({ id: null })}
    >
      {planAddVerbLabel("form")}
    </Button>
  );

  const counts = tripPlanCounts(plan);

  const going = tripPlanGoing(plan.members);
  const viewOptions = [
    { value: "writeUp" as const, label: copy.viewWriteUp },
    {
      value: "items" as const,
      label: copy.viewItems,
      // A zero is left out (shared/DESIGN.md §11).
      count: counts.places + counts.ways + counts.files || undefined,
    },
    {
      value: "forms" as const,
      label: copy.viewForms,
      count: plan.forms.length || undefined,
    },
    {
      value: "people" as const,
      label: copy.viewPeople,
      count: going.length || undefined,
    },
  ];

  const formVerbs = planVerbsFor(PLAN_FORM_VERBS, "web", role, { archived });
  const formRunners = (
    form: TripPlanFormView,
  ): Record<PlanFormVerbId, () => void> => ({
    edit: () => setBuilding({ id: form.id }),
    delete: () => setConfirm({ kind: "form", form }),
  });
  const sections: Record<
    SectionKeysOn<typeof TRIP_PLAN_PAGE, "web">,
    ReactNode
  > = {
    hero: (
      <Hero
        title={plan.name}
        onBack={onBack}
        backLabel={backLabel}
        actions={
          <>
            {addVerbs.length === 1 ? (
              // One entry is a button, not a menu of one.
              <Button
                compact
                variant="filled"
                icon="add"
                onClick={addRunners[addVerbs[0].id]}
              >
                {addVerbs[0].label}
              </Button>
            ) : (
              addVerbs.length > 1 && (
                <Menu
                  label={copy.addMenu}
                  placement="bottom-end"
                  entries={addVerbs.map((verb) => ({
                    id: verb.id,
                    label: verb.label,
                    icon: verb.icon,
                    onSelect: addRunners[verb.id],
                    disabledReason:
                      verb.id === "form" && formsFull
                        ? formsFullReason
                        : undefined,
                  }))}
                  trigger={(props) => (
                    <Button
                      {...props}
                      compact
                      variant="filled"
                      icon="add"
                      trailingIcon="expand"
                    >
                      {copy.add}
                    </Button>
                  )}
                />
              )
            )}
            <Menu
              label={copy.actions}
              title={plan.name}
              placement="bottom-end"
              entries={menuEntries(heroVerbs, (id) => planVerbRunners[id]())}
              trigger={(props) => (
                <IconButton {...props} icon="overflow" label={copy.actions} />
              )}
            />
          </>
        }
      />
    ),
    notices: (
      <>
        {notice && (
          <div className={classes.noticeCard}>
            <Row
              leading={
                <IconTile icon={notice.icon} hue="var(--color-accent)" />
              }
              title={notice.text}
              footer={
                notice.kind === "over" ? (
                  <Button compact onClick={startTripLog}>
                    {PLAN_VERBS.find((verb) => verb.id === "tripLog")!.label}
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
        {toAnswer.forms.length > 0 &&
          (tab === "writeUp" || tab === "forms") && (
            <div className={classes.noticeCard}>
              <Row
                accentEdge={toAnswer.urgent ? "warning" : false}
                leading={
                  <IconTile
                    icon="form"
                    hue={
                      toAnswer.urgent
                        ? "var(--color-warning)"
                        : "var(--color-accent)"
                    }
                  />
                }
                title={tripPlanFormsToAnswerLine(toAnswer.forms.length)}
                footer={toAnswer.forms.map((form) => (
                  <Button
                    key={form.id}
                    compact
                    onClick={() => setAnswering(form.id)}
                  >
                    {form.title}
                  </Button>
                ))}
              />
            </div>
          )}
      </>
    ),
    views: (
      <div className={classes.rails}>
        {selecting ? (
          <PlanBulkBar
            plan={plan}
            view={tab}
            myUserId={myUserId}
            selectedIds={selectedIds}
            onClear={clear}
            onSelectOnly={selectOnly}
            onChanged={refetch}
            onOwnChanged={onOwnChanged}
          />
        ) : (
          <ChipRail
            label={copy.views}
            options={viewOptions}
            value={tab}
            onChange={setTab}
          />
        )}
      </div>
    ),
    writeUp: tab === "writeUp" && (
      <div className={classes.list}>
        <p className={classes.writeUpDates}>
          {tripPlanDatesLine(plan, role, tripTypeLabel)}
        </p>
        {plan.sections.length === 0 ? (
          <EmptyState
            icon="notes"
            title={copy.writeUpEmptyTitle}
            body={copy.writeUpEmptyBody}
            actions={addSectionButton}
          />
        ) : (
          plan.sections.map((section, index) => (
            <section
              key={section.id}
              className={classes.section}
              aria-labelledby={`section-${section.id}`}
            >
              <div className={classes.sectionHead}>
                <h3
                  id={`section-${section.id}`}
                  className={classes.sectionTitle}
                >
                  {section.title}
                </h3>
                {sectionVerbs(index).length > 0 && (
                  <Menu
                    label={t`Actions for ${section.title}`}
                    title={section.title}
                    placement="bottom-end"
                    entries={menuEntries(sectionVerbs(index), (id) =>
                      sectionRunners(section, index)[id](),
                    )}
                    trigger={(props) => (
                      <IconButton
                        {...props}
                        icon="overflow"
                        label={t`Actions for ${section.title}`}
                      />
                    )}
                  />
                )}
              </div>
              {section.body ? (
                <WriteUpBody title={section.title} body={section.body} />
              ) : (
                <p className={classes.note}>{copy.sectionEmpty}</p>
              )}
            </section>
          ))
        )}
        {plan.sections.length > 0 && canAddSection && (
          <ListEnd>{addSectionButton}</ListEnd>
        )}
      </div>
    ),
    showOnMap:
      tab === "items" && plan.places.length + plan.routes.length > 0 ? (
        <div className={classes.showOnMap}>
          <Button
            icon="map"
            variant="outline"
            onClick={() => showOnMap?.({ kind: "plan", view: tab })}
          >
            {copy.showOnMap}
          </Button>
        </div>
      ) : null,
    items: tab === "items" && (
      <PlanItems
        picking={picking}
        plan={plan}
        myUserId={myUserId}
        pointPick={{ onPickPoint, picking: pickingPoint }}
        onChanged={refetch}
        onSaved={onOwnChanged}
        add={itemAdd}
        onAdd={(id) => addRunners[id]()}
        onView={(item) => openItemPage({ kind: item.kind, id: item.id })}
      />
    ),
    forms: tab === "forms" && (
      <div className={classes.list}>
        {plan.forms.length === 0 ? (
          <EmptyState
            icon="form"
            title={copy.formsEmpty}
            body={
              role === "leader"
                ? copy.formsEmptyBodyLeader
                : copy.formsEmptyBody
            }
            actions={addFormButton}
          />
        ) : (
          plan.forms.map((form) => (
            <Row
              key={form.id}
              title={form.title}
              subtitle={[
                form.visibleTo === "leaders"
                  ? copy.seenByLeaders
                  : copy.seenByMembers,
                // Who is missing is on the form's page; a long list would
                // stretch the row.
                ...tallyLines(form).slice(0, 1),
              ].join(" · ")}
              selected={selectedIds.includes(form.id)}
              leading={
                <PlanPickTile
                  id={form.id}
                  name={form.title}
                  tile={<IconTile icon="form" hue="var(--hue-plan)" />}
                  picking={picking}
                />
              }
              data-form-id={form.id}
              onOpen={() => openFormPage(form.id)}
              // What the caller hasn't answered, a leader too (the card above
              // leaves leaders out);
              // then the form's own verbs, as on its page.
              trailing={
                <>
                  {tripPlanFormUnanswered(plan, form, today) && (
                    <StatusPill label={copy.pillNotAnswered} tone="warning" />
                  )}
                  {formVerbs.length > 0 && !selecting && (
                    <Menu
                      label={`${formsCopy.actions}: ${form.title}`}
                      title={form.title}
                      placement="right-start"
                      entries={menuEntries(formVerbs, (id) =>
                        formRunners(form)[id](),
                      )}
                      trigger={(props) => (
                        <IconButton
                          {...props}
                          icon="overflow"
                          label={`${formsCopy.actions}: ${form.title}`}
                        />
                      )}
                    />
                  )}
                </>
              }
            />
          ))
        )}
        {plan.forms.length > 0 && canBuildForms && (
          <ListEnd>{addFormButton}</ListEnd>
        )}
      </div>
    ),
    people: tab === "people" && (
      <PlanPeople
        picking={picking}
        plan={plan}
        myUserId={myUserId}
        onChanged={refetch}
        onInvite={openInvite}
        onBlocked={(left) => {
          onBlocked();
          onPlansChanged();
          if (left) onBack();
          else refetch();
        }}
      />
    ),
  };

  const editingSection =
    sectionOpen?.id != null
      ? plan.sections.find((section) => section.id === sectionOpen.id)
      : undefined;
  const deleteCopy = planDeleteConfirm(plan.name, counts);
  const leaveCopy = planLeaveConfirm(plan.name);
  const mineCount = myUserId
    ? addedBy(plan, myUserId)
    : { places: 0, ways: 0, files: 0, bytes: 0 };
  const sectionCopy =
    confirm?.kind === "section"
      ? planSectionDeleteConfirm(confirm.section.title)
      : null;

  const openForm = plan.forms.find((form) => form.id === openFormId);
  const viewingPlace = plan.places.find((place) => place.id === viewing?.id);
  const viewingRoute = plan.routes.find((route) => route.id === viewing?.id);
  const answeringForm = plan.forms.find((form) => form.id === answering);
  const buildingForm =
    building?.id != null
      ? plan.forms.find((form) => form.id === building.id)
      : undefined;
  const formCopy =
    confirm?.kind === "form" ? planFormDeleteConfirm(confirm.form) : null;

  return (
    <div ref={rootRef} className={classes.root}>
      {inviting ? (
        <PlanInvitePage plan={plan} onBack={closeInvite} onInvited={refetch} />
      ) : viewingPlace ? (
        <PlanPlacePage place={viewingPlace} onBack={closeItemPage} />
      ) : viewingRoute ? (
        <PlanWayPage
          route={viewingRoute}
          place={plan.places.find((each) => each.id === viewingRoute.placeId)}
          onOpenPlace={(id) =>
            openItemPage({ kind: "place", id, from: viewing ?? undefined })
          }
          onBack={closeItemPage}
        />
      ) : openForm ? (
        <PlanFormPage
          form={openForm}
          role={role}
          archived={archived}
          members={plan.members}
          tally={tallyLines(openForm)}
          onBack={closeFormPage}
          onAnswer={() => setAnswering(openForm.id)}
          onVerb={(id) => formRunners(openForm)[id]()}
        />
      ) : (
        contractSectionKeys(TRIP_PLAN_PAGE, "web", showOnMap != null).map(
          (key) => <Fragment key={key}>{sections[key]}</Fragment>,
        )
      )}

      {selecting && <SelectionHint />}

      {pickingTripPlaces && (
        <PlanTripLogPlacesDialog
          places={plan.places}
          // The trip API takes only the caller's own places, not a shared one.
          own={own.places.filter((place) => place.ownerId === myUserId)}
          onClose={() => setPickingTripPlaces(false)}
          onDone={(placeIds, placeTypeIds) => {
            setPickingTripPlaces(false);
            onStartTripLog(plan, { placeIds, placeTypeIds });
          }}
        />
      )}
      {addingCopy && (
        <PlanAddCopyDialog
          planId={plan.id}
          plan={plan}
          {...own}
          user={currentUser}
          startOn={copyOn}
          onAdded={() => {
            refetch();
            onOwnChanged();
          }}
          onClose={() => setAddingCopy(false)}
        />
      )}
      {wayImport.input}
      {addingFiles && (
        <PlanAddFilesDialog
          planId={plan.id}
          onAdded={() => {
            refetch();
            onOwnChanged();
          }}
          onClose={() => setAddingFiles(false)}
        />
      )}
      {newPlaceAt && (
        <PlanNewPlaceDialog
          pointPick={{ onPickPoint, picking: pickingPoint }}
          planId={plan.id}
          at={newPlaceAt}
          onSaved={() => {
            setNewPlaceAt(null);
            toast.done(tripPlanAddedMessage(1, 1));
            refetch();
          }}
          onClose={() => setNewPlaceAt(null)}
        />
      )}
      {printing && (
        <PlanPrintDialog plan={plan} onClose={() => setPrinting(false)} />
      )}
      {answeringForm && (
        <PlanAnswerDialog
          open
          form={answeringForm}
          // Quiet: the dialog has said the 409 above its submit.
          onStale={() => refetch({ quiet: true })}
          onClose={() => setAnswering(null)}
          onSubmit={async (answers) => {
            await putAnswer(plan.id, answeringForm.id, {
              answers,
              visibleTo: answeringForm.visibleTo,
              formUpdatedAt: answeringForm.updatedAt,
            });
            setAnswering(null);
            toast.done(formsCopy.saved);
            refetch();
          }}
        />
      )}
      <PlanFormBuilderDialog
        open={building != null}
        planId={plan.id}
        form={buildingForm}
        onStale={() => refetch({ quiet: true })}
        onClose={() => setBuilding(null)}
        onSubmit={async (values, patch) => {
          const saved = buildingForm
            ? await patchForm(plan.id, buildingForm.id, patch)
            : await createForm(plan.id, values);
          setBuilding(null);
          refetch({ savedRow: saved });
        }}
      />
      <ConfirmDialog
        open={formCopy != null}
        copy={formCopy}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind !== "form") return;
          const id = confirm.form.id;
          void run(
            () => deleteForm(plan.id, id),
            formsCopy.deleteFailed,
            formsCopy.deleted,
          ).then((done) => {
            setConfirm(null);
            if (done) closeFormPage();
          });
        }}
      />

      <PlanDetailsDialog
        open={editing}
        plan={plan}
        onClose={() => setEditing(false)}
        onSubmit={async (_values, patch) => {
          let saved;
          try {
            saved = await patchPlan(plan.id, patch);
          } catch (err) {
            // The dialog says it, above its submit.
            refetch({ quiet: true });
            throw err;
          }
          refetch({ saved });
          setEditing(false);
          onPlansChanged();
        }}
      />
      <PlanSectionDialog
        open={sectionOpen != null}
        sectionId={sectionOpen?.id ?? null}
        section={editingSection}
        onStale={() => refetch({ quiet: true })}
        onClose={() => setSectionOpen(null)}
        onSubmit={async (values, patch) => {
          const saved = sectionOpen?.id
            ? await patchSection(plan.id, sectionOpen.id, patch)
            : await createSection(plan.id, values);
          setSectionOpen(null);
          refetch({ savedRow: saved });
        }}
      />
      <ConfirmDialog
        open={confirm?.kind === "delete"}
        copy={deleteCopy}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          try {
            setBusy(true);
            await deletePlan(plan.id);
            toast.done(copy.deleted);
            setConfirm(null);
            onPlansChanged();
            onBack();
          } catch (err) {
            console.error(err);
            toast.error(messageFromError(err, copy.deleteFailed));
          } finally {
            setBusy(false);
          }
        }}
      />
      <ConfirmDialog
        open={confirm?.kind === "leave"}
        copy={leaveCopy}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          try {
            setBusy(true);
            await leavePlan(plan.id, deleteAdded);
            toast.done(copy.left);
            setConfirm(null);
            onPlansChanged();
            onBack();
          } catch (err) {
            console.error(err);
            toast.error(messageFromError(err, copy.leaveFailed));
          } finally {
            setBusy(false);
          }
        }}
      >
        {mineCount.places + mineCount.ways + mineCount.files > 0 && (
          <Checkbox
            label={planLeaveDeleteAddedLabel(
              mineCount,
              mineCount.bytes > 0 ? formatBytes(mineCount.bytes) : undefined,
            )}
            checked={deleteAdded}
            onChange={setDeleteAdded}
          />
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={sectionCopy != null}
        copy={sectionCopy}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind !== "section") return;
          const id = confirm.section.id;
          void run(
            () => deleteSection(plan.id, id),
            copy.sectionDeleteFailed,
            copy.sectionDeleted,
          ).then(() => setConfirm(null));
        }}
      />
    </div>
  );
}
