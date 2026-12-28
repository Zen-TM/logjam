import { Router, Response } from "express";
import { requireAuth, AuthenticatedRequest } from "../middleware/auth";
import prisma from "../services/prisma";
import { AppError, malformed } from "../middleware/errorHandler";
import { refuseSources } from "../lib/placeSources";
import { defsForPlaceType, resolvePlaceTypeId } from "../lib/placeTypes";
import {
  applyPlaceLinks,
  linkedPlaceIdsFor,
  resolveLinkedPlaceIds,
} from "../lib/placeLinks";
import {
  copiedPoints,
  reconcileCopiedPlace,
  resolveCopyPlaceType,
  strandValuesOnTypeChange,
} from "../lib/placeCopy";
import { sharedPlaceIdsFor } from "../lib/shareAccess";
import { serializeSharedPlace } from "../lib/placeVisibility";
import { Prisma, type Place } from "@prisma/client";
import { getParam } from "../lib/getParam";
import { deletePlacesCascade } from "../lib/bulkDelete";
import { assertHasStorageQuota } from "../lib/storageQuota";
import { copyPlaceMedia, placeMediaToCopy } from "../lib/copyPlaceMedia";
import { toMediaItems, mediaItemsByLinkedId } from "../lib/mediaPresign";
import {
  requirePlaceAccess,
  requirePlaceOwnerAccess,
} from "../lib/placeAccess";
import { resolveUser } from "../lib/resolveUser";
import {
  assertClientIdReplayable,
  parseClientSuppliedId,
} from "../lib/clientSuppliedId";
import {
  say,
  quote,
  invalidFieldValueKeys,
  asFieldValues,
  normalizeUserUiPreferences,
  PLACE_MAX_ALT_NAMES,
  PLACE_NAME_MAX_LENGTH,
  TRACK_MIME_TYPES,
  validatePlacePayload,
  isValidGaugeId,
  parsePlacePoints,
  MAX_PLACE_POINTS,
  type PlacePoint,
  type UserSentence,
} from "@logjam/shared";
import { serializeTrip, tripPlacesInclude } from "./tripLogsGlobal";

// Bounds for the free-text place fields (shared, with the plan item patch
// parsers that cap a compare-and-set `from`). `validatePlacePayload` (shared)
// covers coordinates + numerics only; without text field bounds, a mistyped
// `name`/`altNames`/`notes`/`attributes` would pass validation and die inside
// Prisma as a raw 500 — and on the sync push path, one such op would poison
// every subsequent flush of that batch (the per-op catch re-throws
// non-AppErrors). Bad input is a 400.
// Sibling values: TRIP_NAME_MAX_LENGTH / ROUTE_NAME_MAX_LENGTH = 200.

/**
 * Type/shape check for the place fields `validatePlacePayload` does not
 * cover. Returns the first user-facing error string, or null when valid.
 * A field that is `undefined` is absent (PATCH leaves it unchanged); create
 * separately requires name/latitude/longitude.
 *
 * Exported for the sync push path — REST and sync must reject identically
 * (validation parity) to prevent drift between interfaces.
 */
