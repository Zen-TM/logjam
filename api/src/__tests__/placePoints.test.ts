import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { randomUUID } from "crypto";
import {
  API_URL,
  ALICE_SUB,
  BOB_SUB,
  CAROL_SUB,
  BOB_ID,
  CANYON_TYPE_ID,
  as,
} from "./_actors";

// A place's own points (ADR 0059): how REST and sync write them, who reads
// them, and what a copy gets.
//
// Requires `make dev` (Postgres + MiniStack + API) with AUTH_MODE=fake.

const CLIENT = { "x-logjam-client": "mobile/0.1.1-test" };
const made: [string, string][] = [];

afterAll(async () => {
  for (const [sub, id] of made)
    await request(API_URL).delete(`/places/${id}`).set(as(sub));
});

const point = (name = "Abseil 1") => ({
  id: randomUUID(),
  name,
  latitude: -33.71,
  longitude: 150.31,
  note: "25 m, tree on the left",
});

async function createPlace(extra: object = {}): Promise<string> {
  const res = await request(API_URL)
    .post("/places")
    .set(as(ALICE_SUB))
    .send({
      placeTypeId: CANYON_TYPE_ID,
      name: "points test",
      latitude: -33.7,
      longitude: 150.3,
      ...extra,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  made.push([ALICE_SUB, res.body.id]);
  return res.body.id as string;
}

async function pointsOf(sub: string, id: string) {
  const res = await request(API_URL).get(`/places/${id}`).set(as(sub));
  expect(res.status).toBe(200);
  return res.body.points;
}

function push(ops: object[]) {
  return request(API_URL)
    .post("/sync/push")
    .set(as(ALICE_SUB))
    .set(CLIENT)
    .send({ protocol: 1, ops });
}

async function deltaPlace(sub: string, id: string) {
  const res = await request(API_URL)
    .get("/sync/delta")
    .set(as(sub))
    .set(CLIENT)
    .query({ limit: 500 });
  expect(res.status).toBe(200);
  return (res.body.changes.places as Record<string, unknown>[]).find(
    (row) => row.id === id,
  );
}

const share = (id: string) =>
  request(API_URL)
    .post(`/places/${id}/share`)
    .set(as(ALICE_SUB))
    .send({ sharedWithUserId: BOB_ID })
    .expect(201);

describe("writing a place's points", () => {
  // Mutation that turns it red: write `points ?? []` on an update.
  it("REST stores them, and an edit that leaves them out keeps them", async () => {
    const points = [point("Abseil 1"), point("Exit")];
    const id = await createPlace({ points });
    expect(await pointsOf(ALICE_SUB, id)).toEqual(points);

    await request(API_URL)
      .patch(`/places/${id}`)
      .set(as(ALICE_SUB))
      .send({ name: "renamed" })
      .expect(200);
    expect(await pointsOf(ALICE_SUB, id)).toEqual(points);

    await request(API_URL)
      .patch(`/places/${id}`)
      .set(as(ALICE_SUB))
      .send({ points: [points[1]] })
      .expect(200);
    expect(await pointsOf(ALICE_SUB, id)).toEqual([points[1]]);
  });

  // Mutation that turns it red: drop "points" from PLACE_FIELDS, or write
  // `points ?? []` in applyPlaceOp.
  it("sync push does the same, and the delta carries them", async () => {
    const id = randomUUID();
    made.push([ALICE_SUB, id]);
    const points = [point()];
    const created = await push([
      {
        opId: randomUUID(),
        entity: "place",
        op: "create",
        id,
        fields: {
          name: "pushed",
          latitude: -33.7,
          longitude: 150.3,
          placeTypeId: CANYON_TYPE_ID,
          points,
        },
      },
    ]);
    expect(created.body.results[0].status).toBe("applied");
    await push([
      {
        opId: randomUUID(),
        entity: "place",
        op: "update",
        id,
        fields: { name: "renamed by an older build" },
      },
    ]).expect(200);
    expect((await deltaPlace(ALICE_SUB, id))?.points).toEqual(points);
  });

  // Mutation that turns it red: drop the points check from
  // validatePlaceTextFields.
  it("refuses a bad list on both paths", async () => {
    const id = await createPlace();
    const tooMany = Array.from({ length: 51 }, () => point());
    for (const [points, status] of [
      [null, 400],
      [[{ name: "no id" }], 400],
      [tooMany, 413],
    ] as const) {
      const rest = await request(API_URL)
        .patch(`/places/${id}`)
        .set(as(ALICE_SUB))
        .send({ points });
      expect(rest.status).toBe(status);
      const synced = await push([
        {
          opId: randomUUID(),
          entity: "place",
          op: "update",
          id,
          fields: { points },
        },
      ]);
      expect(synced.body.results[0]).toMatchObject({
        status: "rejected",
        error: { code: status },
      });
    }
  });
});

describe("who reads a place's points", () => {
  // Mutation that turns it red: move "points" to OWNER_PRIVATE_PLACE_FIELDS
  // (the sharee arm), or skip requirePlaceAccess / leave the delta unfiltered.
  it("a sharee does; a stranger and a revoked sharee don't", async () => {
    const points = [point()];
    const id = await createPlace({ points });
    await share(id);

    expect(await pointsOf(BOB_SUB, id)).toEqual(points);
    expect((await deltaPlace(BOB_SUB, id))?.points).toEqual(points);

    await request(API_URL).get(`/places/${id}`).set(as(CAROL_SUB)).expect(404);
    expect(await deltaPlace(CAROL_SUB, id)).toBeUndefined();

    await request(API_URL)
      .delete(`/places/${id}/share/${BOB_ID}`)
      .set(as(ALICE_SUB))
      .expect(204);
    await request(API_URL).get(`/places/${id}`).set(as(BOB_SUB)).expect(404);
    expect(await deltaPlace(BOB_SUB, id)).toBeUndefined();
  });

  // Mutation that turns it red: drop copiedPoints from copyPlaceFor or
  // addPlace.
  it("go along with a copy and into a plan, under new ids", async () => {
    const points = [point()];
    const id = await createPlace({ points });
    await share(id);
    const expected = { ...points[0], id: expect.any(String) };

    const copy = await request(API_URL)
      .post(`/places/${id}/copy`)
      .set(as(BOB_SUB))
      .send({});
    expect(copy.status).toBe(201);
    made.push([BOB_SUB, copy.body.id]);
    expect(copy.body.points).toEqual([expected]);
    expect(copy.body.points[0].id).not.toBe(points[0].id);

    const plan = await request(API_URL)
      .post("/plans")
      .set(as(ALICE_SUB))
      .send({ name: "points plan" })
      .expect(201);
    try {
      const added = await request(API_URL)
        .post(`/plans/${plan.body.id}/items`)
        .set(as(ALICE_SUB))
        .send({ kind: "place", id })
        .expect(201);
      expect(added.body.item.points).toEqual([expected]);
      expect(added.body.item.points[0].id).not.toBe(points[0].id);

      const saved = await request(API_URL)
        .post(`/plans/${plan.body.id}/items/place/${added.body.item.id}/save`)
        .set(as(ALICE_SUB))
        .send({})
        .expect(201);
      made.push([ALICE_SUB, saved.body.id]);
      expect(saved.body.points).toEqual([expected]);
    } finally {
      await request(API_URL)
        .delete(`/plans/${plan.body.id}`)
        .set(as(ALICE_SUB));
    }
  });
});
