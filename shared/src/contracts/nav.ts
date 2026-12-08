// Where a user can go: the destinations both clients draw, once. Logjam Web's
// rail, its narrow tabs and its More page, and Logjam GPS's tab bar and More
// hub, are each this list filtered for one client. `nav.test.ts` holds the
// order; the clients' own tests hold that they draw it.
//
// Not here: the Map and More, the first and last tab on both phones' bars
// (Logjam GPS, narrow Logjam Web). `NAV_MAP` and `NAV_MORE` are their words.
import type { IconIdea } from "../icons.js";
import type { ContractPlatform } from "./types.js";
import { t } from "../i18n.js";

type NavDeclaration = {
  /** Logjam Web's panel id and Logjam GPS's route name, lower-cased. */
  id: string;
  label: string;
  icon: IconIdea;
  /** `page` is the rail's top group, `personal` the one below its spacer. */
  group: "page" | "personal";
  /** A tab between Map and More; the rest are in More. */
  tab?: true;
  /** What its badge counts, in its accessible name: "Plans, 1 invited". */
  badgeNoun?: string;
  /** Only one client has it; `reason` says what about the medium rules it out
   *  on the other. */
  on?: ContractPlatform;
  reason?: string;
};

/** The first tab of a phone's bar, where a page closes back to. */
export const NAV_MAP = { label: t`Map`, icon: "map" } as const satisfies {
  label: string;
  icon: IconIdea;
};

/** The last tab of a phone's bar: the hub of the destinations not on it. */
export const NAV_MORE = { label: t`More`, icon: "moreTab" } as const satisfies {
  label: string;
  icon: IconIdea;
};

/**
 * In order: a tab bar reads it left to right, More top to bottom. Logjam Web's
 * desktop rail takes the `page` group, a spacer, then the `personal` group.
 */
export const NAV = [
  { id: "places", label: t`Places`, icon: "place", group: "page", tab: true },
  // The tab's word. The panel and route ids stay `logs`.
  { id: "logs", label: t`Trips`, icon: "trip", group: "page", tab: true },
  {
    id: "ways",
    label: t`Ways`,
    // The umbrella for routes, recorded tracks and imports. "Routes" would name
    // one of its own three kinds.
    icon: "route",
    group: "page",
    tab: true,
    on: "web",
    reason: t`Logjam GPS keeps its lines on Saved, beside the offline maps, sharpened areas and GeoPDFs a phone also manages.`,
  },
  {
    id: "saved",
    label: t`Saved`,
    icon: "saved",
    group: "page",
    tab: true,
    on: "gps",
    reason: t`A browser keeps no offline copies to manage; its lines are the Ways page.`,
  },
  { id: "inbox", label: t`Inbox`, icon: "notifications", group: "personal" },
  // An invite waiting on the user is what its badge counts, on its row in More (More's own badge is unread Inbox rows).
  {
    id: "plans",
    label: t`Plans`,
    icon: "plan",
    group: "page",
    badgeNoun: "invited",
  },
  { id: "friends", label: t`Friends`, icon: "friends", group: "page" },
  {
    id: "syncIssues",
    label: t`Sync issues`,
    icon: "warning",
    group: "personal",
    badgeNoun: t`need you`,
    on: "gps",
    reason: t`Logjam Web writes straight to the server, so nothing waits to sync there.`,
  },
  { id: "settings", label: t`Settings`, icon: "settings", group: "personal" },
  { id: "account", label: t`Account`, icon: "account", group: "personal" },
] as const satisfies readonly NavDeclaration[];

export type NavId = (typeof NAV)[number]["id"];

/** The ids one client has: the unmarked ones plus its own. */
export type NavIdOn<P extends ContractPlatform> = Exclude<
  (typeof NAV)[number],
  { on: Exclude<ContractPlatform, P> }
>["id"];

export type NavEntry = {
  id: NavId;
  label: string;
  icon: IconIdea;
  group: "page" | "personal";
  tab?: true;
  badgeNoun?: string;
};

/** A client's destinations, in order. */
export function navFor<P extends ContractPlatform>(
  platform: P,
): (NavEntry & { id: NavIdOn<P> })[] {
  return (NAV as readonly (NavEntry & { on?: ContractPlatform })[]).filter(
    (entry) => entry.on == null || entry.on === platform,
  ) as (NavEntry & { id: NavIdOn<P> })[];
}

/** The word for one destination. */
export function navLabel(id: NavId): string {
  return NAV.find((entry) => entry.id === id)!.label;
}

/** What a destination's badge counts, for `labelWithBadge`; undefined reads
 *  "unread". */
export function navBadgeNoun(id: NavId): string | undefined {
  const entry = NAV.find((e) => e.id === id) as NavEntry;
  return entry.badgeNoun;
}

/** "3 unread": what a badge counts, in words. */
export function badgeWords(count: number, noun = "unread"): string {
  return `${count} ${noun}`;
}

/** "Inbox, 3 unread": a badge is hidden from assistive tech, so its count joins
 *  the name. A zero is no badge. */
export function labelWithBadge(
  label: string,
  count: number,
  noun = "unread",
): string {
  return count > 0 ? `${label}, ${badgeWords(count, noun)}` : label;
}