export function validatePlaceTextFields(payload: {
  name?: unknown;
  altNames?: unknown;
  notes?: unknown;
  attributes?: unknown;
  gaugeId?: unknown;
  points?: unknown;
}): AppError | null {
  const { name, altNames, notes, attributes, gaugeId, points } = payload;

  if (points !== undefined) {
    const parsed = parsePlacePoints(points);
    if ("error" in parsed)
      // No client sends points yet; a screen that does runs `parsePlacePoints`
      // first, so only a broken request gets here.
      return parsed.tooMany
        ? new AppError(
            413,
            say`A place can have up to ${MAX_PLACE_POINTS} points.`,
          )
        : malformed("points is not a list of points");
  }

  if (name !== undefined) {
    if (typeof name !== "string") return malformed("name must be a string");
    if (name.trim().length === 0)
      return new AppError(400, say`A place needs a name.`);
    if (name.length > PLACE_NAME_MAX_LENGTH)
      return new AppError(
        400,
        say`A place's name can be up to ${PLACE_NAME_MAX_LENGTH} characters.`,
      );
  }

  if (altNames !== undefined && altNames !== null) {
    if (!Array.isArray(altNames))
      return malformed("altNames must be an array of strings");
    if (altNames.length > PLACE_MAX_ALT_NAMES)
      return new AppError(
        400,
        say`A place can have up to ${PLACE_MAX_ALT_NAMES} other names.`,
      );
    for (const alt of altNames) {
      if (typeof alt !== "string")
        return malformed("altNames must be an array of strings");
      if (alt.length > PLACE_NAME_MAX_LENGTH)
        return new AppError(
          400,
          say`Each of a place's other names can be up to ${PLACE_NAME_MAX_LENGTH} characters.`,
        );
    }
  }

  // notes is deliberately uncapped in length (trip beta can be long); the 1 MB
  // body cap is its ceiling. Only the type matters for the 500-vs-400 bug.
  if (notes !== undefined && notes !== null && typeof notes !== "string")
    return malformed("notes must be a string or null");

  if (gaugeId !== undefined && gaugeId !== null && !isValidGaugeId(gaugeId))
    return malformed("gaugeId must be letters and digits, 1 to 20 long");

  if (attributes !== undefined && attributes !== null) {
    if (typeof attributes !== "object" || Array.isArray(attributes))
      return malformed("attributes must be an object");
  }

  return null;
}

/** `points` as stored, once `validatePlaceTextFields` has passed it; undefined
 *  when the request left them alone, which is what an older build does. */
export function storedPoints(value: unknown): PlacePoint[] | undefined {
  const parsed = value === undefined ? undefined : parsePlacePoints(value);
  return parsed && "points" in parsed ? parsed.points : undefined;
}

type PlacePayloadOpts = Parameters<typeof validatePlacePayload>[1];

/**
 * `validatePlacePayload` as a refusal. Both clients run the same check before
 * they send, so a coordinate or a shape fails only in a broken request. A
 * field value can fail honestly (its attribute's bounds changed on another
 * device), and that sentence names the attribute: a label is the user's own
 * words, so it is quoted and never becomes the developer detail, which is
 * logged (`placeFields.unit.test.ts`).
 */
export function placePayloadRefusal(
  payload: Parameters<typeof validatePlacePayload>[0],
  opts: PlacePayloadOpts,
): AppError | null {
  const error = validatePlacePayload(payload, opts);
  if (error === null) return null;
  const withoutValues = validatePlacePayload(payload, {
    ...opts,
    defs: undefined,
  });
  if (withoutValues !== null) return malformed(withoutValues);
  return new AppError(
    400,
    fieldValueSentence(payload.fieldValues, opts.defs ?? []),
  );
}

/** Which attribute refused its value, for the owner of both to read. */
export function fieldValueSentence(
  values: unknown,
  defs: NonNullable<PlacePayloadOpts["defs"]>,
): UserSentence {
  const key =
    values && typeof values === "object" && !Array.isArray(values)
      ? invalidFieldValueKeys(values as Record<string, unknown>, defs)[0]
      : undefined;
  const label = defs.find((def) => def.key === key)?.label;
  return label === undefined
    ? say`A value on this place is outside what its attribute accepts.`
    : say`The value for ${quote(label)} is outside what that attribute accepts.`;
}

const router = Router();

// Hard cap on list responses. The body stays a bare array (consumers depend on
// that shape); when the result hits the cap the true owner-filtered total is
// surfaced via the X-Total-Count header so the UI can show "Showing N of TOTAL"
// without a response-shape change.
const LIST_TAKE = 500;

// Which list a fetch is serving. This is an ACCESS decision, not a formatting
// one — see withPlaceListCounts.
export type PlaceListScope = "owned" | "shared";

