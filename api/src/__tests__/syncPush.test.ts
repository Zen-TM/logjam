import { describe, it, expect } from "vitest";
import request from "supertest";
import { randomUUID } from "crypto";
import {
  MAX_SCOPED_PLACE_TYPES,
  MAX_TRIP_TYPES_PER_TRIP,
} from "@logjam/shared";
import {
  API_URL,
  ALICE_SUB,
  BOB_SUB,
  BOB_ID,
  as,
  CANYON_TYPE_ID,
  MARKER_TYPE_ID,
} from "./_actors";

// POST /sync/push contract: FIFO order, per-op transactions,
// per-op statuses, dependencyFailed propagation, conflict receipts, and the
// foreign-id anti-oracle. Requires `make dev`. Synthetic coords only.

const CLIENT = { "x-logjam-client": "mobile/0.1.0-test" } as const;

function push(sub: string, ops: unknown[]) {
  return request(API_URL)
    .post("/sync/push")
    .set(as(sub))
    .set(CLIENT)
    .send({ protocol: 1, ops });
}

describe("sync push — request contract", () => {
  it("requires the client header, protocol 1, and 1..50 ops", async () => {
    const noHeader = await request(API_URL)
      .post("/sync/push")
      .set(as(ALICE_SUB))
      .send({ protocol: 1, ops: [] });
    expect(noHeader.status).toBe(400);

    expect((await push(ALICE_SUB, [])).status).toBe(400);

    const badProtocol = await request(API_URL)
      .post("/sync/push")
      .set(as(ALICE_SUB))
      .set(CLIENT)
      .send({ protocol: 2, ops: [{}] });
    expect(badProtocol.status).toBe(400);

    const tooMany = await push(
      ALICE_SUB,
      Array.from({ length: 51 }, () => ({
        opId: randomUUID(),
        entity: "place",
        op: "delete",
        id: randomUUID(),
      })),
    );
    expect(tooMany.status).toBe(413);
  });
});

