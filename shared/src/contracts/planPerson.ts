// What looking at one person in a plan's People shows, for Logjam Web and
// Logjam GPS alike: who they are, where they stand, the forms they haven't
// answered (a leader's view alone) and what the viewer may do to them.
// Guard: planPerson.test.ts.
import { t } from "../i18n.js";
import { friendVerb } from "./friends.js";
import type {
  DateOnly,
  TripPlanMemberView,
  TripPlanView,
} from "../tripPlans.js";
import {
  planMemberVerbs,
  type PlanMemberVerbId,
  type PlanVerb,
} from "./planVerbs.js";
import {
  TRIP_PLAN_PAGE,
  tripPlanFormTally,
  tripPlanGoing,
  tripPlanIsOver,
  tripPlanRoleWord,
} from "./plans.js";

export type PlanPersonActionId =
  PlanMemberVerbId | "letIn" | "turnDown" | "cancelInvite" | "block";

export type PlanPersonAction = PlanVerb<PlanPersonActionId>;

export type PlanPersonView = {
  name: string;
  /** "Leader", "Editor" or "Member"; null for anyone not yet going. */
  role: string | null;
  /** "Going", "Asking to join" or "Invited". */
  status: string;
  /** "Invited by bob", when it is known. */
  invitedBy: string | null;
  /** Titles of the forms they haven't answered; null when the viewer is no
   *  leader and so cannot know. Empty when there are none. */
  unanswered: string[] | null;
  actions: PlanPersonAction[];
};

/** Whether blocking this person takes the blocker out of the plan: someone
 *  going, in a plan the blocker doesn't lead. A leader's block removes them
 *  instead (api/src/lib/blockPlans.ts decides; this only says which page to
 *  show next). */
export function planBlockLeaves(
  plan: Pick<TripPlanView, "myRole">,
  member: Pick<TripPlanMemberView, "status">,
): boolean {
  return member.status === "active" && plan.myRole !== "leader";
}

export function tripPlanPerson(
  plan: TripPlanView,
  member: TripPlanMemberView,
  me: string | null,
  today: DateOnly,
): PlanPersonView {
  const copy = TRIP_PLAN_PAGE.copy;
  const leader = plan.myRole === "leader";
  const archived = plan.archivedAt != null;
  const id = member.user.id;
  const actions: PlanPersonAction[] = [];

  if (leader && member.status === "requested") {
    if (!archived)
      actions.push({
        id: "letIn",
        label: copy.letIn,
        icon: "accept",
        danger: false,
        separated: false,
      });
    actions.push({
      id: "turnDown",
      label: copy.turnDown,
      icon: "ignore",
      danger: false,
      separated: false,
    });
  } else if (leader && member.status === "invited") {
    if (!archived)
      actions.push({
        id: "cancelInvite",
        label: copy.cancelInvite,
        icon: "close",
        danger: false,
        separated: false,
      });
  } else if (member.status === "active" && me) {
    const leaders = tripPlanGoing(plan.members).filter(
      (each) => each.role === "leader",
    ).length;
    actions.push(
      ...planMemberVerbs(
        plan.myRole,
        { role: member.role, self: id === me },
        { archived, leaders },
      ),
    );
  }

  // Anyone may block anyone else here, archived or not: a plan's members need
  // not be friends, so this may be the only place the two meet.
  if (me && id !== me) {
    const block = friendVerb("block");
    actions.push({
      id: "block",
      label: block.label,
      icon: block.icon,
      danger: true,
      separated: true,
    });
  }

  // Nothing is asked of anyone once the plan is archived or the trip over.
  const unanswered =
    leader && me && member.status === "active"
      ? archived || tripPlanIsOver(plan, today)
        ? []
        : plan.forms
            .filter((form) =>
              tripPlanFormTally(plan, form, me)?.missing.some(
                (user) => user.id === id,
              ),
            )
            .map((form) => form.title)
      : null;

  return {
    name: member.user.username,
    role: member.status === "active" ? tripPlanRoleWord(member.role) : null,
    status:
      member.status === "requested"
        ? copy.peopleAsking
        : member.status === "invited"
          ? copy.peopleInvited
          : copy.peopleGoing,
    invitedBy:
      member.status === "invited" && member.invitedBy
        ? t`Invited by ${member.invitedBy.username}`
        : null,
    unanswered,
    actions,
  };
}
