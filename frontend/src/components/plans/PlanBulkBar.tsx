// Several of a plan's things at once: the bar that takes the view rail's place
// while rows are ticked, and the tick itself. What a selection offers, its
// words and its run are shared (`planBulkOffers`, `runPlanBulkSteps`).
import { useState, type ReactNode } from "react";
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
import {
  Checkbox,
  Menu,
  SelectionBar,
  SelectionVerb,
  TileCheckbox,
} from "../../ui";
import {
  approveMember,
  deleteForm,
  deletePlanItem,
  removeMember,
  savePlanItem,
  setMemberRole,
  type RefetchPlan,
} from "../../plansApi";
import ConfirmDialog from "../dialogs/ConfirmDialog";
import { useToast } from "../feedback/ToastProvider";

const API = {
  approveMember,
  deleteForm,
  deletePlanItem,
  removeMember,
  savePlanItem,
  setMemberRole,
};

/** A plan view's selection, as its rows need it. */
export type PlanPicking = {
  /** The rows a bulk verb can act on (`planBulkSelectable`). */
  selectable: readonly string[];
  selectedIds: readonly string[];
  selecting: boolean;
  toggle: (id: string, extendRange: boolean) => void;
};

/** What picking does to a row: ticked, or dimmed where no verb can act on it. */
export const pickedRow = (picking: PlanPicking, id: string) => ({
  selected: picking.selectedIds.includes(id),
  disabled: picking.selecting && !picking.selectable.includes(id),
  disabledReason: PLAN_BULK_UNPICKABLE,
});

/** A row's tile: its checkbox where a bulk verb can act on the row. */
export function PlanPickTile({
  id,
  name,
  tile,
  picking,
}: {
  id: string;
  name: string;
  tile: ReactNode;
  picking: PlanPicking;
}) {
  if (!picking.selectable.includes(id)) return tile;
  return (
    <TileCheckbox
      tile={tile}
      label={t`Select ${name}`}
      checked={picking.selectedIds.includes(id)}
      selecting={picking.selecting}
      onToggle={(extendRange) => picking.toggle(id, extendRange)}
    />
  );
}

export default function PlanBulkBar({
  plan,
  view,
  myUserId,
  selectedIds,
  onClear,
  onSelectOnly,
  onChanged,
  onOwnChanged,
}: {
  plan: TripPlanView;
  view: TripPlanPageView;
  myUserId: string | null;
  selectedIds: readonly string[];
  onClear: () => void;
  /** Keep only what didn't go through, to try again. */
  onSelectOnly: (ids: string[]) => void;
  onChanged: RefetchPlan;
  /** The caller's own lists or storage changed. */
  onOwnChanged: () => void;
}) {
  const toast = useToast();
  const [asking, setAsking] = useState<PlanBulkAction | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const offers = planBulkOffers(plan, view, selectedIds, myUserId);

  async function run(action: PlanBulkAction) {
    setBusy(true);
    const result = await runPlanBulkSteps(
      plan.id,
      action.steps,
      API,
      deleteFiles,
    );
    result.errors.forEach((err) => console.error(err));
    setBusy(false);
    setAsking(null);
    onSelectOnly(result.failedIds);
    toast[result.tone](result.message);
    onChanged({ quiet: result.failedIds.length > 0 });
    onOwnChanged();
  }
  const start = (action: PlanBulkAction) => {
    setDeleteFiles(false);
    if (action.confirm) setAsking(action);
    else void run(action);
  };
  const gate = { disabled: busy, disabledReason: t`Working…` };

  return (
    <>
      <SelectionBar
        countLabel={listSelectionLabel(selectedIds.length)}
        onClear={onClear}
      >
        {offers.roles.length > 0 && (
          <Menu
            label={PLAN_BULK_ROLE_LABEL}
            placement="bottom-end"
            entries={offers.roles.map((action) => ({
              id: action.label,
              label: action.label,
              icon: action.icon,
              onSelect: () => start(action),
            }))}
            trigger={(props) => (
              <SelectionVerb {...props} {...gate}>
                {PLAN_BULK_ROLE_LABEL}
              </SelectionVerb>
            )}
          />
        )}
        {offers.main && (
          <SelectionVerb {...gate} onClick={() => start(offers.main!)}>
            {offers.main.label}
          </SelectionVerb>
        )}
        {offers.end && (
          <SelectionVerb
            {...gate}
            danger={offers.end.confirm?.tone === "destructive"}
            onClick={() => start(offers.end!)}
          >
            {offers.end.label}
          </SelectionVerb>
        )}
      </SelectionBar>
      <ConfirmDialog
        open={asking != null}
        copy={asking?.confirm ?? null}
        busy={busy}
        onClose={() => setAsking(null)}
        onConfirm={() => asking && void run(asking)}
      >
        {asking?.deleteFilesLabel && (
          <Checkbox
            label={asking.deleteFilesLabel}
            checked={deleteFiles}
            onChange={setDeleteFiles}
          />
        )}
      </ConfirmDialog>
    </>
  );
}
