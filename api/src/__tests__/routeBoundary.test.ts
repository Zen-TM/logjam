import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "crypto";
import request from "supertest";
import { MAX_ROUTES_PER_PLACE, SYSTEM_PLACE_TYPE_IDS } from "@logjam/shared";
import { deltaCursor, tombstonesSince } from "./_tombstones";
import {
  API_URL,
  ALICE_SUB,
  BOB_ID,
  BOB_SUB,
  CAROL_SUB,
  SHARED_PLACE_ID,
  as,
} from "./_actors";
import prisma from "../services/prisma";

// Route visibility boundary, from the RECIPIENT and STRANGER sides.
//
// Requires `make dev` (Postgres + API on :8080) with AUTH_MODE=fake. Seed
// baseline: alice owns SHARED_PLACE_ID and shares it with bob; carol is
// shared nothing.
//
// The rule under test: a route follows place-level MEDIA visibility, not the
// owner-private rule a place LINK follows.
//   - unlinked route            → owner-private, invisible to everyone else;
//   - linked to a shared place → visible to the sharee, READ-ONLY;
//   - unlinked again            → sharee visibility is revoked with NO delete
//                                 anywhere, so only a tombstone carries it.
// Every test cleans up the routes it creates so the seed is left intact.

const LINE: [number, number][] = [
  [150.4033, -33.5603],
  [150.4043, -33.5613],
  [150.4053, -33.5608],
];

const created: { id: string; sub: string }[] = [];

async function createRoute(
  sub: string,
  name: string,
  placeId?: string,
): Promise<string> {
  const res = await request(API_URL)
    .post("/routes")
    .set(as(sub))
    .send({ name, points: LINE, ...(placeId && { placeId }) });
  expect(res.status).toBe(201);
  created.push({ id: res.body.id as string, sub });
  return res.body.id as string;
}

afterAll(async () => {
  for (const { id, sub } of created) {
    await request(API_URL).delete(`/routes/${id}`).set(as(sub));
  }
});

describe("route visibility — unlinked routes are owner-private", () => {
  it("owner sees it; a sharee and a stranger get 404, not 403", async () => {
    const routeId = await createRoute(ALICE_SUB, "Unlinked scouting line");

    const owner = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(owner.status).toBe(200);
    expect(owner.body.points).toHaveLength(3);

    // 404 not 403: the status must not confirm the route exists.
    for (const sub of [BOB_SUB, CAROL_SUB]) {
      const res = await request(API_URL).get(`/routes/${routeId}`).set(as(sub));
      expect(res.status).toBe(404);
    }
  });

  it("is absent from a non-owner's list", async () => {
    const routeId = await createRoute(ALICE_SUB, "Another unlinked line");
    const bob = await request(API_URL).get("/routes").set(as(BOB_SUB));
    expect(bob.status).toBe(200);
    expect(bob.body.some((r: { id: string }) => r.id === routeId)).toBe(false);
  });
});

describe("route visibility — linked to a shared place", () => {
  it("the sharee can read it, and it appears in their list", async () => {
    const routeId = await createRoute(
      ALICE_SUB,
      "Shared approach",
      SHARED_PLACE_ID,
    );

    const bob = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(BOB_SUB));
    expect(bob.status).toBe(200);
    expect(bob.body.points).toHaveLength(3);

    const list = await request(API_URL).get("/routes").set(as(BOB_SUB));
    expect(list.body.some((r: { id: string }) => r.id === routeId)).toBe(true);
    expect(Number(list.headers["x-total-count"])).toBe(list.body.length);

    // Carol is shared nothing — the place link must not leak to her, by id or
    // in her list.
    const carol = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(CAROL_SUB));
    expect(carol.status).toBe(404);
    const carolList = await request(API_URL).get("/routes").set(as(CAROL_SUB));
    expect(carolList.body.some((r: { id: string }) => r.id === routeId)).toBe(
      false,
    );
  });

  it("the sharee may NOT edit or delete it (403, not 404 — they can see it)", async () => {
    const routeId = await createRoute(
      ALICE_SUB,
      "Read-only for bob",
      SHARED_PLACE_ID,
    );

    const patch = await request(API_URL)
      .patch(`/routes/${routeId}`)
      .set(as(BOB_SUB))
      .send({ name: "bob was here" });
    expect(patch.status).toBe(403);

    const del = await request(API_URL)
      .delete(`/routes/${routeId}`)
      .set(as(BOB_SUB));
    expect(del.status).toBe(403);

    // A stranger gets 404 for the same calls — no existence oracle.
    const carolPatch = await request(API_URL)
      .patch(`/routes/${routeId}`)
      .set(as(CAROL_SUB))
      .send({ name: "carol was here" });
    expect(carolPatch.status).toBe(404);

    // And the route is untouched.
    const check = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(check.body.name).toBe("Read-only for bob");
  });

  it("unlinking revokes the sharee's access with no delete anywhere", async () => {
    const routeId = await createRoute(
      ALICE_SUB,
      "About to be unlinked",
      SHARED_PLACE_ID,
    );
    expect(
      (await request(API_URL).get(`/routes/${routeId}`).set(as(BOB_SUB)))
        .status,
    ).toBe(200);

    const unlink = await request(API_URL)
      .patch(`/routes/${routeId}`)
      .set(as(ALICE_SUB))
      .send({ placeId: null });
    expect(unlink.status).toBe(200);
    expect(unlink.body.placeId).toBeNull();

    // Bob loses it...
    expect(
      (await request(API_URL).get(`/routes/${routeId}`).set(as(BOB_SUB)))
        .status,
    ).toBe(404);
    // ...but alice still has it. Nothing was deleted.
    const alice = await request(API_URL)
      .get(`/routes/${routeId}`)
      .set(as(ALICE_SUB));
    expect(alice.status).toBe(200);
    expect(alice.body.placeId).toBeNull();
  });
});

