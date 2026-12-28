// The one case where linking an account combines rows (ADR 0007): a canyon a
// guest imported from RopeWiki that the account already holds. Without this the
// first sync would upload a second copy of the whole list.
//
// It runs once, after a sign-in, before anything is uploaded: the account's
// places are pulled first, then each guest place still waiting as a `create` is
// folded into the account's place from the same RopeWiki page, and whatever
// hung off it is pointed there instead.
//
// A form left open on a guest place while this runs still names it: an edit to
// the place fails in the form, and anything else saved against the old id is
// left for the server to refuse. That is a few seconds after a sign-in, so
// nothing maps the old id for it.
//
// PRIVACY: a place the account shares is combined too, so its friends see what
// the guest added, as they see any other addition to a place shared with them
// (ADR 0007). Guard: guestMerge.test.ts ("combines a place the account shares
// with friends").
import {
  canonicalLinkPair,
  mediaCategory,
  mergeAdditions,
  parsePlacePoints,
  type PlacePoint,
  PLACE_MAX_ALT_NAMES,
  plural,
  ropeWikiIdOf,
  shouldGiveUpOnSyncOp,
  tallySyncFailure,
} from "@logjam/shared";

import { isNoResponse } from "../api/noResponse";
import { toastQueue } from "../ui";
import { runDeltaPull, SyncApplyError } from "./deltaPull";
import { listMirrorPlaces, type MirrorPlace } from "./mirrorStore";
import { pendingCreateIds, updatePlaceWithin } from "./outbox";
import type { TripPlaceLink } from "./placeLinks";
import {
  clearSyncStateValue,
  getSyncDb,
  getSyncStateValue,
  notifyMirrorChanged,
  setSyncStateValue,
  withSyncTransaction,
} from "./syncDb";

type Db = Awaited<ReturnType<typeof getSyncDb>>;

/** Set from a sign-in until its places have been combined: the tally of error
 *  answers so far (`tallySyncFailure`), as an op's `error_json` holds. */
export const GUEST_PLACES_KEY = "combineGuestPlaces";

/** A sign-in with places waiting to go up: they are to be combined first. */
export async function noteGuestPlaces(): Promise<void> {
  if ((await pendingCreateIds()).size > 0)
    await setSyncStateValue(GUEST_PLACES_KEY, "{}");
}

/**
 * Before the flush. A failed pull throws, so nothing goes up uncombined, unless
 * waiting would keep the guest's work on the phone for good: then a duplicate
 * the user can delete is the lesser harm.
 */
export async function combineGuestPlaces(userId: string): Promise<void> {
  const tallied = await getSyncStateValue(GUEST_PLACES_KEY);
  if (tallied === null) return;
  let combined = 0;
  try {
    await runDeltaPull(userId);
    combined = await foldGuestPlaces();
  } catch (err) {
    // No answer is only no signal: the next cycle asks again.
    if (isNoResponse(err)) throw err;
    // These two fail the same way every time. An error answer may not, so it
    // gets as long as an op does.
    if (!(err instanceof SyncApplyError) && !(err instanceof FoldError)) {
      const now = new Date();
      const tally = tallySyncFailure(JSON.parse(tallied), now);
      if (!shouldGiveUpOnSyncOp(tally, true, now)) {
        await setSyncStateValue(GUEST_PLACES_KEY, JSON.stringify(tally));
        throw err;
      }
    }
    console.error("sync: guest places were not combined", err);
  }
  await clearSyncStateValue(GUEST_PLACES_KEY);
  if (combined === 0) return;
  notifyMirrorChanged();
  toastQueue.publish({
    owner: Symbol("guest-places"),
    message: {
      text: plural(
        combined,
        "# canyon was already in your account, so the two were combined.",
        "# canyons were already in your account, so they were combined.",
      ),
      tone: "done",
      informs: true,
      nonce: Date.now(),
    },
    onDismissed: () => {},
  });
}

