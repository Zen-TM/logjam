// Acting on several of a plan's things at once: what a selection on its Map,
// Forms or People view offers, and the confirm. One declaration for Logjam Web
// and Logjam GPS, whose bars only draw it; `runPlanBulkSteps` runs it.
// Guard: planBulk.test.ts.
import { formatBytes } from "../format.js";
import type { IconIdea } from "../icons.js";
import { plural, t } from "../i18n.js";
import { todayDateKey } from "../logbook.js";
import { splitPlanFiles } from "../planFiles.js";
import type {
  TripPlanItem,
  TripPlanItemKind,
  TripPlanMemberStatus,
  TripPlanMemberView,
  TripPlanRole,
  TripPlanView,
} from "../tripPlans.js";
import type { ConfirmCopy } from "./confirm.js";
import { tripPlanPerson, type PlanPersonActionId } from "./planPerson.js";
import {
  TRIP_PLAN_PAGE,
  tripPlanFilesChargedTo,
  tripPlanGoing,
  type TripPlanPageView,
} from "./plans.js";
import {
  PLAN_FORM_VERBS,
  PLAN_MEMBER_VERBS,
  PLAN_ROLE_OF_VERB,
  planItemVerbs,
  planVerbsFor,
  type PlanItemVerbId,
  type PlanMemberVerbId,
} from "./planVerbs.js";

export type PlanBulkStep =
  | { kind: "deleteItem" | "saveItem"; id: string; item: TripPlanItemKind }
  | { kind: "deleteForm" | "letIn"; id: string }
  | { kind: "role"; id: string; role: TripPlanRole }
  | { kind: "remove"; id: string; status: TripPlanMemberStatus };

export type PlanBulkAction = {
  id: "save" | "letIn" | "role" | "end";
  label: string;
  icon: IconIdea;
  /** Null for what is easily changed back, an invite cancelled included. */
  confirm: ConfirmCopy | null;
  /** The confirm's box, when removing people who pay for files. */
  deleteFilesLabel?: string;
  steps: PlanBulkStep[];
};

export type PlanBulkOffers = {
  /** One role change each, for a menu; empty when none applies. */
  roles: PlanBulkAction[];
  /** Save copies, or accept; null when neither applies. */
  main: PlanBulkAction | null;
  /** The bar's last slot: delete, or remove; null when neither applies. */
  end: PlanBulkAction | null;
};

const NOTHING: PlanBulkOffers = { roles: [], main: null, end: null };

export const PLAN_BULK_ROLE_LABEL = t`Change role`;
/** Why a row can't be picked while others can. */
export const PLAN_BULK_UNPICKABLE = t`No bulk action works on this one`;

const itemVerbIds = (
  plan: TripPlanView,
  item: TripPlanItem,
  me: string | null,
): PlanItemVerbId[] =>
  planItemVerbs(
    plan.myRole,
    {
      kind: item.kind,
      mine: item.addedBy?.id === me,
      mediaType: item.kind === "media" ? item.item.mediaType : undefined,
    },
    { archived: plan.archivedAt != null },
  ).map((verb) => verb.id);

const personVerbIds = (
  plan: TripPlanView,
  member: TripPlanMemberView,
  me: string | null,
): PlanPersonActionId[] =>
  tripPlanPerson(plan, member, me, todayDateKey()).actions.map(
    (action) => action.id,
  );

const canDeleteForms = (plan: TripPlanView) =>
  planVerbsFor(PLAN_FORM_VERBS, "web", plan.myRole, {
    archived: plan.archivedAt != null,
  }).some((verb) => verb.id === "delete");

/** The rows a selection may hold, in the order the view lists them: those a
 *  bulk verb can act on. Never the caller's own row in People. */
export function planBulkSelectable(
  plan: TripPlanView,
  view: TripPlanPageView,
  me: string | null,
): string[] {
  if (view === "items") {
    const { ways, documents } = splitPlanFiles(plan.files);
    return [...plan.places, ...plan.routes, ...ways, ...documents]
      .filter((item) =>
        itemVerbIds(plan, item, me).some(
          (id) => id === "save" || id === "delete",
        ),
      )
      .map((item) => item.id);
  }
  if (view === "forms")
    return canDeleteForms(plan) ? plan.forms.map((form) => form.id) : [];
  if (view === "people") {
    const at = (status: TripPlanMemberStatus) =>
      plan.members.filter((member) => member.status === status);
    return [
      ...at("requested"),
      ...tripPlanGoing(plan.members),
      ...at("invited"),
    ]
      .filter((member) =>
        personVerbIds(plan, member, me).some(
          (id) => id === "turnDown" || id === "cancelInvite" || id === "remove",
        ),
      )
      .map((member) => member.user.id);
  }
  return [];
}

