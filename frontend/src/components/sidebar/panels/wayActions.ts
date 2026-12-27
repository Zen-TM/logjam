// What you can DO with a way, in one place.
//
// Logjam GPS and Logjam Web share this design: a verb list written per
// surface drifts, and a verb wired into only one of them ships invisible.
// The rules governing way surfaces:
//
//   * A PROPERTY you change in place is inline in the detail body: the colour,
//     which place it belongs to. Not a verb, never in a menu.
//   * A VERB is in ⋯, and nowhere else.
//   * BOTH ⋯ surfaces render THIS list. They may differ by exactly one verb:
//     "Open", which the detail page omits because you are already looking at
//     the thing. That is the same single exception the phone allows.
//
// A verb is ABSENT when it cannot exist for this way (a file has no direction
// to reverse), never present-and-refused — the API answers 403 or 404 for the
// ones the user may not have, so offering them would be a lie (DESIGN.md).
//
// A verb that ENDS the user's relationship with the way sits below a rule
// (`separated`), whether or not it destroys anything. There are three, and only
// one of them is a delete: Remove drops the caller's own share and the owner
// keeps their row; "Save to my Ways and remove" is the same thing with a copy
// kept first, offered as ONE verb because it is one decision — as two steps it
// asks the user to guess whether the copy survives the removal.
//
// Actions kept out of this menu:
//   * REVERSE is a button in the draw tool while a route is open for editing.
//     It changes the geometry you are looking at, so it belongs beside the
//     other edits to that geometry rather than behind a menu that closes.
//   * VISIBILITY is handled by the Layers overlays for these files, so a
//     per-file switch on a detail page is unnecessary.
import {
  plural,
  routesLost,
  t,
  WAY_SHARE_VERB,
  WAY_VERBS,
  wayVerbIcon,
  wayVerbLabel,
  type BulkShareCandidate,
  type ConfirmCopy,
} from "@logjam/shared";
import type { Glyph, MenuEntry } from "../../../ui";
import type { WayItem, WayKind } from "./waysModel";

export type WayVerbId =
  | "open"
  | "show"
  | "openPlace"
  | "logTrip"
  | "edit"
  | "copy"
  | "copyAndRemove"
  | "share"
  | "sendCopy"
  | "exportGpx"
  | "exportKml"
  | "download"
  | "rename"
  | "removeShare"
  | "delete";

export type WayVerb = {
  id: WayVerbId;
  label: string;
  /** The last step of losing something: rendered in the warning tone. */
  danger?: boolean;
  /**
   * A rule goes above this verb — it ends the user's relationship with the way
   * (it leaves the account, one way or another), so it never sits flush against
   * an ordinary one.
   *
   * SEPARATE FROM `danger`, because the two are not the same claim: Remove
   * destroys nothing (the owner keeps their copy) and must never be styled or
   * worded as a delete, but it still belongs below the rule.
   */
  separated?: boolean;
};

/** Which surface is asking. The two differ by one verb, and only one. */
export type WaySurface = "row" | "detail";

// The words are the contract's (`WAY_VERBS`).
const LABELS = Object.fromEntries(
  WAY_VERBS.map((verb) => [verb.id, wayVerbLabel(verb.id, "web")]),
) as Record<WayVerbId, string>;

/** A route's geometry is inline, so the browser can write it out itself. A
 *  file's is an object in S3 that the page has not downloaded. */
const EXPORTABLE_KINDS: readonly WayKind[] = ["route"];

/**
 * The verbs for one way, in menu order.
 *
 * `owned` is the whole permission model here: every write verb belongs to the
 * owner, and a way shared with you offers only what reading allows — plus the
 * one verb that makes a copy of its own.
 */
export function wayVerbs(
  way: Pick<
    WayItem,
    | "kind"
    | "shared"
    | "placeId"
    | "viaPlace"
    | "hasOrigin"
    | "hasTrip"
    | "bounds"
  >,
  surface: WaySurface,
  coversMap = false,
): WayVerb[] {
  const owned = !way.shared;
  // Shared WITH a share row of its own, so the user can drop it. A way reached
  // through someone's place has none: the place's share is the only thing
  // holding it, and every verb that acts on "my share of this" is absent
  // rather than present-and-refused.
  const direct = !owned && !way.viaPlace;
  const verb = (id: WayVerbId, extra?: Partial<WayVerb>): WayVerb => ({
    id,
    label: LABELS[id],
    ...extra,
  });

  const verbs: WayVerb[] = [];
  // The one verb the two surfaces differ by: on the detail page you are
  // already looking at it.
  if (surface === "row") verbs.push(verb("open"));
  // Where the page covers the map (a phone). A way with no extent has nothing
  // to fit.
  if (coversMap && way.bounds) verbs.push(verb("show"));
  if (way.placeId) verbs.push(verb("openPlace"));
  // A recorded track only, and the owner's: it is attached to the trip as a
  // copy of the file, which is the owner's to take. An import is somebody
  // else's walk with no start of its own, and a route is a plan, not a day out.
  // Once a trip has been logged from it the offer is spent: a recording with a
  // trip is not asking for one.
  if (owned && way.kind === "track" && !way.hasTrip) {
    verbs.push(verb("logTrip"));
  }

  if (owned && way.kind === "route") verbs.push(verb("edit"));
  // Taking your own copy of someone else's route (`POST /routes/:id/copy`)
  // lets a sharee keep a route without export-and-reimport. Routes only: a
  // file on a shared place is media, and no copy endpoint takes one.
  if (direct && way.kind === "route") verbs.push(verb("copy"));
  // Which of the two, per kind, is WAY_SHARE_VERB's and Logjam GPS's alike: a
  // route is a row `POST /shares` can grant, a file is not and is handed over
  // as a copy instead (`POST /file-sends/from-media`, owner only).
  if (owned && WAY_SHARE_VERB[way.kind] === "share") verbs.push(verb("share"));
  if (owned && way.hasOrigin && WAY_SHARE_VERB[way.kind] === "sendCopy") {
    verbs.push(verb("sendCopy"));
  }
  if (EXPORTABLE_KINDS.includes(way.kind)) {
    verbs.push(verb("exportGpx"), verb("exportKml"));
  }
  // A file's bytes are in S3, so getting them back is a download rather than an
  // export. Owner only: the presigned URL is minted by
  // `POST /media/download-urls`, which is where the egress gate lives, and a
  // file on someone else's place is not the caller's to pull.
  if (owned && way.kind !== "route") verbs.push(verb("download"));
  // A file with no origin was attached in a place's form, which names it.
  if (owned && (way.kind === "route" || way.hasOrigin)) {
    verbs.push(verb("rename"));
  }

  // Below the rule: the ways this stops being something the user carries.
  // "Save to my Ways and remove" sits with Remove rather than with Copy because
  // what it ENDS is the share — the copy is how it ends well.
  if (direct && way.kind === "route") {
    verbs.push(verb("copyAndRemove", { separated: true }));
  }
  if (direct) verbs.push(verb("removeShare", { separated: true }));
  if (owned) verbs.push(verb("delete", { danger: true, separated: true }));
  return verbs;
}

