// A PLAN'S VERBS, declared once for both clients: the plan's own (its page's
// ⋯), the ways in (Add ▾), and a section's and a form's verbs. A verb the API
// refuses the caller is absent (shared/DESIGN.md §9): by role and archive
// (`requirePlanRole`, `requirePlanWrite`), and Leave by planMembers.ts's
// DELETE checks. A verb that applies but not yet is disabled with its reason
// (§5): Start a trip log before the trip ends. Guard: plans.test.ts ("a
// plan's verbs").
import type { IconIdea } from "../icons.js";
import type { TripPlanRole } from "../tripPlans.js";
import type { ConfirmCopy } from "./confirm.js";
import type { ContractPlatform } from "./types.js";
import { planDocumentKind } from "../planFiles.js";
import { plural, t } from "../i18n.js";

type PlanVerbDeclaration = {
  id: string;
  icon: IconIdea;
  label: string;
  /** The roles that may run it. */
  roles: readonly TripPlanRole[];
  /** Still offered on an archived plan; every other verb goes through
   *  `requirePlanWrite`, which refuses one. */
  whenArchived?: true;
  /** Only this client has it, and `reason` says why. */
  on?: ContractPlatform;
  reason?: string;
  /** Not built yet on the other client; never with a `reason`. */
  gap?: string;
  danger?: boolean;
  separated?: boolean;
};

const ANY: readonly TripPlanRole[] = ["leader", "editor", "member"];
const WRITERS: readonly TripPlanRole[] = ["leader", "editor"];
const LEADERS: readonly TripPlanRole[] = ["leader"];

const PRINT_ON_WEB = t`A summary is printed or saved as a PDF, which a browser does and a phone's Logjam GPS does not.`;

/** The plan's ⋯, in menu order. */
export const PLAN_VERBS = [
  { id: "edit", icon: "edit", label: t`Edit plan`, roles: WRITERS },
  {
    id: "print",
    icon: "print",
    label: t`Print a summary`,
    roles: ANY,
    whenArchived: true,
    on: "web",
    reason: PRINT_ON_WEB,
  },
  {
    id: "tripLog",
    icon: "trip",
    label: t`Log a trip from this plan`,
    roles: ANY,
    whenArchived: true,
  },
  {
    id: "archive",
    icon: "archive",
    label: t`Archive`,
    roles: LEADERS,
    separated: true,
  },
  {
    id: "unarchive",
    icon: "archive",
    label: t`Bring back`,
    roles: LEADERS,
    whenArchived: true,
    separated: true,
  },
  {
    id: "leave",
    icon: "leave",
    label: t`Leave plan`,
    roles: ANY,
    whenArchived: true,
    separated: true,
  },
  {
    id: "delete",
    icon: "delete",
    label: t`Delete plan`,
    roles: LEADERS,
    whenArchived: true,
    danger: true,
    separated: true,
  },
] as const satisfies readonly PlanVerbDeclaration[];

/** Add ▾ on the plan's page, in menu order. The write-up's and the forms'
 *  own words are the buttons an empty view and a list's end offer; the Map
 *  view's is the one `PLAN_ITEM_ADD` button, with the verbs between it. */
export const PLAN_ADD_VERBS = [
  {
    id: "section",
    icon: "notes",
    label: t`Add a write-up section`,
    roles: WRITERS,
  },
  // The six below are the one `PLAN_ITEM_ADD` button's menu. The first two copy
  // one of the caller's own things; the rest make the item in the plan, never
  // in the caller's account.
  {
    id: "copyPlace",
    icon: "place",
    label: t`Add one of your places`,
    roles: ANY,
  },
  { id: "copyWay", icon: "route", label: t`Add one of your ways`, roles: ANY },
  {
    id: "newPlace",
    icon: "place",
    label: t`New place`,
    roles: ANY,
    separated: true,
  },
  { id: "route", icon: "route", label: t`Draw a route`, roles: ANY },
  { id: "import", icon: "importedFile", label: t`Import a way`, roles: ANY },
  { id: "file", icon: "attachment", label: t`Add photos or PDFs`, roles: ANY },
  {
    id: "form",
    icon: "form",
    label: t`Add a form`,
    roles: LEADERS,
  },
  { id: "invite", icon: "addFriend", label: t`Invite people`, roles: LEADERS },
] as const satisfies readonly PlanVerbDeclaration[];