function itemOffers(
  plan: TripPlanView,
  ids: readonly string[],
  me: string | null,
): PlanBulkOffers {
  const items = [...plan.places, ...plan.routes, ...plan.files].filter((item) =>
    ids.includes(item.id),
  );
  const may = (verb: PlanItemVerbId) =>
    items.filter((item) => itemVerbIds(plan, item, me).includes(verb));
  const saves = may("save");
  const deletes = may("delete");
  const photos = deletes.reduce(
    (sum, item) => sum + (item.kind === "place" ? item.media.length : 0),
    0,
  );
  return {
    roles: [],
    // Your own things have no copy to save, so the count can be fewer than
    // the bar's: each verb says how many it acts on.
    main:
      saves.length > 0
        ? {
            id: "save",
            label: plural(saves.length, "Save # copy", "Save # copies"),
            icon: "copy",
            confirm: {
              confirmTitle: plural(
                saves.length,
                "Save # copy?",
                "Save # copies?",
              ),
              confirmBody: t`Each copy is yours. Changes to it stay with you, and changes in the plan don't reach it.`,
              confirmLabel: t`Save`,
              tone: "filled",
            },
            steps: saves.map((item) => ({
              kind: "saveItem",
              id: item.id,
              item: item.kind,
            })),
          }
        : null,
    end:
      deletes.length > 0
        ? {
            id: "end",
            label:
              deletes.length === items.length
                ? t`Delete`
                : t`Delete ${deletes.length}`,
            icon: "delete",
            confirm: {
              confirmTitle: plural(
                deletes.length,
                "Delete # item from the plan?",
                "Delete # items from the plan?",
              ),
              confirmBody: [
                t`What you delete goes for everyone in the plan.`,
                photos > 0
                  ? plural(
                      photos,
                      "# photo on the places goes too.",
                      "# photos on the places go too.",
                    )
                  : null,
                t`Copies people saved stay. This can't be undone.`,
              ]
                .filter(Boolean)
                .join(" "),
              confirmLabel: t`Delete`,
              tone: "destructive",
            },
            steps: deletes.map((item) => ({
              kind: "deleteItem",
              id: item.id,
              item: item.kind,
            })),
          }
        : null,
  };
}

function formOffers(
  plan: TripPlanView,
  ids: readonly string[],
): PlanBulkOffers {
  const forms = plan.forms.filter((form) => ids.includes(form.id));
  if (forms.length === 0 || !canDeleteForms(plan)) return NOTHING;
  const answers = forms.reduce(
    (sum, form) => sum + form.answers.length + (form.myAnswer ? 1 : 0),
    0,
  );
  return {
    ...NOTHING,
    end: {
      id: "end",
      label: t`Delete`,
      icon: "delete",
      confirm: {
        confirmTitle: plural(forms.length, "Delete # form?", "Delete # forms?"),
        confirmBody:
          answers > 0
            ? plural(
                answers,
                "The questions and # answer go, for everyone in the plan. This can't be undone.",
                "The questions and # answers go, for everyone in the plan. This can't be undone.",
              )
            : t`The questions go, for everyone in the plan. This can't be undone.`,
        confirmLabel: t`Delete`,
        tone: "destructive",
      },
      steps: forms.map((form) => ({ kind: "deleteForm", id: form.id })),
    },
  };
}

const ROLE_LABELS: Partial<Record<PlanMemberVerbId, string>> = {
  makeLeader: t`Make leaders`,
  makeEditor: t`Make editors`,
  makeMember: t`Make members`,
};