/** Each verb's glyph, on every surface that draws one. */
export const WAY_VERB_ICON: Partial<Record<WayVerbId, Glyph>> = {
  open: "route",
  show: wayVerbIcon("show"),
  openPlace: "place",
  logTrip: wayVerbIcon("logTrip"),
  edit: "edit",
  copy: "copy",
  copyAndRemove: "moveCopy",
  share: "shareFriend",
  sendCopy: "send",
  exportGpx: "export",
  exportKml: "export",
  download: "download",
  rename: "edit",
  // Not a bin: this drops the caller's own share and the owner keeps their row.
  removeShare: "close",
  delete: "delete",
};

/**
 * `wayVerbs` as menu entries, a rule above the verbs that END the user's
 * relationship with the way, so the last step of parting with something is
 * never adjacent to an ordinary one. Not keyed on `danger`: Remove belongs
 * below the rule and destroys nothing.
 */
export function wayVerbEntries(
  way: Parameters<typeof wayVerbs>[0],
  surface: WaySurface,
  run: (id: WayVerbId) => void,
  coversMap = false,
): MenuEntry[] {
  return wayVerbs(way, surface, coversMap).flatMap((verb, index, all) => {
    const item: MenuEntry = {
      id: verb.id,
      label: verb.label,
      ...(WAY_VERB_ICON[verb.id] ? { icon: WAY_VERB_ICON[verb.id] } : {}),
      ...(verb.danger ? { danger: true } : {}),
      onSelect: () => run(verb.id),
    };
    return verb.separated && index > 0 && !all[index - 1].separated
      ? [{ id: `${verb.id}-sep`, separator: true } as MenuEntry, item]
      : [item];
  });
}

/**
 * This way in a bulk share: by which verb it goes, if any. The conditions are
 * `wayVerbs`' for Share and Send a copy (wayActions.test.ts checks they agree).
 */
export function wayShareCandidate(
  way: Pick<WayItem, "key" | "id" | "kind" | "title" | "shared" | "hasOrigin">,
): BulkShareCandidate & { mediaId: string } {
  const base = { key: way.key, mediaId: way.id };
  if (way.shared) return { ...base, sharedWithYou: true };
  if (way.kind === "route") {
    return { ...base, share: { entityType: "route", entityId: way.id } };
  }
  return way.hasOrigin ? { ...base, sendCopy: { filename: way.title } } : base;
}

/**
 * What deleting these ways asks first, for one way's page and a selection of
 * them alike. `placesLosingRoute` names each place one of them is the route of.
 */
export function waysDeleteConfirm(
  ways: readonly Pick<WayItem, "title">[],
  placesLosingRoute: readonly string[],
): ConfirmCopy {
  const body =
    ways.length === 1
      ? t`It is removed from your account, so it goes from Logjam GPS and your other devices too. This can't be undone.`
      : t`They are removed from your account, so they go from Logjam GPS and your other devices too. This can't be undone.`;
  return {
    confirmTitle:
      ways.length === 1
        ? t`Delete ${ways[0].title}?`
        : plural(ways.length, "Delete # way?", "Delete # ways?"),
    confirmBody: [body, routesLost(placesLosingRoute)]
      .filter(Boolean)
      .join(" "),
    confirmLabel: t`Delete`,
    tone: "destructive",
  };
}

/**
 * Which PROPERTIES this way shows inline on its detail page.
 *
 * Declared beside the verbs so the split is visible in one file rather than
 * being a habit each panel follows differently.
 */
export function wayProperties(
  way: Pick<WayItem, "kind" | "shared" | "placeId" | "hasOrigin">,
): { colour: boolean; place: boolean } {
  const owned = !way.shared;
  return {
    // The colour IS the way's identity on the map. A file with no origin is
    // refused by `PATCH /media/:id`.
    colour: owned && (way.kind === "route" || way.hasOrigin),
    // Which place it belongs to: shown always, changeable by the owner.
    place: true,
  };
}
