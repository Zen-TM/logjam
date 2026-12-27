// Running what a selection in a plan offers (`planBulkOffers`), on both
// clients. No endpoint of its own: each row goes through the call its own ⋯
// makes. Guard: planBulkRun.test.ts.
import { messageFromError } from "./apiErrors.js";
import type { PlanBulkStep } from "./contracts/planBulk.js";
import { TRIP_PLAN_FORMS, TRIP_PLAN_PAGE } from "./contracts/plans.js";
import { mediaSkippedSentence } from "./friendShareRows.js";
import { plural, t } from "./i18n.js";
import type {
  TripPlanItemKind,
  TripPlanMemberStatus,
  TripPlanRole,
} from "./tripPlans.js";

/** The plan calls each client already has (`plansApi.ts`). */
export type PlanBulkApi = {
  deletePlanItem: (
    planId: string,
    kind: TripPlanItemKind,
    id: string,
  ) => Promise<unknown>;
  savePlanItem: (
    planId: string,
    kind: TripPlanItemKind,
    id: string,
  ) => Promise<{ mediaSkipped?: number; mediaOutOfSpace?: true }>;
  deleteForm: (planId: string, id: string) => Promise<unknown>;
  approveMember: (planId: string, id: string) => Promise<unknown>;
  setMemberRole: (
    planId: string,
    id: string,
    role: TripPlanRole,
  ) => Promise<unknown>;
  removeMember: (
    planId: string,
    id: string,
    status: TripPlanMemberStatus,
    deleteFiles?: boolean,
  ) => Promise<unknown>;
};

function runStep(
  planId: string,
  step: PlanBulkStep,
  api: PlanBulkApi,
  deleteFiles: boolean,
): Promise<unknown> {
  switch (step.kind) {
    case "deleteItem":
      return api.deletePlanItem(planId, step.item, step.id);
    case "saveItem":
      return api.savePlanItem(planId, step.item, step.id);
    case "deleteForm":
      return api.deleteForm(planId, step.id);
    case "letIn":
      return api.approveMember(planId, step.id);
    case "role":
      return api.setMemberRole(planId, step.id, step.role);
    case "remove":
      return api.removeMember(
        planId,
        step.id,
        step.status,
        step.status === "active" && deleteFiles,
      );
  }
}

/** The words the row's own verb fails with. A selection runs one verb. */
function failedSentence(step: PlanBulkStep): string {
  const copy = TRIP_PLAN_PAGE.copy;
  switch (step.kind) {
    case "deleteItem":
      return copy.itemDeleteFailed;
    case "saveItem":
      return copy.saveCopyFailed;
    case "deleteForm":
      return TRIP_PLAN_FORMS.copy.deleteFailed;
    case "letIn":
      return copy.letInFailed;
    case "role":
      return copy.roleFailed;
    case "remove":
      return step.status === "requested"
        ? copy.turnDownFailed
        : step.status === "invited"
          ? copy.cancelInviteFailed
          : copy.removeFailed;
  }
}

function doneSentence(steps: readonly PlanBulkStep[]): string {
  const count = steps.length;
  const [first] = steps;
  switch (first.kind) {
    case "deleteItem":
      return plural(
        count,
        "Deleted # item from the plan.",
        "Deleted # items from the plan.",
      );
    case "saveItem":
      return plural(count, "Saved # copy.", "Saved # copies.");
    case "deleteForm":
      return plural(count, "Deleted # form.", "Deleted # forms.");
    case "letIn":
      return plural(count, "Accepted # person.", "Accepted # people.");
    case "role":
      return plural(
        count,
        "Changed # person's role.",
        "Changed # people's roles.",
      );
    case "remove": {
      const only = (status: TripPlanMemberStatus) =>
        steps.every((step) => step.kind === "remove" && step.status === status);
      return only("requested")
        ? plural(count, "Declined # request.", "Declined # requests.")
        : only("invited")
          ? plural(count, "Cancelled # invite.", "Cancelled # invites.")
          : plural(count, "Removed # person.", "Removed # people.");
    }
  }
}

/**
 * Run a selection's steps, and what to say after. One at a time: every plan
 * write locks the plan's row (planAccess.ts's `touchPlan`), so a burst would
 * only queue in the API until its transactions time out. A failure doesn't stop the
 * rest; `failedIds` stay selected, to try again.
 */
export async function runPlanBulkSteps(
  planId: string,
  steps: readonly PlanBulkStep[],
  api: PlanBulkApi,
  deleteFiles = false,
): Promise<{
  message: string;
  tone: "done" | "error";
  failedIds: string[];
  errors: unknown[];
}> {
  const done: PlanBulkStep[] = [];
  const failedIds: string[] = [];
  const errors: unknown[] = [];
  let skipped = 0;
  let outOfSpace = false;
  for (const step of steps) {
    try {
      const reply = await runStep(planId, step, api, deleteFiles);
      done.push(step);
      if (step.kind === "saveItem") {
        const copied = reply as Awaited<
          ReturnType<PlanBulkApi["savePlanItem"]>
        >;
        skipped += copied.mediaSkipped ?? 0;
        outOfSpace ||= copied.mediaOutOfSpace === true;
      }
    } catch (err) {
      failedIds.push(step.id);
      errors.push(err);
    }
  }
  const failed = failedIds.length;
  const message = [
    done.length > 0 ? doneSentence(done) : null,
    mediaSkippedSentence(skipped, outOfSpace),
    failed > 0 && done.length > 0 ? t`${failed} didn't go through.` : null,
    // One reason, the first: usually they all failed for it.
    failed > 0 ? messageFromError(errors[0], failedSentence(steps[0])) : null,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    message,
    tone: failed > 0 || skipped > 0 ? "error" : "done",
    failedIds,
    errors,
  };
}