describe("sync push — FIFO batch lifecycle", () => {
  it("create place → trip linking it → marker; replay is alreadyApplied; delete wins", async () => {
    const placeId = randomUUID();
    const tripId = randomUUID();
    const markerId = randomUUID();
    const ops = [
      {
        opId: "op-place",
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Push place",
          latitude: -33.61,
          longitude: 150.21,
        },
      },
      {
        opId: "op-trip",
        entity: "tripLog",
        op: "create",
        id: tripId,
        fields: { date: "2026-07-10", placeIds: [placeId] },
      },
      {
        opId: "op-marker",
        entity: "place",
        op: "create",
        id: markerId,
        fields: {
          placeTypeId: MARKER_TYPE_ID,
          name: "Push anchor",
          latitude: -33.62,
          longitude: 150.22,
        },
      },
    ];

    const first = await push(ALICE_SUB, ops);
    expect(first.status).toBe(200);
    expect(first.body.results.map((r: { status: string }) => r.status)).toEqual(
      ["applied", "applied", "applied"],
    );
    // The created trip carries the canyoning tag (validation parity with the
    // REST route, not a parallel dialect).
    const tripRow = first.body.results[1].row;
    expect(tripRow.types).toContain("canyoning");
    expect(tripRow.places.map((c: { id: string }) => c.id)).toEqual([placeId]);

    // Whole-batch replay (network drop after apply): everything idempotent.
    const replay = await push(ALICE_SUB, ops);
    expect(
      replay.body.results.map((r: { status: string }) => r.status),
    ).toEqual(["alreadyApplied", "alreadyApplied", "alreadyApplied"]);

    // Deletes: applied, then alreadyApplied on replay.
    const deletes = [
      { opId: "d-marker", entity: "place", op: "delete", id: markerId },
      { opId: "d-trip", entity: "tripLog", op: "delete", id: tripId },
      { opId: "d-place", entity: "place", op: "delete", id: placeId },
    ];
    const del = await push(ALICE_SUB, deletes);
    expect(del.body.results.map((r: { status: string }) => r.status)).toEqual([
      "applied",
      "applied",
      "applied",
    ]);
    const delReplay = await push(ALICE_SUB, deletes);
    expect(
      delReplay.body.results.map((r: { status: string }) => r.status),
    ).toEqual(["alreadyApplied", "alreadyApplied", "alreadyApplied"]);
  });

  // Logjam GPS 0.1.1 may hold a queued change to a linked place (ADR 0022).
  // Mutation: let `parsePushOp` see it, and the whole batch is a 400.
  it("accepts a queued link change and ignores it, landing the edits around it", async () => {
    const placeId = randomUUID();
    const res = await push(ALICE_SUB, [
      {
        opId: "add",
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: MARKER_TYPE_ID,
          name: "Before the link",
          latitude: -33.64,
          longitude: 150.24,
        },
      },
      {
        opId: "link",
        entity: "placeLink",
        op: "create",
        id: randomUUID(),
        fields: { aPlaceId: placeId, bPlaceId: randomUUID() },
      },
      {
        opId: "rename",
        entity: "place",
        op: "update",
        id: placeId,
        fields: { name: "After the link" },
      },
    ]);
    expect(res.status).toBe(200);
    expect(
      res.body.results.map((r: { opId: string; status: string }) => [
        r.opId,
        r.status,
      ]),
    ).toEqual([
      ["add", "applied"],
      ["link", "alreadyApplied"],
      ["rename", "applied"],
    ]);
    expect(res.body.results[2].row.name).toBe("After the link");

    await push(ALICE_SUB, [
      { opId: "gone", entity: "place", op: "delete", id: placeId },
    ]);
  });

  it("a rejected create fails its dependents (dependencyFailed), independents still apply", async () => {
    const badPlaceId = randomUUID();
    const goodMarkerId = randomUUID();
    const res = await push(ALICE_SUB, [
      {
        opId: "bad-place",
        entity: "place",
        op: "create",
        id: badPlaceId,
        // latitude out of range → rejected 400
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Bad",
          latitude: 95,
          longitude: 150.2,
        },
      },
      {
        opId: "dependent-trip",
        entity: "tripLog",
        op: "create",
        id: randomUUID(),
        fields: { date: "2026-07-11", placeIds: [badPlaceId] },
      },
      {
        opId: "independent-marker",
        entity: "place",
        op: "create",
        id: goodMarkerId,
        fields: {
          placeTypeId: MARKER_TYPE_ID,
          name: "Fine",
          latitude: -33.63,
          longitude: 150.23,
        },
      },
    ]);
    const statuses = res.body.results.map((r: { status: string }) => r.status);
    expect(statuses).toEqual(["rejected", "dependencyFailed", "applied"]);
    expect(res.body.results[0].error.code).toBe(400);

    // cleanup
    await push(ALICE_SUB, [
      { opId: "c", entity: "place", op: "delete", id: goodMarkerId },
    ]);
  });

  it("unknown field key → rejected, not silently dropped", async () => {
    const res = await push(ALICE_SUB, [
      {
        opId: "unknown-field",
        entity: "place",
        op: "create",
        id: randomUUID(),
        fields: {
          placeTypeId: MARKER_TYPE_ID,
          name: "x",
          latitude: -33.6,
          longitude: 150.2,
          futureField: true,
        },
      },
    ]);
    expect(res.body.results[0].status).toBe("rejected");
    expect(res.body.results[0].error.code).toBe(400);
  });
});

describe("sync push — a place's gauge link", () => {
  it("stores a good id, clears it with null, and refuses what REST refuses", async () => {
    const id = randomUUID();
    const fields = {
      placeTypeId: MARKER_TYPE_ID,
      name: "g",
      latitude: -33.6,
      longitude: 150.2,
    };
    const res = await push(ALICE_SUB, [
      {
        opId: "g1",
        entity: "place",
        op: "create",
        id,
        fields: { ...fields, gaugeId: "210001" },
      },
      {
        opId: "g2",
        entity: "place",
        op: "update",
        id,
        fields: { gaugeId: "bad id!" },
      },
      {
        opId: "g3",
        entity: "place",
        op: "update",
        id,
        fields: { gaugeId: null },
      },
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
      "applied",
      "rejected",
      "applied",
    ]);
    expect(res.body.results[0].row.gaugeId).toBe("210001");
    expect(res.body.results[2].row.gaugeId).toBeNull();
    const rest = await request(API_URL)
      .patch(`/places/${id}`)
      .set(as(ALICE_SUB))
      .send({ gaugeId: "bad id!" });
    expect(rest.status).toBe(400);
    await request(API_URL).delete(`/places/${id}`).set(as(ALICE_SUB));
  });
});