/** The add verbs that put a place, way or file in the plan, in order: the menu
 *  under the Map view's one `PLAN_ITEM_ADD` button on both clients, which draw
 *  them from `PLAN_ADD_VERBS`. */
export const PLAN_ITEM_ADD_VERBS = [
  "copyPlace",
  "copyWay",
  "newPlace",
  "route",
  "import",
  "file",
] as const satisfies readonly PlanAddVerbId[];

export type PlanItemAddVerbId = (typeof PLAN_ITEM_ADD_VERBS)[number];

/** That button: the Map view's one add, for an empty view and a list's end. */
export const PLAN_ITEM_ADD = {
  label: t`Add a place, way or file`,
  icon: "add",
} as const satisfies { label: string; icon: IconIdea };

/** A section's ⋯. */
export const PLAN_SECTION_VERBS = [
  { id: "edit", icon: "edit", label: t`Edit`, roles: WRITERS },
  { id: "moveUp", icon: "collapse", label: t`Move up`, roles: WRITERS },
  { id: "moveDown", icon: "expand", label: t`Move down`, roles: WRITERS },
  {
    id: "delete",
    icon: "delete",
    label: t`Delete`,
    roles: WRITERS,
    danger: true,
    separated: true,
  },
] as const satisfies readonly PlanVerbDeclaration[];

/** A form's ⋯. Answering is the form's own button. */
export const PLAN_FORM_VERBS = [
  {
    id: "edit",
    icon: "edit",
    label: t`Edit form`,
    roles: LEADERS,
  },
  {
    id: "delete",
    icon: "delete",
    label: t`Delete form`,
    roles: LEADERS,
    danger: true,
    separated: true,
  },
] as const satisfies readonly PlanVerbDeclaration[];

/** A plan the caller asked to join, until they're let in: its row's ⋯. */
export const PLAN_REQUEST_VERBS = [
  { id: "withdraw", icon: "leave", label: t`Withdraw request`, roles: ANY },
] as const satisfies readonly PlanVerbDeclaration[];

/** Every plan verb list, for the guards that hold them all. */
export const PLAN_VERB_LISTS = [
  PLAN_VERBS,
  PLAN_ADD_VERBS,
  PLAN_SECTION_VERBS,
  PLAN_FORM_VERBS,
  PLAN_REQUEST_VERBS,
] as const;

export type PlanVerbId = (typeof PLAN_VERBS)[number]["id"];
/** The add verbs both clients have (each client's Add ▾ runs one of each). */
export type PlanAddVerbId = Exclude<
  (typeof PLAN_ADD_VERBS)[number],
  { on: "gps" }
>["id"];
export type PlanSectionVerbId = (typeof PLAN_SECTION_VERBS)[number]["id"];
export type PlanFormVerbId = (typeof PLAN_FORM_VERBS)[number]["id"];

export type PlanVerb<Id extends string = string> = {
  id: Id;
  icon: IconIdea;
  label: string;
  danger: boolean;
  separated: boolean;
  /** Offered but not yet runnable, and why (shared/DESIGN.md §5). */
  disabledReason?: string;
};

/** One add verb's words, for a button that offers it outside the menu. */
export function planAddVerbLabel(
  id: (typeof PLAN_ADD_VERBS)[number]["id"],
): string {
  return PLAN_ADD_VERBS.find((verb) => verb.id === id)!.label;
}

/** A plan verb's words, where one stands outside its ⋯ (the over notice's
 *  Start a trip log). */