// Per-place `_count` is OWNER-PRIVATE and rides the OWNED list only.
//
// Under the hybrid share model a recipient sees the place RECORD (plus
// place-level notes/media); the trip-log list is owner-private. `tripLogLinks`
// is precisely that list's cardinality, and `shares` is the owner's share
// fan-out — how many other people they showed the place to. Neither is part of
// the record a sharee is entitled to, so neither may be serialised onto the
// shared list.
//
// This must be enforced HERE rather than by the client declining to render it:
// relying on clients to ignore fields is not a security boundary; any client or
// devtools inspection would expose them.
//
// On the owned list the counts are the owner's own data: `shares` powers the
// "shared by me" filter + card badge, `tripLogLinks` the completion filter +
// per-row trip count.
//
// Counted for the page's ids only: a `_count` include makes Prisma aggregate
// the whole trip_log_places and place_shares tables. Guard: queryPlans.test.ts.
export async function withPlaceListCounts<T extends { id: string }>(
  scope: PlaceListScope,
  rows: T[],
) {
  if (scope === "shared") return rows;
  const placeId = { in: rows.map((row) => row.id) };
  const [trips, shares] = await Promise.all([
    prisma.tripLogPlace.groupBy({
      by: ["placeId"],
      where: { placeId },
      _count: { _all: true },
    }),
    prisma.placeShare.groupBy({
      by: ["placeId"],
      where: { placeId },
      _count: { _all: true },
    }),
  ]);
  const tripLogLinks = new Map(trips.map((g) => [g.placeId, g._count._all]));
  const shareCounts = new Map(shares.map((g) => [g.placeId, g._count._all]));
  return rows.map((row) => ({
    ...row,
    _count: {
      tripLogLinks: tripLogLinks.get(row.id) ?? 0,
      shares: shareCounts.get(row.id) ?? 0,
    },
  }));
}

async function fetchPlaces(
  where: Prisma.PlaceWhereInput,
  scope: PlaceListScope,
) {
  const rows = await prisma.place.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: LIST_TAKE,
  });
  return withPlaceListCounts(scope, rows);
}

// GET /places — owned places
router.get(
  "/",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const where = { ownerId: user.id };
    const [rows, total] = await Promise.all([
      fetchPlaces(where, "owned"),
      prisma.place.count({ where }),
    ]);
    res.set("X-Total-Count", String(total));
    // Links are OWNER-PRIVATE and ride the owned list only — the same rule the
    // `_count` above follows, for the same reason: a sharee learning which
    // other places the owner filed this one against is the disclosure the
    // "a link grants no visibility" rule exists to prevent.
    const linked = await linkedPlaceIdsFor(
      user.id,
      rows.map((row) => row.id),
    );
    res.json(
      rows.map((row) => ({
        ...row,
        linkedPlaceIds: linked.get(row.id) ?? [],
      })),
    );
  },
);

// GET /places/shared — places shared with me.
// Scope "shared" drops the owner-private `_count` (trip tally + share fan-out)
// — see withPlaceListCounts.
router.get(
  "/shared",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const where = { shares: { some: { sharedWithId: user.id } } };
    const [rows, total] = await Promise.all([
      fetchPlaces(where, "shared"),
      prisma.place.count({ where }),
    ]);
    res.set("X-Total-Count", String(total));
    res.json(rows.map(serializeSharedPlace));
  },
);

// GET /places/tracks — track (GPX/KML) media for every place the user can
// access (owned + shared), for the map track layer. Derived purely from the
// user's own access set, so it never accepts an arbitrary id and preserves the
// 404-not-403 anti-oracle: a place the user can't see is simply absent.
// Returns minimal projection (no coords/names) — only the presigned track URL
// and its colour.
router.get(
  "/tracks",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);
    const accessible = await prisma.place.findMany({
      where: {
        OR: [
          { ownerId: user.id },
          { id: { in: await sharedPlaceIdsFor(user.id) } },
        ],
      },
      select: { id: true },
    });
    const placeIds = accessible.map((place) => place.id);
    if (placeIds.length === 0) {
      res.json([]);
      return;
    }
    const rows = await prisma.media.findMany({
      where: {
        linkedType: "place",
        linkedId: { in: placeIds },
        mediaType: { in: TRACK_MIME_TYPES as unknown as string[] },
      },
      orderBy: { createdAt: "asc" },
    });
    const items = await toMediaItems(rows);
    res.json(
      items.map((item) => ({
        placeId: item.linkedId,
        mediaId: item.id,
        color: item.color,
        displayUrl: item.displayUrl,
        // What the file IS, so a client can list it beside the user's own files
        // rather than as an unidentifiable fourth kind. Without these a caller
        // has a place id, a media id and a colour, and cannot tell a recording
        // from an import or name either one — Logjam Web listed them under a
        // category of their own purely for want of this.
        //
        // Inside the existing share boundary: a PlaceShare recipient already
        // sees place-level media (AGENTS.md, hybrid model), and these are
        // the same fields `GET /media/standalone` returns for one's own files.
        // Still no coordinates — `metadata.bbox` is the file's own extent, which
        // rides the same delta page as the place's position already does.
        filename: item.filename,
        displayName: item.displayName,
        origin: item.origin,
        fileSizeBytes: item.fileSizeBytes,
        metadata: item.metadata,
      })),
    );
  },
);