describe("sync push — conflicts", () => {
  // The reply to a push can be lost after the write landed, and the phone
  // sends the op again with its original base. A canyon-linked trip is
  // force-tagged, so the stored types are not the ones the op carried.
  // Mutation: compare the op's raw `types` instead of the types it writes.
  it("a replayed trip update whose types the server rewrote owes no receipt", async () => {
    const placeId = randomUUID();
    const tripId = randomUUID();
    const created = await push(ALICE_SUB, [
      {
        opId: randomUUID(),
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Replay place",
          latitude: -33.65,
          longitude: 150.25,
        },
      },
      {
        opId: randomUUID(),
        entity: "tripLog",
        op: "create",
        id: tripId,
        fields: { date: "2026-07-12", placeIds: [placeId] },
      },
    ]);
    const base = created.body.results[1].row.updatedAt;
    const update = {
      opId: randomUUID(),
      entity: "tripLog",
      op: "update",
      id: tripId,
      baseUpdatedAt: base,
      fields: { types: ["hiking"], displayName: " Replay trip " },
    };
    try {
      const first = await push(ALICE_SUB, [update]);
      expect(first.body.results[0].status).toBe("applied");
      expect(first.body.results[0].row.types).toEqual(["hiking", "canyoning"]);

      const replay = await push(ALICE_SUB, [update]);
      expect(replay.body.results[0].status).toBe("applied");
      expect(replay.body.results[0].conflicts).toBeUndefined();
    } finally {
      await push(ALICE_SUB, [
        { opId: randomUUID(), entity: "tripLog", op: "delete", id: tripId },
        { opId: randomUUID(), entity: "place", op: "delete", id: placeId },
      ]);
    }
  });

  it("stale base + server-differing field → appliedWithConflict, last flush wins, receipt carries the overwritten value", async () => {
    const placeId = randomUUID();
    await push(ALICE_SUB, [
      {
        opId: "c",
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Conflict place",
          latitude: -33.64,
          longitude: 150.24,
        },
      },
    ]);

    // "Web" edit bumps updatedAt and sets notes.
    const webEdit = await request(API_URL)
      .patch(`/places/${placeId}`)
      .set(as(ALICE_SUB))
      .send({ notes: "web edit" });
    expect(webEdit.status).toBe(200);

    // Phone flush based on the pre-web-edit row.
    const staleBase = "2026-01-01T00:00:00.000Z";
    const res = await push(ALICE_SUB, [
      {
        opId: "u",
        entity: "place",
        op: "update",
        id: placeId,
        baseUpdatedAt: staleBase,
        fields: { notes: "phone edit", fieldValues: { quality: 4 } },
      },
    ]);
    const result = res.body.results[0];
    expect(result.status).toBe("appliedWithConflict");
    // Last flush wins…
    expect(result.row.notes).toBe("phone edit");
    expect(result.row.fieldValues.quality).toBe(4);
    // …and receipts shelve every replaced value while the base was stale.
    // The server over-reports by contract (no per-field history).
    //
    // The receipt names `fieldValues`, not `quality`: the whole blob is ONE
    // dirty field on the wire, so that is the granularity a conflict can be
    // reported and shelved at — the client cannot resend half a JSON column.
    // The shelved value is the pre-write object, which the CLIENT drops as a
    // self-conflict when it matches its own base.
    expect(result.conflicts).toEqual([
      { field: "notes", serverValue: "web edit" },
      { field: "fieldValues", serverValue: {} },
    ]);

    // Same edit with a fresh base → plain applied, no receipts.
    const fresh = await push(ALICE_SUB, [
      {
        opId: "u2",
        entity: "place",
        op: "update",
        id: placeId,
        baseUpdatedAt: result.row.updatedAt,
        fields: { notes: "second phone edit" },
      },
    ]);
    expect(fresh.body.results[0].status).toBe("applied");

    await push(ALICE_SUB, [
      { opId: "d", entity: "place", op: "delete", id: placeId },
    ]);
  });

  it("update on a deleted row → rejected 404 (delete wins; client parks deadRemote)", async () => {
    const res = await push(ALICE_SUB, [
      {
        opId: "ghost",
        entity: "place",
        op: "update",
        id: randomUUID(),
        fields: { notes: "too late" },
      },
    ]);
    expect(res.body.results[0].status).toBe("rejected");
    expect(res.body.results[0].error.code).toBe(404);
  });
});