export function planVerbLabel(id: PlanVerbId): string {
  return PLAN_VERBS.find((verb) => verb.id === id)!.label;
}

/** The Map view's add menu: the item add verbs a role may run on one client,
 *  in menu order (the new ones below a rule), or null when none. */
export function planItemAddMenu(
  platform: ContractPlatform,
  role: TripPlanRole,
  archived: boolean,
): {
  label: string;
  icon: IconIdea;
  verbs: PlanVerb<PlanItemAddVerbId>[];
} | null {
  const verbs = planVerbsFor(PLAN_ADD_VERBS, platform, role, {
    archived,
  }).filter((verb): verb is PlanVerb<PlanItemAddVerbId> =>
    (PLAN_ITEM_ADD_VERBS as readonly string[]).includes(verb.id),
  );
  return verbs.length > 0 ? { ...PLAN_ITEM_ADD, verbs } : null;
}

/** One list's verbs a role may run on one client, on a plan in this state. */
export function planVerbsFor<D extends readonly PlanVerbDeclaration[]>(
  declarations: D,
  platform: ContractPlatform,
  role: TripPlanRole,
  state: { archived: boolean },
): PlanVerb<D[number]["id"]>[] {
  return (declarations as readonly PlanVerbDeclaration[])
    .filter(
      (verb) =>
        (verb.on == null || verb.on === platform) &&
        verb.roles.includes(role) &&
        (!state.archived || verb.whenArchived),
    )
    .map((verb) => ({
      id: verb.id as D[number]["id"],
      icon: verb.icon,
      label: verb.label,
      danger: verb.danger ?? false,
      separated: verb.separated ?? false,
    }));
}

/** Why Start a trip log waits, while the trip is still ahead. */
export const PLAN_TRIP_LOG_WAITS = t`After the trip`;

/**
 * The plan's ⋯ for one caller: Archive or Bring back by its state; Start a
 * trip log absent while the plan has no dates (there is no trip to wait for)
 * and disabled until the trip is over; Leave absent for the only person in
 * the plan and for its only leader, whom the API refuses (they delete it, or
 * make someone else a leader first).
 */
export function planVerbs(
  platform: ContractPlatform,
  role: TripPlanRole,
  state: {
    archived: boolean;
    dated: boolean;
    over: boolean;
    alone: boolean;
    soleLeader: boolean;
  },
): PlanVerb<PlanVerbId>[] {
  return planVerbsFor(PLAN_VERBS, platform, role, state)
    .filter(
      (verb) =>
        verb.id !== (state.archived ? "archive" : "unarchive") &&
        (verb.id !== "tripLog" || state.dated) &&
        (verb.id !== "leave" || (!state.alone && !state.soleLeader)),
    )
    .map((verb) =>
      verb.id === "tripLog" && !state.over
        ? { ...verb, disabledReason: PLAN_TRIP_LOG_WAITS }
        : verb,
    );
}

// ── Confirms: what goes, what stays, counted ────────────────────────

/** "2 places, 1 way, 340 MB": a zero is left out (shared/DESIGN.md §11). */
export function planCountsLabel(
  counts: { places?: number; ways?: number; files?: number },
  size?: string,
): string {
  return [
    counts.places ? plural(counts.places, "# place", "# places") : null,
    counts.ways ? plural(counts.ways, "# way", "# ways") : null,
    counts.files ? plural(counts.files, "# file", "# files") : null,
    size,
  ]
    .filter(Boolean)
    .join(", ");
}

