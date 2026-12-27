// Several of a plan's things at once: the bar that takes the view rail's place
// while rows are picked, and what picking does to a row. What a selection
// offers, its words and its run are shared (`planBulkOffers`,
// `runPlanBulkSteps`); Logjam Web's twin is its own PlanBulkBar.
import { useState } from "react";
import { View, type ViewStyle } from "react-native";
import {
  listSelectionLabel,
  PLAN_BULK_ROLE_LABEL,
  PLAN_BULK_UNPICKABLE,
  planBulkOffers,
  runPlanBulkSteps,
  type PlanBulkAction,
  type TripPlanPageView,
  type TripPlanView,
  t,
} from "@logjam/shared";

import { unavailableReasonText } from "../auth/capabilities";
import { requestSync } from "../sync/syncEngine";
import { makeStyles, spacing, useTheme } from "../theme";
import {
  BottomSheet,
  confirm,
  IconButton,
  Row,
  SelectionBar,
  SelectionMark,
  showDisabledReason,
} from "../ui";
import { LeaveSheet } from "./LeaveSheet";
import {
  approveMember,
  deleteForm,
  deletePlanItem,
  removeMember,
  savePlanItem,
  setMemberRole,
} from "./plansApi";
import { afterPlanWrite } from "./plansCache";

const OFFLINE = unavailableReasonText("needs-connection");

const API = {
  approveMember,
  deleteForm,
  deletePlanItem,
  removeMember,
  setMemberRole,
  // A plan's copy always brings the photos, as its own sheet does.
  savePlanItem: (...[planId, kind, id]: Parameters<typeof savePlanItem>) =>
    savePlanItem(planId, kind, id, true),
};

/** A plan view's selection, as its rows need it. */
export type PlanPicking = {
  /** The rows a bulk verb can act on (`planBulkSelectable`). */
  selectable: readonly string[];
  selectedIds: readonly string[];
  selecting: boolean;
  toggle: (id: string) => void;
};

/** A row's press, hold and trailing control, with a selection running or not:
 *  a hold starts one, then a tap toggles; a row no verb can act on dims. */
export function pickable(
  picking: PlanPicking,
  id: string,
  row: {
    onPress: () => void;
    right?: React.ReactNode;
    /** What stays beside the tick (a role); `right` draws it otherwise. */
    kept?: React.ReactNode;
  },
) {
  const able = picking.selectable.includes(id);
  const selected = picking.selectedIds.includes(id);
  const toggle = () => picking.toggle(id);
  return {
    selected,
    disabled: picking.selecting && !able,
    disabledReason: PLAN_BULK_UNPICKABLE,
    onPress: picking.selecting ? toggle : row.onPress,
    onLongPress: able
      ? toggle
      : picking.selectable.length > 0
        ? () => showDisabledReason(PLAN_BULK_UNPICKABLE)
        : undefined,
    right: picking.selecting ? (
      <View style={keptBeside}>
        {row.kept}
        <SelectionMark selected={selected} selectable={able} />
      </View>
    ) : (
      row.right
    ),
  };
}

const keptBeside: ViewStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: spacing(1),
};

export function PlanBulkBar({
  plan,
  view,
  me,
  online,
  picking,
  busy,
  onBusy,
  onClear,
  onSelectAll,
  onSelectOnly,
  onDone,
}: {
  plan: TripPlanView;
  view: TripPlanPageView;
  me: string | null;
  online: boolean;
  picking: PlanPicking;
  /** A run is under way. The page holds it, not the bar, which goes when its
   *  rows do: a second bar must not start the same copies again. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClear: () => void;
  onSelectAll: () => void;
  /** Keep only what didn't go through, to try again. */
  onSelectOnly: (ids: string[]) => void;
  onDone: (message: string, tone: "done" | "error") => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const [rolesOpen, setRolesOpen] = useState(false);
  // Removing people who pay for files: the confirm with its switch.
  const [removing, setRemoving] = useState<PlanBulkAction | null>(null);
  const offers = planBulkOffers(plan, view, picking.selectedIds, me);
  const blocked = busy ? t`Working…` : online ? undefined : OFFLINE;

  const run = async (action: PlanBulkAction, deleteFiles = false) => {
    setRemoving(null);
    onBusy(true);
    const result = await runPlanBulkSteps(
      plan.id,
      action.steps,
      API,
      deleteFiles,
    );
    result.errors.forEach((err) => console.error(err));
    // Saved copies are the caller's own rows, which reach the phone by a pull.
    if (action.id === "save") void requestSync().catch(console.error);
    // A copy leaves the plan as it was; a refused one may be of a row now gone.
    if (action.id !== "save" || result.failedIds.length > 0)
      await afterPlanWrite(plan.id).catch(console.error);
    onSelectOnly(result.failedIds);
    onBusy(false);
    onDone(result.message, result.tone);
  };
  const start = async (action: PlanBulkAction) => {
    if (action.deleteFilesLabel) return setRemoving(action);
    if (action.confirm && !(await confirm(action.confirm))) return;
    await run(action);
  };

  const { main, end, roles } = offers;
  const gate =
    blocked === undefined
      ? {}
      : { disabled: true as const, disabledReason: blocked };
  return (
    <>
      <SelectionBar
        countLabel={listSelectionLabel(picking.selectedIds.length)}
        showSelectAll={picking.selectedIds.length < picking.selectable.length}
        extra={
          main ? (
            <IconButton
              icon={main.icon}
              accessibilityLabel={main.label}
              color={theme.accent}
              {...gate}
              onPress={() => void start(main)}
            />
          ) : roles.length > 0 ? (
            <IconButton
              icon="account"
              accessibilityLabel={PLAN_BULK_ROLE_LABEL}
              color={theme.accent}
              {...gate}
              onPress={() => setRolesOpen(true)}
            />
          ) : null
        }
        heldReason={busy ? t`Working…` : undefined}
        onClear={onClear}
        onSelectAll={onSelectAll}
        onDelete={end ? () => void start(end) : undefined}
        deleteIcon={end?.icon}
        deleteLabel={end?.label}
        destructive={end?.confirm?.tone === "destructive"}
        deleteDisabledReason={blocked}
      />
      <BottomSheet
        visible={rolesOpen}
        onClose={() => setRolesOpen(false)}
        title={PLAN_BULK_ROLE_LABEL}
      >
        <View style={styles.verbs}>
          {roles.map((action) => (
            <Row
              key={action.label}
              icon={action.icon}
              title={action.label}
              onPress={() => {
                setRolesOpen(false);
                void start(action);
              }}
            />
          ))}
        </View>
      </BottomSheet>
      <LeaveSheet
        destructive
        words={removing?.confirm ? () => removing.confirm! : null}
        choiceLabel={removing?.deleteFilesLabel ?? null}
        onConfirm={(deleteFiles) => removing && void run(removing, deleteFiles)}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

const useStyles = makeStyles(() => ({
  verbs: { gap: spacing(1) },
}));