describe("sync push — ownership boundary", () => {
  it("foreign update/create-replay both read as 404-rejected, indistinguishable from nonexistent", async () => {
    const placeId = randomUUID();
    await push(ALICE_SUB, [
      {
        opId: "c",
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Alice push",
          latitude: -33.66,
          longitude: 150.26,
        },
      },
    ]);

    const bobUpdate = await push(BOB_SUB, [
      {
        opId: "steal-u",
        entity: "place",
        op: "update",
        id: placeId,
        fields: { notes: "bob was here" },
      },
    ]);
    expect(bobUpdate.body.results[0].status).toBe("rejected");
    expect(bobUpdate.body.results[0].error.code).toBe(404);

    const bobCreate = await push(BOB_SUB, [
      {
        opId: "steal-c",
        entity: "place",
        op: "create",
        id: placeId,
        fields: {
          placeTypeId: CANYON_TYPE_ID,
          name: "Bob claim",
          latitude: -33.67,
          longitude: 150.27,
        },
      },
    ]);
    expect(bobCreate.body.results[0].status).toBe("rejected");
    expect(bobCreate.body.results[0].error.code).toBe(404);

    // Bob deleting alice's place: alreadyApplied (goal state "not there"
    // from bob's view) — and the row must SURVIVE.
    const bobDelete = await push(BOB_SUB, [
      { opId: "steal-d", entity: "place", op: "delete", id: placeId },
    ]);
    expect(bobDelete.body.results[0].status).toBe("alreadyApplied");
    const stillThere = await request(API_URL)
      .get(`/places/${placeId}`)
      .set(as(ALICE_SUB));
    expect(stillThere.status).toBe(200);

    await push(ALICE_SUB, [
      { opId: "d", entity: "place", op: "delete", id: placeId },
    ]);
  });
});

describe("sync push — route colour", () => {
  // A route honours the colour chosen by the client rather than falling back
  // and changing colour when the create op comes back.
  it("honours a palette colour on create and update, and refuses one outside it", async () => {
    const routeId = randomUUID();
    const points = [
      [150.4, -33.5],
      [150.41, -33.51],
    ];

    const created = await push(ALICE_SUB, [
      {
        opId: `color-c-${routeId}`,
        entity: "route",
        op: "create",
        id: routeId,
        fields: { name: "Colour test", points, color: "#3cb44b" },
      },
    ]);
    expect(created.body.results[0].status).toBe("applied");
    const afterCreate = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(afterCreate.body.color).toBe("#3cb44b");

    await push(ALICE_SUB, [
      {
        opId: `color-u-${routeId}`,
        entity: "route",
        op: "update",
        id: routeId,
        fields: { color: "#e6194b" },
      },
    ]);
    const afterUpdate = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(afterUpdate.body.color).toBe("#e6194b");

    // Anything off-palette is rejected outright rather than stored.
    const bad = await push(ALICE_SUB, [
      {
        opId: `color-x-${routeId}`,
        entity: "route",
        op: "update",
        id: routeId,
        fields: { color: "javascript:alert(1)" },
      },
    ]);
    expect(bad.body.results[0].status).toBe("rejected");
    const unchanged = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(unchanged.body.color).toBe("#e6194b");

    await push(ALICE_SUB, [
      {
        opId: `color-d-${routeId}`,
        entity: "route",
        op: "delete",
        id: routeId,
      },
    ]);
  });
});