// ── POST /places ─────────────────────────────────────────────
// Creates a new place
router.post(
  "/",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const {
      name,
      altNames,
      latitude,
      longitude,
      placeTypeId,
      notes,
      gaugeId,
      elevation,
      linkedPlaceIds,
      fieldValues,
    } = req.body;

    if (!name || latitude === undefined || longitude === undefined) {
      throw malformed("name, latitude, and longitude are required");
    }

    // A place must have a type. Defaulting silently to Canyon would put a
    // campsite the client forgot to type into the canyon tab, where the user
    // would not think to look for it.
    const typeId = await resolvePlaceTypeId(user.id, placeTypeId);

    // Validate coordinates and the type's field values. The
    // bounds come from the DEFINITIONS in force for this type, so a user's own
    // bounded field is enforced exactly as a grade always was.
    const refusal =
      placePayloadRefusal(req.body, {
        requireCoords: true,
        defs: await defsForPlaceType(user.id, typeId),
      }) ?? validatePlaceTextFields(req.body);
    if (refusal) throw refusal;
    refuseSources(fieldValues);

    // Optional client-minted id: own-id replay → 200 with the
    // existing row; foreign id → 404 (see lib/clientSuppliedId.ts).
    const clientId = parseClientSuppliedId(req.body.id);
    if (clientId) {
      const existing = await prisma.place.findUnique({
        where: { id: clientId },
      });
      if (existing) {
        assertClientIdReplayable(
          existing.ownerId,
          user.id,
          say`Couldn't find that place.`,
        );
        res.status(200).json(existing);
        return;
      }
    }

    // Resolved BEFORE the create so a foreign id is a 404 rather than a place
    // that exists with links silently missing.
    const createLinkIds = await resolveLinkedPlaceIds(
      user.id,
      clientId ?? "",
      linkedPlaceIds,
    );

    let place;
    try {
      place = await prisma.place.create({
        data: {
          ...(clientId && { id: clientId }),
          ownerId: user.id,
          placeTypeId: typeId,
          name,
          altNames: altNames ?? [],
          latitude,
          longitude,
          notes,
          gaugeId: gaugeId ?? null,
          elevation: elevation ?? null,
          points: storedPoints(req.body.points),
          fieldValues: asFieldValues(fieldValues) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      // Concurrent replay of the same client id (retried flush racing an
      // in-flight request) — return the winner's row, mirroring media-confirm.
      if (
        clientId &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const winner = await prisma.place.findUnique({
          where: { id: clientId },
        });
        if (winner && winner.ownerId === user.id) {
          res.status(200).json(winner);
          return;
        }
      }
      throw err;
    }

    if (createLinkIds !== undefined && createLinkIds.length > 0) {
      await prisma.$transaction((tx) =>
        applyPlaceLinks(tx, {
          ownerId: user.id,
          placeId: place.id,
          linkedPlaceIds: createLinkIds,
        }),
      );
    }

    res.status(201).json({ ...place, linkedPlaceIds: createLinkIds ?? [] });
  },
);

// ── POST /places/:id/copy ─────────────────────────────────────────────
// Copies a shared place
router.post(
  "/:id/copy",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const placeId = getParam(req.params.id);
    const place = await prisma.place.findUnique({ where: { id: placeId } });
    // A plan's place (null owner) answers as a missing one.
    if (!place?.ownerId)
      throw new AppError(404, say`Couldn't find that place.`);

    // Owner and share recipients may copy (hybrid model: the place record
    // itself is visible to sharees).
    await requirePlaceAccess(user.id, place);
    res.status(201).json(await copyPlaceFor(user, place, req.body));
  },
);

// ── GET /places/:id ──────────────────────────────────────────
// Returns a single place. Owners receive trip logs + all media.
// Share recipients receive place record + place-level media only
// (trip logs and trip media are owner-private — hybrid sharing model).
router.get(
  "/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const placeId = getParam(req.params.id);

    // Fetch owner first so we can decide includes before the full query.
    const stub = await prisma.place.findUnique({
      where: { id: placeId },
      select: { ownerId: true },
    });
    if (!stub) throw new AppError(404, say`Couldn't find that place.`);

    const role = await requirePlaceAccess(user.id, {
      id: placeId,
      ownerId: stub.ownerId,
    });
    const isOwner = role === "owner";

    // Media is polymorphic with no FK relation, so it's fetched by
    // (linkedType, linkedId) and presigned here. Owners also get trip logs and
    // their media; share recipients receive place-level media only.
    if (isOwner) {
      const place = await prisma.place.findUnique({ where: { id: placeId } });
      if (!place) throw new AppError(404, say`Couldn't find that place.`);

      // Join-based lookup (Place no longer has a direct tripLogs relation —
      // trips link via TripLogPlace, possibly to several places). Mirrors
      // GET /places/:placeId/trips (routes/tripLogs.ts).
      const trips = await prisma.tripLog.findMany({
        where: { userId: user.id, places: { some: { placeId } } },
        orderBy: { date: "desc" },
        include: tripPlacesInclude,
      });

      const tripIds = trips.map((trip) => trip.id);
      const [placeMedia, tripMediaRows] = await Promise.all([
        prisma.media.findMany({
          where: { linkedType: "place", linkedId: placeId },
          orderBy: { createdAt: "asc" },
        }),
        tripIds.length
          ? prisma.media.findMany({
              where: { linkedType: "tripLog", linkedId: { in: tripIds } },
              orderBy: { createdAt: "asc" },
            })
          : [],
      ]);

      const mediaByTrip = await mediaItemsByLinkedId(tripMediaRows);
      const tripLogs = trips.map((trip) => ({
        ...serializeTrip(trip),
        media: mediaByTrip.get(trip.id) ?? [],
      }));
      const linked = await linkedPlaceIdsFor(user.id, [placeId]);
      res.json({
        ...place,
        linkedPlaceIds: linked.get(placeId) ?? [],
        media: await toMediaItems(placeMedia),
        tripLogs,
      });
      return;
    }

    const place = await prisma.place.findUnique({ where: { id: placeId } });
    if (!place) throw new AppError(404, say`Couldn't find that place.`);
    const placeMedia = await prisma.media.findMany({
      where: { linkedType: "place", linkedId: placeId },
      orderBy: { createdAt: "asc" },
    });
    // No `linkedPlaceIds` and no `foreignFields` on the sharee's copy — both
    // owner-private, like the trip list and the `_count` above.
    res.json({
      ...serializeSharedPlace(place),
      media: await toMediaItems(placeMedia),
    });
  },
);