function peopleOffers(
  plan: TripPlanView,
  ids: readonly string[],
  me: string | null,
): PlanBulkOffers {
  const people = plan.members.filter((member) => ids.includes(member.user.id));
  if (people.length === 0) return NOTHING;
  const at = (status: TripPlanMemberStatus) =>
    people.filter((member) => member.status === status);
  const [going, asking, invited] = [
    at("active"),
    at("requested"),
    at("invited"),
  ];
  const all = people.length;
  const may = (verb: PlanPersonActionId) =>
    people.filter((member) => personVerbIds(plan, member, me).includes(verb));
  const letIn = may("letIn");

  const files = going
    .map((member) => tripPlanFilesChargedTo(plan, member.user.id))
    .reduce(
      (sum, each) => ({
        count: sum.count + each.count,
        bytes: sum.bytes + each.bytes,
      }),
      { count: 0, bytes: 0 },
    );
  const counted = plural(
    files.count,
    "# file, {0}",
    "# files, {0}",
    formatBytes(files.bytes),
  );
  // Remove, decline and cancel are one call by status, so any mix of people
  // has it; the words name each part.
  const onlyInvited = invited.length === all;
  const [title, confirmLabel] =
    asking.length === all
      ? [plural(all, "Decline # request?", "Decline # requests?"), t`Decline`]
      : [
          plural(
            all,
            "Remove # person from {0}?",
            "Remove # people from {0}?",
            plan.name,
          ),
          t`Remove`,
        ];
  const body = [
    going.length > 0
      ? plural(
          going.length,
          "# person going loses access at once and is told. Their answers to its forms go. What they added stays in the plan.",
          "# people going lose access at once and are told. Their answers to its forms go. What they added stays in the plan.",
        )
      : null,
    files.count > 0
      ? t`Their files (${counted}) will count against your storage instead.`
      : null,
    asking.length > 0
      ? plural(
          asking.length,
          "# person asking to join is told their request was declined. They can ask again with the link.",
          "# people asking to join are told their requests were declined. They can ask again with the link.",
        )
      : null,
    invited.length > 0
      ? plural(
          invited.length,
          "# invited person can't join until they're invited again.",
          "# invited people can't join until they're invited again.",
        )
      : null,
  ];
  return {
    // Accept and a role are offered only when they skip no one selected.
    main:
      letIn.length === all
        ? {
            id: "letIn",
            label: TRIP_PLAN_PAGE.copy.letIn,
            icon: "accept",
            confirm: null,
            steps: people.map((member) => ({
              kind: "letIn",
              id: member.user.id,
            })),
          }
        : null,
    roles:
      going.length === all
        ? PLAN_MEMBER_VERBS.flatMap(({ id, icon }) => {
            const label = ROLE_LABELS[id];
            const changing = may(id);
            return !label || changing.length === 0
              ? []
              : [
                  {
                    id: "role" as const,
                    label,
                    icon,
                    confirm: null,
                    steps: changing.map((member) => ({
                      kind: "role" as const,
                      id: member.user.id,
                      role: PLAN_ROLE_OF_VERB[id]!,
                    })),
                  },
                ];
          })
        : [],
    end: {
      id: "end",
      label: onlyInvited
        ? plural(all, "Cancel # invite", "Cancel # invites")
        : confirmLabel,
      icon:
        asking.length === all
          ? "ignore"
          : // Not a lone cancel's X: the bar's own X clears the selection, and
            // this asks nothing first.
            "removeFriend",
      confirm: onlyInvited
        ? null
        : {
            confirmTitle: title,
            confirmBody: body.filter(Boolean).join(" "),
            confirmLabel,
            tone: going.length > 0 ? "destructive" : "filled",
            ...(going.length > 0 && { icon: "unshare" as const }),
          },
      ...(files.count > 0 && {
        deleteFilesLabel: t`Delete their files instead (${counted})`,
      }),
      steps: people.map((member) => ({
        kind: "remove",
        id: member.user.id,
        status: member.status,
      })),
    },
  };
}

/** What the selected rows (`planBulkSelectable`'s ids) offer. */
export function planBulkOffers(
  plan: TripPlanView,
  view: TripPlanPageView,
  ids: readonly string[],
  me: string | null,
): PlanBulkOffers {
  if (view === "items") return itemOffers(plan, ids, me);
  if (view === "forms") return formOffers(plan, ids);
  if (view === "people") return peopleOffers(plan, ids, me);
  return NOTHING;
}