describe("sync push — notification markRead", () => {
  it("markRead on a purged/foreign notification is alreadyApplied (monotonic, no oracle)", async () => {
    const res = await push(ALICE_SUB, [
      {
        opId: "mr",
        entity: "notification",
        op: "markRead",
        id: randomUUID(),
      },
    ]);
    expect(res.body.results[0].status).toBe("alreadyApplied");
  });

  // The same anti-oracle rule applies to mark-as-unread and delete: a
  // notification that is not this user's is reported exactly as one that never
  // existed.
  it("markUnread and delete on a purged/foreign notification are alreadyApplied", async () => {
    const res = await push(ALICE_SUB, [
      {
        opId: "mu",
        entity: "notification",
        op: "markUnread",
        id: randomUUID(),
      },
      { opId: "nd", entity: "notification", op: "delete", id: randomUUID() },
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
      "alreadyApplied",
      "alreadyApplied",
    ]);
  });

  it("round-trips the read bit on a real notification", async () => {
    // Whatever alice's inbox already holds, flipped and put back — deliberately
    // NOT a delete: this suite runs against the seeded dev database, and a test
    // that eats a seeded row is one that thins the fixture every time it runs.
    const inbox = await request(API_URL)
      .get("/notifications")
      .set(as(ALICE_SUB));
    const target = (inbox.body as { id: string; read: boolean }[])[0];
    if (!target) return; // Nothing seeded to act on — the case above still covers the vocabulary.

    const readOf = async (id: string) => {
      const res = await request(API_URL)
        .get("/notifications")
        .set(as(ALICE_SUB));
      return (res.body as { id: string; read: boolean }[]).find(
        (n) => n.id === id,
      )?.read;
    };
    const flip = (op: "markRead" | "markUnread") =>
      push(ALICE_SUB, [
        {
          opId: `${op}-${target.id}-${Date.now()}`,
          entity: "notification",
          op,
          id: target.id,
        },
      ]);

    const flipped = await flip(target.read ? "markUnread" : "markRead");
    expect(flipped.body.results[0].status).toBe("applied");
    expect(await readOf(target.id)).toBe(!target.read);

    await flip(target.read ? "markRead" : "markUnread");
    expect(await readOf(target.id)).toBe(target.read);
  });
});

describe("sync push — route anchors", () => {
  // Route anchors must be persisted on create and update (matching REST
  // PATCH) so user vertices survive sync rather than being replaced by all
  // snapped points.
  it("persists anchors on create and update, and clears them when points move without anchors", async () => {
    const routeId = randomUUID();
    const points = [
      [150.4, -33.5],
      [150.41, -33.51],
      [150.42, -33.52],
      [150.43, -33.53],
    ];

    const created = await push(ALICE_SUB, [
      {
        opId: `anchors-c-${routeId}`,
        entity: "route",
        op: "create",
        id: routeId,
        fields: { name: "Anchors survive", points, anchors: [0, 3] },
      },
    ]);
    expect(created.body.results[0].status).toBe("applied");

    const afterCreate = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(afterCreate.body.anchors).toEqual([0, 3]);

    const updated = await push(ALICE_SUB, [
      {
        opId: `anchors-u-${routeId}`,
        entity: "route",
        op: "update",
        id: routeId,
        fields: { points, anchors: [0, 2, 3] },
      },
    ]);
    expect(updated.body.results[0].status).toBe("applied");
    const afterUpdate = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(afterUpdate.body.anchors).toEqual([0, 2, 3]);

    // Geometry without anchors clears them: stale indices into moved points
    // would be worse than no record at all.
    await push(ALICE_SUB, [
      {
        opId: `anchors-x-${routeId}`,
        entity: "route",
        op: "update",
        id: routeId,
        fields: { points: points.slice(0, 3) },
      },
    ]);
    const afterClear = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(afterClear.body.anchors).toBeNull();

    await push(ALICE_SUB, [
      {
        opId: `anchors-d-${routeId}`,
        entity: "route",
        op: "delete",
        id: routeId,
      },
    ]);
  });
});

describe("sync push — direct-share delete cleanup", () => {
  // REST DELETE /routes/:id fans tombstones out to direct sharees and purges
  // their Share rows. Sync push delete must do the same, otherwise a
  // place/route deleted while offline strands the recipient's mirror and leaves
  // the Share row granting access to a dead id.
  it("a pushed route delete tombstones a direct sharee", async () => {
    const routeId = randomUUID();
    const created = await push(ALICE_SUB, [
      {
        opId: `share-del-c-${routeId}`,
        entity: "route",
        op: "create",
        id: routeId,
        fields: {
          name: "sync delete direct-share cleanup",
          points: [
            [150.1, -33.1],
            [150.2, -33.2],
          ],
        },
      },
    ]);
    expect(created.body.results[0].status).toBe("applied");

    const shareRes = await request(API_URL)
      .post("/shares")
      .set(as(ALICE_SUB))
      .send({
        entityType: "route",
        entityId: routeId,
        sharedWithUserId: BOB_ID,
      });
    expect(shareRes.status).toBe(201);

    const before = await request(API_URL)
      .get("/sync/delta")
      .query({ cursor: "" })
      .set(as(BOB_SUB))
      .set(CLIENT);
    const cursor = before.body.cursor;

    const del = await push(ALICE_SUB, [
      {
        opId: `share-del-d-${routeId}`,
        entity: "route",
        op: "delete",
        id: routeId,
      },
    ]);
    expect(del.body.results[0].status).toBe("applied");

    const after = await request(API_URL)
      .get("/sync/delta")
      .query({ cursor })
      .set(as(BOB_SUB))
      .set(CLIENT);
    expect(after.body.tombstones).toContainEqual({
      type: "route",
      id: routeId,
    });
  });
});