// ── PATCH /places/:id ────────────────────────────────────────
// Updates an existing place (owner only)
router.patch(
  "/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const place = await prisma.place.findUnique({
      where: { id: getParam(req.params.id) },
    });

    if (!place) throw new AppError(404, say`Couldn't find that place.`);
    await requirePlaceOwnerAccess(
      user.id,
      place,
      say`Only the owner can change this place.`,
    );

    const {
      name,
      altNames,
      latitude,
      longitude,
      notes,
      gaugeId,
      elevation,
      linkedPlaceIds,
      fieldValues,
      placeTypeId,
    } = req.body;

    // A TYPE CHANGE IS A LEGAL EDIT, here as well as on Logjam GPS's push path
    // (routes/sync.ts), so that clients using REST (such as Logjam Web) can
    // retype an existing place.
    const typeId =
      placeTypeId !== undefined
        ? await resolvePlaceTypeId(user.id, placeTypeId)
        : place.placeTypeId;

    // Validate any supplied coordinate or field value.
    // requireCoords:false — PATCH may omit fields; only validate what's present.
    // Against the definitions of the type it is BECOMING, or a retype that also
    // writes a value is judged by the questions it is leaving behind.
    const refusal =
      placePayloadRefusal(req.body, {
        requireCoords: false,
        defs: await defsForPlaceType(user.id, typeId),
      }) ?? validatePlaceTextFields(req.body);
    if (refusal) throw refusal;
    refuseSources(fieldValues, place.fieldValues);

    // Values the NEW type has no definition for are PARKED in `foreignFields`
    // rather than destroyed or left where nothing renders them. The
    // same call the push path makes, over the values as they will be AFTER
    // this write, and a no-op on a same-type edit with nothing parked.
    const stranded = await strandValuesOnTypeChange({
      ownerId: user.id,
      fromTypeId: place.placeTypeId,
      toTypeId: typeId,
      fieldValues:
        fieldValues !== undefined
          ? asFieldValues(fieldValues)
          : asFieldValues(place.fieldValues),
      foreignFields: place.foreignFields,
    });

    const patchLinkIds = await resolveLinkedPlaceIds(
      user.id,
      place.id,
      linkedPlaceIds,
    );

    const updated = await prisma.place.update({
      where: { id: getParam(req.params.id) },
      data: {
        ...(name !== undefined && { name }),
        ...(altNames !== undefined && { altNames }),
        ...(latitude !== undefined && { latitude }),
        ...(longitude !== undefined && { longitude }),
        ...(notes !== undefined && { notes }),
        ...(gaugeId !== undefined && { gaugeId }),
        ...(elevation !== undefined && { elevation }),
        points: storedPoints(req.body.points),
        ...(placeTypeId !== undefined && { placeTypeId: typeId }),
        // The reconciliation overrides both, because it is derived FROM them.
        fieldValues: stranded.fieldValues as Prisma.InputJsonValue,
        foreignFields:
          stranded.foreignFields.length > 0
            ? (stranded.foreignFields as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
      },
    });

    // After the field write, in its own transaction: a link change writes
    // tombstones and they must not be able to land without the deletes they
    // describe.
    if (patchLinkIds !== undefined) {
      await prisma.$transaction((tx) =>
        applyPlaceLinks(tx, {
          ownerId: user.id,
          placeId: place.id,
          linkedPlaceIds: patchLinkIds,
        }),
      );
    }
    const linked = await linkedPlaceIdsFor(user.id, [place.id]);

    res.json({ ...updated, linkedPlaceIds: linked.get(place.id) ?? [] });
  },
);