class FoldError extends Error {
  constructor(cause: unknown) {
    super("Guest places could not be combined");
    this.cause = cause;
  }
}

/** All or none, in one transaction. Returns how many places were combined. */
async function foldGuestPlaces(): Promise<number> {
  const db = await getSyncDb();
  try {
    return await withSyncTransaction(db, async () => {
      const unsent = await pendingCreateIds();
      const own = (await listMirrorPlaces()).filter(
        (place) => place.syncRole === "owner" && ropeWikiIdOf(place) !== null,
      );
      const held = new Map<number, MirrorPlace>();
      for (const place of own) {
        const page = ropeWikiIdOf(place)!;
        // The imported place itself before a copy that only kept its link.
        if (
          !unsent.has(place.id) &&
          (!held.has(page) || place.ropeWikiId != null)
        )
          held.set(page, place);
      }

      let combined = 0;
      for (const guest of own) {
        if (!unsent.has(guest.id)) continue;
        const page = ropeWikiIdOf(guest)!;
        const kept = held.get(page);
        if (
          !kept ||
          // Its values belong to another type's attributes (ADR 0056).
          kept.placeTypeId !== guest.placeTypeId ||
          // Together they are over the cap: both places stay, with their points.
          "error" in parsePlacePoints(bothPoints(kept, guest))
        )
          continue;
        await freeTheWay(db, guest.id, kept.id);
        await fold(db, guest, kept);
        // One each: a second guest place from the same page stays its own.
        held.delete(page);
        combined += 1;
      }
      return combined;
    });
  } catch (err) {
    throw new FoldError(err);
  }
}

/**
 * A place holds one way. When both have one, take the guest's off its place, so
 * it stays in Saved on its own. Every way a guest can give a place is a file or
 * route with a life of its own.
 */
async function freeTheWay(
  db: Db,
  guestId: string,
  keptId: string,
): Promise<void> {
  const files = (
    await db.getAllAsync<{
      id: string;
      linked_id: string;
      media_type: string;
    }>(
      `SELECT id, linked_id, media_type FROM media
       WHERE linked_type = 'place' AND linked_id IN (?, ?)`,
      guestId,
      keptId,
    )
  ).filter((file) => mediaCategory(file.media_type) === "track");
  const taken =
    files.some((file) => file.linked_id === keptId) ||
    (await db.getFirstAsync(
      "SELECT id FROM routes WHERE place_id = ?",
      keptId,
    )) !== null;
  if (!taken) return;

  const mine = files.filter((file) => file.linked_id === guestId);
  for (const file of mine) {
    await db.runAsync(
      "UPDATE media SET linked_type = 'none', linked_id = NULL WHERE id = ?",
      file.id,
    );
    await db.runAsync(
      "DELETE FROM outbox WHERE entity = 'media' AND op = 'link' AND entity_id = ?",
      file.id,
    );
  }
  await db.runAsync(
    "UPDATE routes SET place_id = NULL WHERE place_id = ?",
    guestId,
  );
  await db.runAsync(
    `UPDATE outbox SET fields_json = json_set(fields_json, '$.placeId', NULL)
     WHERE entity = 'route' AND json_extract(fields_json, '$.placeId') = ?`,
    guestId,
  );
}