// A "how many" field has a floor and no honest ceiling — three of the SYSTEM
// definitions are exactly that shape. Both push and REST accept one-sided
// bounds (min without max, or vice versa) so offline definitions do not arrive
// unbounded.
describe("sync push — a definition keeps a one-sided bound", () => {
  it("stores a min with no max", async () => {
    const defId = randomUUID();
    const key = `party_size_${Date.now()}`.slice(0, 24);
    const created = await push(ALICE_SUB, [
      {
        opId: `def-min-${defId}`,
        entity: "customFieldDef",
        op: "create",
        id: defId,
        fields: {
          entity: "tripLog",
          key,
          label: "Party size",
          type: "integer",
          min: 1,
        },
      },
    ]);
    expect(created.body.results[0].status, JSON.stringify(created.body)).toBe(
      "applied",
    );

    const list = await request(API_URL)
      .get("/custom-fields/trip-log")
      .set(as(ALICE_SUB));
    const def = (list.body.fields as Record<string, unknown>[]).find(
      (row) => row.key === key,
    );
    expect(def, "the definition should be listed").toBeTruthy();
    expect(def!.min).toBe(1);
    expect(def!.max ?? null).toBeNull();

    // Checked, because an unchecked cleanup that 429s leaves this definition in
    // alice's list and customFields.test.ts's exact-list assertion fails instead.
    const removed = await request(API_URL)
      .delete(`/custom-fields/trip-log/${key}`)
      .set(as(ALICE_SUB));
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  });
});

// The sync twin of POST /trips' cap (tripLogsGlobal.test.ts): both call
// parseTripTypes, so an over-cap list is the same 413, per op.
describe("sync push — a trip log's types are capped", () => {
  // Mutation: return the list unparsed from parseTripTypes (no cap).
  it("rejects more than the cap with a 413 on that op", async () => {
    const pushed = await push(ALICE_SUB, [
      {
        opId: `trip-types-capped-${randomUUID()}`,
        entity: "tripLog",
        op: "create",
        id: randomUUID(),
        fields: {
          date: "2026-07-12",
          placeIds: [],
          types: Array.from(
            { length: MAX_TRIP_TYPES_PER_TRIP + 1 },
            (_, i) => `t${i}`,
          ),
        },
      },
    ]);
    expect(pushed.body.results[0], JSON.stringify(pushed.body)).toMatchObject({
      status: "rejected",
      error: { code: 413 },
    });
  });
});

// The other half of the REST/sync pair: `parseScoping` in routes/customFields.ts
// caps `placeTypeIds`, so a definition arriving by push is capped too — push
// would otherwise be the way around the REST cap. Per-op 413, not a
// whole-batch abort, because the op is terminally bad and its neighbours are not.
describe("sync push — a definition's scoping is capped", () => {
  it("rejects a scoping past the ceiling with a 413 on that op alone", async () => {
    const defId = randomUUID();
    const key = `scoped_${Date.now()}`.slice(0, 24);
    const pushed = await push(ALICE_SUB, [
      {
        opId: `def-capped-${defId}`,
        entity: "customFieldDef",
        op: "create",
        id: defId,
        fields: {
          entity: "place",
          key,
          label: "Over-scoped",
          type: "string",
          placeTypeIds: Array.from({ length: MAX_SCOPED_PLACE_TYPES + 1 }, () =>
            randomUUID(),
          ),
        },
      },
    ]);

    expect(pushed.body.results[0], JSON.stringify(pushed.body)).toMatchObject({
      status: "rejected",
      error: { code: 413 },
    });

    // Nothing was written on the way to the refusal.
    const list = await request(API_URL)
      .get("/custom-fields/place")
      .set(as(ALICE_SUB));
    expect(
      (list.body.fields as { key: string }[]).some((def) => def.key === key),
    ).toBe(false);
  });
});