export function planDeleteConfirm(
  name: string,
  counts: { places: number; ways: number; files?: number },
): ConfirmCopy {
  const things = planCountsLabel(counts);
  return {
    confirmTitle: t`Delete ${name}?`,
    confirmBody: t`Its write-up, ${things ? `${things}, ` : ""}forms and everyone's answers go, for everyone. Copies people saved to their own accounts stay. This can't be undone.`,
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}

export function planLeaveConfirm(name: string): ConfirmCopy {
  return {
    confirmTitle: t`Leave ${name}?`,
    confirmBody: t`You lose access at once. Your answers to its forms go. What you added stays in the plan, and its files keep counting against your storage.`,
    confirmLabel: t`Leave plan`,
    tone: "destructive",
    icon: "leave",
  };
}

/** The leave dialog's box, priced: what deleting what the caller added frees. */
export function planLeaveDeleteAddedLabel(
  counts: { places: number; ways: number; files?: number },
  size?: string,
): string {
  return t`Also delete what I added (${planCountsLabel(counts, size)})`;
}

export function planSectionDeleteConfirm(title: string): ConfirmCopy {
  return {
    confirmTitle: t`Delete ${title}?`,
    confirmBody: t`Its text goes, for everyone in the plan. This can't be undone.`,
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}

/** Counts every answer that goes: everyone else's, and the caller's own,
 *  which a form view carries apart (`myAnswer`). */
export function planFormDeleteConfirm(form: {
  title: string;
  answers: readonly unknown[];
  myAnswer: unknown | null;
}): ConfirmCopy {
  const title = form.title;
  const answers = form.answers.length + (form.myAnswer ? 1 : 0);
  return {
    confirmTitle: t`Delete ${title}?`,
    confirmBody:
      answers > 0
        ? plural(
            answers,
            "Its questions and # answer go, for everyone in the plan. This can't be undone.",
            "Its questions and # answers go, for everyone in the plan. This can't be undone.",
          )
        : t`Its questions go, for everyone in the plan. This can't be undone.`,
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}

// ── People ──────────────────────────────────────────────────────────

/** A leader's verbs on someone going, in menu order. */
export const PLAN_MEMBER_VERBS = [
  { id: "makeLeader", icon: "flag", label: t`Make a leader`, roles: LEADERS },
  { id: "makeEditor", icon: "edit", label: t`Make an editor`, roles: LEADERS },
  {
    id: "makeMember",
    icon: "account",
    label: t`Make a member`,
    roles: LEADERS,
  },
  {
    id: "remove",
    icon: "removeFriend",
    label: t`Remove from plan`,
    roles: LEADERS,
    danger: true,
    separated: true,
  },
] as const satisfies readonly PlanVerbDeclaration[];

export type PlanMemberVerbId = (typeof PLAN_MEMBER_VERBS)[number]["id"];

const ROLE_VERB: Record<TripPlanRole, PlanMemberVerbId> = {
  leader: "makeLeader",
  editor: "makeEditor",
  member: "makeMember",
};

/** The verbs a caller has on one person going: none on an archived plan,
 *  and no "Make" for the role they already have. On their own row a leader
 *  may step down while another leader remains, as planMembers.ts's PATCH
 *  allows; they never remove themselves (they leave from the plan's ⋯). */
export function planMemberVerbs(
  callerRole: TripPlanRole,
  target: { role: TripPlanRole; self: boolean },
  state: { archived: boolean; leaders: number },
): PlanVerb<PlanMemberVerbId>[] {
  if (target.self && (target.role !== "leader" || state.leaders < 2)) return [];
  return planVerbsFor(PLAN_MEMBER_VERBS, "web", callerRole, state).filter(
    (verb) =>
      verb.id !== ROLE_VERB[target.role] &&
      !(target.self && verb.id === "remove"),
  );
}

/** A plan item's ⋯. A file's one job is Download, so it comes first. */
export const PLAN_ITEM_VERBS = [
  {
    id: "download",
    icon: "download",
    label: t`Download`,
    roles: ANY,
    whenArchived: true,
  },
  {
    id: "save",
    icon: "copy",
    label: t`Save a copy`,
    roles: ANY,
    whenArchived: true,
  },
  { id: "edit", icon: "edit", label: t`Edit`, roles: ANY },
  {
    id: "delete",
    icon: "delete",
    label: t`Delete from plan`,
    roles: ANY,
    danger: true,
    separated: true,
  },
] as const satisfies readonly PlanVerbDeclaration[];

export type PlanItemVerbId = (typeof PLAN_ITEM_VERBS)[number]["id"];

/**
 * The verbs a caller has on one plan item: Download on a file, and Save a
 * copy on what someone else added (you have your own original), bar a photo or
 * PDF, which no account holds and the API refuses; Edit and Delete on what they added, or on anything for a
 * leader or an editor, as planAccess.ts's `canChangeItem` allows.
 */
export function planItemVerbs(
  callerRole: TripPlanRole,
  item: { kind: string; mine: boolean; mediaType?: string },
  state: { archived: boolean },
): PlanVerb<PlanItemVerbId>[] {
  const changes = callerRole !== "member" || item.mine;
  const file = item.kind === "media";
  const copies = !item.mine && !planDocumentKind(item.mediaType ?? "");
  return planVerbsFor(PLAN_ITEM_VERBS, "web", callerRole, state).filter(
    (verb) =>
      verb.id === "download" ? file : verb.id === "save" ? copies : changes,
  );
}

/** `photos`: a place's, which go with it (counted, shared/DESIGN.md §9). */
export function planItemDeleteConfirm(title: string, photos = 0): ConfirmCopy {
  return {
    confirmTitle: t`Delete ${title} from the plan?`,
    confirmBody:
      photos === 0
        ? t`It goes for everyone in the plan. Copies people saved stay. This can't be undone.`
        : plural(
            photos,
            "It goes for everyone in the plan. Its photo goes too. Copies people saved stay. This can't be undone.",
            "It goes for everyone in the plan. Its # photos go too. Copies people saved stay. This can't be undone.",
          ),
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}

/** The role a "Make …" verb gives. */
export const PLAN_ROLE_OF_VERB: Partial<
  Record<PlanMemberVerbId, TripPlanRole>
> = { makeLeader: "leader", makeEditor: "editor", makeMember: "member" };

export function planRemoveConfirm(
  username: string,
  planName: string,
  files: { count: number; size: string } | null,
): ConfirmCopy & { deleteFilesLabel: string | null } {
  const counted = files
    ? plural(files.count, "# file, {0}", "# files, {0}", files.size)
    : "";
  return {
    confirmTitle: t`Remove ${username} from ${planName}?`,
    confirmBody: files
      ? t`They lose access at once and are told. Their answers to its forms go. What they added stays in the plan. Their files (${counted}) will count against your storage instead.`
      : t`They lose access at once and are told. Their answers to its forms go. What they added stays in the plan.`,
    confirmLabel: t`Remove`,
    tone: "destructive",
    icon: "unshare",
    deleteFilesLabel: files ? t`Delete their files instead (${counted})` : null,
  };
}

/** A leader making themselves an editor or a member: the one role change
 *  they can't undo themselves, so it is confirmed, naming who still can. */
export function planSelfRoleConfirm(
  role: "editor" | "member",
  otherLeaders: readonly string[],
): ConfirmCopy {
  const editor = role === "editor";
  const names =
    otherLeaders.length > 1
      ? t`${otherLeaders.slice(0, -1).join(", ")} and ${otherLeaders[otherLeaders.length - 1]}`
      : otherLeaders[0];
  return {
    confirmTitle: editor
      ? t`Make yourself an editor?`
      : t`Make yourself a member?`,
    confirmBody:
      otherLeaders.length > 1
        ? t`You won't be able to make yourself a leader again. The leaders ${names} can.`
        : t`You won't be able to make yourself a leader again. The leader ${names} can.`,
    confirmLabel: editor
      ? t`Make yourself an editor`
      : t`Make yourself a member`,
    tone: "filled",
  };
}

export function planTurnDownConfirm(username: string): ConfirmCopy {
  return {
    confirmTitle: t`Decline ${username}?`,
    confirmBody: t`They're told their request was declined. They can ask again with the link.`,
    confirmLabel: t`Decline`,
    tone: "filled",
  };
}