describe("several routes per place", () => {
  // Mutation: return only the first of a place's routes anywhere on the way to
  // a sharee, tombstone only one on unlink, or drop the route touch on share.
  it("a sharee gets all of them by delta and loses each on unlink", async () => {
    const place = await request(API_URL)
      .post("/places")
      .set(as(ALICE_SUB))
      .send({
        name: "Two routes",
        latitude: -33.5,
        longitude: 150.4,
        placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
      });
    expect(place.status).toBe(201);
    const placeId = place.body.id as string;
    try {
      const first = await createRoute(ALICE_SUB, "Walk in", placeId);
      const second = await createRoute(ALICE_SUB, "Long exit", placeId);
      // Backdated past the delta's overlap window, so only the share can bring
      // them into Bob's next page.
      await prisma.route.updateMany({
        where: { placeId },
        data: { updatedAt: new Date(Date.now() - 3_600_000) },
      });
      const before = await deltaCursor(BOB_SUB);
      const share = await request(API_URL)
        .post(`/places/${placeId}/share`)
        .set(as(ALICE_SUB))
        .send({ sharedWithUserId: BOB_ID });
      expect(share.status).toBe(201);

      const delta = await request(API_URL)
        .get("/sync/delta")
        .query({ cursor: before })
        .set(as(BOB_SUB))
        .set({ "x-logjam-client": "mobile/0.1.0-test" });
      const sent = (delta.body.changes.routes as { id: string }[]).map(
        (r) => r.id,
      );
      expect(sent).toEqual(expect.arrayContaining([first, second]));

      // Bob's copy of the place brings both, as his own.
      const copy = await request(API_URL)
        .post(`/places/${placeId}/copy`)
        .set(as(BOB_SUB));
      expect(copy.status).toBe(201);
      const copyId = copy.body.id as string;
      const mine = await request(API_URL).get("/routes").set(as(BOB_SUB));
      const copied = (
        mine.body as { id: string; name: string; placeId: string }[]
      ).filter((r) => r.placeId === copyId);
      expect(copied.map((r) => r.name).sort()).toEqual([
        "Long exit",
        "Walk in",
      ]);
      for (const r of copied) created.push({ id: r.id, sub: BOB_SUB });
      await request(API_URL).delete(`/places/${copyId}`).set(as(BOB_SUB));

      for (const gone of [first, second]) {
        const cursor = await deltaCursor(BOB_SUB);
        const unlink = await request(API_URL)
          .patch(`/routes/${gone}`)
          .set(as(ALICE_SUB))
          .send({ placeId: null });
        expect(unlink.status).toBe(200);
        expect(await tombstonesSince(BOB_SUB, cursor)).toContainEqual({
          type: "route",
          id: gone,
        });
        expect(
          (await request(API_URL).get(`/routes/${gone}`).set(as(BOB_SUB)))
            .status,
        ).toBe(404);
      }
    } finally {
      await request(API_URL).delete(`/places/${placeId}`).set(as(ALICE_SUB));
    }
  });

  // Mutation: drop the route touch in routes/bulkShare.ts, or tombstone only
  // one of a place's routes in lib/bulkDelete.ts.
  it("a bulk share sends them, and a bulk delete takes both back", async () => {
    const place = await request(API_URL)
      .post("/places")
      .set(as(ALICE_SUB))
      .send({
        name: "Bulk two routes",
        latitude: -33.5,
        longitude: 150.4,
        placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
      });
    expect(place.status).toBe(201);
    const placeId = place.body.id as string;
    try {
      const ids = [
        await createRoute(ALICE_SUB, "Walk in", placeId),
        await createRoute(ALICE_SUB, "Long exit", placeId),
      ];
      await prisma.route.updateMany({
        where: { placeId },
        data: { updatedAt: new Date(Date.now() - 3_600_000) },
      });
      const before = await deltaCursor(BOB_SUB);
      const share = await request(API_URL)
        .post("/bulk-share")
        .set(as(ALICE_SUB))
        .send({
          batchId: randomUUID(),
          items: [{ entityType: "place", entityId: placeId }],
          recipientIds: [BOB_ID],
        });
      expect(share.status).toBe(200);
      const delta = await request(API_URL)
        .get("/sync/delta")
        .query({ cursor: before })
        .set(as(BOB_SUB))
        .set({ "x-logjam-client": "mobile/0.1.0-test" });
      expect(
        (delta.body.changes.routes as { id: string }[]).map((r) => r.id),
      ).toEqual(expect.arrayContaining(ids));

      const cursor = await deltaCursor(BOB_SUB);
      const deleted = await request(API_URL)
        .post("/places/bulk/delete")
        .set(as(ALICE_SUB))
        .send({ ids: [placeId] });
      expect(deleted.status).toBe(200);
      const gone = await tombstonesSince(BOB_SUB, cursor);
      for (const id of ids) {
        expect(gone).toContainEqual({ type: "route", id });
      }
    } finally {
      await request(API_URL).delete(`/places/${placeId}`).set(as(ALICE_SUB));
    }
  });

  // Mutation: drop the count in applyRoutePlaceLink.
  // Mutation: let the full place's 409 out of the sync create, and a line drawn
  // offline is lost.
  it("refuses one past the cap on REST, and keeps a synced one off the place", async () => {
    const place = await request(API_URL)
      .post("/places")
      .set(as(ALICE_SUB))
      .send({
        name: "Cap test",
        latitude: -33.5,
        longitude: 150.4,
        placeTypeId: SYSTEM_PLACE_TYPE_IDS.marker,
      });
    expect(place.status).toBe(201);
    const placeId = place.body.id as string;
    try {
      for (let i = 0; i < MAX_ROUTES_PER_PLACE; i++) {
        await createRoute(ALICE_SUB, `Cap ${i}`, placeId);
      }
      const over = await request(API_URL)
        .post("/routes")
        .set(as(ALICE_SUB))
        .send({ name: "One over", points: LINE, placeId });
      expect(over.status).toBe(409);
      const id = randomUUID();
      const push = await request(API_URL)
        .post("/sync/push")
        .set(as(ALICE_SUB))
        .set({ "x-logjam-client": "mobile/0.1.0-test" })
        .send({
          protocol: 1,
          ops: [
            {
              opId: randomUUID(),
              entity: "route",
              op: "create",
              id,
              fields: { name: "One over", points: LINE, placeId },
            },
          ],
        });
      expect(push.status).toBe(200);
      expect(push.body.results[0].status).toBe("applied");
      const kept = await request(API_URL)
        .get(`/routes/${id}`)
        .set(as(ALICE_SUB));
      expect(kept.status).toBe(200);
      expect(kept.body.placeId).toBeNull();
      created.push({ id, sub: ALICE_SUB });
    } finally {
      await request(API_URL).delete(`/places/${placeId}`).set(as(ALICE_SUB));
    }
  });

  it("rejects linking to a place the caller does not own", async () => {
    const routeId = await createRoute(BOB_SUB, "Bob's line");
    // Bob can SEE SHARED_PLACE_ID (alice shares it) but does not own it, so
    // the association must be refused.
    const res = await request(API_URL)
      .patch(`/routes/${routeId}`)
      .set(as(BOB_SUB))
      .send({ placeId: SHARED_PLACE_ID });
    expect(res.status).toBe(400);
  });
});

describe("route payload validation", () => {
  it("rejects a route with fewer than two points", async () => {
    const res = await request(API_URL)
      .post("/routes")
      .set(as(ALICE_SUB))
      .send({ name: "Too short", points: [[150.4, -33.5]] });
    expect(res.status).toBe(400);
  });

  it("rejects an over-cap route and never echoes a coordinate", async () => {
    const tooMany = Array.from({ length: 1001 }, (_, i) => [
      150.4 + i * 0.00001,
      -33.56,
    ]);
    const res = await request(API_URL)
      .post("/routes")
      .set(as(ALICE_SUB))
      .send({ name: "Too many", points: tooMany });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("150.4");
  });

  it("strips a third elevation element rather than storing it", async () => {
    const res = await request(API_URL)
      .post("/routes")
      .set(as(ALICE_SUB))
      .send({
        name: "With elevation",
        points: [
          [150.4033, -33.5603, 812],
          [150.4043, -33.5613, 795],
        ],
      });
    expect(res.status).toBe(201);
    created.push({ id: res.body.id as string, sub: ALICE_SUB });
    expect(res.body.points).toEqual([
      [150.4033, -33.5603],
      [150.4043, -33.5613],
    ]);
  });
});