async function fold(
  db: Db,
  guest: MirrorPlace,
  kept: MirrorPlace,
): Promise<void> {
  const fields = additionsTo(kept, guest);
  if (Object.keys(fields).length > 0)
    await updatePlaceWithin(db, kept.id, fields);

  await db.runAsync(
    "DELETE FROM outbox WHERE entity = 'place' AND entity_id = ?",
    guest.id,
  );
  await db.runAsync("DELETE FROM places WHERE id = ?", guest.id);

  // What hung off it, in the mirror…
  await db.runAsync(
    "UPDATE media SET linked_id = ? WHERE linked_type = 'place' AND linked_id = ?",
    kept.id,
    guest.id,
  );
  await db.runAsync(
    "UPDATE routes SET place_id = ? WHERE place_id = ?",
    kept.id,
    guest.id,
  );
  for (const trip of await db.getAllAsync<{ id: string; places_json: string }>(
    "SELECT id, places_json FROM trip_logs WHERE instr(places_json, ?) > 0",
    guest.id,
  )) {
    const links = (JSON.parse(trip.places_json) as TripPlaceLink[]).map(
      (link) =>
        link.id === guest.id ? { id: kept.id, name: kept.name } : link,
    );
    await db.runAsync(
      "UPDATE trip_logs SET places_json = ? WHERE id = ?",
      JSON.stringify(links),
      trip.id,
    );
  }
  await movePlaceLinks(db, guest.id, kept.id);

  // …and in what is waiting to go up. An id is a UUID, so wherever its text
  // appears in an op (a trip's places, a link's ends, a photo's place) it is
  // this place.
  await db.runAsync(
    `UPDATE outbox SET fields_json = replace(fields_json, ?1, ?2),
       base_fields_json = replace(base_fields_json, ?1, ?2)
     WHERE instr(fields_json, ?1) > 0 OR instr(base_fields_json, ?1) > 0`,
    guest.id,
    kept.id,
  );
}

/** The account's points, then the guest's that it doesn't have. */
function bothPoints(kept: MirrorPlace, guest: MirrorPlace): PlacePoint[] {
  const have = kept.points ?? [];
  const key = (p: PlacePoint) =>
    JSON.stringify([p.name, p.latitude, p.longitude, p.note ?? ""]);
  const keys = new Set(have.map(key));
  return [...have, ...(guest.points ?? []).filter((p) => !keys.has(key(p)))];
}

/** The account's values stand, and the guest's fill what is empty. */
function additionsTo(
  kept: MirrorPlace,
  guest: MirrorPlace,
): Record<string, unknown> {
  const { altNames, ...additions } = mergeAdditions(kept, guest) ?? {};
  const theirs = kept.notes?.trim();
  const mine = guest.notes?.trim();
  return {
    ...additions,
    ...(altNames && { altNames: altNames.slice(0, PLACE_MAX_ALT_NAMES) }),
    // Both wrote something: neither is dropped.
    ...(theirs && mine && theirs !== mine && { notes: `${theirs}\n\n${mine}` }),
    ...(kept.gaugeId == null &&
      guest.gaugeId != null && { gaugeId: guest.gaugeId }),
    ...(kept.elevation == null &&
      guest.elevation != null && { elevation: guest.elevation }),
    ...(bothPoints(kept, guest).length > (kept.points?.length ?? 0) && {
      points: bothPoints(kept, guest),
    }),
  };
}

/** Move a place's links to `keptId`, dropping one the account already has. */
async function movePlaceLinks(
  db: Db,
  guestId: string,
  keptId: string,
): Promise<void> {
  const links = await db.getAllAsync<{
    id: string;
    a_place_id: string;
    b_place_id: string;
  }>(
    "SELECT id, a_place_id, b_place_id FROM place_links WHERE a_place_id = ? OR b_place_id = ?",
    guestId,
    guestId,
  );
  for (const link of links) {
    const other =
      link.a_place_id === guestId ? link.b_place_id : link.a_place_id;
    const { aPlaceId, bPlaceId } = canonicalLinkPair(keptId, other);
    const twin = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM place_links WHERE a_place_id = ? AND b_place_id = ?",
      aPlaceId,
      bPlaceId,
    );
    if (twin || other === keptId) {
      await db.runAsync("DELETE FROM place_links WHERE id = ?", link.id);
      await db.runAsync(
        "DELETE FROM outbox WHERE entity = 'placeLink' AND entity_id = ?",
        link.id,
      );
      continue;
    }
    await db.runAsync(
      "UPDATE place_links SET a_place_id = ?, b_place_id = ? WHERE id = ?",
      aPlaceId,
      bPlaceId,
      link.id,
    );
  }
}