// ── DELETE /places/:id ───────────────────────────────────────
// Deletes a place and all associated data (owner only)
router.delete(
  "/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await resolveUser(req.user!.sub);

    const place = await prisma.place.findUnique({
      where: { id: getParam(req.params.id) },
    });

    if (!place) throw new AppError(404, say`Couldn't find that place.`);
    await requirePlaceOwnerAccess(
      user.id,
      place,
      say`Only the owner can delete this place.`,
    );

    // One cascade for every way a place is deleted (this route, the bulk
    // route, the sync push op, import undo). Empty means another request
    // deleted it since the check above.
    const deleted = await deletePlacesCascade(user.id, [place.id]);
    if (deleted.length === 0)
      throw new AppError(404, say`Couldn't find that place.`);

    res.status(204).send();
  },
);

export default router;

/**
 * A copy of `place` for `user`: the body of POST /places/:id/copy, and of
 * Save a copy on a plan's place (routes/planItems.ts), where the source has
 * no owner. The caller has already decided the user may see `place`.
 */
export async function copyPlaceFor(
  user: { id: string; uiPreferences: Prisma.JsonValue },
  place: Place,
  body: { copyMedia?: unknown; placeTypeId?: unknown } | undefined,
) {
  // WHETHER THE PHOTOS COME TOO. The body wins when it says; otherwise the
  // caller's remembered preference decides, which is what lets a client with
  // no switch of its own (Logjam Web, today) still do what the user asked for
  // on Logjam GPS rather than quietly doing the other thing.
  const copyMedia =
    typeof body?.copyMedia === "boolean"
      ? body.copyMedia
      : normalizeUserUiPreferences(user.uiPreferences).copyPlaceMedia;

  // PREFLIGHT BEFORE ANYTHING IS CREATED. An over-quota copy is a 507 with no
  // place, no route and no orphaned objects; the authoritative check still
  // runs with the charge (copyPlaceMedia.ts), which is what catches the race
  // this cannot.
  const { rows: mediaRows, totalBytes: mediaBytes } = copyMedia
    ? await placeMediaToCopy(place.id)
    : { rows: [], totalBytes: 0n };
  if (mediaBytes > 0n) await assertHasStorageQuota(user.id, mediaBytes);

  // WHICH TYPE, and it is the one decision a copy cannot take back silently:
  // a system type resolves globally, a user type matches by NAME against the
  // recipient's system types first and their own second, and only a genuine
  // miss creates one. `placeTypeId` in the body is the explicit picker,
  // which the copy sheet pre-fills with exactly this answer.
  const typeResolution = await resolveCopyPlaceType(
    user.id,
    place.placeTypeId,
    body?.placeTypeId,
    place.planId ? place.typeName : null,
  );

  // WHICH VALUES SURVIVE. A key the recipient defines with the same type
  // lands in the field it belongs in; anything else is parked, self-
  // describing, in `foreignFields` for the user to adopt, discard or append
  // later. The source's OWN foreignFields are dropped rather than carried
  // (a plan's place is the exception, lib/placeCopy.ts): a copy-of-a-copy
  // reconciles field VALUES and nothing else, or residue accumulates down a
  // share chain with no owner and no way to clear it.
  const reconciled = await reconcileCopiedPlace({
    recipientId: user.id,
    sourceOwnerId: place.ownerId,
    sourceTypeId: place.placeTypeId,
    targetTypeId: typeResolution.placeTypeId,
    fieldValues: place.fieldValues,
    foreignFields: place.foreignFields,
  });

  // Create a copy of the place.
  // Drop ropeWikiId + ropeWikiSnapshot: @@unique([ownerId, ropeWikiId]) would
  // collide on self-copy, and preserving across owners would mis-attribute the
  // copy as the recipient's canonical RopeWiki record. Lineage is preserved
  // via forkedFromId; "forked from RopeWiki" is derivable from
  // forkedFrom.ropeWikiId if ever needed. A plan's place is no one's lineage:
  // its id reaches no owner route (lib/planAccess.ts).
  const copiedPlace = await prisma.place.create({
    data: {
      ownerId: user.id,
      name: place.name,
      altNames: place.altNames,
      latitude: place.latitude,
      longitude: place.longitude,
      placeTypeId: typeResolution.placeTypeId,
      notes: place.notes,
      elevation: place.elevation,
      points: copiedPoints(place.points),
      fieldValues: reconciled.fieldValues as Prisma.InputJsonValue,
      foreignFields:
        reconciled.foreignFields.length > 0
          ? (reconciled.foreignFields as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      ropeWikiId: null,
      ropeWikiSnapshot: Prisma.JsonNull,
      forkedFromId: place.ownerId ? place.id : null,
    },
  });

  // The linked routes are copied with the place — deliberately UNLIKE media,
  // which a copy does not duplicate. A route is one row the copier now owns;
  // media is S3 objects plus a quota charge. Routes are also the most useful
  // thing to receive with a copied place, and the copier can already see them
  // (a linked route is part of the shared place record).
  const sourceRoutes = await prisma.route.findMany({
    where: { placeId: place.id },
    select: { name: true, color: true, points: true },
    orderBy: { createdAt: "asc" },
  });
  // One at a time, so the copies keep the source's order by createdAt.
  for (const source of sourceRoutes) {
    await prisma.route.create({
      data: {
        ownerId: user.id,
        placeId: copiedPlace.id,
        name: source.name,
        color: source.color,
        points: source.points as Prisma.InputJsonValue,
      },
    });
  }

  // Media last, and never fatal: by here the place the user asked for
  // exists, so a failure is reported as a count rather than as a failed copy
  // (copyPlaceMedia.ts states the reasoning).
  const media = mediaRows.length
    ? await copyPlaceMedia({
        sourcePlaceId: place.id,
        targetPlaceId: copiedPlace.id,
        recipientId: user.id,
      })
    : { copied: 0, skipped: 0 };

  // `createdPlaceType` is stated rather than left to be noticed: a new tab
  // appearing unannounced reads as a bug, and the client says so in the
  // toast that follows the copy.
  //
  // `mediaSkipped` is stated for the harder version of the same reason: after
  // a copy-and-remove there is no second chance to notice photos are missing.
  return {
    ...copiedPlace,
    linkedPlaceIds: [],
    createdPlaceType: typeResolution.created,
    mediaCopied: media.copied,
    mediaSkipped: media.skipped,
    ...(media.outOfSpace ? { mediaOutOfSpace: true } : {}),
  };
}
